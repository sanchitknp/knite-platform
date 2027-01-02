// ─────────────────────────────────────────────────────────────
// Admin > Shop Orders: the technician who installs a delivered order.
// The work itself is an installation request, so Installations, Messages, payouts and the technician's history know about it.
//   GET  /api/admin/shop/orders/:id/technician   → { installation, fee, free }
//   POST /api/admin/shop/orders/:id/technician   { tech_name, tech_phone, place_id, tech_address, tech_city, source, charge, lang } → { installation, whatsapp_url }
// ─────────────────────────────────────────────────────────────
const db = require('../db');
const water = require('./waterController');
const geocoder = require('../services/geocoder');
const zoneService = require('../services/zoneService');
const { findPincode } = require('../data/indiaPincodes');
const { nextOwner, activity } = require('../services/owners');
const { assignTech, installFree, INSTALL_FEE, logStatusEvent } = require('./supportController');

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => { console.error('[ORDER TECH]', e.message); res.status(typeof e.code === 'number' ? e.code : 500).json({ error: typeof e.code === 'number' ? e.message : 'Something went wrong. Please try again.' }); });
const stop = (code, message) => Object.assign(new Error(message), { code });

async function load(id, q = db, lock = '') {
  const o = /^\d{1,9}$/.test(id) && (await q.query(`SELECT * FROM shop_orders WHERE id = $1 ${lock}`, [id])).rows[0];
  if (!o) throw stop(404, 'Order not found');
  // The purifier, or else whatever was bought
  const items = (await q.query(`SELECT i.product_name, i.quantity, p.slug, p.category FROM shop_order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = $1 ORDER BY (p.category = 'Spares') NULLS LAST, i.id`, [id])).rows;
  const main = items[0] || {}, purifier = !!main.slug && main.category !== 'Spares', free = purifier && await installFree(main.slug, 'website');
  return { o, items, main, free, fee: purifier && !free ? INSTALL_FEE.cod : null };
}

// The request made from here, or the one the customer sent after ordering. A cancelled one doesn't count.
const FIND = `SELECT i.*, a.tech_name AS assigned_tech_name, a.tech_phone AS assigned_tech_phone, a.assigned_at
  FROM installation_requests i
  LEFT JOIN LATERAL (SELECT tech_name, tech_phone, assigned_at FROM installation_assignments WHERE installation_id = i.id ORDER BY assigned_at DESC LIMIT 1) a ON true
  WHERE i.status <> 'cancelled' AND (i.order_ref = $1
    OR (COALESCE(i.order_ref, '') !~ '^KN-[0-9]' AND right(regexp_replace(i.phone, '[^0-9]', '', 'g'), 10) = $2 AND i.created_at >= $3 AND (i.product_slug IS NULL OR i.product_slug = $4)))
  ORDER BY (i.order_ref = $1) DESC NULLS LAST, i.created_at DESC LIMIT 1`;
const find = async ({ o, main }, q = db) => (await q.query(FIND, [o.order_number, String(o.customer_phone).replace(/\D/g, '').slice(-10), o.created_at, main.slug || null])).rows[0] || null;
const show = (i) => i && { id: i.id, ref: i.ref, status: i.status, tech_name: i.assigned_tech_name, tech_phone: i.assigned_tech_phone, assigned_at: i.assigned_at, notified_at: i.notified_at,
  charge: i.installation_charge, free: i.payment_method === 'free', paid: i.payment_status === 'paid', reading_url: water.linkFor(i.ref) };

const get = wrap(async (req, res) => {
  const x = await load(req.params.id);
  res.json({ installation: show(await find(x)), fee: x.fee, free: x.free });
});

