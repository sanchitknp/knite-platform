// Every pincode in India, kept in the table india_pincodes.
//
// We serve every pincode in this table. If nobody is near yet, the team finds a technician when an installation comes in.
// india-pincodes.json.gz is India Post's directory: { pincode: [district, city, state, [area, ...]] }.
// On start, pincodes that the table does not have are added from it. Rows already in the table are never changed or removed.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const db = require('../db');

async function ensurePincodes() {
  await db.query('ALTER TABLE india_pincodes ADD COLUMN IF NOT EXISTS city TEXT');
  const all = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'india-pincodes.json.gz'))));
  const have = new Set((await db.query('SELECT DISTINCT pincode FROM india_pincodes')).rows.map((r) => r.pincode));
  const c = [[], [], [], [], []];
  let added = 0;
  for (const [pin, [district, city, state, areas]] of Object.entries(all)) {
    if (have.has(pin)) continue;
    added++;
    for (const area of areas) [pin, area, district, city, state].forEach((v, i) => c[i].push(v));
  }
  // One statement: all of them are added, or none
  if (added) await db.query(
    `INSERT INTO india_pincodes (pincode, area_name, district, city, state)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) ON CONFLICT DO NOTHING`, c);
  console.log(`[PINCODES] ${have.size + added} pincodes, ${added} added now`);
}

// The table has some old state names
const NOW = { Orissa: 'Odisha', Uttaranchal: 'Uttarakhand', Pondicherry: 'Puducherry', 'Andaman Nicobar': 'Andaman and Nicobar Islands' };
const stateName = (pin, s) => (s === 'Andhra Pradesh' && /^50/.test(pin) ? 'Telangana' : NOW[String(s || '').trim()] || String(s || '').trim() || null);

// { known, city, state }. known = null when the list can't be read, so nobody is turned away because of our own problem.
async function findPincode(pin) {
  try {
    const r = (await db.query(
      `SELECT city, district, state FROM india_pincodes WHERE pincode = $1 GROUP BY city, district, state ORDER BY count(*) DESC, city LIMIT 1`, [pin])).rows[0];
    if (r) return { known: true, city: r.city || r.district || null, state: stateName(pin, r.state) };
    return { known: (await db.query('SELECT 1 FROM india_pincodes LIMIT 1')).rowCount ? false : null, city: null, state: null };
  } catch (e) {
    console.error('[PINCODES]', e.message);
    return { known: null, city: null, state: null };
  }
}

module.exports = { ensurePincodes, findPincode };
