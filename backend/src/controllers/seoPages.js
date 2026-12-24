// Server-rendered public pages. Search engines get the real title, canonical,
// prices, product cards and structured data in the first HTML response, and every
// price on the site comes from the products table (tokens such as {{price:knite-core}}).
const fs = require('fs');
const path = require('path');
const db = require('../db');

const SITE = 'https://knite.in';
const TTL_MS = 60 * 1000;

// Renamed models: old addresses redirect permanently.
const OLD_SLUGS = {
  'knite-onix': 'knite-core', 'knite-lexter': 'knite-flux', 'knite-era-core': 'knite-prime-white',
  'knite-era-elite': 'knite-prime-black', 'knite-era-silk': 'knite-prime-white', 'knite-prime': 'knite-prime-white',
  'knite-prime-elite': 'knite-prime-black', 'knite-prime-silk': 'knite-prime-white', 'knite-shield': 'knite-shield-silver',
  'knite-canix-elite': 'knite-shield-copper', 'knite-canix-metallic': 'knite-shield-silver',
  'knite-iris-elite': 'knite-edge-black', 'knite-iris-metallic': 'knite-edge-silver',
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;
const inr = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const isSpare = (p) => p.category === 'Spares';
const productUrl = (p) => `/product.html?slug=${encodeURIComponent(p.slug)}`;
const imagesOf = (p) => (Array.isArray(p.images) ? p.images : []).map((i) => i && i.url).filter((u) => /^https?:\/\//.test(u || ''));
const imageOf = (p) => imagesOf(p)[0] || `${SITE}/products/${p.slug}.jpg`;
const years = (p) => Math.max(1, Math.round((Number(p.warranty_months) || 12) / 12));
const freeInstall = (p) => p.specs?.installation === 'Free';
const tds = (p) => (p.specs?.max_input_tds || '').replace('Up to ', '').replace(' ppm', '');

// ── products: database first, last good copy next, committed sync file as a last resort ──
let cache = { at: 0, rows: null };
async function products() {
  if (cache.rows && Date.now() - cache.at < TTL_MS) return cache.rows;
  try {
    const r = await db.query(
      `SELECT p.*, COALESCE(rv.cnt,0)::int AS review_count, COALESCE(rv.avg,0)::float AS rating_avg
         FROM products p
         LEFT JOIN (SELECT product_id, COUNT(*) cnt, ROUND(AVG(rating)::numeric, 1) avg
                      FROM shop_reviews WHERE status = 'published' GROUP BY product_id) rv ON rv.product_id = p.id
        WHERE p.is_active = TRUE ORDER BY p.sort_order ASC, p.id ASC`);
    if (r.rows.length) { cache = { at: Date.now(), rows: r.rows }; return r.rows; }
  } catch (e) {
    console.error('[SEO] products query failed:', e.message);
  }
  if (cache.rows) return cache.rows;
  const f = require('../../scripts/amazon-sync-products.json');
  return [...f.update, ...f.insert].map((p) => ({ review_count: 0, ...p, stock: p.stock ?? 1 }));
}

function applyTokens(html, list) {
  const bySlug = Object.fromEntries(list.map((p) => [p.slug, p]));
  const purifiers = list.filter((p) => !isSpare(p));
  return html
    .replace(/\{\{price:([a-z0-9-]+)\}\}/g, (_, s) => (bySlug[s] ? inr(bySlug[s].selling_price) : ''))
    .replace(/\{\{min_price\}\}/g, inr(Math.min(...purifiers.map((p) => Number(p.selling_price)))))
    .replace(/\{\{model_count\}\}/g, String(purifiers.length))
    .replace(/\{\{max_coverage\}\}/g, String(Math.max(...purifiers.map(years))));
}

// FAQ structured data is built from the questions visible on the page, so the two always agree.
function faqSchema(html) {
  const text = (s) => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&#8209;/g, '-').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const pairs = [...html.matchAll(/<summary class="faq-question">([\s\S]*?)<\/summary>\s*<div class="faq-answer">([\s\S]*?)<\/div>/g),
    ...html.matchAll(/<div class="faq-q">([\s\S]*?)<\/div>\s*<div class="faq-a">([\s\S]*?)<\/div>/g)];
  if (!pairs.length) return '';
  return ld({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: pairs.map(([, q, a]) => (
    { '@type': 'Question', name: text(q), acceptedAnswer: { '@type': 'Answer', text: text(a) } })) });
}

// Keep in step with card() in frontend/knite-sync.js
function card(p) {
  const s = p.specs || {};
  const limit = s.max_input_tds ? `${tds(p)} TDS` : '';
  const pills = (isSpare(p) ? [limit || 'Universal fit']
    : [s.total_stages, s.storage_tank && `${s.storage_tank} Tank`, limit, s.uv_sterilisation === 'In-tank UV' && 'In-tank UV']).filter(Boolean);
  const perk = freeInstall(p) ? 'Free installation + service' : (s.filter_life ? `${s.filter_life} filter life` : 'Free pre-filter set');
  const tag = isSpare(p) ? String(p.short_desc || '').split('. ')[0] : [s.total_stages, s.purification_technology].filter(Boolean).join(' ');
  const rating = p.review_count > 0 ? `<div class="product-rating"><span class="rating-num">★ ${Number(p.rating_avg).toFixed(1)} (${p.review_count})</span></div>` : '';
  const alt = isSpare(p) ? p.name : `${p.name} RO water purifier`;
  return `<a href="${productUrl(p)}" class="product-card" aria-label="${esc(p.name)}">
      <div class="product-image-area"><img class="product-photo" src="${esc(imageOf(p))}" alt="${esc(alt)}" width="500" height="500" loading="lazy" decoding="async" style="object-fit:contain"></div>
      <div class="product-info">${rating}<h3>${esc(p.name)}</h3>
      <p class="product-tagline">${esc(tag)}</p>
      <div class="product-specs">${pills.map((x) => `<span class="spec-pill">${esc(x)}</span>`).join('')}</div>
      ${isSpare(p) ? '' : `<div class="card-warranty"><span class="cw-ic">🛡️</span><span class="cw-text"><strong>${years(p)}-Year Coverage</strong> · ${esc(perk)}</span></div>`}
      <div class="product-price-row"><div class="price-block">${Number(p.mrp) > Number(p.selling_price) ? `<div class="price-meta"><span class="price-mrp">₹${inr(p.mrp)}</span></div>` : ''}<div class="product-price"><sup>₹</sup>${inr(p.selling_price)}<small>all-incl.</small></div></div><span class="btn-buy">Buy Now</span></div></div></a>`;
}

module.exports = function seoPages(frontendPath) {
  const read = (f) => fs.readFileSync(path.join(frontendPath, f), 'utf8');
  const send = (res, html) => res.type('html').set('Cache-Control', 'public, max-age=0').send(html);
  const notFound = (res) => res.status(404).sendFile(path.join(frontendPath, '404.html'));

  // GET /
  async function home(req, res) {
    const list = await products();
    const purifiers = list.filter((p) => !isSpare(p));
    const spares = list.filter(isSpare);
    const itemList = { '@context': 'https://schema.org', '@type': 'ItemList', name: 'Knite RO water purifiers',
      itemListElement: purifiers.map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: p.name, url: SITE + productUrl(p) })) };
    const hero = purifiers.map((p) => ({ s: p.slug, n: p.name, t: `${p.specs?.total_stages || ''} ${p.specs?.purification_technology || ''}`.trim(),
      st: String(p.specs?.total_stages || '').replace(/\D/g, ''), tk: String(p.specs?.storage_tank || '').replace(' ', ''), g: tds(p), i: imageOf(p) }));
    let html = applyTokens(read('index.html'), list)
      .replace('<!--SSR:products-->', () => purifiers.map(card).join('\n'))
      .replace('<!--SSR:spares-->', () => (spares.length ? `<section class="products" id="spares">
  <div><div class="section-label">Spares &amp; Service</div><h2 class="section-title">RO Spares &amp; <span>Service Kits</span></h2></div>
  <div class="products-grid" data-ssr>${spares.map(card).join('\n')}</div>
</section>` : ''))
      .replace('<!--SSR:hero-->', () => `<script>window.__heroItems=${JSON.stringify(hero).replace(/</g, '\\u003c')}</script>`);
    html = html.replace('<!--SSR:schema-->', () => ld(itemList) + '\n' + faqSchema(html));
    send(res, html);
  }

  // GET /product.html?slug=…
  async function product(req, res) {
    const slug = typeof req.query.slug === 'string' ? req.query.slug : '';
    if (!slug) return res.redirect(301, '/#products');
    const list = await products();
    const p = list.find((x) => x.slug === slug);
    if (!p) return Object.hasOwn(OLD_SLUGS, slug) ? res.redirect(301, `/product.html?slug=${OLD_SLUGS[slug]}`) : notFound(res);

    const s = p.specs || {};
    const url = SITE + productUrl(p);
    const image = imageOf(p);
    const title = isSpare(p) ? `${p.name} | Knite`
      : `${p.name} RO Water Purifier: ${[s.total_stages, s.storage_tank].filter(Boolean).join(', ')}`;
    const desc = String(p.short_desc || '').slice(0, 160);
    const schema = { '@context': 'https://schema.org', '@type': 'Product', name: isSpare(p) ? p.name : `${p.name} RO Water Purifier`,
      description: p.long_desc || p.short_desc, sku: p.sku, brand: { '@type': 'Brand', name: 'Knite' },
      image: imagesOf(p).length ? imagesOf(p) : [image], url,
      offers: { '@type': 'Offer', url, priceCurrency: 'INR', price: Number(p.selling_price).toFixed(2),
        itemCondition: 'https://schema.org/NewCondition', availability: `https://schema.org/${p.stock > 0 ? 'InStock' : 'OutOfStock'}`,
        seller: { '@type': 'Organization', name: 'Knite' } } };
    if (p.review_count > 0) schema.aggregateRating = { '@type': 'AggregateRating', ratingValue: p.rating_avg, reviewCount: p.review_count };
    const crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` }, { '@type': 'ListItem', position: 2, name: p.name, item: url }] };

    const body = `<section class="pdp"><div class="pdp-img"><img src="${esc(image)}" alt="${esc(p.name)}" width="500" height="500" style="width:100%;height:100%;object-fit:contain"></div>
      <div><h1>${esc(p.name)}</h1><p>${esc(p.short_desc)}</p><p><strong>₹${inr(p.selling_price)}</strong> inclusive of all taxes</p>
      <h2>Key features</h2><ul>${(p.features || []).map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div></section>`;
    const others = list.filter((x) => x.slug !== p.slug && isSpare(x) === isSpare(p)).slice(0, 6);
    const related = `<nav class="related-products" aria-label="Other products" style="max-width:1200px;margin:0 auto;padding:0 24px 60px"><h2 style="font-family:Poppins;font-size:22px;margin-bottom:16px">${isSpare(p) ? 'Other RO spares' : 'Compare other Knite purifiers'}</h2>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px">${others.map((x) => `<a href="${productUrl(x)}" style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px;display:block"><img src="${esc(imageOf(x))}" alt="${esc(x.name)}" width="160" height="160" loading="lazy" style="width:100%;height:140px;object-fit:contain"><strong style="display:block;margin-top:10px;font-size:14px">${esc(x.name)}</strong><span style="color:#8c5a3c;font-weight:700">₹${inr(x.selling_price)}</span></a>`).join('')}</div></nav>`;

    const set = (html, re, value) => html.replace(re, (_, a) => a + esc(value));
    let html = read('product.html');
    html = html.replace(/<title id="page-title">[^<]*/, () => `<title id="page-title">${esc(title)}`);
    html = set(html, /(<meta id="meta-desc"[^>]*content=")[^"]*/, desc);
    html = set(html, /(<link id="canonical-link"[^>]*href=")[^"]*/, url);
    html = set(html, /(<link rel="alternate" hreflang="en-IN" href=")[^"]*/, url);
    html = set(html, /(<meta id="og-url"[^>]*content=")[^"]*/, url);
    html = set(html, /(<meta id="og-title"[^>]*content=")[^"]*/, title);
    html = set(html, /(<meta id="og-desc"[^>]*content=")[^"]*/, desc);
    html = set(html, /(<meta (?:property="og:image"|name="twitter:image") content=")[^"]*/g, image);
    html = set(html, /(<span id="crumb-name">)[^<]*/, p.name);
    html = html.replace('</head>', () => `${ld(schema)}\n${ld(crumbs)}\n</head>`)
      .replace('<div class="loading">Loading product…</div>', () => body)
      .replace('<!--SSR:related-->', () => related);
    send(res, html);
  }

  // GET /blog/<article>.html
  async function article(req, res) {
    const file = path.join('blog', `${req.params.name}.html`);
    if (!fs.existsSync(path.join(frontendPath, file))) return notFound(res);
    const html = applyTokens(read(file), await products());
    send(res, html.replace('</head>', () => `${faqSchema(html)}\n</head>`));
  }

  // GET /sitemap.xml
  async function sitemap(req, res) {
    const day = (d) => new Date(d).toISOString().slice(0, 10);
    const row = (loc, mod) => `  <url><loc>${SITE}${loc.replace(/&/g, '&amp;')}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ''}</url>`;
    const list = await products();
    const newest = list.map((p) => p.updated_at).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0];
    const posts = fs.readdirSync(path.join(frontendPath, 'blog')).filter((f) => /^[a-z0-9-]+\.html$/.test(f)).sort().map((f) => {
      const h = read(path.join('blog', f));
      const m = /"dateModified":\s*"([\d-]+)"/.exec(h) || /"datePublished":\s*"([\d-]+)"/.exec(h);
      return row(`/blog/${f}`, m && m[1]);
    });
    const rows = [row('/', newest && day(newest)), row('/blog.html'), row('/support'), row('/warranty'), row('/partner'),
      ...list.map((p) => row(productUrl(p), p.updated_at && day(p.updated_at))), ...posts];
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`);
  }

  return { home, product, article, sitemap };
};
