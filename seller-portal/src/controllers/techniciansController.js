// Per-seller technician roster (sp_technicians). View needs installations.read,
// manage needs installations.write (gated in server.js). All seller-scoped.
// Nearest-technician search uses this roster + the shared RO directory.
const db = require('../db');

const clean = (v, n = 200) => (v == null ? null : String(v).trim().slice(0, n) || null);
const num = (v) => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));

// GET /api/technicians?q=&active=
async function list(req, res) {
  const sid = req.auth.seller_id;
  const params = [sid];
  let where = 'seller_id = $1';
  if (req.query.active === 'true' || req.query.active === 'false') {
    params.push(req.query.active === 'true'); where += ` AND active = $${params.length}`;
  }
  if (req.query.q) {
    params.push(`%${String(req.query.q).trim()}%`);
    where += ` AND (name ILIKE $${params.length} OR phone ILIKE $${params.length} OR city ILIKE $${params.length})`;
  }
  const r = await db.query(
    `SELECT id, name, phone, city, address, latitude, longitude, active, created_at
       FROM sp_technicians WHERE ${where} ORDER BY active DESC, name LIMIT 1000`,
    params
  );
  res.json(r.rows);
}

// POST /api/technicians
async function create(req, res) {
  const sid = req.auth.seller_id;
  const b = req.body || {};
  const name = clean(b.name, 120);
  if (!name) return res.status(400).json({ error: 'technician name required' });
  try {
    const r = await db.query(
      `INSERT INTO sp_technicians (seller_id, name, phone, city, address, latitude, longitude, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, name, phone, city, address, latitude, longitude, active, created_at`,
      [sid, name, clean(b.phone, 20), clean(b.city, 80), clean(b.address, 300), num(b.latitude), num(b.longitude),
       b.active === undefined ? true : !!b.active]
    );
    res.json(r.rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'A technician with this phone already exists' });
    throw e;
  }
}

// PATCH /api/technicians/:id
async function update(req, res) {
  const sid = req.auth.seller_id;
  const b = req.body || {};
  const sets = []; const params = [req.params.id, sid];
  const add = (c, v) => { params.push(v); sets.push(`${c} = $${params.length}`); };
  if (b.name !== undefined) { const n = clean(b.name, 120); if (!n) return res.status(400).json({ error: 'name required' }); add('name', n); }
  if (b.phone !== undefined) add('phone', clean(b.phone, 20));
  if (b.city !== undefined) add('city', clean(b.city, 80));
  if (b.address !== undefined) add('address', clean(b.address, 300));
  if (b.latitude !== undefined) add('latitude', num(b.latitude));
  if (b.longitude !== undefined) add('longitude', num(b.longitude));
  if (b.active !== undefined) add('active', !!b.active);
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  try {
    const r = await db.query(
      `UPDATE sp_technicians SET ${sets.join(', ')} WHERE id = $1 AND seller_id = $2
       RETURNING id, name, phone, city, address, latitude, longitude, active, created_at`,
      params
    );
    if (!r.rowCount) return res.status(404).json({ error: 'not found' });
    res.json(r.rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'A technician with this phone already exists' });
    throw e;
  }
}

// DELETE /api/technicians/:id
async function remove(req, res) {
  const r = await db.query('DELETE FROM sp_technicians WHERE id = $1 AND seller_id = $2', [req.params.id, req.auth.seller_id]);
  if (!r.rowCount) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true });
}

module.exports = { list, create, update, remove };
