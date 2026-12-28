// Admin auth middleware: verify JWT from the `admin_token` httpOnly cookie.
// Routes under /api/admin/* (except /api/admin/login and /api/admin/me) are
// wrapped with this middleware in server.js.

const jwt = require('jsonwebtoken');

const db = require('../db');

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');   // the fallback below is public
}
const JWT_SECRET = process.env.JWT_SECRET || 'knite-dev-secret-change-in-prod';
const COOKIE_NAME = 'admin_token';

// Marks a phone or computer that has been used to sign in here, so its visits stay out of Admin > Website Clicks
// even after signing out. It holds no login and no personal data, and gives no access to anything.
const TEAM_COOKIE = 'kn_team';
function markTeamDevice(res) {
  res.cookie(TEAM_COOKIE, '1', { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 400 * 24 * 3600 * 1000, path: '/' });
}

function signAdminToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

async function adminAuth(req, res, next) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) {
    return res.status(401).json({ error: 'unauthenticated' });
  }
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch (err) {
    return res.status(401).json({ error: 'invalid_token' });
  }
  // A deactivated admin loses access at once, not when the 7-day token expires.
  const { rows } = await db.query(`SELECT id, username FROM admin_users WHERE id = $1 AND is_active = true`, [payload.id]);
  if (!rows.length) return res.status(401).json({ error: 'user_inactive_or_missing' });
  req.adminUser = { id: rows[0].id, username: rows[0].username };
  next();
}

module.exports = { adminAuth, signAdminToken, markTeamDevice, COOKIE_NAME, TEAM_COOKIE, JWT_SECRET };
