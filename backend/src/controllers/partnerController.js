// Technician onboarding (public page /partner). Captures self-service
// applications into technician_applications (status = 'pending') — SEPARATE from
// the live `technicians` table. Coverage is a State → City → Area cascade,
// stored in technician_application_areas (state, city, area; deeper = more
// specific; a city with area=NULL means the whole city; a state with city=NULL
// means the whole state). Admin review/promotion is a follow-on step.
const db = require('../db');
const geocoder = require('../services/geocoder');

let STATES_CACHE = null;

async function ensureSchema() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS technician_applications (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name             TEXT NOT NULL,
      phone            TEXT NOT NULL,
      email            TEXT,
      address          TEXT,
      state            TEXT,
      city             TEXT,
      pincode          TEXT,
      latitude         NUMERIC,
      longitude        NUMERIC,
      maps_link        TEXT,
      experience_years INT,
      specializations  TEXT,
      ro_types         TEXT,
      free_service_15days BOOLEAN,
      status           TEXT NOT NULL DEFAULT 'pending',
      review_notes     TEXT,
      created_at       TIMESTAMPTZ DEFAULT now(),
      updated_at       TIMESTAMPTZ DEFAULT now()
    )`);
  // Additive columns (for DBs where the table already existed):
  await db.query(`ALTER TABLE technician_applications ADD COLUMN IF NOT EXISTS state TEXT`);
  await db.query(`ALTER TABLE technician_applications ADD COLUMN IF NOT EXISTS free_service_15days BOOLEAN`);
  await db.query(`ALTER TABLE technician_applications ADD COLUMN IF NOT EXISTS ro_types TEXT`);
  await db.query(`
    CREATE TABLE IF NOT EXISTS technician_application_areas (
      id             BIGSERIAL PRIMARY KEY,
      application_id UUID NOT NULL REFERENCES technician_applications(id) ON DELETE CASCADE,
      state          TEXT,
      district       TEXT,
      city           TEXT,
      area           TEXT
    )`);
  await db.query(`ALTER TABLE technician_application_areas ADD COLUMN IF NOT EXISTS city TEXT`);
  await db.query(`ALTER TABLE technician_application_areas ADD COLUMN IF NOT EXISTS area TEXT`);
  await db.query(`ALTER TABLE technician_application_areas ADD COLUMN IF NOT EXISTS pincode TEXT`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_tech_app_status    ON technician_applications(status, created_at DESC)`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_tech_app_area_app  ON technician_application_areas(application_id)`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_tech_app_area_city ON technician_application_areas(lower(city))`);
}

const clean = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);
const num = (v) => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));
const strArr = (a, n = 80, cap = 60) => (Array.isArray(a) ? a : []).slice(0, cap).map(s => String(s || '').slice(0, n)).filter(Boolean);

// per-IP rate limit (8 / 10 min)
const hits = new Map();
function rateLimited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  const now = Date.now(), WIN = 10 * 60 * 1000, MAX = 8;
  const arr = (hits.get(ip) || []).filter(t => now - t < WIN);
  arr.push(now); hits.set(ip, arr);
  return arr.length > MAX;
}

