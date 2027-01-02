/**
 * Admin REST API Controller
 */
const db = require('../db');
const wa = require('../services/whatsappService');
const { broadcastJob } = require('../services/flows/installationFlow');
const geocoder = require('../services/geocoder');
const places = require('../services/placesService');
const placeFinder = require('../services/placeFinder');

// ── Dashboard Stats ──
async function getStats(req, res) {
  const [units, jobs, techs, pending] = await Promise.all([
    db.query(`SELECT status, COUNT(*) as cnt FROM units GROUP BY status`),
    db.query(`SELECT status, COUNT(*) as cnt FROM jobs GROUP BY status`),
    db.query(`SELECT is_active, is_verified, COUNT(*) as cnt FROM technicians GROUP BY is_active, is_verified`),
    db.query(`SELECT COUNT(*) as cnt FROM maintenance_schedules WHERE status IN ('pending','reminded')`),
  ]);

  res.json({
    units: units.rows,
    jobs: jobs.rows,
    technicians: techs.rows,
    pending_maintenance: pending.rows[0]?.cnt || 0,
  });
}

// ── Units ──
async function getUnits(req, res) {
  const result = await db.query(
    `SELECT u.*, c.phone as customer_phone, c.name as customer_name, z.name as zone_name
     FROM units u
     LEFT JOIN customers c ON c.id = u.customer_id
     LEFT JOIN zones z ON z.id = u.zone_id
     ORDER BY u.created_at DESC`
  );
  res.json(result.rows);
}

async function getUnit(req, res) {
  const result = await db.query(
    `SELECT u.*, c.phone as customer_phone, z.name as zone_name
     FROM units u LEFT JOIN customers c ON c.id = u.customer_id LEFT JOIN zones z ON z.id = u.zone_id
     WHERE u.id::text = $1 OR u.unit_id = $1`,
    [req.params.id]
  );
  if (!result.rows[0]) return res.status(404).json({ error: 'Unit not found' });

  const events = await db.query(
    `SELECT * FROM unit_events WHERE unit_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [result.rows[0].id]
  );
  res.json({ ...result.rows[0], events: events.rows });
}

async function seedUnit(req, res) {
  const { unit_id, model } = req.body;
  if (!unit_id) return res.status(400).json({ error: 'unit_id required' });

  const result = await db.query(
    `INSERT INTO units (unit_id, status, model) VALUES ($1, 'shipped', $2) RETURNING *`,
    [unit_id, model || 'Knite RO Standard']
  );
  res.json(result.rows[0]);
}

// ── Jobs ──
async function getJobs(req, res) {
  const result = await db.query(
    `SELECT j.*, u.unit_id as unit_code, c.phone as customer_phone,
            t.name as tech_name, t.phone as tech_phone, z.name as zone_name
     FROM jobs j
     LEFT JOIN units u ON u.id = j.unit_id
     LEFT JOIN customers c ON c.id = j.customer_id
     LEFT JOIN technicians t ON t.id = j.technician_id
     LEFT JOIN zones z ON z.id = j.zone_id
     ORDER BY j.created_at DESC
     LIMIT 2000`
  );
  res.json(result.rows);
}

async function getJob(req, res) {
  const job = await db.query(
    `SELECT j.*, u.unit_id as unit_code, u.model as unit_model,
            u.install_address->>'raw'      as install_address_raw,
            u.install_address->>'pincode'  as install_pincode,
            u.install_address->>'zone_name' as install_zone,
            c.phone as customer_phone, c.name as customer_name,
            t.name as tech_name, t.phone as tech_phone,
            z.name as zone_name
     FROM jobs j
     LEFT JOIN units u ON u.id = j.unit_id
     LEFT JOIN customers c ON c.id = j.customer_id
     LEFT JOIN technicians t ON t.id = j.technician_id
     LEFT JOIN zones z ON z.id = j.zone_id
     WHERE j.id = $1`,
    [req.params.id]
  );
  if (!job.rows[0]) return res.status(404).json({ error: 'Job not found' });

  const events = await db.query(
    `SELECT * FROM job_events WHERE job_id = $1 ORDER BY created_at DESC`,
    [job.rows[0].id]
  );
  const broadcasts = await db.query(
    `SELECT jb.*, t.name, t.phone FROM job_broadcasts jb JOIN technicians t ON t.id = jb.technician_id WHERE jb.job_id = $1`,
    [job.rows[0].id]
  );

  res.json({ ...job.rows[0], events: events.rows, broadcasts: broadcasts.rows });
}

async function forceBroadcast(req, res) {
  const jobResult = await db.query(`SELECT * FROM jobs WHERE id = $1`, [req.params.id]);
  if (!jobResult.rows[0]) return res.status(404).json({ error: 'Job not found' });

  const job = jobResult.rows[0];
  await db.query(`UPDATE jobs SET status = 'broadcasting', updated_at = now() WHERE id = $1`, [job.id]);
  await broadcastJob(job, job.zone_id);

  res.json({ message: 'Broadcast sent', job_id: job.id });
}

async function resolveDispute(req, res) {
  const { decision } = req.body;
  const jobResult = await db.query(`SELECT * FROM jobs WHERE id = $1`, [req.params.id]);
  const job = jobResult.rows[0];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  if (decision === 'pay_tech') {
    await db.query(`UPDATE jobs SET status = 'completed', completed_at = now() WHERE id = $1`, [job.id]);
    await db.query(
      `INSERT INTO ledger_entries (job_id, technician_id, type, amount_paise) VALUES ($1, $2, 'tech_payout', $3)`,
      [job.id, job.technician_id, job.payout_paise]
    );
    const techResult = await db.query(`SELECT * FROM technicians WHERE id = $1`, [job.technician_id]);
    if (techResult.rows[0]) {
      await wa.sendText(techResult.rows[0].phone, `✅ Admin resolved dispute in your favor. Payout released!`, { line: 'tech' });
    }
  } else {
    await db.query(`UPDATE jobs SET status = 'failed', updated_at = now() WHERE id = $1`, [job.id]);
    const custResult = await db.query(`SELECT * FROM customers WHERE id = $1`, [job.customer_id]);
    if (custResult.rows[0]) {
      await wa.sendText(custResult.rows[0].phone, `✅ Dispute resolved in your favor. We'll re-dispatch a technician.`, { line: 'service' });
    }
  }

  res.json({ message: 'Dispute resolved', decision });
}

