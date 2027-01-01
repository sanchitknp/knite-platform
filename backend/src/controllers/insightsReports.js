// Admin > Website Clicks > "Why visitors leave": reading time, page sections, checkout steps, ads and answers.
// Only visits measured by the newer tracker are used (they have a page-view id), so older visits don't pull the percentages down.
const db = require('../db');
const { period, NOT_OURS } = require('./insightsController');
const { familyOf } = require('./seoPages');
const { NET } = require('../middleware/adminAuth');

const SLUG = /^[a-z0-9-]{2,80}$/;
const PARTS = ['/product', '/', '/warranty'];   // pages whose parts have names (data-section)

// $1 from  $2 to  $3 include our own visits  $4 all | ad | other
const BASE = `
  WITH ev AS (SELECT * FROM site_events WHERE at >= $1 AND at <= $2 AND ${NOT_OURS}),
  vs AS (SELECT visit, bool_or(campaign IS NOT NULL) AS from_ad FROM ev GROUP BY visit HAVING bool_or(pv IS NOT NULL)),
  e  AS (SELECT ev.* FROM ev JOIN vs USING (visit) WHERE $4 = 'all' OR ($4 = 'ad') = vs.from_ad),
  lv AS (SELECT DISTINCT ON (pv) id, pv, visit, page, product, data FROM e WHERE type = 'page_leave' AND pv IS NOT NULL ORDER BY pv, (data->>'seconds')::int DESC, id DESC)`;
const MEDIAN = (x) => `percentile_cont(0.5) WITHIN GROUP (ORDER BY ${x})`;

