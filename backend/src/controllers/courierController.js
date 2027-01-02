// Shadowfax bookings for website orders (Admin > Shop Orders > View)
const db = require('../db');
const sfx = require('../services/shadowfaxService');
const shop = require('./shopController');
const { watch } = require('../services/owners');

const CARRIER = 'Shadowfax';
const EWAY_FROM = 50000;                       // from this value on, a parcel needs an e-way bill
const OPEN = `('booking','booked','unsure')`;  // one of these at a time per order
const BEFORE_PICKUP = ['new', 'assigned_for_pickup', 'assigned_for_seller_pickup', 'ofp', 'seller_initiated_delay', 'seller_not_contactable', 'pickup_not_attempted', 'pickup_on_hold', 'pending_inscan'];
const ON_THE_WAY = ['picked', 'item_manifested', 'received_from_client_warehouse', 'recd_at_rev_hub', 'recd_at_fwd_hub', 'recd_at_fwd_dc', 'assigned_for_delivery', 'ofd', 'cid', 'nc', 'na', 'on_hold', 'ewb_on_hold', 'pincode_updated', 'reopen_ndr'];
const ENDED = ['delivered', 'cancelled_by_customer', 'rts_d', 'rto_d', 'lost'];
const isCancelled = (s) => /^cancel/.test(s || '');   // also 'cancelled_by_seller', which their documentation leaves out

