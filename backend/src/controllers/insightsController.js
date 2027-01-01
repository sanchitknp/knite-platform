// Website visits, clicks, reading time and checkout steps (first party). Written by /insights.js, read by Admin > Website Clicks.
// No name, phone number, email, address or anything typed is stored. The IP address is kept for 30 days, then cleared.
const net = require('net');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { COOKIE_NAME, TEAM_COOKIE, JWT_SECRET, NET } = require('../middleware/adminAuth');
const geoip = require('../services/geoip');

const KEEP_DAYS = 400;
const KEEP_IP_DAYS = 30;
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
  await db.query(`ALTER TABLE site_events
    ADD COLUMN IF NOT EXISTS pv TEXT, ADD COLUMN IF NOT EXISTS visitor TEXT,
    ADD COLUMN IF NOT EXISTS adset TEXT, ADD COLUMN IF NOT EXISTS ad TEXT, ADD COLUMN IF NOT EXISTS placement TEXT,
    ADD COLUMN IF NOT EXISTS state TEXT, ADD COLUMN IF NOT EXISTS city TEXT, ADD COLUMN IF NOT EXISTS ip INET,
    ADD COLUMN IF NOT EXISTS test BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS data JSONB,
    ADD COLUMN IF NOT EXISTS team BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS country TEXT`);
  await db.query('CREATE TABLE IF NOT EXISTS team_networks (day DATE NOT NULL, net CIDR NOT NULL, PRIMARY KEY (day, net))');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_team_idx ON site_events (visit) WHERE team');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_visit_idx ON site_events (visit, id)');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_type_idx ON site_events (type, at)');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_test_idx ON site_events (visit) WHERE test');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_at_idx ON site_events (at)');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_product_idx ON site_events (product, at) WHERE product IS NOT NULL');
  await db.query('CREATE INDEX IF NOT EXISTS site_events_staff_idx ON site_events (visit) WHERE staff');
  const tidy = async () => {
    try {
      await markTeam();                      // before the addresses it needs are cleared
      await db.query(`DELETE FROM team_networks WHERE day < current_date - ${KEEP_IP_DAYS + 1}`);
      await db.query(`DELETE FROM site_events WHERE at < now() - interval '${KEEP_DAYS} days'`);
      await db.query(`UPDATE site_events SET ip = NULL WHERE ip IS NOT NULL AND at < now() - interval '${KEEP_IP_DAYS} days'`);
      await db.query(`UPDATE shop_orders SET ad_info = ad_info - 'ip' - 'ua' WHERE ad_info ? 'ip' AND created_at < now() - interval '${KEEP_IP_DAYS} days'`);
    } catch (e) { console.error('[INSIGHTS] tidy:', e.message); }
  };
  await tidy();
  fillPlaces().catch((e) => console.error('[INSIGHTS] places:', e.message));      // not awaited: the site starts without it
  setInterval(tidy, 24 * 3600 * 1000).unref();
}

// Visits saved before the location file was there: fill in where they came from while their address is still kept (30 days)
async function fillPlaces() {
  if (!await geoip.ready) return;
  const { rows } = await db.query('SELECT DISTINCT host(ip) AS ip FROM site_events WHERE ip IS NOT NULL AND country IS NULL');
  const found = rows.map((r) => ({ ip: r.ip, ...geoip.lookup(r.ip) })).filter((r) => r.country);
  for (let i = 0; i < found.length; i += 500) {
    const part = found.slice(i, i + 500), col = (k) => part.map((r) => r[k]);
    await db.query(`UPDATE site_events e SET country = p.country, state = p.state, city = p.city
      FROM unnest($1::inet[], $2::text[], $3::text[], $4::text[]) AS p(ip, country, state, city) WHERE e.ip = p.ip AND e.country IS NULL`, [col('ip'), col('country'), col('state'), col('city')]);
  }
  if (found.length) console.log(`[INSIGHTS] places filled in for ${found.length} addresses`);
}

// ── POST /api/insights (public) ──
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|python|curl|wget|axios|monitor|pingdom|gtmetrix/i;
const text = (v, n) => { const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n) : ''; return s || null; };
const noNumbers = (s) => (s && (/\d(?:[\s-]?\d){9}/.test(s) || /\S@\S/.test(s)) ? null : s);   // safety net: never a phone number or email

