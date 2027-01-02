/**
 * Knite Shop controller — products, cart server-validation, orders.
 * Designed for guest checkout (no login required).
 */
const crypto = require('crypto');
const path = require('path');
const db = require('../db');
const { normalizePhone } = require('./shopAuthController');
const wa = require('../services/whatsappService');
const { alertOwned, ownOrder, normOwner } = require('../services/owners');
const { orderEmail } = require('../services/orderEmail');
const invoiceGen = require('../services/invoiceGenerator');
const insights = require('./insightsController');
const leads = require('./checkoutLeadsController');
const meta = require('../services/metaConversions');
const coupons = require('./couponController');

const GST_RATE = 18;          // % default
const FREE_SHIPPING_OVER = 0;  // ₹0 = free shipping for everyone (no surprises at checkout)
const UNPAID_PER_HOUR = 5;      // unpaid orders allowed per mobile number
const FLAT_SHIPPING = 0;       // ₹0 — included in price for now

// Cash on delivery. SHOP_COD=off in .env switches it off everywhere; SHOP_COD_MAX changes the largest order it is offered for.
const COD_MAX = process.env.SHOP_COD === 'off' ? 0 : Number(process.env.SHOP_COD_MAX) || 25000;
const COD_OPEN = 2;              // cash on delivery orders a mobile number can have on the way at one time
const codOk = (total) => Number(total) > 0 && Number(total) <= COD_MAX;

// ─────────────────────────────────────────────────────────
// PUBLIC: Products
// ─────────────────────────────────────────────────────────

