// ============================================================
// placeFinder: turns what an admin types into one point on the map.
//
// Reads a 6-digit pincode, any Google Maps link (the short maps.app.goo.gl ones that phones and WhatsApp share too),
// latitude and longitude, a plus code, or the name of an area or address in India.
//
// find(text) → { lat, lng, label, area, city, state, pincode, how, approx }
//   how:    'pincode' | 'link' | 'coordinates' | 'name'
//   approx: true when the point is the middle of an area, not an exact spot
//   areas, more_areas: for a pincode, its first post offices and how many more there are
// When nothing is found it throws an Error with a .status, and a message that can be shown to the admin as it is.
// ============================================================
const db = require('../db');
const geocoder = require('./geocoder');

const fail = (message, status = 422) => { throw Object.assign(new Error(message), { status }); };

// ── Coordinates ──
// India spans 6–38 north and 68–98 east. The two ranges don't overlap, so numbers given the wrong way round can be put right.
const inIndia = (lat, lng) => lat >= 6 && lat <= 38 && lng >= 68 && lng <= 98;
function point(a, b) {
  const x = Number(a), y = Number(b);
  return inIndia(x, y) ? { lat: x, lng: y } : inIndia(y, x) ? { lat: y, lng: x } : null;
}
const N = String.raw`(-?\d{1,3}\.\d+)`;
const PAIR = N + String.raw`[°\s]*[NS]?[,;\s]+(?:(?:lng|lon|long|longitude)[\s:=]*)?` + N + '(?![\\d.])';
const all = (text, re) => [...text.matchAll(new RegExp(re, 'gi'))].map((m) => point(m[1], m[2])).filter(Boolean);
// 28°32'07.8"N 77°12'36.0"E, the way Google Maps writes a dropped pin
function degrees(text) {
  const D = String.raw`(\d{1,3})\s*°\s*(\d{1,2})\s*['′’]\s*([\d.]+)\s*(?:["″”]|'')?\s*`;
  const m = text.match(new RegExp(D + String.raw`[NS][,\s]*` + D + '[EW]', 'i'));
  return m && point(+m[1] + m[2] / 60 + m[3] / 3600, +m[4] + m[5] / 60 + m[6] / 3600);
}

// ── Plus codes ──
// "J876+4V6": Google puts one in the address of places without a street address, and the Maps app shares it instead of coordinates.
// It is exact to a few metres, but the short form repeats every degree, so it needs a point in the same area to tell which one is meant.
const DIGITS = '23456789CFGHJMPQRVWX', C = `[${DIGITS}]`;
const PLUS = new RegExp(`(?:^|[^A-Z0-9])(${C}{4})?(${C}{4})\\+(${C}{2,3})(?![A-Z0-9])`, 'i');
function plusCode(text, near) {
  const m = text.match(PLUS); if (!m || (!m[1] && !near)) return null;
  const n = (s) => [...s.toUpperCase()].map((c) => DIGITS.indexOf(c)), [a, b, c, d] = n(m[2]), [e, f, g] = n(m[3]);
  const lat = a / 20 + c / 400 + e / 8000 + (g === undefined ? 1 / 16000 : (Math.floor(g / 4) + 0.5) / 40000);
  const lng = b / 20 + d / 400 + f / 8000 + (g === undefined ? 1 / 16000 : ((g % 4) + 0.5) / 32000);
  if (m[1]) { const [p, q, r, t] = n(m[1]); return point(p * 20 - 90 + r + lat, q * 20 - 180 + t + lng); }
  const closest = (to, part) => part + Math.round(to - part);
  return point(closest(near.lat, lat), closest(near.lng, lng));
}

