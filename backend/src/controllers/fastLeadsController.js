// RO in 24 hours (Admin > RO in 24 Hours): customers who wrote to us on WhatsApp after seeing the 24-hour ad.
// An admin adds them, since the WhatsApp number is not connected to this website. Or they fill in the booking form on /mumbai themselves:
// that is a request, not an order, and we call to confirm. Nobody owns a new one until an admin takes it.
const db = require('../db');
const { normalizePhone } = require('./shopAuthController');
const { normOwner, alertOwned } = require('../services/owners');
const { oneLine } = require('../services/ownerAlert');
const comments = require('./leadCommentsController')('fast_leads');
const PINS = require('../data/fastPins');

const REGIONS = ['Mumbai'];                                   // where we promise 24 hours. Also in admin.html (FL_REGIONS)
const STATUS = ['new', 'contacted', 'confirmed', 'installed', 'not_interested'];
const OPEN = `('new', 'contacted', 'confirmed')`;
const TWICE = 'This number is already in the list';

async function ensureSchema() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS fast_leads (
      id           BIGSERIAL PRIMARY KEY,
      region       TEXT NOT NULL,
      phone        TEXT NOT NULL,                 -- 10 digits
      name         TEXT,
      place        TEXT,                          -- area or full address, as the customer wrote it
      pin          TEXT,
      message      TEXT,                          -- what they asked
      status       TEXT NOT NULL DEFAULT 'new',   -- new | contacted | confirmed | installed | not_interested
      owner        TEXT,                          -- empty until an admin takes it
      test         BOOLEAN NOT NULL DEFAULT false,
      added_by     TEXT,
      confirmed_at TIMESTAMPTZ,                   -- the 24 hours start here
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await db.query(`ALTER TABLE fast_leads ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'whatsapp'`);   // whatsapp | form
  await db.query('ALTER TABLE fast_leads ADD COLUMN IF NOT EXISTS booked_at TIMESTAMPTZ');                     // when they sent the booking form
  await db.query('ALTER TABLE fast_leads ADD COLUMN IF NOT EXISTS note TEXT, ADD COLUMN IF NOT EXISTS tech_sent_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS tech_name TEXT');   // note: the customer's own, from the form. `message` also holds what we wrote, so it never goes to the technician
  await db.query(`CREATE TABLE IF NOT EXISTS fast_technicians (region TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);   // no phone: the admin picks the chat in WhatsApp, such as a group
  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_fast_leads_open ON fast_leads (phone) WHERE status IN ${OPEN}`);   // one open entry per number
  await comments.ensureSchema();
}

const fail = (res, code, error) => { res.status(code).json({ error }); };
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e.code === '23505') return fail(res, 409, TWICE);
    console.error('[FAST_LEADS]', e.message); fail(res, 500, 'Something went wrong. Please try again.');
  }
};
// The fields of the form, or { error }
function read(b) {
  const t = (k, n) => String(b[k] ?? '').replace(/[<>]/g, '').trim().slice(0, n) || null;
  const x = { region: REGIONS.find((r) => r === b.region), phone: normalizePhone(b.phone), name: t('name', 100), place: t('place', 400), pin: t('pin', 10), message: t('message', 2000) };
  if (!/^[6-9]\d{9}$/.test(x.phone || '')) return { error: 'Enter a 10-digit mobile number' };
  if (!x.region) return { error: 'Choose a region' };
  if (x.pin && !/^[1-9]\d{5}$/.test(x.pin)) return { error: 'The pincode needs 6 digits' };
  return x;
}

