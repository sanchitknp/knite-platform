// State and city from an IP address, looked up on our own server. Nothing is sent to anyone.
//
// Off until both of these are in place, and then it starts by itself on the next restart:
//   1. npm install maxmind
//   2. GEOIP_DB in .env = path to a GeoLite2-City.mmdb file (free account at maxmind.com)
// On mobile networks the state is usually right and the city often is not.
const fs = require('fs');

const NONE = { state: null, city: null };
let reader = null;

(async () => {
  const file = process.env.GEOIP_DB;
  if (!file) return;
  try {
    if (!fs.existsSync(file)) throw new Error('file not found: ' + file);
    reader = await require('maxmind').open(file, { cache: { max: 5000 } });
    console.log('[GEOIP] state and city lookup is on');
  } catch (e) { console.warn('[GEOIP] off:', e.message.split('\n')[0]); }
})();

function lookup(ip) {
  if (!reader || !ip) return NONE;
  try {
    const r = reader.get(ip);
    return { state: r?.subdivisions?.[0]?.names?.en || null, city: r?.city?.names?.en || null };
  } catch { return NONE; }
}

module.exports = { lookup };