// ── Links ──
const decode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { return s; } };
// The best location written in a map address: the pin of a place, a shared or dropped pin, the end of a route, then the middle of the screen.
function pinIn(url) {
  for (const s of new Set([decode(url), decode(decode(url))])) {
    const hit = all(s, `!3d${N}!4d${N}`).pop()
      || all(s, `[?&](?:q|query|daddr|destination)=(?:loc:)?\\s*${PAIR}`)[0]
      || all(s, `/(?:place|search|dir)/(?:[^@]*/)?\\s*${PAIR}`).pop()
      || degrees(s)
      || all(s, `!1d${N}!2d${N}`).pop()
      || all(s, `!2d${N}!3d${N}`)[0]
      || all(s, `[?&](?:ll|center|cbll|viewpoint)=\\s*${PAIR}`)[0]
      || all(s, `@${N},${N}`)[0];
    if (hit) return hit;
  }
  return null;
}
// A map address that shows a place in another country
function abroad(url) {
  const m = decode(url).match(new RegExp(`(?:[@/]|!3d|[?&](?:q|query|ll|daddr|destination|center)=(?:loc:)?)\\s*${N}(?:!4d|[,\\s]+)${N}`, 'i'));
  return !!m && !point(m[1], m[2]);
}
// The name or address of the place written in a map address
function nameIn(url) {
  for (const s of new Set([url, decode(url)])) {
    const m = s.match(/\/maps\/(?:place|search)\/+([^/@?]+)/) || s.match(/[?&](?:q|query|daddr|destination)=([^&#]+)/);
    const name = m ? decode(m[1]).replace(/\s+/g, ' ').trim() : '';
    if (name && !/^(place_id:|0x|https?:|data=)/i.test(name)) return name.slice(0, 250);
  }
  return '';
}

// Short links only say where they lead when they are opened. Nothing but Google's own https addresses is ever opened.
const SHORT = /^(?:maps\.app\.goo\.gl|goo\.gl|g\.co|g\.page|share\.google)$/;
const GOOGLE = /^(?:www\.|maps\.|m\.)?google\.(?:com|co\.in)$/;
async function follow(link) {
  const end = Date.now() + 9000, passed = [];
  let u = link;
  for (let hop = 0; hop < 6; hop++) {
    let r;
    try {
      r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(Math.max(500, end - Date.now())), headers: { 'accept-language': 'en' } });
    } catch (e) { fail('Google Maps did not answer. Try again, or type the pincode.', 502); }
    const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
    if (r.body) r.body.cancel().catch(() => {});
    if (!to) { if (!passed.length && r.status >= 400) fail('This Google Maps link does not work any more. Ask for a new one, or type the pincode.'); break; }
    let next; try { next = new URL(to, u); } catch (e) { break; }
    next.protocol = 'https:';
    passed.push(next.href);
    if (pinIn(next.href) || !SHORT.test(next.hostname)) break;   // arrived at Google Maps itself
    u = next;
  }
  return passed;
}

// ── Names for a point, so the admin can see that the right place was found ──
const rows = async (sql, params) => { try { return (await db.query(sql, params)).rows; } catch (e) { return []; } };   // these tables are optional
const row = async (sql, params) => (await rows(sql, params))[0] || null;
const namesNearby = ({ lat, lng }) => row(`SELECT city, state, pincode FROM ro_service_leads
    WHERE latitude BETWEEN $1::numeric - 0.05 AND $1::numeric + 0.05 AND longitude BETWEEN $2::numeric - 0.05 AND $2::numeric + 0.05 AND pincode IS NOT NULL
    ORDER BY (latitude - $1::numeric) ^ 2 + (longitude - $2::numeric) ^ 2 LIMIT 1`, [lat, lng]);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
function place(at, names, more) {
  const n = names || {}, bits = [n.area, n.city, n.state].filter(Boolean).filter((x, i, a) => a.findIndex((y) => same(x, y)) === i);
  const label = (bits.join(', ') + (n.pincode ? ' ' + n.pincode : '')).trim() || `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`;
  return { lat: at.lat, lng: at.lng, label, area: n.area || null, city: n.city || null, state: n.state || null, pincode: n.pincode || null, ...more };
}
const fromPoint = async (at, how) => place(at, (await geocoder.reverseGeocode(at.lat, at.lng)) || (await namesNearby(at)), { how, approx: false });

// ── Pincodes and names ──
const kmApart = (a, b) => Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos(a.lat * Math.PI / 180)) * 111.2;
const known = new Map();   // pincodes looked up since the server started
async function fromPincode(pin) {
  if (known.has(pin)) return { ...known.get(pin) };
  const [offices, techs] = await Promise.all([
    rows('SELECT * FROM india_pincodes WHERE pincode = $1 ORDER BY area_name LIMIT 100', [pin]),   // India Post's list, which partners pick their areas from
    row(`SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY latitude) AS lat, percentile_cont(0.5) WITHIN GROUP (ORDER BY longitude) AS lng
           FROM ro_service_leads WHERE pincode = $1 AND latitude IS NOT NULL AND longitude IS NOT NULL`, [pin]),
  ]);
  const middle = techs && techs.n ? point(techs.lat, techs.lng) : null;   // of the technicians listed there
  let at = await geocoder.pincodeCentroid(pin), names = at;
  if (at && at.cached) {   // saved earlier, maybe from a loose answer: it has to lie in this postal district, or Google is asked again
    names = await geocoder.reverseGeocode(at.lat, at.lng);
    if (names && (!offices.length || String(names.pincode).slice(0, 3) !== pin.slice(0, 3))) at = names = await geocoder.googleGeocode(pin + ', India');
  }
  if (at && !at.cached && at.pincode !== pin) at = names = null;   // Google found some other place
  if (middle && (!at || (techs.n >= 3 && kmApart(at, middle) > 30))) { at = middle; names = await geocoder.reverseGeocode(at.lat, at.lng); }
  if (!at && offices.length) {   // a real pincode that Google doesn't know: look for its post office
    const o = offices[0], g = await geocoder.googleGeocode([o.area_name, o.city || o.district, o.state].filter(Boolean).join(', '));
    if (g && !g.types.includes('administrative_area_level_1')) at = names = g;
  }
  if (!at) fail(`Pincode ${pin} was not found. Check the number, or paste a Google Maps link.`);
  names = names || {}; const post = offices[0] || (names.city ? {} : (await namesNearby(at)) || {});
  const areas = [...new Set(offices.map((o) => String(o.area_name || '').trim()).filter(Boolean))];
  const found = place(at, { city: names.city || post.city || post.district, state: names.state || post.state, pincode: pin }, { how: 'pincode', approx: true, areas: areas.slice(0, 3), more_areas: Math.max(0, areas.length - 3) });
  if (names.city) { if (known.size > 5000) known.clear(); known.set(pin, found); }
  return { ...found };
}
async function fromName(text, how) {
  const code = plusCode(text); if (code) return fromPoint(code, how);   // the long form says it all
  const g = await geocoder.googleGeocode(text);
  const wide = g && g.types.includes('administrative_area_level_1');   // only the state matched
  if (g && !wide) { const exact = plusCode(text, g); return place(exact || { lat: g.lat, lng: g.lng }, g, { how, approx: !exact && g.location_type === 'APPROXIMATE' }); }
  const pin = (text.match(/(?:^|\D)([1-9]\d{2} ?\d{3})(?!\d)(?!.*\D[1-9]\d{5}(?!\d))/) || [])[1];
  if (pin) { const p = await fromPincode(pin.replace(' ', '')), exact = plusCode(text, p); return { ...p, ...exact, how, approx: !exact }; }
  if (wide) fail(`Google only recognised the state, ${g.state || 'not the place'}. Add the city or the pincode.`);
  return null;
}

