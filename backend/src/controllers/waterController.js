// ============================================================
// Water / TDS
//
// Public
//   GET  /api/water/estimate?pincode=&source=&scale=&soap=&spots=&salty=   likely TDS for a visitor (website, /find)
//   GET  /api/water/job/:token      what a technician sees when they open their reading link (/t/<token>)
//   POST /api/water/job/:token      save the technician's reading
// Admin (behind /api/admin)
//   GET    /water/readings          all readings, with totals
//   POST   /water/readings          enter a reading for an installation or ticket
//   PATCH  /water/readings/:id      leave a reading out of the estimates, or put it back
//   DELETE /water/readings/:id
//   GET    /water/lookup?pincode=   what to expect at a pincode, for phone calls
//
// Estimates come from services/waterModel.js: government test results, plus our technicians' readings once there are
// readings from at least 3 homes near a pincode, so that no single home's reading can be picked out.
// ============================================================
const crypto = require('crypto');
const db = require('../db');
const { activity } = require('../services/owners');
const model = require('../services/waterModel');
const geocoder = require('../services/geocoder');
const { JWT_SECRET } = require('../middleware/adminAuth');

const SOURCES = ['borewell', 'municipal', 'tanker'];
const SIGNS = ['scale', 'soap', 'spots', 'salty'];
const TDS_MIN = 5, TDS_MAX = 8000;         // what a normal TDS meter shows
const LINK_DAYS = 180, EDIT_DAYS = 7;      // a link works for 180 days; a saved reading can be corrected for 7
const digits = s => String(s || '').replace(/[^0-9]/g, '');
const num = v => { const n = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n; };
const srcOf = s => { const x = String(s || '').toLowerCase(); return SOURCES.includes(x) ? x : null; };

async function ensureSchema() {
  for (const c of [
    `entity_type TEXT`, `entity_id UUID`, `ref TEXT`, `tds_out INT`, `latitude NUMERIC`, `longitude NUMERIC`,
    `tech_name TEXT`, `tech_phone TEXT`, `product_name TEXT`, `via TEXT`, `entered_by TEXT`,
    `fit TEXT`, `expected_low INT`, `expected_high INT`, `excluded BOOLEAN NOT NULL DEFAULT false`, `updated_at TIMESTAMPTZ`,
  ]) await db.query(`ALTER TABLE water_readings ADD COLUMN IF NOT EXISTS ${c}`);
  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS water_readings_entity_idx ON water_readings (entity_type, entity_id) WHERE entity_id IS NOT NULL`);
  await db.query(`CREATE INDEX IF NOT EXISTS water_readings_place_idx ON water_readings (latitude, longitude)`);
}

// ── Where a pincode is ──
// In this order: a saved Google result, the technicians in our own list at that pincode (their Google locations), our
// pincode list, and only then Google itself, for a real pincode that none of these know. A miss is remembered, so nobody can
// run up a bill by typing made-up numbers. Last resort: the middle of the closest pincodes.
const known = new Map();          // pincode -> place or null, for an hour
async function placeOf(pincode) {
  const pin = digits(pincode);
  if (!/^[1-9]\d{5}$/.test(pin)) return null;
  const hit = known.get(pin);
  if (hit && Date.now() - hit.at < 36e5) return hit.place;
  const place = await findPlace(pin);
  if (known.size > 5000) known.clear();
  known.set(pin, { place, at: Date.now() });
  return place;
}
async function findPlace(pin) {
  const at = r => r && r.lat !== null && r.lng !== null ? { lat: Number(r.lat), lng: Number(r.lng), approx: false } : null;
  const ask = async (sql) => { try { return at((await db.query(sql, [pin])).rows[0]); } catch (e) { return null; } };   // tables are optional
  const own = model.pinPlace(pin);
  const saved = await ask('SELECT lat, lng FROM pincode_geo WHERE pincode = $1');
  if (saved && !(own && model.km(saved.lat, saved.lng, own.lat, own.lng) > 40)) return saved;   // a loose answer saved long ago can be far off
  const techs = await ask(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY latitude) AS lat, percentile_cont(0.5) WITHIN GROUP (ORDER BY longitude) AS lng
                             FROM ro_service_leads WHERE pincode = $1 AND latitude IS NOT NULL AND longitude IS NOT NULL HAVING count(*) >= 2`);
  if (techs) return techs;
  if (own) return own;
  try {
    if ((await db.query('SELECT 1 FROM india_pincodes WHERE pincode = $1 LIMIT 1', [pin])).rowCount) { const g = at(await geocoder.pincodeCentroid(pin)); if (g) return g; }
  } catch (e) { /* fall through */ }
  return model.pinGuess(pin);
}

