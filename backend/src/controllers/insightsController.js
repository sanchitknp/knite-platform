// Website visits and clicks (first party). Written by /insights.js, read by Admin > Website Clicks.
// No IP address, name, phone number or customer id is stored.
const jwt = require('jsonwebtoken');
const db = require('../db');
const { COOKIE_NAME, TEAM_COOKIE, JWT_SECRET } = require('../middleware/adminAuth');

const KEEP_DAYS = 400;
const TZ = 'Asia/Kolkata';

async function ensureSchema() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS site_events (
      id        BIGSERIAL PRIMARY KEY,
      at        TIMESTAMPTZ NOT NULL DEFAULT now(),
      visit     TEXT NOT NULL,
      type      TEXT NOT NULL,
      page      TEXT NOT NULL,
      area      TEXT,
      label     TEXT,
      kind      TEXT,
      target    TEXT,
      product   TEXT,
      source    TEXT,
      campaign  TEXT,
      device    TEXT,
      staff     BOOLEAN NOT NULL DEFAULT false
    )`);
  await db.query('CREATE INDEX IF NOT EXISTS site_events_at_idx ON site_events (at)');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_product_idx ON site_events (product, at) WHERE product IS NOT NULL');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_staff_idx ON site_events (visit) WHERE staff');
  const tidy = () => db.query(`DELETE FROM site_events WHERE at < now() - interval '${KEEP_DAYS} days'`).catch((e) => console.error('[INSIGHTS] tidy:', e.message));
  await tidy();
  setInterval(tidy, 24 * 3600 * 1000).unref();
}

// ── POST /api/insights (public) ──
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|python|curl|wget|axios|monitor|pingdom|gtmetrix/i;
const TYPES = new Set(['view', 'click', 'search']);
const text = (v, n) => { const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n) : ''; return s || null; };

// Our own team: a device that has ever signed in to the admin panel, or is signed in now.
function isStaff(req) {
  if (req.cookies?.[TEAM_COOKIE] === '1') return true;
  try { jwt.verify(req.cookies?.[COOKIE_NAME] || '', JWT_SECRET, { algorithms: ['HS256'] }); return true; } catch { return false; }
}

async function collect(req, res) {
  res.sendStatus(204);                       // never make a visitor wait for this
  try {
    const b = req.body || {};
    if (BOT.test(req.get('user-agent') || 'bot')) return;
    const origin = req.get('origin');
    if (origin && new URL(origin).hostname !== req.hostname) return;
    if (!/^[a-f0-9]{12,32}$/.test(b.v || '') || !Array.isArray(b.e)) return;
    const base = { visit: b.v, source: text(b.s, 40) || 'direct', campaign: text(b.c, 60), device: ['phone', 'tablet', 'computer'].includes(b.d) ? b.d : null, staff: isStaff(req) };
    const rows = b.e.slice(0, 40).filter((e) => e && TYPES.has(e.type) && /^\/[\w\-/.]{0,100}$/.test(e.page || '')).map((e) => ({
      ...base, type: e.type, page: e.page, area: text(e.area, 40), label: text(e.label, 80), kind: text(e.kind, 20), target: text(e.target, 80),
      product: /^[a-z0-9-]{2,80}$/.test(e.product || '') ? e.product : null }));
    if (!rows.length) return;
    const cols = ['visit', 'type', 'page', 'area', 'label', 'kind', 'target', 'product', 'source', 'campaign', 'device', 'staff'];
    const vals = [];
    const sql = rows.map((r) => `(${cols.map((c) => `$${vals.push(r[c])}`).join(',')})`).join(',');
    await db.query(`INSERT INTO site_events (${cols.join(',')}) VALUES ${sql}`, vals);
  } catch (e) { console.error('[INSIGHTS] collect:', e.message); }
}

// ── Admin ──
// Period = the last N days including today, in Indian time. The comparison is the same stretch just before it.
async function period(req) {
  const days = [1, 7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
  const { rows } = await db.query(
    `SELECT f AS from, f - $1::int * interval '1 day' AS pfrom, now() AS to, now() - $1::int * interval '1 day' AS pto
     FROM (SELECT (date_trunc('day', now() AT TIME ZONE '${TZ}') - ($1::int - 1) * interval '1 day') AT TIME ZONE '${TZ}' AS f) x`, [days]);
  return { days, staff: req.query.staff === '1', ...rows[0] };
}
// One event by our team makes the whole visit ours, so pages opened just before signing in are left out too.
const NOT_OURS = '($3::boolean OR visit NOT IN (SELECT visit FROM site_events WHERE staff))';
// Instagram and Facebook ads arrive as "ig" and "fb": count them with Instagram and Facebook.
const SOURCE = "CASE min(source) WHEN 'ig' THEN 'instagram' WHEN 'fb' THEN 'facebook' ELSE min(source) END";
const LINKS = `
  SELECT label, area, kind, target, count(*)::int AS clicks, count(DISTINCT visit)::int AS visits, max(at) AS last
  FROM site_events
  WHERE type = 'click' AND at >= $1 AND at <= $2 AND ${NOT_OURS}
    AND ($4::text IS NULL OR product = $4) AND ($5::text IS NULL OR page = $5)
  GROUP BY label, area, kind, target ORDER BY clicks DESC, visits DESC, label LIMIT 300`;

async function links(req, res) {
  const p = await period(req);
  const { rows } = await db.query(LINKS, [p.from, p.to, p.staff, text(req.query.product, 80), text(req.query.page, 100)]);
  res.json({ links: rows });
}

async function summary(req, res) {
  const p = await period(req);
  const A = [p.from, p.to, p.staff], W = 'at >= $1 AND at <= $2 AND ' + NOT_OURS;
  const totals = (a) => db.query(`
    SELECT count(DISTINCT visit)::int AS visits,
      count(*) FILTER (WHERE type='view')::int AS views,
      count(*) FILTER (WHERE type='click')::int AS clicks,
      count(*) FILTER (WHERE type='click' AND kind='amazon')::int AS amazon,
      count(*) FILTER (WHERE type='click' AND kind IN ('whatsapp','call','email'))::int AS contact,
      count(*) FILTER (WHERE type='click' AND kind IN ('cart','buy'))::int AS cart
    FROM site_events WHERE ${W}`, a);
  const orderCount = (f, t) => db.query(`SELECT count(*)::int AS n FROM shop_orders WHERE created_at >= $1 AND created_at <= $2 AND status <> 'cancelled'`, [f, t]);

  const [cur, prev, ord, pord, daily, products, top, pages, sources, searches, devices, steps, first, own] = await Promise.all([
    totals(A), totals([p.pfrom, p.pto, p.staff]), orderCount(p.from, p.to), orderCount(p.pfrom, p.pto),
    db.query(`
      SELECT to_char(d, 'YYYY-MM-DD') AS day, COALESCE(v,0)::int AS visits, COALESCE(c,0)::int AS clicks
      FROM generate_series(($1::timestamptz AT TIME ZONE '${TZ}')::date, ($2::timestamptz AT TIME ZONE '${TZ}')::date, interval '1 day') d
      LEFT JOIN (SELECT (at AT TIME ZONE '${TZ}')::date AS day, count(DISTINCT visit) v, count(*) FILTER (WHERE type='click') c
                 FROM site_events WHERE ${W} GROUP BY 1) e ON e.day = d::date ORDER BY d`, A),
    db.query(`
      SELECT p.slug, p.name, p.category,
        COALESCE(e.clicks,0)::int AS clicks, COALESCE(e.views,0)::int AS views, COALESCE(e.cart,0)::int AS cart, COALESCE(e.buy,0)::int AS buy,
        COALESCE(e.amazon,0)::int AS amazon, COALESCE(e.contact,0)::int AS contact, COALESCE(o.units,0)::int AS units
      FROM products p
      LEFT JOIN (SELECT product,
          count(*) FILTER (WHERE type='click' AND kind='product') clicks, count(*) FILTER (WHERE type='view') views,
          count(*) FILTER (WHERE type='click' AND kind='cart') cart, count(*) FILTER (WHERE type='click' AND kind='buy') buy,
          count(*) FILTER (WHERE type='click' AND kind='amazon') amazon, count(*) FILTER (WHERE type='click' AND kind IN ('whatsapp','call','email')) contact
        FROM site_events WHERE product IS NOT NULL AND ${W} GROUP BY product) e ON e.product = p.slug
      LEFT JOIN (SELECT i.product_id, sum(i.quantity) units FROM shop_order_items i JOIN shop_orders s ON s.id = i.order_id
        WHERE s.created_at >= $1 AND s.created_at <= $2 AND s.status <> 'cancelled' GROUP BY 1) o ON o.product_id = p.id
      WHERE p.is_active ORDER BY COALESCE(e.clicks,0) + COALESCE(e.views,0) DESC, p.sort_order`, A),
    db.query(LINKS, [...A, null, null]),
    db.query(`SELECT page, count(*)::int AS views, count(DISTINCT visit)::int AS visits FROM site_events WHERE type='view' AND page <> '/product' AND ${W} GROUP BY page ORDER BY views DESC LIMIT 100`, A),
    db.query(`
      SELECT source, count(*)::int AS visits, count(*) FILTER (WHERE bought)::int AS action
      FROM (SELECT visit, ${SOURCE} AS source, bool_or(type='click' AND kind IN ('cart','buy','amazon')) AS bought FROM site_events WHERE ${W} GROUP BY visit) v
      GROUP BY source ORDER BY visits DESC LIMIT 50`, A),
    db.query(`SELECT label AS q, count(*)::int AS n, (array_agg(target ORDER BY at DESC))[1] AS results FROM site_events WHERE type='search' AND ${W} GROUP BY label ORDER BY n DESC, q LIMIT 50`, A),
    db.query(`SELECT COALESCE(device,'computer') AS device, count(DISTINCT visit)::int AS visits FROM site_events WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, A),
    db.query(`
      SELECT count(*)::int AS visits, count(*) FILTER (WHERE p)::int AS product, count(*) FILTER (WHERE c)::int AS cart, count(*) FILTER (WHERE k)::int AS checkout, count(*) FILTER (WHERE a)::int AS amazon
      FROM (SELECT visit, bool_or(type='view' AND product IS NOT NULL) p, bool_or(kind IN ('cart','buy')) c, bool_or(type='view' AND page='/checkout') k, bool_or(kind='amazon') a
            FROM site_events WHERE ${W} GROUP BY visit) v`, A),
    db.query('SELECT min(at) AS since FROM site_events'),
    db.query('SELECT count(DISTINCT visit)::int AS n FROM site_events WHERE staff AND at >= $1 AND at <= $2', [p.from, p.to]),
  ]);
  res.json({
    days: p.days, since: first.rows[0].since, own: own.rows[0].n,
    now: { ...cur.rows[0], orders: ord.rows[0].n }, before: { ...prev.rows[0], orders: pord.rows[0].n },
    // a comparison is only fair if counting had already started when the earlier period began
    comparable: !!first.rows[0].since && new Date(first.rows[0].since) <= new Date(p.pfrom),
    daily: daily.rows, products: products.rows, links: top.rows, pages: pages.rows, sources: sources.rows, searches: searches.rows, devices: devices.rows,
    steps: { ...steps.rows[0], orders: ord.rows[0].n },
  });
}

module.exports = { ensureSchema, collect, summary, links };