/** GET /api/shop/products — list active products, public */
async function listProducts(req, res) {
  try {
    const { featured } = req.query;
    const filter = featured === '1' ? 'AND is_featured = TRUE' : '';
    const r = await db.query(
      `SELECT p.id, p.slug, p.sku, p.name, p.short_desc, p.brand, p.category,
              p.mrp, p.selling_price, p.gst_rate, p.capacity_litres, p.warranty_months,
              p.features, p.specs, p.images, p.stock, p.is_featured,
              COALESCE(rv.cnt,0)::int  AS review_count,
              COALESCE(rv.avg,0)::float AS rating_avg
       FROM products p
       LEFT JOIN (
         SELECT product_id, COUNT(*) cnt, ROUND(AVG(rating)::numeric, 2) avg
         FROM shop_reviews WHERE status = 'published' AND NOT COALESCE((to_jsonb(shop_reviews)->>'test')::boolean, false)
         GROUP BY product_id
       ) rv ON rv.product_id = p.id
       WHERE p.is_active = TRUE ${filter}
       ORDER BY p.sort_order ASC, p.id ASC`
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[SHOP] listProducts:', err);
    res.status(500).json({ error: 'Failed to load products' });
  }
}

/** GET /api/shop/products/:slug — single product by slug */
async function getProduct(req, res) {
  try {
    const r = await db.query(
      `SELECT p.*,
              COALESCE(rv.cnt,0)::int   AS review_count,
              COALESCE(rv.avg,0)::float AS rating_avg
       FROM products p
       LEFT JOIN (
         SELECT product_id, COUNT(*) cnt, ROUND(AVG(rating)::numeric, 2) avg
         FROM shop_reviews WHERE status = 'published' AND NOT COALESCE((to_jsonb(shop_reviews)->>'test')::boolean, false)
         GROUP BY product_id
       ) rv ON rv.product_id = p.id
       WHERE p.slug = $1 AND p.is_active = TRUE LIMIT 1`,
      [req.params.slug]
    );
    if (!r.rows.length) return res.status(404).json({ error: 'Product not found' });
    res.json(r.rows[0]);
  } catch (err) {
    console.error('[SHOP] getProduct:', err);
    res.status(500).json({ error: 'Failed to load product' });
  }
}

// ─────────────────────────────────────────────────────────
// PUBLIC: Cart validation + Checkout
// ─────────────────────────────────────────────────────────

/**
 * POST /api/shop/cart/validate
 * Body: { items: [{ slug, quantity }], coupon, payment_method, test }
 * Returns server-verified prices + totals (clients can't be trusted with prices).
 */
async function validateCart(req, res) {
  try {
    const { items = [] } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' });
    }

    const slugs = items.map(i => i.slug);
    const r = await db.query(
      `SELECT id, slug, sku, name, category, selling_price, gst_rate, stock, images
       FROM products
       WHERE slug = ANY($1::text[]) AND is_active = TRUE`,
      [slugs]
    );

    const bySlug = Object.fromEntries(r.rows.map(p => [p.slug, p]));
    const verified = [];
    let subtotal = 0;
    let tax = 0;

    // The coupon, and the ones we can suggest. Prices in `items` stay before the discount; the totals are after it.
    const rows = items.filter((i) => bySlug[i.slug]).map((i) => ({ item: i, p: bySlug[i.slug], qty: Math.max(1, Math.min(parseInt(i.quantity) || 1, 5)) }));
    const lines = rows.map(({ p, qty }) => ({ id: p.id, category: p.category, gross: +(p.selling_price * qty).toFixed(2) }));
    const method = req.body.payment_method === 'cod' ? 'cod' : 'online';
    const coupon = req.body.coupon && lines.length ? await coupons.apply(db, req.body.coupon, lines, { method, test: req.body.test === true }) : null;

    for (const [n, { p, qty }] of rows.entries()) {
      const lineNet  = +(lines[n].gross - (coupon?.ok ? coupon.each[n] : 0)).toFixed(2);
      // GST in India for water purifiers is 18% — price is treated as inclusive.
      // Compute the tax portion for invoicing transparency.
      const lineTax  = +((lineNet * p.gst_rate) / (100 + Number(p.gst_rate))).toFixed(2);
      const lineBase = +(lineNet - lineTax).toFixed(2);
      verified.push({
        product_id:    p.id,
        slug:          p.slug,
        sku:           p.sku,
        name:          p.name,
        image:         (p.images && p.images[0]) || null,
        quantity:      qty,
        unit_price:    +p.selling_price,
        line_base:     lineBase,
        line_tax:      lineTax,
        line_total:    lines[n].gross,
        in_stock:      p.stock > 0,
        gst_rate:      +p.gst_rate,
      });
      subtotal += lineBase;
      tax      += lineTax;
    }

    const total = +(subtotal + tax + FLAT_SHIPPING).toFixed(2);
    res.json({
      items: verified,
      subtotal: +subtotal.toFixed(2),
      tax: +tax.toFixed(2),
      shipping: FLAT_SHIPPING,
      total,
      currency: 'INR',
      items_total: +lines.reduce((t, l) => t + l.gross, 0).toFixed(2),
      discount: coupon?.ok ? coupon.off : 0,
      coupon: coupon && (coupon.ok ? { ok: true, code: coupon.code, text: coupon.text } : { ok: false, code: coupon.code, error: coupon.error }),
      coupons_on: await coupons.anyLive(req.body.test === true),
      offers: coupon?.ok ? [] : await coupons.cartOffers(lines, method),
      cod: codOk(total), cod_max: COD_MAX,
    });
  } catch (err) {
    console.error('[SHOP] validateCart:', err);
    res.status(500).json({ error: 'Cart validation failed' });
  }
}

/**
 * POST /api/shop/orders — place an order. Signing in is optional; the mobile number is required.
 * Body: {
 *   items: [{ slug, quantity }],
 *   customer: { name, email, phone },
 *   shipping_address: { line1, line2, city, state, pincode, country },
 *   payment_method: 'online' | 'cod',
 *   notes
 * }
 */
