// ─────────────────────────────────────────────────────────────
// Tells the owner about new orders, payments, call-back requests and enquiries: by email, and by WhatsApp once its API works again.
//
// Env vars (backend/.env; infra/email-alerts.sh asks for them and checks them):
//   MAIL_USER     mailbox that sends, e.g. a Gmail address
//   MAIL_PASS     its app password (not the normal password)
//   ALERT_EMAIL   who gets the alerts, comma separated          (default: MAIL_USER)
//   MAIL_HOST     mail server, always over TLS                   (default: smtp.gmail.com)
//   MAIL_PORT                                                    (default: 465)
// Without MAIL_USER and MAIL_PASS no email is sent and nothing else changes.
// ─────────────────────────────────────────────────────────────
const tls = require('tls');
const os = require('os');
const crypto = require('crypto');
const wa = require('./whatsappService');

const ADDRESS = /^[^\s@<>,;:"()\\]+@[^\s@<>,;:"()\\]+\.[a-z]{2,}$/i;
const RETRY = [60, 300, 1800, 7200].map((s) => s * 1000);

function config() {
  const e = process.env, user = (e.MAIL_USER || '').trim(), pass = (e.MAIL_PASS || '').replace(/\s/g, '');
  const to = (e.ALERT_EMAIL || user).split(',').map((s) => s.trim()).filter((s) => ADDRESS.test(s));
  return ADDRESS.test(user) && pass && to.length ? { user, pass, to, host: e.MAIL_HOST || 'smtp.gmail.com', port: Number(e.MAIL_PORT) || 465 } : null;
}

// One message over SMTP. Resolves when the server has accepted it.
function smtp(c, message) {
  return new Promise((resolve, reject) => {
    const steps = [
      [220, `EHLO ${os.hostname().replace(/[^\w.-]/g, '') || 'knite'}`],
      [250, 'AUTH PLAIN ' + Buffer.from(`\0${c.user}\0${c.pass}`).toString('base64')],
      [235, `MAIL FROM:<${c.user}>`],
      ...c.to.map((a) => [250, `RCPT TO:<${a}>`]),
      [250, 'DATA'],
      [354, message + '\r\n.'],     // the parts are base64, so no line can start with a dot
      [250, 'QUIT'],
    ];
    let i = 0, buf = '', over = false;
    const end = (err) => { if (over) return; over = true; clearTimeout(timer); err ? (socket.destroy(), reject(err)) : (socket.end(), resolve()); };
    const socket = tls.connect({ host: c.host, port: c.port, servername: c.host });
    const timer = setTimeout(() => end(new Error('the mail server did not answer in time')), 30000);
    socket.setEncoding('utf8');
    socket.on('error', end);
    socket.on('close', () => end(new Error('the mail server closed the connection')));
    socket.on('data', (d) => {
      buf += d;
      for (let n; !over && (n = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, n).trim(); buf = buf.slice(n + 1);
        if (!/^\d{3}( |$)/.test(line)) continue;                     // "250-…" means more lines follow
        const [want, say] = steps[i++];
        if (Number(line.slice(0, 3)) !== want) return end(Object.assign(new Error(line.slice(0, 200)), { refused: line[0] === '5' }));
        socket.write(say + '\r\n');
        if (say === 'QUIT') end();
      }
    });
  });
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const word = (s) => `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;
// A header may not hold a long encoded word, so it is cut into pieces of a few letters
const header = (s) => (Array.from(s).slice(0, 150).join('').match(/.{1,10}/gu) || ['']).map(word).join('\r\n ');
const b64 = (s) => Buffer.from(s).toString('base64').replace(/.{76}/g, '$&\r\n');

// The alert's own text: first line is the subject, and a last line "Admin: <address>" becomes the button
function compose(c, text) {
  const plain = text.replace(/\*/g, '').replace(/\r/g, '');
  const [title, ...rest] = plain.split('\n');
  const link = (/^Admin: (https:\/\/knite\.in\/\S+)$/.exec(rest[rest.length - 1]) || [])[1];   // only the last line: customers write some of the others
  if (link) rest.pop();
  const body = rest.join('\n').trim();
  const show = (s) => esc(s).replace(/\+91(\d{10})/g, '<a href="tel:+91$1" style="color:#0b63c5">+91 $1</a>');
  const html = `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6;color:#0f2035;max-width:560px">`
    + `<h2 style="font-size:19px;line-height:1.35;margin:0 0 12px">${show(title)}</h2>`
    + `<p style="margin:0 0 20px">${show(body).replace(/\n/g, '<br>')}</p>`
    + (link ? `<a href="${esc(link)}" style="display:inline-block;background:#0b63c5;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold">Open in admin</a>` : '')
    + `</div>`;
  return mime(c, { from: 'KNITE website', subject: title, text: plain, html });
}

// A whole message, as plain text and HTML
function mime(c, { from, replyTo, subject, text, html }) {
  const edge = 'knite' + crypto.randomBytes(12).toString('hex');
  const part = (type, s) => `--${edge}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(s)}\r\n`;
  return [
    `From: ${word(from)} <${c.user}>`, `To: ${c.to.join(', ')}`, ...(replyTo ? [`Reply-To: ${replyTo}`] : []), `Subject: ${header(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${crypto.randomUUID()}@knite.in>`, 'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${edge}"`, '', part('text/plain', text) + part('text/html', html) + `--${edge}--`,
  ].join('\r\n');
}

// Sends a finished message and tries again later if the mail server is down. A repeat has the same Message-ID.
async function send(c, message, what = 'email', attempt = 0) {
  try { await smtp(c, message); }
  catch (e) {
    const again = !e.refused && RETRY[attempt];
    console.error(`[MAIL] ${what} failed${again ? `, trying again in ${again / 60000} min` : ''}: ${e.message}`);
    if (again) setTimeout(() => send(c, message, what, attempt + 1), again).unref();
  }
}

// mailTo ({ add, skip } from services/owners.js): also send it to the owner of the ticket, and not to the other owner
async function email(text, mailTo) {
  const c = config();
  if (!c) return;
  if (mailTo) {
    const low = (s) => s.toLowerCase(), skip = mailTo.skip.map(low);
    c.to = [...new Map([c.user, ...c.to.filter((a) => !skip.includes(low(a))), ...mailTo.add].map((a) => [low(a), a])).values()];
  }
  await send(c, compose(c, text), 'alert');
}

/** Email only, no WhatsApp. Returns at once and never throws. */
const alertEmail = (text, mailTo) => { email(text, mailTo).catch((e) => console.error('[ALERT] email:', e.message)); };

/** Send an alert. Returns at once and never throws, so it can't hold up or fail an order. */
function ownerAlert(text, mailTo) {
  alertEmail(text, mailTo);
  Promise.resolve().then(() => wa.sendText(process.env.ADMIN_NOTIFY_PHONE || '919196068335', text, { line: 'service' }))
    .catch((e) => console.error('[ALERT] WhatsApp:', e.message));
}

// For what customers typed: one line, not too long
const oneLine = (s, max = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

module.exports = { ownerAlert, alertEmail, oneLine, config, compose, smtp, send, mime, esc, ADDRESS };