// ── Technicians ──
async function getTechnicians(req, res) {
  const result = await db.query(
    `SELECT t.*, z.name as home_zone_name,
            ARRAY_AGG(z2.name) FILTER (WHERE z2.id IS NOT NULL) as all_zones
     FROM technicians t
     LEFT JOIN zones z ON z.id = t.home_zone_id
     LEFT JOIN technician_zones tz ON tz.technician_id = t.id
     LEFT JOIN zones z2 ON z2.id = tz.zone_id
     GROUP BY t.id, z.name
     ORDER BY t.created_at DESC`
  );
  res.json(result.rows);
}

async function approveTechnician(req, res) {
  const { approved } = req.body;
  const result = await db.query(
    `UPDATE technicians SET is_verified = $1, is_active = $1, updated_at = now()
     WHERE id = $2 RETURNING *`,
    [approved, req.params.id]
  );
  if (!result.rows[0]) return res.status(404).json({ error: 'Technician not found' });

  const tech = result.rows[0];
  if (approved) {
    await wa.sendText(tech.phone,
      `🎉 *Congratulations ${tech.name}!*\n\nYour Knite technician account is now *ACTIVE*!\n\nYou'll start receiving job notifications in your zone. Welcome to the team! 🔧`,
      { line: 'tech' }
    );
  } else {
    await wa.sendText(tech.phone, `❌ Your application was not approved. Please type *REGISTER TECH* to resubmit with a clearer Aadhaar photo.`, { line: 'tech' });
  }

  res.json(result.rows[0]);
}

/**
 * POST /api/admin/technicians — manually add a technician (admin-created).
 * Requires name, phone and zone_id so the technician is immediately matchable
 * for that zone's pincodes. Created active + verified by default. Also links
 * the technician to the zone via technician_zones (is_home=true), inside a txn.
 */
