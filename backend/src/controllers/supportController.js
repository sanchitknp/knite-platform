// ============================================================
// Knite — Support & Installation controller
// Backs the public /support page (two flows) and the admin tabs.
//   Public:  POST /api/support/installation
//            POST /api/support/ticket
//            GET  /api/support/check-pincode?pincode=######
//   Admin:   GET/PATCH /api/admin/installations[/:id]
//            GET/PATCH /api/admin/tickets[/:id]
// ============================================================
const db = require('../db');
const zoneService = require('../services/zoneService');
const { findPincode } = require('../data/indiaPincodes');
const wa = require('../services/whatsappService');
const { oneLine } = require('../services/ownerAlert');
const { OWNERS, nextOwner, normOwner, alertOwned, activity, testMark } = require('../services/owners');
const geocoder = require('../services/geocoder');
const translator = require('../services/translateService');
const water = require('./waterController');

// Adds the link where the technician enters the TDS their meter shows. The link itself stays out of the translation.
const withReadingLink = async (message, ref, lang) =>
  `${message}\n\n${await translator.translate('At the visit, please measure the water TDS and enter it here:', lang)}\n${water.linkFor(ref)}`;
// The water reading of each request, for the admin lists
const READING = type => `(SELECT json_build_object('source', w.source, 'tds_in', w.tds_ppm, 'tds_out', w.tds_out, 'fit', w.fit) FROM water_readings w WHERE w.entity_type = '${type}' AND w.entity_id = `;
const cf = require('../services/cashfreeService');
const gcs = require('../services/gcsService');
const crypto = require('crypto');

// Installation fee: ₹600 — same whether prepaid online via Cashfree or cash-on-delivery.
const INSTALL_FEE = { online: 600, cod: 600 }; // ₹600 online / ₹600 cash-on-delivery
// Free when the product says so (specs.installation = 'Free'), which is every purifier. Bought on Amazon or Flipkart, only Edge and Edge Max are free: the other pages there say it is chargeable.
async function installFree(slug, from) {
  if (!slug || (!/^knite-edge/.test(slug) && ['', 'amazon', 'flipkart'].includes(String(from || '').toLowerCase()))) return false;
  return (await db.query(`SELECT specs->>'installation' = 'Free' AS free FROM products WHERE slug = $1`, [slug])).rows[0]?.free === true;
}

// ── helpers ─────────────────────────────────────────────────
const clean = (v) => (typeof v === 'string' ? v.trim() : v) || null;
const normPhone = (p) => (p || '').replace(/[^0-9]/g, '');

// Emails the owner about a new installation request or support ticket, from the website or a voice call. Never throws, and nobody waits for it.
async function alertNew(type, id) {
  try {
    const inst = type === 'installation';
    const x = (await db.query(`SELECT * FROM ${inst ? 'installation_requests' : 'support_tickets'} WHERE id = $1`, [id])).rows[0];
    const row = (label, ...v) => { const s = v.map((y) => oneLine(y, 300)).filter(Boolean).join(', '); return s && `${label}: ${s}`; };
    alertOwned(type, x, [
      `${testMark(x)}${inst ? '🔧 *New installation request' : '🛠️ *New support ticket'}* — ${x.ref}`,
      `${oneLine(x.name)} · +91${String(x.phone).slice(-10)}${x.email ? ' · ' + oneLine(x.email) : ''}`,
      row('Product', x.product_name),
      row('Address', x.address, x.city, x.pincode),
      inst && row('Wants it on', x.preferred_date?.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }), x.preferred_slot),
      inst && x.payment_method && (x.payment_method === 'free' ? 'Installation fee: free, nothing to collect' : `Installation fee: ₹${Number(x.payment_amount).toLocaleString('en-IN')}, ${x.payment_method === 'cod' ? 'cash at the visit' : 'online, not paid yet'}`),
      inst && row('Notes', x.notes),
      !inst && `\n${oneLine(x.subject, 200)}\n${String(x.description || '').trim().slice(0, 3000)}`,
    ]);
  } catch (e) { console.error('[SUPPORT] alert:', e.message); }
}