// Every event type, and the only details each one may carry. Anything else that is sent is dropped.
const int = (max) => (v) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.max(0, Math.min(max, Math.round(+v))) : undefined);
const oneOf = (...list) => (v) => (list.includes(v) ? v : undefined);
const SECTION = /^[a-z_]{2,24}$/;
const section = (v) => (SECTION.test(v || '') ? v : undefined);
const sections = (v) => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k, n]) => SECTION.test(k) && +n > 0).slice(0, 24).map(([k, n]) => [k, int(7200)(n)])) : undefined);
const FIELDS = oneOf('phone', 'name', 'whatsapp_ok', 'pincode', 'line1', 'line2', 'city', 'state', 'email', 'alt_phone', 'notes');
const TYPES = {
  view: {}, click: {}, search: {},
  page_speed: { load_ms: int(120000), lcp_ms: int(120000) },
  page_leave: { seconds: int(7200), scroll: int(100), last_section: section, sections },
  rage_tap: {},
  error: { message: (v) => noNumbers(text(String(v || '').replace(/[?#]\S*/g, ''), 120)) || undefined, status: int(599) },
  coverage_open: {},
  pincode_check: { result: oneOf('available', 'arranged', 'invalid') },
  checkout_start: { total: int(1000000), items: int(150) },
  phone_given: {}, place_order: { method: oneOf('online', 'cod') }, payment_opened: {},
  field_done: { field: FIELDS, valid: (v) => v === true },
  field_error: { field: FIELDS },
  // Why an order was not saved or not paid. box = a box was empty or wrong, and field says which one.
  order_problem: { reason: oneOf('box', 'stock', 'limit', 'coupon', 'refused', 'server', 'connection', 'payment_page'), field: FIELDS, status: int(599) },
  poll_shown: {},
  poll_answer: { answer: oneOf('price', 'installation', 'warranty', 'trust', 'comparing', 'looking') },
  callback_request: { from: oneOf('question', 'link') },
};
const details = (type, d) => {
  const out = {};
  for (const [k, check] of Object.entries(TYPES[type])) { const v = check((d || {})[k]); if (v !== undefined) out[k] = v; }
  return Object.keys(out).length ? out : null;
};

// Our own team: a device that has ever signed in to the admin panel, or is signed in now.
function isStaff(req) {
  if (req.cookies?.[TEAM_COOKIE] === '1') return true;
  try { jwt.verify(req.cookies?.[COOKIE_NAME] || '', JWT_SECRET, { algorithms: ['HS256'] }); return true; } catch { return false; }
}

// Marks visits that are ours although nobody signed in during them: an earlier or later visit on a team device,
// and any device on an internet connection that an admin used the same day. Nothing is deleted; reports leave marked visits out.
let marking = null, markedAt = 0;
function markTeam() {
  if (marking || Date.now() - markedAt < 30000) return marking || Promise.resolve();
  marking = (async () => {
    await db.query(`INSERT INTO team_networks (day, net) SELECT DISTINCT (at AT TIME ZONE '${TZ}')::date, ${NET('ip')} FROM site_events WHERE staff AND ip IS NOT NULL ON CONFLICT DO NOTHING`);
    await db.query(`UPDATE site_events e SET team = true WHERE NOT team AND NOT staff AND (
        visitor IN (SELECT visitor FROM site_events WHERE staff AND visitor IS NOT NULL)
        OR (ip IS NOT NULL AND ((at AT TIME ZONE '${TZ}')::date, ${NET('ip')}) IN (SELECT day, net FROM team_networks)))`);
    markedAt = Date.now();
  })().catch((e) => console.error('[INSIGHTS] team:', e.message)).finally(() => { marking = null; });
  return marking;
}

async function collect(req, res) {
  res.sendStatus(204);                       // never make a visitor wait for this
  try {
    const b = req.body || {};
    if (BOT.test(req.get('user-agent') || 'bot')) return;
    const origin = req.get('origin');
    if (origin && new URL(origin).hostname !== req.hostname) return;
    if (!/^[a-f0-9]{12,32}$/.test(b.v || '') || !Array.isArray(b.e)) return;
    const place = geoip.lookup(req.ip);
    const base = { visit: b.v, source: text(b.s, 40) || 'direct', campaign: text(b.c, 60), adset: text(b.as, 60), ad: text(b.ad, 60), placement: text(b.pl, 60),
      device: ['phone', 'tablet', 'computer'].includes(b.d) ? b.d : null, visitor: /^[a-f0-9]{18}$/.test(b.u || '') ? b.u : null,
      country: place.country, state: place.state, city: place.city, ip: net.isIP(req.ip || '') ? req.ip : null, staff: isStaff(req), test: b.t === 1 };
    const rows = b.e.slice(0, 40).filter((e) => e && Object.hasOwn(TYPES, e.type) && /^\/[\w\-/.]{0,100}$/.test(e.page || '')).map((e) => ({
      ...base, type: e.type, page: e.page, area: text(e.area, 40), label: noNumbers(text(e.label, 80)), kind: text(e.kind, 20), target: text(e.target, 80),
      product: /^[a-z0-9-]{2,80}$/.test(e.product || '') ? e.product : null, pv: /^[a-f0-9]{12}$/.test(e.pv || '') ? e.pv : null, data: details(e.type, e.data) }));
    if (!rows.length) return;
    const cols = ['visit', 'type', 'page', 'area', 'label', 'kind', 'target', 'product', 'source', 'campaign', 'device', 'staff', 'pv', 'visitor', 'adset', 'ad', 'placement', 'country', 'state', 'city', 'ip', 'test', 'data'];
    const vals = [];
    const sql = rows.map((r) => `(${cols.map((c) => `$${vals.push(r[c])}`).join(',')})`).join(',');
    await db.query(`INSERT INTO site_events (${cols.join(',')}) VALUES ${sql}`, vals);
  } catch (e) { console.error('[INSIGHTS] collect:', e.message); }
}

// Steps the server sees for itself (order saved, payment result): the visitor may have closed the page by then.
// The row copies where the visit came from, so an order can be traced to its ad.
async function record(visit, type, data, test) {
  if (!/^[a-f0-9]{12,32}$/.test(visit || '')) return;
  try {
    await db.query(
      `INSERT INTO site_events (visit, type, page, data, source, campaign, adset, ad, placement, device, visitor, country, state, city, staff, test)
       SELECT visit, $2, '/checkout', $3, source, campaign, adset, ad, placement, device, visitor, country, state, city, staff, test OR $4 FROM site_events WHERE visit = $1 ORDER BY id LIMIT 1`,
      [visit, type, data, !!test]);
  } catch (e) { console.error('[INSIGHTS] record:', e.message); }
}
const visitId = (v) => (/^[a-f0-9]{12,32}$/.test(v || '') ? v : null);

// ── Admin ──
// Period = the last N days including today, in Indian time. The comparison is the same stretch just before it.
async function period(req) {
  await markTeam();
  const days = [1, 7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
  const { rows } = await db.query(
    `SELECT f AS from, f - $1::int * interval '1 day' AS pfrom, now() AS to, now() - $1::int * interval '1 day' AS pto
     FROM (SELECT (date_trunc('day', now() AT TIME ZONE '${TZ}') - ($1::int - 1) * interval '1 day') AT TIME ZONE '${TZ}' AS f) x`, [days]);
  return { days, staff: req.query.staff === '1', ...rows[0] };
}
// One event by our team makes the whole visit ours, so pages opened just before signing in are left out too. TEST visits are left out the same way.
const NOT_OURS = '($3::boolean OR visit NOT IN (SELECT visit FROM site_events WHERE staff OR test OR team))';
// One person = one browser, or everyone on the same internet connection on the same day. Joined to visits as w(visit, person).
const PEOPLE = (where) => `(SELECT visit, min(r) OVER (PARTITION BY u) AS person FROM (
    SELECT visit, u, min(u) OVER (PARTITION BY COALESCE(n || ' ' || d, visit)) AS r FROM (
      SELECT visit, COALESCE(min(visitor), visit) AS u, min(${NET('ip')}::text) AS n, min((at AT TIME ZONE '${TZ}')::date)::text AS d FROM site_events WHERE ${where} GROUP BY visit) a) b) w`;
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
      count(DISTINCT person) FILTER (WHERE type='click' AND kind='amazon')::int AS amazon,
      count(DISTINCT person) FILTER (WHERE type='click' AND kind IN ('whatsapp','call','email'))::int AS contact,
      count(DISTINCT person) FILTER (WHERE type='click' AND kind IN ('cart','buy'))::int AS cart,
      count(*) FILTER (WHERE type='click' AND kind='amazon')::int AS amazon_clicks,
      count(*) FILTER (WHERE type='click' AND kind IN ('whatsapp','call','email'))::int AS contact_clicks,
      count(*) FILTER (WHERE type='click' AND kind IN ('cart','buy'))::int AS cart_clicks
    FROM site_events JOIN ${PEOPLE(W)} USING (visit) WHERE ${W}`, a);
  const orderCount = (f, t) => db.query(`SELECT count(*)::int AS n FROM shop_orders WHERE created_at >= $1 AND created_at <= $2 AND status <> 'cancelled' AND NOT test`, [f, t]);

  const [cur, prev, ord, pord, daily, products, top, pages, sources, searches, devices, steps, first, own, places] = await Promise.all([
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
          count(DISTINCT person) FILTER (WHERE type='click' AND kind='cart') cart, count(DISTINCT person) FILTER (WHERE type='click' AND kind='buy') buy,
          count(DISTINCT person) FILTER (WHERE type='click' AND kind='amazon') amazon, count(DISTINCT person) FILTER (WHERE type='click' AND kind IN ('whatsapp','call','email')) contact
        FROM site_events JOIN ${PEOPLE(W)} USING (visit) WHERE product IS NOT NULL AND ${W} GROUP BY product) e ON e.product = p.slug
      LEFT JOIN (SELECT i.product_id, sum(i.quantity) units FROM shop_order_items i JOIN shop_orders s ON s.id = i.order_id
        WHERE s.created_at >= $1 AND s.created_at <= $2 AND s.status <> 'cancelled' AND NOT s.test GROUP BY 1) o ON o.product_id = p.id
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
    db.query('SELECT count(DISTINCT visit)::int AS n FROM site_events WHERE (staff OR team) AND at >= $1 AND at <= $2', [p.from, p.to]),
    // People by state, and by city within it. Orders are the ones that were not cancelled.
    db.query(`
      SELECT country, state, city, GROUPING(city) = 1 AS whole, count(DISTINCT person)::int AS people, count(DISTINCT person) FILTER (WHERE cart)::int AS cart, count(DISTINCT person) FILTER (WHERE ordered)::int AS ordered
      FROM (SELECT visit, min(country) AS country, CASE WHEN min(country) = 'IN' THEN min(state) END AS state, CASE WHEN min(country) = 'IN' THEN min(city) END AS city, bool_or(type='click' AND kind IN ('cart','buy')) AS cart,
              visit IN (SELECT visit FROM shop_orders WHERE visit IS NOT NULL AND status <> 'cancelled' AND NOT test) AS ordered
            FROM site_events WHERE ${W} GROUP BY visit) v JOIN ${PEOPLE(W)} USING (visit)
      GROUP BY GROUPING SETS ((country, state), (country, state, city)) ORDER BY people DESC, state, city`, A),
  ]);
  res.json({
    days: p.days, since: first.rows[0].since, own: own.rows[0].n,
    now: { ...cur.rows[0], orders: ord.rows[0].n }, before: { ...prev.rows[0], orders: pord.rows[0].n },
    // a comparison is only fair if counting had already started when the earlier period began
    comparable: !!first.rows[0].since && new Date(first.rows[0].since) <= new Date(p.pfrom),
    daily: daily.rows, products: products.rows, links: top.rows, pages: pages.rows, sources: sources.rows, searches: searches.rows, devices: devices.rows, places: places.rows,
    steps: { ...steps.rows[0], orders: ord.rows[0].n },
  });
}

module.exports = { ensureSchema, collect, record, visitId, summary, links, period, NOT_OURS };