async function areaOf(pincode) {
  try { const r = (await db.query('SELECT * FROM india_pincodes WHERE pincode = $1 LIMIT 1', [digits(pincode)])).rows[0]; return r ? { city: r.city || r.district || null, state: r.state || null } : {}; }
  catch (e) { return {}; }   // the pincode list is optional
}

// Technicians' readings around a place, the latest one per home: a home with an installation and two tickets counts once
// (homes are told apart by the customer's phone number, which never leaves this query).
// Tankers mostly carry groundwater, so they share readings with borewells.
async function readingsNear(place, pincode, source, notId) {
  if (!place) return [];
  const d = model.READING_KM / 111, dl = d / Math.cos(place.lat * Math.PI / 180);
  const kinds = source === 'tanker' || source === 'borewell' ? ['borewell', 'tanker'] : source ? [source] : SOURCES;
  try {
    const r = await db.query(
      `SELECT DISTINCT ON (home) tds_ppm, latitude, longitude FROM (
         SELECT w.tds_ppm, w.latitude, w.longitude, COALESCE(w.updated_at, w.created_at) AS at,
                COALESCE(NULLIF(right(regexp_replace(COALESCE(i.phone, t.phone, ''), '[^0-9]', '', 'g'), 10), ''), w.unit_id::text, w.id::text) AS home
           FROM water_readings w
           LEFT JOIN installation_requests i ON w.entity_type = 'installation' AND i.id = w.entity_id
           LEFT JOIN support_tickets t ON w.entity_type = 'ticket' AND t.id = w.entity_id
          WHERE NOT w.excluded AND w.source = ANY($1) AND ($2::uuid IS NULL OR w.entity_id IS DISTINCT FROM $2::uuid)
            AND ((w.latitude BETWEEN $3 AND $4 AND w.longitude BETWEEN $5 AND $6) OR (w.latitude IS NULL AND w.pincode = $7))
       ) x ORDER BY home, at DESC LIMIT 500`,
      [kinds, notId || null, place.lat - d, place.lat + d, place.lng - dl, place.lng + dl, digits(pincode)]
    );
    return r.rows.map(x => ({ tds: x.tds_ppm, km: x.latitude === null ? 2 : model.km(place.lat, place.lng, Number(x.latitude), Number(x.longitude)) }))
      .filter(x => x.km <= model.READING_KM);
  } catch (e) { console.error('[WATER] readings:', e.message); return []; }
}

const step = n => n < 200 ? 10 : 50;
const round = n => Math.max(10, Math.round(n / step(n)) * step(n));
function tidy(e) {
  if (!e) return null;
  const h = e.hardness, low = round(e.low), high = Math.max(round(e.high), low + 50);
  return {
    low, mid: round(e.mid), high, source: e.source, place: e.place, confidence: e.confidence,
    readings: e.readings, wells: e.wells, wells_km: e.wells ? Math.max(1, Math.round(e.reach_km)) : null, nearest_km: e.wells ? Math.round(e.nearest_km) : null,
    from: e.from || null, to: e.to || null, river: e.river, answered: e.answered,
    hardness: h < 75 ? 'soft' : h < 150 ? 'moderately hard' : h < 300 ? 'hard' : 'very hard',
    over2000: Math.round(e.over2000 * 100) / 100, over3000: Math.round(e.over3000 * 100) / 100,
  };
}
async function expected({ place, pincode, source, answers, notId }) {
  const readings = await readingsNear(place, pincode, source, notId);
  return model.estimate({ lat: place && place.lat, lng: place && place.lng, approx: place && place.approx, source, answers, readings });
}

