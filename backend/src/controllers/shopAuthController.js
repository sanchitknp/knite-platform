/**
 * Knite Shop — customer sign-in with Google.
 * No passwords. Cookie-based sessions, 90-day expiry.
 */
const crypto = require('crypto');
const db = require('../db');
const { verifyGoogleToken, CLIENT_ID } = require('../services/googleToken');

const SESSION_DAYS   = 90;
const COOKIE_NAME    = 'kn_shop';
const COOKIE_OPTS    = {
  httpOnly: true,
  secure: process.env.NODE_ENV !== 'development',
  sameSite: 'lax',
  maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
  path: '/',
};

// 10-digit Indian mobile number, or null
function normalizePhone(raw) {
  const d = String(raw || '').replace(/\D/g, '').replace(/^(?:0|91)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

// Columns for Google sign-in. `phone` stays reserved for numbers proven by OTP in the past; a number typed by a Google
// customer goes in `contact_phone` and is never used to decide whose order something is.
async function ensureSchema() {
  await db.query(`ALTER TABLE shop_customers ALTER COLUMN phone DROP NOT NULL`);
  await db.query(`ALTER TABLE shop_customers ADD COLUMN IF NOT EXISTS google_sub TEXT, ADD COLUMN IF NOT EXISTS picture TEXT,
                  ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(15), ADD COLUMN IF NOT EXISTS pincode VARCHAR(10)`);
  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_shop_customers_google ON shop_customers (google_sub)`);
  await db.query(`ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS access_key TEXT, ADD COLUMN IF NOT EXISTS alt_phone VARCHAR(15),
                  ADD COLUMN IF NOT EXISTS visit TEXT, ADD COLUMN IF NOT EXISTS test BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS ad_info JSONB,
                  ADD COLUMN IF NOT EXISTS stock_taken BOOLEAN NOT NULL DEFAULT false`);
}

const publicCustomer = (c) => ({
  id: c.id, name: c.name, email: c.email, phone: c.phone || c.contact_phone || null, pincode: c.pincode || null, picture: c.picture || null,
  google: !!c.google_sub, total_orders: c.total_orders, total_spent: c.total_spent, created_at: c.created_at,
});

// ─────────────────────────────────────────────────────────────
// POST /api/shop/auth/google  { credential }   (ID token from the Google button)
// Creates the customer on the first visit and starts a session.
// ─────────────────────────────────────────────────────────────
async function googleSignIn(req, res) {
  try {
    const g = await verifyGoogleToken(req.body?.credential);
    if (!g) return res.status(401).json({ error: 'Google could not confirm this sign-in. Please try again.' });

    const r = await db.query(
      `INSERT INTO shop_customers (google_sub, email, email_verified, name, picture, last_login_at)
       VALUES ($1, $2, TRUE, $3, $4, NOW())
       ON CONFLICT (google_sub) DO UPDATE
          SET email = EXCLUDED.email, picture = EXCLUDED.picture,
              name = COALESCE(NULLIF(shop_customers.name, ''), EXCLUDED.name), last_login_at = NOW(), updated_at = NOW()
       RETURNING *, (xmax = 0) AS is_new`,
      [g.sub, g.email, g.name || null, g.picture]
    );
    const c = r.rows[0];

    // Orders placed earlier without signing in, using this same Google mailbox
    if (g.ownsEmail) await db.query(`UPDATE shop_orders SET customer_id = $1 WHERE customer_id IS NULL AND customer_email = $2`, [c.id, g.email]);

    const token = generateToken();
    await db.query(
      `INSERT INTO shop_sessions (token, customer_id, expires_at, user_agent, ip_address)
       VALUES ($1, $2, NOW() + INTERVAL '${SESSION_DAYS} days', $3, $4)`,
      [token, c.id, req.headers['user-agent'] || null, (req.ip || '').slice(0, 45)]
    );
    res.cookie(COOKIE_NAME, token, COOKIE_OPTS);
    res.json({ ok: true, is_new: c.is_new, customer: publicCustomer(c) });
  } catch (err) {
    console.error('[SHOP-AUTH] googleSignIn:', err.message);
    res.status(500).json({ error: 'Sign-in is not available just now. Please try again in a minute.' });
  }
}

// ─────────────────────────────────────────────────────────────
// POST /api/shop/auth/logout
// ─────────────────────────────────────────────────────────────
async function logout(req, res) {
  try {
    const token = req.cookies?.[COOKIE_NAME];
    if (token) await db.query(`DELETE FROM shop_sessions WHERE token = $1`, [token]);
    res.clearCookie(COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[SHOP-AUTH] logout:', err);
    res.status(500).json({ error: 'Logout failed' });
  }
}

// ─────────────────────────────────────────────────────────────
// Middleware — attach req.shopCustomer if session valid.
// Use `requireShopCustomer` to gate protected endpoints.
// ─────────────────────────────────────────────────────────────
async function attachShopCustomer(req, _res, next) {
  try {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) return next();
    const r = await db.query(
      `SELECT c.* FROM shop_sessions s
       JOIN shop_customers c ON c.id = s.customer_id
       WHERE s.token = $1 AND s.expires_at > NOW()`,
      [token]
    );
    if (r.rows.length) req.shopCustomer = r.rows[0];
  } catch (err) {
    console.error('[SHOP-AUTH] attachShopCustomer:', err.message);
  }
  next();
}

function requireShopCustomer(req, res, next) {
  if (!req.shopCustomer) return res.status(401).json({ error: 'Login required' });
  next();
}

// ─────────────────────────────────────────────────────────────
// GET /api/shop/me   — current logged-in customer
// ─────────────────────────────────────────────────────────────
async function me(req, res) {
  if (!req.shopCustomer) return res.json({ logged_in: false, google_client_id: CLIENT_ID });
  res.json({ logged_in: true, customer: publicCustomer(req.shopCustomer) });
}

// ─────────────────────────────────────────────────────────────
// PATCH /api/shop/me   — update profile
// ─────────────────────────────────────────────────────────────
async function updateMe(req, res) {
  try {
    const c = req.shopCustomer;
    const b = req.body || {}, sets = [], vals = [];
    const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (b.name !== undefined) {
      const name = String(b.name || '').trim().slice(0, 120);
      if (!name) return res.status(400).json({ error: 'Please enter your name' });
      set('name', name);
    }
    if (b.phone !== undefined) {
      const phone = normalizePhone(b.phone);
      if (!phone) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number' });
      set('contact_phone', phone);
    }
    if (b.pincode !== undefined && b.pincode !== '') {
      if (!/^[1-9]\d{5}$/.test(String(b.pincode))) return res.status(400).json({ error: 'Enter a valid 6-digit pincode' });
      set('pincode', String(b.pincode));
    }
    if (b.email !== undefined && !c.google_sub) set('email', String(b.email || '').trim().toLowerCase().slice(0, 255));   // Google customers keep their Google address
    if (b.marketing_optin !== undefined) set('marketing_optin', !!b.marketing_optin);
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
    vals.push(c.id);
    await db.query(
      `UPDATE shop_customers SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length}`,
      vals
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[SHOP-AUTH] updateMe:', err);
    res.status(500).json({ error: 'Update failed' });
  }
}

// ─────────────────────────────────────────────────────────────
// GET /api/shop/my-orders/:id/invoice  — download (or generate-then-download) GST invoice
// ─────────────────────────────────────────────────────────────
async function myOrderInvoice(req, res) {
  try {
    const orderId = parseInt(req.params.id, 10);
    if (!orderId) return res.status(400).json({ error: 'Invalid order id' });

    const oR = await db.query(
      `SELECT id, order_number, status, payment_status, invoice_url, invoice_number
       FROM shop_orders
       WHERE id = $1 AND customer_id = $2 LIMIT 1`,
      [orderId, req.shopCustomer.id]
    );
    if (!oR.rows.length) return res.status(404).json({ error: 'Order not found' });
    const order = oR.rows[0];

    // Invoice only available for paid orders (or COD orders that are delivered)
    const eligible = order.payment_status === 'paid' || order.status === 'delivered';
    if (!eligible) {
      return res.status(403).json({ error: 'Invoice will be available after payment is confirmed.' });
    }

    // If already generated, return URL
    if (order.invoice_url) {
      return res.json({ ok: true, invoice_url: order.invoice_url, invoice_number: order.invoice_number });
    }

    // Generate on-demand
    const invoiceGen = require('../services/invoiceGenerator');
    const result = await invoiceGen.generateInvoiceForOrder(orderId);
    res.json({ ok: true, invoice_url: result.invoice_url, invoice_number: result.invoice_number });
  } catch (err) {
    console.error('[SHOP-AUTH] myOrderInvoice:', err);
    res.status(500).json({ error: err.message || 'Failed to generate invoice' });
  }
}

// GET /api/shop/my-orders   — order history for logged-in customer
// ─────────────────────────────────────────────────────────────
async function myOrders(req, res) {
  try {
    const r = await db.query(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.payment_method,
              o.total_amount, o.created_at, o.shipped_at, o.delivered_at,
              o.tracking_number, o.shipping_carrier,
              o.invoice_number, o.invoice_url, o.invoice_generated_at,
              (SELECT json_agg(json_build_object(
                 'name', product_name, 'qty', quantity, 'line_total', line_total
               )) FROM shop_order_items WHERE order_id = o.id) AS items
       FROM shop_orders o
       WHERE o.customer_id = $1 OR (o.customer_phone = $2 AND o.customer_id IS NULL)
       ORDER BY o.created_at DESC
       LIMIT 100`,
      [req.shopCustomer.id, req.shopCustomer.phone]
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[SHOP-AUTH] myOrders:', err);
    res.status(500).json({ error: 'Failed to load orders' });
  }
}