async function find(input) {
  const q = String(input || '').replace(/\s+/g, ' ').trim().slice(0, 3000);
  if (!q) fail('Type a pincode or paste a Google Maps location.', 400);

  // a link, on its own or inside the text that the Maps app shares
  let link = (q.match(/https?:\/\/[^\s<>"]+/i) || q.match(/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs|g\.page|share\.google|(?:www\.|maps\.)?google\.(?:com|co\.in))\/[^\s<>"]+/i) || [])[0];
  if (link) {
    const rest = q.replace(link, ' ').replace(/\s+/g, ' ').trim();
    link = link.replace(/[).,;\]]+$/, ''); if (!/^http/i.test(link)) link = 'https://' + link;
    let url; try { url = new URL(link); } catch (e) { fail('That link is not complete. Copy it again from Google Maps.'); }
    url.protocol = 'https:';
    const seen = [url.href]; if (!pinIn(url.href) && SHORT.test(url.hostname)) seen.push(...await follow(url));
    let at = null, name = ''; for (const u of seen) { at = pinIn(u) || at; name = nameIn(u) || name; }
    if (at) return fromPoint(at, 'link');
    if (seen.some(abroad)) fail('That location is outside India.');
    const found = (name && (await fromName(name, 'link'))) || (rest && (await fromName(rest, 'link')));
    if (found) return found;
    fail(SHORT.test(url.hostname) || GOOGLE.test(url.hostname) ? 'This link does not say where the place is. Open it in Google Maps, press Share and copy the link again, or type the pincode.'
      : 'That is not a Google Maps link. Paste a link from Google Maps, or type the pincode.');
  }

  const at = degrees(q) || all(q, `(?:^|[^\\d.])${PAIR}`)[0];
  if (at) return fromPoint(at, 'coordinates');
  if (/^-?\d{1,3}\.\d+[\s,]+-?\d{1,3}\.\d+$/.test(q)) fail('That location is outside India.');
  if (/^-?\d{1,3}\.\d+$/.test(q)) fail('Type both numbers, latitude and longitude, with a comma between them.');

  const digits = q.replace(/pin\s*code|\bpin\b|\bcode\b|[\s:,#-]/gi, '');
  if (/^\d+$/.test(digits)) return /^[1-9]\d{5}$/.test(digits) ? fromPincode(digits) : fail('A pincode has 6 digits. Check the number.');

  return (await fromName(q, 'name')) || fail('Could not find that place. Check the spelling, or type the pincode.');
}

module.exports = { find, _test: { pinIn, nameIn, follow, plusCode } };
