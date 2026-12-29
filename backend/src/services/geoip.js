// Country, state and city from an IP address, looked up on our own server. Nothing is sent to anyone.
//
// Uses the free DB-IP City Lite file (CC BY 4.0: Admin > Website Clicks links back to db-ip.com). It is not in this repository (63 MB).
// To add or refresh it: npm pack @ip-location-db/dbip-city-mmdb, put dbip-city-ipv4.mmdb in backend/data/geo/, restart.
// GEOIP_DB in .env can point to another file, also MaxMind's GeoLite2-City. Without a file everything works, only the places stay empty.
// On mobile networks the state is usually right and the city often is not.
const fs = require('fs');
const path = require('path');

const NONE = { country: null, state: null, city: null };
const FILE = process.env.GEOIP_DB || path.join(__dirname, '../../data/geo/dbip-city-ipv4.mmdb');
let reader = null;

const ready = (async () => {
  try {
    if (!fs.existsSync(FILE)) throw new Error('no location file');
    const { Reader } = require('mmdb-lib');
    reader = new Reader(await fs.promises.readFile(FILE));
    console.log('[GEOIP] state and city lookup is on');
  } catch (e) { console.warn('[GEOIP] off:', e.message.split('\n')[0]); }
  return !!reader;
})();

const text = (s, n) => (s ? String(s).replace(/\s*\(.*\)\s*$/, '').trim().slice(0, n) || null : null);   // "Mumbai (Dadar West)" → "Mumbai"
function lookup(ip) {
  if (!reader || !ip) return NONE;
  try {
    const r = reader.get(ip);
    if (!r) return NONE;
    const country = r.country_code || r.country?.iso_code || null;
    return { country: text(country, 2), state: text(r.state1 || r.subdivisions?.[0]?.names?.en, 60), city: text(typeof r.city === 'string' ? r.city : r.city?.names?.en, 60) };
  } catch { return NONE; }
}

module.exports = { lookup, ready };
