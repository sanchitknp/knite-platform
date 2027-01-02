require('dotenv').config();
require('express-async-errors');

const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const cookieParser = require('cookie-parser');

const db = require('./src/db');
const webhook = require('./src/controllers/webhookController');
const admin = require('./src/controllers/adminController');
const shop  = require('./src/controllers/shopController');
const shopAuth = require('./src/controllers/shopAuthController');
const reviews = require('./src/controllers/reviewsController');
const coupons = require('./src/controllers/couponController');
const { ensurePincodes } = require('./src/data/indiaPincodes');
const support = require('./src/controllers/supportController');
const safetyClaims = require('./src/controllers/safetyClaimsController');
const board = require('./src/controllers/boardController');
const water = require('./src/controllers/waterController');
const payment = require('./src/controllers/paymentController');
const adminAuth = require('./src/controllers/adminAuthController');
const partner = require('./src/controllers/partnerController');
const insights = require('./src/controllers/insightsController');
const insightsReports = require('./src/controllers/insightsReports');
const checkoutLeads = require('./src/controllers/checkoutLeadsController');
const courier = require('./src/controllers/courierController');
const orderTech = require('./src/controllers/orderTechController');
const fastLeads = require('./src/controllers/fastLeadsController');
const callback      = require('./src/controllers/callbackController');
const leadComments  = require('./src/controllers/leadCommentsController');
const wlComments    = leadComments('website_leads');
const homesBadge    = require('./src/data/homesBadge');
const { adminAuth: requireAdmin } = require('./src/middleware/adminAuth');
const { securityHeaders, rateLimit, verifyMetaWebhook } = require('./src/middleware/security');
const wa = require('./src/services/whatsappService');
const { oneLine } = require('./src/services/ownerAlert');
const owners = require('./src/services/owners');
const crons = require('./src/jobs/cronJobs');
const { handleFlowExchange } = require('./src/services/flowExchangeService');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);          // Caddy sits in front; makes req.ip the visitor's address
app.disable('x-powered-by');

// One address for the site: www pages move permanently to knite.in (API calls and webhooks are left alone)
app.use((req, res, next) => {
  if (req.hostname === 'www.knite.in' && (req.method === 'GET' || req.method === 'HEAD') && !/^\/(api|webhook|uploads)(\/|$)/.test(req.path)) {
    return res.redirect(301, 'https://knite.in' + req.originalUrl);
  }
  next();
});
// Caddy asks twice a second whether to send visitors here (infra/Caddyfile). Not logged. Without a database check: most pages work without it.
let stopping = false;
app.use((req, res, next) => (req.get('x-front-check') ? res.status(stopping ? 503 : 200).end() : next()));
app.use(securityHeaders);
app.use(cors({ origin: ['https://knite.in', 'https://www.knite.in'] }));
app.use(morgan('dev'));
app.use(cookieParser());

// Attach req.shopCustomer if a valid shop session cookie is present
app.use((req, res, next) => shopAuth.attachShopCustomer(req, res, next));

// ─────────────────────────────────────────────
// WHATSAPP FLOW DATA EXCHANGE ENDPOINT
// Must be registered BEFORE express.json() so we receive the raw
// encrypted binary body that Meta sends.
// ─────────────────────────────────────────────
app.get('/api/flow-exchange', (req, res) => res.json({ data: { status: 'active' } }));
app.post('/api/flow-exchange', express.json(), handleFlowExchange);

// JSON body parser — also capture raw body for webhook signature verification
app.use(express.json({
  limit: '20mb',   // headroom for base64 safety-claim photos (controller caps each at 15 MB)
  verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); },
}));

// Serve frontend files (mounted at /app/frontend in Docker, or ../frontend locally)
// `extensions: ['html']` enables clean URLs — e.g. /support → support.html.
const frontendPath = process.env.FRONTEND_PATH || path.join(__dirname, 'frontend');
app.get(['/simulator', '/simulator.html'], requireAdmin);   // internal test tool

// Public pages rendered with live product data (must come before express.static)
const pages = require('./src/controllers/seoPages')(frontendPath);
app.get('/', pages.home);
app.get(['/index', '/index.html'], (req, res) => res.redirect(301, '/'));
app.get('/blog', (req, res) => res.redirect(301, '/blog.html'));
app.get('/product', (req, res) => res.redirect(301, '/product.html' + (req.originalUrl.includes('?') ? '?' + req.originalUrl.split('?')[1] : '')));
app.get('/product.html', pages.product);
app.get(pages.PAGES.map((p) => `/${p}`), pages.page);   // /shop /find /about /contact /faq
app.get(pages.PAGES.map((p) => `/${p}.html`), (req, res) => res.redirect(301, req.path.replace('.html', '')));
app.get('/blog/:name([a-z0-9-]+).html', pages.article);
app.get('/blog/:name([a-z0-9-]+)', (req, res) => res.redirect(301, `/blog/${req.params.name}.html`));
app.get('/sitemap.xml', pages.sitemap);
// Technician's TDS reading link: /t/inst-1042-<signature>. Private, so never indexed or passed on in a referrer.
app.get('/t/:token', (req, res) => {
  res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' });
  res.sendFile(path.join(frontendPath, 'reading.html'));
});
app.use(express.static(frontendPath, { extensions: ['html'] }));

// Limits on public endpoints that accept input or look up customer data
const formLimit   = rateLimit({ max: 30, minutes: 10 });
const lookupLimit = rateLimit({ max: 30, minutes: 10 });
const signInLimit = rateLimit({ max: 60, minutes: 10 });
const orderLimit  = rateLimit({ max: 40, minutes: 10 });
const loginLimit  = rateLimit({ max: 10, minutes: 15, onlyFailures: true,
  key: (req) => req.ip + '|' + String(req.body?.username || '').toLowerCase() });

// Serve uploaded media files (KYC docs, proof photos, issue photos)
const fs = require('fs');
const uploadDir = process.env.UPLOAD_DIR || '/app/uploads';
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
// Uploads hold KYC documents, proof photos and GST invoices: never public.
// Admins see everything; a logged-in customer can open only their own invoice.
app.use('/uploads', async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Robots-Tag', 'noindex');
  const m = /^\/invoices\/([A-Za-z0-9_-]+\.pdf)$/.exec(req.path);
  if (m && req.shopCustomer) {
    const own = await db.query(
      `SELECT 1 FROM shop_orders
       WHERE invoice_url LIKE '%/' || $1 AND (customer_id = $2 OR (customer_id IS NULL AND customer_phone = $3)) LIMIT 1`,
      [m[1].replace(/[\\%_]/g, '\\$&'), req.shopCustomer.id, req.shopCustomer.phone]
    );
    if (own.rows.length) return next();
  }
  return requireAdmin(req, res, next);
}, express.static(uploadDir));