// Who installs in each region, for "Send to technician"
// GET /api/admin/fast-technicians
const technicians = wrap(async (req, res) => {
  const price = (await db.query(`SELECT selling_price FROM products WHERE slug = 'knite-aqua-flux'`)).rows[0]?.selling_price;
  res.json({ list: (await db.query('SELECT region, name, phone FROM fast_technicians')).rows, price: price == null ? null : Number(price) });
});
// PUT /api/admin/fast-technicians/Mumbai  { name, phone }
const saveTechnician = wrap(async (req, res) => {
  const region = REGIONS.find((r) => r === req.params.region), name = String(req.body?.name ?? '').replace(/[<>]/g, '').trim().slice(0, 80), typed = String(req.body?.phone ?? '').trim(), phone = normalizePhone(typed);
  if (!region) return fail(res, 404, 'Unknown region');
  if (!name) return fail(res, 400, 'Enter the technician’s name');
  if (typed && !phone) return fail(res, 400, 'Enter a 10-digit WhatsApp number, or leave it empty');
  await db.query(`INSERT INTO fast_technicians (region, name, phone) VALUES ($1, $2, $3) ON CONFLICT (region) DO UPDATE SET name = $2, phone = $3, updated_at = now()`, [region, name, phone]);
  res.json({ region, name, phone });
});

// GET /api/admin/fast-leads?show=active|booked|all|<status>&region=Mumbai&owner=Anmol|none&test=1
const list = wrap(async (req, res) => {
  const q = req.query, show = q.show || 'active';
  const { rows } = await db.query(
    `SELECT * FROM fast_leads WHERE ($1 = 'all' OR ($1 IN ('active', 'booked') AND status IN ${OPEN} AND ($1 = 'active' OR booked_at IS NOT NULL)) OR status = $1) AND ($2::text IS NULL OR region = $2)
        AND ($3::text IS NULL OR owner = $3) AND (NOT $4 OR owner IS NULL) AND ($5 OR NOT test)
      ORDER BY (owner IS NULL AND status IN ${OPEN}) DESC, COALESCE(booked_at, created_at) DESC LIMIT 2000`,
    [show, REGIONS.find((r) => r === q.region) || null, normOwner(q.owner), q.owner === 'none', q.test === '1']);
  res.json(await comments.attach(rows.map((l) => ({ ...l, fast: l.pin ? PINS.has(l.pin) : null }))));
});

