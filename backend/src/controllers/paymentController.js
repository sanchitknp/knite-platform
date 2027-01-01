// ─────────────────────────────────────────────────────────────
// Payment controller — Cashfree integration
// Endpoints:
//   POST /api/shop/payment/create-order  (auth required, expects {order_id})
//   POST /api/shop/payment/verify        (auth required, expects {cf_order_id})
//   POST /api/webhooks/cashfree          (raw body, signature-verified)
// ─────────────────────────────────────────────────────────────
const { pool } = require('../db');
const cf       = require('../services/cashfreeService');
const wa       = require('../services/whatsappService');
const { orderEmail } = require('../services/orderEmail');
const { activity, alertOwned } = require('../services/owners');
const leads = require('./checkoutLeadsController');
const { ownsOrder, takeStock } = require('./shopController');
const insights = require('./insightsController');
const meta = require('../services/metaConversions');
const coupons = require('./couponController');

// Generate the customer-facing return URL after they finish payment on Cashfree's page
function returnUrlFor(order) {
  // Order page; it checks the payment with us again when it loads
  return `https://knite.in/order.html?id=${order.id}&key=${order.access_key || ''}&pay=1`;
}

// The order, if it belongs to the signed-in customer or the private order key was sent
async function ownOrder(req, res, phoneIsEnough) {
  const id = parseInt(req.body.order_id, 10);
  if (!id) { res.status(400).json({ error: 'order_id required' }); return null; }
  const r = await pool.query(
    `SELECT id, order_number, total_amount, customer_id, customer_name, customer_email, customer_phone, payment_status, payment_method, cashfree_order_id, access_key
       FROM shop_orders WHERE id = $1`, [id]);
  // Checking a payment gives nothing away, so there the order's mobile number is enough (links from before the private key)
  const phoneOk = phoneIsEnough && r.rows.length && /^\d{10}$/.test(String(req.body.phone || '')) && String(req.body.phone) === r.rows[0].customer_phone;
  if (!r.rows.length || !(phoneOk || ownsOrder(r.rows[0], req, req.body.order_key))) { res.status(404).json({ error: 'Order not found' }); return null; }
  return r.rows[0];
}

// POST /api/shop/payment/create-order   { order_id }   (uses shop_orders.id)
async function createOrder(req, res) {
  try {
    if (!cf.isConfigured()) {
      return res.status(503).json({ error: 'Online payment is not available just now' });
    }
    const order = await ownOrder(req, res);
    if (!order) return;

    if (order.payment_status === 'paid') {
      return res.status(409).json({ error: 'Order already paid' });
    }
    if (order.payment_method === 'cod') return res.status(409).json({ error: 'This order is cash on delivery. Refresh the page' });

    // Cashfree wants a unique order_id; use our order_number (also short-circuit if we already created one)
    const cfOrderId = order.order_number;

    // Paying again for the same order: Cashfree refuses a second order with the same number, so continue the open one
    const open = order.cashfree_order_id ? await cf.getOrder(cfOrderId).catch(() => null) : null;
    if (open?.order_status === 'PAID') { await markPaid(order.id, open, 'verify'); return res.status(409).json({ error: 'This order is already paid. Refresh the page' }); }
    const spent = await coupons.stillGood(pool, order.id);
    if (spent) return res.status(409).json({ error: spent, coupon: true });
    if (open?.order_status === 'ACTIVE' && open.payment_session_id) {
      return res.json({ ok: true, order_id: order.id, cf_order_id: cfOrderId, payment_session_id: open.payment_session_id, mode: cf.MODE, amount: Number(order.total_amount) });
    }

    const cfOrder = await cf.createOrder({
      orderId: cfOrderId,
      amount: Number(order.total_amount),
      customer: {
        id: order.customer_id ? 'cust_' + order.customer_id : 'guest_' + order.id,
        name: order.customer_name,
        email: order.customer_email,
        phone: order.customer_phone,
      },
      returnUrl: returnUrlFor(order),
      note: `Knite order ${order.order_number}`,
    });

    await pool.query(
      `UPDATE shop_orders
       SET cashfree_order_id = $1, payment_method = 'online', payment_status = 'pending'
       WHERE id = $2`,
      [cfOrder.cf_order_id || cfOrderId, order.id]
    );

    await pool.query(
      `INSERT INTO payment_events (order_id, cashfree_order_id, event_type, source, raw_payload)
       VALUES ($1, $2, 'ORDER_CREATED', 'create', $3)`,
      [order.id, cfOrderId, JSON.stringify(cfOrder)]
    );

    res.json({
      ok: true,
      order_id: order.id,
      cf_order_id: cfOrderId,
      payment_session_id: cfOrder.payment_session_id,
      mode: cf.MODE,
      amount: Number(order.total_amount),
    });
  } catch (err) {
    console.error('[PAYMENT] createOrder:', err);
    res.status(500).json({ error: err.message || 'Could not create payment order' });
  }
}

