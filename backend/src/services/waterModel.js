// ============================================================
// Water model: works out the likely TDS of the water at a place.
//
// What it knows (src/data/water-data.json.gz, built by scripts/build-water-data.js):
//   - government lab results for about 19,500 groundwater wells (CGWB)
//   - river and lake readings per 1-degree square (Central Water Commission, CPCB)
//   - where each pincode is
// plus readings our own technicians took nearby, which the caller passes in.
//
// How it works: it collects sample waters from around the place, each with a weight (closer counts more), then
// changes the weights to fit what the person notices at home, and reads the middle and the range off the result.
// Everything is held in memory, so one estimate takes about a millisecond and costs nothing.
// ============================================================
const fs = require('fs'), path = require('path'), zlib = require('zlib');

const FILE = path.join(__dirname, '..', 'data', 'water-data.json.gz');
const NEAR = 25, MAX_KM = 60, FAR_KM = 120;   // use the 25 closest wells within 60 km (120 km where wells are rare)
const SMOOTH = 10;                            // km: wells closer than this count about the same, as water changes from street to street
const MIN_READINGS = 3, READING_KM = 15;      // technicians' readings join in once 3 homes nearby have one, so no single home shows
// The spread between a well and its close neighbours: each sample also stands for somewhat lower and higher values.
const KERNEL = [[0.45, 0.06], [0.65, 0.2], [1, 0.48], [1.5, 0.2], [2.2, 0.06]];
const RANGE = [0.2, 0.8];
// City water: about half of urban demand is met from groundwater (Government of India, January 2026), and big cities lean
// more on rivers and lakes. Water boards also pick the cleaner source and avoid very salty wells, so the river side counts
// a little more and leans to its cleaner readings. Compared with published tap figures for seven big cities (which disagree with each other).
const CITY_RIVER_SHARE = 0.6, CITY_WELL_MAX = 1500, RIVER_MIX = [0.55, 0.35, 0.1], RIVER_MAX = 700;

let D = null;
function data() {
  if (D) return D;
  const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(FILE)));
  const wells = j.wells.map(w => ({ la: w[0] / 1000, lo: w[1] / 1000, tds: w[2], h: w[3] / 100, cl: w[4] / 100, y: w[5] }));
  const grid = new Map();   // half-degree squares, to find close wells quickly
  wells.forEach(w => { const k = Math.floor(w.la * 2) + ',' + Math.floor(w.lo * 2); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(w); });
  const pins = new Map(j.pins.map(p => [String(p[0]), { lat: p[1] / 1000, lng: p[2] / 1000, approx: !!p[3] }]));
  const rivers = j.rivers.map(r => ({ la: r[0] + 0.5, lo: r[1] + 0.5, q: [r[2], r[3], r[4]], n: r[5] }));
  D = { wells, grid, pins, rivers, built: j.built, source: j.source, years: [Math.min(...wells.map(w => w.y)), Math.max(...wells.map(w => w.y))] };
  return D;
}
function km(a, b, c, d) {
  const R = Math.PI / 180; return 6371 * Math.hypot((d - b) * R * Math.cos((a + c) / 2 * R), (c - a) * R);
}
const pinPlace = pin => data().pins.get(String(pin)) || null;
// For a pincode that isn't in the list: the middle of the closest numbers, when those lie together (usually within 6 km)
function pinGuess(pin) {
  const { pins } = data(), n = Number(pin), near = [];
  for (let i = 1; i <= 99 && near.length < 8; i++) for (const k of [n - i, n + i]) if (Math.floor(k / 1000) === Math.floor(n / 1000) && pins.has(String(k))) near.push(pins.get(String(k)));
  if (near.length < 4) return null;
  const mid = f => { const v = near.map(f).sort((a, b) => a - b), i = (v.length - 1) / 2; return (v[Math.floor(i)] + v[Math.ceil(i)]) / 2; };
  const lat = mid(p => p.lat), lng = mid(p => p.lng), off = near.map(p => km(lat, lng, p.lat, p.lng)).sort((a, b) => a - b);
  return off[Math.floor(off.length / 2)] <= 40 ? { lat, lng, approx: true } : null;
}

