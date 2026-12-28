// ============================================================
// Geocoder — turn a typed address into approximate coordinates.
//
// Used when a customer submits an installation request WITHOUT dropping a
// Google Maps pin (the pin is optional on the /support form). The nearest-
// technician ranking only needs an approximate point, so:
//   1) Google Geocoding API on the full address  → street/area accuracy
//   2) Pincode centroid (cache → Google on pincode) → area accuracy (~1-3 km)
// Pincode results are cached in `pincode_geo` so repeat pincodes are free/offline.
//
// Also names a point on the map (reverseGeocode), used by services/placeFinder.js.
//
// All calls are best-effort: any failure returns null, never throws to the caller.
// The API key (GOOGLE_GEOCODING_KEY) is restricted to the Geocoding API + the VM IP.
// ============================================================
const db = require('../db');

const KEY = process.env.GOOGLE_GEOCODING_KEY || '';
const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

// When Google finds nothing for an address in India it can answer with India itself. Its middle is this point.
const isMiddleOfIndia = (lat, lng) => Math.abs(lat - 20.593684) < 0.001 && Math.abs(lng - 78.96288) < 0.001;

// The parts of a Google result that we use.
function namesOf(r) {
  const get = (...types) => { for (const t of types) { const c = (r.address_components || []).find((x) => (x.types || []).includes(t)); if (c) return c.long_name; } return null; };
  return {
    area: get('sublocality_level_1', 'sublocality', 'neighborhood'),
    city: get('locality', 'administrative_area_level_3', 'administrative_area_level_2'),
    state: get('administrative_area_level_1'),
    pincode: (get('postal_code') || '').replace(/\D/g, '') || null,
  };
}

// One raw Google Geocoding request. Returns the list of results, or null.
async function askGoogle(params, timeoutMs) {
  if (!KEY) return null;
  const url = `${GEOCODE_URL}?${params}&key=${KEY}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const d = await res.json();
    if (d.status === 'REQUEST_DENIED' || d.status === 'OVER_QUERY_LIMIT') {
      console.error('[GEOCODE] Google status', d.status, d.error_message || '');
      return null;
    }
    if (d.status !== 'OK' || !Array.isArray(d.results) || !d.results.length) return null;
    return d.results;
  } catch (e) {
    console.error('[GEOCODE] Google request failed:', e.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Address, pincode or place name → {lat,lng,location_type,partial,formatted,area,city,state,pincode,types}, or null.
async function googleGeocode(query, timeoutMs = 6000) {
  if (!query) return null;
  const results = await askGoogle(`address=${encodeURIComponent(query)}&region=in&components=country:IN`, timeoutMs);
  const r = results && results[0];
  const loc = r && r.geometry && r.geometry.location;
  if (!loc || typeof loc.lat !== 'number') return null;
  if ((r.types || []).includes('country') || isMiddleOfIndia(loc.lat, loc.lng)) return null;   // not found
  return {
    lat: loc.lat,
    lng: loc.lng,
    location_type: r.geometry.location_type || null,
    partial: !!r.partial_match,
    formatted: r.formatted_address || null,
    types: r.types || [],
    ...namesOf(r),
  };
}

// Point → {area,city,state,pincode}, or null.
async function reverseGeocode(lat, lng, timeoutMs = 5000) {
  const results = await askGoogle(`latlng=${Number(lat)},${Number(lng)}&language=en`, timeoutMs);
  if (!results) return null;
  const all = results.map(namesOf), best = all.find((n) => n.pincode && n.city) || all.find((n) => n.city) || all[0];
  return best && (best.city || best.state) ? best : null;
}

// Area centroid for a 6-digit pincode. Checks the local cache first (offline, free),
// else geocodes the pincode via Google. Only an answer for exactly this pincode is cached.
// Returns {lat,lng,cached} or null; a fresh answer also has {city,state,pincode} as Google gave them.
async function pincodeCentroid(pincode) {
  const pin = String(pincode || '').replace(/\D/g, '');
  if (pin.length !== 6) return null;
  try {
    const hit = await db.query('SELECT lat, lng FROM pincode_geo WHERE pincode = $1', [pin]);
    if (hit.rowCount && !isMiddleOfIndia(hit.rows[0].lat, hit.rows[0].lng)) return { lat: Number(hit.rows[0].lat), lng: Number(hit.rows[0].lng), cached: true };
  } catch (e) { /* table may not exist yet — fall through to Google */ }

  const g = await googleGeocode(`${pin}, India`);
  if (!g) return null;
  if (g.pincode === pin) try {
    await db.query(
      `INSERT INTO pincode_geo (pincode, lat, lng, source)
       VALUES ($1, $2, $3, 'google')
       ON CONFLICT (pincode) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, source = EXCLUDED.source`,
      [pin, g.lat, g.lng]
    );
  } catch (e) { /* cache write is best-effort */ }
  return { lat: g.lat, lng: g.lng, cached: false, city: g.city, state: g.state, pincode: g.pincode };
}

// Middle of each of these pincodes, as a Map. Asks Google only for the ones not seen before (at most 15 at a time).
const notFoundAt = new Map();   // pincode → when Google last had no answer, so it is asked again an hour later at the earliest
async function pincodePoints(pins) {
  const want = [...new Set(pins)].filter((p) => /^[1-9]\d{5}$/.test(p)), out = new Map();
  if (!want.length) return out;
  try {
    const r = await db.query('SELECT pincode, lat, lng FROM pincode_geo WHERE pincode = ANY($1)', [want]);
    r.rows.forEach((x) => { if (!isMiddleOfIndia(x.lat, x.lng)) out.set(x.pincode, { lat: Number(x.lat), lng: Number(x.lng) }); });
  } catch (e) { /* no saved ones: ask Google */ }
  await Promise.all(want.filter((p) => !out.has(p) && Date.now() - (notFoundAt.get(p) || 0) > 36e5).slice(0, 15).map(async (p) => {
    const c = await pincodeCentroid(p);
    if (c) out.set(p, { lat: c.lat, lng: c.lng }); else notFoundAt.set(p, Date.now());
  }));
  return out;
}

/**
 * Resolve approximate coordinates for an installation address.
 * @returns {Promise<{latitude:number, longitude:number, geo_source:'geocoded'|'pincode', precision:string}|null>}
 */
async function geocodeInstallation({ address, city, pincode } = {}) {
  // 1) Full address via Google (most accurate).
  const parts = [address, city, pincode, 'India']
    .map((s) => (s == null ? '' : String(s).trim()))
    .filter(Boolean);
  if (parts.length > 1) {
    const g = await googleGeocode(parts.join(', '));
    if (g) {
      return { latitude: g.lat, longitude: g.lng, geo_source: 'geocoded', precision: g.location_type || 'ADDRESS' };
    }
  }
  // 2) Pincode centroid fallback (cache → Google on pincode).
  const c = await pincodeCentroid(pincode);
  if (c) {
    return { latitude: c.lat, longitude: c.lng, geo_source: 'pincode', precision: 'PINCODE' };
  }
  return null;
}

module.exports = { geocodeInstallation, googleGeocode, reverseGeocode, pincodeCentroid, pincodePoints, hasKey: !!KEY };
