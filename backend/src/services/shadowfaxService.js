// Shadowfax courier API. Docs: https://developer.shadowfax.in/docs/api/forward-logistics
//   SHADOWFAX_TOKEN   from Shadowfax 360 > Integrations (the testing and the production token are different)
//   SHADOWFAX_MODE    "staging" (testing, no real pickup) | "production"   default staging
// Customers' details must not go to the testing system, so staging works on a developer's computer only.
const MODE = (process.env.SHADOWFAX_MODE || 'staging').toLowerCase() === 'production' ? 'production' : 'staging';
const DEV = process.env.NODE_ENV === 'development';
const TOKEN = (process.env.SHADOWFAX_TOKEN || '').trim();
const BASE = (DEV && process.env.SHADOWFAX_BASE) || (MODE === 'production' ? 'https://dale.shadowfax.in/api' : 'https://dale.staging.shadowfax.in/api');

// Every parcel is booked and priced with this weight
const WEIGHT_KG = 8;

const connected = () => !!TOKEN && (MODE === 'production' || DEV);

// "errors" comes as text, a list, or an object of lists
const flat = (e) => (e == null ? '' : typeof e !== 'object' ? String(e)
  : Array.isArray(e) ? e.map(flat).filter(Boolean).join('. ')
  : Object.entries(e).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${flat(v)}`).join('. '));

// err.unsure: the request may have reached Shadowfax although no clear answer came back
async function call(method, path, body) {
  if (!connected()) throw new Error('Shadowfax is not connected');
  let r, text;
  try {
    r = await fetch(BASE + path, {
      method, signal: AbortSignal.timeout(Number(process.env.SHADOWFAX_TIMEOUT_MS) || 25000),
      headers: { Authorization: 'Token ' + TOKEN, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    text = await r.text();
  } catch (e) { throw Object.assign(new Error('Shadowfax did not answer'), { unsure: true }); }
  let j = null; try { j = JSON.parse(text); } catch {}
  if (r.status === 401 || r.status === 403) throw new Error('Shadowfax did not accept the API token');
  if (r.status >= 500 || !j) throw Object.assign(new Error('Shadowfax had a problem (' + r.status + ')'), { unsure: true });
  if (!r.ok) throw new Error(flat(j.errors) || flat(j.message) || flat(j.responseMsg) || 'Shadowfax refused the request (' + r.status + ')');
  return j;
}

// Which service delivers to this pincode: 'Regular', 'Surface', or null when Shadowfax doesn't go there.
// customer_delivery answers e.g. ["Regular","Surface"]. 'Marketplace' and 'Surface_Mkt' are the names for seller_pickup.
async function serviceFor(pincode) {
  const j = await call('GET', `/v1/clients/serviceability/?service=customer_delivery&pincodes=${encodeURIComponent(pincode)}`);
  const list = Array.isArray(j) ? j : Array.isArray(j.data) ? j.data : [];
  const s = (list.find((x) => String(x.code) === String(pincode)) || {}).services || [];
  return s.includes('Regular') ? 'Regular' : s.includes('Surface') ? 'Surface' : null;
}

// Price in rupees with GST, for WEIGHT_KG (this address takes kg). null when Shadowfax gives none.
async function rate(from, to) {
  const j = await call('POST', '/v1/clients/rate_calculator/', { origin_pincode: Number(from), destination_pincode: Number(to), weight: WEIGHT_KG, service: 'forward' });
  return j.shipping_rate == null ? null : Math.round((Number(j.shipping_rate) + Number(j.gst || 0)) * 100) / 100;
}

// A refusal comes with HTTP 200 and message "Failure"
async function placeOrder(body) {
  const j = await call('POST', '/v3/clients/orders/', body);
  if (j.message === 'Success' && j.data && j.data.awb_number) return j.data;
  if (j.message === 'Failure') throw Object.assign(new Error(flat(j.errors) || 'Shadowfax refused the booking'), { awb: j.AWB || null, ref: j.COID || null });
  throw Object.assign(new Error('Shadowfax gave an unclear answer'), { unsure: true });
}

const track = async (awb) => (await call('GET', `/v4/clients/orders/${encodeURIComponent(awb)}/track/`)).order_details || null;
const trackMany = async (awbs) => (await call('POST', '/v4/clients/bulk_track/', { awb_numbers: awbs })).data || [];

async function cancel(awb, remarks) {
  const j = await call('POST', '/v3/clients/orders/cancel/', { request_id: awb, cancel_remarks: remarks });
  if (j.responseCode && Number(j.responseCode) !== 200) throw new Error(flat(j.responseMsg) || 'Shadowfax did not cancel the booking');
}

async function labelUrl(awb) {
  const u = ((await call('POST', '/client/generate_label/', { awb_number: awb, file_type: 'pdf' })).data || {}).label_url;
  if (!u || !(u.startsWith('https://') || DEV)) throw new Error('Shadowfax gave no label');
  return u;
}

module.exports = { MODE, WEIGHT_KG, connected, serviceFor, rate, placeOrder, track, trackMany, cancel, labelUrl };
