#!/usr/bin/env node
/**
 * preview-build.js: renders the server-built pages (home, shop, finder, product pages, blog articles)
 * into preview-build/ so preview_local.py can show them without Node or a database.
 *   node backend/scripts/preview-build.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const FRONTEND = path.join(ROOT, 'frontend');
const OUT = path.join(ROOT, 'preview-build');
const dbPath = require.resolve(path.join(ROOT, 'backend', 'src', 'db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true,
  exports: { query: async () => { throw new Error('no database in preview'); } } };
const pages = require(path.join(ROOT, 'backend', 'src', 'controllers', 'seoPages.js'))(FRONTEND);
const f = require(path.join(ROOT, 'backend', 'scripts', 'amazon-sync-products.json'));
const slugs = [...f.update, ...f.insert].map((p) => p.slug);

function render(fn, req) {
  return new Promise((resolve) => {
    const res = { type() { return res; }, set() { return res; }, status() { return res; },
      send: resolve, redirect: () => resolve(null), sendFile: () => resolve(null) };
    fn(Object.assign({ query: {}, params: {} }, req), res);
  });
}

(async () => {
  fs.mkdirSync(path.join(OUT, 'product'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'blog'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.html'), await render(pages.home, {}));
  fs.mkdirSync(path.join(OUT, 'pages'), { recursive: true });
  for (const p of pages.PAGES) fs.writeFileSync(path.join(OUT, 'pages', `${p}.html`), await render(pages.page, { path: `/${p}` }));
  for (const s of slugs) {
    const html = await render(pages.product, { query: { slug: s } });
    if (html) fs.writeFileSync(path.join(OUT, 'product', `${s}.html`), html);
  }
  for (const file of fs.readdirSync(path.join(FRONTEND, 'blog')).filter((x) => /^[a-z0-9-]+\.html$/.test(x))) {
    const html = await render(pages.article, { params: { name: file.replace('.html', '') } });
    if (html) fs.writeFileSync(path.join(OUT, 'blog', file), html);
  }
  console.log(`Preview pages built in ${OUT} (${slugs.length} products).`);
})();