// Dev only: directory listing so admins can browse uploaded files
if (process.env.NODE_ENV !== 'production') {
  const serveIndex = require('serve-index');
  app.use('/uploads', serveIndex(uploadDir, { icons: true, view: 'details' }));
}

// ─────────────────────────────────────────────
// META WHATSAPP CLOUD API WEBHOOK
// ─────────────────────────────────────────────

/**
 * GET /webhook — Meta verification handshake
 * Meta calls this once when you register the webhook URL in the portal.
 */
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];


  if (mode === 'subscribe' && token === process.env.WEBHOOK_VERIFY_TOKEN) {
    console.log('[WEBHOOK VERIFY] ✅ Verified successfully');
    res.status(200).send(challenge);
  } else {
    console.warn('[WEBHOOK VERIFY] ❌ Token mismatch');
    res.sendStatus(403);
  }
});

/**
 * POST /webhook — Incoming messages from real WhatsApp users
 * Must respond 200 immediately; process async.
 */
app.post('/webhook', verifyMetaWebhook([wa.TECH_PHONE_ID, wa.SERVICE_PHONE_ID]), async (req, res) => {
  res.sendStatus(200); // Always ack within 20s or Meta retries

  try {
    const entry = req.body?.entry?.[0]?.changes?.[0]?.value;
    if (!entry) return;

    // Which of our two WhatsApp numbers received this message?
    // Meta puts the phone_number_id of the *receiving* business number in
    // `metadata.phone_number_id`. This is the routing key for our two-line
    // setup (TECH vs SERVICE) — we pass it through to handleMessage so
    // replies go back from the same line.
    const receivedOnPhoneId = entry.metadata?.phone_number_id || null;
    const line = wa.lineFor(receivedOnPhoneId);

    // Handle incoming messages
    if (entry.messages && entry.messages.length > 0) {
      const msg = entry.messages[0];
      const phone = msg.from;

      // Dedup: skip if already processed
      const msgId = msg.id;
      const dedup = await db.query(
        `INSERT INTO wa_message_dedup (message_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING message_id`,
        [msgId]
      );
      if (dedup.rowCount === 0) {
        console.log(`[WEBHOOK] Duplicate message ${msgId} skipped`);
        return;
      }

      // Extract text from various message types
      let text = '';
      let mediaId = null;
      let handled = false;

      if (msg.type === 'text') {
        text = msg.text?.body || '';
      } else if (msg.type === 'interactive') {
        // Button reply
        text = msg.interactive?.button_reply?.id || msg.interactive?.button_reply?.title || '';
        // List reply
        if (!text) text = msg.interactive?.list_reply?.id || msg.interactive?.list_reply?.title || '';
        // Flow completion (nfm_reply)
        if (msg.interactive?.type === 'nfm_reply') {
          const responseJson = msg.interactive?.nfm_reply?.response_json;
          if (responseJson) {
            try {
              const flowData = JSON.parse(responseJson);
              console.log(`[WEBHOOK] From=${phone} line=${line} Type=flow_response`);
              webhook.handleMessage(phone, '[FLOW_RESPONSE]', null, flowData, null, line).catch(err =>
                console.error(`[WEBHOOK] Flow handler error for ${phone}:`, err.message)
              );
              handled = true;
            } catch (e) {
              console.error('[WEBHOOK] Failed to parse flow response JSON:', e.message);
            }
          }
        }
      } else if (msg.type === 'image') {
        text = '[MEDIA]';
        mediaId = msg.image?.id;
      } else if (msg.type === 'video') {
        text = '[MEDIA]';
        mediaId = msg.video?.id;
      } else if (msg.type === 'document') {
        text = '[MEDIA]';
        mediaId = msg.document?.id;
      } else if (msg.type === 'button') {
        text = msg.button?.text || msg.button?.payload || '';
      } else if (msg.type === 'location') {
        const loc = {
          latitude: msg.location?.latitude,
          longitude: msg.location?.longitude,
          name: msg.location?.name || null,
          address: msg.location?.address || null,
        };
        console.log(`[WEBHOOK] From=${phone} line=${line} Type=location lat=${loc.latitude} lng=${loc.longitude}`);
        webhook.handleMessage(phone, '[LOCATION]', null, null, loc, line).catch(err =>
          console.error(`[WEBHOOK] Location handler error for ${phone}:`, err.message)
        );
        handled = true;
      }

      if (!handled) {
        console.log(`[WEBHOOK] From=${phone} line=${line} Type=${msg.type} Text="${text}" MediaId=${mediaId}`);
        // Process asynchronously
        webhook.handleMessage(phone, text, mediaId, null, null, line).catch(err =>
          console.error(`[WEBHOOK] Handler error for ${phone}:`, err.message)
        );
      }
    }

    // Handle message status updates (delivered, read, failed)
    if (entry.statuses && entry.statuses.length > 0) {
      const status = entry.statuses[0];
      const errInfo = status.errors?.length
        ? ` errors=${JSON.stringify(status.errors)}`
        : '';
      console.log(`[WEBHOOK STATUS] msgId=${status.id} status=${status.status} to=${status.recipient_id}${errInfo}`);

      // Any delivery failure — mark the offer with the exact Meta error
      if (status.status === 'failed' && status.errors?.length) {
        try {
          const metaErr = status.errors[0];
          const code = metaErr.code;
          const detail = metaErr.error_data?.details || metaErr.message || metaErr.title || 'Unknown delivery error';
          const failureReason = `[Meta error ${code}] ${detail}`;
          const newStatus = code === 131047 ? 'window_expired' : 'delivery_failed';

          const updated = await db.query(
            `UPDATE manual_allotment_offers
             SET status=$1, failure_reason=$2
             WHERE wa_message_id=$3 AND status='pending'
             RETURNING id`,
            [newStatus, failureReason, status.id]
          );
          if (updated.rowCount > 0) {
            console.log(`[MANUAL ALLOTMENT] Offer msgId=${status.id} → ${newStatus}: ${failureReason}`);
          }
        } catch (e) {
          console.error('[MANUAL ALLOTMENT] Failed to update offer status:', e.message);
        }
      }
    }
  } catch (err) {
    console.error('[WEBHOOK] Processing error:', err.message);
  }
});

// ─────────────────────────────────────────────
// WEBSITE PUBLIC ENDPOINTS  (no auth required)
// ─────────────────────────────────────────────

/**
 * POST /api/website/lead — Submit feedback / enquiry form from the website
 */