// POST /api/admin/fast-leads  { phone, name, place, pin, region, message }
const add = wrap(async (req, res) => {
  const x = read(req.body || {});
  if (x.error) return fail(res, 400, x.error);
  const by = req.adminUser?.username || null;
  const r = (await db.query(`INSERT INTO fast_leads (region, phone, name, place, pin, message, test, added_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [x.region, x.phone, x.name, x.place, x.pin, x.message, /^\s*test\b/i.test(x.name || ''), by])).rows[0];
  alertOwned('fast', r, [`${r.test ? 'TEST: ' : ''}⏱️ *RO in 24 hours, ${r.region}* — ${oneLine(r.name) || 'new customer'}`, `+91${r.phone}`,
    [oneLine(r.place, 400), r.pin].filter(Boolean).join(' - '), r.message && `\n${r.message}`, by && `\nAdded by: ${by}. Open the admin and choose "Assign to me" to take it.`]);
  res.status(201).json(r);
});

// ── The booking form on /mumbai ──
// GET /api/fast/pin/400001: do we promise 24 hours there
const pin = (req, res) => { res.json({ fast: PINS.has(String(req.params.pin)) }); };

// POST /api/fast/request  { name, phone, place, pin, message }
const request = wrap(async (req, res) => {
  const b = req.body || {}, x = read({ ...b, region: 'Mumbai', message: String(b.message ?? '').slice(0, 500) });
  if (x.error) return fail(res, 400, x.error);
  if (!x.name) return fail(res, 400, 'Enter your name');
  if (!x.place || x.place.length < 8) return fail(res, 400, 'Enter your full address');
  if (!x.pin) return fail(res, 400, 'Enter your pincode');
  const test = b.test === true || /^\s*test\b/i.test(x.name), fast = PINS.has(x.pin);
  const at = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const wrote = `Booking form, ${at}: ${oneLine(x.name)}, ${oneLine(x.place, 400)} - ${x.pin}.${x.message ? ' Note: ' + x.message : ''}`;
  let r, known = false;
  for (let i = 0; i < 2 && !r; i++) {
    // Already in the list from WhatsApp, or sent twice: one entry. After we have confirmed, the address is not changed by a form: anyone can send one.
    r = (await db.query(`UPDATE fast_leads SET booked_at = now(), updated_at = now(), note = COALESCE($7, note), message = right(concat_ws(E'\n', message, $2::text), 2000),
           name = CASE WHEN status = 'confirmed' THEN name ELSE $3 END, place = CASE WHEN status = 'confirmed' THEN place ELSE $4 END, pin = CASE WHEN status = 'confirmed' THEN pin ELSE $5 END
         WHERE phone = $1 AND status IN ${OPEN} AND test = $6 RETURNING *`, [x.phone, wrote, x.name, x.place, x.pin, test, x.message])).rows[0];
    known = !!r;
    if (!r) r = (await db.query(`INSERT INTO fast_leads (region, phone, name, place, pin, message, note, test, source, booked_at) VALUES ($1, $2, $3, $4, $5, $6, $6, $7, 'form', now()) ON CONFLICT DO NOTHING RETURNING *`,
      [x.region, x.phone, x.name, x.place, x.pin, x.message, test])).rows[0];
  }
  if (!r) return fail(res, 409, TWICE);
  alertOwned('fast', r, [`${test ? 'TEST: ' : ''}🛒 *Booking request, RO in 24 hours, ${r.region}* — ${oneLine(x.name)}`, `+91${r.phone}`, `${oneLine(x.place, 400)} - ${x.pin}`,
    fast ? 'Pincode is in the 24-hour area' : 'Pincode is NOT in the 24-hour area: agree the time on the call', x.message && `\n${x.message}`, known && 'This customer was already in the list', '\nCall to confirm the order.']);
  res.status(201).json({ ok: true, fast });
});

const okId = (id) => /^\d{1,15}$/.test(id);

// PATCH /api/admin/fast-leads/:id   { take: true } | { sent: '<technician>' } | { status } | { owner } | the whole form { phone, ... }
const update = wrap(async (req, res) => {
  const b = req.body || {}, id = req.params.id;
  if (!okId(id)) return fail(res, 404, 'Not found');
  let r;
  if (b.take) {
    const me = normOwner(req.adminUser?.username);
    if (!me) return fail(res, 400, 'This login is not Anmol or Sanchit. Choose an owner from the list instead');
    r = await db.query('UPDATE fast_leads SET owner = $2, updated_at = now() WHERE id = $1 AND (owner IS NULL OR owner = $2)', [id, me]);   // two admins may press it together
    if (!r.rowCount) {
      const o = (await db.query('SELECT owner FROM fast_leads WHERE id = $1', [id])).rows[0];
      return o ? fail(res, 409, `${o.owner} has already taken this customer`) : fail(res, 404, 'Not found');
    }
  } else if (b.sent) {      // WhatsApp was opened with the details. Whether the admin then pressed send, we can't know
    r = await db.query('UPDATE fast_leads SET tech_sent_at = now(), tech_name = $2, updated_at = now() WHERE id = $1', [id, String(b.sent).replace(/[<>]/g, '').trim().slice(0, 80)]);
  } else if (b.status !== undefined) {
    if (!STATUS.includes(b.status)) return fail(res, 400, 'Unknown status');
    r = await db.query(`UPDATE fast_leads SET status = $2, confirmed_at = CASE WHEN $2 IN ('confirmed', 'installed') THEN COALESCE(confirmed_at, now()) END, updated_at = now() WHERE id = $1`, [id, b.status]);
  } else if (b.owner !== undefined) {
    if (!normOwner(b.owner)) return fail(res, 400, 'Unknown owner');
    r = await db.query('UPDATE fast_leads SET owner = $2, updated_at = now() WHERE id = $1', [id, normOwner(b.owner)]);
  } else {
    const x = read(b);
    if (x.error) return fail(res, 400, x.error);
    r = await db.query('UPDATE fast_leads SET region = $2, phone = $3, name = $4, place = $5, pin = $6, message = $7, updated_at = now() WHERE id = $1', [id, x.region, x.phone, x.name, x.place, x.pin, x.message]);
  }
  if (!r.rowCount) return fail(res, 404, 'Not found');
  res.json({ ok: true });
});

module.exports = { ensureSchema, list, add, update, comments, pin, request, technicians, saveTechnician };