async function estimate(req, res) {
  const pincode = digits(req.query.pincode), source = srcOf(req.query.source), answers = {};
  for (const k of SIGNS) if (req.query[k] === '1' || req.query[k] === '0') answers[k] = req.query[k] === '1';
  try {
    const place = pincode.length === 6 ? await placeOf(pincode) : null;
    const est = tidy(await expected({ place, pincode, source, answers }));
    res.set('Cache-Control', 'public, max-age=600');
    const area = place ? await areaOf(pincode) : {};
    return res.json({ ok: !!est, n: est ? est.readings : 0, city: area.city || null, state: area.state || null, est });
  } catch (e) {
    console.error('[WATER] estimate failed:', e.message);
    return res.json({ ok: false, n: 0 });
  }
}

// ── Technician's link ──
// /t/inst-1042-Ab3dE5gH1jKl : the request number and a signature, so a link can't be guessed from the number.
const sign = ref => crypto.createHmac('sha256', JWT_SECRET).update('tds-reading:' + ref).digest('base64url').slice(0, 12).replace(/-/g, 'x').replace(/_/g, 'y');   // letters and digits only, so WhatsApp links all of it
const siteUrl = () => (process.env.PUBLIC_SITE_URL || 'https://knite.in').replace(/\/$/, '');
const linkFor = ref => ref ? `${siteUrl()}/t/${ref.replace(/^KN-/, '').toLowerCase()}-${sign(ref)}` : null;
function refOf(token) {
  const m = /^(inst|tkt)-(\d{1,9})-([A-Za-z0-9]{12})$/.exec(String(token || ''));
  if (!m) return null;
  const ref = `KN-${m[1].toUpperCase()}-${m[2]}`, a = Buffer.from(sign(ref)), b = Buffer.from(m[3]);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { ref, type: m[1] === 'inst' ? 'installation' : 'ticket' } : null;
}
async function requestBy(type, field, value) {
  const f = field === 'id' ? 'id::text' : 'ref';
  const r = type === 'installation'
    ? await db.query(`SELECT i.id, i.ref, i.name, i.city, i.pincode, i.latitude, i.longitude, i.product_name, i.status, i.created_at, i.tech_lang, a.tech_name, a.tech_phone
         FROM installation_requests i LEFT JOIN LATERAL (SELECT tech_name, tech_phone FROM installation_assignments x WHERE x.installation_id = i.id ORDER BY assigned_at DESC LIMIT 1) a ON true
        WHERE i.${f} = $1`, [String(value)])
    : await db.query(`SELECT id, ref, name, city, pincode, latitude, longitude, product_name, status, created_at, tech_lang, assigned_tech_name AS tech_name, assigned_tech_phone AS tech_phone
         FROM support_tickets WHERE ${f} = $1`, [String(value)]);
  return r.rows[0] ? { ...r.rows[0], type } : null;
}
const readingFor = async q => (await db.query(`SELECT * FROM water_readings WHERE entity_type = $1 AND entity_id = $2`, [q.type, q.id])).rows[0] || null;
const placeOfRequest = async q => {
  const la = num(q.latitude), lo = num(q.longitude);
  return la && lo && la > 6 && la < 38 && lo > 68 && lo < 98 ? { lat: la, lng: lo, approx: false } : placeOf(q.pincode);
};
const limitFor = product => /aqua\s*flux/i.test(product || '') ? 2000 : 3000;     // highest TDS each purifier is rated for

// What the numbers mean for the technician. level: ok | look | stop
function advice(tdsIn, tdsOut, product) {
  const limit = limitFor(product), list = [];
  if (tdsIn > limit) list.push({ level: 'stop', code: 'over_limit', limit });
  if (tdsOut !== null) {
    const removed = Math.round((1 - tdsOut / tdsIn) * 100);
    if (tdsOut > 500) list.push({ level: 'stop', code: 'out_high', out: tdsOut });
    else if (tdsIn >= 200 && removed < 60) list.push({ level: 'look', code: 'low_removal', removed });
    else if (tdsOut < 30 && tdsIn >= 100) list.push({ level: 'look', code: 'out_low', out: tdsOut });
    else if (!list.length) list.push({ level: 'ok', code: 'good', removed });
  } else if (!list.length) list.push({ level: 'ok', code: 'saved' });
  return list;
}