app.post('/api/website/lead', formLimit, async (req, res) => {
  const { name, phone, email, enquiry_type, city, rating, message } = req.body;

  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required' });
  if (!phone || !phone.trim()) return res.status(400).json({ error: 'Phone is required' });
  if (!message || !message.trim()) return res.status(400).json({ error: 'Message is required' });

  // Normalise phone — strip spaces/dashes/+
  const normPhone = phone.replace(/[^0-9]/g, '');

  const owner = await owners.nextOwner();
  const result = await db.query(
    `INSERT INTO website_leads (name, phone, email, enquiry_type, city, rating, message, source, owner)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'website', $8)
     RETURNING id, name, owner, created_at`,
    [
      name.trim(),
      normPhone,
      email?.trim() || null,
      enquiry_type?.trim() || null,
      city?.trim() || null,
      rating ? parseInt(rating) : null,
      message.trim(),
      owner,
    ]
  );

  const lead = result.rows[0];
  console.log(`[WEBSITE LEAD] id=${lead.id} name=${name} phone=${normPhone} type=${enquiry_type || '–'}`);
  owners.alertOwned('website', lead, [
    `✉️ *${owners.testMark(lead)}New message from the website* — ${oneLine(name)}`,
    `+91${normPhone.slice(-10)}${email ? ' · ' + oneLine(email) : ''}${city ? ' · ' + oneLine(city) : ''}`,
    enquiry_type && 'About: ' + oneLine(enquiry_type), `\n${message.trim().slice(0, 3000)}`]);

  res.json({ ok: true, id: lead.id });
});

// "Call me back" on product pages (see ask() in frontend/insights.js)
// Booking form on /mumbai (Admin > RO in 24 Hours)
app.get ('/api/fast/pin/:pin', fastLeads.pin);
app.post('/api/fast/request', rateLimit({ max: 20, minutes: 10 }), fastLeads.request);

app.post('/api/website/callback', rateLimit({ max: 40, minutes: 10 }), callback.request);

// ─────────────────────────────────────────────
// SUPPORT — public endpoints for /support page (no auth)
//   Two flows: installation request + support ticket, plus a
//   pincode serviceability check for the installation form.
// ─────────────────────────────────────────────
app.get ('/api/support/check-pincode', support.checkPincode);
// Website visit and click counts (see frontend/insights.js). High limit: mobile networks share addresses.
app.post('/api/insights', rateLimit({ max: 1500, minutes: 10 }), insights.collect);
// Public ids for Meta Pixel and Microsoft Clarity (see frontend/tags.js). Empty until they are set in .env, and then nothing loads.
app.get('/api/tags', (req, res) => {
  const pixel = process.env.META_PIXEL_ID || '', clarity = process.env.CLARITY_ID || '';
  res.set('Cache-Control', 'public, max-age=600').json({ pixel: /^\d{8,20}$/.test(pixel) ? pixel : null, clarity: /^[a-z0-9]{6,16}$/.test(clarity) ? clarity : null });
});
// TDS estimate for an area, and the page where technicians enter what their meter shows
app.get ('/api/water/estimate', rateLimit({ max: 150, minutes: 10 }), water.estimate);
app.get ('/api/water/job/:token', rateLimit({ max: 60, minutes: 10 }), water.getJob);
app.post('/api/water/job/:token', rateLimit({ max: 40, minutes: 10 }), water.saveJob);
app.post('/api/support/installation',  formLimit, support.createInstallation);
app.get ('/api/support/installation/:ref/public',  lookupLimit, support.installationPublic);
app.post('/api/support/installation/:ref/pay',    formLimit, support.installationPay);
app.post('/api/support/installation/:ref/verify', formLimit, support.installationVerify);
app.post('/api/support/installation/:ref/invoice', formLimit, support.uploadInstallationInvoice);
app.post('/api/support/ticket',        formLimit, support.createTicket);
app.get ('/api/warranty',              lookupLimit, support.warrantyCheck);

// ─────────────────────────────────────────────
// PARTNER / TECHNICIAN ONBOARDING — public (served at /partner)
// ─────────────────────────────────────────────
app.get ('/api/partner/geo/states', partner.geoStates);
app.post('/api/partner/geo/cities', partner.geoCities);
app.post('/api/partner/geo/areas',  partner.geoAreas);
app.post('/api/partner/apply',       partner.apply);

// ─────────────────────────────────────────────
// SHOP / E-COMMERCE — public endpoints (no auth)
// ─────────────────────────────────────────────
app.get('/api/shop/products',          shop.listProducts);
app.get('/api/shop/products/:slug',    shop.getProduct);

// Reviews: public list, and the form at knite.in/review
app.get ('/api/shop/products/:slug/reviews',            reviews.listReviews);
app.get ('/api/review/:k', lookupLimit, reviews.openLink);
app.post('/api/review',    rateLimit({ max: 20, minutes: 10 }), reviews.submit);
app.post('/api/shop/cart/validate',    shop.validateCart);
app.post('/api/shop/checkout/start',   orderLimit, checkoutLeads.start);        // name and number, saved when Continue is tapped
app.post('/api/shop/orders',           orderLimit, shop.placeOrder);            // signing in is optional
app.post('/api/shop/orders/:id/cod',   orderLimit, shop.switchToCod);           // unpaid online order → cash on delivery
app.get('/api/shop/orders/:id',        lookupLimit, shop.getOrderForCustomer);
app.get('/api/shop/orders/:id/invoice', lookupLimit, shop.orderInvoice);
app.post('/api/shop/track',            lookupLimit, shop.trackByPhone);

// Payments (Cashfree)
app.post('/api/shop/payment/create-order', orderLimit, payment.createOrder);
app.post('/api/shop/payment/verify',       lookupLimit, payment.verifyPayment);
app.post('/api/webhooks/cashfree',         payment.cashfreeWebhook);

// Shadowfax: a parcel has news
app.post('/api/webhooks/shadowfax', rateLimit({ max: 600, minutes: 10 }), courier.webhook);

// Voice-agent (Servum AI) webhook — single endpoint; body { type, ... }. Public, auth via ?key=
app.post('/api/webhooks/voice', support.voiceWebhook);

// Shop customers sign in with Google
app.post('/api/shop/auth/google',      signInLimit, shopAuth.googleSignIn);
app.post('/api/shop/auth/logout',      shopAuth.logout);
app.get ('/api/shop/me',               shopAuth.me);

// Shop customer protected endpoints — require logged-in session
app.patch('/api/shop/me',              shopAuth.requireShopCustomer, shopAuth.updateMe);
app.get ('/api/shop/my-orders',        shopAuth.requireShopCustomer, shopAuth.myOrders);
app.get ('/api/shop/my-orders/:id/invoice', shopAuth.requireShopCustomer, shopAuth.myOrderInvoice);
app.get ('/api/shop/my-addresses',     shopAuth.requireShopCustomer, shopAuth.listAddresses);
app.post('/api/shop/my-addresses',     shopAuth.requireShopCustomer, shopAuth.addAddress);
app.delete('/api/shop/my-addresses/:id', shopAuth.requireShopCustomer, shopAuth.deleteAddress);

/**
 * GET /api/admin/website-leads — View all website enquiries (admin only)
 */
