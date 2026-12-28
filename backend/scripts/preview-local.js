#!/usr/bin/env node
/**
 * preview-local.js: look at the website on your own computer before deploying.
 *
 *   node backend/scripts/preview-local.js        (from the knite-platform folder)
 *   then open http://localhost:4000
 *
 * Needs only Node (no npm install, no database). Pages are built exactly as on
 * knite.in (backend/src/controllers/seoPages.js), using the product list in
 * backend/scripts/amazon-sync-products.json. Read-only API calls (/api/...) are
 * passed to https://knite.in so pincode checks, reviews and account status work.
 * Forms, orders and anything else that would change data are blocked here.
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 4000;
const ROOT = path.resolve(__dirname, '..', '..');
const FRONTEND = path.join(ROOT, 'frontend');
const BACKEND = path.join(ROOT, 'backend');

// No database locally: the page builder falls back to the committed product file.
const dbPath = require.resolve(path.join(BACKEND, 'src', 'db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true,
  exports: { query: async () => { throw new Error('no database in local preview'); } } };
const pages = require(path.join(BACKEND, 'src', 'controllers', 'seoPages.js'))(FRONTEND);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.xml': 'application/xml', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };

// Tiny stand-ins for the Express request/response the page builder expects
function wrap(req, res) {
  const u = new URL(req.url, 'http://localhost');
  req.query = Object.fromEntries(u.searchParams);
  req.params = {};
  res.type = (t) => { res.setHeader('Content-Type', t === 'html' ? TYPES['.html'] : t); return res; };
  res.set = (k, v) => { res.setHeader(k, v); return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (body) => res.end(body);
  res.redirect = (code, to) => { res.writeHead(code, { Location: to }); res.end(); };
  res.sendFile = (f) => { res.setHeader('Content-Type', TYPES[path.extname(f)] || 'text/plain'); fs.createReadStream(f).pipe(res); };
  return u;
}

function serveStatic(u, res) {
  let rel = decodeURIComponent(u.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  let file = path.join(FRONTEND, rel);
  if (!file.startsWith(FRONTEND)) { res.statusCode = 403; return res.end('Forbidden'); }
  if (!fs.existsSync(file) && fs.existsSync(file + '.html')) file += '.html';
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.sendFile(path.join(FRONTEND, '404.html'));
  }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(file).pipe(res);
}

function proxyApi(req, res, u) {
  if (req.method === 'POST' && u.pathname === '/api/shop/cart/validate') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      const f = require(path.join(BACKEND, 'scripts', 'amazon-sync-products.json'));
      const by = Object.fromEntries([...f.update, ...f.insert].map((x) => [x.slug, x]));
      const items = (JSON.parse(raw || '{}').items || []).filter((i) => by[i.slug]).map((i) => ({ slug: i.slug, name: by[i.slug].name, sku: '', in_stock: true,
        unit_price: by[i.slug].selling_price, quantity: i.quantity, line_total: by[i.slug].selling_price * i.quantity }));
      const total = items.reduce((n, i) => n + i.line_total, 0), subtotal = Math.round(total / 1.18 * 100) / 100;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items, subtotal, tax: Math.round((total - subtotal) * 100) / 100, shipping: 0, total }));
    });
  }
  if (req.method !== 'GET') {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'Local preview: forms and orders are switched off.' }));
  }
  const up = https.request({ host: 'knite.in', path: u.pathname + u.search, method: 'GET',
    headers: { Accept: req.headers.accept || '*/*', 'User-Agent': 'knite-local-preview' } }, (r) => {
    res.writeHead(r.statusCode, { 'Content-Type': r.headers['content-type'] || 'application/json' });
    r.pipe(res);
  });
  up.on('error', () => { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end('{"ok":false,"error":"knite.in unreachable"}'); });
  up.end();
}

http.createServer(async (req, res) => {
  const u = wrap(req, res);
  const p = u.pathname;
  try {
    if (p.startsWith('/api/')) return proxyApi(req, res, u);
    if (p === '/') return await pages.home(req, res);
    if (p === '/index' || p === '/index.html') return res.redirect(301, '/');
    if (p === '/product.html') return await pages.product(req, res);
    if (/^\/(shop|find|about|contact|faq)\.html$/.test(p)) return res.redirect(301, p.replace('.html', ''));
    if (pages.PAGES.includes(p.slice(1))) { req.path = p; return await pages.page(req, res); }
    const m = /^\/blog\/([a-z0-9-]+)\.html$/.exec(p);
    if (m) { req.params.name = m[1]; return await pages.article(req, res); }
    if (p === '/sitemap.xml') return await pages.sitemap(req, res);
    return serveStatic(u, res);
  } catch (e) {
    console.error(e);
    res.statusCode = 500; res.end('Preview error: ' + e.message);
  }
}).listen(PORT, () => {
  console.log(`\n  KNITE local preview running: http://localhost:${PORT}\n  Press Ctrl+C to stop.\n`);
});