// Append a status-transition event (for the ops matrix). Never throws — a failed
// audit write must not break the main flow.
async function logStatusEvent(entityType, id, ref, owner, status, by) {
  try {
    await db.query(
      `INSERT INTO status_events (entity_type, entity_id, ref, owner, status, changed_by)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [entityType, id, ref || null, owner || null, status, by || null]
    );
  } catch (e) { console.error('[STATUS_EVENT]', entityType, ref || id, status, e.message); }
}

/**
 * GET /api/support/check-pincode?pincode=
 * We serve every pincode in India: serviceable = it is in india_pincodes.
 * soon = it is inside one of our service zones, where a technician can come within 24 hours.
 * valid = false: six digits are missing, or India has no such pincode. The booking form still accepts it.
 */
async function checkPincode(req, res) {
  const pincode = String(req.query.pincode || '').replace(/[^0-9]/g, '');
  if (pincode.length !== 6) return res.json({ ok: false, valid: false, serviceable: false });

  const [zone, place] = await Promise.all([zoneService.findZoneByPincode(pincode).catch(() => null), findPincode(pincode)]);
  const serviceable = !!zone || place.known !== false;
  res.json({
    ok: true, valid: serviceable, serviceable, soon: !!zone,
    zone_id: zone?.id, zone: zone?.name, city: zone?.city || place.city, state: place.state,
    town: place.city,                                // what the forms fill in: the customer's own city, not the name of our zone
  });
}

/**
 * POST /api/support/installation
 * Registers an installation request from the website. Public (no login),
 * but associates the logged-in shop customer if a session is present.
 */
async function createInstallation(req, res) {
  const b = req.body || {};
  const name  = clean(b.name);
  const phone = normPhone(b.phone);
  const serialNo = clean(b.serial_no);
  if (!name)            return res.status(400).json({ error: 'Name is required' });
  if (phone.length < 10) return res.status(400).json({ error: 'A valid phone number is required' });
  if (!clean(b.address) && !clean(b.pincode))
    return res.status(400).json({ error: 'Address or pincode is required' });

  // Resolve serviceability from the pincode (best-effort).
  let zoneId = null, serviceable = null;
  const pincode = (b.pincode || '').replace(/[^0-9]/g, '');
  if (pincode.length === 6) {
    const zone = await zoneService.findZoneByPincode(pincode);
    zoneId = zone ? zone.id : null;
    const { known } = await findPincode(pincode);
    serviceable = !!zone || known;                   // zone_id stays empty where we have no technicians yet
  }

  const lat = Number.isFinite(parseFloat(b.latitude)) ? parseFloat(b.latitude) : null;
  const lng = Number.isFinite(parseFloat(b.longitude)) ? parseFloat(b.longitude) : null;

  const owner = await nextOwner();
  // Installation fee: ₹600 — 'cod' (due on visit) or 'online' (prepaid via Cashfree).
  // 'free' has nothing to pay and no payment link.
  const free = await installFree(clean(b.product_slug), clean(b.purchased_from));
  const payMethod = free ? 'free' : clean(b.payment_method) === 'cod' ? 'cod' : 'online';
  const payAmount = free ? 0 : INSTALL_FEE[payMethod];
  // Unguessable token for the shareable "complete your payment" link (pay.html).
  const payToken = free ? null : crypto.randomBytes(16).toString('hex');
  const r = await db.query(
    `INSERT INTO installation_requests
       (ref, name, phone, email, product_slug, product_name, serial_no, purchased_from,
        order_ref, address, city, pincode, zone_id, serviceable,
        preferred_date, preferred_slot, notes, source, shop_customer_id,
        latitude, longitude, maps_link, owner, payment_method, payment_amount, payment_status, pay_token)
     VALUES ('KN-INST-' || nextval('installation_ref_seq'),
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'website',$17,$18,$19,$20,$21,$22,$23,$25,$24)
     RETURNING ref, id, created_at`,
    [
      name, phone, clean(b.email),
      clean(b.product_slug), clean(b.product_name), serialNo, clean(b.purchased_from),
      clean(b.order_ref), clean(b.address), clean(b.city), pincode || null,
      zoneId, serviceable,
      clean(b.preferred_date), clean(b.preferred_slot), clean(b.notes),
      req.shopCustomer?.id || null,
      lat, lng, clean(b.maps_link), owner, payMethod, payAmount, payToken, free ? 'free' : 'pending',
    ]
  );

  const row = r.rows[0];
  logStatusEvent('installation', row.id, row.ref, owner, 'new', 'website');
  alertNew('installation', row.id);
  console.log(`[SUPPORT INSTALL] ${row.ref} name=${name} phone=${phone} serial=${serialNo} pincode=${pincode || '–'} owner=${owner} serviceable=${serviceable}`);

  if (lat != null && lng != null) {
    // Customer dropped a precise map pin.
    db.query(`UPDATE installation_requests SET geo_source='pin' WHERE id=$1`, [row.id]).catch(() => {});
  } else {
    // No pin → derive approximate coordinates from the typed address IN THE BACKGROUND
    // (never blocks the customer's form). The admin sees the pin a second or two later.
    geocoder
      .geocodeInstallation({ address: clean(b.address), city: clean(b.city), pincode })
      .then((g) => {
        if (!g) return;
        return db
          .query(
            `UPDATE installation_requests
                SET latitude=$1, longitude=$2, geo_source=$3
              WHERE id=$4 AND latitude IS NULL`,
            [g.latitude, g.longitude, g.geo_source, row.id]
          )
          .then(() => console.log(`[GEOCODE] ${row.ref} -> ${g.latitude},${g.longitude} (${g.geo_source}/${g.precision})`));
      })
      .catch((e) => console.error(`[GEOCODE] ${row.ref} failed:`, e.message));
  }

  res.json({ ok: true, ref: row.ref, serviceable, payment_method: payMethod, amount: payAmount });
}

// ── Installation payment (Cashfree) ─────────────────────────
// Public: the customer who just booked pays the ₹600 online fee for their ref.
async function installationPay(req, res) {
  if (!cf.isConfigured()) return res.status(503).json({ error: 'Online payment is unavailable right now — please choose Cash on Delivery.' });
  const ref = clean(req.params.ref);
  const r = await db.query(`SELECT id, ref, name, phone, email, payment_method, payment_status, pay_token FROM installation_requests WHERE ref = $1`, [ref]);
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found' });
  const I = r.rows[0];
  if (I.payment_status === 'paid') return res.status(409).json({ error: 'This booking is already paid' });
  if (I.payment_method === 'free') return res.status(409).json({ error: 'Installation is free for this booking' });
  const amount = INSTALL_FEE.online;
  const cfOrderId = `${ref}-${Date.now().toString(36)}`;
  // When the customer pays from the shareable pay link, return them back to that
  // page (with its token) rather than the booking form.
  const fromPayLink = (req.body && req.body.from === 'pay') && I.pay_token;
  const returnUrl = fromPayLink
    ? `https://knite.in/pay.html?ref=${encodeURIComponent(ref)}&t=${encodeURIComponent(I.pay_token)}&installpay=${encodeURIComponent(ref)}`
    : `https://knite.in/support.html?installpay=${encodeURIComponent(ref)}&phone=${String(I.phone).replace(/\D/g, '').slice(-10)}`;
  let cfOrder;
  try {
    cfOrder = await cf.createOrder({
      orderId: cfOrderId,
      amount,
      customer: { id: 'inst_' + I.id, name: I.name || 'Knite Customer', email: I.email || undefined, phone: I.phone },
      returnUrl,
      note: `Knite installation ${ref}`,
    });
  } catch (e) {
    console.error('[INSTALL PAY] createOrder failed:', e.message);
    return res.status(502).json({ error: 'Could not start payment: ' + e.message });
  }
  // Store OUR order_id (what Cashfree echoes in webhooks and accepts in getOrder) —
  // NOT cfOrder.cf_order_id (their internal numeric id), or the webhook/verify can't match.
  await db.query(
    `UPDATE installation_requests
        SET cashfree_order_id = $1, payment_method = 'online', payment_amount = $2, payment_status = 'pending', updated_at = now()
      WHERE id = $3`,
    [cfOrderId, amount, I.id]
  );
  console.log(`[INSTALL PAY] ${ref} order ${cfOrderId} ₹${amount}`);
  res.json({ ok: true, ref, cf_order_id: cfOrderId, payment_session_id: cfOrder.payment_session_id, mode: cf.MODE, amount });
}

// Public: booking details for the shareable "complete your payment" page (pay.html).
// Gated by the per-booking pay_token so sequential refs can't be enumerated to
// harvest customer data. Returns only the fields the customer needs to see.
async function installationPublic(req, res) {
  const ref = clean(req.params.ref);
  const token = clean(req.query.t);
  if (!ref || !token) return res.status(400).json({ error: 'Invalid link' });
  const r = await db.query(
    `SELECT ref, name, phone, product_name, address, city, pincode,
            preferred_date, preferred_slot, payment_status, pay_token
       FROM installation_requests WHERE ref = $1`,
    [ref]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found' });
  const I = r.rows[0];
  if (!I.pay_token || token !== I.pay_token) return res.status(403).json({ error: 'Invalid or expired link' });
  const phone = String(I.phone || '').replace(/\D/g, '');
  res.json({
    ref: I.ref,
    name: I.name,
    phone_masked: phone.length >= 5 ? phone.slice(0, 2) + '•••••' + phone.slice(-3) : null,
    product_name: I.product_name,
    address: I.address,
    city: I.city,
    pincode: I.pincode,
    preferred_date: I.preferred_date,
    preferred_slot: I.preferred_slot,
    payment_status: I.payment_status,
    amount: INSTALL_FEE.online, // online payable amount (₹600)
  });
}

// Public: verify an installation payment on return from Cashfree (server-side).
async function installationVerify(req, res) {
  if (!cf.isConfigured()) return res.status(503).json({ error: 'Payments unavailable' });
  const ref = clean((req.body && req.body.ref) || req.params.ref);
  const r = await db.query(`SELECT id, ref, cashfree_order_id, payment_status, payment_amount FROM installation_requests WHERE ref = $1`, [ref]);
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found' });
  const I = r.rows[0];
  if (I.payment_status === 'paid') return res.json({ ok: true, payment_status: 'paid', amount: Number(I.payment_amount) });
  if (!I.cashfree_order_id) return res.json({ ok: true, payment_status: I.payment_status });
  let cfData;
  try { cfData = await cf.getOrder(I.cashfree_order_id); } catch (e) { return res.status(502).json({ error: e.message }); }
  let status = I.payment_status;
  if (cfData.order_status === 'PAID') { status = 'paid'; await markInstallationPaid(I.id, cfData, 'verify'); }
  res.json({ ok: true, payment_status: status, cashfree_status: cfData.order_status, amount: Number(I.payment_amount) });
}

// Idempotently mark an installation paid (used by verify + the Cashfree webhook).
async function markInstallationPaid(id, cfData, source) {
  const r = await db.query(
    `UPDATE installation_requests
        SET payment_status = 'paid', paid_at = COALESCE(paid_at, now()),
            cashfree_payment_id = COALESCE(cashfree_payment_id, $2), updated_at = now()
      WHERE id = $1 AND payment_status <> 'paid'`,
    [id, (cfData && (cfData.cf_order_id || cfData.cf_payment_id)) || null]
  );
  if (r.rowCount) activity('installation', id, 'Customer paid the installation fee online');
  console.log(`[INSTALL PAY] marked paid id=${id} via ${source}`);
}

// Public: attach an (optional) Amazon invoice PDF to an installation booking.
//   POST /api/support/installation/:ref/invoice   { data(base64), filename }
//   The PDF is stored PRIVATELY in Google Cloud Storage; we keep only the object
//   path on the booking. Best-effort by design — the booking already exists, so a
//   storage error here never blocks it (the frontend ignores failures silently).
const MAX_INVOICE_BYTES = 10 * 1024 * 1024; // 10 MB
async function uploadInstallationInvoice(req, res) {
  const ref = clean(req.params.ref);
  const { data, filename } = req.body || {};
  if (!data) return res.status(400).json({ error: 'invoice data (base64) required' });

  // Booking numbers are guessable, so only a new booking with no invoice yet can take one.
  const r = await db.query(
    `SELECT id, ref FROM installation_requests
      WHERE ref = $1 AND invoice_name IS NULL AND created_at > now() - INTERVAL '2 hours'`, [ref]);
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found' });
  const I = r.rows[0];

  const buf = Buffer.from(String(data).replace(/^data:[^,]+,/, ''), 'base64');
  if (!buf.length) return res.status(400).json({ error: 'empty file' });
  if (buf.length > MAX_INVOICE_BYTES) return res.status(413).json({ error: 'file too large (max 10 MB)' });
  // Must be a real PDF — first bytes are "%PDF".
  if (buf.slice(0, 4).toString('latin1') !== '%PDF')
    return res.status(415).json({ error: 'Only PDF invoices are accepted' });

  const objectName = `installations/${I.ref}/invoice-${Date.now()}.pdf`;
  let up;
  try {
    up = await gcs.uploadObject(objectName, buf, 'application/pdf');
  } catch (e) {
    console.error(`[INSTALL INVOICE] upload failed for ${I.ref}:`, e.message);
    return res.status(502).json({ error: 'Could not store the invoice right now' });
  }
  await db.query(
    `UPDATE installation_requests
        SET invoice_name = $1, invoice_url = $2, invoice_filename = $3, invoice_uploaded_at = now(), updated_at = now()
      WHERE id = $4`,
    [up.name, up.gsUri, (filename || 'invoice.pdf').toString().slice(0, 200), I.id]
  );
  activity('installation', I.id, 'Customer added their invoice');
  console.log(`[INSTALL INVOICE] ${I.ref} stored ${up.gsUri} (${buf.length} bytes)`);
  res.json({ ok: true, ref: I.ref });
}

// Admin: stream a booking's stored invoice PDF (auth-gated; bucket stays private).
//   GET /api/admin/installations/:ref/invoice
async function getInstallationInvoice(req, res) {
  const ref = clean(req.params.ref);
  const r = await db.query(`SELECT invoice_name, invoice_filename FROM installation_requests WHERE ref = $1`, [ref]);
  if (!r.rowCount || !r.rows[0].invoice_name) return res.status(404).json({ error: 'No invoice on file' });
  try {
    const obj = await gcs.downloadObject(r.rows[0].invoice_name);
    res.setHeader('Content-Type', obj.contentType || 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${(r.rows[0].invoice_filename || 'invoice.pdf').replace(/[^\w.\-]/g, '_')}"`);
    res.send(obj.buffer);
  } catch (e) {
    console.error(`[INSTALL INVOICE] fetch failed for ${ref}:`, e.message);
    res.status(502).json({ error: 'Could not retrieve the invoice' });
  }
}

/**
 * POST /api/support/ticket
 * Raises a support ticket from the website. Public (no login).
 */
async function createTicket(req, res) {
  const b = req.body || {};
  const name    = clean(b.name);
  const phone   = normPhone(b.phone);
  const category = clean(b.category);
  const subject = clean(b.subject);
  const description = clean(b.description);
  const serialNo = clean(b.serial_no);
  if (!name)        return res.status(400).json({ error: 'Name is required' });
  if (phone.length < 10) return res.status(400).json({ error: 'A valid phone number is required' });
  if (!category)    return res.status(400).json({ error: 'Please choose a category' });
  if (!subject)     return res.status(400).json({ error: 'Subject is required' });
  if (!description) return res.status(400).json({ error: 'Please describe the issue' });

  const lat = Number.isFinite(parseFloat(b.latitude))  ? parseFloat(b.latitude)  : null;
  const lng = Number.isFinite(parseFloat(b.longitude)) ? parseFloat(b.longitude) : null;

  const owner = await nextOwner();
  const r = await db.query(
    `INSERT INTO support_tickets
       (ref, name, phone, email, category, serial_no, product_slug, product_name,
        order_ref, subject, description, address, city, pincode,
        latitude, longitude, maps_link, source, shop_customer_id, owner)
     VALUES ('KN-TKT-' || nextval('ticket_ref_seq'),
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'website',$17,$18)
     RETURNING ref, id, created_at`,
    [
      name, phone, clean(b.email), category, serialNo,
      clean(b.product_slug), clean(b.product_name), clean(b.order_ref),
      subject, description, clean(b.address), clean(b.city),
      (b.pincode || '').replace(/[^0-9]/g, '') || null,
      lat, lng, clean(b.maps_link),
      req.shopCustomer?.id || null, owner,
    ]
  );

  const row = r.rows[0];
  logStatusEvent('ticket', row.id, row.ref, owner, 'open', 'website');
  alertNew('ticket', row.id);
  console.log(`[SUPPORT TICKET] ${row.ref} name=${name} phone=${phone} category=${category} serial=${serialNo} owner=${owner}`);

  if (lat != null && lng != null) {
    // Customer shared a precise location (Maps link / current location).
    db.query(`UPDATE support_tickets SET geo_source='pin' WHERE id=$1`, [row.id]).catch(() => {});
  } else {
    // No location → derive approximate coordinates from the typed address IN THE
    // BACKGROUND (never blocks the form), so a technician can still be dispatched.
    geocoder
      .geocodeInstallation({ address: clean(b.address), city: clean(b.city), pincode: (b.pincode || '').replace(/[^0-9]/g, '') })
      .then((g) => {
        if (!g) return;
        return db
          .query(
            `UPDATE support_tickets
                SET latitude=$1, longitude=$2, geo_source=$3
              WHERE id=$4 AND latitude IS NULL`,
            [g.latitude, g.longitude, g.geo_source, row.id]
          )
          .then(() => console.log(`[GEOCODE] ${row.ref} -> ${g.latitude},${g.longitude} (${g.geo_source}/${g.precision})`));
      })
      .catch((e) => console.error(`[GEOCODE] ${row.ref} failed:`, e.message));
  }

  res.json({ ok: true, ref: row.ref });
}

// ── VOICE-AGENT WEBHOOKS (Servum AI) ─────────────────────────
// Public endpoints the voice agent calls. Auth via ?key= or x-webhook-key header.
function voiceKeyOk(req) {
  const k = req.query.key || req.headers['x-webhook-key'];
  return !!process.env.WEBHOOK_VOICE_KEY && k === process.env.WEBHOOK_VOICE_KEY;
}

// POST /api/webhooks/voice   { type: "installation" | "support_ticket", whatsapp_number|phone, ... }
// Single endpoint; `type` decides whether an installation request or a support ticket is created.
async function voiceWebhook(req, res) {
  if (!voiceKeyOk(req)) return res.status(401).json({ error: 'unauthorized' });
  const b = req.body || {};
  const type = String(b.type || '').toLowerCase().replace(/[^a-z]/g, '');
  const phone = normPhone(b.whatsapp_number || b.phone || b.mobile || b.whatsapp);
  if (phone.length < 10) return res.status(400).json({ error: 'whatsapp_number (or phone) is required' });
  const name = clean(b.name || b.customer_name) || 'Voice caller';

  if (['installation', 'install', 'installationrequest'].includes(type)) {
    const notes = ['Installation request via voice agent.',
      b.delivered != null ? 'Delivered: ' + b.delivered : '',
      clean(b.delivered_when) ? 'When: ' + clean(b.delivered_when) : '',
      clean(b.notes)].filter(Boolean).join(' ');
    const vOwner = await nextOwner();
    const r = await db.query(
      `INSERT INTO installation_requests (ref, name, phone, order_ref, notes, source, owner)
       VALUES ('KN-INST-' || nextval('installation_ref_seq'), $1,$2,$3,$4,'voice-agent',$5)
       RETURNING ref, id`,
      [name, phone, clean(b.order_id || b.amazon_order_id), notes, vOwner]
    );
    logStatusEvent('installation', r.rows[0].id, r.rows[0].ref, vOwner, 'new', 'voice-agent');
    alertNew('installation', r.rows[0].id);
    console.log(`[VOICE WEBHOOK] installation ${r.rows[0].ref} phone=${phone} owner=${vOwner}`);
    return res.json({ ok: true, type: 'installation', ref: r.rows[0].ref, id: r.rows[0].id });
  }

  if (['supportticket', 'support', 'ticket', 'service', 'servicerequest'].includes(type)) {
    const problem = clean(b.problem || b.issue || b.description) || 'Reported via voice agent (no detail captured).';
    const model = clean(b.model || b.product || b.product_name);
    const vOwner = await nextOwner();
    const r = await db.query(
      `INSERT INTO support_tickets (ref, name, phone, category, product_name, subject, description, source, owner)
       VALUES ('KN-TKT-' || nextval('ticket_ref_seq'), $1,$2,'other',$3,$4,$5,'voice-agent',$6)
       RETURNING ref, id`,
      [name, phone, model, model ? (model + ' — reported via voice') : 'Voice support request', problem, vOwner]
    );
    logStatusEvent('ticket', r.rows[0].id, r.rows[0].ref, vOwner, 'open', 'voice-agent');
    alertNew('ticket', r.rows[0].id);
    console.log(`[VOICE WEBHOOK] ticket ${r.rows[0].ref} phone=${phone} model=${model || '-'} owner=${vOwner}`);
    return res.json({ ok: true, type: 'support_ticket', ref: r.rows[0].ref, id: r.rows[0].id });
  }

  return res.status(400).json({ error: 'type must be "installation" or "support_ticket"' });
}

// ── ADMIN ───────────────────────────────────────────────────
async function adminListInstallations(req, res) {
  const { status, owner, limit = 2000 } = req.query;
  // 'active' = the default view: everything except completed/cancelled.
  const conds = [];
  const params = [];
  if (status === 'active') {
    conds.push(`i.status IN ('new','contacted','scheduled')`);
  } else if (status) {
    params.push(status);
    conds.push(`i.status = $${params.length}`);
  }
  const ownerF = normOwner(owner);
  if (ownerF) { params.push(ownerF); conds.push(`i.owner = $${params.length}`); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const r = await db.query(
    `SELECT i.*, z.name AS zone_name,
            a.tech_name  AS assigned_tech_name,
            a.tech_phone AS assigned_tech_phone,
            a.assigned_at,
            a.assigned_by,
            ${READING('installation')} i.id) AS water,
            (SELECT COALESCE(SUM(amount),0) FROM entity_payments p WHERE p.entity_type='installation' AND p.entity_id=i.id) AS paid_total
       FROM installation_requests i
       LEFT JOIN zones z ON z.id = i.zone_id
       LEFT JOIN LATERAL (
         SELECT tech_name, tech_phone, assigned_at, assigned_by
           FROM installation_assignments aa
          WHERE aa.installation_id = i.id
          ORDER BY aa.assigned_at DESC
          LIMIT 1
       ) a ON true
       ${where}
       ORDER BY i.created_at DESC
       LIMIT ${parseInt(limit)}`,
    params
  );
  res.json(r.rows.map(x => ({ ...x, reading_url: water.linkFor(x.ref) })));
}

// Assign a technician (registered tech or RO service lead) to an installation request.
async function assignInstallationTechnician(req, res) {
  if (!clean(req.body?.tech_name)) return res.status(400).json({ error: 'Technician name is required' });
  const inst = await db.query(`SELECT * FROM installation_requests WHERE id = $1`, [req.params.id]);
  if (!inst.rowCount) return res.status(404).json({ error: 'Installation request not found' });
  res.json({ ok: true, ...await assignTech(inst.rows[0], req.body, req.adminUser?.username || 'admin') });
}

// Also used by orderTechController.js (Shop Orders). I: the row of installation_requests. Returns the assignment and the WhatsApp link for the technician.
async function assignTech(I, b, by) {
  const installId = I.id, techName = clean(b.tech_name);

  // b.again: the same technician gets the details once more, which is not another job
  const r = b.again ? { rows: [null] } : await db.query(
    `INSERT INTO installation_assignments
       (installation_id, installation_ref, place_id, tech_name, tech_phone,
        tech_address, tech_city, source, assigned_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING id, tech_name, tech_phone, assigned_by, assigned_at`,
    [
      installId, I.ref, clean(b.place_id), techName, clean(b.tech_phone),
      clean(b.tech_address), clean(b.tech_city), clean(b.source),
      by,
    ]
  );
  // Once a technician is assigned, move the request to 'scheduled' (unless already installed/cancelled).
  await db.query(
    `UPDATE installation_requests SET status = 'scheduled'
      WHERE id = $1 AND status IN ('new','contacted')`,
    [installId]
  );
  if (I.status === 'new' || I.status === 'contacted') {
    logStatusEvent('installation', installId, I.ref, I.owner, 'scheduled', by);
  }

  // Installation charges are entered by the admin at assign time: save them so the
  // technician message carries them AND the later customer notification reuses them.
  const charge = (clean(b.installation_charge) || '').replace(/[^0-9.]/g, '');
  if (charge) {
    await db.query(`UPDATE installation_requests SET installation_charge = $1 WHERE id = $2`, [charge, installId]);
  }
  // Remember the technician-side language for this installation (reused for all tech messages).
  const techLang = clean(b.lang);
  if (techLang) {
    await db.query(`UPDATE installation_requests SET tech_lang = $1 WHERE id = $2`, [techLang, installId]);
  }

  // If this was a manually-entered ("custom") technician, also keep them in the
  // custom_technicians roster (deduped by canonical phone) for reuse/lookup later.
  if (clean(b.source) === 'custom') {
    let canon = (clean(b.tech_phone) || '').replace(/\D/g, '');
    if (canon.length === 10) canon = '91' + canon;
    if (canon) {
      try {
        await db.query(
          `INSERT INTO custom_technicians (name, phone, raw_phone, city, address, added_by)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (phone) DO UPDATE
             SET name             = COALESCE(NULLIF(EXCLUDED.name, ''), custom_technicians.name),
                 raw_phone        = EXCLUDED.raw_phone,
                 city             = COALESCE(NULLIF(EXCLUDED.city, ''), custom_technicians.city),
                 address          = COALESCE(NULLIF(EXCLUDED.address, ''), custom_technicians.address),
                 times_assigned   = custom_technicians.times_assigned + 1,
                 last_assigned_at = now()`,
          [techName, canon, clean(b.tech_phone), clean(b.tech_city), clean(b.tech_address),
           by]
        );
      } catch (e) {
        console.error('[CUSTOM_TECH] roster upsert failed:', e.message);
      }
    }
  }

  // Build a pre-filled WhatsApp message to the technician with the customer's details.
  let waNum = (clean(b.tech_phone) || '').replace(/\D/g, '');
  if (waNum.length === 10) waNum = '91' + waNum;
  const pdate = I.preferred_date ? new Date(I.preferred_date).toISOString().slice(0, 10) : '';
  const loc = b.map_link || I.maps_link
    || (I.latitude && I.longitude ? `https://maps.google.com/?q=${I.latitude},${I.longitude}` : '');
  const addr = I.address
    ? `${I.address}${I.city ? ', ' + I.city : ''}${I.pincode ? ' - ' + I.pincode : ''}`
    : (I.pincode ? I.pincode : '');
  let message = [
    `*Knite — New Installation Request ${I.ref}*`,
    '',
    `Customer: ${I.name}`,
    `Phone: ${I.phone}`,
    addr ? `Address: ${addr}` : '',
    loc ? `Location: ${loc}` : '',
    (pdate || I.preferred_slot) ? `Preferred: ${[pdate, I.preferred_slot].filter(Boolean).join(' ')}` : '',
    I.product_name ? `Product: ${I.product_name}` : '',
    I.serial_no ? `Serial: ${I.serial_no}` : '',
    I.notes ? `Notes: ${I.notes}` : '',
    charge ? `Installation charges: ₹${charge}` : b.nothing || '',
    '',
    `Please confirm if you can take this installation. — Team Knite`,
  ].filter(Boolean).join('\n');
  // Optionally translate the whole message into the admin-chosen language (best-effort).
  message = await withReadingLink(await translator.translate(message, clean(b.lang)), I.ref, clean(b.lang));
  // The admin sends the details manually via WhatsApp (reliable, no first-contact
  // throttle): we always return a wa.me link pre-filled with the customer's details.
  const whatsapp_url = waNum ? `https://wa.me/${waNum}?text=${encodeURIComponent(message)}` : null;

  console.log(`[SUPPORT ASSIGN] ${I.ref} -> ${techName} (${clean(b.tech_phone) || '–'}) by ${by}`);
  return { assignment: r.rows[0], whatsapp_url };
}

// Admin: translate a WhatsApp message body into a chosen language (best-effort).
async function translateMessage(req, res) {
  const text = (req.body && req.body.text) || '';
  const lang = (req.body && req.body.lang) || '';
  if (!text) return res.status(400).json({ error: 'text required' });
  const translated = await translator.translate(text, lang);
  res.json({ ok: true, text: translated, lang });
}

async function adminUpdateInstallation(req, res) {
  const { status, admin_notes, installation_charge, product_slug, product_name, tech_lang, cust_lang, owner } = req.body;
  const charge = (installation_charge === undefined || installation_charge === null || installation_charge === '')
    ? null
    : String(installation_charge).replace(/[^0-9.]/g, '') || null;
  const ownerF = owner === undefined ? null : normOwner(owner);
  const cur = await db.query(`SELECT ref, status, owner FROM installation_requests WHERE id = $1`, [req.params.id]);
  const C = cur.rows[0];
  await db.query(
    `UPDATE installation_requests
        SET status = COALESCE($1, status),
            admin_notes = COALESCE($2, admin_notes),
            installation_charge = COALESCE($3, installation_charge),
            product_slug = COALESCE($4, product_slug),
            product_name = COALESCE($5, product_name),
            tech_lang = COALESCE($6, tech_lang),
            cust_lang = COALESCE($7, cust_lang),
            owner = COALESCE($8, owner),
            updated_at = now()
      WHERE id = $9`,
    [status || null, admin_notes === undefined ? null : String(admin_notes).slice(0, 2000), charge, clean(product_slug), clean(product_name),
     clean(tech_lang), clean(cust_lang), ownerF, req.params.id]
  );
  if (C && status && status !== C.status) {
    logStatusEvent('installation', req.params.id, C.ref, ownerF || C.owner, status, req.adminUser?.username || 'admin');
  }
  res.json({ ok: true });
}

// Admin: permanently delete an installation request + its related records.
// installation_assignments cascade via FK; status_events / entity_payments are
// soft refs we clear explicitly; the GCS invoice (if any) is removed best-effort.
async function deleteInstallation(req, res) {
  const id = req.params.id;
  const r = await db.query(`SELECT ref, invoice_name FROM installation_requests WHERE id = $1`, [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Installation not found' });
  const I = r.rows[0];
  if (I.invoice_name) { gcs.deleteObject(I.invoice_name).catch((e) => console.error('[INSTALL DELETE] GCS invoice cleanup failed:', e.message)); }
  await db.query(`DELETE FROM status_events   WHERE entity_type = 'installation' AND entity_id = $1`, [id]);
  await db.query(`DELETE FROM entity_payments WHERE entity_type = 'installation' AND entity_id = $1`, [id]);
  await db.query(`DELETE FROM installation_requests WHERE id = $1`, [id]); // cascades installation_assignments
  console.log(`[INSTALL DELETE] ${I.ref} (id=${id}) by ${req.adminUser?.username || 'admin'}`);
  res.json({ ok: true, ref: I.ref });
}

// Admin: record that a WhatsApp communication was sent (state tracking per installation).
async function logCommunication(req, res) {
  const type = (req.body && req.body.type) || '';
  const col = { notify: 'notified_at', ask_status: 'status_asked_at', review: 'review_sent_at', site_review: 'site_review_sent_at' }[type];
  if (!col) return res.status(400).json({ error: 'invalid communication type' });
  await db.query(
    `UPDATE installation_requests SET ${col} = now(), updated_at = now() WHERE id = $1`,
    [req.params.id]
  );
  console.log(`[SUPPORT COMM] ${req.params.id} ${type} by ${req.adminUser?.username || 'admin'}`);
  res.json({ ok: true, type, at: new Date().toISOString() });
}

// Admin: on-demand geocode an installation's typed address → store approx coords.
// Used for requests submitted without a map pin (or where a prior geocode failed).
async function geocodeInstallationRequest(req, res) {
  const inst = await db.query(
    `SELECT id, ref, address, city, pincode FROM installation_requests WHERE id = $1`,
    [req.params.id]
  );
  if (!inst.rowCount) return res.status(404).json({ error: 'Installation request not found' });
  const I = inst.rows[0];
  const g = await geocoder.geocodeInstallation({ address: I.address, city: I.city, pincode: I.pincode });
  if (!g) {
    return res.status(422).json({ error: 'Could not resolve coordinates for this address' + (geocoder.hasKey ? '' : ' (geocoding key not configured)') });
  }
  await db.query(
    `UPDATE installation_requests SET latitude=$1, longitude=$2, geo_source=$3 WHERE id=$4`,
    [g.latitude, g.longitude, g.geo_source, I.id]
  );
  console.log(`[GEOCODE ADMIN] ${I.ref} -> ${g.latitude},${g.longitude} (${g.geo_source}/${g.precision})`);
  res.json({ ok: true, latitude: g.latitude, longitude: g.longitude, geo_source: g.geo_source, precision: g.precision });
}

async function adminListTickets(req, res) {
  const { status, owner, limit = 2000 } = req.query;
  const conds = [];
  const params = [];
  if (status === 'active') conds.push(`status IN ('open','in_progress','waiting')`);
  else if (status) { params.push(status); conds.push(`status = $${params.length}`); }
  const ownerF = normOwner(owner);
  if (ownerF) { params.push(ownerF); conds.push(`owner = $${params.length}`); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const r = await db.query(
    `SELECT support_tickets.*,
            ${READING('ticket')} support_tickets.id) AS water,
            (SELECT COALESCE(SUM(amount),0) FROM entity_payments p WHERE p.entity_type='ticket' AND p.entity_id=support_tickets.id) AS paid_total
       FROM support_tickets ${where} ORDER BY created_at DESC LIMIT ${parseInt(limit)}`,
    params
  );
  res.json(r.rows.map(x => ({ ...x, reading_url: water.linkFor(x.ref) })));
}

async function adminUpdateTicket(req, res) {
  const { status, priority, admin_notes, owner } = req.body;
  const ownerF = owner === undefined ? null : normOwner(owner);
  const cur = await db.query(`SELECT ref, status, owner FROM support_tickets WHERE id = $1`, [req.params.id]);
  const C = cur.rows[0];
  await db.query(
    `UPDATE support_tickets
        SET status = COALESCE($1, status),
            priority = COALESCE($2, priority),
            admin_notes = COALESCE($3, admin_notes),
            owner = COALESCE($5, owner),
            updated_at = now()
      WHERE id = $4`,
    [status || null, priority || null,
     admin_notes === undefined ? null : String(admin_notes).slice(0, 2000),
     req.params.id, ownerF]
  );
  if (C && status && status !== C.status) {
    logStatusEvent('ticket', req.params.id, C.ref, ownerF || C.owner, status, req.adminUser?.username || 'admin');
  }
  res.json({ ok: true });
}

/**
 * GET /api/admin/installations/:id/technicians
 * For an installation request, list who can service its pincode:
 *   - Registered technicians whose zone covers the exact pincode, or a nearby
 *     zone (same 3-digit sorting-district prefix).
 *   - RO service providers (ro_service_leads) at the exact pincode, then nearby
 *     (same zone pincodes / prefix), ranked by rating — the wider dispatch pool.
 */
async function getInstallationTechnicians(req, res) {
  const reqR = await db.query(
    `SELECT i.ref, i.pincode, i.serviceable, i.zone_id,
            z.name AS zone_name, z.pincodes AS zone_pincodes
       FROM installation_requests i
       LEFT JOIN zones z ON z.id = i.zone_id
      WHERE i.id = $1`,
    [req.params.id]
  );
  const ir = reqR.rows[0];
  if (!ir) return res.status(404).json({ error: 'Installation request not found' });

  const pincode = (ir.pincode || '').replace(/[^0-9]/g, '') || null;
  const prefix = pincode ? pincode.slice(0, 3) : null;
  const zonePincodes = (ir.zone_pincodes && ir.zone_pincodes.length) ? ir.zone_pincodes : null;

  let technicians = [], partners = [];

  if (pincode) {
    // 1) Registered technicians — exact zone or nearby (same 3-digit prefix)
    const t = await db.query(
      `SELECT t.id, t.name, t.phone, t.rating, t.jobs_completed,
              bool_or($1 = ANY(z.pincodes)) AS serves_exact,
              array_agg(DISTINCT z.name) AS zones,
              bool_or(tz.is_home) AS is_home
         FROM technicians t
         JOIN technician_zones tz ON tz.technician_id = t.id
         JOIN zones z ON z.id = tz.zone_id AND z.is_active = true
        WHERE t.is_active = true AND t.is_verified = true
        GROUP BY t.id
       HAVING bool_or($1 = ANY(z.pincodes))
           OR bool_or(EXISTS (SELECT 1 FROM unnest(z.pincodes) p WHERE left(p, 3) = $2))
        ORDER BY bool_or($1 = ANY(z.pincodes)) DESC, bool_or(tz.is_home) DESC, t.rating DESC NULLS LAST`,
      [pincode, prefix]
    );
    technicians = t.rows.map(r => ({
      id: r.id, name: r.name, phone: r.phone, rating: r.rating,
      jobs_completed: r.jobs_completed, zones: r.zones, is_home: r.is_home,
      match: r.serves_exact ? 'exact' : 'nearby',
    }));

    // 2) Service providers (ro_service_leads) — exact pincode, then nearby
    const cols = `id, business_name, phone, intl_phone, full_address, city, pincode, rating, total_ratings, google_maps_link`;
    const exact = await db.query(
      `SELECT ${cols} FROM ro_service_leads
        WHERE pincode = $1 AND business_status = 'OPERATIONAL'
        ORDER BY rating DESC NULLS LAST, total_ratings DESC NULLS LAST LIMIT 8`,
      [pincode]
    );
    const nearby = await db.query(
      `SELECT ${cols} FROM ro_service_leads
        WHERE business_status = 'OPERATIONAL' AND pincode <> $1
          AND ( ($2::text[] IS NOT NULL AND pincode = ANY($2)) OR left(pincode, 3) = $3 )
        ORDER BY rating DESC NULLS LAST, total_ratings DESC NULLS LAST LIMIT 15`,
      [pincode, zonePincodes, prefix]
    );
    partners = [
      ...exact.rows.map(r => ({ ...r, match: 'exact' })),
      ...nearby.rows.map(r => ({ ...r, match: 'nearby' })),
    ];
  }

  res.json({
    request: { ref: ir.ref, pincode, zone: ir.zone_name || null, serviceable: ir.serviceable },
    technicians,
    partners,
  });
}

// Admin: permanently delete a support ticket + its related records. The tech
// assignment is stored inline on the ticket; status_events / entity_payments are
// soft refs we clear explicitly.
async function deleteTicket(req, res) {
  const id = req.params.id;
  const r = await db.query(`SELECT ref FROM support_tickets WHERE id = $1`, [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Ticket not found' });
  await db.query(`DELETE FROM status_events   WHERE entity_type = 'ticket' AND entity_id = $1`, [id]);
  await db.query(`DELETE FROM entity_payments WHERE entity_type = 'ticket' AND entity_id = $1`, [id]);
  await db.query(`DELETE FROM support_tickets WHERE id = $1`, [id]);
  console.log(`[TICKET DELETE] ${r.rows[0].ref} (id=${id}) by ${req.adminUser?.username || 'admin'}`);
  res.json({ ok: true, ref: r.rows[0].ref });
}

/**
 * GET /api/admin/tickets/:id/technicians
 * For a support ticket, list who can service its pincode. Same pool as the
 * installation version, but tickets carry no service zone — pincode/prefix only.
 */
async function getTicketTechnicians(req, res) {
  const tR = await db.query(`SELECT ref, pincode FROM support_tickets WHERE id = $1`, [req.params.id]);
  const tk = tR.rows[0];
  if (!tk) return res.status(404).json({ error: 'Support ticket not found' });

  const pincode = (tk.pincode || '').replace(/[^0-9]/g, '') || null;
  const prefix = pincode ? pincode.slice(0, 3) : null;

  let technicians = [], partners = [];
  if (pincode) {
    // 1) Registered technicians — exact zone or nearby (same 3-digit prefix)
    const t = await db.query(
      `SELECT t.id, t.name, t.phone, t.rating, t.jobs_completed,
              bool_or($1 = ANY(z.pincodes)) AS serves_exact,
              array_agg(DISTINCT z.name) AS zones,
              bool_or(tz.is_home) AS is_home
         FROM technicians t
         JOIN technician_zones tz ON tz.technician_id = t.id
         JOIN zones z ON z.id = tz.zone_id AND z.is_active = true
        WHERE t.is_active = true AND t.is_verified = true
        GROUP BY t.id
       HAVING bool_or($1 = ANY(z.pincodes))
           OR bool_or(EXISTS (SELECT 1 FROM unnest(z.pincodes) p WHERE left(p, 3) = $2))
        ORDER BY bool_or($1 = ANY(z.pincodes)) DESC, bool_or(tz.is_home) DESC, t.rating DESC NULLS LAST`,
      [pincode, prefix]
    );
    technicians = t.rows.map(r => ({
      id: r.id, name: r.name, phone: r.phone, rating: r.rating,
      jobs_completed: r.jobs_completed, zones: r.zones, is_home: r.is_home,
      match: r.serves_exact ? 'exact' : 'nearby',
    }));

    // 2) Service providers (ro_service_leads) — exact pincode, then nearby prefix
    const cols = `id, business_name, phone, intl_phone, full_address, city, pincode, rating, total_ratings, google_maps_link`;
    const exact = await db.query(
      `SELECT ${cols} FROM ro_service_leads
        WHERE pincode = $1 AND business_status = 'OPERATIONAL'
        ORDER BY rating DESC NULLS LAST, total_ratings DESC NULLS LAST LIMIT 8`,
      [pincode]
    );
    const nearby = await db.query(
      `SELECT ${cols} FROM ro_service_leads
        WHERE business_status = 'OPERATIONAL' AND pincode <> $1 AND left(pincode, 3) = $2
        ORDER BY rating DESC NULLS LAST, total_ratings DESC NULLS LAST LIMIT 15`,
      [pincode, prefix]
    );
    partners = [
      ...exact.rows.map(r => ({ ...r, match: 'exact' })),
      ...nearby.rows.map(r => ({ ...r, match: 'nearby' })),
    ];
  }

  res.json({ request: { ref: tk.ref, pincode, zone: null, serviceable: null }, technicians, partners });
}

// Assign a technician (registered tech or RO service lead) to a support ticket.
// Mirrors assignInstallationTechnician: records the assignment on the ticket and
// returns a pre-filled WhatsApp link that sends the customer + issue details to
// the technician.
async function assignTicketTechnician(req, res) {
  const ticketId = req.params.id;
  const b = req.body || {};
  const techName = clean(b.tech_name);
  if (!techName) return res.status(400).json({ error: 'Technician name is required' });

  const tR = await db.query(`SELECT * FROM support_tickets WHERE id = $1`, [ticketId]);
  if (!tR.rowCount) return res.status(404).json({ error: 'Support ticket not found' });
  const T = tR.rows[0];

  const techPhone = clean(b.tech_phone);
  const techLang = clean(b.lang);
  // Visit charges entered by the admin at assign time: saved so the technician message
  // carries them AND the later customer notification can reuse them.
  const charge = (clean(b.visit_charge) || '').replace(/[^0-9.]/g, '') || null;
  // Record assignment on the ticket; move open → in_progress (leave resolved/closed as-is).
  await db.query(
    `UPDATE support_tickets
        SET assigned_tech_name = $1, assigned_tech_phone = $2,
            assigned_at = now(), assigned_by = $3,
            tech_lang = COALESCE($4, tech_lang),
            visit_charge = COALESCE($5, visit_charge),
            status = CASE WHEN status = 'open' THEN 'in_progress' ELSE status END,
            updated_at = now()
      WHERE id = $6`,
    [techName, techPhone, req.adminUser?.username || 'admin', techLang || null, charge, ticketId]
  );
  if (T.status === 'open') {
    logStatusEvent('ticket', ticketId, T.ref, T.owner, 'in_progress', req.adminUser?.username || 'admin');
  }

  // Keep manually-entered ("custom") technicians in the roster for reuse/lookup.
  if (clean(b.source) === 'custom') {
    let canon = (techPhone || '').replace(/\D/g, '');
    if (canon.length === 10) canon = '91' + canon;
    if (canon) {
      try {
        await db.query(
          `INSERT INTO custom_technicians (name, phone, raw_phone, city, address, added_by)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (phone) DO UPDATE
             SET name             = COALESCE(NULLIF(EXCLUDED.name, ''), custom_technicians.name),
                 raw_phone        = EXCLUDED.raw_phone,
                 city             = COALESCE(NULLIF(EXCLUDED.city, ''), custom_technicians.city),
                 address          = COALESCE(NULLIF(EXCLUDED.address, ''), custom_technicians.address),
                 times_assigned   = custom_technicians.times_assigned + 1,
                 last_assigned_at = now()`,
          [techName, canon, techPhone, clean(b.tech_city), clean(b.tech_address),
           req.adminUser?.username || 'admin']
        );
      } catch (e) { console.error('[CUSTOM_TECH] ticket roster upsert failed:', e.message); }
    }
  }

  // Build a pre-filled WhatsApp message to the technician with the customer + issue.
  let waNum = (techPhone || '').replace(/\D/g, '');
  if (waNum.length === 10) waNum = '91' + waNum;
  const loc = T.maps_link
    || (T.latitude && T.longitude ? `https://maps.google.com/?q=${T.latitude},${T.longitude}` : '');
  const addr = T.address
    ? `${T.address}${T.city ? ', ' + T.city : ''}${T.pincode ? ' - ' + T.pincode : ''}`
    : (T.pincode ? T.pincode : '');
  let message = [
    `*Knite — Service Request ${T.ref}*`,
    '',
    `Customer: ${T.name}`,
    `Phone: ${T.phone}`,
    addr ? `Address: ${addr}` : '',
    loc ? `Location: ${loc}` : '',
    T.category ? `Issue: ${String(T.category).replace(/_/g, ' ')}` : '',
    T.subject ? `Subject: ${T.subject}` : '',
    T.description ? `Details: ${T.description}` : '',
    T.product_name ? `Product: ${T.product_name}` : '',
    T.serial_no ? `Serial: ${T.serial_no}` : '',
    charge ? `Visit charges: ₹${charge}` : '',
    '',
    `Please confirm if you can take this service visit. — Team Knite`,
  ].filter(Boolean).join('\n');
  message = await withReadingLink(await translator.translate(message, techLang), T.ref, techLang);
  const whatsapp_url = waNum ? `https://wa.me/${waNum}?text=${encodeURIComponent(message)}` : null;

  console.log(`[TICKET ASSIGN] ${T.ref} -> ${techName} (${techPhone || '–'}) by ${req.adminUser?.username || 'admin'}`);
  res.json({
    ok: true,
    assignment: { tech_name: techName, tech_phone: techPhone, assigned_by: req.adminUser?.username || 'admin' },
    whatsapp_url,
  });
}

// Admin: on-demand geocode a ticket's typed address → store approx coords.
// For tickets submitted without a precise location (or where a prior geocode failed).
async function geocodeTicketRequest(req, res) {
  const tR = await db.query(
    `SELECT id, ref, address, city, pincode FROM support_tickets WHERE id = $1`,
    [req.params.id]
  );
  if (!tR.rowCount) return res.status(404).json({ error: 'Support ticket not found' });
  const T = tR.rows[0];
  const g = await geocoder.geocodeInstallation({ address: T.address, city: T.city, pincode: T.pincode });
  if (!g) {
    return res.status(422).json({ error: 'Could not resolve coordinates for this address' + (geocoder.hasKey ? '' : ' (geocoding key not configured)') });
  }
  await db.query(
    `UPDATE support_tickets SET latitude=$1, longitude=$2, geo_source=$3 WHERE id=$4`,
    [g.latitude, g.longitude, g.geo_source, T.id]
  );
  console.log(`[GEOCODE ADMIN] ${T.ref} -> ${g.latitude},${g.longitude} (${g.geo_source}/${g.precision})`);
  res.json({ ok: true, latitude: g.latitude, longitude: g.longitude, geo_source: g.geo_source, precision: g.precision });
}

// Admin: a customer's full history, matched by mobile number (last 10 digits, so
// 91-prefix / formatting differences don't matter). Returns their installation
// requests and support tickets, newest first — for the ticket "History" popup.
async function customerHistory(req, res) {
  const last10 = String(req.query.phone || '').replace(/\D/g, '').slice(-10);
  if (last10.length < 10) return res.status(400).json({ error: 'A valid phone number is required' });

  const installations = await db.query(
    `SELECT i.ref, i.created_at, i.status, i.product_name,
            i.address, i.city, i.pincode, i.installation_charge,
            a.tech_name AS assigned_tech_name
       FROM installation_requests i
       LEFT JOIN LATERAL (
         SELECT tech_name FROM installation_assignments aa
          WHERE aa.installation_id = i.id
          ORDER BY aa.assigned_at DESC LIMIT 1
       ) a ON true
      WHERE right(regexp_replace(i.phone, '\\D', '', 'g'), 10) = $1
      ORDER BY i.created_at DESC`,
    [last10]
  );
  const tickets = await db.query(
    `SELECT ref, created_at, status, category, subject, visit_charge, assigned_tech_name
       FROM support_tickets
      WHERE right(regexp_replace(phone, '\\D', '', 'g'), 10) = $1
      ORDER BY created_at DESC`,
    [last10]
  );
  res.json({ phone: last10, installations: installations.rows, tickets: tickets.rows });
}

// Admin: ops matrix — counts by owner × status for installations and tickets,
// plus average durations between key milestones (from the status_events audit log).
async function opsMetrics(req, res) {
  const byOwnerStatus = async (table) => (await db.query(
    `SELECT COALESCE(owner,'Unassigned') AS owner, status, COUNT(*)::int AS n FROM ${table} GROUP BY owner, status`
  )).rows;
  const avgDur = async (etype, from, to) => {
    const r = await db.query(
      `WITH o AS (SELECT entity_id, MIN(changed_at) t FROM status_events WHERE entity_type=$1 AND status=$2 GROUP BY entity_id),
            d AS (SELECT entity_id, MIN(changed_at) t FROM status_events WHERE entity_type=$1 AND status=$3 GROUP BY entity_id)
       SELECT ROUND(AVG(EXTRACT(EPOCH FROM (d.t - o.t))/3600.0)::numeric, 1) AS avg_h, COUNT(*)::int AS n
         FROM o JOIN d ON d.entity_id = o.entity_id WHERE d.t >= o.t`,
      [etype, from, to]
    );
    return { avg_hours: r.rows[0].avg_h != null ? Number(r.rows[0].avg_h) : null, n: r.rows[0].n };
  };
  const [instOS, tktOS] = await Promise.all([
    byOwnerStatus('installation_requests'),
    byOwnerStatus('support_tickets'),
  ]);
  const [iSched, iInst, tRes, tClosed] = await Promise.all([
    avgDur('installation', 'new', 'scheduled'),
    avgDur('installation', 'new', 'installed'),
    avgDur('ticket', 'open', 'resolved'),
    avgDur('ticket', 'open', 'closed'),
  ]);
  res.json({
    owners: OWNERS,
    installations: {
      statuses: ['new', 'contacted', 'scheduled', 'installed', 'cancelled'],
      by_owner_status: instOS, total: instOS.reduce((s, x) => s + x.n, 0),
      durations: { new_to_scheduled: iSched, new_to_installed: iInst },
    },
    tickets: {
      statuses: ['open', 'in_progress', 'waiting', 'resolved', 'closed'],
      by_owner_status: tktOS, total: tktOS.reduce((s, x) => s + x.n, 0),
      durations: { open_to_resolved: tRes, open_to_closed: tClosed },
    },
  });
}

// ── Payments WE make for an installation/ticket (technician payout, parts,
// travel, etc.) — a running log per record, each with an amount + reason. ──
const payEntity = (v) => (v === 'ticket' ? 'ticket' : 'installation');

async function listPayments(req, res) {
  const etype = payEntity(req.query.entity_type);
  const id = clean(req.query.entity_id);
  if (!id) return res.status(400).json({ error: 'entity_id is required' });
  const r = await db.query(
    `SELECT id, amount, reason, created_by, created_at
       FROM entity_payments WHERE entity_type=$1 AND entity_id=$2 ORDER BY created_at DESC`,
    [etype, id]
  );
  const total = r.rows.reduce((s, x) => s + Number(x.amount || 0), 0);
  res.json({ payments: r.rows, total });
}

async function addPayment(req, res) {
  const b = req.body || {};
  const etype = payEntity(b.entity_type);
  const id = clean(b.entity_id);
  const amount = parseFloat(String(b.amount == null ? '' : b.amount).replace(/[^0-9.]/g, ''));
  if (!id) return res.status(400).json({ error: 'entity_id is required' });
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'A valid amount is required' });
  const r = await db.query(
    `INSERT INTO entity_payments (entity_type, entity_id, ref, amount, reason, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, amount, reason, created_by, created_at`,
    [etype, id, clean(b.ref), amount, clean(b.reason), req.adminUser?.username || 'admin']
  );
  console.log(`[PAYMENT] ${etype} ${clean(b.ref) || id} ₹${amount} by ${req.adminUser?.username || 'admin'} — ${clean(b.reason) || ''}`);
  res.json({ ok: true, payment: r.rows[0] });
}

async function deletePayment(req, res) {
  await db.query(`DELETE FROM entity_payments WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
}

// Warranty length (months) inferred from a product's NAME, used as a fallback when
// no product_slug resolves a catalogue row (e.g. the Amazon-only Aqua Flux, or
// installations where the customer didn't pick a specific model).
//   Aqua Flux / Flux / Core → 12mo · Shield / Prime → 24mo · Edge → 48mo
const warrantyFromName = (name) => {
  const n = String(name || '').toLowerCase();
  if (n.includes('edge')) return 48;
  if (n.includes('shield') || n.includes('prime')) return 24;
  if (n.includes('flux') || n.includes('core') || n.includes('aqua')) return 12;
  return null;
};

// Public: warranty lookup by mobile number — pulls the customer's products from
// website orders + installation bookings and computes each warranty's expiry.
async function warrantyCheck(req, res) {
  const last10 = String(req.query.phone || '').replace(/\D/g, '').slice(-10);
  if (last10.length < 10) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number' });

  const orders = await db.query(
    `SELECT o.order_number AS reference, o.created_at AS purchase_date,
            i.product_name, p.slug AS product_slug, p.warranty_months
       FROM shop_orders o
       JOIN shop_order_items i ON i.order_id = o.id
       LEFT JOIN products p ON p.id = i.product_id
      WHERE right(regexp_replace(o.customer_phone, '\\D', '', 'g'), 10) = $1
        AND COALESCE(o.status, '') <> 'cancelled'
        AND NOT (COALESCE(o.payment_method, '') = 'online' AND COALESCE(o.payment_status, '') <> 'paid')
      ORDER BY o.created_at DESC`,
    [last10]
  ).catch(() => ({ rows: [] }));

  const installs = await db.query(
    `SELECT i.ref AS reference, i.created_at AS purchase_date, i.product_name, i.product_slug, i.serial_no,
            (SELECT warranty_months FROM products WHERE slug = i.product_slug) AS warranty_months
       FROM installation_requests i
      WHERE right(regexp_replace(i.phone, '\\D', '', 'g'), 10) = $1
      ORDER BY i.created_at DESC`,
    [last10]
  ).catch(() => ({ rows: [] }));

  const mkItem = (source, r) => {
    const wm = (r.warranty_months != null && r.warranty_months !== '') ? Number(r.warranty_months) : warrantyFromName(r.product_name);
    let expiry = null, status = 'unknown', daysRemaining = null;
    if (r.purchase_date && wm != null) {
      expiry = new Date(r.purchase_date);
      expiry.setMonth(expiry.getMonth() + wm);
      daysRemaining = Math.ceil((expiry - new Date()) / 86400000);
      status = daysRemaining >= 0 ? 'active' : 'expired';
    }
    return {
      source, reference: r.reference, product_name: r.product_name || 'Knite RO Purifier',
      serial_no: r.serial_no || null, purchase_date: r.purchase_date,
      warranty_months: wm, expiry_date: expiry ? expiry.toISOString() : null,
      status, days_remaining: daysRemaining,
    };
  };

  const items = [
    ...orders.rows.map((r) => mkItem('Website order', r)),
    ...installs.rows.map((r) => mkItem('Installation', r)),
  ];
  res.json({ phone: last10, items });
}

module.exports = {
  assignTech, installFree, INSTALL_FEE, logStatusEvent,
  checkPincode,
  createInstallation,
  installationPay,
  installationPublic,
  installationVerify,
  uploadInstallationInvoice,
  getInstallationInvoice,
  warrantyCheck,
  createTicket,
  voiceWebhook,
  adminListInstallations,
  adminUpdateInstallation,
  deleteInstallation,
  deleteTicket,
  translateMessage,
  logCommunication,
  geocodeInstallationRequest,
  assignInstallationTechnician,
  getInstallationTechnicians,
  adminListTickets,
  adminUpdateTicket,
  getTicketTechnicians,
  assignTicketTechnician,
  geocodeTicketRequest,
  customerHistory,
  opsMetrics,
  listPayments,
  addPayment,
  deletePayment,
};