// ── geo (cascade data) ──
// GET /api/partner/geo/states
async function geoStates(req, res) {
  if (!STATES_CACHE) {
    const r = await db.query(`SELECT DISTINCT state FROM india_pincodes WHERE state IS NOT NULL AND trim(state) <> '' ORDER BY state`);
    STATES_CACHE = r.rows.map(x => x.state);
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.json(STATES_CACHE);
}
// POST /api/partner/geo/cities { states: [] }
async function geoCities(req, res) {
  const states = strArr(req.body && req.body.states, 80, 40);
  if (!states.length) return res.json([]);
  const r = await db.query(
    `SELECT DISTINCT state, city FROM india_pincodes
      WHERE state = ANY($1) AND city IS NOT NULL AND trim(city) <> '' ORDER BY state, city`,
    [states]
  );
  res.json(r.rows);
}
// POST /api/partner/geo/areas { cities: [{state, city}] }
async function geoAreas(req, res) {
  const cities = (Array.isArray(req.body && req.body.cities) ? req.body.cities : []).slice(0, 200);
  const st = cities.map(c => String((c && c.state) || '').slice(0, 80));
  const ct = cities.map(c => String((c && c.city) || '').slice(0, 120));
  if (!st.length) return res.json([]);
  const r = await db.query(
    `SELECT DISTINCT state, city, area_name AS area, pincode FROM india_pincodes
      WHERE (state, city) IN (SELECT * FROM unnest($1::text[], $2::text[]))
        AND area_name IS NOT NULL AND trim(area_name) <> ''
      ORDER BY state, city, area_name, pincode`,
    [st, ct]
  );
  res.json(r.rows);
}

// POST /api/partner/apply
async function apply(req, res) {
  const b = req.body || {};
  if (b.hp) return res.json({ ok: true });                       // honeypot
  if (rateLimited(req)) return res.status(429).json({ error: 'Too many submissions. Please try again later.' });

  const name = clean(b.name, 120);
  const phone = clean(b.phone, 20);
  if (!name || !phone) return res.status(400).json({ error: 'Name and phone number are required.' });
  if (phone.replace(/\D/g, '').length < 10) return res.status(400).json({ error: 'Please enter a valid phone number.' });

  const areasArr = (Array.isArray(b.areas) ? b.areas : []).slice(0, 2000);
  if (!areasArr.length) return res.status(400).json({ error: 'Please select at least one area you cover.' });

  const expYears = num(b.experience_years);
  const free15 = b.free_service_15days === true || b.free_service_15days === 'yes' || b.free_service_15days === 'true';
  // RO types the applicant installs (domestic / commercial)
  const roTypes = strArr(b.ro_types, 20, 5).map(s => s.toLowerCase())
    .filter(s => s === 'domestic' || s === 'commercial').join(',') || null;
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `INSERT INTO technician_applications
         (name, phone, address, state, city, pincode, latitude, longitude, maps_link,
          experience_years, specializations, ro_types, free_service_15days)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [name, phone, clean(b.address, 500), clean(b.state, 80), clean(b.city, 80), clean(b.pincode, 10),
       num(b.latitude), num(b.longitude), clean(b.maps_link, 500),
       expYears != null ? Math.min(60, Math.max(0, Math.round(expYears))) : null,
       clean(b.specializations, 300), roTypes, free15]
    );
    const id = r.rows[0].id;
    for (const a of areasArr) {
      const state = clean(a && a.state, 80);
      if (!state) continue;
      await client.query(
        'INSERT INTO technician_application_areas (application_id, state, city, area, pincode) VALUES ($1,$2,$3,$4,$5)',
        [id, state, clean(a.city, 120), clean(a.area, 160), clean(a.pincode, 10)]
      );
    }
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[PARTNER] apply failed:', e.message);
    res.status(500).json({ error: 'Could not submit your application. Please try again.' });
  } finally {
    client.release();
  }
}

// ── Admin review (gated by requireAdmin in server.js) ──
// GET /api/admin/partner-applications?status=pending|approved|rejected
async function adminList(req, res) {
  const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : null;
  const params = []; let where = 'TRUE';
  if (status) { params.push(status); where = `a.status = $${params.length}`; }
  const r = await db.query(
    `SELECT a.id, a.name, a.phone, a.state, a.city, a.pincode, a.address, a.latitude, a.longitude, a.maps_link,
            a.experience_years, a.specializations, a.ro_types, a.free_service_15days, a.status, a.review_notes, a.created_at,
            COALESCE(json_agg(json_build_object('state', ar.state, 'city', ar.city, 'area', ar.area, 'pincode', ar.pincode)
                     ORDER BY ar.state, ar.city NULLS FIRST, ar.area NULLS FIRST)
                     FILTER (WHERE ar.id IS NOT NULL), '[]'::json) AS coverage
       FROM technician_applications a
       LEFT JOIN technician_application_areas ar ON ar.application_id = a.id
      WHERE ${where}
      GROUP BY a.id
      ORDER BY (a.status = 'pending') DESC, a.created_at DESC
      LIMIT 2000`,
    params
  );
  if (status === 'approved') await addBasePoints(r.rows);
  res.json(r.rows);
}
// Partners who gave no map location get the middle of their pincode, so the admin still sees how far away they are.
async function addBasePoints(rows) {
  const need = rows.filter((p) => !(p.latitude && p.longitude) && p.pincode);
  const at = await geocoder.pincodePoints(need.map((p) => p.pincode));
  need.forEach((p) => { const c = at.get(p.pincode); if (c) { p.base_lat = c.lat; p.base_lng = c.lng; } });
}

// POST /api/admin/partner-applications/:id/review  { action: approve|reject, notes? }
async function adminReview(req, res) {
  const action = req.body && req.body.action;
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'invalid action' });
  const status = action === 'approve' ? 'approved' : 'rejected';
  const notes = ((req.body && req.body.notes) || '').toString().slice(0, 1000) || null;
  const r = await db.query(
    `UPDATE technician_applications SET status = $2, review_notes = COALESCE($3, review_notes), updated_at = now()
      WHERE id = $1 RETURNING id`,
    [req.params.id, status, notes]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true, status });
}

module.exports = { ensureSchema, geoStates, geoCities, geoAreas, apply, adminList, adminReview };