async function behaviour(req, res) {
  const p = await period(req);
  const seg = ['ad', 'other'].includes(req.query.from) ? req.query.from : 'all';
  const product = SLUG.test(req.query.product || '') ? req.query.product : null;
  const part = PARTS.includes(req.query.page) ? req.query.page : '/product';
  const A = [p.from, p.to, p.staff, seg], B = [...A, product], C = [...A, part === '/product' ? product : null, part];
  const q = (sql, args = A) => db.query(BASE + sql, args).then((r) => r.rows);

  const [steps, pages, sections, reading, last, fields, stopped, payments, ads, answers, asked, speed, problems, coverage, products, since, problemsAtOrder] = await Promise.all([
    // 1. From product page to paid
    q(`SELECT count(*)::int AS product, count(*) FILTER (WHERE l.secs >= 10)::int AS stayed, count(*) FILTER (WHERE l.price)::int AS price, count(*) FILTER (WHERE l.inst)::int AS installation,
         count(*) FILTER (WHERE x.tapped)::int AS tapped, count(*) FILTER (WHERE x.opened)::int AS checkout, count(*) FILTER (WHERE x.phone)::int AS phone,
         count(*) FILTER (WHERE x.ordered)::int AS ordered, count(*) FILTER (WHERE x.paid)::int AS paid, count(*) FILTER (WHERE x.amazon)::int AS amazon
       FROM (SELECT visit, bool_or(type = 'view' AND page = '/product' AND ($5::text IS NULL OR product = $5)) AS saw,
               bool_or(type = 'click' AND kind IN ('buy','cart') AND ($5::text IS NULL OR product = $5)) AS tapped, bool_or(type = 'click' AND kind = 'amazon' AND ($5::text IS NULL OR product = $5)) AS amazon,
               bool_or(type = 'view' AND page = '/checkout') AS opened, bool_or(type IN ('phone_given','order_created')) AS phone, bool_or(type = 'order_created') AS ordered,
               bool_or(type = 'payment_result' AND data->>'result' = 'paid') AS paid
             FROM e GROUP BY visit) x
       LEFT JOIN (SELECT visit, sum((data->>'seconds')::int) AS secs, bool_or(data->'sections' ? 'price') AS price, bool_or(data->'sections' ? 'installation') AS inst
             FROM lv WHERE page = '/product' AND ($5::text IS NULL OR product = $5) GROUP BY visit) l USING (visit)
       WHERE x.saw`, B),
    // Time on each page, and where the visit ended
    q(`SELECT page, count(DISTINCT visit)::int AS visits, round(${MEDIAN("(data->>'seconds')::int")})::int AS seconds, round(${MEDIAN("(data->>'scroll')::int")})::int AS scroll,
         count(*) FILTER (WHERE id = last_id)::int AS left_here
       FROM (SELECT lv.*, max(id) OVER (PARTITION BY visit) AS last_id FROM lv) z GROUP BY page ORDER BY visits DESC, page LIMIT 40`),
    // 2. Parts of a page
    q(`SELECT j.key AS section, count(DISTINCT visit)::int AS seen, round(${MEDIAN('j.value::int')})::int AS seconds
       FROM lv, jsonb_each_text(COALESCE(lv.data->'sections', '{}')) j WHERE page = $6 AND ($5::text IS NULL OR product = $5) GROUP BY 1`, C),
    q(`SELECT count(DISTINCT visit)::int AS visits, round(${MEDIAN("(data->>'seconds')::int")})::int AS seconds, round(${MEDIAN("(data->>'scroll')::int")})::int AS scroll
       FROM lv WHERE page = $6 AND ($5::text IS NULL OR product = $5)`, C),
    q(`SELECT data->>'last_section' AS section, count(*)::int AS n FROM (SELECT DISTINCT ON (visit) visit, data FROM lv WHERE page = $6 AND ($5::text IS NULL OR product = $5) ORDER BY visit, id DESC) z
       WHERE data->>'last_section' IS NOT NULL GROUP BY 1`, C),
    // 3. Checkout: boxes filled in, and the last thing done by people who did not order
    q(`SELECT data->>'field' AS field, count(DISTINCT visit) FILTER (WHERE type = 'field_done' AND (data->>'valid')::boolean)::int AS done, count(DISTINCT visit) FILTER (WHERE type = 'field_error')::int AS errors
       FROM e WHERE type IN ('field_done','field_error') AND data ? 'field' GROUP BY 1`),
    q(`SELECT step, count(*)::int AS n FROM (SELECT DISTINCT ON (visit) visit, CASE WHEN type = 'field_done' THEN data->>'field' WHEN type = 'order_problem' THEN 'problem:' || (data->>'reason') || COALESCE(':' || (data->>'field'), '') WHEN type = 'view' THEN 'opened' ELSE type END AS step FROM e
         WHERE (type IN ('field_done','phone_given','place_order','order_problem') OR (type = 'view' AND page = '/checkout')) AND visit NOT IN (SELECT visit FROM e WHERE type = 'order_created')
         ORDER BY visit, (type <> 'view') DESC, id DESC) z GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT data->>'result' AS result, count(DISTINCT visit)::int AS n FROM e WHERE type = 'payment_result' GROUP BY 1
       UNION ALL SELECT 'cod', count(DISTINCT visit)::int FROM e WHERE type = 'order_created' AND data->>'method' = 'cod'`),
    // 4. Ads
    q(`SELECT campaign, adset, ad, placement, count(*)::int AS visits, count(*) FILTER (WHERE secs >= 10)::int AS stayed, count(*) FILTER (WHERE tapped)::int AS tapped,
         count(*) FILTER (WHERE phone)::int AS phone, count(*) FILTER (WHERE ordered)::int AS ordered, count(*) FILTER (WHERE amazon)::int AS amazon
       FROM (SELECT visit, min(campaign) AS campaign, min(adset) AS adset, min(ad) AS ad, min(placement) AS placement, bool_or(kind IN ('buy','cart')) AS tapped, bool_or(kind = 'amazon') AS amazon,
               bool_or(type = 'phone_given') AS phone, bool_or(type = 'order_created') AS ordered FROM e WHERE campaign IS NOT NULL GROUP BY visit) x
       LEFT JOIN (SELECT visit, sum((data->>'seconds')::int) AS secs FROM lv GROUP BY visit) l USING (visit) GROUP BY 1,2,3,4 ORDER BY visits DESC LIMIT 50`),
    // 6. Answers to "What's stopping you?"
    q(`SELECT data->>'answer' AS answer, product, count(DISTINCT visit)::int AS n FROM e WHERE type = 'poll_answer' AND ($5::text IS NULL OR product = $5) GROUP BY 1, 2 ORDER BY 3 DESC, 2`, B),
    q(`SELECT count(DISTINCT visit) FILTER (WHERE type = 'poll_shown')::int AS n, count(DISTINCT visit) FILTER (WHERE type = 'callback_request')::int AS callbacks, count(DISTINCT visit) FILTER (WHERE type = 'callback_request' AND data->>'from' = 'link')::int AS from_link FROM e WHERE type IN ('poll_shown','callback_request') AND ($5::text IS NULL OR product = $5)`, B),
    // Slow pages, repeated taps and errors
    q(`SELECT page, count(*)::int AS n, round(${MEDIAN('ms')})::int AS ms, round((percentile_cont(0.9) WITHIN GROUP (ORDER BY ms)))::int AS slow_ms
       FROM (SELECT page, COALESCE(data->>'lcp_ms', data->>'load_ms')::int AS ms FROM e WHERE type = 'page_speed') z WHERE ms IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 15`),
    q(`SELECT type, page, COALESCE(data->>'message', label, area, 'Unknown') AS what, count(*)::int AS n, count(DISTINCT visit)::int AS visits FROM e WHERE type IN ('rage_tap','error') GROUP BY 1,2,3 ORDER BY visits DESC, n DESC LIMIT 30`),
    // The coverage page: how many opened it, and what they did next
    q(`SELECT COALESCE(next, 'left') AS next, count(*)::int AS n FROM (SELECT page, type, lead(CASE WHEN type = 'click' THEN kind ELSE page END) OVER (PARTITION BY visit ORDER BY id) AS next
         FROM e WHERE type = 'view' OR (type = 'click' AND kind IN ('amazon','whatsapp','call'))) z WHERE page = '/warranty' AND type = 'view' GROUP BY 1 ORDER BY 2 DESC LIMIT 8`),
    db.query('SELECT slug, name FROM products WHERE is_active ORDER BY sort_order, name').then((r) => r.rows),
    db.query('SELECT min(at) AS at FROM site_events WHERE pv IS NOT NULL').then((r) => r.rows[0].at),
    // Every reason an order did not go through, and how many of those visitors ordered after all
    q(`SELECT data->>'reason' AS reason, data->>'field' AS field, count(DISTINCT visit)::int AS n,
         count(DISTINCT visit) FILTER (WHERE visit IN (SELECT visit FROM e WHERE type = 'order_created'))::int AS ordered
       FROM e WHERE type = 'order_problem' AND data ? 'reason' GROUP BY 1, 2 ORDER BY 3 DESC`),
  ]);
  const by = Object.fromEntries(last.map((x) => [x.section, x.n]));
  // One line per answer, with the models those visitors were looking at (all colours of a purifier together)
  const model = (slug) => familyOf(slug)?.name || (products.find((x) => x.slug === slug)?.name || 'Other').replace(/^Knite /, '');
  const list = Object.values(answers.reduce((m, x) => { const a = (m[x.answer] ||= { answer: x.answer, n: 0, products: [] }); a.n += x.n; const k = model(x.product), had = a.products.find((y) => y.name === k); if (had) had.n += x.n; else a.products.push({ name: k, n: x.n }); return m; }, {})).sort((a, b) => b.n - a.n);
  list.forEach((a) => a.products.sort((x, y) => y.n - x.n));
  res.json({ days: p.days, since, steps: steps[0], pages, reading: reading[0], reasons: problemsAtOrder, sections: sections.map((x) => ({ ...x, last: by[x.section] || 0 })), fields, stopped, payments, ads,
    answers: { shown: asked[0].n, callbacks: asked[0].callbacks, fromLink: asked[0].from_link, list }, speed, problems, coverage, products });
}