app.use('/api/admin', owners.track);   // emails every change to a lead, checkout, installation or ticket to its owner. Before all the admin routes
app.get('/api/admin/website-leads', requireAdmin, async (req, res) => {
  const { status, tests, limit = 100 } = req.query, owner = owners.normOwner(req.query.owner);
  const params = status && status !== 'active' ? [status] : [];
  const conds = [status === 'active' ? `status IN ('new','contacted')` : status && 'status = $1', tests === '0' && 'NOT COALESCE(test, false)', owner && `owner = '${owner}'`].filter(Boolean);
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const r = await db.query(
    `SELECT * FROM website_leads ${where} ORDER BY created_at DESC LIMIT ${parseInt(limit) || 100}`,
    params
  );
  res.json(await wlComments.attach(r.rows));
});
app.post('/api/admin/website-leads/:id/comments', requireAdmin, wlComments.add);
app.patch('/api/admin/website-lead-comments/:id', requireAdmin, wlComments.edit);
app.delete('/api/admin/website-lead-comments/:id', requireAdmin, wlComments.remove);

/**
 * PATCH /api/admin/website-leads/:id — Update lead status (new → contacted → converted)
 */
app.patch('/api/admin/website-leads/:id', requireAdmin, async (req, res) => {
  const { status, notes, owner } = req.body;
  await db.query(
    `UPDATE website_leads SET status = COALESCE($1, status), notes = COALESCE($2, notes), owner = COALESCE($4, owner) WHERE id = $3`,
    [status || null, notes || null, req.params.id, owners.normOwner(owner)]
  );
  res.json({ ok: true });
});

/**
 * POST /api/admin/refresh-coverage — Regenerate /coverage-data.json from ro_service_leads.
 * Used by the "Refresh Coverage Map" button on the admin panel.
 */
