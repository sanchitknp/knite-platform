// Every pincode in India, kept in the table india_pincodes.
//
// We serve every pincode in this table. If nobody is near yet, the team finds a technician when an installation comes in.
// india-pincodes.json.gz is India Post's directory: { pincode: [district, city, state, [area, ...]] }.
// On start, pincodes that the table does not have are added from it. Rows already in the table are never changed or removed.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const db = require('../db');

async function ensurePincodes() {
  await db.query('ALTER TABLE india_pincodes ADD COLUMN IF NOT EXISTS city TEXT');
  const all = readList();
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

// India Post's list has some old names. The states below are spelled as in the state lists on our forms (checkout.html, account.html)
const STATE = { Orissa: 'Odisha', Uttaranchal: 'Uttarakhand', Pondicherry: 'Puducherry', 'Andaman Nicobar': 'Andaman and Nicobar Islands', 'Jammu & Kashmir': 'Jammu and Kashmir',
  'Daman & Diu': 'Daman and Diu', 'Dadra & Nagar Haveli': 'Dadra and Nagar Haveli', Lakshdweep: 'Lakshadweep' };
// Pincodes that the list puts in the wrong state, by how they begin
const AREA = [[/^50/, 'Telangana'], [/^194/, 'Ladakh'], [/^68255/, 'Lakshadweep'], [/^362(520|540)$/, 'Daman and Diu', 'Diu'], [/^1600(55|59)$/, 'Punjab', 'Mohali'],
  [/^4[78]/, 'Madhya Pradesh'], [/^49/, 'Chhattisgarh'], [/^8[04]/, 'Bihar'], [/^9/, null]];
const CITY = { Bangalore: 'Bengaluru', Gurgaon: 'Gurugram', Calcutta: 'Kolkata', Mysore: 'Mysuru', Mangalore: 'Mangaluru', Pondicherry: 'Puducherry', Allahabad: 'Prayagraj', Belgaum: 'Belagavi', Hubli: 'Hubballi',
  Gulbarga: 'Kalaburagi', Bellary: 'Ballari', Shimoga: 'Shivamogga', Tumkur: 'Tumakuru', Trivandrum: 'Thiruvananthapuram', Vishakhapatnam: 'Visakhapatnam', Cuddapah: 'Kadapa', 'Y.S.R.': 'Kadapa', 'S.A.S Nagar': 'Mohali',
  'Cannanore (Kannur)': 'Kannur', 'Kaimur (Bhabua)': 'Bhabua', Malapuram: 'Malappuram', '24 Paraganas North': 'North 24 Parganas', '24 Paraganas South': 'South 24 Parganas' };
function proper(pin, city, district, state) {
  const area = AREA.find((x) => x[0].test(pin));
  state = String(state || '').trim(); state = area ? area[1] : STATE[state] || state || null;
  city = [city, district].map((x) => String(x || '').trim()).find((x) => x && x !== '#N/A') || null;
  if (area && area[2]) city = area[2];
  else if (/^2013/.test(pin)) city = /^2013(06|08|10|12|15|18|20)$/.test(pin) ? 'Greater Noida' : 'Noida';
  else if (/^700/.test(pin)) city = 'Kolkata';
  else if (/^6820/.test(pin) && city === 'Ernakulam') city = 'Kochi';
  else if (/^68255/.test(pin) && city === 'Ernakulam') city = null;
  else if (/^9/.test(pin)) city = null;                     // army post offices: no town
  return { city: CITY[city] || city, state };
}

// { known, city, state }. The file is asked first: old rows in the table have no city. known = null when the list can't be read, so nobody is turned away because of our own problem.
let list = null;
const readList = () => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'india-pincodes.json.gz'))));
async function findPincode(pin) {
  try {
    // Kept without the area names, so it stays small in memory
    if (!list) list = new Map(Object.entries(readList()).map(([k, [district, city, state]]) => [k, [district, city, state]]));
    const f = list.get(pin); if (f) return { known: true, ...proper(pin, f[1], f[0], f[2]) };
  } catch (e) { console.error('[PINCODES]', e.message); }
  try {
    const r = (await db.query(
      `SELECT city, district, state FROM india_pincodes WHERE pincode = $1 GROUP BY city, district, state ORDER BY count(*) DESC, city LIMIT 1`, [pin])).rows[0];
    if (r) return { known: true, ...proper(pin, r.city, r.district, r.state) };
    return { known: (await db.query('SELECT 1 FROM india_pincodes LIMIT 1')).rowCount ? false : null, city: null, state: null };
  } catch (e) {
    console.error('[PINCODES]', e.message);
    return { known: null, city: null, state: null };
  }
}

module.exports = { ensurePincodes, findPincode };
