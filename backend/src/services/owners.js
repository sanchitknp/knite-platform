// ─────────────────────────────────────────────────────────────
// Who looks after each website lead, unfinished checkout, installation and support ticket.
// New ones go to Anmol and Sanchit one by one (one shared turn for all four lists). An admin can change the owner.
// Every new one and everything that happens to it is emailed to the alerts mailbox and to its owner, not to the other owner.
//
// Env var: OWNER_EMAILS   Anmol:<address>,Sanchit:<address>     (without it, only the alerts mailbox gets the emails)
// ─────────────────────────────────────────────────────────────
const db = require('../db');
const { ownerAlert, alertEmail, oneLine, ADDRESS } = require('./ownerAlert');

const OWNERS = ['Anmol', 'Sanchit'];
const normOwner = (v) => OWNERS.find((o) => o.toLowerCase() === String(v ?? '').trim().toLowerCase()) || null;

// Whose turn it is. A database sequence, so it is safe with many visitors at once and goes on after a restart.
async function nextOwner() {
  try { return OWNERS[Number((await db.query(`SELECT nextval('owner_rr_seq') AS n`)).rows[0].n) % OWNERS.length]; }
  catch (e) { console.error('[OWNER_RR]', e.message); return OWNERS[Math.floor(Math.random() * OWNERS.length)]; }
}

function addressOf(owner) {
  for (const pair of String(process.env.OWNER_EMAILS || '').split(',')) {
    const [name, mail] = pair.split(':').map((s) => s.trim());
    if (owner && normOwner(name) === owner && ADDRESS.test(mail || '')) return mail;
  }
  return null;
}
// For ownerAlert: these owners get the email, the other owners do not
const mailTo = (...owners) => ({ add: owners.map(addressOf).filter(Boolean), skip: OWNERS.filter((o) => !owners.includes(o)).map(addressOf).filter(Boolean) });

const rupees = (n) => '₹' + Number(n).toLocaleString('en-IN');
const say = (s) => String(s).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const TYPES = {
  installation: { path: 'installations', label: (x) => `Installation ${x.ref}`, tab: 'installations',
    sql: `SELECT i.*, a.tech_name AS assigned_tech_name, a.tech_phone AS assigned_tech_phone FROM installation_requests i
            LEFT JOIN LATERAL (SELECT tech_name, tech_phone FROM installation_assignments WHERE installation_id = i.id ORDER BY assigned_at DESC LIMIT 1) a ON true WHERE i.id::text = $1` },
  ticket:   { path: 'tickets', label: (x) => `Support ticket ${x.ref}`, tab: 'tickets', sql: 'SELECT * FROM support_tickets WHERE id::text = $1' },
  website:  { path: 'website-leads', label: (x) => `Website lead ${x.id}`, tab: 'website-leads', sql: 'SELECT * FROM website_leads WHERE id::text = $1' },
  checkout: { path: 'checkout-leads', label: (x) => `Unfinished checkout ${x.id}`, tab: 'checkout-leads', sql: 'SELECT * FROM checkout_leads WHERE id::text = $1' },
};
const load = async (type, id) => (await db.query(TYPES[type].sql, [String(id)])).rows[0] || null;
const testMark = (x) => (x.test || /^\s*test\b/i.test(x.name || '') ? 'TEST: ' : '');
const footer = (type) => `\nAdmin: https://knite.in/admin.html#${TYPES[type].tab}`;
const who = (x) => `${oneLine(x.name)} · +91${String(x.phone || '').replace(/\D/g, '').slice(-10)}`;

/** Emails about a new lead, checkout, installation or ticket. `lines`: first the title, then the details. Returns at once and never throws. */
function alertOwned(type, x, [title, ...lines]) {
  ownerAlert([title, `For ${x.owner || 'nobody yet'}`, ...lines.filter(Boolean), footer(type)].join('\n'), mailTo(x.owner));
}

// Email only: these are many, and WhatsApp is for new things
function activityMail(type, x, lines, by, alsoTo) {
  if (!lines.length) return;
  alertEmail([`${testMark(x)}${TYPES[type].label(x)}: ${oneLine(lines[0], 90)}`, who(x), `Owner: ${x.owner || 'Nobody'}`, '', ...lines, by && `\nDone by: ${oneLine(by)}`, footer(type)]
    .filter((l) => l !== undefined && l !== null && l !== false).join('\n'), mailTo(x.owner, ...(alsoTo ? [alsoTo] : [])));
}

/** Something happened to it outside the admin, such as a payment. Returns at once and never throws. */
function activity(type, id, lines, by) {
  load(type, id).then((x) => x && activityMail(type, x, [].concat(lines), by)).catch((e) => console.error('[ACTIVITY]', type, id, e.message));
}