async function ensureSchema() {
  await db.query(`CREATE TABLE IF NOT EXISTS courier_bookings (
    id SERIAL PRIMARY KEY, order_id INT NOT NULL REFERENCES shop_orders(id) ON DELETE CASCADE,
    mode TEXT NOT NULL, ref TEXT NOT NULL, awb TEXT, state TEXT NOT NULL,   -- booking, booked, unsure, cancelled, failed
    cod_amount NUMERIC(10,2) NOT NULL, pincode TEXT, courier_pincode TEXT, courier_city TEXT,
    status TEXT, status_text TEXT, expected_at TIMESTAMPTZ, error TEXT, booked_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db.query('ALTER TABLE courier_bookings ADD COLUMN IF NOT EXISTS weight_kg NUMERIC(6,2)');   // empty: linked by hand, or booked before we asked
  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_courier_open ON courier_bookings (order_id) WHERE state IN ${OPEN}`);
  await db.query(`CREATE TABLE IF NOT EXISTS courier_pickup (id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1), name TEXT NOT NULL, phone TEXT NOT NULL,
    address TEXT NOT NULL, city TEXT NOT NULL, pincode TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db.query('INSERT INTO courier_pickup (id, name, phone, address, city, pincode) VALUES (1, $1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', Object.values(HOME));
}

// Our own address, as saved in the Shadowfax account under "Axios Enterprise LLP". Used until someone changes it in the panel.
const HOME = { name: 'Axios Enterprise LLP', phone: '9196068335', address: 'J R ROYAL Public School, 34/3 Police Station Road, Jaunapur', city: 'New Delhi', pincode: '110047' };

const MAX_KG = 50;
// The weight the admin typed, in kg with up to 2 decimals, or null. There is no usual weight: every booking has to say it.
const weight = (v) => { const t = String(v ?? '').trim(), n = /^\d{1,3}(\.\d{1,2})?$/.test(t) ? Number(t) : 0; return n >= 0.1 && n <= MAX_KG ? n : null; };

const fail = (code, error) => Object.assign(new Error(error), { code });
// Every handler answers errors as { error }, in words the admin panel can show
const wrap = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); }
  catch (e) {
    if (typeof e.code !== 'number') console.error('[COURIER]', e.message);
    res.status(typeof e.code === 'number' ? e.code : 502).json({ error: e.message, ...(e.ask && { ask: true }) });
  }
};
const getPickup = async () => (await db.query('SELECT name, phone, address, city, pincode FROM courier_pickup')).rows[0] || null;
const getOrder = async (id) => {
  const o = /^\d{1,9}$/.test(id) && (await db.query('SELECT * FROM shop_orders WHERE id = $1', [id])).rows[0];
  if (!o) throw fail(404, 'Order not found');
  if (o.shipping_address?.pincode) o.shipping_address.pincode = String(o.shipping_address.pincode).trim();
  return o;
};
const lastBooking = async (id) => {
  // A server restart in the middle of a booking leaves no answer
  await db.query(`UPDATE courier_bookings SET state = 'unsure', error = 'The website restarted during the booking' WHERE order_id = $1 AND state = 'booking' AND created_at < NOW() - INTERVAL '2 minutes'`, [id]);
  return (await db.query('SELECT * FROM courier_bookings WHERE order_id = $1 ORDER BY id DESC LIMIT 1', [id])).rows[0] || null;
};
const isOpen = (b) => !!b && ['booking', 'booked', 'unsure'].includes(b.state);
const show = (b) => b && {
  awb: b.awb, ref: b.ref, state: b.state, status: b.status, status_text: b.status_text, expected_at: b.expected_at, error: b.error, created_at: b.created_at, booked_by: b.booked_by, weight_kg: b.weight_kg == null ? null : Number(b.weight_kg), cod_amount: Number(b.cod_amount),
  pincode: b.pincode, courier_pincode: b.courier_pincode, courier_city: b.courier_city, pincode_changed: !!b.courier_pincode && b.courier_pincode !== b.pincode,
  before_pickup: b.state === 'booked' && BEFORE_PICKUP.includes(b.status || 'new'), ended: ENDED.includes(b.status) || isCancelled(b.status),
};

// Why this order can't be booked now, or null
function blocked(o, b) {
  if (isOpen(b)) return 'This order is already booked';
  if (['cancelled', 'refunded'].includes(o.status)) return 'This order is cancelled';
  if (['shipped', 'delivered'].includes(o.status)) return `This order is already marked ${o.status}`;
  if (o.payment_method !== 'cod' && o.payment_status !== 'paid') return 'This order is not paid yet';
  if (o.tracking_number) return 'This order already has a tracking number';
  if (Number(o.total_amount) >= EWAY_FROM) return 'Orders of ₹50,000 or more need an e-way bill. Book this one on the Shadowfax website';
  const a = o.shipping_address || {};
  if (!a.line1 || !a.city || !/^[1-9]\d{5}$/.test(a.pincode || '')) return 'The delivery address is not complete';
  return null;
}

async function state(id) {
  const o = await getOrder(id), b = await lastBooking(o.id);
  return { connected: sfx.connected(), testing: sfx.MODE !== 'production', pickup: await getPickup(), booking: show(b), blocked: blocked(o, b), collect: o.payment_method === 'cod' ? Number(o.total_amount) : 0,
    order: { status: o.status, payment_status: o.payment_status, tracking_number: o.tracking_number, shipping_carrier: o.shipping_carrier } };
}
const get = wrap((req) => state(req.params.id));

const savePickup = wrap(async (req) => {
  const t = (k, n) => String(req.body?.[k] || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const p = { name: t('name', 100), phone: t('phone', 20).replace(/\D/g, '').replace(/^(?:0|91)(?=\d{10}$)/, ''), address: t('address', 400), city: t('city', 50), pincode: t('pincode', 6) };
  if (!p.name || !p.address || !p.city) throw fail(400, 'Fill in the name, address and city');
  if (!/^[6-9]\d{9}$/.test(p.phone)) throw fail(400, 'Enter a 10-digit mobile number');
  if (!/^[1-9]\d{5}$/.test(p.pincode)) throw fail(400, 'Enter a 6-digit pincode');
  await db.query(`INSERT INTO courier_pickup (id, name, phone, address, city, pincode) VALUES (1, $1, $2, $3, $4, $5)
    ON CONFLICT (id) DO UPDATE SET name = $1, phone = $2, address = $3, city = $4, pincode = $5, updated_at = NOW()`, Object.values(p));
  return { ok: true, pickup: p };
});

// The customer sent a new address or number. Only while no parcel is on its way to the old one.
const saveDelivery = wrap(async (req) => {
  const o = await getOrder(req.params.id), b = req.body || {};
  if (isOpen(await lastBooking(o.id))) throw fail(409, 'A courier is already booked with the old address. Cancel the booking first');
  if (o.tracking_number || ['shipped', 'delivered', 'cancelled', 'refunded'].includes(o.status)) throw fail(409, `This order ${o.tracking_number ? 'already has a tracking number' : 'is already marked ' + o.status}`);
  // Plain text, as at checkout: it ends up in messages and on labels
  const t = (k, n) => String(b[k] || '').replace(/[<>"]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
  const mobile = (k) => String(b[k] || '').replace(/\D/g, '').replace(/^(?:0|91)(?=\d{10}$)/, '');
  const name = t('name', 100), phone = mobile('phone'), alt = mobile('alt_phone'), pincode = t('pincode', 6);
  const a = { line1: t('line1', 200), line2: t('line2', 200), city: t('city', 60), state: t('state', 60) };
  if (!name) throw fail(400, 'Enter the name');
  if (!/^[6-9]\d{9}$/.test(phone)) throw fail(400, 'Enter a 10-digit mobile number');
  if (alt && !/^[6-9]\d{9}$/.test(alt)) throw fail(400, 'The alternate mobile number needs 10 digits');
  if (!a.line1 || !a.city || !a.state) throw fail(400, 'Fill in the address, city and state');
  if (!/^[1-9]\d{5}$/.test(pincode)) throw fail(400, 'Enter a 6-digit pincode');
  const r = await db.query(`UPDATE shop_orders SET customer_name = $2, customer_phone = $3, alt_phone = $4, shipping_address = shipping_address || $5::jsonb, updated_at = NOW()
    WHERE id = $1 AND tracking_number IS NULL AND status NOT IN ('shipped', 'delivered', 'cancelled', 'refunded') AND NOT EXISTS (SELECT 1 FROM courier_bookings WHERE order_id = $1 AND state IN ${OPEN})`,
    [o.id, name, phone, alt && alt !== phone ? alt : null, JSON.stringify({ ...a, pincode, full_name: name, phone })]);
  if (!r.rowCount) throw fail(409, 'This order has just changed. Open it again');
  return { ok: true, invoice: !!o.invoice_number };
});

// Shown before booking: does Shadowfax go there and, once a weight is typed (?kg=), the price. Nothing is booked or charged here.
const quote = wrap(async (req) => {
  const o = await getOrder(req.params.id), p = await getPickup(), pin = (o.shipping_address || {}).pincode, kg = weight(req.query.kg);
  if (!p) throw fail(400, 'Add the pickup address first');
  const [service, price] = await Promise.all([sfx.serviceFor(pin), kg && sfx.rate(p.pincode, pin, kg).catch(() => null)]);
  return { delivers: !!service, price, kg };
});

const setOrder = (id, body) => new Promise((done) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { done({ code: this.code, ...b }); } };
  shop.adminUpdateOrder({ params: { id }, body }, res);
});

// Stores what Shadowfax says about a parcel, and moves the order along with it
async function follow(b, d) {
  const to = d.delivery_details || {}, s = d.status || b.status;
  const gone = isCancelled(s);
  const r = (await db.query(
    `UPDATE courier_bookings SET status = $2, status_text = $3, expected_at = COALESCE($4, expected_at), courier_pincode = COALESCE($5, courier_pincode), courier_city = COALESCE($6, courier_city),
       state = CASE WHEN $7 THEN 'cancelled' ELSE state END, updated_at = NOW() WHERE id = $1 AND state = 'booked' RETURNING *`,
    [b.id, s, d.status_display || b.status_text, d.promised_delivery_date || null, to.pincode ? String(to.pincode) : null, to.city || null, gone])).rows[0];
  if (!r) return;
  if (gone) return unlink(b);
  const o = await getOrder(String(b.order_id));
  if (o.tracking_number !== b.awb) return;    // changed by hand since: leave the order alone
  if (ON_THE_WAY.includes(s) && ['pending', 'confirmed', 'processing'].includes(o.status)) await setOrder(o.id, { status: 'shipped' });
  if (s === 'delivered' && !['delivered', 'cancelled', 'refunded'].includes(o.status)) await setOrder(o.id, { status: 'delivered' });
}
// The booking is gone: the order waits for a new one
const unlink = (b) => db.query(
  `UPDATE shop_orders SET tracking_number = NULL, shipping_carrier = NULL, status = CASE WHEN status = 'processing' THEN 'confirmed' ELSE status END, updated_at = NOW() WHERE id = $1 AND tracking_number = $2`, [b.order_id, b.awb]);

async function accept(b, d) {
  const to = d.delivery_details || {};
  const nb = (await db.query(
    `UPDATE courier_bookings SET state = 'booked', awb = $2, status = $3, status_text = $4, expected_at = $5, courier_pincode = $6, courier_city = $7, error = NULL, updated_at = NOW() WHERE id = $1 RETURNING *`,
    [b.id, d.awb_number, d.status || 'new', d.status_display || 'New', d.promised_delivery_date || null, to.pincode ? String(to.pincode) : null, to.city || null])).rows[0];
  await db.query(`UPDATE shop_orders SET tracking_number = $2, shipping_carrier = $3, status = CASE WHEN status IN ('pending','confirmed') THEN 'processing' ELSE status END, updated_at = NOW() WHERE id = $1`,
    [b.order_id, d.awb_number, CARRIER]);
  return nb;
}

const book = wrap(async (req) => {
  if (!sfx.connected()) throw fail(400, 'Shadowfax is not connected');
  const kg = weight(req.body?.weight_kg);
  if (!kg) throw fail(400, `Enter the weight of the packed parcel, from 0.1 to ${MAX_KG} kg`);
  const o = await getOrder(req.params.id), p = await getPickup();
  if (!p) throw fail(400, 'Add the pickup address first');
  const why = blocked(o, await lastBooking(o.id));
  if (why) throw fail(409, why);
  const a = o.shipping_address, cod = o.payment_method === 'cod' ? Number(o.total_amount) : 0;
  const service = await sfx.serviceFor(a.pincode);
  if (!service) throw fail(409, `Shadowfax does not deliver to ${a.pincode}`);
  const items = (await db.query('SELECT product_name, product_sku, product_id, unit_price, quantity, hsn_code FROM shop_order_items WHERE order_id = $1 ORDER BY id', [o.id])).rows;

  // Shadowfax makes a second parcel for a repeated reference after 5 minutes, so the row below is what stops a double booking
  const n = (await db.query('SELECT COUNT(*)::int AS n FROM courier_bookings WHERE order_id = $1', [o.id])).rows[0].n;
  const ins = await db.query(`INSERT INTO courier_bookings (order_id, mode, ref, state, cod_amount, pincode, booked_by, weight_kg) VALUES ($1, $2, $3, 'booking', $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING *`,
    [o.id, sfx.MODE, o.order_number + (n ? '-' + (n + 1) : ''), cod, a.pincode, req.adminUser?.username || null, kg]);
  if (!ins.rowCount) throw fail(409, 'This order is already being booked');
  const b = ins.rows[0];

  const mine = { name: p.name, contact: p.phone, address_line_1: p.address, city: p.city, pincode: Number(p.pincode) };
  const body = {
    // actual_weight is in grams
    order_details: { client_order_id: b.ref, product_value: Number(o.total_amount), total_amount: Number(o.total_amount), payment_mode: cod ? 'cod' : 'prepaid', cod_amount: cod, actual_weight: Math.round(kg * 1000), order_service: service },
    customer_details: {
      name: o.customer_name.slice(0, 100), contact: o.customer_phone, ...(o.alt_phone && { alternate_contact: o.alt_phone }),
      address_line_1: [a.line1, a.line2, a.city, a.state, 'PIN ' + a.pincode].filter(Boolean).join(', '), city: a.city.slice(0, 50), state: (a.state || '').slice(0, 40), pincode: Number(a.pincode),
    },
    pickup_details: { pickup_type: 'seller', ...mine },
    return_details: { return_type: 'seller', ...mine },
    product_details: items.map((i) => ({ sku_name: i.product_name + (i.quantity > 1 ? ` x ${i.quantity}` : ''), sku_id: i.product_sku || 'KNITE-' + (i.product_id || 'ITEM'), price: Number(i.unit_price), ...(i.hsn_code && { hsn_code: i.hsn_code }) })),
  };
  let d;
  try { d = await sfx.placeOrder(body); }
  catch (e) {
    await db.query('UPDATE courier_bookings SET state = $2, error = $3, updated_at = NOW() WHERE id = $1', [b.id, e.unsure || e.awb ? 'unsure' : 'failed', String(e.message).slice(0, 500)]);
    if (e.awb && e.ref === b.ref) d = await sfx.track(e.awb).catch(() => null);   // already there under this very reference
    if (!d || d.client_order_id !== b.ref) return state(req.params.id);
  }
  const nb = await accept(b, d);
  // The pincode can be changed while they process it: ask once more
  const t = await sfx.track(nb.awb).catch(() => null);
  if (t) await follow(nb, t);
  return state(req.params.id);
});

const needOpen = async (id, st) => {
  const b = await lastBooking((await getOrder(id)).id);
  if (!b || b.state !== st) throw fail(409, 'There is no such Shadowfax booking for this order');
  return b;
};

const refresh = wrap(async (req) => {
  const b = await needOpen(req.params.id, 'booked'), d = await sfx.track(b.awb);
  if (d) await follow(b, d);
  return state(req.params.id);
});

const cancel = wrap(async (req) => {
  let b = await needOpen(req.params.id, 'booked');
  const d = await sfx.track(b.awb); if (d) await follow(b, d);
  b = await lastBooking(b.order_id);
  if (b.state === 'cancelled') return state(req.params.id);
  if (!BEFORE_PICKUP.includes(b.status || 'new')) throw fail(409, 'Shadowfax already has this parcel, so it can only be cancelled on the Shadowfax website');
  try { await sfx.cancel(b.awb, 'Cancelled by the seller'); }
  catch (e) { if (!e.unsure) throw e; throw fail(502, 'Shadowfax did not confirm the cancellation. Choose Refresh in a minute to see if it worked'); }
  await db.query(`UPDATE courier_bookings SET state = 'cancelled', status = 'cancelled_by_customer', status_text = 'Cancelled', updated_at = NOW() WHERE id = $1`, [b.id]);
  await unlink(b);
  return state(req.params.id);
});

// After "no clear answer": the admin looked on the Shadowfax website and either found the parcel (awb) or didn't
const resolve = wrap(async (req) => {
  const b = await needOpen(req.params.id, 'unsure'), awb = String(req.body?.awb || '').trim().toUpperCase();
  if (!awb) await db.query(`UPDATE courier_bookings SET state = 'failed', updated_at = NOW() WHERE id = $1`, [b.id]);
  else {
    if (!/^[A-Z0-9]{6,25}$/.test(awb)) throw fail(400, 'That is not a Shadowfax tracking number');
    const d = await sfx.track(awb);
    if (!d || d.client_order_id !== b.ref) throw fail(409, `That parcel is not for ${b.ref}`);
    await accept(b, { ...d, awb_number: awb });
  }
  return state(req.params.id);
});

// A parcel booked by hand on the Shadowfax website: from now on it is followed here
const link = wrap(async (req) => {
  const o = await getOrder(req.params.id), awb = String(req.body?.awb || '').trim().toUpperCase();
  if (isOpen(await lastBooking(o.id))) throw fail(409, 'This order is already booked');
  if (['cancelled', 'refunded'].includes(o.status)) throw fail(409, 'This order is cancelled');
  if (!/^[A-Z0-9]{6,25}$/.test(awb)) throw fail(400, 'That is not a Shadowfax tracking number');
  if (o.tracking_number && o.tracking_number !== awb) throw fail(409, 'This order has another tracking number');
  const d = await sfx.track(awb);
  if (!d) throw fail(409, `Shadowfax has no parcel ${awb}`);
  const other = (await db.query(`SELECT o.order_number FROM courier_bookings b JOIN shop_orders o ON o.id = b.order_id WHERE b.awb = $1 AND b.order_id <> $2 LIMIT 1`, [awb, o.id])).rows[0];
  if (other) throw fail(409, `That parcel belongs to order ${other.order_number}`);
  // Their website accepts any order ID, or makes one up, and hides the customer's name from us. So unless the ID starts with
  // our order number ("KN-26-00003-R"), the admin has to say that it is the right parcel. Another order's number is never accepted.
  const ref = d.client_order_id || '';
  if (!new RegExp(`^${o.order_number}(?!\\d)`, 'i').test(ref)) {
    if (/^KN-\d+-\d+/i.test(ref)) throw fail(409, `That parcel is for ${ref}`);
    if (req.body?.sure !== true) throw Object.assign(fail(409, `Shadowfax calls this parcel “${ref}”. It goes to ${(d.delivery_details || {}).city || 'an unknown city'} ${(d.delivery_details || {}).pincode || ''}, with ${Number(d.cod_amount) ? '₹' + Number(d.cod_amount).toLocaleString('en-IN') + ' to collect' : 'nothing to collect'}. Is it for ${o.order_number}?`), { ask: true });
  }
  const ins = await db.query(`INSERT INTO courier_bookings (order_id, mode, ref, awb, state, cod_amount, pincode, booked_by) VALUES ($1, $2, $3, $4, 'booking', $5, $6, $7) ON CONFLICT DO NOTHING RETURNING *`,
    [o.id, sfx.MODE, ref || awb, awb, Number(d.cod_amount) || 0, (o.shipping_address || {}).pincode || null, req.adminUser?.username || null]);
  if (!ins.rowCount) throw fail(409, 'This order is already booked');
  const b = await accept(ins.rows[0], { ...d, awb_number: awb });
  await follow(b, d);
  return state(req.params.id);
});

async function label(req, res) {
  try { res.redirect(302, await sfx.labelUrl((await needOpen(req.params.id, 'booked')).awb)); }
  catch (e) { res.status(typeof e.code === 'number' ? e.code : 502).type('text/plain').send('Could not get the label: ' + e.message); }
}

// Every 20 minutes: where are the parcels
async function followAll() {
  if (!sfx.connected()) return;
  const open = (await db.query(`SELECT * FROM courier_bookings WHERE state = 'booked' AND mode = $1 AND NOT (COALESCE(status, 'new') = ANY($2)) AND created_at > NOW() - INTERVAL '60 days' ORDER BY updated_at LIMIT 200`, [sfx.MODE, ENDED])).rows;
  for (let i = 0; i < open.length; i += 50) {
    const part = open.slice(i, i + 50), got = await sfx.trackMany(part.map((b) => b.awb));
    for (const d of got) { const b = part.find((x) => x.awb === d.awb_number); if (b) await watch('order', b.order_id, CARRIER, () => follow(b, d)).catch((e) => console.error('[COURIER] follow', b.awb, e.message)); }
  }
}
// Shadowfax tells us that something happened to a parcel (Shadowfax 360 > Integrations > Webhooks). Anyone can send a message to this
// address, so only the tracking number is used from it: what really happened is asked from Shadowfax. A missed message is caught by followAll.
const asking = new Map();   // tracking number -> did more news come in the meantime
const GAP = Number(process.env.NODE_ENV === 'development' && process.env.COURIER_NEWS_GAP_MS) || 10000;
async function news(awb) {
  if (asking.has(awb)) return asking.set(awb, true);
  asking.set(awb, true);
  try {
    while (asking.get(awb)) {
      asking.set(awb, false);
      const b = (await db.query(`SELECT * FROM courier_bookings WHERE awb = $1 AND state = 'booked' AND mode = $2 AND NOT (COALESCE(status, 'new') = ANY($3)) ORDER BY id DESC LIMIT 1`, [awb, sfx.MODE, ENDED])).rows[0];
      if (!b) return;
      const d = await sfx.track(awb);
      if (d) { await watch('order', b.order_id, CARRIER, () => follow(b, d)); console.log(`[COURIER] news ${awb}: ${b.status} -> ${d.status}`); }
      await new Promise((r) => setTimeout(r, GAP));   // one question per parcel at a time, and not more often than this
    }
  } finally { asking.delete(awb); }
}
function webhook(req, res) {
  res.json({ received: true });   // they wait 10 seconds at most
  const awb = String(req.body?.awb_number || '').trim().toUpperCase();
  if (sfx.connected() && /^[A-Z0-9]{6,25}$/.test(awb)) news(awb).catch((e) => console.error('[COURIER] news', awb, e.message));
}

const start = () => setInterval(() => followAll().catch((e) => console.error('[COURIER] tracking:', e.message)), 20 * 60 * 1000);

module.exports = { ensureSchema, get, savePickup, saveDelivery, quote, book, refresh, cancel, resolve, link, label, webhook, followAll, start };