app.post('/api/admin/refresh-coverage', requireAdmin, async (req, res) => {
  try {
    const cities = await db.query(`
      SELECT
        city,
        state,
        ROUND(AVG(latitude)::numeric, 4)::float  AS lat,
        ROUND(AVG(longitude)::numeric, 4)::float AS lng,
        COUNT(*)::int AS count
      FROM ro_service_leads
      WHERE latitude IS NOT NULL AND longitude IS NOT NULL
        AND city IS NOT NULL AND city != ''
        AND state IS NOT NULL AND state != ''
        AND latitude BETWEEN 6 AND 38
        AND longitude BETWEEN 67 AND 98
      GROUP BY city, state
      ORDER BY COUNT(*) DESC
    `);
    const stats = await db.query(`
      SELECT COUNT(DISTINCT city)::int    AS cities,
             COUNT(DISTINCT state)::int   AS states,
             COUNT(DISTINCT pincode)::int AS pincodes,
             COUNT(*)::int                AS total
      FROM ro_service_leads WHERE latitude IS NOT NULL
    `);

    const payload = {
      generated_at: new Date().toISOString(),
      stats: stats.rows[0],
      cities: cities.rows,
    };

    const fs = require('fs');
    const path = require('path');
    const target = path.join(frontendPath, 'coverage-data.json');
    fs.writeFileSync(target, JSON.stringify(payload));

    console.log(`[COVERAGE] refreshed: ${cities.rows.length} cities, ${stats.rows[0].total} partners → ${target}`);
    res.json({ ok: true, ...payload.stats, cities_written: cities.rows.length, generated_at: payload.generated_at });
  } catch (err) {
    console.error('[COVERAGE] refresh failed:', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ─────────────────────────────────────────────
// SIMULATOR ENDPOINTS
// ─────────────────────────────────────────────

/**
 * POST /api/simulate - Main simulator endpoint (simulates incoming WhatsApp message)
 */
app.post('/api/simulate', requireAdmin, async (req, res) => {
  const { phone, message, media_url, line } = req.body;
  if (!phone || !message) {
    return res.status(400).json({ error: 'phone and message required' });
  }

  // Simulator caller may specify which line (tech/service) to simulate;
  // default to service (customer-facing) if omitted.
  const simulatedLine = line || 'service';

  // Process the message asynchronously
  webhook.handleMessage(phone, message, media_url || null, null, null, simulatedLine)
    .catch(err => console.error('[WEBHOOK] Error:', err));

  res.json({ status: 'processing', phone, message, line: simulatedLine });
});

/**
 * GET /api/messages/:phone - Poll for outbound messages to this phone
 */
app.get('/api/messages/:phone', requireAdmin, async (req, res) => {
  const messages = await wa.getPendingMessages(req.params.phone);
  res.json(messages);
});

/**
 * GET /api/messages/all/recent - All recent messages for admin
 */
app.get('/api/messages/all/recent', requireAdmin, async (req, res) => {
  const messages = await wa.getAllRecentMessages(200);
  res.json(messages);
});

// ─────────────────────────────────────────────
// ADMIN AUTH ENDPOINTS  (public — must come BEFORE the guard)
// ─────────────────────────────────────────────
app.post('/api/admin/login', loginLimit, adminAuth.login);
app.post('/api/admin/logout', adminAuth.logout);
app.get('/api/admin/me', adminAuth.me);

// ─────────────────────────────────────────────
// ADMIN API ENDPOINTS  (all /api/admin/* below require auth)
// ─────────────────────────────────────────────
app.use('/api/admin', requireAdmin);

// Admin user management
app.get('/api/admin/users', adminAuth.listUsers);
app.post('/api/admin/users', adminAuth.createUser);
app.post('/api/admin/users/:id/deactivate', adminAuth.deactivateUser);
app.post('/api/admin/users/:id/reset-password', adminAuth.resetPassword);

app.get('/api/admin/insights', insights.summary);
app.get('/api/admin/insights/links', insights.links);
app.get('/api/admin/insights/behaviour', insightsReports.behaviour);
app.get('/api/admin/insights/landing', insightsReports.landing);
app.get('/api/admin/reviews', reviews.adminList);
app.patch('/api/admin/reviews/:id', reviews.adminUpdate);
app.post('/api/admin/installations/:id/review-link', reviews.adminLink);
// RO in 24 hours (Admin > RO in 24 Hours)
app.get   ('/api/admin/fast-leads',              fastLeads.list);
app.post  ('/api/admin/fast-leads',              fastLeads.add);
app.patch ('/api/admin/fast-leads/:id',          fastLeads.update);
app.get   ('/api/admin/fast-technicians',         fastLeads.technicians);
app.put   ('/api/admin/fast-technicians/:region', fastLeads.saveTechnician);
app.post  ('/api/admin/fast-leads/:id/comments', fastLeads.comments.add);
app.patch ('/api/admin/fast-lead-comments/:id',  fastLeads.comments.edit);
app.delete('/api/admin/fast-lead-comments/:id',  fastLeads.comments.remove);
app.get('/api/admin/checkout-leads', checkoutLeads.adminList);
app.patch('/api/admin/checkout-leads/:id', checkoutLeads.adminUpdate);
app.post('/api/admin/checkout-leads/:id/comments', requireAdmin, checkoutLeads.comments.add);
app.patch('/api/admin/checkout-lead-comments/:id', requireAdmin, checkoutLeads.comments.edit);
app.delete('/api/admin/checkout-lead-comments/:id', requireAdmin, checkoutLeads.comments.remove);

app.get('/api/admin/stats', admin.getStats);
app.get('/api/admin/units', admin.getUnits);
app.get('/api/admin/units/:id', admin.getUnit);
app.post('/api/admin/units', admin.seedUnit);
app.get('/api/admin/jobs', admin.getJobs);
app.get('/api/admin/jobs/:id', admin.getJob);
app.get('/api/admin/jobs/:id/suggestions', admin.getJobSuggestions);
app.post('/api/admin/jobs/:id/send-offer', admin.sendManualOffer);
app.get('/api/admin/jobs/:id/offers', admin.getJobOffers);
app.patch('/api/admin/leads/:id', admin.updateLeadContact);
app.post('/api/admin/jobs/:id/broadcast', admin.forceBroadcast);
app.post('/api/admin/jobs/:id/dispute', admin.resolveDispute);
app.get('/api/admin/technicians', admin.getTechnicians);
app.post('/api/admin/technicians', admin.createTechnician);
app.post('/api/admin/technicians/:id/approve', admin.approveTechnician);

// Technician onboarding applications (from the public /partner page)
app.get ('/api/admin/partner-applications', partner.adminList);
app.post('/api/admin/partner-applications/:id/review', partner.adminReview);
app.get('/api/admin/zones', admin.getZones);
app.get('/api/admin/maintenance', admin.getMaintenanceSchedules);
app.get('/api/admin/ledger', admin.getLedger);
app.post('/api/admin/ledger/:techId/settle', admin.markSettled);
app.get('/api/admin/customers', admin.getCustomers);
app.get('/api/admin/locate', admin.locatePlace);
app.get('/api/admin/nearest-leads', admin.findNearestLeads);
app.post('/api/admin/ro-leads/fetch', admin.fetchRoLeadsByPincode);
app.get('/api/admin/ro-leads', admin.listRoLeads);
app.post('/api/admin/ro-leads/:id/invite', admin.inviteRoLead);
app.post('/api/admin/nearest-lead-comments', admin.addLeadComment);
app.patch('/api/admin/nearest-lead-comments/:id', admin.editLeadComment);
app.delete('/api/admin/nearest-lead-comments/:id', admin.deleteLeadComment);

// Support admin endpoints — installation requests + support tickets
app.get  ('/api/admin/installations',      support.adminListInstallations);
app.patch('/api/admin/installations/:id',  support.adminUpdateInstallation);
app.delete('/api/admin/installations/:id', support.deleteInstallation);
app.get  ('/api/admin/installations/:ref/invoice', support.getInstallationInvoice);
app.get  ('/api/admin/installations/:id/technicians', support.getInstallationTechnicians);
app.post ('/api/admin/installations/:id/geocode', support.geocodeInstallationRequest);
app.post ('/api/admin/installations/:id/log-comm', support.logCommunication);
app.post ('/api/admin/translate', support.translateMessage);

// Amazon safety claims (customer-return evidence)
app.get   ('/api/admin/safety-claims',                     safetyClaims.listClaims);
app.post  ('/api/admin/safety-claims',                     safetyClaims.createClaim);
app.post  ('/api/admin/safety-claims/:orderId/images',     safetyClaims.uploadImage);
app.get   ('/api/admin/safety-claims/:orderId/images',     safetyClaims.listImages);
app.get   ('/api/admin/safety-claims/:orderId/image/:name', safetyClaims.getImage);
app.post  ('/api/admin/safety-claims/:orderId/file',       safetyClaims.markFiled);
app.patch ('/api/admin/safety-claims/:orderId',            safetyClaims.renameClaim);
app.delete('/api/admin/safety-claims/:orderId',            safetyClaims.deleteClaim);
app.post ('/api/admin/installations/:id/assign', support.assignInstallationTechnician);
app.get  ('/api/admin/tickets',            support.adminListTickets);
app.patch('/api/admin/tickets/:id',        support.adminUpdateTicket);
app.delete('/api/admin/tickets/:id',       support.deleteTicket);
app.get  ('/api/admin/tickets/:id/technicians', support.getTicketTechnicians);
app.post ('/api/admin/tickets/:id/assign',      support.assignTicketTechnician);
app.post ('/api/admin/tickets/:id/geocode',     support.geocodeTicketRequest);
app.get  ('/api/admin/customer-history',        support.customerHistory);
app.get  ('/api/admin/metrics',                 support.opsMetrics);
app.get   ('/api/admin/payments',     support.listPayments);
app.post  ('/api/admin/payments',     support.addPayment);
app.delete('/api/admin/payments/:id', support.deletePayment);
// Water readings (TDS)
app.get   ('/api/admin/water/readings',     water.adminReadings);
app.post  ('/api/admin/water/readings',     water.adminSave);
app.patch ('/api/admin/water/readings/:id', water.adminPatch);
app.delete('/api/admin/water/readings/:id', water.adminDelete);
app.get   ('/api/admin/water/lookup',       water.adminLookup);
// Team board (internal Jira-style task board)
app.get   ('/api/admin/board/tasks',              board.listTasks);
app.post  ('/api/admin/board/tasks',              board.createTask);
app.patch ('/api/admin/board/tasks/:id',          board.updateTask);
app.delete('/api/admin/board/tasks/:id',          board.deleteTask);
app.get   ('/api/admin/board/tasks/:id/comments', board.listComments);
app.post  ('/api/admin/board/tasks/:id/comments', board.addComment);

// Shop admin endpoints
app.get('/api/admin/shop/products',         shop.adminListProducts);
app.patch('/api/admin/shop/products/:id',   shop.adminUpdateProduct);
app.get('/api/admin/shop/orders',           shop.adminListOrders);
app.get('/api/admin/shop/orders/:id',       shop.adminGetOrder);
app.patch('/api/admin/shop/orders/:id',     shop.adminUpdateOrder);

// Coupons (Admin > Coupons)
app.get   ('/api/admin/shop/coupons',     coupons.adminList);
app.post  ('/api/admin/shop/coupons',     coupons.adminCreate);
app.patch ('/api/admin/shop/coupons/:id', coupons.adminUpdate);
app.delete('/api/admin/shop/coupons/:id', coupons.adminDelete);

app.patch('/api/admin/shop/orders/:id/delivery', courier.saveDelivery);
// Technician for a delivered order
app.get ('/api/admin/shop/orders/:id/technician', orderTech.get);
app.post('/api/admin/shop/orders/:id/technician', orderTech.assign);
// Shadowfax courier
app.get ('/api/admin/shop/orders/:id/courier',         courier.get);
app.get ('/api/admin/shop/orders/:id/courier/quote',   courier.quote);
app.get ('/api/admin/shop/orders/:id/courier/label',   courier.label);
app.post('/api/admin/shop/orders/:id/courier/book',    courier.book);
app.post('/api/admin/shop/orders/:id/courier/refresh', courier.refresh);
app.post('/api/admin/shop/orders/:id/courier/cancel',  courier.cancel);
app.post('/api/admin/shop/orders/:id/courier/resolve', courier.resolve);
app.post('/api/admin/shop/orders/:id/courier/link',    courier.link);
app.put ('/api/admin/shop/courier-pickup',             courier.savePickup);

// Manually regenerate + resend invoice for an order (admin tool)
app.post('/api/admin/shop/orders/:id/invoice', async (req, res) => {
  try {
    const invoiceGen = require('./src/services/invoiceGenerator');
    const wa = require('./src/services/whatsappService');
    const db = require('./src/db');

    const oR = await db.query(`SELECT * FROM shop_orders WHERE id = $1`, [req.params.id]);
    if (!oR.rows.length) return res.status(404).json({ error: 'Order not found' });
    const o = oR.rows[0];

    const inv = await invoiceGen.generateInvoiceForOrder(o.id);

    // Optional: skip WhatsApp if ?send=0
    if (req.query.send !== '0') {
      await wa.sendDocument(
        '91' + o.customer_phone,
        inv.file_path,
        {
          filename: `Knite-Invoice-${o.order_number}.pdf`,
          caption: `📄 *Tax Invoice — ${inv.invoice_number}*\n\nYour GST invoice for order ${o.order_number} is attached.\n\n— Team Knite`,
          fallbackUrl: inv.invoice_url,
        },
        { line: 'service' }
      );
      await db.query(`UPDATE shop_orders SET invoice_sent_at = NOW() WHERE id = $1`, [o.id]);
    }

    res.json({ ok: true, ...inv });
  } catch (err) {
    console.error('[ADMIN invoice gen] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

// Manual trigger for maintenance cron (testing)
app.post('/api/admin/trigger/maintenance', async (req, res) => {
  const maintenanceFlow = require('./src/services/flows/maintenanceFlow');
  await maintenanceFlow.checkAndNotify();
  res.json({ message: 'Maintenance check triggered' });
});

// Manual trigger for broadcast cron (testing)
app.post('/api/admin/trigger/broadcast', async (req, res) => {
  const { broadcastJob } = require('./src/services/flows/installationFlow');
  const jobId = req.body.job_id;
  if (!jobId) return res.status(400).json({ error: 'job_id required' });

  const jobResult = await db.query(`SELECT * FROM jobs WHERE id = $1`, [jobId]);
  if (!jobResult.rows[0]) return res.status(404).json({ error: 'Job not found' });

  const job = jobResult.rows[0];
  await db.query(`UPDATE jobs SET status = 'broadcasting', updated_at = now() WHERE id = $1`, [jobId]);
  await broadcastJob(job, job.zone_id);
  res.json({ message: 'Broadcast triggered' });
});

// ─────────────────────────────────────────────
// REFERRAL REDIRECT
// ─────────────────────────────────────────────

/**
 * GET /ref/:code — Referral link clicked by prospective technician.
 * Redirects to WhatsApp with pre-filled registration message.
 */
app.get('/ref/:code', (req, res) => {
  const code = req.params.code.toUpperCase();
  const waPhone = process.env.WA_BUSINESS_PHONE || '918888888888'; // your WhatsApp business number
  const text = encodeURIComponent(`REGISTER TECH REF_${code}`);
  res.redirect(`https://wa.me/${waPhone}?text=${text}`);
});

// Admin: view referral scheme
app.get('/api/admin/referral/scheme', async (req, res) => {
  const referralFlow = require('./src/services/flows/referralFlow');
  const scheme = await referralFlow.getActiveScheme();
  res.json(scheme);
});

// Admin: update referral scheme
app.post('/api/admin/referral/scheme', async (req, res) => {
  const { jobs_threshold, reward_rs, notes } = req.body;
  if (!jobs_threshold || !reward_rs) {
    return res.status(400).json({ error: 'jobs_threshold and reward_rs required' });
  }
  const referralFlow = require('./src/services/flows/referralFlow');
  const scheme = await referralFlow.updateScheme(parseInt(jobs_threshold), parseFloat(reward_rs), notes);
  res.json({ message: 'Scheme updated', scheme });
});

// Admin: view all referrals
app.get('/api/admin/referrals', async (req, res) => {
  const result = await db.query(`
    SELECT r.*,
           t1.name AS referrer_name, t1.phone AS referrer_phone,
           t2.name AS referred_name, t2.phone AS referred_phone,
           rs.jobs_threshold, rs.reward_paise
    FROM referrals r
    JOIN technicians t1 ON t1.id = r.referrer_id
    LEFT JOIN technicians t2 ON t2.id = r.referred_id
    JOIN referral_schemes rs ON rs.id = r.scheme_id
    ORDER BY r.created_at DESC
  `);
  res.json(result.rows);
});

// ─────────────────────────────────────────────
// HEALTH CHECK
// ─────────────────────────────────────────────
app.get('/api/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected', time: new Date() });
  } catch (err) {
    res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

// ─────────────────────────────────────────────
// 404 — serve custom 404.html for unknown HTML routes (good SEO)
// ─────────────────────────────────────────────
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  // Send the custom 404 page with proper 404 status
  res.status(404).sendFile(path.join(frontendPath, '404.html'), (err) => {
    if (err) res.status(404).send('Not Found');
  });
});

// ─────────────────────────────────────────────
// ERROR HANDLER
// ─────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[ERROR]', err.message, err.stack);
  // Details stay in the log: database errors can reveal table and column names.
  res.status(err.status || 500).json({ error: err.status && err.status < 500 ? err.message : 'Something went wrong. Please try again.' });
});

// ─────────────────────────────────────────────
// START
// ─────────────────────────────────────────────
async function start() {
  // Wait for DB
  let retries = 10;
  while (retries > 0) {
    try {
      await db.query('SELECT 1');
      console.log('[DB] Connected successfully');
      break;
    } catch (err) {
      console.log(`[DB] Connection failed, retrying... (${retries} left)`);
      retries--;
      await new Promise(r => setTimeout(r, 2000));
    }
  }

  // Seed default admin user if admin_users is empty (idempotent)
  await adminAuth.ensureDefaultAdmin();

  // Technician onboarding tables (additive; separate from live `technicians`).
  try { await partner.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] technician_applications:', err.message); }

  // Lightweight idempotent schema migrations for columns added after the
  // initial schema.sql bootstrap. schema.sql is only loaded on empty DBs;
  // this keeps long-running RDS instances in sync with new columns.
  try {
    await db.query(`ALTER TABLE technicians ADD COLUMN IF NOT EXISTS kyc_doc_back_url TEXT`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] kyc_doc_back_url:', err.message);
  }
  try {
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS installation_charge NUMERIC`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] installation_charge:', err.message);
  }
  // Partner-invite tracking on scraped RO leads (admin "Invite Technicians" tool)
  try {
    await db.query(`ALTER TABLE ro_service_leads ADD COLUMN IF NOT EXISTS invite_sent_at TIMESTAMPTZ`);
    await db.query(`ALTER TABLE ro_service_leads ADD COLUMN IF NOT EXISTS invite_sent_by TEXT`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] ro_service_leads invite cols:', err.message);
  }
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS custom_technicians (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name             TEXT,
        phone            TEXT UNIQUE NOT NULL,
        raw_phone        TEXT,
        city             TEXT,
        address          TEXT,
        added_by         TEXT,
        times_assigned   INTEGER NOT NULL DEFAULT 1,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_assigned_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_custom_tech_phone ON custom_technicians(phone)`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] custom_technicians:', err.message);
  }
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS safety_claims (
        id             SERIAL PRIMARY KEY,
        order_id       TEXT UNIQUE NOT NULL,
        status         TEXT NOT NULL DEFAULT 'pending',   -- pending | filed
        image_count    INTEGER NOT NULL DEFAULT 0,
        images_expired BOOLEAN NOT NULL DEFAULT false,
        notes          TEXT,
        created_by     TEXT,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        filed_at       TIMESTAMPTZ
      )`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] safety_claims:', err.message);
  }
  try {
    // Communication state tracking (WhatsApp sends) per installation.
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS notified_at    TIMESTAMPTZ`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS status_asked_at TIMESTAMPTZ`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS review_sent_at TIMESTAMPTZ`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS tech_lang TEXT`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS cust_lang TEXT`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] comm timestamps:', err.message);
  }
  try {
    // Customer address + map location on support tickets (for on-site service dispatch).
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS address   TEXT`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS latitude  NUMERIC`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS longitude NUMERIC`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS maps_link TEXT`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] support_tickets address/location:', err.message);
  }
  try {
    // Technician dispatch on support tickets (mirrors installation_requests assignment).
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS assigned_tech_name  TEXT`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS assigned_tech_phone TEXT`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS assigned_at  TIMESTAMPTZ`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS assigned_by  TEXT`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS tech_lang    TEXT`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS cust_lang    TEXT`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS notified_at  TIMESTAMPTZ`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS geo_source   TEXT`);
    await db.query(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS visit_charge NUMERIC`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] support_tickets dispatch cols:', err.message);
  }
  try {
    // Owner assignment (Anmol/Sanchit) + status-event audit trail for the ops matrix.
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS owner TEXT`);
    await db.query(`ALTER TABLE support_tickets        ADD COLUMN IF NOT EXISTS owner TEXT`);
    // Round-robin owner assignment counter (shared across installs + tickets).
    await db.query(`CREATE SEQUENCE IF NOT EXISTS owner_rr_seq`);
    await db.query(`
      CREATE TABLE IF NOT EXISTS status_events (
        id          BIGSERIAL PRIMARY KEY,
        entity_type TEXT NOT NULL,          -- 'installation' | 'ticket'
        entity_id   UUID NOT NULL,
        ref         TEXT,
        owner       TEXT,
        status      TEXT NOT NULL,
        changed_by  TEXT,
        changed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_status_events_entity ON status_events(entity_type, entity_id, changed_at)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_status_events_type_status ON status_events(entity_type, status, changed_at)`);
    // Backfill owners for existing rows (random Anmol/Sanchit).
    await db.query(`UPDATE installation_requests SET owner = CASE WHEN random() < 0.5 THEN 'Anmol' ELSE 'Sanchit' END WHERE owner IS NULL`);
    await db.query(`UPDATE support_tickets        SET owner = CASE WHEN random() < 0.5 THEN 'Anmol' ELSE 'Sanchit' END WHERE owner IS NULL`);
    // Seed baseline events for existing rows: "opened" at created_at, and the
    // current status approximated at updated_at (so the matrix has data to start).
    await db.query(`
      INSERT INTO status_events (entity_type, entity_id, ref, owner, status, changed_by, changed_at)
        SELECT 'installation', i.id, i.ref, i.owner, 'new', 'backfill', i.created_at FROM installation_requests i
         WHERE NOT EXISTS (SELECT 1 FROM status_events se WHERE se.entity_type='installation' AND se.entity_id=i.id)`);
    await db.query(`
      INSERT INTO status_events (entity_type, entity_id, ref, owner, status, changed_by, changed_at)
        SELECT 'ticket', t.id, t.ref, t.owner, 'open', 'backfill', t.created_at FROM support_tickets t
         WHERE NOT EXISTS (SELECT 1 FROM status_events se WHERE se.entity_type='ticket' AND se.entity_id=t.id)`);
    await db.query(`
      INSERT INTO status_events (entity_type, entity_id, ref, owner, status, changed_by, changed_at)
        SELECT 'installation', i.id, i.ref, i.owner, i.status, 'backfill', i.updated_at FROM installation_requests i
         WHERE i.status <> 'new' AND NOT EXISTS (SELECT 1 FROM status_events se WHERE se.entity_type='installation' AND se.entity_id=i.id AND se.status=i.status)`);
    await db.query(`
      INSERT INTO status_events (entity_type, entity_id, ref, owner, status, changed_by, changed_at)
        SELECT 'ticket', t.id, t.ref, t.owner, t.status, 'backfill', t.updated_at FROM support_tickets t
         WHERE t.status <> 'open' AND NOT EXISTS (SELECT 1 FROM status_events se WHERE se.entity_type='ticket' AND se.entity_id=t.id AND se.status=t.status)`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] owner + status_events:', err.message);
  }
  try {
    // Payments WE make per installation/ticket (technician payout, parts, travel…).
    await db.query(`
      CREATE TABLE IF NOT EXISTS entity_payments (
        id          BIGSERIAL PRIMARY KEY,
        entity_type TEXT NOT NULL,          -- 'installation' | 'ticket'
        entity_id   UUID NOT NULL,
        ref         TEXT,
        amount      NUMERIC NOT NULL,
        reason      TEXT,
        created_by  TEXT,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_entity_payments ON entity_payments(entity_type, entity_id, created_at)`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] entity_payments:', err.message);
  }
  try {
    // Team board (internal Jira-style task board) + its comments.
    await db.query(`CREATE SEQUENCE IF NOT EXISTS board_task_seq`);
    await db.query(`
      CREATE TABLE IF NOT EXISTS board_tasks (
        id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        key         TEXT UNIQUE NOT NULL,
        title       TEXT NOT NULL,
        description TEXT,
        status      TEXT NOT NULL DEFAULT 'todo',      -- todo | in_progress | review | done
        priority    TEXT NOT NULL DEFAULT 'medium',    -- low | medium | high | urgent
        assignee    TEXT,                              -- Anmol | Sanchit | null
        created_by  TEXT,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await db.query(`
      CREATE TABLE IF NOT EXISTS board_comments (
        id         BIGSERIAL PRIMARY KEY,
        task_id    UUID NOT NULL REFERENCES board_tasks(id) ON DELETE CASCADE,
        author     TEXT,
        body       TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_board_tasks_status ON board_tasks(status, updated_at DESC)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_board_comments_task ON board_comments(task_id, created_at)`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] board:', err.message);
  }
  try {
    // Installation booking payment (Cashfree): ₹500 online prepaid / ₹550 COD.
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS payment_method      TEXT`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS payment_amount      NUMERIC`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS payment_status      TEXT DEFAULT 'pending'`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS cashfree_order_id   TEXT`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS cashfree_payment_id TEXT`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS paid_at             TIMESTAMPTZ`);
    // Optional Amazon invoice PDF, stored privately in Google Cloud Storage.
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS invoice_name        TEXT`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS invoice_url         TEXT`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS invoice_filename    TEXT`);
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS invoice_uploaded_at TIMESTAMPTZ`);
    // Shareable "complete your payment" link token (unguessable); backfill existing rows.
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS pay_token TEXT`);
    await db.query(`UPDATE installation_requests SET pay_token = md5(random()::text || id::text || clock_timestamp()::text) WHERE pay_token IS NULL`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] installation payment cols:', err.message);
  }
  try {
    // Where a request's coordinates came from: pin (user), geocoded (address), pincode (centroid).
    await db.query(`ALTER TABLE installation_requests ADD COLUMN IF NOT EXISTS geo_source TEXT`);
    // Pincode → centroid cache (self-populated by the geocoder; offline + free thereafter).
    await db.query(`
      CREATE TABLE IF NOT EXISTS pincode_geo (
        pincode    TEXT PRIMARY KEY,
        lat        NUMERIC NOT NULL,
        lng        NUMERIC NOT NULL,
        source     TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] geo_source/pincode_geo:', err.message);
  }

  // Technicians' TDS meter readings, taken when they finish a job (powers the website TDS estimate)
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS water_readings (
        id            BIGSERIAL PRIMARY KEY,
        job_id        UUID,
        unit_id       UUID,
        technician_id UUID,
        pincode       TEXT,
        city          TEXT,
        state         TEXT,
        source        TEXT CHECK (source IN ('borewell','municipal','tanker')),
        tds_ppm       INT NOT NULL CHECK (tds_ppm BETWEEN 5 AND 8000),
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await db.query(`CREATE INDEX IF NOT EXISTS water_readings_pincode_idx ON water_readings (pincode)`);
    await db.query(`CREATE INDEX IF NOT EXISTS water_readings_city_idx ON water_readings (lower(city), lower(state))`);
    await water.ensureSchema();
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] water_readings:', err.message);
  }

  // Messages from the Contact page (Admin > Website Leads). Was missing after the move to Google Cloud, so messages were lost.
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS website_leads (
        id           BIGSERIAL PRIMARY KEY,
        name         TEXT NOT NULL,
        phone        TEXT NOT NULL,
        email        TEXT,
        enquiry_type TEXT,
        city         TEXT,
        rating       INTEGER,
        message      TEXT NOT NULL,
        source       TEXT,
        status       TEXT NOT NULL DEFAULT 'new',      -- new | contacted | converted | closed
        notes        TEXT,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await db.query(`CREATE INDEX IF NOT EXISTS website_leads_created_idx ON website_leads (created_at DESC)`);
    await db.query('ALTER TABLE website_leads ADD COLUMN IF NOT EXISTS owner TEXT');
    await db.query(`UPDATE website_leads SET owner = ($1::text[])[nextval('owner_rr_seq') % ${owners.OWNERS.length} + 1] WHERE owner IS NULL`, [owners.OWNERS]);   // from before leads had owners
    await callback.ensureSchema();
    await wlComments.ensureSchema();
  } catch (err) {
    console.error('[SCHEMA_MIGRATE] website_leads:', err.message);
  }

  // "Installed in N+ homes" badge number on each product (0 = hidden)
  try { await homesBadge.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] products.homes_installed:', err.message); }

  // Reviews from the review link
  try { await reviews.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] shop_reviews:', err.message); }

  // Google sign-in for customers, and private order links
  try { await shopAuth.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] shop_customers google:', err.message); }

  // Coupons, and the coupon on each order
  try { await coupons.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] shop_coupons:', err.message); }

  // Shadowfax bookings (Admin > Shop Orders)
  try { await owners.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] shop_orders.owner:', err.message); }
  try { await courier.ensureSchema(); courier.start(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] courier_bookings:', err.message); }

  // RO in 24 hours (Admin > RO in 24 Hours)
  try { await fastLeads.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] fast_leads:', err.message); }

  // Unfinished checkouts (Admin > Unfinished Checkouts)
  try { await checkoutLeads.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] checkout_leads:', err.message); }

  // Every pincode in India, for the "do you serve my area" check
  ensurePincodes().catch((err) => console.error('[SCHEMA_MIGRATE] india_pincodes:', err.message));

  // Website clicks (Admin > Website Clicks)
  try { await insights.ensureSchema(); }
  catch (err) { console.error('[SCHEMA_MIGRATE] site_events:', err.message); }

  const server = app.listen(PORT, process.env.HOST || '0.0.0.0', () => {
    console.log(`\n🚀 Knite Backend running on http://localhost:${PORT}`);
    console.log(`📱 Simulator: http://localhost:${PORT}/simulator.html`);
    console.log(`🔧 Admin:     http://localhost:${PORT}/admin.html`);
    console.log(`❤️  Health:   http://localhost:${PORT}/api/health\n`);
  });

  // On a restart: first tell Caddy, which holds new requests from then on (infra/Caddyfile), then finish the open ones, such as an order.
  process.once('SIGTERM', () => {
    console.log('[STOP] finishing open requests');
    stopping = true;
    setTimeout(() => server.close(() => process.exit(0)), 1200);
    setTimeout(() => process.exit(0), 8000);      // docker kills the process after 10 s
  });

  // Start background cron jobs
  crons.startAll();

  // Safety-claim images lifecycle: purge images older than the retention window,
  // on boot and once a day.
  safetyClaims.cleanupExpired();
  setInterval(() => safetyClaims.cleanupExpired(), 24 * 60 * 60 * 1000);
}

start().catch(console.error);
