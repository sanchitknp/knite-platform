// Admin > Website Clicks > "Why visitors leave": reading time, page sections, checkout steps, ads and answers.
// Only visits measured by the newer tracker are used (they have a page-view id), so older visits don't pull the percentages down.
const db = require('../db');
const { period, NOT_OURS } = require('./insightsController');
const { familyOf } = require('./seoPages');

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

  const [steps, pages, sections, reading, last, fields, stopped, payments, ads, places, answers, asked, speed, problems, coverage, products, since] = await Promise.all([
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
    q(`SELECT step, count(*)::int AS n FROM (SELECT DISTINCT ON (visit) visit, CASE WHEN type = 'field_done' THEN data->>'field' WHEN type = 'view' THEN 'opened' ELSE type END AS step FROM e
         WHERE (type IN ('field_done','phone_given','place_order') OR (type = 'view' AND page = '/checkout')) AND visit NOT IN (SELECT visit FROM e WHERE type = 'order_created')
         ORDER BY visit, (type <> 'view') DESC, id DESC) z GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT data->>'result' AS result, count(DISTINCT visit)::int AS n FROM e WHERE type = 'payment_result' GROUP BY 1
       UNION ALL SELECT 'cod', count(DISTINCT visit)::int FROM e WHERE type = 'order_created' AND data->>'method' = 'cod'`),
    // 4. Ads and places
    q(`SELECT campaign, adset, ad, placement, count(*)::int AS visits, count(*) FILTER (WHERE secs >= 10)::int AS stayed, count(*) FILTER (WHERE tapped)::int AS tapped,
         count(*) FILTER (WHERE phone)::int AS phone, count(*) FILTER (WHERE ordered)::int AS ordered, count(*) FILTER (WHERE amazon)::int AS amazon
       FROM (SELECT visit, min(campaign) AS campaign, min(adset) AS adset, min(ad) AS ad, min(placement) AS placement, bool_or(kind IN ('buy','cart')) AS tapped, bool_or(kind = 'amazon') AS amazon,
               bool_or(type = 'phone_given') AS phone, bool_or(type = 'order_created') AS ordered FROM e WHERE campaign IS NOT NULL GROUP BY visit) x
       LEFT JOIN (SELECT visit, sum((data->>'seconds')::int) AS secs FROM lv GROUP BY visit) l USING (visit) GROUP BY 1,2,3,4 ORDER BY visits DESC LIMIT 50`),
    q(`SELECT state, city, count(*)::int AS visits, count(*) FILTER (WHERE tapped)::int AS tapped, count(*) FILTER (WHERE ordered)::int AS ordered
       FROM (SELECT visit, min(state) AS state, min(city) AS city, bool_or(kind IN ('buy','cart')) AS tapped, bool_or(type = 'order_created') AS ordered FROM e WHERE state IS NOT NULL GROUP BY visit) x
       GROUP BY 1,2 ORDER BY visits DESC LIMIT 60`),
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
  ]);
  const by = Object.fromEntries(last.map((x) => [x.section, x.n]));
  // One line per answer, with the models those visitors were looking at (all colours of a purifier together)
  const model = (slug) => familyOf(slug)?.name || (products.find((x) => x.slug === slug)?.name || 'Other').replace(/^Knite /, '');
  const list = Object.values(answers.reduce((m, x) => { const a = (m[x.answer] ||= { answer: x.answer, n: 0, products: [] }); a.n += x.n; const k = model(x.product), had = a.products.find((y) => y.name === k); if (had) had.n += x.n; else a.products.push({ name: k, n: x.n }); return m; }, {})).sort((a, b) => b.n - a.n);
  list.forEach((a) => a.products.sort((x, y) => y.n - x.n));
  res.json({ days: p.days, since, steps: steps[0], pages, reading: reading[0], sections: sections.map((x) => ({ ...x, last: by[x.section] || 0 })), fields, stopped, payments, ads, places,
    answers: { shown: asked[0].n, callbacks: asked[0].callbacks, fromLink: asked[0].from_link, list }, speed, problems, coverage, products });
}

module.exports = { behaviour };
