// Unfinished checkouts: the name and number a customer gives in the first step of checkout.
// Saved only when they tap Continue, so we can help if they get stuck. Shown in Admin > Unfinished Checkouts.
const db = require('../db');
const { normalizePhone } = require('./shopAuthController');
const { visitId } = require('./insightsController');
const comments = require('./leadCommentsController')('checkout_leads');

const KEEP_DAYS = 180;
const STATUS = ['new', 'called', 'not_interested'];

// A test is anything whose name starts with TEST, or done with the site in test mode (?test=1)
const isTest = (name, flag) => flag === true || /^\s*test\b/i.test(String(name || ''));

async function ensureSchema() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS checkout_leads (
      id           BIGSERIAL PRIMARY KEY,
      phone        TEXT NOT NULL,
      name         TEXT,
      cart         JSONB NOT NULL DEFAULT '[]'::jsonb,
      total        NUMERIC(10,2),
      visit        TEXT,
      whatsapp_ok  BOOLEAN NOT NULL DEFAULT false,
      test         BOOLEAN NOT NULL DEFAULT false,
      status       TEXT NOT NULL DEFAULT 'new',   -- new | called | not_interested
      order_id     INT REFERENCES shop_orders(id) ON DELETE SET NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await db.query('CREATE INDEX IF NOT EXISTS checkout_leads_created_idx ON checkout_leads (created_at DESC)');
  await db.query('CREATE INDEX IF NOT EXISTS checkout_leads_phone_idx ON checkout_leads (phone, created_at DESC)');
  const tidy = () => db.query(`DELETE FROM checkout_leads WHERE created_at < now() - interval '${KEEP_DAYS} days'`).catch((e) => console.error('[LEADS] tidy:', e.message));
  await comments.ensureSchema();
  await tidy();
  setInterval(tidy, 24 * 3600 * 1000).unref();
}

// ── POST /api/shop/checkout/start  { name, phone, whatsapp_ok, items, visit, test } ──
async function start(req, res) {
  const b = req.body || {};
  const phone = normalizePhone(b.phone);
  const name = String(b.name || '').replace(/[<>"]/g, '').trim().slice(0, 100);
  if (!phone) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number', field: 'phone' });
  if (!name) return res.status(400).json({ error: 'Enter your name', field: 'name' });
  try {
    // Names and prices come from our own products, not from the browser
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 30).map((i) => ({ slug: String(i?.slug || ''), quantity: Math.max(1, Math.min(parseInt(i?.quantity, 10) || 1, 5)) }));
    const { rows } = await db.query('SELECT slug, name, selling_price FROM products WHERE slug = ANY($1::text[]) AND is_active', [items.map((i) => i.slug)]);
    const by = Object.fromEntries(rows.map((p) => [p.slug, p]));
    const cart = items.filter((i) => by[i.slug]).map((i) => ({ ...i, name: by[i.slug].name, price: Number(by[i.slug].selling_price) }));
    const v = [phone, name, JSON.stringify(cart), cart.reduce((s, i) => s + i.price * i.quantity, 0), visitId(b.visit), b.whatsapp_ok === true, isTest(name, b.test)];
    // The same number within a day is the same customer trying again, unless that try already became a paid or cash on delivery order
    const again = await db.query(
      `UPDATE checkout_leads SET name = $2, cart = $3, total = $4, visit = COALESCE($5, visit), whatsapp_ok = $6, test = $7, updated_at = now()
        WHERE id = (SELECT l.id FROM checkout_leads l LEFT JOIN shop_orders o ON o.id = l.order_id
                     WHERE l.phone = $1 AND l.created_at > now() - interval '24 hours' AND COALESCE(o.payment_status, '') <> 'paid' AND COALESCE(o.payment_method, '') <> 'cod' ORDER BY l.id DESC LIMIT 1)`, v);
    if (!again.rowCount) await db.query('INSERT INTO checkout_leads (phone, name, cart, total, visit, whatsapp_ok, test) VALUES ($1,$2,$3,$4,$5,$6,$7)', v);
  } catch (e) { console.error('[LEADS] start:', e.message); }   // never keep a customer from buying because this failed
  res.json({ ok: true });
}

// The order that came out of it, so a customer who paid or chose cash on delivery leaves the list by themselves
const linkOrder = (phone, orderId) => db.query(
  `UPDATE checkout_leads SET order_id = $2, updated_at = now()
    WHERE id = (SELECT id FROM checkout_leads WHERE phone = $1 AND created_at > now() - interval '7 days' ORDER BY id DESC LIMIT 1)`, [phone, orderId])
  .catch((e) => console.error('[LEADS] linkOrder:', e.message));

// ── Admin ──
// GET /api/admin/checkout-leads?show=open|all&test=1
async function adminList(req, res) {
  const { rows } = await db.query(
    `SELECT l.id, l.phone, l.name, l.cart, l.total, l.whatsapp_ok, l.test, l.status, l.created_at, l.updated_at,
            o.order_number, o.payment_status, o.payment_method, s.source, s.campaign, s.ad, s.placement, s.state, s.city, s.device,
            (SELECT CASE WHEN type = 'field_done' THEN data->>'field' WHEN type = 'order_problem' THEN 'problem:' || (data->>'reason') || COALESCE(':' || (data->>'field'), '') ELSE type END FROM site_events
              WHERE visit = l.visit AND type IN ('phone_given','field_done','place_order','order_problem','order_created','payment_opened','payment_result') ORDER BY id DESC LIMIT 1) AS last_step
       FROM checkout_leads l
       LEFT JOIN shop_orders o ON o.id = l.order_id
       LEFT JOIN LATERAL (SELECT source, campaign, ad, placement, state, city, device FROM site_events WHERE visit = l.visit ORDER BY id LIMIT 1) s ON true
      WHERE ($1::boolean OR (COALESCE(o.payment_status, '') <> 'paid' AND COALESCE(o.payment_method, '') <> 'cod' AND l.status = 'new'))
        AND ($2::boolean OR NOT l.test)
        AND l.updated_at < now() - interval '10 minutes' * CASE WHEN $1::boolean OR $2::boolean THEN 0 ELSE 1 END
      ORDER BY l.updated_at DESC LIMIT 300`, [req.query.show === 'all', req.query.test === '1']);
  res.json(await comments.attach(rows));
}

// PATCH /api/admin/checkout-leads/:id  { status }
async function adminUpdate(req, res) {
  if (!STATUS.includes(req.body?.status) || !/^\d{1,15}$/.test(req.params.id)) return res.status(400).json({ error: 'Unknown status' });
  const r = await db.query('UPDATE checkout_leads SET status = $1 WHERE id = $2', [req.body.status, req.params.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
}

module.exports = { comments, ensureSchema, start, linkOrder, adminList, adminUpdate, isTest };