async function create({ o, items, main, free, fee }, q) {
  const a = o.shipping_address || {}, pin = String(a.pincode || '').replace(/\D/g, '');
  const zone = pin.length === 6 ? await zoneService.findZoneByPincode(pin).catch(() => null) : null, place = pin.length === 6 ? await findPincode(pin) : {};
  const name = o.test && !/^\s*test\b/i.test(o.customer_name || '') ? 'TEST ' + o.customer_name : o.customer_name;
  return (await q.query(
    `INSERT INTO installation_requests (ref, name, phone, email, product_slug, product_name, purchased_from, order_ref, address, city, pincode, zone_id, serviceable, source, owner, payment_method, payment_amount, payment_status, notes)
     VALUES ('KN-INST-' || nextval('installation_ref_seq'), $1, $2, $3, $4, $5, 'website', $6, $7, $8, $9, $10, $11, 'shop order', $12, $13, $14, $15, $16) RETURNING *`,
    [name, String(o.customer_phone).replace(/\D/g, '').slice(-10), o.customer_email, main.slug || null, items.map((i) => i.product_name + (i.quantity > 1 ? ` × ${i.quantity}` : '')).join(', ').slice(0, 300) || null, o.order_number,
      [a.line1, a.line2].filter(Boolean).join(', ') || null, a.city || null, pin || null, zone?.id || null, !!zone || place.known !== false, o.owner || await nextOwner(),
      free ? 'free' : fee ? 'cod' : null, free ? 0 : fee, free ? 'free' : 'pending', o.alt_phone ? `Alternate mobile: ${o.alt_phone}` : null])).rows[0];
}

const assign = wrap(async (req, res) => {
  const b = req.body || {}, text = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '') || null, by = req.adminUser?.username || 'admin';
  const phone = String(b.tech_phone || '').replace(/\D/g, '');
  if (!text(b.tech_name, 200)) throw stop(400, 'This technician has no name');
  if (!/^(91)?[6-9]\d{9}$/.test(phone)) throw stop(400, 'This technician has no mobile number for WhatsApp');
  const charge = String(b.charge ?? '').trim();
  if (charge && !/^\d{1,5}$/.test(charge)) throw stop(400, 'Enter the charge as a number, for example 600');

  // The order stays locked until the request exists: two admins pressing at once get one request
  const c = await db.pool.connect();
  let x, i, made = false;
  try {
    await c.query('BEGIN');
    x = await load(req.params.id, c, 'FOR UPDATE');
    if (x.o.status !== 'delivered') throw stop(409, 'This order is not marked as delivered yet');
    i = await find(x, c);
    if (i && i.status === 'installed') throw stop(409, `${i.ref} is already marked as installed`);
    if (!i) { i = await create(x, c); made = true; }
    else if (i.order_ref !== x.o.order_number) await c.query('UPDATE installation_requests SET order_ref = $2, updated_at = now() WHERE id = $1', [i.id, x.o.order_number]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  if (made) {
    logStatusEvent('installation', i.id, i.ref, i.owner, 'new', by);
    geocoder.geocodeInstallation({ address: i.address, city: i.city, pincode: i.pincode })
      .then((g) => g && db.query('UPDATE installation_requests SET latitude = $1, longitude = $2, geo_source = $3 WHERE id = $4 AND latitude IS NULL', [g.latitude, g.longitude, g.geo_source, i.id]))
      .catch((e) => console.error('[GEOCODE]', i.ref, e.message));
  }

  const free = i.payment_method === 'free', paid = i.payment_status === 'paid', full = [i.address, i.city, i.pincode].filter(Boolean).join(', ');
  const was = i.assigned_tech_name, again = !!was && String(i.assigned_tech_phone || '').replace(/\D/g, '').slice(-10) === phone.slice(-10);
  const done = await assignTech(i, { again, tech_name: text(b.tech_name, 200), tech_phone: phone, place_id: text(b.place_id, 200), tech_address: text(b.tech_address, 500), tech_city: text(b.tech_city, 100),
    source: b.source === 'partner' ? 'partner' : 'nearest', installation_charge: free || paid ? '' : charge, lang: text(b.lang, 5),
    nothing: free ? 'Installation is free for the customer. Please do not collect any money.' : paid ? 'The customer has already paid for the installation. Please do not collect any money.' : '',
    map_link: i.maps_link || (full && 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(full)) }, by);
  // A new technician: the customer has to be told again
  if (was && !again) await db.query('UPDATE installation_requests SET notified_at = NULL WHERE id = $1', [i.id]);
  activity('installation', i.id, [made ? `Made from order ${x.o.order_number}` : '', again ? '' : `Technician: ${text(b.tech_name, 200)}, +91${phone.slice(-10)}${was ? ` (was ${was})` : ''}`, again ? `Details opened on WhatsApp again for ${was}` : 'Details opened on WhatsApp for the technician'].filter(Boolean), by);
  res.json({ installation: show(await find(x)), whatsapp_url: done.whatsapp_url });
});

module.exports = { get, assign };
