// Checks a "Sign in with Google" ID token: Google's signature, that it was issued for this website, and that it has not expired.
// Only the public client ID is used, so there is no secret to keep.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// Public by design (it appears on the sign-in page). Google Cloud project knite-prod-c05f94, client "knite.in website sign-in".
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '428370317302-bmjmm3q9vtrho9avr24qsq6drf08q37k.apps.googleusercontent.com';
const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
let cache = { keys: {}, until: 0 };

async function googleKey(kid) {
  if (Date.now() > cache.until || !cache.keys[kid]) {
    if (cache.keys[kid] === undefined && Date.now() < (cache.retry || 0)) return null;   // unknown key: ask Google at most once a minute
    const r = await fetch(CERTS_URL, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('Google keys: HTTP ' + r.status);
    const age = Number((/max-age=(\d+)/.exec(r.headers.get('cache-control') || '') || [])[1] || 3600);
    const keys = {};
    for (const k of (await r.json()).keys) keys[k.kid] = crypto.createPublicKey({ key: k, format: 'jwk' });
    cache = { keys, until: Date.now() + age * 1000, retry: Date.now() + 60000 };
  }
  return cache.keys[kid] || null;
}

/** Returns the Google profile, or null when the token is not valid for this website. */
async function verifyGoogleToken(token) {
  if (!CLIENT_ID) throw new Error('GOOGLE_CLIENT_ID is not set');
  const head = jwt.decode(String(token || ''), { complete: true })?.header;
  if (!head || head.alg !== 'RS256' || typeof head.kid !== 'string') return null;
  const key = await googleKey(head.kid);
  if (!key) return null;
  try {
    const p = jwt.verify(token, key, { algorithms: ['RS256'], audience: CLIENT_ID, issuer: ['https://accounts.google.com', 'accounts.google.com'], clockTolerance: 30 });
    if (!p.sub || !p.email || p.email_verified !== true) return null;
    const email = p.email.toLowerCase();
    return { sub: String(p.sub), email, name: String(p.name || '').trim().slice(0, 120), picture: /^https:\/\/[^\s"'<>]+$/.test(p.picture || '') ? p.picture.slice(0, 500) : null,
      ownsEmail: email.endsWith('@gmail.com') || !!p.hd };   // Google vouches for the mailbox itself only in these cases
  } catch { return null; }
}

module.exports = { verifyGoogleToken, CLIENT_ID };