// ── What changed between two versions of a row, in words ──
const SHOW = {
  status: ['Status', say], owner: ['Owner'], priority: ['Priority', say], product_name: ['Product'], assigned_tech_name: ['Technician'], assigned_tech_phone: ['Technician’s number'],
  installation_charge: ['Installation charge', rupees], visit_charge: ['Visit charge', rupees], admin_notes: ['Note'], notes: ['Note'], tech_lang: ['Technician’s language'], cust_lang: ['Customer’s language'],
};
const MARK = { notified_at: 'Customer told about the technician on WhatsApp', status_asked_at: 'Customer asked for the status on WhatsApp', review_sent_at: 'Review request sent on WhatsApp', site_review_sent_at: 'knite.in review link sent on WhatsApp' };
const same = (a, b) => String(a ?? '') === String(b ?? '');
function changes(a, b) {
  const out = [];
  for (const [k, [label, f = (v) => oneLine(v, 2000)]] of Object.entries(SHOW)) {
    if (!(k in b) || same(a[k], b[k])) continue;
    const old = ['', null, undefined].includes(a[k]) || k.endsWith('notes') ? '' : ` (was ${f(a[k])})`;
    out.push(`${label}: ${['', null].includes(b[k]) ? 'removed' : f(b[k])}${old}`);
  }
  for (const [k, text] of Object.entries(MARK)) if (k in b && !same(a[k], b[k]) && b[k]) out.push(text);
  if (b.latitude && !same(a.latitude, b.latitude)) out.push('Location found on the map');
  return out;
}

// ── Which lead or ticket an admin request is about ──
const PATHS = Object.fromEntries(Object.entries(TYPES).map(([t, v]) => [v.path, t]));
const entity = (t) => (['installation', 'ticket'].includes(t) ? t : 'installation');
const one = async (sql, id) => (await db.query(sql, [String(id)])).rows[0];
async function target(req) {
  const p = req.path.split('/').filter(Boolean), b = req.body || {}, M = req.method;
  if (PATHS[p[0]] && p[1]) return { type: PATHS[p[0]], id: p[1], action: p[2] || '' };
  const c = /^(website|checkout)-lead-comments$/.exec(p[0]);
  if (c && p[1]) { const r = await one(`SELECT lead_id, comment FROM ${c[1]}_lead_comments WHERE id::text = $1`, p[1]); return r && { type: c[1], id: r.lead_id, action: 'comment', old: r.comment }; }
  if (p[0] === 'payments') {
    if (M === 'POST') return b.entity_id && { type: entity(b.entity_type), id: b.entity_id, action: 'payment' };
    const r = p[1] && await one('SELECT entity_type, entity_id, amount, reason FROM entity_payments WHERE id::text = $1', p[1]);
    return r && { type: entity(r.entity_type), id: r.entity_id, action: 'payment', old: r };
  }
  if (p[0] === 'water' && p[1] === 'readings') {
    if (M === 'POST') return b.id && { type: entity(b.type), id: b.id, action: 'water' };
    const r = p[2] && await one('SELECT entity_type, entity_id FROM water_readings WHERE id::text = $1', p[2]);
    return r && r.entity_id && { type: entity(r.entity_type), id: r.entity_id, action: 'water' };
  }
  return null;
}

// What the request did, when the row itself doesn't show it
function extra(t, req) {
  const b = req.body || {}, M = req.method, pay = (x) => `₹${String(x.amount).replace(/[^\d.,]/g, '')}${x.reason ? ' for ' + oneLine(x.reason, 300) : ''}`;
  if (t.action === 'comments') return [`New comment: ${String(b.comment || '').trim()}`];
  if (t.action === 'comment') return [M === 'DELETE' ? `Comment deleted: ${t.old}` : `Comment changed: ${String(b.comment || '').trim()}`];
  if (t.action === 'payment') return [M === 'DELETE' ? `Payment entry deleted: ${pay(t.old)}` : `Payment added: ${pay(b)}`];
  if (t.action === 'water') return [M === 'DELETE' ? 'Water reading deleted' : M === 'PATCH' ? `Water reading ${b.excluded ? 'left out of' : 'put back in'} the estimates` : `Water reading: TDS ${b.tds_in} in${b.tds_out || b.tds_out === 0 ? `, ${b.tds_out} out` : ''}`];
  if (t.action === 'review-link') return ['Review link made for the customer'];
  return [];
}

/** Express middleware for /api/admin: after a change that worked, emails what was done. Never holds up or fails the request. */
async function track(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  let t = null, before = null;
  try { t = await target(req); before = t && await load(t.type, t.id); } catch (e) { console.error('[ACTIVITY]', e.message); }
  if (before) res.on('finish', async () => {
    if (res.statusCode >= 300 || !req.adminUser) return;
    try {
      const after = await load(t.type, t.id), by = req.adminUser.username;
      if (!after) return activityMail(t.type, before, ['Deleted'], by);
      const lines = [...extra(t, req), ...changes(before, after)];
      if (t.action === 'assign' && !lines.some((l) => l.startsWith('Technician:'))) lines.unshift(`Technician chosen again: ${after.assigned_tech_name}`);
      activityMail(t.type, after, lines, by, before.owner !== after.owner && before.owner);
    } catch (e) { console.error('[ACTIVITY]', e.message); }
  });
  next();
}

module.exports = { OWNERS, normOwner, nextOwner, mailTo, alertOwned, activity, track, testMark };
