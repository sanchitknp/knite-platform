// Coupons: Admin > Coupons creates them, the cart and checkout use them.
// The discount comes off each product before GST, so the invoice, the online payment and the cash amount all agree.
// A coupon counts as used by a paid online order or a cash on delivery order that isn't cancelled. TEST orders don't count.
// Codes that start with TEST work only in test mode (?test=1).
const db = require('../db');

const DAY = { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long' };
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const cleanCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
const isSpare = (p) => p.category === 'Spares';

async function ensureSchema() {
  await db.query(`CREATE TABLE IF NOT EXISTS shop_coupons (
    id SERIAL PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('percent','flat')), value NUMERIC(10,2) NOT NULL CHECK (value > 0), max_off NUMERIC(10,2),
    scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all','purifiers','spares','picked')), product_ids INT[] NOT NULL DEFAULT '{}',
    starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL,
    min_spend NUMERIC(10,2), online_only BOOLEAN NOT NULL DEFAULT false, per_phone INT, total_uses INT,
    is_public BOOLEAN NOT NULL DEFAULT false, is_active BOOLEAN NOT NULL DEFAULT true,
    created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await db.query(`ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS coupon_id INT REFERENCES shop_coupons(id), ADD COLUMN IF NOT EXISTS coupon_code VARCHAR(20), ADD COLUMN IF NOT EXISTS coupon_online BOOLEAN NOT NULL DEFAULT false`);
  await db.query(`ALTER TABLE shop_order_items ADD COLUMN IF NOT EXISTS line_discount NUMERIC(10,2) NOT NULL DEFAULT 0`);
  await db.query(`CREATE INDEX IF NOT EXISTS shop_orders_coupon_idx ON shop_orders (coupon_id) WHERE coupon_id IS NOT NULL`);
}

// ends_at is the last minute it works
const ended = (c) => Date.now() >= new Date(c.ends_at).getTime() + 60000;
const started = (c) => Date.now() >= new Date(c.starts_at).getTime();
const clock = (d) => new Date(d).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
const nice = (d) => new Date(d).toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).toLowerCase();
const day = (d) => new Date(d).toLocaleDateString('en-IN', DAY);
const endText = (c) => (clock(c.ends_at) === '23:59' ? day(c.ends_at) : `${nice(c.ends_at)} on ${day(c.ends_at)}`);
const offText = (c) => (c.kind === 'percent' ? `${Number(c.value)}% off` : `${inr(c.value)} off`);
const capText = (c) => (c.max_off ? `, up to ${inr(c.max_off)}` : '');
const covers = (c, p) => c.scope === 'all' || (c.scope === 'spares' ? isSpare(p) : c.scope === 'purifiers' ? !isSpare(p) : c.product_ids.includes(Number(p.id)));

const COUNTS = `coupon_id = $1 AND NOT COALESCE(test, false) AND status <> 'cancelled' AND (payment_method = 'cod' OR payment_status = 'paid')`;
async function usedUp(q, c, phone, notOrder) {
  if (!c.total_uses && !(c.per_phone && phone)) return null;
  const r = (await q.query(`SELECT count(*)::int AS n, (count(*) FILTER (WHERE customer_phone = $2))::int AS mine FROM shop_orders WHERE ${COUNTS} AND id <> $3`, [c.id, phone || '', notOrder || 0])).rows[0];
  if (c.per_phone && phone && r.mine >= c.per_phone) return `${c.code} has already been used with this mobile number`;
  if (c.total_uses && r.n >= c.total_uses) return `${c.code} has been fully used`;
  return null;
}

/**
 * Works out a coupon for a cart.
 * lines: [{ id, category, gross }]   gross = price × quantity, GST included
 * Returns { ok, code, off, each: [discount per line], text } or { ok: false, code, error }.
 */
async function apply(q, code, lines, { phone, method, test, lock } = {}) {
  code = cleanCode(code);
  const no = (error) => ({ ok: false, code, error });
  if (!code) return no('Enter a coupon code');
  const c = (await q.query(`SELECT * FROM shop_coupons WHERE code = $1${lock ? ' FOR UPDATE' : ''}`, [code])).rows[0];
  if (!c || (code.startsWith('TEST') && !test) || !started(c)) return no(`${code} isn’t a valid code. Check the spelling`);
  if (ended(c)) return no(`${code} ended on ${day(c.ends_at)}`);
  if (!c.is_active) return no(`${code} is no longer available`);
  const r = reckon(c, lines);
  if (!r.off) return no(r.why);
  if (c.online_only && method === 'cod') return no(`${code} works only when you pay online`);
  const used = await usedUp(q, c, phone);
  if (used) return no(used);
  return { ok: true, id: c.id, code, online_only: c.online_only, text: offText(c), ...r };
}

function reckon(c, lines) {
  const mine = lines.map((l) => (covers(c, l) ? Math.round(l.gross * 100) : 0)), sum = mine.reduce((a, b) => a + b, 0);
  if (!sum) return { off: 0, why: `${c.code} doesn’t work on these products` };
  if (c.min_spend && sum < c.min_spend * 100) return { off: 0, why: `${c.code} needs ${inr(c.min_spend)} or more${c.scope === 'all' ? ' in your cart' : ' of the products it covers'}` };
  let off = c.kind === 'percent' ? Math.round(sum * c.value / 10000) : Number(c.value);      // whole rupees
  if (c.max_off) off = Math.min(off, Number(c.max_off));
  off = Math.max(0, Math.min(off, Math.floor(sum / 100) - 1));
  if (!off) return { off: 0, why: `${c.code} doesn’t work on these products` };
  // Shared over the products it covers, to the paisa; the last one takes the rest
  let left = off * 100; const last = mine.reduce((a, m, i) => (m ? i : a), 0);
  const each = mine.map((m, i) => { const x = !m ? 0 : i === last ? left : Math.min(left, Math.round(off * 100 * m / sum)); left -= x; return x / 100; });
  return { off, each };
}

// Before an unpaid order is paid or changed to cash: is its coupon still fine? Two hours of grace after ordering.
async function stillGood(q, orderId) {
  const o = (await q.query(`SELECT o.id AS order_id, o.customer_phone, o.created_at AS ordered, c.* FROM shop_orders o JOIN shop_coupons c ON c.id = o.coupon_id WHERE o.id = $1`, [orderId])).rows[0];
  if (!o) return null;
  const again = '. Please place a new order';
  if ((ended(o) || !o.is_active) && Date.now() - new Date(o.ordered) > 2 * 3600 * 1000) return (ended(o) ? `${o.code} ended on ${day(o.ends_at)}` : `${o.code} is no longer available`) + again;
  const used = await usedUp(q, o, o.customer_phone, o.order_id);
  return used && used + again;
}

// ── Offers shown on the site ──
let cache = { at: 0, rows: [] };
async function offers() {
  if (Date.now() - cache.at > 20000) {
    try {
      const r = await db.query(`SELECT c.* FROM shop_coupons c WHERE is_public AND is_active AND code NOT LIKE 'TEST%' AND ends_at > now() - interval '1 minute'
        AND (total_uses IS NULL OR total_uses > (SELECT count(*) FROM shop_orders WHERE ${COUNTS.replace('$1', 'c.id')})) ORDER BY scope = 'all' DESC, value DESC, id DESC`);
      cache = { at: Date.now(), rows: r.rows };
    } catch (e) { console.error('[COUPON] offers:', e.message); cache = { at: Date.now(), rows: [] }; }
  }
  return cache.rows.filter((c) => started(c) && !ended(c));
}
const ON = { all: 'everything', purifiers: 'all purifiers', spares: 'all spares', picked: 'selected products' };
const terms = (c) => [c.min_spend && `on ${inr(c.min_spend)} or more`, c.online_only && 'when you pay online'].filter(Boolean).join(', ');
// The bar on the home page
async function siteOffer() {
  const c = (await offers())[0];
  return c ? { code: c.code, title: `${offText(c)} ${ON[c.scope]}${capText(c)}`, terms: terms(c), until: endText(c), off: offText(c), on: ON[c.scope], ends: c.ends_at } : null;
}
// The best offer for one product
async function productOffer(p) {
  let best = null;
  for (const c of await offers()) {
    const r = reckon(c, [{ id: p.id, category: p.category, gross: Number(p.selling_price) }]);
    if (r.off && (!best || r.off > best.off)) best = { code: c.code, off: r.off, price: Number(p.selling_price) - r.off, online: c.online_only, until: endText(c) };
  }
  return best;
}
// Is any coupon, shown or private, live right now? If not, the cart and checkout don't mention coupons at all.
const anyLive = async (test) => (await db.query(`SELECT EXISTS (SELECT 1 FROM shop_coupons WHERE is_active AND starts_at <= now() AND ends_at > now() - interval '1 minute' AND ($1 OR code NOT LIKE 'TEST%')) AS yes`, [!!test])).rows[0].yes;
// Offers that work on this cart, best first
async function cartOffers(lines, method) {
  return (await offers()).filter((c) => !(c.online_only && method === 'cod')).map((c) => ({ code: c.code, off: reckon(c, lines).off, text: offText(c) + capText(c), until: endText(c) }))
    .filter((x) => x.off).sort((a, b) => b.off - a.off).slice(0, 2);
}

// ── Admin ──
async function adminList(req, res) {
  try {
    const r = await db.query(`SELECT c.*, COALESCE(u.uses,0)::int AS uses, COALESCE(u.sales,0)::float AS sales, COALESCE(u.off,0)::float AS given, COALESCE(u.waiting,0)::int AS waiting, COALESCE(u.orders,0)::int AS orders
      FROM shop_coupons c LEFT JOIN (SELECT coupon_id, count(*) AS orders, count(*) FILTER (WHERE ok) AS uses, sum(total_amount) FILTER (WHERE ok) AS sales, sum(discount_amount) FILTER (WHERE ok) AS off,
          count(*) FILTER (WHERE NOT ok AND NOT t AND status <> 'cancelled') AS waiting
        FROM (SELECT *, COALESCE(test,false) AS t, NOT COALESCE(test,false) AND status <> 'cancelled' AND (payment_method = 'cod' OR payment_status = 'paid') AS ok FROM shop_orders WHERE coupon_id IS NOT NULL) o GROUP BY 1) u ON u.coupon_id = c.id
      ORDER BY c.created_at DESC`);
    res.json(r.rows.map((c) => ({ ...c, state: ended(c) ? 'ended' : !c.is_active ? 'off' : c.total_uses && c.uses >= c.total_uses ? 'used up' : started(c) ? 'on' : 'scheduled' })));
  } catch (e) { console.error('[COUPON] list:', e.message); res.status(500).json({ error: 'Could not load the coupons' }); }
}

// Checks the form. Returns { error } or the clean values.
async function read(b) {
  const num = (v) => (v === '' || v == null ? null : Number(v)), v = {};
  v.code = String(b.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{3,20}$/.test(v.code)) return { error: 'The code needs 3 to 20 letters and numbers, without spaces' };
  v.kind = b.kind === 'flat' ? 'flat' : 'percent'; v.value = num(b.value); v.max_off = v.kind === 'percent' ? num(b.max_off) : null;
  if (!(v.value > 0)) return { error: 'Enter the discount' };
  if (v.kind === 'percent' && v.value > 90) return { error: 'The discount can be 90% at most' };
  if (v.kind === 'flat' && !Number.isInteger(v.value)) return { error: 'Enter the discount in whole rupees' };
  if (v.max_off !== null && !(Number.isInteger(v.max_off) && v.max_off > 0)) return { error: 'Enter the maximum discount in whole rupees, or leave it empty' };
  v.scope = ['all', 'purifiers', 'spares', 'picked'].includes(b.scope) ? b.scope : 'all';
  v.product_ids = v.scope === 'picked' ? [...new Set((Array.isArray(b.product_ids) ? b.product_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
  if (v.scope === 'picked' && !v.product_ids.length) return { error: 'Pick at least one product' };
  for (const k of ['starts_at', 'ends_at']) {            // typed as Indian time
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)$/.exec(String(b[k] || ''));
    v[k] = m ? new Date(m[1] + ':00+05:30') : null;
    if (!v[k] || isNaN(v[k])) return { error: `Choose when it ${k === 'starts_at' ? 'starts' : 'ends'}` };
  }
  if (v.ends_at <= v.starts_at) return { error: 'The end must be after the start' };
  for (const [k, what] of [['min_spend', 'minimum order'], ['per_phone', 'uses per mobile number'], ['total_uses', 'total uses']]) {
    v[k] = num(b[k]); if (v[k] !== null && !(Number.isInteger(v[k]) && v[k] > 0)) return { error: `Enter the ${what} as a whole number, or leave it empty` };
  }
  v.online_only = b.online_only === true; v.is_public = b.is_public === true;
  const on = (await db.query(`SELECT id, name, category, selling_price FROM products WHERE is_active`)).rows.filter((p) => covers(v, p)), low = on.sort((x, y) => x.selling_price - y.selling_price)[0];
  if (!low) return { error: 'None of these products are on sale' };
  if (v.kind === 'flat' && v.value >= Math.max(Number(low.selling_price), v.min_spend || 0)) return { error: `${inr(v.value)} off is more than the price of ${low.name} (${inr(low.selling_price)}). Set a minimum order above ${inr(v.value)}` };
  return v;
}
const COLS = ['code', 'kind', 'value', 'max_off', 'scope', 'product_ids', 'starts_at', 'ends_at', 'min_spend', 'online_only', 'per_phone', 'total_uses', 'is_public'];
// What can still change once an order carries the coupon
const LATER = ['ends_at', 'per_phone', 'total_uses', 'is_public'];
const failed = (res, e) => {
  if (e.code === '23505') return res.status(409).json({ error: 'There is already a coupon with this code' });
  console.error('[COUPON] save:', e.message); res.status(500).json({ error: 'Could not save the coupon' });
};

async function adminCreate(req, res) {
  try {
    const v = await read(req.body || {});
    if (v.error) return res.status(400).json({ error: v.error });
    if (v.ends_at < Date.now()) return res.status(400).json({ error: 'The end date has already passed' });
    const r = await db.query(`INSERT INTO shop_coupons (${COLS.join(', ')}, created_by) VALUES (${COLS.map((_, i) => '$' + (i + 1)).join(', ')}, $${COLS.length + 1}) RETURNING id`, [...COLS.map((k) => v[k]), req.adminUser?.username || 'admin']);
    cache.at = 0; res.json({ ok: true, id: r.rows[0].id });
  } catch (e) { failed(res, e); }
}

async function adminUpdate(req, res) {
  try {
    const id = Number(req.params.id) || 0, b = req.body || {};
    const c = (await db.query(`SELECT c.*, EXISTS (SELECT 1 FROM shop_orders WHERE coupon_id = c.id) AS has_orders FROM shop_coupons c WHERE id = $1`, [id])).rows[0];
    if (!c) return res.status(404).json({ error: 'Coupon not found' });
    if (typeof b.is_active === 'boolean' && Object.keys(b).length === 1) {
      await db.query(`UPDATE shop_coupons SET is_active = $2, updated_at = now() WHERE id = $1`, [id, b.is_active]);
    } else {
      const v = await read(b);
      if (v.error) return res.status(400).json({ error: v.error });
      const same = (k) => (v[k] instanceof Date ? +v[k] === +new Date(c[k]) : Array.isArray(v[k]) ? String([...v[k]].sort()) === String([...c[k]].sort()) : typeof v[k] === 'number' || v[k] === null ? v[k] === (c[k] === null ? null : Number(c[k])) : v[k] === c[k]);
      if (c.has_orders && COLS.some((k) => !LATER.includes(k) && !same(k))) return res.status(409).json({ error: 'This coupon has orders, so its code, discount, products and rules can’t change. Switch it off and make a new one' });
      await db.query(`UPDATE shop_coupons SET ${COLS.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...COLS.map((k) => v[k])]);
    }
    cache.at = 0; res.json({ ok: true });
  } catch (e) { failed(res, e); }
}

async function adminDelete(req, res) {
  try {
    const r = await db.query(`DELETE FROM shop_coupons c WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM shop_orders WHERE coupon_id = c.id)`, [Number(req.params.id) || 0]);
    if (!r.rowCount) return res.status(409).json({ error: 'This coupon has orders. Switch it off instead' });
    cache.at = 0; res.json({ ok: true });
  } catch (e) { failed(res, e); }
}

module.exports = { ensureSchema, apply, stillGood, siteOffer, productOffer, cartOffers, anyLive, cleanCode, adminList, adminCreate, adminUpdate, adminDelete };
