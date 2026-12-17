// Installations — list/create/update, scoped by seller_id. Richer features
// (nearest technician, assignment, reviews) come in the service suite.
const db = require('../db');

const clean = (v, n = 500) => (v == null ? null : String(v).trim().slice(0, n) || null);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const STATUSES = ['pending', 'scheduled', 'installed', 'cancelled'];

// GET /api/installations?status=&q=
async function list(req, res) {
  const sid = req.auth.seller_id;
  const params = [sid];
  let where = 'i.seller_id = $1';
  if (STATUSES.includes(req.query.status)) { params.push(req.query.status); where += ` AND i.status = $${params.length}`; }
  if (req.query.q) { params.push(`%${String(req.query.q).trim()}%`); where += ` AND (i.customer_name ILIKE $${params.length} OR i.customer_phone ILIKE $${params.length} OR i.product_name ILIKE $${params.length} OR i.order_id ILIKE $${params.length})`; }
  const r = await db.query(
    `SELECT i.id, i.customer_name, i.customer_phone, i.customer_email, i.address, i.city, i.pincode,
            i.maps_link, i.latitude, i.longitude, i.product_name, i.purchased_from, i.order_id, i.marketplace,
            i.status, i.preferred_date, i.preferred_slot, i.notes, i.source,
            i.assigned_tech_name, i.assigned_tech_phone, i.assigned_at, i.review_requested_at,
            i.tech_request_status, i.created_at, p.review_link
       FROM sp_installations i
       LEFT JOIN sp_products p ON p.seller_id = i.seller_id AND p.name = i.product_name
      WHERE ${where}
      ORDER BY (i.status IN ('installed','cancelled')), i.created_at DESC LIMIT 500`,
    params
  );
  res.json(r.rows);
}

// POST /api/installations  (staff manual entry)
async function create(req, res) {
  const sid = req.auth.seller_id;
  const b = req.body || {};
  const customer_name = clean(b.customer_name, 120);
  if (!customer_name) return res.status(400).json({ error: 'customer name required' });
  const lat = (b.latitude === '' || b.latitude == null || isNaN(Number(b.latitude))) ? null : Number(b.latitude);
  const lng = (b.longitude === '' || b.longitude == null || isNaN(Number(b.longitude))) ? null : Number(b.longitude);
  const r = await db.query(
    `INSERT INTO sp_installations
       (seller_id, customer_name, customer_phone, customer_email, address, city, pincode,
        product_name, purchased_from, order_id, marketplace, maps_link, latitude, longitude, geo_source,
        preferred_date, preferred_slot, notes, status, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'pending','portal') RETURNING *`,
    [sid, customer_name, clean(b.customer_phone, 20), clean(b.customer_email, 120), clean(b.address, 500),
     clean(b.city, 80), clean(b.pincode, 10), clean(b.product_name, 200), clean(b.purchased_from, 30),
     clean(b.order_id, 80), clean(b.marketplace, 20), clean(b.maps_link, 500), lat, lng,
     (lat != null && lng != null) ? 'pin' : null,
     isDate(b.preferred_date) ? b.preferred_date : null, clean(b.preferred_slot, 40), clean(b.notes, 2000)]
  );
  res.json(r.rows[0]);
}

// PATCH /api/installations/:id  { status?, notes?, preferred_date?, preferred_slot? }
async function update(req, res) {
  const sid = req.auth.seller_id;
  const b = req.body || {};
  const sets = []; const params = [req.params.id, sid];
  const add = (c, v) => { params.push(v); sets.push(`${c} = $${params.length}`); };
  if (b.status && STATUSES.includes(b.status)) add('status', b.status);
  if (b.notes !== undefined) add('notes', clean(b.notes, 2000));
  if (b.preferred_date !== undefined) add('preferred_date', isDate(b.preferred_date) ? b.preferred_date : null);
  if (b.preferred_slot !== undefined) add('preferred_slot', clean(b.preferred_slot, 40));
  if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
  sets.push('updated_at = now()');
  const r = await db.query(
    `UPDATE sp_installations SET ${sets.join(', ')} WHERE id = $1 AND seller_id = $2 RETURNING *`,
    params
  );
  if (!r.rowCount) return res.status(404).json({ error: 'not found' });
  res.json(r.rows[0]);
}

// POST /api/installations/:id/request-technician — seller asks Knite ops to assign
// a technician. Sellers never see technician data; this just queues the request.
async function requestTechnician(req, res) {
  const sid = req.auth.seller_id;
  const inst = (await db.query(
    'SELECT id FROM sp_installations WHERE id = $1 AND seller_id = $2', [req.params.id, sid]
  )).rows[0];
  if (!inst) return res.status(404).json({ error: 'not found' });

  const open = await db.query(
    `SELECT status FROM sp_technician_requests
      WHERE installation_id = $1 AND status IN ('requested','assigned')
      ORDER BY created_at DESC LIMIT 1`, [inst.id]
  );
  if (open.rowCount) return res.json({ ok: true, already: true, status: open.rows[0].status });

  await db.query(
    `INSERT INTO sp_technician_requests (seller_id, installation_id, status, notes, requested_by)
     VALUES ($1,$2,'requested',$3,$4)`,
    [sid, inst.id, clean(req.body?.notes, 500), req.auth.user_id]
  );
  await db.query(
    `UPDATE sp_installations SET tech_request_status = 'requested', updated_at = now()
      WHERE id = $1 AND seller_id = $2`, [inst.id, sid]
  );
  res.json({ ok: true, status: 'requested' });
}

// POST /api/installations/:id/review-request — stamp that a review request was sent.
// (The WhatsApp message itself is opened client-side via wa.me.)
async function reviewRequest(req, res) {
  const r = await db.query(
    'UPDATE sp_installations SET review_requested_at = now(), updated_at = now() WHERE id = $1 AND seller_id = $2 RETURNING id',
    [req.params.id, req.auth.seller_id]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true });
}

module.exports = { list, create, update, requestTechnician, reviewRequest };