async function placeOrder(req, res) {
  const client = await db.pool.connect();
  try {
    const { items = [], customer = {}, shipping_address = {}, notes } = req.body;
    const payment_method = req.body.payment_method === 'cod' ? 'cod' : 'online';

    // Basic validation
    if (!items.length) return res.status(400).json({ error: 'Cart is empty' });
    if (!customer.name || !customer.phone)
      return res.status(400).json({ error: 'Your name and mobile number are required' });
    if (!shipping_address.line1 || !shipping_address.city || !shipping_address.state || !shipping_address.pincode)
      return res.status(400).json({ error: 'Complete shipping address is required' });

    // This text ends up in the admin panel and WhatsApp messages: keep it plain
    customer.name = String(customer.name).replace(/[<>"]/g, '').trim().slice(0, 100);
    if (!customer.name) return res.status(400).json({ error: 'Enter your full name' });
    const phone10 = normalizePhone(customer.phone);
    if (!phone10) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number' });
    // Optional second number for the courier or technician. It is never used to look up orders.
    // The optional boxes never stop an order: a wrong second number or email is left out.
    let altPhone = normalizePhone(customer.alt_phone) || null;
    if (altPhone === phone10) altPhone = null;
    let email = String(customer.email || '').trim().toLowerCase().slice(0, 255);
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) email = '';
    const visit = insights.visitId(req.body.visit), test = leads.isTest(customer.name, req.body.test);
    if (!/^[1-9]\d{5}$/.test(String(shipping_address.pincode).trim())) return res.status(400).json({ error: 'Enter a valid 6-digit pincode' });
    if (!Array.isArray(items) || items.length > 30) return res.status(400).json({ error: 'Too many items' });
    const recent = await client.query(
      `SELECT COUNT(*)::int AS c FROM shop_orders WHERE customer_phone = $1 AND payment_status <> 'paid' AND created_at > NOW() - INTERVAL '1 hour'`, [phone10]);
    if (recent.rows[0].c >= UNPAID_PER_HOUR) return res.status(429).json({ error: 'Too many unpaid orders for this number. Please try again in an hour or call us on +91 91960 68335.', reason: 'limit' });

    if (payment_method === 'cod' && await openCod(client, phone10) >= COD_OPEN) return res.status(429).json({ error: COD_BUSY, reason: 'limit' });

    // Re-validate cart server-side (don't trust client prices)
    const slugs = items.map(i => i.slug);
    const pr = await client.query(
      `SELECT id, slug, sku, name, category, selling_price, gst_rate, hsn_code, stock
       FROM products
       WHERE slug = ANY($1::text[]) AND is_active = TRUE`,
      [slugs]
    );
    const bySlug = Object.fromEntries(pr.rows.map(p => [p.slug, p]));

    await client.query('BEGIN');

    let subtotal = 0, tax = 0, total = 0;
    const orderItems = [];

    // The coupon is worked out again here, with its row locked so a limit can't be passed by two orders at once
    let coupon = null;
    if (req.body.coupon) {
      const lines = items.map((i) => ({ p: bySlug[i.slug], qty: Math.max(1, Math.min(parseInt(i.quantity) || 1, 5)) })).map(({ p, qty }) => ({ id: p?.id, category: p?.category, gross: p ? +(p.selling_price * qty).toFixed(2) : 0 }));
      coupon = await coupons.apply(client, req.body.coupon, lines, { phone: phone10, method: payment_method, test, lock: true });
      if (!coupon.ok) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: coupon.error, coupon: true });
      }
    }

    for (const [n, item] of items.entries()) {
      const p = bySlug[item.slug];
      if (!p) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Product not available: ${item.slug}`, reason: 'stock' });
      }
      const qty = Math.max(1, Math.min(parseInt(item.quantity) || 1, 5));
      if (p.stock < qty) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Only ${p.stock} units in stock for ${p.name}`, reason: 'stock' });
      }
      const lineOff  = coupon ? coupon.each[n] : 0;
      const lineNet  = +(p.selling_price * qty - lineOff).toFixed(2);
      const lineTax  = +((lineNet * p.gst_rate) / (100 + Number(p.gst_rate))).toFixed(2);
      const lineBase = +(lineNet - lineTax).toFixed(2);
      subtotal += lineBase;
      tax      += lineTax;
      total    += lineNet;
      orderItems.push({
        product_id:    p.id,
        product_name:  p.name,
        product_sku:   p.sku,
        unit_price:    p.selling_price,
        quantity:      qty,
        line_subtotal: lineBase,
        line_tax:      lineTax,
        line_total:    lineNet,
        line_discount: lineOff,
        hsn_code:      p.hsn_code,
        gst_rate:      p.gst_rate,
      });
    }

    total = +(total + FLAT_SHIPPING).toFixed(2);
    if (payment_method === 'cod' && !codOk(total)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: COD_MAX ? `Cash on delivery is available for orders up to ₹${COD_MAX.toLocaleString('en-IN')}. Please pay online` : 'Cash on delivery isn’t available just now. Please pay online' });
    }

    // Generate order number — KN-YY-NNNNN
    const seqR = await client.query(`SELECT nextval('shop_order_seq') AS n`);
    const yy = new Date().getFullYear().toString().slice(-2);
    const order_number = `KN-${yy}-${String(seqR.rows[0].n).padStart(5, '0')}`;

    // Link to logged-in customer if a shop session is active
    const customerId = req.shopCustomer ? req.shopCustomer.id : null;
    const accessKey = crypto.randomBytes(18).toString('hex');   // private link to this order, for buyers who don't sign in

    // Insert order
    const oR = await client.query(
      `INSERT INTO shop_orders
         (order_number, customer_id, customer_name, customer_email, customer_phone,
          subtotal, tax_amount, shipping_amount, total_amount,
          shipping_address, payment_method, payment_status, status, notes, access_key, alt_phone, visit, test, ad_info,
          discount_amount, coupon_id, coupon_code, coupon_online)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,'pending','pending',$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       RETURNING id, order_number, total_amount, created_at, customer_phone, customer_email, test, ad_info`,
      [
        order_number,
        customerId,
        customer.name.trim(),
        email,
        phone10,
        +subtotal.toFixed(2),
        +tax.toFixed(2),
        FLAT_SHIPPING,
        total,
        JSON.stringify({ ...shipping_address, full_name: customer.name, phone: phone10 }),
        payment_method,
        notes ? String(notes).slice(0, 1000) : null,
        accessKey,
        altPhone,
        visit,
        test,
        meta.adInfo(req),
        coupon ? coupon.off : 0,
        coupon ? coupon.id : null,
        coupon ? coupon.code : null,
        !!coupon?.online_only,
      ]
    );
    const order = oR.rows[0];

    // If logged in, update customer aggregates
    if (customerId) {
      await client.query(
        `UPDATE shop_customers
            SET total_orders = total_orders + 1,
                total_spent  = total_spent + $1,
                updated_at   = NOW()
          WHERE id = $2`,
        [total, customerId]
      );
      // Remember the number for the next order
      await client.query(`UPDATE shop_customers SET contact_phone = $1 WHERE id = $2 AND phone IS NULL`, [phone10, customerId]);
    }

    // Insert items. An online order takes its stock when the payment arrives (paymentController), so abandoned checkouts don't use it up.
    for (const it of orderItems) {
      await client.query(
        `INSERT INTO shop_order_items
          (order_id, product_id, product_name, product_sku, unit_price,
           quantity, line_subtotal, line_tax, line_total, hsn_code, gst_rate, line_discount)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [order.id, it.product_id, it.product_name, it.product_sku, it.unit_price,
         it.quantity, it.line_subtotal, it.line_tax, it.line_total, it.hsn_code, it.gst_rate, it.line_discount]
      );
    }

    // A cash on delivery order is final as soon as it is placed, so it takes its stock now
    if (payment_method === 'cod' && !await takeStock(client, order.id)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Sorry, this just went out of stock', reason: 'stock' });
    }

    await client.query('COMMIT');

    console.log(`[SHOP] order placed ${order.order_number} total=₹${total} method=${payment_method}${test ? ' TEST' : ''}`);
    insights.record(visit, 'order_created', { order_id: order.id, method: payment_method }, test);
    if (payment_method === 'cod') meta.purchase(order);   // counted when it is placed; an online order when it is paid (paymentController)

    // For online orders the customer's email and WhatsApp confirmation go out once the payment arrives.
    const summary = orderItems.map(i => `• ${i.product_name} × ${i.quantity}`).join('\n');

    // In the background: the customer does not wait for it
    const linked = leads.linkOrder(phone10, order.id);
    ownOrder(order.id, phone10).then((owner) => alertOwned('order', { owner }, [
      `🛒 *${test ? 'TEST: ' : ''}${payment_method === 'cod' ? 'New cash on delivery order' : 'New order started, payment pending'} — ${order.order_number}*`,
      `${customer.name}${email ? ' · ' + email : ''} · +91${phone10}${altPhone ? ' · alternate +91' + altPhone : ''}`,
      `Total: ₹${total.toLocaleString('en-IN')}${coupon ? ` after ₹${coupon.off} off with ${coupon.code}` : ''} · ${payment_method.toUpperCase()}`,
      `Items:\n${summary}`,
      `Address: ${shipping_address.line1}, ${shipping_address.city} ${shipping_address.pincode}`,
    ])).then(() => linked).then(() => payment_method === 'cod' && leads.ordered(order.id)).catch((e) => console.error('[SHOP] owner:', e.message));

    if (payment_method === 'cod') orderEmail(order.id, 'placed');

    res.json({
      ok: true,
      order_id: order.id,
      order_number: order.order_number,
      total: order.total_amount,
      order_key: accessKey,
      tracking_url: `/order.html?id=${order.id}&key=${accessKey}`,
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('[SHOP] placeOrder:', err);
    res.status(500).json({ error: err.message || 'Order placement failed' });
  } finally {
    client.release();
  }
}

// ── Cash on delivery and stock ──
const COD_BUSY = 'You already have cash on delivery orders on the way. Please pay online, or call us on +91 91960 68335';
const openCod = async (q, phone) => (await q.query(
  `SELECT COUNT(*)::int AS c FROM shop_orders WHERE customer_phone = $1 AND payment_method = 'cod' AND payment_status <> 'paid' AND status NOT IN ('delivered','cancelled')`, [phone])).rows[0].c;

// Takes an order's items out of stock, once. Returns false, and the caller must roll back, when there isn't enough left.
// force: the customer has already paid, so the order stands whatever the count says.
async function takeStock(client, orderId, force) {
  const mine = await client.query(`UPDATE shop_orders SET stock_taken = true WHERE id = $1 AND NOT stock_taken`, [orderId]);
  if (!mine.rowCount) return true;
  const need = await client.query(`SELECT product_id, SUM(quantity)::int AS n FROM shop_order_items WHERE order_id = $1 AND product_id IS NOT NULL GROUP BY 1 ORDER BY 1`, [orderId]);
  for (const x of need.rows) {
    const r = await client.query(`UPDATE products SET stock = GREATEST(stock - $2, 0) WHERE id = $1 AND ($3::boolean OR stock >= $2)`, [x.product_id, x.n, !!force]);
    if (!r.rowCount) return false;
  }
  return true;
}
// A cancelled order gives back what it took
async function returnStock(client, orderId) {
  const mine = await client.query(`UPDATE shop_orders SET stock_taken = false WHERE id = $1 AND stock_taken`, [orderId]);
  if (mine.rowCount) await client.query(
    `UPDATE products p SET stock = p.stock + i.n FROM (SELECT product_id, SUM(quantity)::int AS n FROM shop_order_items WHERE order_id = $1 GROUP BY 1) i WHERE p.id = i.product_id`, [orderId]);
}

// An unpaid online order can become cash on delivery, for example after the payment didn't go through
const canSwitch = (o) => o.payment_method === 'online' && !o.coupon_online && ['pending', 'failed'].includes(o.payment_status) && o.status === 'pending' && codOk(o.total_amount) && Date.now() - new Date(o.created_at) < 24 * 3600 * 1000;

/** POST /api/shop/orders/:id/cod { order_key } → pay in cash instead */
async function switchToCod(req, res) {
  const client = await db.pool.connect();
  try {
    const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
    await client.query('BEGIN');
    const o = (await client.query('SELECT * FROM shop_orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
    const stop = async (code, error) => { await client.query('ROLLBACK'); res.status(code).json({ error }); };
    if (!o || !ownsOrder(o, req, req.body?.order_key)) return await stop(404, 'Order not found');
    if (o.payment_method === 'cod') { await client.query('ROLLBACK'); return res.json({ ok: true }); }
    if (!canSwitch(o)) return await stop(409, 'This order can’t be changed to cash on delivery. Refresh the page to see its status');
    if (await openCod(client, o.customer_phone) >= COD_OPEN) return await stop(429, COD_BUSY);
    const spent = await coupons.stillGood(client, id);
    if (spent) return await stop(409, spent);
    await client.query(`UPDATE shop_orders SET payment_method = 'cod', payment_status = 'pending', updated_at = NOW() WHERE id = $1`, [id]);
    if (!await takeStock(client, id)) return await stop(400, 'Sorry, this just went out of stock');
    await client.query('COMMIT');
    insights.record(o.visit, 'order_created', { order_id: id, method: 'cod' }, o.test);
    meta.purchase(o);
    alertOwned('order', o, [`🛒 *${o.test ? 'TEST: ' : ''}Changed to cash on delivery — ${o.order_number}*`, `${o.customer_name} · +91${o.customer_phone}`, `Total: ₹${Number(o.total_amount).toLocaleString('en-IN')}`]);
    orderEmail(id, 'placed');
    leads.ordered(id);
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[SHOP] switchToCod:', err);
    res.status(500).json({ error: 'Could not change the order just now' });
  } finally { client.release(); }
}

// Who may see everything about an order: the signed-in customer it belongs to, or whoever holds its private link.
function ownsOrder(order, req, key) {
  const c = req.shopCustomer;
  if (c && (order.customer_id === c.id || (order.customer_id === null && c.phone && order.customer_phone === c.phone))) return true;
  const a = Buffer.from(String(order.access_key || '')), b = Buffer.from(String(key || ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

const STATUS_COLS = `id, order_number, status, payment_status, payment_method, created_at, paid_at, shipped_at, delivered_at, tracking_number, shipping_carrier`;
const ITEMS = (cols) => `(SELECT json_agg(json_build_object(${cols}) ORDER BY id) FROM shop_order_items WHERE order_id = o.id) AS items`;

/**
 * GET /api/shop/orders/:id   (signed in, or ?key= from the private link) → everything about the order
 * GET /api/shop/orders/:id?phone=   (links sent before Dec 2026)          → status only
 */
async function getOrderForCustomer(req, res) {
  try {
    const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const r = await db.query(
      `SELECT ${STATUS_COLS}, customer_id, access_key, customer_name, customer_email, customer_phone, alt_phone, shipping_address,
              subtotal, tax_amount, shipping_amount, total_amount, discount_amount, coupon_code, coupon_online, invoice_number, invoice_url,
              ${ITEMS(`'product_name', product_name, 'quantity', quantity, 'line_total', line_total, 'line_discount', line_discount`)}
         FROM shop_orders o WHERE id = $1`, [id]);
    const o = r.rows[0];
    if (o && ownsOrder(o, req, req.query.key)) {
      const { access_key, customer_id, ...rest } = o;
      return res.json({ ...rest, full: true, can_cod: canSwitch(o) });
    }
    if (o && normalizePhone(req.query.phone) === o.customer_phone) return res.json(statusOnly(o));
    res.status(404).json({ error: 'Order not found' });
  } catch (err) {
    console.error('[SHOP] getOrderForCustomer:', err);
    res.status(500).json({ error: 'Failed to load order' });
  }
}

const statusOnly = (o) => ({
  id: o.id, order_number: o.order_number, status: o.status, payment_status: o.payment_status, payment_method: o.payment_method,
  created_at: o.created_at, paid_at: o.paid_at, shipped_at: o.shipped_at, delivered_at: o.delivered_at,
  tracking_number: o.tracking_number, shipping_carrier: o.shipping_carrier,
  items: (o.items || []).map((i) => ({ product_name: i.product_name, quantity: i.quantity })),
});

/** POST /api/shop/track { phone } → status of the orders on a mobile number. No name, address, email or amounts. */
async function trackByPhone(req, res) {
  try {
    const phone = normalizePhone(req.body?.phone);
    if (!phone) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number' });
    const r = await db.query(
      `SELECT ${STATUS_COLS}, ${ITEMS(`'product_name', product_name, 'quantity', quantity`)}
         FROM shop_orders o
        WHERE customer_phone = $1 AND NOT (payment_method = 'online' AND payment_status IN ('pending','failed') AND created_at < NOW() - INTERVAL '2 days')
        ORDER BY created_at DESC LIMIT 20`, [phone]);
    res.json({ orders: r.rows.map(statusOnly) });
  } catch (err) {
    console.error('[SHOP] trackByPhone:', err);
    res.status(500).json({ error: 'Could not look up orders just now' });
  }
}

/** GET /api/shop/orders/:id/invoice?key= → the GST invoice PDF, for the owner of the order only */
async function orderInvoice(req, res) {
  try {
    const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const r = await db.query(`SELECT id, order_number, customer_id, customer_phone, access_key, status, payment_status, invoice_url FROM shop_orders WHERE id = $1`, [id]);
    const o = r.rows[0];
    if (!o || !ownsOrder(o, req, req.query.key)) return res.status(404).json({ error: 'Order not found' });
    if (o.payment_status !== 'paid' && o.status !== 'delivered') return res.status(403).json({ error: 'The invoice is ready once the payment is confirmed.' });
    const url = o.invoice_url || (await invoiceGen.generateInvoiceForOrder(o.id)).invoice_url;
    res.set('Cache-Control', 'private, no-store');
    res.download(path.join(process.env.UPLOAD_DIR || '/app/uploads', 'invoices', path.basename(url)), `KNITE-Invoice-${o.order_number}.pdf`);
  } catch (err) {
    console.error('[SHOP] orderInvoice:', err);
    res.status(500).json({ error: 'Could not prepare the invoice just now' });
  }
}

// ─────────────────────────────────────────────────────────
// ADMIN: Products + Orders management
// ─────────────────────────────────────────────────────────

async function adminListProducts(req, res) {
  const r = await db.query(
    `SELECT id, slug, sku, name, brand, category, mrp, selling_price, stock,
            is_active, is_featured, sort_order, created_at, updated_at
     FROM products ORDER BY sort_order ASC, id ASC`
  );
  res.json(r.rows);
}

async function adminUpdateProduct(req, res) {
  try {
    const { id } = req.params;
    const allowed = ['name','short_desc','long_desc','mrp','selling_price','stock','is_active','is_featured','sort_order'];
    const sets = [];
    const vals = [];
    for (const k of allowed) {
      if (req.body[k] !== undefined) { sets.push(`${k} = $${sets.length + 1}`); vals.push(req.body[k]); }
    }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
    vals.push(id);
    await db.query(`UPDATE products SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length}`, vals);
    res.json({ ok: true });
  } catch (err) {
    console.error('[SHOP] adminUpdateProduct:', err);
    res.status(500).json({ error: err.message });
  }
}

async function adminListOrders(req, res) {
  const { status, tests, limit = 100 } = req.query, owner = normOwner(req.query.owner);
  const params = [], conds = [];
  // 'active' = still needs something from us. An online order nobody paid for is left out after 2 days; it is in Unfinished Checkouts.
  if (status === 'active') conds.push(`status IN ('pending','confirmed','processing','shipped') AND (payment_method = 'cod' OR payment_status = 'paid' OR created_at > now() - interval '2 days')`);
  else if (status) { params.push(status); conds.push(`status = $${params.length}`); }
  if (tests === '0') conds.push('NOT COALESCE(test, false)');
  if (owner) { params.push(owner); conds.push(`owner = $${params.length}`); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const r = await db.query(
    `SELECT id, order_number, customer_name, customer_email, customer_phone, alt_phone, test,
            subtotal, tax_amount, shipping_amount, total_amount, discount_amount, coupon_code,
            status, payment_status, payment_method, owner,
            tracking_number, shipping_carrier, created_at, courier, tech
     FROM shop_orders
     LEFT JOIN LATERAL (SELECT json_build_object('state', b.state, 'awb', b.awb, 'status', b.status, 'text', b.status_text, 'expected_at', b.expected_at, 'checked_at', b.updated_at) AS courier
       FROM courier_bookings b WHERE b.order_id = shop_orders.id ORDER BY b.id DESC LIMIT 1) latest ON true
     LEFT JOIN LATERAL (SELECT json_build_object('name', a.tech_name, 'status', i.status, 'told', i.notified_at IS NOT NULL) AS tech
       FROM installation_requests i JOIN installation_assignments a ON a.installation_id = i.id
       WHERE i.order_ref = shop_orders.order_number AND i.status <> 'cancelled' ORDER BY a.assigned_at DESC LIMIT 1) who ON true ${where}
     ORDER BY created_at DESC LIMIT ${parseInt(limit) || 100}`,
    params
  );
  res.json(r.rows);
}

async function adminGetOrder(req, res) {
  const { id } = req.params;
  const oR = await db.query(`SELECT * FROM shop_orders WHERE id = $1`, [id]);
  if (!oR.rows.length) return res.status(404).json({ error: 'Order not found' });
  delete oR.rows[0].access_key; delete oR.rows[0].ad_info;
  const iR = await db.query(`SELECT * FROM shop_order_items WHERE order_id = $1 ORDER BY id ASC`, [id]);
  res.json({ ...oR.rows[0], items: iR.rows });
}

async function adminUpdateOrder(req, res) {
  const client = await db.pool.connect();
  try {
    const { id } = req.params;
    const allowed = ['status','payment_status','tracking_number','shipping_carrier','admin_notes'];
    const sets = [];
    const vals = [];
    for (const k of allowed) {
      if (req.body[k] !== undefined) { sets.push(`${k} = $${sets.length + 1}`); vals.push(req.body[k]); }
    }
    const owner = normOwner(req.body.owner);
    if (owner) { sets.push(`owner = $${sets.length + 1}`); vals.push(owner); }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });

    // Auto-stamp transition timestamps
    if (req.body.status === 'shipped')   sets.push(`shipped_at   = COALESCE(shipped_at,   NOW())`);
    if (req.body.status === 'delivered') sets.push(`delivered_at = COALESCE(delivered_at, NOW())`);
    if (req.body.status === 'cancelled') sets.push(`cancelled_at = COALESCE(cancelled_at, NOW())`);

    await client.query('BEGIN');
    const was = (await client.query('SELECT * FROM shop_orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!was) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    // Cash on delivery: the courier hands it over against the cash, so delivered means paid
    const cashIn = was.payment_method === 'cod' && req.body.status === 'delivered' && req.body.payment_status === undefined && was.payment_status !== 'paid';
    // ... and a "Delivered" picked by mistake is undone the same way
    const cashOut = was.payment_method === 'cod' && was.status === 'delivered' && was.payment_status === 'paid' && req.body.payment_status === undefined && !['delivered', undefined].includes(req.body.status);
    if (cashIn) sets.push(`payment_status = 'paid'`);
    if (cashOut) sets.push(`payment_status = 'pending'`, 'paid_at = NULL', 'delivered_at = NULL');
    if (req.body.payment_status === 'paid' || cashIn) sets.push(`paid_at = COALESCE(paid_at, NOW())`);

    vals.push(id);
    const r = await client.query(
      `UPDATE shop_orders SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length}
       RETURNING *`,
      vals
    );
    if (req.body.status === 'cancelled') await returnStock(client, id);
    else if (was.status === 'cancelled' && req.body.status && (was.payment_method === 'cod' || was.payment_status === 'paid') && !await takeStock(client, id)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Not enough stock to open this order again' });
    }
    await client.query('COMMIT');
    if (cashIn) insights.record(was.visit, 'payment_result', { order_id: was.id, result: 'paid' }, was.test);   // Meta was told when it was placed
    const o = r.rows[0];

    // If transition to shipped, notify customer
    if (req.body.status === 'shipped' && o) {
      const trackingMsg = o.tracking_number
        ? `\nTracking: *${o.tracking_number}* (${o.shipping_carrier || 'Courier'})`
        : '';
      wa.sendText(
        '91' + o.customer_phone,
        `📦 *Your Knite order ${o.order_number} is on its way!*${trackingMsg}\n\n` +
        `Track at: https://knite.in/order.html?id=${o.id}${o.access_key ? '&key=' + o.access_key : '&phone=' + o.customer_phone}\n\n` +
        `— Team Knite`,
        { line: 'service' }
      ).catch(() => {});
    }
    if (req.body.status === 'delivered' && o) {
      // 1. Delivery notification
      wa.sendText(
        '91' + o.customer_phone,
        `✅ *Order ${o.order_number} delivered!*\n\n` +
        `Hope you love your new Knite purifier. Need it installed? Book a visit: https://knite.in/support\n` +
        `Installation is free with Edge, Edge Max and Aqua Flux, and ₹500–700 by area for other models.\n\n` +
        `— Team Knite`,
        { line: 'service' }
      ).catch(() => {});

      // 2. Auto-generate GST invoice + send as WhatsApp document (best-effort)
      (async () => {
        try {
          const inv = await invoiceGen.generateInvoiceForOrder(o.id);
          await wa.sendDocument(
            '91' + o.customer_phone,
            inv.file_path,
            {
              filename: `Knite-Invoice-${o.order_number}.pdf`,
              caption: `📄 *Tax Invoice — ${inv.invoice_number}*\n\nYour GST invoice for order ${o.order_number} is attached. Save it for warranty claims and tax records.\n\n— Team Knite`,
              mimeType: 'application/pdf',
              fallbackUrl: inv.invoice_url,
            },
            { line: 'service' }
          );
          await db.query(`UPDATE shop_orders SET invoice_sent_at = NOW() WHERE id = $1`, [o.id]);
          console.log(`[SHOP] invoice ${inv.invoice_number} sent for order ${o.order_number}`);
        } catch (err) {
          console.error(`[SHOP] invoice generation/send failed for order ${o.id}:`, err.message);
        }
      })();
    }

    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[SHOP] adminUpdateOrder:', err);
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
}

module.exports = {
  // public
  listProducts,
  getProduct,
  validateCart,
  placeOrder,
  switchToCod,
  takeStock,
  COD_MAX,
  getOrderForCustomer,
  trackByPhone,
  orderInvoice,
  ownsOrder,
  // admin
  adminListProducts,
  adminUpdateProduct,
  adminListOrders,
  adminGetOrder,
  adminUpdateOrder,
};