function nearWells(lat, lng, skip) {
  const { grid } = data(), out = [], at = r => {
    const dla = r / 111, dlo = r / (111 * Math.cos(lat * Math.PI / 180));
    for (let i = Math.floor((lat - dla) * 2); i <= Math.floor((lat + dla) * 2); i++)
      for (let j = Math.floor((lng - dlo) * 2); j <= Math.floor((lng + dlo) * 2); j++)
        for (const w of grid.get(i + ',' + j) || []) { const d = km(lat, lng, w.la, w.lo); if (d <= r && !(skip && skip(w, d))) out.push({ w, d }); }
  };
  at(MAX_KM);
  if (out.length < 8) { out.length = 0; at(FAR_KM); }
  return out.sort((a, b) => a.d - b.d).slice(0, NEAR);
}

// ── What people notice at home, as the chance of a "yes" for a given water ──
// Scale and spots come from hardness (scale starts at about 200 mg/L, soap trouble a little higher), a salty taste from
// TDS above about 1000 or chloride above about 250 (WHO drinking-water guidelines). People also miss things or answer
// wrongly, so no answer is taken as certain.
const s1 = (x, mid, wide) => 1 / (1 + Math.exp(-(x - mid) / wide));
const YES = {
  scale: x => 0.1 + 0.75 * s1(x.tds * x.h, 200, 60),
  soap: x => 0.08 + 0.72 * s1(x.tds * x.h, 300, 80),
  spots: x => 0.15 + 0.65 * s1(x.tds * x.h, 180, 70),
  salty: x => 0.04 + 0.84 * Math.max(s1(x.tds, 1150, 180), s1(x.tds * x.cl, 300, 60)),
};
const TRUST = 0.7;   // the four signs go together, so each counts for less than it would alone
function fit(x, answers) {
  let p = 1;
  for (const k of Object.keys(YES)) if (answers[k] === true || answers[k] === false) { const y = YES[k](x); p *= answers[k] ? y : 1 - y; }
  return Math.pow(p, TRUST);
}

const spread = (list) => list.flatMap(x => KERNEL.map(([f, w]) => ({ tds: x.tds * f, h: x.h, cl: x.cl, w: x.w * w })));
const total = l => l.reduce((a, x) => a + x.w, 0);
const scaleTo = (l, sum) => { const t = total(l); return t ? l.map(x => ({ ...x, w: x.w * sum / t })) : l; };

/**
 * estimate({ lat, lng, approx, source, answers, readings })
 *   source    'borewell' | 'municipal' | 'tanker' | null
 *   answers   { scale, soap, spots, salty } true / false / undefined
 *   readings  [{ tds, km }] technicians' readings nearby, for the same source
 * Without lat and lng it works from the whole country.
 */