async function openLink(req, res) {
  const t = refOf(req.params.token), q = t && await requestBy(t.type, 'ref', t.ref);
  if (!q) { res.status(404).json({ ok: false, code: 'bad_link' }); return null; }
  if (Date.now() - new Date(q.created_at) > LINK_DAYS * 864e5 || q.status === 'cancelled') { res.status(410).json({ ok: false, code: 'old_link' }); return null; }
  return q;
}
const shape = r => r && { source: r.source, tds_in: r.tds_ppm, tds_out: r.tds_out, at: r.updated_at || r.created_at };
const locked = r => !!r && Date.now() - new Date(r.created_at) > EDIT_DAYS * 864e5;

async function getJob(req, res) {
  res.set('Cache-Control', 'no-store');
  const q = await openLink(req, res); if (!q) return;
  const r = await readingFor(q);
  // The technician already has the customer's details in the WhatsApp message; the page shows only enough to recognise the job.
  res.json({ ok: true, ref: q.ref, type: q.type, name: String(q.name || '').trim().split(/\s+/)[0], city: q.city, pincode: q.pincode,
    product: q.product_name, limit: limitFor(q.product_name), lang: q.tech_lang === 'hi' ? 'hi' : 'en', reading: shape(r), advice: r ? advice(r.tds_ppm, r.tds_out, q.product_name) : [], locked: locked(r) });
}

// Checks a reading, compares it with what is normal there, and saves it (one per request; saving again replaces it).
async function record(q, b, { via, by }) {
  const source = srcOf(b.source), tin = num(b.tds_in), out = num(b.tds_out);
  if (!source) return { status: 400, body: { ok: false, code: 'need_source', error: 'Choose where the water comes from.' } };
  if (tin === null || !Number.isInteger(tin) || tin < TDS_MIN || tin > TDS_MAX) return { status: 400, body: { ok: false, code: 'bad_in', error: `Incoming TDS must be a whole number from ${TDS_MIN} to ${TDS_MAX}.` } };
  if (out !== null && (!Number.isInteger(out) || out < 0 || out > TDS_MAX)) return { status: 400, body: { ok: false, code: 'bad_out', error: 'Purified TDS must be a whole number.' } };
  if (out !== null && out > tin) return { status: 400, body: { ok: false, code: 'swapped', error: 'Purified water can’t have a higher TDS than the incoming water. Check that the two numbers are not swapped.' } };

  const place = await placeOfRequest(q), est = place ? await expected({ place, pincode: q.pincode, source, notId: q.id }) : null;
  const e = tidy(est), fit = est ? model.check(tin, est) : 'normal';
  if (fit !== 'normal' && !b.sure) return { status: 409, body: { ok: false, code: 'unusual', fit, expected: { low: e.low, high: e.high }, error: `Water near this address is usually ${e.low} to ${e.high}. Please measure again. If it is still ${tin}, save it anyway.` } };

  const pin = digits(q.pincode);
  const area = await areaOf(pin);
  const r = await db.query(
    `INSERT INTO water_readings (entity_type, entity_id, ref, pincode, city, state, source, tds_ppm, tds_out, latitude, longitude, tech_name, tech_phone, product_name, via, entered_by, fit, expected_low, expected_high)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     ON CONFLICT (entity_type, entity_id) WHERE entity_id IS NOT NULL DO UPDATE SET
       pincode = EXCLUDED.pincode, city = EXCLUDED.city, state = EXCLUDED.state, source = EXCLUDED.source, tds_ppm = EXCLUDED.tds_ppm, tds_out = EXCLUDED.tds_out,
       latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, tech_name = EXCLUDED.tech_name, tech_phone = EXCLUDED.tech_phone, product_name = EXCLUDED.product_name,
       via = EXCLUDED.via, entered_by = EXCLUDED.entered_by, fit = EXCLUDED.fit, expected_low = EXCLUDED.expected_low, expected_high = EXCLUDED.expected_high, updated_at = now()
     RETURNING *`,
    [q.type, q.id, q.ref, pin || null, area.city || q.city || null, area.state || null, source, tin, out, place ? place.lat : null, place ? place.lng : null,
      q.tech_name || null, q.tech_phone || null, q.product_name || null, via, by || null, fit, e ? e.low : null, e ? e.high : null]
  );
  console.log(`[WATER] reading ${q.ref} ${source} in=${tin} out=${out ?? '-'} ${fit} via ${via}`);
  return { status: 200, body: { ok: true, reading: shape(r.rows[0]), advice: advice(tin, out, q.product_name), expected: e && { low: e.low, high: e.high } } };
}

