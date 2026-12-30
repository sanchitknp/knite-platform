// Tells Meta about orders from the server (Conversions API), so it can see which ad led to a sale:
// a cash on delivery order when it is placed, an online order when it is paid.
// Phone and email leave this server only as SHA-256 hashes, never in plain text.
//
// Env:  META_PIXEL_ID, META_CAPI_TOKEN      both needed, otherwise nothing is sent
//       META_TEST_EVENT_CODE                optional: TEST orders go to Events Manager > Test events. Without it they are not sent
//       META_API_VERSION                    default v26.0
const crypto = require('crypto');

const PIXEL = process.env.META_PIXEL_ID, TOKEN = process.env.META_CAPI_TOKEN, TEST_CODE = process.env.META_TEST_EVENT_CODE;
const VERSION = process.env.META_API_VERSION || 'v26.0';
const on = () => !!(PIXEL && TOKEN);
const hash = (v) => crypto.createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex');

// What Meta needs to match an order to an ad click. Saved with the order; the address and browser are cleared after 30 days.
function adInfo(req) {
  if (!on()) return null;
  const cookie = (name, re) => (re.test(req.cookies?.[name] || '') ? req.cookies[name] : undefined);
  return JSON.stringify({ fbp: cookie('_fbp', /^fb\.\d\.\d+\.\d+$/), fbc: cookie('_fbc', /^fb\.\d\.\d+\.[\w-]{1,400}$/), ua: String(req.get('user-agent') || '').slice(0, 300), ip: req.ip });
}

function payload(order) {
  const a = order.ad_info || {};
  return {
    data: [{
      event_name: 'Purchase',
      event_time: Math.floor(Date.now() / 1000),
      event_id: order.order_number,            // Meta counts one purchase per order number
      action_source: 'website',
      event_source_url: 'https://knite.in/checkout.html',
      user_data: {
        ph: [hash('91' + order.customer_phone)],
        ...(order.customer_email ? { em: [hash(order.customer_email)] } : {}),
        ...(a.fbp ? { fbp: a.fbp } : {}), ...(a.fbc ? { fbc: a.fbc } : {}),
        ...(a.ip ? { client_ip_address: a.ip } : {}), ...(a.ua ? { client_user_agent: a.ua } : {}),
      },
      custom_data: { currency: 'INR', value: Number(order.total_amount), order_id: order.order_number },
    }],
    ...(order.test && TEST_CODE ? { test_event_code: TEST_CODE } : {}),
  };
}

async function purchase(order) {
  if (!on() || (order.test && !TEST_CODE)) return false;
  try {
    const r = await fetch(`https://graph.facebook.com/${VERSION}/${PIXEL}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(payload(order)),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(`${r.status} ${d.error?.message || ''}`); }
    console.log(`[META] purchase sent for ${order.order_number}`);
    return true;
  } catch (e) { console.error('[META] purchase not sent:', e.message); return false; }
}

module.exports = { adInfo, purchase, payload };