// ─────────────────────────────────────────────────────────────
// GET / POST / DELETE  /api/shop/my-addresses
// ─────────────────────────────────────────────────────────────
async function listAddresses(req, res) {
  const r = await db.query(
    `SELECT * FROM shop_customer_addresses WHERE customer_id = $1 ORDER BY is_default DESC, id DESC`,
    [req.shopCustomer.id]
  );
  res.json(r.rows);
}

async function addAddress(req, res) {
  try {
    const a = req.body;
    if (!a.line1 || !a.city || !a.state || !a.pincode) {
      return res.status(400).json({ error: 'line1, city, state, pincode required' });
    }
    if (!normalizePhone(a.phone) && !req.shopCustomer.phone && !req.shopCustomer.contact_phone) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number' });
    if (a.is_default) {
      await db.query(`UPDATE shop_customer_addresses SET is_default = FALSE WHERE customer_id = $1`, [req.shopCustomer.id]);
    }
    const r = await db.query(
      `INSERT INTO shop_customer_addresses
        (customer_id, label, full_name, phone, line1, line2, city, state, pincode, country, is_default)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [
        req.shopCustomer.id,
        a.label || 'Home',
        a.full_name || req.shopCustomer.name || '',
        normalizePhone(a.phone) || req.shopCustomer.phone || req.shopCustomer.contact_phone,
        a.line1, a.line2 || '', a.city, a.state, a.pincode, a.country || 'IN',
        !!a.is_default,
      ]
    );
    res.json(r.rows[0]);
  } catch (err) {
    console.error('[SHOP-AUTH] addAddress:', err);
    res.status(500).json({ error: 'Failed to save address' });
  }
}

async function deleteAddress(req, res) {
  await db.query(
    `DELETE FROM shop_customer_addresses WHERE id = $1 AND customer_id = $2`,
    [req.params.id, req.shopCustomer.id]
  );
  res.json({ ok: true });
}

module.exports = {
  ensureSchema,
  googleSignIn,
  normalizePhone,
  logout,
  me,
  updateMe,
  myOrders,
  myOrderInvoice,
  listAddresses,
  addAddress,
  deleteAddress,
  attachShopCustomer,
  requireShopCustomer,
  COOKIE_NAME,
};
