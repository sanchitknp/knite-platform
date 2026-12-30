// Team comments on Website Leads and Unfinished Checkouts (Admin).
// Each list has its own comments table: website_lead_comments, checkout_lead_comments.
// Only the person who wrote a comment can change or delete it. Deleting a lead deletes its comments.
const db = require('../db');

const MAX = 1000;
const FIELDS = 'id, comment, author, created_at, edited_at';
const who = (req) => req.adminUser?.username || 'admin';
const okId = (id) => /^\d{1,15}$/.test(id);

// leads: website_leads or checkout_leads. Never pass anything typed by a user.
module.exports = function leadComments(leads) {
  const table = leads.replace(/s$/, '_comments');

  // Runs after the leads table has been created
  async function ensureSchema() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS ${table} (
        id         BIGSERIAL PRIMARY KEY,
        lead_id    BIGINT NOT NULL REFERENCES ${leads}(id) ON DELETE CASCADE,
        comment    TEXT NOT NULL,
        author     TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        edited_at  TIMESTAMPTZ
      )`);
    await db.query(`CREATE INDEX IF NOT EXISTS ${table}_lead_idx ON ${table} (lead_id, id)`);
  }

  // Adds `comments` (oldest first) to each lead
  async function attach(list) {
    if (!list.length) return list;
    const { rows } = await db.query(`SELECT lead_id, ${FIELDS} FROM ${table} WHERE lead_id = ANY($1::bigint[]) ORDER BY id`, [list.map((l) => l.id)]);
    const by = {};
    for (const { lead_id, ...c } of rows) (by[lead_id] = by[lead_id] || []).push(c);
    return list.map((l) => ({ ...l, comments: by[l.id] || [] }));
  }

  function read(req, res) {
    const text = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
    if (!okId(req.params.id)) res.status(404).json({ error: 'Not found' });
    else if (!text) res.status(400).json({ error: 'Write a comment first' });
    else if (text.length > MAX) res.status(400).json({ error: `Keep the comment under ${MAX} characters` });
    else return text;
  }

  // POST /api/admin/{website,checkout}-leads/:id/comments  { comment }
  async function add(req, res) {
    const text = read(req, res);
    if (!text) return;
    const { rows } = await db.query(
      `INSERT INTO ${table} (lead_id, comment, author) SELECT id, $2, $3 FROM ${leads} WHERE id = $1 RETURNING ${FIELDS}`,
      [req.params.id, text, who(req)]);
    if (!rows[0]) return res.status(404).json({ error: 'This lead no longer exists' });
    res.status(201).json(rows[0]);
  }

  // PATCH /api/admin/{website,checkout}-lead-comments/:id  { comment }
  async function edit(req, res) {
    const text = read(req, res);
    if (!text) return;
    const { rows } = await db.query(
      `UPDATE ${table} SET comment = $2, edited_at = now() WHERE id = $1 AND author = $3 RETURNING ${FIELDS}`,
      [req.params.id, text, who(req)]);
    if (!rows[0]) return res.status(403).json({ error: 'Only the person who wrote it can change it' });
    res.json(rows[0]);
  }

  // DELETE /api/admin/{website,checkout}-lead-comments/:id
  async function remove(req, res) {
    const r = okId(req.params.id) && await db.query(`DELETE FROM ${table} WHERE id = $1 AND author = $2`, [req.params.id, who(req)]);
    if (!r || !r.rowCount) return res.status(403).json({ error: 'Only the person who wrote it can delete it' });
    res.json({ ok: true });
  }

  return { ensureSchema, attach, add, edit, remove };
};
