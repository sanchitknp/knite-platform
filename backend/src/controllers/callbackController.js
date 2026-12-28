// Call-back requests: the number a visitor can leave after answering "What's stopping you from buying today?" on a product page.
// Saved in website_leads with source 'callback' and shown in Admin > Website Leads.
const db = require('../db');
const wa = require('../services/whatsappService');
const { normalizePhone } = require('./shopAuthController');
const { visitId } = require('./insightsController');
const { isTest } = require('./checkoutLeadsController');

const KEEP_DAYS = 180;
const REASON = { price: 'Price', installation: 'Installation cost', warranty: 'Coverage or service', trust: 'Not sure about the brand', comparing: 'Comparing others', looking: 'Just looking' };

// Runs after website_leads has been created in server.js
async function ensureSchema() {
  await db.query('ALTER TABLE website_leads ADD COLUMN IF NOT EXISTS visit TEXT, ADD COLUMN IF NOT EXISTS test BOOLEAN NOT NULL DEFAULT false');
  const tidy = () => db.query(`DELETE FROM website_leads WHERE source = 'callback' AND created_at < now() - interval '${KEEP_DAYS} days'`).catch((e) => console.error('[CALLBACK] tidy:', e.message));
  await tidy();
  setInterval(tidy, 24 * 3600 * 1000).unref();
}

// ── POST /api/website/callback  { phone, answer, product, visit, test } ──
async function request(req, res) {
  const b = req.body || {};
  const phone = normalizePhone(b.phone);
  if (!phone) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number' });
  try {
    const { rows } = await db.query('SELECT name FROM products WHERE slug = $1 AND is_active', [String(b.product || '').slice(0, 80)]);
    const reason = Object.hasOwn(REASON, b.answer) ? REASON[b.answer] : null, product = rows[0]?.name, test = isTest('', b.test);
    const message = [reason && `What’s stopping them: ${reason}.`, product && `Was looking at: ${product}.`].filter(Boolean).join(' ') || 'Asked for a call back.';
    // The same number asking again before we have called is still one call
    const again = await db.query(
      `UPDATE website_leads SET message = $2, visit = COALESCE($3, visit), test = $4
        WHERE id = (SELECT id FROM website_leads WHERE phone = $1 AND source = 'callback' AND status = 'new' AND created_at > now() - interval '24 hours' ORDER BY id DESC LIMIT 1)`,
      [phone, message, visitId(b.visit), test]);
    if (!again.rowCount) {
      await db.query(`INSERT INTO website_leads (name, phone, enquiry_type, message, source, visit, test) VALUES ('No name given', $1, 'Call back', $2, 'callback', $3, $4)`, [phone, message, visitId(b.visit), test]);
      Promise.resolve(wa.sendText(process.env.ADMIN_NOTIFY_PHONE || '919196068335',
        `📞 *${test ? 'TEST: ' : ''}Call back requested* — +91${phone}\n${message}\n\nAdmin: https://knite.in/admin.html#website-leads`, { line: 'service' }))
        .catch((e) => console.error('[CALLBACK] alert:', e.message));
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('[CALLBACK] request:', e.message);      // say so: they would otherwise wait for a call that never comes
    res.status(500).json({ error: 'Could not send. Please call us on +91 91960 68335.' });
  }
}

module.exports = { ensureSchema, request };
