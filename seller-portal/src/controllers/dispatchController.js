// Operator (Knite ops) technician dispatch — CROSS-SELLER. Only reachable behind
// requirePlatformAdmin. This is where technician data lives; sellers never see it.
const db = require('../db');
const geocoder = require('../services/geocoder');

const clean = (v, n = 200) => (v == null ? null : String(v).trim().slice(0, n) || null);
const waNum = (p) => { let d = String(p || '').replace(/\D/g, ''); if (d.length === 10) d = '91' + d; return d; };

// Build the WhatsApp (wa.me) notify links for an assigned request row.
function notifyLinks(r) {
  if (!r.assigned_tech_name) return { customer_wa: null, seller_wa: null };
  const prod = r.product_name ? `your ${r.product_name}` : 'your product';
  const tech = `${r.assigned_tech_name}${r.assigned_tech_phone ? ' (' + r.assigned_tech_phone + ')' : ''}`;
  const custMsg = `Hi ${r.customer_name || 'there'}, your installation for ${prod} is scheduled. Our technician ${tech} will contact you shortly to confirm a time. Thank you! — ${r.seller}`;
  const sellerMsg = `Technician assigned for ${r.customer_name || 'a customer'}${r.order_id ? ' (order ' + r.order_id + ')' : ''}: ${r.assigned_tech_name}${r.assigned_tech_phone ? ' ' + r.assigned_tech_phone : ''}. The customer is being notified.`;
  return {
    customer_wa: r.customer_phone ? `https://wa.me/${waNum(r.customer_phone)}?text=${encodeURIComponent(custMsg)}` : null,
    seller_wa: r.seller_phone ? `https://wa.me/${waNum(r.seller_phone)}?text=${encodeURIComponent(sellerMsg)}` : null,
  };
}

// GET /api/dispatch/requests?status=requested|assigned|all
async function listRequests(req, res) {
  const status = req.query.status;
  const params = [];
  let where = '1=1';
  if (status === 'requested' || status === 'assigned' || status === 'completed' || status === 'cancelled') {
    params.push(status); where = `r.status = $${params.length}`;
  }
  const r = await db.query(
    `SELECT r.id, r.status, r.notes, r.created_at, r.assigned_tech_name, r.assigned_tech_phone, r.assigned_at,
            r.customer_notified_at, r.seller_notified_at,
            s.business_name AS seller, s.phone AS seller_phone, s.email AS seller_email,
            i.id AS installation_id, i.customer_name, i.customer_phone, i.product_name, i.order_id,
            i.address, i.city, i.pincode, i.latitude, i.longitude, i.maps_link
       FROM sp_technician_requests r
       JOIN sp_sellers s ON s.id = r.seller_id
       JOIN sp_installations i ON i.id = r.installation_id
      WHERE ${where}
      ORDER BY (r.status='requested') DESC, r.created_at DESC LIMIT 500`,
    params
  );
  res.json(r.rows.map(row => ({ ...row, ...notifyLinks(row) })));
}

// GET /api/dispatch/requests/:id/nearest-technicians
async function nearest(req, res) {
  const rq = (await db.query(
    `SELECT i.id, i.address, i.city, i.pincode, i.latitude, i.longitude, i.geo_source
       FROM sp_technician_requests r JOIN sp_installations i ON i.id = r.installation_id
      WHERE r.id = $1`, [req.params.id]
  )).rows[0];
  if (!rq) return res.status(404).json({ error: 'not found' });

  const loc = await geocoder.resolveLocation(rq);
  if (!loc) return res.status(422).json({ error: 'Could not determine a location for this installation (no pincode/GPS).' });

  const { lat, lng } = loc;
  const box = 0.9;
  const HAV = `(6371*acos(LEAST(1, cos(radians($1))*cos(radians(latitude))*cos(radians(longitude)-radians($2))+sin(radians($1))*sin(radians(latitude)))))`;
  const dir = await db.query(
    `SELECT place_id, business_name AS name, phone, city, rating, ${HAV} AS distance_km
       FROM ro_service_leads
      WHERE latitude IS NOT NULL AND phone IS NOT NULL
        AND latitude BETWEEN $1-$3 AND $1+$3 AND longitude BETWEEN $2-$3 AND $2+$3
      ORDER BY distance_km ASC LIMIT 15`,
    [lat, lng, box]
  );
  res.json({ location: loc, technicians: dir.rows.map(t => ({ ...t, distance_km: Number(t.distance_km) })) });
}

// POST /api/dispatch/requests/:id/assign  { tech_name, tech_phone, place_id?, distance_km? }
async function assign(req, res) {
  const b = req.body || {};
  const tech_name = clean(b.tech_name, 120);
  const tech_phone = clean(b.tech_phone, 20);
  if (!tech_name) return res.status(400).json({ error: 'technician name required' });
  const dist = (b.distance_km == null || isNaN(Number(b.distance_km))) ? null : Number(b.distance_km);

  const rq = (await db.query(
    `SELECT r.id, r.seller_id, r.installation_id, s.business_name AS seller, s.phone AS seller_phone,
            i.customer_name, i.customer_phone, i.product_name, i.order_id
       FROM sp_technician_requests r
       JOIN sp_sellers s ON s.id = r.seller_id
       JOIN sp_installations i ON i.id = r.installation_id
      WHERE r.id = $1`, [req.params.id]
  )).rows[0];
  if (!rq) return res.status(404).json({ error: 'not found' });

  await db.query(
    `UPDATE sp_technician_requests
        SET status='assigned', assigned_tech_name=$2, assigned_tech_phone=$3, assigned_place_id=$4,
            distance_km=$5, assigned_by=$6, assigned_at=now(), updated_at=now()
      WHERE id=$1`,
    [rq.id, tech_name, tech_phone, clean(b.place_id, 120), dist, req.auth.user_id]
  );
  await db.query(
    `INSERT INTO sp_installation_assignments
       (installation_id, seller_id, tech_name, tech_phone, tech_source, place_id, distance_km, assigned_by, status)
     VALUES ($1,$2,$3,$4,'directory',$5,$6,$7,'assigned')`,
    [rq.installation_id, rq.seller_id, tech_name, tech_phone, clean(b.place_id, 120), dist, req.auth.user_id]
  );
  await db.query(
    `UPDATE sp_installations
        SET assigned_tech_name=$2, assigned_tech_phone=$3, assigned_at=now(), tech_request_status='assigned',
            status = CASE WHEN status='pending' THEN 'scheduled' ELSE status END, updated_at=now()
      WHERE id=$1`,
    [rq.installation_id, tech_name, tech_phone]
  );

  // Notification links (operator clicks these to message on WhatsApp).
  rq.assigned_tech_name = tech_name;
  rq.assigned_tech_phone = tech_phone;
  res.json({ ok: true, ...notifyLinks(rq) });
}

// POST /api/dispatch/requests/:id/notified  { party: 'customer'|'seller' }
async function markNotified(req, res) {
  const col = req.body?.party === 'seller' ? 'seller_notified_at' : 'customer_notified_at';
  await db.query(`UPDATE sp_technician_requests SET ${col} = now(), updated_at = now() WHERE id = $1`, [req.params.id]);
  res.json({ ok: true });
}

module.exports = { listRequests, nearest, assign, markNotified };