function estimate({ lat, lng, approx, source, answers = {}, readings = [], skip } = {}) {
  const { wells, rivers, years } = data();
  const here = Number.isFinite(lat) && Number.isFinite(lng), city = source === 'municipal';
  const soft = approx ? 20 : SMOOTH;
  const out = { place: here, source: source || null, wells: 0, readings: 0, river: false };

  let ground = [], near = [];
  if (here) {
    near = nearWells(lat, lng, skip);
    ground = near.map(({ w, d }) => ({ tds: w.tds, h: w.h, cl: w.cl, w: 1 / (d * d + soft * soft) }));
  }
  if (!ground.length) ground = wells.filter((w, i) => i % 10 === 0).map(w => ({ tds: w.tds, h: w.h, cl: w.cl, w: 1 }));   // no place given, or no wells anywhere near it
  if (near.length) Object.assign(out, { wells: near.length, nearest_km: near[0].d, reach_km: near[near.length - 1].d, from: Math.min(...near.map(x => x.w.y)), to: Math.max(...near.map(x => x.w.y)) });
  else out.from = years[0], out.to = years[1];

  let samples = spread(ground);
  if (city) {
    // Rivers around the place; for the whole country, all of them
    const rv = rivers.map(r => ({ r, d: here ? km(lat, lng, r.la, r.lo) : 0 })).filter(x => x.d <= 170);
    const river = rv.flatMap(({ r, d }) => r.q.map((q, i) => ({ tds: Math.min(q, RIVER_MAX), h: 0.6, cl: 0.12, w: Math.min(r.n, 15) / (d * d + 3600) * RIVER_MIX[i] })));
    const g = samples.filter(x => x.tds <= CITY_WELL_MAX);
    out.river = river.length > 0;
    samples = [...scaleTo(g.length ? g : samples, river.length ? 1 - CITY_RIVER_SHARE : 1), ...scaleTo(spread(river), CITY_RIVER_SHARE)];
  }
  // Readings at real homes, from the same kind of supply, count far more than wells further away.
  const own = here ? readings.filter(r => r.km <= READING_KM && r.tds > 0) : [];
  if (own.length >= MIN_READINGS) {
    const base = total(samples) || 1, w = own.map(r => 1 / (r.km * r.km + 16)), sum = w.reduce((a, b) => a + b, 0);
    const share = own.length / (own.length + 2);          // 3 readings: 60%, 10 readings: 83%
    samples = [...scaleTo(samples, base * (1 - share)), ...own.flatMap((r, i) => [[0.8, 0.25], [1, 0.5], [1.25, 0.25]].map(([f, k]) => ({ tds: r.tds * f, h: 0.5, cl: 0.16, w: base * share * w[i] / sum * k })))];
    out.readings = own.length;
  }
  if (!samples.length) return null;

  const answered = Object.keys(YES).filter(k => answers[k] === true || answers[k] === false).length;
  if (answered) samples = samples.map(x => ({ ...x, w: x.w * fit(x, answers) }));
  samples.sort((a, b) => a.tds - b.tds);
  const sum = total(samples), at = q => {                 // weighted percentile, on a log scale between samples
    let c = 0, prev = null;
    for (const x of samples) { const m = (c + x.w / 2) / sum; if (m >= q) { if (!prev) return x.tds; const t = (q - prev.m) / (m - prev.m || 1); return Math.exp(Math.log(prev.tds) + (Math.log(x.tds) - Math.log(prev.tds)) * t); } prev = { m, tds: x.tds }; c += x.w; }
    return samples[samples.length - 1].tds;
  };
  const above = v => samples.reduce((a, x) => a + (x.tds > v ? x.w : 0), 0) / sum;
  const low = at(RANGE[0]), mid = at(0.5), high = at(RANGE[1]);
  const hard = samples.reduce((a, x) => a + x.w * Math.log(x.tds * x.h), 0) / sum;
  const wide = high / low;
  return Object.assign(out, {
    low, mid, high, answered,
    hardness: Math.exp(hard),
    over2000: above(2000), over3000: above(3000),
    // How much to trust it: our own readings, or wells close by that agree with each other
    confidence: !here ? 'low' : out.readings >= 5 ? 'high' : city && !out.readings ? 'low' : !out.readings && (out.wells < 8 || out.nearest_km > 25 || approx || wide > 4.5) ? 'low' : 'medium',
  });
}

// How a technician's reading compares with what we expect there: 'normal', 'high' or 'low' (then it is worth measuring again)
function check(tds, est) {
  if (!est || !tds) return 'normal';
  return tds > Math.max(est.high * 2, est.mid * 3, 600) ? 'high' : tds < Math.min(est.low / 2.5, est.mid / 4) ? 'low' : 'normal';
}

const nearest = (lat, lng, n) => nearWells(lat, lng).slice(0, n).map(({ w, d }) => ({ km: Math.round(d * 10) / 10, tds: w.tds, year: w.y, lat: w.la, lng: w.lo }));

module.exports = { estimate, nearest, pinPlace, pinGuess, check, km, info: () => { const d = data(); return { wells: d.wells.length, pincodes: d.pins.size, years: d.years, built: d.built, source: d.source }; }, MIN_READINGS, READING_KM, _data: data };
