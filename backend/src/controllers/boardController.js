// ============================================================
// Knite — Team Board (internal Jira-style task board)
//   Admin only (behind requireAdmin):
//     GET/POST           /api/admin/board/tasks
//     PATCH/DELETE       /api/admin/board/tasks/:id
//     GET/POST           /api/admin/board/tasks/:id/comments
// ============================================================
const db = require('../db');

const clean = (v) => (typeof v === 'string' ? v.trim() : v) || null;
const MEMBERS = ['Anmol', 'Sanchit'];
const STATUSES = ['todo', 'in_progress', 'review', 'done'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const normMember = (v) => { const o = clean(v); return MEMBERS.find((m) => m.toLowerCase() === String(o).toLowerCase()) || null; };
const normStatus = (v) => (STATUSES.includes(v) ? v : null);
const normPriority = (v) => (PRIORITIES.includes(v) ? v : null);

async function listTasks(req, res) {
  const conds = [], params = [];
  if (req.query.assignee === 'unassigned') {
    conds.push(`assignee IS NULL`);
  } else {
    const a = normMember(req.query.assignee);
    if (a) { params.push(a); conds.push(`assignee = $${params.length}`); }
  }
  const st = normStatus(req.query.status);
  if (st) { params.push(st); conds.push(`status = $${params.length}`); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const r = await db.query(
    `SELECT t.*, (SELECT COUNT(*)::int FROM board_comments c WHERE c.task_id = t.id) AS comment_count
       FROM board_tasks t ${where} ORDER BY t.updated_at DESC`,
    params
  );
  res.json(r.rows);
}

async function createTask(req, res) {
  const b = req.body || {};
  const title = clean(b.title);
  if (!title) return res.status(400).json({ error: 'Title is required' });
  const r = await db.query(
    `INSERT INTO board_tasks (key, title, description, status, priority, assignee, created_by)
     VALUES ('TASK-' || nextval('board_task_seq'), $1,$2,$3,$4,$5,$6)
     RETURNING *`,
    [title, clean(b.description), normStatus(b.status) || 'todo', normPriority(b.priority) || 'medium',
     normMember(b.assignee), req.adminUser?.username || 'admin']
  );
  console.log(`[BOARD] created ${r.rows[0].key} "${title}" assignee=${normMember(b.assignee) || '-'} by ${req.adminUser?.username || 'admin'}`);
  res.json({ ok: true, task: r.rows[0] });
}

async function updateTask(req, res) {
  const b = req.body || {};
  const sets = [], params = [];
  const add = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
  if (b.title !== undefined) { const t = clean(b.title); if (t) add('title', t); }
  if (b.description !== undefined) add('description', b.description === null ? null : String(b.description).slice(0, 5000));
  if (b.status !== undefined && normStatus(b.status)) add('status', b.status);
  if (b.priority !== undefined && normPriority(b.priority)) add('priority', b.priority);
  if (b.assignee !== undefined) {
    const a = (b.assignee === '' || b.assignee === null || b.assignee === 'Unassigned') ? null : normMember(b.assignee);
    add('assignee', a);
  }
  if (!sets.length) return res.json({ ok: true });
  sets.push('updated_at = now()');
  params.push(req.params.id);
  await db.query(`UPDATE board_tasks SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
  res.json({ ok: true });
}

async function deleteTask(req, res) {
  await db.query(`DELETE FROM board_tasks WHERE id = $1`, [req.params.id]); // comments cascade
  res.json({ ok: true });
}

async function listComments(req, res) {
  const r = await db.query(
    `SELECT id, author, body, created_at FROM board_comments WHERE task_id = $1 ORDER BY created_at ASC`,
    [req.params.id]
  );
  res.json(r.rows);
}

async function addComment(req, res) {
  const body = clean((req.body || {}).body);
  if (!body) return res.status(400).json({ error: 'Comment cannot be empty' });
  const r = await db.query(
    `INSERT INTO board_comments (task_id, author, body) VALUES ($1,$2,$3)
     RETURNING id, author, body, created_at`,
    [req.params.id, req.adminUser?.username || 'admin', body.slice(0, 5000)]
  );
  await db.query(`UPDATE board_tasks SET updated_at = now() WHERE id = $1`, [req.params.id]);
  res.json({ ok: true, comment: r.rows[0] });
}

module.exports = { listTasks, createTask, updateTask, deleteTask, listComments, addComment };
