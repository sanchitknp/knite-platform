#!/usr/bin/env node
// ============================================================
// Builds src/data/water-data.json.gz, the data behind the TDS estimate (src/services/waterModel.js).
//
//   node scripts/build-water-data.js <folder with the three source files>
//
// Source files (all free to reuse with credit):
//   groundwater.tsv.gz  Lab results for groundwater wells, Central Ground Water Board (CGWB), 2000 to 2023
//                       https://nwdp.nwic.gov.in/dataset/ground-water-quality-manual-chemical-parameters-cgwb-f-gfg
//                       columns: station state district block village lat lng taken ec tds hardness fluoride iron nitrate chloride
//   rivers.txt          River and lake readings, Central Water Commission and CPCB, 2005 to 2025, summarised per
//                       1-degree square as  lat_lng:p25/p50/p75nSTATIONS  (TDS in ppm)
//                       https://nwdp.nwic.gov.in/dataset/surface-water-quality-manual-physical-parameters-cpcb (and the CWC one)
//   offices.json.gz     India Post's list of post offices with coordinates (data.gov.in), from the npm package india-pincode
//
// Run it again when CGWB publishes newer results.
// ============================================================
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/build-water-data.js <source folder>'); process.exit(1); }
const read = f => zlib.gunzipSync(fs.readFileSync(path.join(dir, f))).toString('utf8');
const med = a => { const s = [...a].sort((x, y) => x - y), i = (s.length - 1) / 2; return (s[Math.floor(i)] + s[Math.ceil(i)]) / 2; };
const km = (a, b, c, d) => 6371 * Math.hypot((d - b) * Math.PI / 180 * Math.cos((a + c) / 2 * Math.PI / 180), (c - a) * Math.PI / 180);
const inIndia = (la, lo) => la >= 6 && la <= 37.5 && lo >= 68 && lo <= 97.5;
const EC_TO_TDS = 0.65;      // median of the 23,000 results where the lab measured both
const count = {};
const drop = (why, n = 1) => { count[why] = (count[why] || 0) + n; };

// ── Wells: one row per well, from its latest 8 years of results ──
const lines = read('groundwater.tsv.gz').split('\n'), head = lines.shift().split('\t'), col = Object.fromEntries(head.map((h, i) => [h, i]));
const byWell = new Map();
for (const line of lines) {
  const r = line.split('\t'), la = +r[col.lat], lo = +r[col.lng], ec = +r[col.ec], lab = +r[col.tds], y = +(r[col.taken] || '').slice(6, 10);
  if (!r[col.lat] || !inIndia(la, lo)) { drop('results: no usable location'); continue; }
  if (!(y >= 2000 && y <= 2030)) { drop('results: no date'); continue; }
  // The conductivity reading is the measurement; the lab TDS column has many typing errors, so it is used only when EC is missing.
  const tds = ec >= 30 && ec <= 60000 ? ec * EC_TO_TDS : !(ec > 0) && lab >= 20 && lab <= 40000 ? lab : null;
  if (tds === null) { drop('results: no usable EC or TDS'); continue; }
  const k = la.toFixed(4) + ',' + lo.toFixed(4);
  if (!byWell.has(k)) byWell.set(k, { la, lo, state: r[col.state], dist: r[col.district], rows: [] });
  byWell.get(k).rows.push({ y, tds, h: +r[col.hardness], cl: +r[col.chloride] });
}
let wells = [];
for (const w of byWell.values()) {
  const last = Math.max(...w.rows.map(r => r.y));
  if (last < 2010) { drop('wells: not tested since 2010'); continue; }
  const rows = w.rows.filter(r => r.y >= last - 7), tds = med(rows.map(r => r.tds));
  // Hardness and chloride as a share of TDS, so they move together with it. Typical shares where the lab gave none.
  const hs = rows.filter(r => r.h > 0 && r.h < r.tds * 1.6).map(r => r.h / r.tds), cs = rows.filter(r => r.cl > 0 && r.cl < r.tds).map(r => r.cl / r.tds);
  wells.push({ la: w.la, lo: w.lo, tds, h: hs.length ? med(hs) : null, cl: cs.length ? med(cs) : null, y: last, n: rows.length, state: w.state, dist: w.dist });
}
const hMed = med(wells.filter(w => w.h).map(w => w.h)), cMed = med(wells.filter(w => w.cl).map(w => w.cl));
wells.forEach(w => { w.h = w.h || hMed; w.cl = w.cl || cMed; });
// A well more than 150 km from the middle of its own district has a mistyped location.
const byDist = {};
wells.forEach(w => (byDist[w.state + '|' + w.dist] = byDist[w.state + '|' + w.dist] || []).push(w));
for (const ws of Object.values(byDist)) if (ws.length >= 4) {
  const la = med(ws.map(w => w.la)), lo = med(ws.map(w => w.lo));
  ws.forEach(w => { if (km(w.la, w.lo, la, lo) > 150) w.bad = true; });
}
drop('wells: location does not match the district', wells.filter(w => w.bad).length);
wells = wells.filter(w => !w.bad);