// POST /api/shop/payment/verify   { order_id }   — server-side verification after redirect
async function verifyPayment(req, res) {
  try {
    if (!cf.isConfigured()) return res.status(503).json({ error: 'Payments unavailable' });
    const order = await ownOrder(req, res, true);
    if (!order) return;

    if (order.payment_status === 'paid') {
      return res.json({ ok: true, payment_status: 'paid' });
    }

    if (order.payment_method === 'cod' && !order.cashfree_order_id) return res.json({ ok: true, payment_status: order.payment_status });

    const cfOrderId = order.order_number;   // the number we gave Cashfree (cashfree_order_id holds their own reference)
    const cfData = await cf.getOrder(cfOrderId);
    // cfData.order_status is "PAID" | "ACTIVE" | "EXPIRED"

    let newStatus = order.payment_status;
    if (cfData.order_status === 'PAID') {
      newStatus = 'paid';
      await markPaid(order.id, cfData, 'verify');
    } else if (cfData.order_status === 'EXPIRED') {
      newStatus = 'failed';
      await pool.query(`UPDATE shop_orders SET payment_status = 'failed' WHERE id = $1 AND payment_method = 'online' AND payment_status <> 'paid'`, [order.id]);
      if (order.payment_status !== 'failed') activity('order', order.id, 'Online payment not completed: the payment page has expired');
    }

    res.json({ ok: true, payment_status: newStatus, cashfree_status: cfData.order_status });
  } catch (err) {
    console.error('[PAYMENT] verify:', err);
    res.status(500).json({ error: err.message || 'Verification failed' });
  }
}

// Helper — marks order paid + triggers WA confirmation + invoice (idempotent)
async function markPaid(orderId, cfData, source) {
  const r = await pool.query(
    `UPDATE shop_orders
     SET payment_status = 'paid',
         payment_method = 'online',   -- also when they had switched to cash on delivery and then paid on the open payment page
         paid_at = COALESCE(paid_at, NOW()),
         cashfree_payment_id = COALESCE(cashfree_payment_id, $2),
         status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END
     WHERE id = $1 AND payment_status != 'paid'
     RETURNING id, order_number, customer_name, customer_email, customer_phone, total_amount, access_key, visit, test, ad_info, owner`,
    [orderId, cfData?.cf_order_id || cfData?.cf_payment_id || null]
  );
  if (!r.rows.length) return false; // already paid

  await takeStock(pool, orderId, true);

  await pool.query(
    `INSERT INTO payment_events (order_id, cashfree_order_id, event_type, source, raw_payload, signature_ok)
     VALUES ($1, $2, 'PAYMENT_SUCCESS', $3, $4, TRUE)`,
    [orderId, cfData?.order_id || null, source, JSON.stringify(cfData)]
  );

  insights.record(r.rows[0].visit, 'payment_result', { order_id: orderId, result: 'paid' }, r.rows[0].test);
  meta.purchase(r.rows[0]);   // tells Meta which ad led to a paid order; does nothing until META_PIXEL_ID and META_CAPI_TOKEN are set

  const paid = r.rows[0];
  alertOwned('order', paid, [`✅ *${paid.test ? 'TEST: ' : ''}Payment received — ${paid.order_number}*`, `${paid.customer_name || 'Customer'} · +91${paid.customer_phone}`, `₹${Number(paid.total_amount).toLocaleString('en-IN')}`]);

  orderEmail(orderId, 'paid');
  leads.ordered(orderId);

  // Fire WhatsApp confirmation + invoice (async, don't block)
  setImmediate(async () => {
    try {
      const orderRow = r.rows[0];
      const phone = orderRow.customer_phone, name = orderRow.customer_name || 'Customer';
      if (phone) {
        await wa.sendText('91' + phone,
          `✅ *Payment received — thank you, ${name}!*\n\n` +
          `Order *${orderRow.order_number}* — ₹${Number(orderRow.total_amount).toLocaleString('en-IN')}\n\n` +
          `Your Knite RO will ship in 2-3 days. Track it any time at https://knite.in/order.html?id=${orderRow.id}${orderRow.access_key ? '&key=' + orderRow.access_key : ''}`,
          { line: 'tech' }
        );
      }
    } catch (e) { console.error('[PAYMENT] WA notify failed:', e.message); }
  });
  return true;
}

