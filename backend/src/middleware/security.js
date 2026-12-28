// Shared request hardening: response headers, rate limits, webhook signatures.
const crypto = require('crypto');

function securityHeaders(req, res, next) {
  res.set('Strict-Transport-Security', 'max-age=31536000');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'strict-origin');   // order links hold a private key, so not even our own next page is told the full address
  if (/^\/(admin|admin-login|simulator)(\.html)?$/.test(req.path) || req.path.startsWith('/api/')) {
    res.set('X-Robots-Tag', 'noindex');
  }
  if (/^\/admin(-login)?(\.html)?$/.test(req.path)) res.set('Cache-Control', 'no-store');
  next();
}

// In-memory sliding window (one backend process). Limits are generous because
// Indian mobile networks put many customers behind one IP address.
function rateLimit({ max, minutes, key = (req) => req.ip, onlyFailures = false }) {
  const hits = new Map();
  const windowMs = minutes * 60 * 1000;
  setInterval(() => {
    const cut = Date.now() - windowMs;
    for (const [k, t] of hits) if (t[t.length - 1] < cut) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const k = key(req);
    const now = Date.now();
    const recent = (hits.get(k) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      res.set('Retry-After', String(minutes * 60));
      return res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });
    }
    if (onlyFailures) {
      res.on('finish', () => {
        if (res.statusCode === 401) hits.set(k, [...(hits.get(k) || []).filter((t) => Date.now() - t < windowMs), Date.now()]);
      });
    } else {
      recent.push(now);
      hits.set(k, recent);
    }
    next();
  };
}

// Meta signs every webhook with the app secret. When WHATSAPP_APP_SECRET is set
// the signature is required. Until then, only events addressed to one of our own
// phone_number_ids are accepted, which stops casual forgeries but not a
// determined one: set the secret.
function verifyMetaWebhook(ownPhoneIds) {
  if (!process.env.WHATSAPP_APP_SECRET) {
    console.warn('[SECURITY] WHATSAPP_APP_SECRET is not set: WhatsApp webhook signatures are NOT verified');
  }
  return (req, res, next) => {
    const secret = process.env.WHATSAPP_APP_SECRET;
    if (secret) {
      const expected = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody || '').digest('hex'));
      const given = Buffer.from(String(req.headers['x-hub-signature-256'] || ''));
      if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return res.sendStatus(403);
      return next();
    }
    const id = req.body?.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id;
    if (!id || !ownPhoneIds.filter(Boolean).map(String).includes(String(id))) return res.sendStatus(403);
    next();
  };
}

module.exports = { securityHeaders, rateLimit, verifyMetaWebhook };