async function saveJob(req, res) {
  res.set('Cache-Control', 'no-store');
  const q = await openLink(req, res); if (!q) return;
  if (locked(await readingFor(q))) return res.status(409).json({ ok: false, code: 'locked' });
  const out = await record(q, req.body || {}, { via: 'link', by: q.tech_name });
  if (out.status === 200) activity(q.type, q.id, `Water reading: TDS ${out.body.reading.tds_in} in${out.body.reading.tds_out === null ? '' : `, ${out.body.reading.tds_out} out`}`, q.tech_name || 'Technician');
  res.status(out.status).json(out.body);
}

// ── Admin ──
async function adminReadings(req, res) {
  const rows = (await db.query(
    `SELECT w.*, COALESCE(i.name, t.name) AS customer_name FROM water_readings w
       LEFT JOIN installation_requests i ON w.entity_type = 'installation' AND i.id = w.entity_id
       LEFT JOIN support_tickets t ON w.entity_type = 'ticket' AND t.id = w.entity_id
      ORDER BY COALESCE(w.updated_at, w.created_at) DESC LIMIT 2000`)).rows;
  const c = (await db.query(
    `SELECT (SELECT count(*) FROM water_readings)::int AS total,
            (SELECT count(*) FROM water_readings WHERE created_at > now() - interval '30 days')::int AS month,
            (SELECT count(DISTINCT pincode) FROM water_readings WHERE NOT excluded)::int AS pincodes,
            (SELECT count(*) FROM water_readings WHERE NOT excluded AND expected_low IS NOT NULL)::int AS compared,
            (SELECT count(*) FROM water_readings WHERE NOT excluded AND tds_ppm BETWEEN expected_low AND expected_high)::int AS inside,
            (SELECT count(*) FROM installation_requests i WHERE i.status = 'installed' AND i.updated_at > now() - interval '30 days' AND NOT EXISTS (SELECT 1 FROM water_readings w WHERE w.entity_type = 'installation' AND w.entity_id = i.id))::int AS missing`)).rows[0];
  res.json({ rows: rows.map(r => ({ ...r, advice: advice(r.tds_ppm, r.tds_out, r.product_name) })), totals: c, data: model.info(), min_readings: model.MIN_READINGS, reading_km: model.READING_KM });
}
async function adminSave(req, res) {
  const b = req.body || {}, q = ['installation', 'ticket'].includes(b.type) ? await requestBy(b.type, 'id', b.id) : null;
  if (!q) return res.status(404).json({ ok: false, error: 'Request not found.' });
  const out = await record(q, b, { via: 'admin', by: req.adminUser?.username || 'admin' });
  res.status(out.status).json(out.body);
}
async function adminPatch(req, res) {
  const r = await db.query(`UPDATE water_readings SET excluded = $1 WHERE id::text = $2 RETURNING id, excluded`, [!!(req.body || {}).excluded, req.params.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Reading not found.' });
  res.json({ ok: true, ...r.rows[0] });
}
async function adminDelete(req, res) {
  const r = await db.query(`DELETE FROM water_readings WHERE id::text = $1`, [req.params.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Reading not found.' });
  res.json({ ok: true });
}
async function adminLookup(req, res) {
  const pincode = digits(req.query.pincode), place = await placeOf(pincode);
  if (!place) return res.status(404).json({ ok: false, error: pincode.length === 6 ? 'We don’t have a location for that pincode.' : 'Enter a 6-digit pincode.' });
  const area = await areaOf(pincode);
  const by = {};
  for (const s of SOURCES) by[s] = tidy(await expected({ place, pincode, source: s }));
  res.json({ ok: true, pincode, city: area.city || null, state: area.state || null, lat: place.lat, lng: place.lng, approx: !!place.approx, by,
    wells: model.nearest(place.lat, place.lng, 8), readings: (await readingsNear(place, pincode, null)).length });
}

module.exports = { ensureSchema, estimate, getJob, saveJob, adminReadings, adminSave, adminPatch, adminDelete, adminLookup, linkFor };