async function createTechnician(req, res) {
  const b = req.body || {};
  const name = (b.name || '').trim();
  let phone = (b.phone || '').replace(/[^0-9]/g, '');
  if (phone.length === 10) phone = '91' + phone;   // normalise to include country code
  const zoneId = b.zone_id || null;
  const rating = (b.rating != null && b.rating !== '') ? parseFloat(b.rating) : 5.0;
  const isActive = b.is_active !== false;
  const isVerified = b.is_verified !== false;
  const bankUpi = (b.bank_upi || '').trim() || null;

  if (!name) return res.status(400).json({ error: 'Name is required' });
  if (phone.length < 12) return res.status(400).json({ error: 'A valid 10-digit phone number is required' });
  if (!zoneId) return res.status(400).json({ error: 'Please choose a service zone (so the technician is matched to its pincodes)' });

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const zChk = await client.query(`SELECT id, name FROM zones WHERE id = $1 AND is_active = true`, [zoneId]);
    if (!zChk.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Zone not found' }); }

    const t = await client.query(
      `INSERT INTO technicians (name, phone, home_zone_id, is_active, is_verified, rating, bank_upi)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [name, phone, zoneId, isActive, isVerified, rating, bankUpi]
    );
    await client.query(
      `INSERT INTO technician_zones (technician_id, zone_id, is_home)
       VALUES ($1,$2,true) ON CONFLICT DO NOTHING`,
      [t.rows[0].id, zoneId]
    );
    await client.query('COMMIT');
    console.log(`[ADMIN] technician added: ${name} ${phone} zone=${zChk.rows[0].name} active=${isActive} verified=${isVerified}`);
    res.json({ ok: true, technician: t.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: 'A technician with this phone number already exists' });
    console.error('[ADMIN createTechnician]', err.message);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
}

// ── Zones ──
async function getZones(req, res) {
  const result = await db.query(`SELECT * FROM zones WHERE is_active = true ORDER BY name`);
  res.json(result.rows);
}

// ── Messages (for admin) ──
async function getRecentMessages(req, res) {
  const messages = await wa.getAllRecentMessages(100);
  res.json(messages);
}

// ── Maintenance Schedules ──
async function getMaintenanceSchedules(req, res) {
  const result = await db.query(
    `SELECT ms.*, u.unit_id as unit_code, c.phone as customer_phone
     FROM maintenance_schedules ms
     JOIN units u ON u.id = ms.unit_id
     JOIN customers c ON c.id = ms.customer_id
     ORDER BY ms.due_at ASC`
  );
  res.json(result.rows);
}

// ── Ledger ──
async function getLedger(req, res) {
  const result = await db.query(
    `SELECT le.*, j.type as job_type, t.name as tech_name
     FROM ledger_entries le
     JOIN jobs j ON j.id = le.job_id
     LEFT JOIN technicians t ON t.id = le.technician_id
     ORDER BY le.created_at DESC LIMIT 2000`
  );

  const summary = await db.query(
    `SELECT t.name, t.phone, SUM(le.amount_paise) as total_paise, COUNT(*) as entries
     FROM ledger_entries le JOIN technicians t ON t.id = le.technician_id
     WHERE le.type = 'tech_payout' AND le.settled = false
     GROUP BY t.id, t.name, t.phone`
  );

  res.json({ entries: result.rows, unsettled_summary: summary.rows });
}

async function markSettled(req, res) {
  await db.query(
    `UPDATE ledger_entries SET settled = true, settled_at = now() WHERE technician_id = $1 AND settled = false`,
    [req.params.techId]
  );
  res.json({ message: 'Marked as settled' });
}

// ── Customers ──
async function getCustomers(req, res) {
  const result = await db.query(
    `SELECT c.*, COUNT(u.id) as unit_count
     FROM customers c LEFT JOIN units u ON u.customer_id = c.id
     GROUP BY c.id ORDER BY c.created_at DESC`
  );
  res.json(result.rows);
}

// ── RO Service Lead Suggestions for a Job ──
async function getJobSuggestions(req, res) {
  const jobResult = await db.query(
    `SELECT j.*, u.install_address, z.pincodes, z.name as zone_name
     FROM jobs j
     LEFT JOIN units u ON u.id = j.unit_id
     LEFT JOIN zones z ON z.id = j.zone_id
     WHERE j.id = $1`,
    [req.params.id]
  );
  const job = jobResult.rows[0];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  // Extract pincode from install_address JSONB
  const addr = job.install_address || {};
  const pincode = addr.pincode || null;
  const zonePincodes = job.pincodes || [];

  let suggestions = [];

  // 1. Exact pincode match
  if (pincode) {
    const r = await db.query(
      `SELECT id, business_name, phone, intl_phone, full_address, city, state,
              pincode, rating, total_ratings, website, google_maps_link,
              primary_category, opening_hours, business_status,
              whether_contacted, remark
       FROM ro_service_leads
       WHERE pincode = $1 AND business_status = 'OPERATIONAL'
       ORDER BY rating DESC NULLS LAST, total_ratings DESC NULLS LAST
       LIMIT 10`,
      [pincode]
    );
    suggestions = r.rows;
  }

  // 2. Fallback: other pincodes in same zone
  if (suggestions.length < 5 && zonePincodes.length > 0) {
    const existingIds = new Set(suggestions.map(s => s.id));
    const r = await db.query(
      `SELECT id, business_name, phone, intl_phone, full_address, city, state,
              pincode, rating, total_ratings, website, google_maps_link,
              primary_category, opening_hours, business_status
       FROM ro_service_leads
       WHERE pincode = ANY($1) AND business_status = 'OPERATIONAL'
       ORDER BY rating DESC NULLS LAST, total_ratings DESC NULLS LAST
       LIMIT 15`,
      [zonePincodes]
    );
    r.rows.forEach(row => {
      if (!existingIds.has(row.id)) suggestions.push(row);
    });
  }

  // 3. Fallback: city match from zone name
  if (suggestions.length < 5 && job.zone_name) {
    const cityKeyword = job.zone_name.split(' ')[0]; // e.g. "Noida" from "Noida Sector 1-49"
    const existingIds = new Set(suggestions.map(s => s.id));
    const r = await db.query(
      `SELECT id, business_name, phone, intl_phone, full_address, city, state,
              pincode, rating, total_ratings, website, google_maps_link,
              primary_category, opening_hours, business_status
       FROM ro_service_leads
       WHERE city ILIKE $1 AND business_status = 'OPERATIONAL'
       ORDER BY rating DESC NULLS LAST, total_ratings DESC NULLS LAST
       LIMIT 20`,
      [`%${cityKeyword}%`]
    );
    r.rows.forEach(row => {
      if (!existingIds.has(row.id) && suggestions.length < 15) suggestions.push(row);
    });
  }

  res.json({
    job_id: job.id,
    pincode,
    zone_name: job.zone_name,
    has_technician: !!job.technician_id,
    suggestions: suggestions.slice(0, 15),
  });
}

// ── Send Manual Allotment Offer to a Lead via WhatsApp ──
async function sendManualOffer(req, res) {
  const { lead_phone, lead_name } = req.body;
  if (!lead_phone) return res.status(400).json({ error: 'lead_phone required' });

  // Fetch full job + customer + unit details
  const jobResult = await db.query(
    `SELECT j.*, u.unit_id as unit_code, u.model as unit_model,
            u.install_address->>'raw'       as install_address_raw,
            u.install_address->>'pincode'   as install_pincode,
            u.install_address->>'zone_name' as install_zone,
            c.phone as customer_phone, c.name as customer_name,
            z.name as zone_name
     FROM jobs j
     LEFT JOIN units u ON u.id = j.unit_id
     LEFT JOIN customers c ON c.id = j.customer_id
     LEFT JOIN zones z ON z.id = j.zone_id
     WHERE j.id = $1`,
    [req.params.id]
  );
  const job = jobResult.rows[0];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  // Cancel any previous pending offer to this lead for this job
  await db.query(
    `UPDATE manual_allotment_offers SET status='cancelled'
     WHERE job_id=$1 AND lead_phone=$2 AND status='pending'`,
    [job.id, lead_phone]
  );

  // Record new offer
  const offerResult = await db.query(
    `INSERT INTO manual_allotment_offers (job_id, lead_phone, lead_name, status)
     VALUES ($1,$2,$3,'pending') RETURNING id`,
    [job.id, lead_phone, lead_name || null]
  );
  const offerId = offerResult.rows[0].id;

  // Build WhatsApp message
  const jobType  = job.type === 'install' ? 'Installation' : job.type === 'maintenance' ? 'Filter Maintenance' : 'Repair';
  const address  = job.install_address_raw || job.install_zone || job.zone_name || 'Address shared on acceptance';
  const pincode  = job.install_pincode || '–';
  const payout   = Math.round((job.payout_paise || 40000) / 100);

  const msgBody =
    `🔧 *New Job Offer — Knite RO Services*\n\n` +
    `We have a customer needing *${jobType}* for their RO water purifier.\n\n` +
    `📍 *Area:* ${address}\n` +
    `📮 *Pincode:* ${pincode}\n` +
    `💰 *Payout:* ₹${payout} on completion\n\n` +
    `Tap a button below to respond.\n` +
    `_(Offer ID: ${offerId.slice(0,8).toUpperCase()})_`;

  // Normalise phone — strip non-digits, ensure 91 prefix for India
  const rawPhone  = lead_phone.replace(/[^0-9]/g, '');
  const normPhone = rawPhone.startsWith('91') ? rawPhone : `91${rawPhone}`;

  const waMsgId = await wa.sendButtons(normPhone, msgBody, [
    { id: 'YES', title: '✅ Accept Job' },
    { id: 'NO',  title: '❌ Decline'   },
  ], { line: 'tech' });

  // Store the WhatsApp message ID so we can track delivery failures (e.g. 131047)
  if (waMsgId) {
    await db.query(
      `UPDATE manual_allotment_offers SET wa_message_id=$1 WHERE id=$2`,
      [waMsgId, offerId]
    );
  }

  res.json({ ok: true, offer_id: offerId, sent_to: normPhone });
}

// ── Update whether_contacted / remark on a lead ──
async function updateLeadContact(req, res) {
  const { id } = req.params;
  const { whether_contacted, remark } = req.body;
  const fields = [];
  const vals = [];
  if (whether_contacted !== undefined) { fields.push(`whether_contacted=$${fields.length+1}`); vals.push(whether_contacted); }
  if (remark !== undefined)            { fields.push(`remark=$${fields.length+1}`);            vals.push(remark); }
  if (!fields.length) return res.status(400).json({ error: 'No fields to update' });
  vals.push(id);
  await db.query(
    `UPDATE ro_service_leads SET ${fields.join(',')} WHERE id=$${vals.length} RETURNING id, whether_contacted, remark`,
    vals
  );
  res.json({ ok: true });
}

// ── Get all offers for a job ──
async function getJobOffers(req, res) {
  const r = await db.query(
    `SELECT * FROM manual_allotment_offers WHERE job_id=$1 ORDER BY created_at DESC`,
    [req.params.id]
  );
  res.json(r.rows);
}

// ── One place on the map from a pincode, a Google Maps link (short ones too), lat,lng or an area name ──
// GET /api/admin/locate?q=
async function locatePlace(req, res) {
  try { res.json(await placeFinder.find(req.query.q)); }
  catch (e) {
    if (!e.status) console.error('[LOCATE]', e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not look up that place just now. Please try again.' });
  }
}

// ── Nearest service leads (technicians) by lat/lng from ro_service_leads ──
async function findNearestLeads(req, res) {
  const lat = parseFloat(req.query.lat);
  const lng = parseFloat(req.query.lng);
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Valid lat and lng query params are required' });
  }
  if (!Number.isFinite(limit) || limit < 1) limit = 100;
  if (limit > 500) limit = 500;
  const result = await db.query(
    `SELECT l.business_name, l.phone, l.intl_phone, l.full_address, l.city, l.state, l.pincode,
            l.latitude, l.longitude, l.rating, l.total_ratings, l.primary_category,
            l.business_status, l.website, l.google_maps_link, l.place_id,
            ROUND((6371 * acos(LEAST(1.0,
              cos(radians($1)) * cos(radians(l.latitude)) * cos(radians(l.longitude) - radians($2))
              + sin(radians($1)) * sin(radians(l.latitude))
            )))::numeric, 2) AS distance_km,
            COALESCE((
              SELECT json_agg(json_build_object('id', c.id, 'comment', c.comment,
                                                'author', c.author, 'created_at', c.created_at)
                              ORDER BY c.created_at)
                FROM ro_service_lead_comments c WHERE c.place_id = l.place_id
            ), '[]'::json) AS comments,
            COALESCE((
              SELECT count(*) FROM installation_assignments aa WHERE aa.place_id = l.place_id
            ), 0) AS install_count,
            COALESCE((
              SELECT count(*) FROM installation_assignments aa
                JOIN installation_requests ir ON ir.id = aa.installation_id
               WHERE aa.place_id = l.place_id AND ir.status = 'installed'
            ), 0) AS completed_count
       FROM ro_service_leads l
      WHERE l.latitude IS NOT NULL AND l.longitude IS NOT NULL
      ORDER BY distance_km ASC
      LIMIT $3`,
    [lat, lng, limit]
  );
  res.json(result.rows);
}

// ── Add a comment on a service lead (technician), keyed by place_id ──
async function addLeadComment(req, res) {
  const placeId = (req.body.place_id || '').trim();
  const comment = (req.body.comment || '').trim();
  if (!placeId || !comment) {
    return res.status(400).json({ error: 'place_id and comment are required' });
  }
  const author = req.adminUser?.username || 'admin';
  const result = await db.query(
    `INSERT INTO ro_service_lead_comments (place_id, comment, author)
     VALUES ($1, $2, $3)
     RETURNING id, place_id, comment, author, created_at`,
    [placeId, comment, author]
  );
  res.status(201).json(result.rows[0]);
}

// ── Edit a comment (owner only) ──
async function editLeadComment(req, res) {
  const id = parseInt(req.params.id, 10);
  const comment = (req.body.comment || '').trim();
  if (!Number.isFinite(id) || !comment) {
    return res.status(400).json({ error: 'valid id and comment are required' });
  }
  const author = req.adminUser?.username || 'admin';
  const result = await db.query(
    `UPDATE ro_service_lead_comments SET comment = $1
      WHERE id = $2 AND author = $3
      RETURNING id, place_id, comment, author, created_at`,
    [comment, id, author]
  );
  if (!result.rowCount) {
    return res.status(403).json({ error: 'Comment not found or not yours to edit' });
  }
  res.json(result.rows[0]);
}

// ── Delete a comment (owner only) ──
async function deleteLeadComment(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'valid id required' });
  const author = req.adminUser?.username || 'admin';
  const result = await db.query(
    `DELETE FROM ro_service_lead_comments WHERE id = $1 AND author = $2`,
    [id, author]
  );
  if (!result.rowCount) {
    return res.status(403).json({ error: 'Comment not found or not yours to delete' });
  }
  res.json({ ok: true });
}

// ── Fetch RO technicians near a pincode from Google Places → ro_service_leads ──
// POST /api/admin/ro-leads/fetch  { pincode, radius_km? }
// Lets admins "backfill" a pincode we never scraped: geocode it, query Google
// Places for local water-purifier technicians, and upsert them (keyed by
// place_id) into ro_service_leads so the nearest-technician matching can find them.
// Pull "lat,lng" out of a Google Maps URL or a pasted coordinate string.
function parseLatLngFromText(s) {
  s = String(s || '');
  const m = s.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/)            // place coords in a maps URL
        || s.match(/@(-?\d+\.\d+),\s*(-?\d+\.\d+)/)                        // viewport centre @lat,lng
        || s.match(/[?&](?:q|query|ll|sll|daddr)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/) // ?q=lat,lng
        || s.match(/(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/);          // plain "lat, lng"
  if (!m) return null;
  const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

async function fetchRoLeadsByPincode(req, res) {
  const b = req.body || {};
  if (!places.hasKey()) {
    return res.status(503).json({ error: 'Google Places API key not configured on the server (GOOGLE_PLACES_KEY).' });
  }
  const radiusKm = Math.min(50, Math.max(1, parseInt(b.radius_km, 10) || 15));

  // Search centre: explicit lat/lng (or coords parsed from a pasted Google Maps
  // link) wins; otherwise geocode the pincode.
  let center = null, pincode = null, mode = 'pincode';
  let lat = parseFloat(b.lat), lng = parseFloat(b.lng);
  if (!(Number.isFinite(lat) && Number.isFinite(lng)) && b.maps_link) {
    const p = parseLatLngFromText(b.maps_link);
    if (p) { lat = p.lat; lng = p.lng; }
  }
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
    center = { lat, lng }; mode = 'location';
  } else {
    pincode = String(b.pincode || '').replace(/\D/g, '');
    if (pincode.length !== 6) {
      return res.status(400).json({ error: 'Provide a valid 6-digit pincode, or paste a Google Maps location (lat, lng).' });
    }
    // pincode → map centre (cached in pincode_geo; else Google Geocoding)
    center = await geocoder.pincodeCentroid(pincode);
    if (!center) {
      const g = await geocoder.googleGeocode(pincode + ', India');
      if (g) center = { lat: g.lat, lng: g.lng };
    }
    if (!center) return res.status(422).json({ error: 'Could not locate that pincode on the map. Please try again.' });
  }

  // 2) Google Places search around the centre
  let found;
  try {
    found = await places.searchTechnicians(center, pincode, { radius: radiusKm * 1000 });
  } catch (e) {
    if (e.code === 'NO_KEY') return res.status(503).json({ error: 'Google Places API key not configured (GOOGLE_PLACES_KEY).' });
    console.error('[RO-LEADS] places search failed:', e.code, e.message);
    return res.status(502).json({ error: 'Google Places search failed: ' + e.message });
  }

  // 3) Upsert each business by place_id
  // phone is NOT NULL in ro_service_leads, and a lead with no number is useless
  // for dispatch — so skip businesses Google returns without a phone.
  let inserted = 0, updated = 0, skipped = 0, noPhone = 0;
  const added = []; // only the brand-new rows — this is what the UI shows
  for (const L of found.leads) {
    if (!L.place_id || !L.business_name) { skipped++; continue; }
    if (!L.phone) { noPhone++; continue; }
    try {
      const ex = await db.query('SELECT 1 FROM ro_service_leads WHERE place_id = $1', [L.place_id]);
      if (ex.rowCount) {
        await db.query(
          `UPDATE ro_service_leads SET
             business_name=$2, phone=$3, intl_phone=COALESCE($4,intl_phone),
             full_address=$5, city=$6, state=$7, pincode=$8, latitude=$9, longitude=$10,
             rating=$11, total_ratings=$12, website=COALESCE($13,website),
             google_maps_link=$14, primary_category=$15, all_types=$16,
             opening_hours=COALESCE($17,opening_hours), business_status=$18
           WHERE place_id=$1`,
          [L.place_id, L.business_name, L.phone, L.intl_phone, L.full_address, L.city, L.state,
           L.pincode, L.latitude, L.longitude, L.rating, L.total_ratings, L.website,
           L.google_maps_link, L.primary_category, L.all_types, L.opening_hours, L.business_status]
        );
        updated++;
      } else {
        await db.query(
          `INSERT INTO ro_service_leads
             (place_id, business_name, phone, intl_phone, full_address, city, state, pincode,
              latitude, longitude, rating, total_ratings, website, google_maps_link,
              primary_category, all_types, opening_hours, business_status, source)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'google_places_api')`,
          [L.place_id, L.business_name, L.phone, L.intl_phone, L.full_address, L.city, L.state,
           L.pincode, L.latitude, L.longitude, L.rating, L.total_ratings, L.website,
           L.google_maps_link, L.primary_category, L.all_types, L.opening_hours, L.business_status]
        );
        inserted++;
        added.push(L);
      }
    } catch (e) {
      console.error('[RO-LEADS] upsert failed for', L.place_id, e.message);
      skipped++;
    }
  }

  // How many now sit at exactly this pincode (the "exact match" dispatch pool) —
  // only meaningful when the search was by pincode.
  let atPincode = null;
  if (pincode) {
    const atPin = await db.query(
      `SELECT COUNT(*)::int AS n FROM ro_service_leads WHERE pincode = $1 AND business_status = 'OPERATIONAL'`,
      [pincode]
    );
    atPincode = atPin.rows[0].n;
  }

  res.json({
    ok: true, mode, pincode, center, radius_km: radiusKm,
    found: found.leads.length, inserted, updated, skipped, no_phone: noPhone,
    at_pincode: atPincode,
    google_requests: found.stats.requests,
    // only the newly-added rows — updated/existing ones are intentionally omitted
    sample: added.slice(0, 50).map(L => ({
      business_name: L.business_name, phone: L.phone, pincode: L.pincode,
      city: L.city, rating: L.rating, total_ratings: L.total_ratings,
      google_maps_link: L.google_maps_link,
    })),
  });
}

// ── Invite Technicians: list scraped RO leads + mark WhatsApp partner invites ──
// GET /api/admin/ro-leads
//   text:      ?q=&status=&limit=&offset=
//   proximity: ?lat=&lng=&radius_km=...   OR   ?near_pincode=&radius_km=...
// Proximity returns leads nearest first, each with distance_km.
async function listRoLeads(req, res) {
  const q = (req.query.q || '').trim();
  const status = ['pending', 'invited', 'all'].includes(req.query.status) ? req.query.status : 'all';
  let limit = parseInt(req.query.limit, 10); if (!Number.isFinite(limit) || limit < 1) limit = 50; if (limit > 200) limit = 200;
  let offset = parseInt(req.query.offset, 10); if (!Number.isFinite(offset) || offset < 0) offset = 0;
  const radiusKm = Math.min(200, Math.max(1, parseInt(req.query.radius_km, 10) || 25));
  const statusCond = status === 'pending' ? ['invite_sent_at IS NULL'] : status === 'invited' ? ['invite_sent_at IS NOT NULL'] : [];
  const SEL = `id, business_name, phone, intl_phone, full_address, city, state, pincode,
               rating, total_ratings, google_maps_link, business_status, invite_sent_at, invite_sent_by`;

  // Resolve a proximity centre: explicit lat/lng, else geocode a 6-digit pincode.
  let center = null;
  const lat = parseFloat(req.query.lat), lng = parseFloat(req.query.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
    center = { lat, lng };
  } else {
    const nearPin = String(req.query.near_pincode || '').replace(/\D/g, '');
    if (nearPin.length === 6) {
      center = await geocoder.pincodeCentroid(nearPin);
      if (!center) { const g = await geocoder.googleGeocode(nearPin + ', India'); if (g) center = { lat: g.lat, lng: g.lng }; }
      if (!center) return res.status(422).json({ error: 'Could not locate that pincode on the map.' });
    }
  }

  if (center) {
    // ── proximity search (nearest first within radius) ──
    const distExpr = `(6371 * acos(LEAST(1.0,
       cos(radians($1)) * cos(radians(latitude)) * cos(radians(longitude) - radians($2))
       + sin(radians($1)) * sin(radians(latitude)))))`;
    const latDelta = radiusKm / 111.0;
    const lngDelta = radiusKm / (111.0 * Math.max(0.15, Math.cos(center.lat * Math.PI / 180)));
    const params = [center.lat, center.lng,
      center.lat - latDelta, center.lat + latDelta, center.lng - lngDelta, center.lng + lngDelta, radiusKm];
    const conds = [`business_status = 'OPERATIONAL'`, `phone IS NOT NULL AND phone <> ''`,
      `latitude IS NOT NULL AND longitude IS NOT NULL`,
      `latitude BETWEEN $3 AND $4`, `longitude BETWEEN $5 AND $6`, `${distExpr} <= $7`, ...statusCond];
    const whereSql = conds.join(' AND ');
    const totalR = await db.query(`SELECT COUNT(*)::int AS n FROM ro_service_leads WHERE ${whereSql}`, params);
    const lp = params.length + 1, op = params.length + 2;
    const rowsR = await db.query(
      `SELECT ${SEL}, ROUND(${distExpr}::numeric, 2) AS distance_km
         FROM ro_service_leads WHERE ${whereSql}
        ORDER BY ${distExpr} ASC, (invite_sent_at IS NULL) DESC
        LIMIT $${lp} OFFSET $${op}`,
      [...params, limit, offset]
    );
    return res.json({ total: totalR.rows[0].n, limit, offset, center, radius_km: radiusKm, rows: rowsR.rows });
  }

  // ── text search (business / city / pincode) ──
  const params = [];
  const conds = [`business_status = 'OPERATIONAL'`, `phone IS NOT NULL AND phone <> ''`];
  if (q) {
    params.push('%' + q + '%'); const likeIdx = params.length;
    const digits = q.replace(/\D/g, '');
    params.push(digits ? (digits + '%') : '\x00'); const pinIdx = params.length;
    conds.push(`(business_name ILIKE $${likeIdx} OR city ILIKE $${likeIdx} OR pincode LIKE $${pinIdx})`);
  }
  conds.push(...statusCond);
  const whereSql = conds.join(' AND ');
  const totalR = await db.query(`SELECT COUNT(*)::int AS n FROM ro_service_leads WHERE ${whereSql}`, params);
  const lp = params.length + 1, op = params.length + 2;
  const rowsR = await db.query(
    `SELECT ${SEL} FROM ro_service_leads WHERE ${whereSql}
      ORDER BY (invite_sent_at IS NULL) DESC, rating DESC NULLS LAST, total_ratings DESC NULLS LAST, id
      LIMIT $${lp} OFFSET $${op}`,
    [...params, limit, offset]
  );
  res.json({ total: totalR.rows[0].n, limit, offset, rows: rowsR.rows });
}

// POST /api/admin/ro-leads/:id/invite — mark a lead invited (first sender/time wins)
async function inviteRoLead(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'valid lead id required' });
  const who = (req.adminUser && req.adminUser.username) || 'admin';
  const r = await db.query(
    `UPDATE ro_service_leads
        SET invite_sent_at = COALESCE(invite_sent_at, now()),
            invite_sent_by = COALESCE(invite_sent_by, $2)
      WHERE id = $1
      RETURNING id, invite_sent_at, invite_sent_by`,
    [id, who]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'lead not found' });
  res.json({ ok: true, ...r.rows[0] });
}

module.exports = {
  getStats, getUnits, getUnit, seedUnit,
  getJobs, getJob, forceBroadcast, resolveDispute,
  getTechnicians, approveTechnician, createTechnician,
  getZones, getRecentMessages,
  getMaintenanceSchedules, getLedger, markSettled,
  getCustomers, getJobSuggestions, sendManualOffer, getJobOffers, updateLeadContact,
  locatePlace, findNearestLeads, addLeadComment, editLeadComment, deleteLeadComment,
  fetchRoLeadsByPincode, listRoLeads, inviteRoLead,
};
