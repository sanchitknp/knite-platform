// ─────────────────────────────────────────────────────────────
// The buyer's own email about an order, when they gave an email address:
//   'placed'  a cash on delivery order, sent when it is placed (or when an unpaid online order is changed to cash)
//   'paid'    an online order, sent when the payment has arrived
// An online order that isn't paid yet gets no email, so nobody reads "confirmed" about an order we haven't been paid for.
// Uses the mailbox of ownerAlert.js (MAIL_USER, MAIL_PASS). Without it nothing is sent and nothing else changes.
// ─────────────────────────────────────────────────────────────
const db = require('../db');
const { config, send, mime, esc, oneLine, ADDRESS } = require('./ownerAlert');

const SITE = 'https://knite.in', HELP = 'support@knite.in', PHONE = '+91 91960 68335';
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
// Anyone can type any name and address with somebody else's email, so links in them are taken out
const typed = (s, max) => oneLine(s, max).replace(/(https?:|www\.)\S*/gi, '').replace(/\S+\.(com|in|net|org|io|co|xyz|info|me|shop|online|site|link|ly)\b\S*/gi, '').replace(/\s+/g, ' ').trim();

// o: a row of shop_orders with its items. Returns { subject, text, html }
function build(o, kind) {
  const paid = kind === 'paid', a = o.shipping_address || {}, total = inr(o.total_amount);
  const name = typed(o.customer_name, 50), link = `${SITE}/order.html?id=${o.id}${o.access_key ? '&key=' + o.access_key : ''}`;
  const address = [typed(a.full_name || o.customer_name, 80), typed(a.line1, 160), typed(a.line2, 160), `${typed(a.city, 60)}, ${typed(a.state, 60)} ${typed(a.pincode, 6)}`].filter(Boolean);
  const items = (o.items || []).map((i) => ({ name: `${i.product_name} × ${i.quantity}`, amount: inr(Number(i.line_total) + Number(i.line_discount || 0)) }));
  const rows = [
    ...(o.discount_amount > 0 ? [[`Discount${o.coupon_code ? ` (${o.coupon_code})` : ''}`, '−' + inr(o.discount_amount)]] : []),
    ['Delivery', o.shipping_amount > 0 ? inr(o.shipping_amount) : 'Free'],
  ];
  const title = paid ? 'Payment received. Thank you!' : 'Thank you for your order!';
  const intro = paid ? `We have received your payment of ${total}.` : 'We have received your order.';
  const pay = paid ? `Paid online: ${total}` : `Cash on delivery: please keep ${total} ready for the delivery person. We may call you to confirm the order before we send it.`;
  const subject = `${o.test ? 'TEST: ' : ''}${paid ? 'Payment received' : 'Order received'}: ${o.order_number}`;

  const text = [
    title, '', name ? `Hello ${name},` : 'Hello,', `${intro} Your order number is ${o.order_number}.`, '',
    ...items.map((i) => `${i.name}: ${i.amount}`), ...rows.map(([k, v]) => `${k}: ${v}`), `Total, including GST: ${total}`, '',
    pay, '', 'Delivery address:', ...address, '', `See your order: ${link}`, '',
    `Need help? Call or WhatsApp ${PHONE}, or write to ${HELP}.`, '', 'KNITE, Axios Enterprise LLP, New Delhi',
  ].join('\n');

  const line = (k, v, css = '') => `<tr><td style="padding:6px 12px 6px 0;${css}">${esc(k)}</td><td align="right" style="padding:6px 0;white-space:nowrap;${css}">${esc(v)}</td></tr>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>`
    + `<body style="margin:0;padding:0;background:#eef1f5"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f5"><tr><td align="center" style="padding:20px 10px">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.55;color:#0a1628">`
    + `<tr><td style="background:#0a1628;border-radius:12px 12px 0 0;padding:20px 24px"><img src="${SITE}/knite-logo.png" width="122" alt="KNITE" style="display:block;border:0;width:122px;height:auto;color:#ffffff;font-size:22px;font-weight:bold"></td></tr>`
    + `<tr><td style="padding:26px 24px 8px"><h1 style="margin:0 0 12px;font-size:23px;line-height:1.3">${esc(title)}</h1>`
    + `<p style="margin:0 0 18px">Hello${name ? ' ' + esc(name) : ''},<br>${esc(intro)} Your order number is <b style="white-space:nowrap">${esc(o.order_number)}</b>.</p>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:16px;line-height:1.45;border-top:1px solid #d9dee6;border-bottom:1px solid #d9dee6">`
    + items.map((i) => line(i.name, i.amount)).join('') + rows.map(([k, v]) => line(k, v, 'color:#4a5565;')).join('')
    + line('Total, including GST', total, 'font-weight:bold;border-top:1px solid #d9dee6;') + `</table>`
    + `<p style="margin:18px 0;padding:14px 16px;background:${paid ? '#e9f5ec' : '#fbf1e9'};border-radius:8px">${esc(pay)}</p>`
    + `<p style="margin:0 0 22px"><b>Delivery address</b><br>${address.map(esc).join('<br>')}</p>`
    + `<a href="${esc(link)}" style="display:inline-block;background:#c07a4a;color:#0a1628;text-decoration:none;font-weight:bold;padding:13px 26px;border-radius:8px">See your order</a></td></tr>`
    + `<tr><td style="padding:22px 24px 26px;font-size:14px;color:#4a5565">Need help? Call or WhatsApp <a href="tel:+919196068335" style="color:#8a4d22">${PHONE}</a>, or write to <a href="mailto:${HELP}" style="color:#8a4d22">${HELP}</a>.<br>You get this email because this address was given with an order on knite.in.<br><br>KNITE, Axios Enterprise LLP, New Delhi</td></tr>`
    + `</table></td></tr></table></body></html>`;
  return { subject, text, html };
}

async function run(orderId, kind) {
  const c = config();
  if (!c) return;
  const o = (await db.query(
    `SELECT o.*, (SELECT json_agg(json_build_object('product_name', product_name, 'quantity', quantity, 'line_total', line_total, 'line_discount', line_discount) ORDER BY id)
                    FROM shop_order_items WHERE order_id = o.id) AS items
       FROM shop_orders o WHERE id = $1`, [orderId])).rows[0];
  const to = String(o?.customer_email || '').trim();
  if (!ADDRESS.test(to)) return;
  const mail = { ...c, to: [to] };
  await send(mail, mime(mail, { from: 'KNITE', replyTo: HELP, ...build(o, kind) }), 'order email');
}

/** Email the buyer about their order. Returns at once and never throws, so it can't hold up or fail an order. */
function orderEmail(orderId, kind) { run(orderId, kind).catch((e) => console.error('[MAIL] order email:', e.message)); }

module.exports = { orderEmail, build };
