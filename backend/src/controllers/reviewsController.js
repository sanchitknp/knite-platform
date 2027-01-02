// ─────────────────────────────────────────────
// Reviews: public list, write a review, admin
// ─────────────────────────────────────────────
const crypto = require('crypto');
const { pool } = require('../db');
const { JWT_SECRET } = require('../middleware/adminAuth');
const { normalizePhone } = require('./shopAuthController');
const { isTest } = require('./checkoutLeadsController');
const { FAMILIES, familyOf } = require('./seoPages');

// What the public sees and what the average counts. Tests never count.
const SHOWN = "status = 'published' AND NOT test";

async function ensureSchema() {
  await pool.query(`ALTER TABLE shop_reviews
    ADD COLUMN IF NOT EXISTS phone TEXT,                 -- kept only while we check the purchase
    ADD COLUMN IF NOT EXISTS phone_hash TEXT,            -- to spot the same person rating a model twice
    ADD COLUMN IF NOT EXISTS purchase_ref TEXT,          -- serial or order number the customer typed
    ADD COLUMN IF NOT EXISTS proof TEXT,                 -- how the purchase was checked
    ADD COLUMN IF NOT EXISTS checked_by TEXT,
    ADD COLUMN IF NOT EXISTS installation_id UUID,
    ADD COLUMN IF NOT EXISTS repeat_of BIGINT,
    ADD COLUMN IF NOT EXISTS reply TEXT,
    ADD COLUMN IF NOT EXISTS hidden_reason TEXT,
    ADD COLUMN IF NOT EXISTS test BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ`);
  await pool.query('CREATE INDEX IF NOT EXISTS shop_reviews_phone_idx ON shop_reviews (phone_hash)');
  await pool.query('ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS site_review_sent_at TIMESTAMPTZ');
}

// A model's reviews are shared by all its colours
const slugsOf = (slug) => (familyOf(slug) ? familyOf(slug).v.map((x) => x[0]) : [slug]);

async function productIdFromSlug(slug) {
  const r = await pool.query('SELECT id FROM products WHERE slug = $1 AND is_active = TRUE LIMIT 1', [slug]);
  return r.rows[0] && r.rows[0].id;
}