// ── Pincodes ──
// India Post gives a location for every post office, but many village offices are typed in wrongly, some by hundreds of
// kilometres. So for each pincode: group its offices into clusters, trust the main offices more than village ones, count
// offices far outside their own district for little, and prefer the cluster that lies near the neighbouring pincodes.
// Checked against 360 pincodes with known Google locations: typically 1 km off, 90% within 5 km.
const S = s => String(s || '').toUpperCase().replace(/&/g, 'AND').replace(/[^A-Z]/g, '');
const offices = JSON.parse(read('offices.json.gz')), byPin = {};
for (const o of offices) {
  if (!/^[1-9]\d{5}$/.test(o.p)) continue;
  const list = byPin[o.p] = byPin[o.p] || [];
  if (o.a && o.n && inIndia(+o.a, +o.n)) list.push({ la: +o.a, lo: +o.n, type: o.t, dist: S(o.i) });
}
const areas = {};   // where each district is, from the wells
wells.forEach(w => (areas[S(w.dist)] = areas[S(w.dist)] || []).push([w.la, w.lo]));
for (const [k, v] of Object.entries(areas)) {
  if (v.length < 5) { delete areas[k]; continue; }
  const m = [med(v.map(q => q[0])), med(v.map(q => q[1]))], d = v.map(q => km(...q, ...m)).sort((a, b) => a - b);
  areas[k] = { m, reach: d[Math.floor(d.length * 0.9)] * 1.5 + 15 };
}
const wmed = l => { const q = [...l].sort((a, b) => a[0] - b[0]), t = q.reduce((a, x) => a + x[1], 0); let c = 0; for (const [v, w] of q) { c += w; if (c >= t / 2) return v; } };
function clusters(list) {
  const pts = list.map(o => { const a = areas[o.dist]; return { ...o, w: ({ PO: 3, HO: 4 }[o.type] || 1) * (a && km(o.la, o.lo, ...a.m) > a.reach ? 0.15 : 1) }; });
  let left = pts; const out = [];
  while (left.length && out.length < 12) {
    let best = null, top = -1;
    for (const o of left) { const n = left.reduce((a, x) => a + (km(o.la, o.lo, x.la, x.lo) <= 8 ? x.w : 0), 0) + o.w / 1000; if (n > top) { top = n; best = o; } }
    const g = left.filter(x => km(best.la, best.lo, x.la, x.lo) <= 8);
    out.push({ la: wmed(g.map(x => [x.la, x.w])), lo: wmed(g.map(x => [x.lo, x.w])), n: g.reduce((a, x) => a + x.w, 0) });
    left = left.filter(x => !g.includes(x));
  }
  return out.sort((a, b) => b.n - a.n);
}
const codes = Object.keys(byPin).sort(), C = {}, by3 = {};
let at = {}, around = {};
for (const c of codes) { C[c] = clusters(byPin[c]); if (C[c].length) at[c] = C[c][0]; (by3[c.slice(0, 3)] = by3[c.slice(0, 3)] || []).push(c); }
for (let round = 0; round < 3; round++) {
  const next = {}; around = {};
  for (const c of codes) {
    const g = by3[c.slice(0, 3)].filter(q => q !== c && at[q]).sort((a, b) => Math.abs(a - c) - Math.abs(b - c)).slice(0, 8);
    if (g.length < 4) { if (C[c].length) next[c] = C[c][0]; continue; }
    const m = [med(g.map(q => at[q].la)), med(g.map(q => at[q].lo))], typ = med(g.map(q => km(at[q].la, at[q].lo, ...m)));
    around[c] = { m, typ };
    const fit = x => x.n / (1 + (km(x.la, x.lo, ...m) / (1.5 * typ + 4)) ** 2);
    if (C[c].length) next[c] = C[c].reduce((a, x) => fit(x) > fit(a) ? x : a);
  }
  at = next;
}
const P = {};
let approx = 0, none = 0;
for (const c of codes) {
  const n = around[c];
  let q = at[c] ? [at[c].la, at[c].lo, 0] : null;
  if (n && (!q || km(q[0], q[1], ...n.m) > Math.max(20, 6 * n.typ))) q = n.typ <= 40 ? [...n.m, 1] : q && [q[0], q[1], 1];   // nothing believable: the middle of its neighbours
  if (!q) { none++; continue; }
  approx += q[2]; P[c] = [Math.round(q[0] * 1000), Math.round(q[1] * 1000), q[2]];
}

// ── Rivers ──
const rivers = fs.readFileSync(path.join(dir, 'rivers.txt'), 'utf8').trim().split(/\s+/).map(x => {
  const m = x.match(/^(\d+)_(\d+):(\d+)\/(\d+)\/(\d+)n(\d+)$/); if (!m) throw new Error('bad river cell ' + x);
  return m.slice(1).map(Number);
});

const out = {
  v: 1, built: new Date().toISOString().slice(0, 10), ecToTds: EC_TO_TDS,
  source: 'Central Ground Water Board, Central Water Commission and CPCB, via the National Water Data Portal (nwdp.nwic.gov.in). Pincode locations: India Post.',
  // lat*1000, lng*1000, TDS ppm, hardness % of TDS, chloride % of TDS, year of the latest test, tests used
  wells: wells.map(w => [Math.round(w.la * 1000), Math.round(w.lo * 1000), Math.round(w.tds), Math.round(w.h * 100), Math.round(w.cl * 100), w.y, w.n]),
  rivers, pins: Object.entries(P).map(([k, v]) => [+k, ...v]),
};
const file = path.join(__dirname, '..', 'src', 'data', 'water-data.json.gz');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(out), { level: 9 }));
console.log('Left out:', count);
console.log(`Wells ${out.wells.length} (tested ${Math.min(...wells.map(w => w.y))} to ${Math.max(...wells.map(w => w.y))}, ${wells.filter(w => w.y >= 2018).length} since 2018), river squares ${rivers.length}, pincodes ${out.pins.length} (${approx} approximate, ${none} without a location)`);
console.log('Hardness share', hMed.toFixed(2), 'chloride share', cMed.toFixed(2), '| file', Math.round(fs.statSync(file).size / 1024), 'KB');