// Landing pages: every page that visits began on, and what people did from there. Each person counts once per landing page;
// someone who came twice is counted by the visit on which they did more.
// ?land=<key> a page such as "/" or "/shop", or "p:aqua-flux" for a model (all colours together). Without it: the page most people landed on.
// ?ad=<id> one ad, ?ad=- everyone who did not come from an ad
async function landing(req, res) {
  const p = await period(req), W = 'at >= $1 AND at <= $2 AND ' + NOT_OURS;
  const ad = /^[a-z0-9 ._-]{1,60}$/.test(req.query.ad || '') ? req.query.ad : null;
  const items = (await db.query('SELECT slug, name FROM products')).rows, key = {}, names = {};
  for (const x of items) { const f = familyOf(x.slug); key[x.slug] = f ? f.key : x.slug; names['p:' + key[x.slug]] = f ? f.name : x.name.replace(/^Knite /, ''); }
  // One pass over the visits and no joins, so it stays quick however many there are. "person" is worked out as in PEOPLE (insightsController.js).
  // A step is a page they opened or a button that matters, in the order it happened
  const LAND = `WITH a AS (SELECT *, min(id) FILTER (WHERE type = 'view') OVER (PARTITION BY visit) AS first,
            CASE WHEN type = 'view' AND page = '/product' AND product IS NOT NULL THEN 'p:' || COALESCE($4::jsonb ->> product, product) WHEN type = 'view' THEN page
                 WHEN type = 'click' AND kind IN ('cart','buy','amazon','whatsapp','call','email') THEN '!' || kind WHEN type = 'order_created' THEN '!order' END AS step
          FROM site_events WHERE ${W}),
    b AS (SELECT *, max(CASE WHEN id = first THEN pv END) OVER (PARTITION BY visit) AS first_pv, max(CASE WHEN id = first THEN step END) OVER (PARTITION BY visit) AS landed FROM a),
    c AS (SELECT visit, landed, COALESCE(min(ad), min(campaign)) AS from_ad,
            (array_agg(step ORDER BY id) FILTER (WHERE step IS NOT NULL AND id >= first))[1:30] AS path, count(DISTINCT step) AS steps,
            max((data->>'seconds')::int) FILTER (WHERE type = 'page_leave' AND pv = first_pv) AS secs,
            bool_or(type = 'click' AND label LIKE 'Sale:%') AS sale, bool_or(step LIKE 'p:%' AND step <> landed) AS model, bool_or(step IN ('!cart','!buy')) AS cart, bool_or(step = '/checkout') AS checkout,
            bool_or(step = '!amazon') AS amazon, bool_or(step IN ('!whatsapp','!call','!email')) AS contact,
            visit IN (SELECT visit FROM shop_orders WHERE visit IS NOT NULL AND status <> 'cancelled' AND NOT test) AS ordered,
            COALESCE(min(visitor), visit) AS u, COALESCE(min(${NET('ip')}::text) || ' ' || min((at AT TIME ZONE 'Asia/Kolkata')::date)::text, visit) AS net
          FROM b WHERE landed IS NOT NULL GROUP BY visit, landed),
    d AS (SELECT *, min(u) OVER (PARTITION BY net) AS r FROM c),
    land AS (SELECT *, min(r) OVER (PARTITION BY u) AS person FROM d)`;
  const B = [p.from, p.to, p.staff, JSON.stringify(key)];
  const [found, began] = await Promise.all([
    db.query(`${LAND} SELECT landed, from_ad AS ad, GROUPING(from_ad) = 1 AS whole, count(DISTINCT person)::int AS n FROM land GROUP BY GROUPING SETS ((landed), (landed, from_ad)) ORDER BY n DESC, landed`, B),
    db.query('SELECT COALESCE(ad, campaign) AS ad, min(at) AS since FROM site_events WHERE COALESCE(ad, campaign) IS NOT NULL GROUP BY 1'),
  ]);
  const since = Object.fromEntries(began.rows.map((x) => [x.ad, x.since]));
  const pages = found.rows.filter((x) => x.whole).map((x) => ({ key: x.landed, name: names[x.landed] || null, n: x.n,
    ads: found.rows.filter((y) => !y.whole && y.ad && y.landed === x.landed).map((y) => ({ ad: y.ad, n: y.n, since: since[y.ad] })).sort((g, h) => new Date(h.since) - new Date(g.since)) }));
  const page = pages.find((x) => x.key === req.query.land) || pages[0];
  if (!page) return res.json({ pages: [], names });
  // An ad that brought nobody to this page in this period is ignored
  const from = ad === '-' || page.ads.some((x) => x.ad === ad) ? ad : null;
  const { rows } = await db.query(`${LAND},
      v AS (SELECT DISTINCT ON (person) person, path, secs, bool_or(sale) OVER w AS sale, bool_or(model) OVER w AS model, bool_or(cart) OVER w AS cart, bool_or(checkout) OVER w AS checkout,
              bool_or(amazon) OVER w AS amazon, bool_or(contact) OVER w AS contact, bool_or(ordered) OVER w AS ordered
            FROM land WHERE landed = $5 AND ($6::text IS NULL OR ($6 = '-' AND from_ad IS NULL) OR from_ad = $6) WINDOW w AS (PARTITION BY person) ORDER BY person, steps DESC, secs DESC NULLS LAST, visit)
      SELECT path, GROUPING(path) = 1 AS whole, count(*)::int AS n, count(*) FILTER (WHERE secs < 3)::int AS quick, round(${MEDIAN('secs')})::int AS seconds, count(*) FILTER (WHERE secs >= 10)::int AS stayed,
        count(*) FILTER (WHERE sale)::int AS sale, count(*) FILTER (WHERE model)::int AS model, count(*) FILTER (WHERE cart)::int AS cart, count(*) FILTER (WHERE checkout)::int AS checkout,
        count(*) FILTER (WHERE amazon)::int AS amazon, count(*) FILTER (WHERE contact)::int AS contact, count(*) FILTER (WHERE ordered)::int AS ordered
      FROM v GROUP BY GROUPING SETS ((), (path))`, [...B, page.key, from]);
  const { path: _path, whole: _whole, ...total } = rows.find((x) => x.whole), next = {}, trips = {};
  total.left = 0; total.quick = 0;
  for (const x of rows.filter((r) => !r.whole)) {
    const way = x.path.filter((s, i) => s !== x.path[i - 1]);                       // a page opened again (refresh, other colour) is one step
    if (way.length < 2) { total.left += x.n; total.quick += x.quick; continue; }
    next[way[1]] = (next[way[1]] || 0) + x.n;
    const k = way.slice(1, 6).join(' > ') + (way.length > 6 ? ' > ...' : ''); trips[k] = (trips[k] || 0) + x.n;
  }
  const list = (o) => Object.entries(o).map(([k, n]) => ({ k, n })).sort((g, h) => h.n - g.n || g.k.localeCompare(h.k));
  const used = {}; for (const k of [...Object.keys(next), ...Object.keys(trips).flatMap((t) => t.split(' > ')), ...pages.map((x) => x.key)]) if (names[k]) used[k] = names[k];
  res.json({ pages, land: page.key, ad: from, total, next: list(next).slice(0, 12), trips: list(trips).slice(0, 10).map((x) => ({ steps: x.k.split(' > '), n: x.n })), names: used });
}

module.exports = { behaviour, landing };