// GET /api/shop/products/:slug/reviews?sort=top|recent&from=0   ten at a time
const PAGE = 10;
const SORT = {
  top:    'rating DESC, created_at DESC, id DESC',                   // most stars first, newest first among equals
  recent: 'created_at DESC, id DESC',
};
async function listReviews(req, res) {
  try {
    const sort = Object.hasOwn(SORT, req.query.sort) ? req.query.sort : 'top';
    const from = /^\d{1,6}$/.test(req.query.from) ? Number(req.query.from) : 0;
    const pid = await productIdFromSlug(req.params.slug);
    if (!pid) return res.status(404).json({ error: 'Product not found' });

    const ids = (await pool.query('SELECT id FROM products WHERE slug = ANY($1::text[])', [slugsOf(req.params.slug)])).rows.map((x) => x.id);
    const [reviewsR, aggR] = await Promise.all([
      pool.query(
        `SELECT id, reviewer_name, reviewer_city, rating, title, body, is_verified, created_at, reply
         FROM shop_reviews
         WHERE product_id = ANY($1::bigint[]) AND ${SHOWN} AND COALESCE(body, '') <> ''
         ORDER BY ${SORT[sort]}
         LIMIT ${PAGE} OFFSET $2`,
        [ids, from]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS count,
                COUNT(*) FILTER (WHERE COALESCE(body, '') <> '')::int AS written,
                COALESCE(ROUND(AVG(rating)::numeric, 2), 0) AS avg,
                COUNT(*) FILTER (WHERE rating = 5)::int AS r5,
                COUNT(*) FILTER (WHERE rating = 4)::int AS r4,
                COUNT(*) FILTER (WHERE rating = 3)::int AS r3,
                COUNT(*) FILTER (WHERE rating = 2)::int AS r2,
                COUNT(*) FILTER (WHERE rating = 1)::int AS r1
         FROM shop_reviews
         WHERE product_id = ANY($1::bigint[]) AND ${SHOWN}`,
        [ids]
      ),
    ]);

    res.json({
      reviews: reviewsR.rows,
      aggregate: aggR.rows[0] || { count: 0, avg: 0, r5: 0, r4: 0, r3: 0, r2: 0, r1: 0 },
    });
  } catch (e) {
    console.error('[REVIEWS] list:', e);
    res.status(500).json({ error: 'Failed to load reviews' });
  }
}

// ─────────────────────────────────────────────
// Write a review: knite.in/review, opened from every product page or from a link we send
// ─────────────────────────────────────────────
// Anyone can open the page, so a review shows on the site only after it is matched to a purchase:
//   by itself, when the mobile number is on a finished installation or a delivered website order for that model, or
//   by our team in Admin > Reviews, who must say how they checked it.
// The visitor gets the same answer either way, so the page can't be used to find out who our customers are.
// Low ratings are published like any other. A review can be hidden only for the reasons in HIDE.
const PROOF = { amazon: 'Amazon order', flipkart: 'Flipkart order', bill: 'Shop or distributor bill', serial: 'Serial number' };
const HIDE = { buyer: 'No purchase found', abuse: 'Abusive words', personal: 'Has personal details', product: 'Wrong product' };
const clean = (v, n, lines) => String(v == null ? '' : v).replace(lines ? /[\u0000-\u0009\u000b-\u001f<>]/g : /[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
const CONTACT = /\d(?:[\s-]?\d){9}|\S@\S+\.\S|https?:|www\./i;
const hashPhone = (p) => crypto.createHmac('sha256', JWT_SECRET).update('review-phone:' + p).digest('hex').slice(0, 32);

// Link for a customer whose purifier we installed: /review?k=1042-Ab3dE5gH1jKl. The signature stops anyone guessing it from the number.
const sign = (ref) => crypto.createHmac('sha256', JWT_SECRET).update('review:' + ref).digest('base64url').slice(0, 12).replace(/-/g, 'x').replace(/_/g, 'y');
const siteUrl = () => (process.env.PUBLIC_SITE_URL || 'https://knite.in').replace(/\/$/, '');
const linkFor = (ref) => `${siteUrl()}/review?k=${ref.replace(/^KN-INST-/, '')}-${sign(ref)}`;
async function installationOf(k) {
  const m = /^(\d{1,9})-([A-Za-z0-9]{12})$/.exec(String(k || ''));
  if (!m) return null;
  const ref = `KN-INST-${m[1]}`, a = Buffer.from(sign(ref)), b = Buffer.from(m[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return (await pool.query(`SELECT id, ref, name, city, product_slug FROM installation_requests WHERE ref = $1 AND status = 'installed'`, [ref])).rows[0] || null;
}
// "Ravi Kumar Verma" is suggested as "Ravi V."; the customer can change it
const shortName = (n) => { const p = clean(n, 60).split(/\s+/).filter(Boolean); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0].toUpperCase()}.` : p[0] || ''; };

// A model is a purifier in all its colours, or one spare part
async function slugsOfModel(key) {
  const fam = FAMILIES.find((f) => f.key === key);
  if (fam) return fam.v.map((x) => x[0]);
  if (!/^[a-z0-9-]{3,80}$/.test(key || '') || familyOf(key)) return null;
  return (await pool.query("SELECT 1 FROM products WHERE slug = $1 AND category = 'Spares' AND is_active", [key])).rowCount ? [key] : null;
}

// GET /api/review/:k  what we already know about the customer with this link
async function openLink(req, res) {
  try {
    const i = await installationOf(req.params.k);
    if (!i) return res.status(404).json({ error: 'This link is not valid' });
    const mine = (await pool.query('SELECT reviewer_name, reviewer_city, rating, body FROM shop_reviews WHERE installation_id = $1 LIMIT 1', [i.id])).rows[0];
    res.json({ model: familyOf(i.product_slug)?.key || null, name: mine?.reviewer_name || shortName(i.name), city: mine?.reviewer_city || clean(i.city, 60), rating: mine?.rating || null, body: mine?.body || '' });
  } catch (e) { console.error('[REVIEWS] link:', e.message); res.status(500).json({ error: 'Please try again' }); }
}

// POST /api/review  { model, rating, body, name, city, phone, purchase_ref, k, test }
async function submit(req, res) {
  const b = req.body || {}, no = (field, error) => res.status(400).json({ field, error });
  if (b.website) return res.json({ ok: true });                        // hidden box that only bots fill in
  const rating = Number(b.rating), name = clean(b.name, 60), city = clean(b.city, 60), body = clean(b.body, 2000, true), ref = clean(b.purchase_ref, 60), phone = normalizePhone(b.phone);
  try {
    const link = b.k ? await installationOf(b.k) : null;
    const slugs = await slugsOfModel(familyOf(link?.product_slug)?.key || b.model);
    if (!slugs) return no('model', 'Choose your purifier.');
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return no('rating', 'Tap a star to rate it.');
    if (name.length < 2) return no('name', 'Enter your name.');
    if (!link && !phone) return no('phone', 'Enter a valid 10-digit mobile number.');
    if (CONTACT.test(`${name}\n${city}`)) return no('name', 'Enter only your name and city.');
    if (CONTACT.test(body)) return no('body', 'Please leave out phone numbers, emails and links. Everyone can see your review.');

    const prods = (await pool.query('SELECT id, slug FROM products WHERE slug = ANY($1::text[])', [slugs])).rows;
    const idOf = (slug) => (prods.find((p) => p.slug === slug) || prods.find((p) => p.slug === slugs[0]) || prods[0])?.id;
    if (!prods.length) return no('model', 'Choose your purifier.');

    // Did this person buy it?
    let inst = link, proof = link && `Installation ${link.ref}`, slug = link?.product_slug;
    if (!inst && familyOf(slugs[0])) {                                 // we install purifiers, not spare parts
      inst = (await pool.query(
        `SELECT id, ref, product_slug FROM installation_requests
          WHERE status = 'installed' AND regexp_replace(phone, '\\D', '', 'g') LIKE '%' || $1 || '%' AND (product_slug = ANY($2::text[]) OR product_slug IS NULL)
          ORDER BY (product_slug IS NULL), created_at DESC LIMIT 1`, [phone, slugs])).rows[0];
      if (inst) { proof = `Installation ${inst.ref}`; slug = inst.product_slug; }
    }
    if (!proof) {
      const o = (await pool.query(
        `SELECT o.order_number, p.slug FROM shop_orders o JOIN shop_order_items i ON i.order_id = o.id JOIN products p ON p.id = i.product_id
          WHERE o.status = 'delivered' AND right(regexp_replace(o.customer_phone, '\\D', '', 'g'), 10) = $1 AND p.slug = ANY($2::text[]) ORDER BY o.id DESC LIMIT 1`, [phone, slugs])).rows[0];
      if (o) { proof = `Website order ${o.order_number}`; slug = o.slug; }
    }

    const hash = phone ? hashPhone(phone) : null, test = isTest(name, b.test);
    const old = (await pool.query(
      `SELECT id, status FROM shop_reviews WHERE product_id = ANY($1::bigint[]) AND status <> 'replaced' AND ((installation_id IS NOT NULL AND installation_id = $2) OR (phone_hash IS NOT NULL AND phone_hash = $3)) ORDER BY id DESC LIMIT 1`,
      [prods.map((p) => p.id), inst?.id || null, hash])).rows[0];
    if (old && (link || old.status === 'pending')) {
      // Their own link, or still waiting: this is the same review, corrected
      await pool.query(
        `UPDATE shop_reviews SET rating = $2, body = $3, reviewer_name = $4, reviewer_city = $5, purchase_ref = COALESCE($6, purchase_ref), test = $7, updated_at = now(),
                status = CASE WHEN status = 'pending' AND $8::text IS NOT NULL THEN 'published' ELSE status END, proof = COALESCE($8, proof), phone = CASE WHEN $8::text IS NOT NULL THEN NULL ELSE phone END WHERE id = $1`,
        [old.id, rating, body || null, name, city || null, ref || null, test, proof]);
    } else {
      // A second review of the same model from the same number waits for our team, so nobody can overwrite a customer's review
      const live = proof && !old;
      await pool.query(
        `INSERT INTO shop_reviews (product_id, reviewer_name, reviewer_city, rating, body, is_verified, status, phone, phone_hash, purchase_ref, proof, installation_id, repeat_of, test)
         VALUES ($1,$2,$3,$4,$5,TRUE,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [idOf(slug), name, city || null, rating, body || null, live ? 'published' : 'pending', live ? null : phone, hash, ref || null, proof || null, inst?.id || null, old?.id || null, test]);
    }
    res.json({ ok: true, live: !!link });                              // only the private link says it is live
  } catch (e) {
    console.error('[REVIEWS] submit:', e.message);
    res.status(500).json({ error: 'Could not send your review. Please try again.' });
  }
}

// ── Admin > Reviews ──
async function adminList(req, res) {
  const { rows } = await pool.query(
    `SELECT r.id, r.reviewer_name, r.reviewer_city, r.rating, r.body, r.status, r.proof, r.purchase_ref, r.reply, r.hidden_reason, r.test, r.created_at, r.updated_at, r.repeat_of, r.checked_by,
            COALESCE(r.phone, i.phone) AS phone, p.name AS product
       FROM shop_reviews r JOIN products p ON p.id = r.product_id LEFT JOIN installation_requests i ON i.id = r.installation_id
      WHERE r.status <> 'replaced' ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 2000`);
  res.json(rows);
}
// PATCH { publish: 'amazon' | 'flipkart' | 'bill' | 'serial' }  or  { hide: 'buyer' | 'abuse' | 'personal' | 'product' }  or  { reply: '...' }
async function adminUpdate(req, res) {
  const b = req.body || {}, id = /^\d+$/.test(req.params.id) ? req.params.id : null, who = req.adminUser?.username || 'admin';
  if (!id) return res.status(400).json({ error: 'Unknown review' });
  let r;
  if (Object.hasOwn(PROOF, b.publish)) {
    r = await pool.query(`UPDATE shop_reviews SET status = 'published', proof = COALESCE(proof, $2), checked_by = $3, hidden_reason = NULL, phone = NULL, updated_at = now() WHERE id = $1 RETURNING repeat_of`, [id, PROOF[b.publish], who]);
    if (r.rows[0]?.repeat_of) await pool.query(`UPDATE shop_reviews SET status = 'replaced' WHERE id = $1`, [r.rows[0].repeat_of]);
  } else if (Object.hasOwn(HIDE, b.hide)) {
    r = await pool.query(`UPDATE shop_reviews SET status = 'hidden', hidden_reason = $2, checked_by = $3, updated_at = now() WHERE id = $1`, [id, HIDE[b.hide], who]);
  } else if (typeof b.reply === 'string') {
    r = await pool.query('UPDATE shop_reviews SET reply = $2, updated_at = now() WHERE id = $1', [id, clean(b.reply, 1000, true) || null]);
  } else return res.status(400).json({ error: 'Say how you checked the purchase, or why it is hidden' });
  if (!r.rowCount) return res.status(404).json({ error: 'Review not found' });
  console.log(`[REVIEWS] ${id} ${b.publish ? 'published: ' + b.publish : b.hide ? 'hidden: ' + b.hide : 'reply'} by ${who}`);
  res.json({ ok: true });
}
// POST /api/admin/installations/:id/review-link
async function adminLink(req, res) {
  const i = (await pool.query('SELECT ref, status, product_slug, product_name FROM installation_requests WHERE id::text = $1', [req.params.id])).rows[0];
  if (!i) return res.status(404).json({ error: 'Installation not found' });
  if (i.status !== 'installed') return res.status(400).json({ error: 'Mark it as installed first. Then the customer can rate it.' });
  res.json({ url: linkFor(i.ref), product: familyOf(i.product_slug) ? `KNITE ${familyOf(i.product_slug).name}` : 'KNITE purifier' });
}

module.exports = { ensureSchema, listReviews, openLink, submit, adminList, adminUpdate, adminLink };