// POST /api/webhooks/cashfree   (raw body)
async function cashfreeWebhook(req, res) {
  try {
    const signature = req.headers['x-webhook-signature'];
    const timestamp = req.headers['x-webhook-timestamp'];
    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    const sigOk = cf.verifyWebhookSignature(rawBody, timestamp, signature);

    const event = req.body || {};
    const type  = event.type || event.event_type || 'UNKNOWN';
    const data  = event.data || {};
    const cfOrderId    = data.order?.order_id || data.payment?.order_id || null;
    const cfPaymentId  = data.payment?.cf_payment_id || null;

    await pool.query(
      `INSERT INTO payment_events (cashfree_order_id, cashfree_payment_id, event_type, source, raw_payload, signature_ok)
       VALUES ($1, $2, $3, 'webhook', $4, $5)`,
      [cfOrderId, cfPaymentId, type, JSON.stringify(event), sigOk]
    );

    if (!sigOk) {
      console.warn('[CASHFREE WEBHOOK] signature invalid for', type, cfOrderId);
      // Still return 200 so Cashfree doesn't retry forever; we logged it
      return res.status(200).json({ received: true, signature: false });
    }

    if (!cfOrderId) return res.status(200).json({ received: true });

    // Find our order
    const oR = await pool.query(
      `SELECT id FROM shop_orders
       WHERE cashfree_order_id = $1 OR order_number = $1 LIMIT 1`,
      [cfOrderId]
    );
    if (!oR.rows.length) {
      // Not a shop order — is it an installation payment?
      // Our order_id is `${ref}-${suffix}`, so also match by ref as a safety net.
      const instRef = String(cfOrderId).replace(/-[a-z0-9]+$/i, '');
      const iR = await pool.query(
        `SELECT id FROM installation_requests WHERE cashfree_order_id = $1 OR ref = $2 LIMIT 1`,
        [cfOrderId, instRef]
      );
      if (iR.rows.length) {
        if (type === 'PAYMENT_SUCCESS_WEBHOOK' || type === 'PAYMENT_SUCCESS') {
          const done = await pool.query(
            `UPDATE installation_requests
                SET payment_status = 'paid', paid_at = COALESCE(paid_at, now()),
                    cashfree_payment_id = COALESCE(cashfree_payment_id, $2), updated_at = now()
              WHERE id = $1 AND payment_status <> 'paid'`,
            [iR.rows[0].id, cfPaymentId]
          );
          if (done.rowCount) activity('installation', iR.rows[0].id, 'Customer paid the installation fee online');
          console.log('[CASHFREE WEBHOOK] installation paid', cfOrderId);
        }
        return res.status(200).json({ received: true });
      }
      console.warn('[CASHFREE WEBHOOK] unknown order', cfOrderId);
      return res.status(200).json({ received: true });
    }
    const orderId = oR.rows[0].id;

    if (type === 'PAYMENT_SUCCESS_WEBHOOK' || type === 'PAYMENT_SUCCESS') {
      await markPaid(orderId, { ...data.payment, order_id: cfOrderId }, 'webhook');
    } else if (type === 'PAYMENT_FAILED_WEBHOOK' || type === 'PAYMENT_USER_DROPPED_WEBHOOK') {
      const f = await pool.query(
        `UPDATE shop_orders SET payment_status = 'failed' WHERE id = $1 AND payment_status != 'paid' AND payment_method = 'online' RETURNING visit, test`,
        [orderId]
      );
      if (f.rows.length) activity('order', orderId, type === 'PAYMENT_FAILED_WEBHOOK' ? 'Online payment failed' : 'Customer left the payment page without paying');
      if (f.rows.length) insights.record(f.rows[0].visit, 'payment_result', { order_id: orderId, result: type === 'PAYMENT_FAILED_WEBHOOK' ? 'failed' : 'dropped' }, f.rows[0].test);
    } else if (type === 'REFUND_STATUS_WEBHOOK') {
      const refundAmount = Number(data.refund?.refund_amount || 0);
      const status       = data.refund?.refund_status; // SUCCESS / PENDING / FAILED
      if (status === 'SUCCESS') {
        await pool.query(
          `UPDATE shop_orders
           SET refund_amount = COALESCE(refund_amount,0) + $1,
               refunded_at   = NOW(),
               payment_status = CASE WHEN COALESCE(refund_amount,0) + $1 >= total_amount THEN 'refunded' ELSE payment_status END
           WHERE id = $2`,
          [refundAmount, orderId]
        );
        activity('order', orderId, `Refund of ₹${refundAmount.toLocaleString('en-IN')} done`);
      }
    }

    res.status(200).json({ received: true });
  } catch (err) {
    console.error('[CASHFREE WEBHOOK] error:', err);
    res.status(200).json({ received: true, error: err.message }); // never 5xx to webhook
  }
}

module.exports = { createOrder, verifyPayment, cashfreeWebhook };
