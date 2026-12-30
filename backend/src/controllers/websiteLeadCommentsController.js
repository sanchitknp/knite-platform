// Team comments on Website Leads (Admin > Website Leads).
// Only the person who wrote a comment can change or delete it. Deleting a lead deletes its comments.
const db = require('../db');

const MAX = 1000;
const FIELDS = 'id, comment, author, created_at, edited_at';
const who = (req) => req.adminUser?.username || 'admin';
const okId = (id) => /^\d{1,15}$/.test(id);

// Runs after website_leads has been created in server.js
async function ensureSchema() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS website_lead_comments (
      id         BIGSERIAL PRIMARY KEY,
      lead_id    BIGINT NOT NULL REFERENCES website_leads(id) ON DELETE CASCADE,
      comment    TEXT NOT NULL,
      author     TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      edited_at  TIMESTAMPTZ
    )`);
  await db.query('CREATE INDEX IF NOT EXISTS website_lead_comments_lead_idx ON website_lead_comments (lead_id, id)');
}

// Adds `comments` (oldest first) to each lead
async function attach(leads) {
  if (!leads.length) return leads;
  const { rows } = await db.query(`SELECT lead_id, ${FIELDS} FROM website_lead_comments WHERE lead_id = ANY($1::bigint[]) ORDER BY id`, [leads.map((l) => l.id)]);
  const by = {};
  for (const { lead_id, ...c } of rows) (by[lead_id] = by[lead_id] || []).push(c);
  return leads.map((l) => ({ ...l, comments: by[l.id] || [] }));
}

function read(req, res) {
  const text = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
  if (!okId(req.params.id)) res.status(404).json({ error: 'Not found' });
  else if (!text) res.status(400).json({ error: 'Write a comment first' });
  else if (text.length > MAX) res.status(400).json({ error: `Keep the comment under ${MAX} characters` });
  else return text;
}

// POST /api/admin/website-leads/:id/comments  { comment }
async function add(req, res) {
  const text = read(req, res);
  if (!text) return;
  const { rows } = await db.query(
    `INSERT INTO website_lead_comments (lead_id, comment, author) SELECT id, $2, $3 FROM website_leads WHERE id = $1 RETURNING ${FIELDS}`,
    [req.params.id, text, who(req)]);
  if (!rows[0]) return res.status(404).json({ error: 'This lead no longer exists' });
  res.status(201).json(rows[0]);
}

// PATCH /api/admin/website-lead-comments/:id  { comment }
async function edit(req, res) {
  const text = read(req, res);
  if (!text) return;
  const { rows } = await db.query(
    `UPDATE website_lead_comments SET comment = $2, edited_at = now() WHERE id = $1 AND author = $3 RETURNING ${FIELDS}`,
    [req.params.id, text, who(req)]);
  if (!rows[0]) return res.status(403).json({ error: 'Only the person who wrote it can change it' });
  res.json(rows[0]);
}

// DELETE /api/admin/website-lead-comments/:id
async function remove(req, res) {
  const r = okId(req.params.id) && await db.query('DELETE FROM website_lead_comments WHERE id = $1 AND author = $2', [req.params.id, who(req)]);
  if (!r || !r.rowCount) return res.status(403).json({ error: 'Only the person who wrote it can delete it' });
  res.json({ ok: true });
}

module.exports = { ensureSchema, attach, add, edit, remove };
