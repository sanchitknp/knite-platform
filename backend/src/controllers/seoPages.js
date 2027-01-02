// Server-rendered public pages. Search engines get the real title, canonical,
// prices, product cards and structured data in the first HTML response, and every
// price on the site comes from the products table (tokens such as {{price:knite-core}}).
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { homesBadge, cardProof, ratingOf } = require('../data/homesBadge');
const coupons = require('./couponController');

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
// Service visits, filters and labour are included with Edge and Edge Max only. Free installation alone does not mean that.
const freeService = (p) => freeInstall(p) && /^knite-edge/.test(p.slug);
const tds = (p) => (p.specs?.max_input_tds || '').replace('Up to ', '').replace(' ppm', '');

// ── products: database first, last good copy next, committed sync file as a last resort ──
let cache = { at: 0, rows: null };
async function products() {
  if (cache.rows && Date.now() - cache.at < TTL_MS) return cache.rows;
  try {
    const r = await db.query(
      `SELECT p.*, COALESCE(rv.cnt,0)::int AS review_count, COALESCE(rv.total,0)::int AS rating_total
         FROM products p
         LEFT JOIN (SELECT product_id, COUNT(*) cnt, SUM(rating) total
                      FROM shop_reviews r WHERE status = 'published' AND NOT COALESCE((to_jsonb(r)->>'test')::boolean, false) GROUP BY product_id) rv ON rv.product_id = p.id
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

// ── The range: one card per family, colours as swatches ──
const FAMILIES = [
  { key: 'edge', name: 'Edge', line: 'Installation and service included', best: 'Lowest effort to own', photo: 'kitchen-edge',
    v: [['knite-edge-silver', 'Silver', '#cfd2d6'], ['knite-edge-black', 'Titanium Gold', '#8b8580']] },
  { key: 'edge-max', name: 'Edge Max', line: 'Our longest coverage, 100 GPD', best: 'Hard water and bigger families', photo: 'kitchen-edge-max',
    v: [['knite-edge-max-titanium', 'Titanium Gold', '#8b8580'], ['knite-edge-max-silver', 'Silver', '#cfd2d6']] },
  { key: 'shield', name: 'Shield', line: 'Copper, alkaline and UV inside the tank', best: 'Stored and tanker water', photo: 'kitchen-shield',
    v: [['knite-shield-copper', 'Copper', '#d4764a'], ['knite-shield-silver', 'Silver', '#cfd2d6']] },
  { key: 'prime', name: 'Prime', line: 'Copper and alkaline, with auto-flush', best: 'Better-tasting RO water', photo: 'kitchen-prime',
    v: [['knite-prime-white', 'White', '#ffffff'], ['knite-prime-black', 'Black', '#1c1e21']] },
  { key: 'core', name: 'Core', line: 'Made for hard water, 11 L tank', best: 'Hard water on a budget', photo: 'kitchen-core',
    v: [['knite-core', 'Black', '#1c1e21']] },
  { key: 'flux', name: 'Flux', line: 'Set the taste with a TDS controller', best: 'Choosing your own taste', photo: 'kitchen-flux',
    v: [['knite-flux', 'Black', '#1c1e21'], ['knite-flux-white', 'White', '#ffffff']] },
  { key: 'aqua-flux', name: 'Aqua Flux', line: 'Largest tank, for up to 3000 TDS', best: 'Lowest price, largest tank', photo: 'kitchen-aqua-flux',
    v: [['knite-aqua-flux', 'White', '#ffffff']] },
];
// Colour pairs share a specification, so each colour needs its own wording or Google treats the two pages as duplicates.
// [search description (up to 160 characters), sentence shown on the page]
const COLOURS = {
  'knite-flux': ['KNITE Flux in black: see-through filter chamber, 7-stage RO + UV + UF, TDS controller and 10 L tank, for water up to 3000 TDS. Free delivery across India.',
    'The black version has a clear top, so you can see the filters, over a matte black tank.'],
  'knite-flux-white': ['White KNITE Flux RO purifier for lighter kitchens. Set the taste with its TDS controller; 7 stages, 10 L tank, up to 3000 TDS. 10-day replacement.',
    'The white version pairs the same clear filter chamber with a white tank, to match light tiles and cabinets.'],
  'knite-prime-white': ['KNITE Prime in white: 10-stage RO with copper and alkaline stages, auto-flush and a 9 L tank, for water up to 3000 TDS. 2-year coverage, free delivery.',
    'The white version has a frosted, ribbed front on a white body, and suits a bright kitchen.'],
  'knite-prime-black': ['Black KNITE Prime RO purifier with a ribbed dark front and silver trim. Copper and alkaline stages, auto-flush, 2-year filter life, up to 3000 TDS.',
    'The black version has a dark ribbed front with a silver band, and sits well beside black appliances.'],
  'knite-shield-copper': ['KNITE Shield in black and copper: UV inside the 9 L tank, copper and alkaline stages, 10-stage RO for water up to 3000 TDS. 2-year coverage.',
    'The Copper version is a black body with a brushed copper-colour front panel.'],
  'knite-shield-silver': ['Silver KNITE Shield RO + UV purifier. In-tank UV keeps stored water safe between uses; 10 stages, 9 L tank, up to 3000 TDS. Free delivery across India.',
    'The Silver version is a silver body with a black front panel.'],
  'knite-edge-silver': ['KNITE Edge in silver: free installation, then free service visits for 4 years. 10-stage RO + UV, copper and alkaline, 9 L tank, up to 3000 TDS.',
    'The Silver version has a bright, faceted silver front with a black dispenser.'],
  'knite-edge-black': ['KNITE Edge in Titanium Gold, a warm metallic grey. RO + UV with copper and alkaline stages, auto-flush, 4-year coverage and free installation.',
    'Titanium Gold is a warm metallic grey, a softer look than Silver, with the same black dispenser.'],
  'knite-edge-max-silver': ['KNITE Edge Max in silver: our longest coverage, 6 years, with free installation and service. 100 GPD RO + UV, 9 L tank, for water up to 3000 TDS.',
    'The Silver version has a bright, faceted silver front with a black dispenser.'],
  'knite-edge-max-titanium': ['KNITE Edge Max in Titanium Gold. 100 GPD RO + UV + copper + Alkaline+ for hard water and bigger families, with 6 years of coverage and free service.',
    'Titanium Gold is a warm metallic grey, a softer look than Silver, with the same black dispenser.'],
};
// Store policy, shown on the page and given to Google in the same words
const REPLACE_DAYS = 10;
const { COD_MAX } = require('./shopController');
const familyOf = (slug) => FAMILIES.find((f) => f.v.some((x) => x[0] === slug));

const STORE = 'https://www.amazon.in/stores/page/E975AF9C-4DD6-4BFC-B725-20BCC52B0C9F';
const ASIN = {
  'knite-core': 'B0HBKVG455', 'knite-flux': 'B0H6SNBZTS', 'knite-flux-white': 'B0H6NSN3PB',
  'knite-prime-white': 'B0HBKVZVVS', 'knite-prime-black': 'B0HBKL9SYF', 'knite-shield-copper': 'B0HBKL9119', 'knite-shield-silver': 'B0HBL5VBJ1',
  'knite-edge-black': 'B0HBKZN3GM', 'knite-edge-silver': 'B0HBKS56MD', 'knite-edge-max-silver': 'B0HWXT7G34', 'knite-edge-max-titanium': 'B0HWXG8SQK',
  'knite-aqua-flux': 'B0HJSQDWXS', 'knite-service-kit-80': 'B0HX1T1RNN', 'knite-service-kit-alkaline-100': 'B0HX1X6J4Q',
  'knite-service-kit-uv-alkaline-100': 'B0HX1T1HH8', 'knite-ro-membrane-100': 'B0HX1W9CV6', 'knite-inline-filter-set': 'B0HX1QQ1R1',
  'knite-alkaline-mineralizer': 'B0HX1CRFND', 'knite-uv-led-chamber': 'B0HX1PQDJ1', 'knite-pre-filter-kit': 'B0HX1M9BMW',
  'knite-spun-filter-4pk': 'B0HX1VXQVB', 'knite-booster-pump-100': 'B0HX1GY5CS',
};
const amazon = (slug) => (ASIN[slug] ? `https://www.amazon.in/dp/${ASIN[slug]}` : STORE);
const cov = (s) => String(s ?? '').replace(/WARRANTY/g, 'COVERAGE').replace(/Warranty/g, 'Coverage').replace(/warranty/g, 'coverage').replace(/\bRs\.? ?(?=\d)/g, '₹');
const yr = (p) => `${years(p)}-year coverage`;
const price = (p) => `<b>₹${inr(p.selling_price)}</b>${Number(p.mrp) > Number(p.selling_price) ? `<s aria-label="MRP ₹${inr(p.mrp)}">₹${inr(p.mrp)}</s>` : ''}`;
const nice = (p) => String(p.name).replace(/^Knite\b/, 'KNITE');

module.exports = function seoPages(frontendPath) {
  const read = (f) => fs.readFileSync(path.join(frontendPath, f), 'utf8');
  const send = (res, html) => res.type('html').set('Cache-Control', 'public, max-age=0').send(html);
  const notFound = (res) => res.status(404).sendFile(path.join(frontendPath, '404.html'));

  // Clean studio photo if we have one, otherwise the first marketplace photo
  const clean = (p) => {
    const f = `/products/clean/${p.slug}.webp`;
    return fs.existsSync(path.join(frontendPath, f)) ? f : imageOf(p);
  };

  function familyCard(f, by, opt = {}) {
    const v = f.v.filter((x) => by[x[0]]);
    if (!v.length) return '';
    const p = by[v[0][0]], s = p.specs || {};
    const proof = cardProof(f, by, { test: opt.test });
    const deal = opt.deals && opt.deals[p.slug];
    const note = freeInstall(p) ? `${yr(p)}, free installation` : yr(p);
    const tags = [f.name, f.line, s.purification_technology, s.total_stages, s.uv_sterilisation === 'In-tank UV' ? 'in-tank uv' : '', 'ro water purifier', ...v.map((x) => x[1])].join(' ').toLowerCase();
    return `<article class="pc" data-min="${Math.min(...v.map((x) => Number(by[x[0]].selling_price)))}" data-years="${years(p)}" data-free="${freeInstall(p) ? 1 : 0}" data-copper="${/copper/i.test(s.purification_technology || '') ? 1 : 0}" data-tag="${esc(tags)}">
      <div class="tile"><img src="${esc(clean(p))}" alt="KNITE ${esc(f.name)} RO water purifier, ${esc(v[0][1])}" width="900" height="900"${opt.eager ? '' : ' loading="lazy"'} decoding="async"></div>
      <div class="pc-top"><h3><a href="${productUrl(p)}">${esc(f.name)}</a></h3>${v.length > 1 ? `<div class="sw" role="group" aria-label="Colour">${v.map((x, i) => {
        const q = by[x[0]];
        return `<button type="button" aria-pressed="${i === 0}" aria-label="${esc(x[1])}" title="${esc(x[1])}" data-href="${esc(productUrl(q))}" data-img="${esc(clean(q))}" data-price="${inr(q.selling_price)}" data-mrp="${Number(q.mrp) > Number(q.selling_price) ? inr(q.mrp) : ''}"${opt.deals && opt.deals[q.slug] ? ` data-deal="${inr(opt.deals[q.slug].price)}"` : ''} data-amz="${amazon(x[0])}"><i style="--c:${x[2]}"></i></button>`;
      }).join('')}</div>` : ''}</div>
      <p class="pc-line">${esc(f.line)}</p>
      ${proof}
      <div class="pc-price">${price(p)}</div>
      ${deal ? `<p class="pc-deal"><b>₹${inr(deal.price)}</b> with <i>${esc(deal.code)}</i></p>` : ''}
      <p class="pc-cov">${esc(note)}</p>
      ${opt.amazon ? `<a class="pc-amz" href="${amazon(p.slug)}" target="_blank" rel="noopener">Buy on Amazon</a>` : ''}
    </article>`;
  }
  const spareCard = (p, opt = {}) => `<article class="pc sp" data-tag="${esc(`${p.name} ${p.short_desc}`.toLowerCase())}">
      <div class="tile"><img src="${esc(clean(p))}" alt="${esc(nice(p))}" width="900" height="900" loading="lazy" decoding="async"></div>
      <div class="pc-top"><h3><a href="${productUrl(p)}">${esc(String(p.name).replace(/^Knite /, ''))}</a></h3></div>
      <div class="pc-price">${price(p)}</div>
      ${opt.amazon ? `<a class="pc-amz" href="${amazon(p.slug)}" target="_blank" rel="noopener">Buy on Amazon</a>` : ''}
    </article>`;

  // One choice on the review page. Spare parts are hidden there unless the customer came from a spare part.
  const reviewModel = (key, label, name, p, more = '"') => `<label class="mod${more} data-url="${productUrl(p)}" data-name="${esc(name)}"><input type="radio" name="model" value="${key}"><img src="${esc(clean(p))}" alt="" width="84" height="84"${more === '"' ? '' : ' loading="lazy"'}><span>${esc(label)}</span></label>`;
  function compareTable(by) {
    const fam = FAMILIES.map((f) => ({ f, p: by[f.v[0][0]] })).filter((x) => x.p);
    const g = (k, no = 'No') => ({ p }) => esc(p.specs?.[k] || no);
    const rows = [
      ['Price', ({ f }) => { const a = f.v.map((x) => by[x[0]]).filter(Boolean).map((p) => Number(p.selling_price)); return `<b>${Math.min(...a) !== Math.max(...a) ? 'From ' : ''}₹${inr(Math.min(...a))}</b>`; }],
      ['Best for', ({ f }) => esc(f.best)],
      ['Coverage', ({ p }) => `${years(p)} year${years(p) > 1 ? 's' : ''}`],
      ['Installation', ({ p }) => (freeInstall(p) ? 'Free' : '₹500–700 by area')],
      ['Water it handles', ({ p }) => `Up to ${tds(p)} TDS`],
      ['Purification', ({ p }) => esc(String(p.specs?.purification_technology || '').replace(/ \+ /g, ', '))],
      ['Stages', ({ p }) => esc(String(p.specs?.total_stages || '').replace('-stage', ''))],
      ['Tank', g('storage_tank', '')],
      ['UV', ({ p }) => (p.specs?.uv_sterilisation === 'In-tank UV' ? 'Yes, inside the tank' : p.specs?.uv_sterilisation === 'Yes' ? 'Yes' : 'No')],
      ['TDS controller', g('tds_controller')],
      ['Auto-flush', g('auto_flush')],
    ];
    return `<table class="cmp"><thead><tr><td></td>${fam.map(({ f, p }) => `<th scope="col"><a href="${productUrl(p)}"><img src="${esc(clean(p))}" alt="" width="120" height="120" loading="lazy">${esc(f.name)}</a></th>`).join('')}</tr></thead>
      <tbody>${rows.map(([label, fn]) => `<tr><th scope="row">${label}</th>${fam.map((x) => `<td>${fn(x) || '–'}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }

  // Shared <head> parts, product slots and prices for every store page
  const HEAD = `<link rel="icon" type="image/x-icon" href="/favicon.ico">
  <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png">
  <link rel="icon" type="image/png" sizes="96x96" href="/favicon-96.png">
  <link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/store.css?v=20261230a">
  <script src="/nav.js?v=20261229" defer></script>
  <script src="/store.js?v=20261230a" defer></script>`;

  const isTest = (req) => req.query.test === '1';          // sample badge numbers, see data/homesBadge.js
  // { slug: { code, price } } for every product a coupon shown on the site covers
  async function dealsFor(list) {
    const out = {};
    for (const p of list) if (p.stock > 0) { const d = await coupons.productOffer(p); if (d) out[p.slug] = d; }
    return out;
  }
  function fill(html, list, test, deals) {
    const by = Object.fromEntries(list.map((p) => [p.slug, p]));
    const spares = list.filter(isSpare);
    const data = () => FAMILIES.map((f) => {
      const v = f.v.filter((x) => by[x[0]]);
      if (!v.length) return null;
      const p = by[v[0][0]];
      return { key: f.key, name: f.name, line: f.line, years: years(p), free: freeInstall(p), tds: Number(tds(p)) || 3000,
        v: v.map((x) => ({ slug: x[0], colour: x[1], hex: x[2], price: Number(by[x[0]].selling_price), img: clean(by[x[0]]) })) };
    }).filter(Boolean);
    return applyTokens(html, list)
      .replace('<!--SSR:head-->', () => HEAD)
      .replace('<!--SSR:families-->', () => FAMILIES.map((f, i) => familyCard(f, by, { eager: i < 3, test, deals })).join('\n'))
      .replace('<!--SSR:families-shop-->', () => FAMILIES.map((f, i) => familyCard(f, by, { eager: i < 3, amazon: true, test, deals })).join('\n'))
      .replace('<!--SSR:spares-4-->', () => spares.slice(0, 4).map((p) => spareCard(p)).join('\n'))
      .replace('<!--SSR:spares-->', () => spares.map((p) => spareCard(p, { amazon: true })).join('\n'))
      .replace('<!--SSR:review-models-->', () => FAMILIES.map((f) => ({ f, p: by[f.v[0][0]] })).filter((x) => x.p).map(({ f, p }) => reviewModel(f.key, f.name, `KNITE ${f.name}`, p)).join('') + spares.map((p) => reviewModel(p.slug, String(p.name).replace(/^Knite /, ''), nice(p), p, ' sp" hidden')).join(''))
      .replace('<!--SSR:compare-->', () => compareTable(by))
      .replace('<!--SSR:data-->', () => `<script>window.KNITE_RANGE=${JSON.stringify(data()).replace(/</g, '\\u003c')}</script>`);
  }

  // Filled in on the server too, so the clock is there from the first moment; the script below then runs it every second
  const timeLeft = (ends) => {
    const s = Math.max(0, Math.floor((new Date(ends).getTime() + 60000 - Date.now()) / 1000)), two = (n) => String(Math.floor(n)).padStart(2, '0');
    return [[two(s / 86400), 'days'], [two((s % 86400) / 3600), 'hours'], [two((s % 3600) / 60), 'mins'], [two(s % 60), 'secs']];
  };
  const saleBanner = (o, best) => `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400&display=swap">
<section class="sale" id="home" data-section="new_year_sale">
  <canvas id="saleSky" aria-hidden="true"></canvas>
  <div class="w">
    <div class="sale-t">
      <h1>New Year <span>sale</span> is live</h1>
      <p class="sale-l"><span>An extra ${esc(o.off)} ${esc(o.on)}.</span> <span>Save up to ₹${inr(best)}.</span></p>
      <div class="sale-c">
        <div><small>Your New Year code</small><b>${esc(o.code)}</b></div>
        <button type="button" id="saleUse" data-code="${esc(o.code)}" data-track="Sale: use code">Apply</button>
      </div>
      <p class="sale-n" id="saleNote" role="status">${o.terms ? `Works ${esc(o.terms)}.` : 'For online payment and cash on delivery.'}</p>
      <div class="hero-b"><a class="btn sale-b" href="#products" id="saleShop" data-track="Sale: shop">Shop the sale</a><a class="btn sale-g" href="/find" data-track="Sale: help me choose">Help me choose</a></div>
      <div class="sale-e"><p>Ends ${esc(o.until)}</p>
        <div class="sale-k" id="saleLeft" role="timer" aria-live="off" aria-label="Time left in the sale" data-ends="${new Date(o.ends).toISOString()}">${timeLeft(o.ends).map(([n, w]) => `<span><b>${n}</b><small>${w}</small></span>`).join('')}</div></div>
    </div>
    <div class="sale-i" aria-hidden="true"><i class="glow"></i><i class="halo"></i><i class="floor"></i><img src="/products/sale-range.webp" alt="" width="1208" height="1060" fetchpriority="high"></div>
  </div>
</section>
<script>(function(){var d=document,b=d.getElementById('saleUse'),n=d.getElementById('saleNote'),l=d.getElementById('saleLeft'),end=new Date(l.dataset.ends).getTime()+60000,c=b.dataset.code;
function has(){try{return localStorage.getItem('kn_coupon')===c}catch(e){return false}}
function on(){b.textContent='Applied';b.classList.add('on');n.textContent='Done. The discount shows in your cart and at checkout.'}
function use(){try{localStorage.setItem('kn_coupon',c)}catch(e){return false}on();return true}
if(has())on();b.addEventListener('click',use);d.getElementById('saleShop').addEventListener('click',use);
var u=[].slice.call(l.querySelectorAll('b')),was=[];
function t(){var S=Math.floor((end-Date.now())/1000);if(S<0){clearInterval(k);setTimeout(function(){location.reload()},25000);return}
[Math.floor(S/86400),Math.floor(S%86400/3600),Math.floor(S%3600/60),S%60].forEach(function(v,i){v=(v<10?'0':'')+v;if(was[i]!==v){u[i].textContent=v;if(was[i]!==undefined){u[i].classList.remove('tk');void u[i].offsetWidth;u[i].classList.add('tk')}was[i]=v}})}
var k=setInterval(t,1000);t();d.addEventListener('visibilitychange',function(){if(!d.hidden)t()})})()</script>
<script>
// Golden fireworks above and behind the purifiers: a rocket climbs, opens, and its glowing threads bend down and fade.
// Runs only while the banner is on screen. People who ask their device for less motion see one drawn frame, standing still.
(function () {
  var c = document.getElementById('saleSky'), x = c && c.getContext && c.getContext('2d'), stage = document.querySelector('.sale-i');
  if (!x) return;
  var still = matchMedia('(prefers-reduced-motion: reduce)').matches, W, H, B, U, rockets = [], sparks = [], next = 0, last = 0, on = false, raf = 0, turn = 0, R = Math.random;
  var INK = ['255,214,160', '240,170,120', '255,236,214', '226,140,92'];
  // where they open: share of the picture's width and height, around and above the purifiers
  var SPOT = [[.06, .2], [.93, .13], [.3, .02], [.74, .0], [-.03, .42], [1.0, .36], [.52, -.04]];
  function size() {
    var s = c.parentNode.getBoundingClientRect(), r = stage.getBoundingClientRect(), k = Math.min(2, devicePixelRatio || 1); W = s.width; H = s.height;
    B = { x: r.left - s.left, y: r.top - s.top, w: r.width, h: r.height }; U = Math.max(.62, B.w / 640);
    c.width = Math.round(W * k); c.height = Math.round(H * k); x.setTransform(k, 0, 0, k, 0, 0); x.lineCap = 'round';
  }
  function open(X, Y, ink) {
    var n = 34 + Math.floor(R() * 10), v = (215 + R() * 90) * U;
    for (var i = 0; i < n; i++) {
      var a = i / n * 6.283 + (R() - .5) * .14, q = v * (i % 3 ? .9 + R() * .18 : .5 + R() * .2);
      sparks.push({ x: X, y: Y, bx: X, by: Y, vx: Math.cos(a) * q, vy: Math.sin(a) * q, t: 0, d: 1.7 + R() * .8, w: (i % 3 ? 1.6 : 1.15) * Math.max(.9, U), ink: i % 3 ? ink : INK[2], tw: R() * 6 });
    }
    sparks.push({ flash: 1, x: X, y: Y, t: 0, d: .45 });
  }
  function launch() {
    var s = SPOT[turn % SPOT.length], tx = Math.min(W - 20, Math.max(14, B.x + (s[0] + (R() - .5) * .06) * B.w)), ty = Math.max(26, B.y + (s[1] + .06 + (R() - .5) * .05) * B.h);
    rockets.push({ x0: tx + (B.x + B.w * .5 - tx) * .2, y0: B.y + B.h * .62, tx: tx, ty: ty, t: 0, d: .85 + R() * .2, ink: INK[turn++ % 4] });
  }
  function draw(dt) {
    x.clearRect(0, 0, W, H); x.globalCompositeOperation = 'lighter';
    rockets = rockets.filter(function (r) {
      r.t += dt; var p = Math.min(1, r.t / r.d), at = function (p) { p = Math.max(0, p); var e = 1 - Math.pow(1 - p, 2.2); return [r.x0 + (r.tx - r.x0) * p, r.y0 + (r.ty - r.y0) * e]; }, a = at(p), b = at(p - .2);
      var g = x.createLinearGradient(b[0], b[1], a[0], a[1]); g.addColorStop(0, 'rgba(255,190,130,0)'); g.addColorStop(1, 'rgba(255,226,190,' + (.9 - .5 * p) + ')');
      x.strokeStyle = g; x.lineWidth = 1.3 * Math.max(.85, U); x.beginPath(); x.moveTo(b[0], b[1]); x.lineTo(a[0], a[1]); x.stroke();
      if (p < 1) return true; open(r.tx, r.ty, r.ink); return false;
    });
    sparks = sparks.filter(function (s) {
      s.t += dt; var p = s.t / s.d; if (p >= 1) return false;
      if (s.flash) { var q = 120 * U * (.4 + p * .8), f = x.createRadialGradient(s.x, s.y, 0, s.x, s.y, q); f.addColorStop(0, 'rgba(255,205,150,' + (.34 * (1 - p)) + ')'); f.addColorStop(1, 'rgba(255,170,110,0)'); x.fillStyle = f; x.fillRect(s.x - q, s.y - q, q * 2, q * 2); return true; }
      var k = Math.exp(-2.3 * dt); s.vx *= k; s.vy = s.vy * k + 46 * U * dt; s.x += s.vx * dt; s.y += s.vy * dt;
      var j = 1 - Math.exp(-(1.1 + 2.6 * p) * dt); s.bx += (s.x - s.bx) * j; s.by += (s.y - s.by) * j;   // the tail follows the spark
      var o = Math.min(1, 1.25 * Math.pow(1 - p, 1.15)); if (p > .5) o *= .6 + .4 * Math.sin(s.t * 30 + s.tw);
      var g = x.createLinearGradient(s.bx, s.by, s.x, s.y); g.addColorStop(0, 'rgba(' + s.ink + ',0)'); g.addColorStop(1, 'rgba(' + s.ink + ',' + Math.max(0, o).toFixed(3) + ')');
      x.strokeStyle = g; x.lineWidth = s.w; x.beginPath(); x.moveTo(s.bx, s.by); x.lineTo(s.x + .01, s.y); x.stroke();
      x.fillStyle = 'rgba(255,240,220,' + Math.max(0, o * .9).toFixed(3) + ')'; x.beginPath(); x.arc(s.x, s.y, s.w * .8, 0, 6.3); x.fill(); return true;
    });
  }
  function frame(now) {
    if (!on) { raf = 0; return; }
    raf = requestAnimationFrame(frame);
    var dt = Math.min(.04, (now - last) / 1000 || .016); last = now;
    if (now > next && sparks.length < 150) { launch(); next = now + 700 + R() * 700; }
    draw(dt);
  }
  function go(v) { on = v; if (on && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  size();
  if (still) { open(B.x + B.w * .04, B.y + B.h * .2, INK[0]); open(B.x + B.w * .95, B.y + B.h * .14, INK[1]); for (var i = 0; i < 34; i++) draw(.016); return; }
  addEventListener('resize', size);
  if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { go(e[e.length - 1].isIntersecting); }).observe(c); else go(true);
})();
</script>`;

  // GET /
  async function home(req, res) {
    const list = await products();
    const purifiers = list.filter((p) => !isSpare(p));
    const itemList = { '@context': 'https://schema.org', '@type': 'ItemList', name: 'KNITE RO water purifiers',
      itemListElement: purifiers.map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: nice(p), url: SITE + productUrl(p) })) };
    const org = { '@context': 'https://schema.org', '@type': 'Organization', name: 'KNITE', legalName: 'Axios Enterprise LLP', url: `${SITE}/`, logo: `${SITE}/icon-512.png`,
      sameAs: ['https://www.instagram.com/knite.india/', STORE], contactPoint: { '@type': 'ContactPoint', contactType: 'customer support', telephone: '+91-91960-68335', email: 'support@knite.in', areaServed: 'IN' } };
    const offer = await coupons.siteOffer(), deals = offer ? await dealsFor(list) : {};
    let html = read('index.html'), sale = '';
    // New Year sale: the banner takes the top of the page while a coupon that starts with NEWYEAR is shown on the site.
    // The usual banner moves under the purifiers, and comes back up by itself when the coupon ends or is switched off.
    const hero = /<!--HERO-->([\s\S]*?)<!--\/HERO-->/, best = Math.max(0, ...purifiers.map((p) => (deals[p.slug] ? deals[p.slug].off : 0)));
    if (offer && /^NEWYEAR/.test(offer.code) && best) {
      const usual = html.match(hero)[1].replace(/<(\/?)h1>/g, '<$1h2>').replace(' fetchpriority="high"', ' loading="lazy"');
      html = html.replace(hero, '').replace('<!--SSR:hero-below-->', () => usual);
      sale = saleBanner(offer, best);
    }
    html = html.replace(/<!--\/?HERO-->/g, '');
    const bar = sale ? sale : offer ? `<a class="offer" href="#products" data-track="Offer bar"><b>${esc(offer.title)}</b> <span>Use code <b>${esc(offer.code)}</b>${offer.terms ? ` ${esc(offer.terms)}` : ''}, until ${esc(offer.until)}</span></a>` : '';
    send(res, fill(html, list, isTest(req), deals).replace('<!--SSR:hero-below-->', '').replace('<!--SSR:offer-->', () => bar).replace('<!--SSR:schema-->', () => ld(org) + '\n' + ld(itemList)));
  }

  // GET /shop, /find, /about, /contact, /faq, /review, /mumbai (booking form of the 24-hour ad; kept out of Google)
  const PAGES = ['shop', 'find', 'about', 'contact', 'faq', 'review', 'mumbai'];
  async function page(req, res) {
    const name = String(req.path || '').replace(/^\//, '').replace(/\.html$/, '');
    if (!PAGES.includes(name)) return notFound(res);
    const list = await products();
    const html = fill(read(`${name}.html`), list, isTest(req), name === 'shop' ? await dealsFor(list) : {});
    send(res, html.replace('</head>', () => `${faqSchema(html)}\n</head>`));
  }

  const SPEC_LABELS = [
    ['Purification', [['purification_technology', 'Technology'], ['total_stages', 'Stages'], ['purification_chain', 'Stage by stage'], ['ro_membrane', 'RO membrane'], ['tds_rejection', 'TDS rejection'], ['max_input_tds', 'Water it handles'],
      ['uv_sterilisation', 'UV'], ['ultrafiltration', 'UF'], ['alkaline_mineraliser', 'Alkaline and minerals'], ['tds_controller', 'TDS controller'], ['auto_flush', 'Auto-flush'], ['antiscalant_doser', 'Antiscalant'], ['suitable_water_source', 'Suitable water'], ['filter_life', 'Filter life']]],
    ['Capacity and build', [['purification_capacity', 'Capacity'], ['storage_tank', 'Tank'], ['tank_material', 'Tank material'], ['booster_pump', 'Booster pump'], ['feed_water_pressure', 'Feed water pressure'], ['feed_water_temperature', 'Feed water temperature'],
      ['operating_voltage', 'Voltage'], ['power_consumption', 'Power'], ['dimensions', 'Dimensions (W × D × H)'], ['net_weight', 'Weight'], ['body_material', 'Body'], ['finish_colour', 'Colour']]],
    ['Coverage and service', [['warranty', 'Coverage'], ['warranty_filters', 'Filter coverage'], ['installation', 'Installation'], ['in_the_box', 'In the box'], ['country_of_origin', 'Made in'], ['marketed_by', 'Sold by']]],
  ];
  function specTables(p) {
    const s = p.specs || {}, used = new Set();
    const cell = (k, v) => (k === 'installation' && isSpare(p) ? ['Fit', v] : null);
    const groups = SPEC_LABELS.map(([title, keys]) => [title, keys.filter(([k]) => s[k] !== undefined && s[k] !== null && s[k] !== '').map(([k, label]) => { used.add(k); return cell(k, s[k]) || [label, s[k]]; })]);
    const rest = Object.entries(s).filter(([k, v]) => !used.has(k) && v !== null && v !== '').map(([k, v]) => [k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), v]);
    if (rest.length) groups[1][1].push(...rest);
    return groups.filter(([, rows]) => rows.length).map(([title, rows]) => `<div><h3>${isSpare(p) && title === 'Coverage and service' ? 'Details' : title}</h3><dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(cov(v))}</dd></div>`).join('')}</dl></div>`).join('');
  }

  // GET /product.html?slug=…
  async function product(req, res) {
    const slug = typeof req.query.slug === 'string' ? req.query.slug : '';
    if (!slug) return res.redirect(301, '/shop');
    const list = await products();
    const by = Object.fromEntries(list.map((x) => [x.slug, x]));
    const p = by[slug];
    if (!p) return Object.hasOwn(OLD_SLUGS, slug) ? res.redirect(301, `/product.html?slug=${OLD_SLUGS[slug]}`) : notFound(res);

    const s = p.specs || {}, spare = isSpare(p), fam = familyOf(slug), free = freeInstall(p);
    const name = nice(p), url = SITE + productUrl(p), img = clean(p);
    const abs = (u) => (u.startsWith('/') ? SITE + u : u);
    const photo = fam && fs.existsSync(path.join(frontendPath, 'photos', `${fam.photo}.webp`)) ? `/photos/${fam.photo}.webp` : '';
    // our clean photo first, then the kitchen photo, then the marketplace gallery without its badged first image
    const gallery = [img, ...(photo ? [photo] : []), ...imagesOf(p).slice(1)];
    const title = spare ? `${p.name} | Knite` : `${p.name} RO Water Purifier: ${[s.total_stages, s.storage_tank].filter(Boolean).join(', ')}`;
    const colour = COLOURS[slug];
    const desc = colour ? colour[0] : cov(p.short_desc).slice(0, 160);
    const schema = { '@context': 'https://schema.org', '@type': 'Product', name: spare ? p.name : `${p.name} RO Water Purifier`,
      description: `${colour ? `${colour[1]} ` : ''}${cov(p.long_desc || p.short_desc)}`, sku: p.sku, brand: { '@type': 'Brand', name: 'Knite' }, image: gallery.map(abs), url,
      offers: { '@type': 'Offer', url, priceCurrency: 'INR', price: Number(p.selling_price).toFixed(2),
        itemCondition: 'https://schema.org/NewCondition', availability: `https://schema.org/${p.stock > 0 ? 'InStock' : 'OutOfStock'}`,
        seller: { '@type': 'Organization', name: 'Knite' },
        shippingDetails: { '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value: 0, currency: 'INR' }, shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'IN' } },
        hasMerchantReturnPolicy: { '@type': 'MerchantReturnPolicy', applicableCountry: 'IN', returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
          merchantReturnDays: REPLACE_DAYS, returnMethod: 'https://schema.org/ReturnByMail', returnFees: 'https://schema.org/FreeReturn', refundType: 'https://schema.org/ExchangeRefund' } } };
    if (colour) schema.color = fam.v.find((x) => x[0] === slug)[1];
    const rated = ratingOf(fam ? fam.v.map((x) => by[x[0]]).filter(Boolean) : [p]);
    if (rated.n > 0) schema.aggregateRating = { '@type': 'AggregateRating', ratingValue: rated.avg.toFixed(1), ratingCount: rated.n };
    const crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` }, { '@type': 'ListItem', position: 2, name: spare ? 'Spares' : 'Purifiers', item: `${SITE}/shop` }, { '@type': 'ListItem', position: 3, name, item: url }] };

    const out = !(p.stock > 0), offer = out ? null : await coupons.productOffer(p);
    const off = Number(p.mrp) > Number(p.selling_price) ? Math.round((1 - p.selling_price / p.mrp) * 100) : 0;
    const ask = `href="/contact.html" data-callback data-wa-text="${esc(`Hi KNITE, I have a question about ${name}.`)}"`;
    const key = spare ? [] : [
      [String(s.max_input_tds || '').replace('Up to ', '').replace(' ppm', ''), 'max TDS'], [String(s.storage_tank || ''), 'tank'],
      [String(s.total_stages || '').replace('-stage', ''), 'stages'], [String(years(p)), years(p) > 1 ? 'years covered' : 'year covered']].filter((x) => x[0]);
    const feats = (p.features || []).map(cov).filter((f) => !/^Installation is chargeable/i.test(f));
    const I = { truck: '<path d="M2 6h11v10H2zM13 9h4l4 4v3h-8M6 19a1.8 1.8 0 100-3.6A1.8 1.8 0 006 19zM17 19a1.8 1.8 0 100-3.6 1.8 1.8 0 000 3.6z"/>',
      tool: '<path d="M14.5 6.5a4 4 0 005 5L11 20a2.1 2.1 0 01-3-3l8.5-8.5M14.5 6.5L17 4a4 4 0 00-5.4 4.6"/>', swap: '<path d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5"/>', shield: '<path d="M12 3l8 3v6c0 4.5-3.2 7.7-8 9-4.8-1.3-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5"/>' };
    const ic = (k) => `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${I[k]}</svg>`;
    const body = `
    <div class="pd">
      <div class="pd-gal" data-section="photos"><div class="pd-main" id="galMain" tabindex="0" aria-label="Product photos">${gallery.map((g, i) => `<figure class="${i === 0 ? 'cut' : g.startsWith('/photos/') ? 'full' : ''}"><img src="${esc(g)}" alt="${esc(name)}${i ? `, photo ${i + 1}` : ''}" ${i ? 'loading="lazy"' : 'fetchpriority="high"'} width="900" height="900" decoding="async"></figure>`).join('')}</div>
        <div class="pd-thumbs" id="galThumbs">${gallery.map((g, i) => `<button type="button" aria-label="Photo ${i + 1}" aria-pressed="${i === 0}"><img src="${esc(g)}" alt="" width="80" height="80" loading="lazy"></button>`).join('')}</div></div>
      <div class="pd-info">
        <h1>${esc(name)}</h1>
        ${rated.n > 0 ? `<a class="cp-r pd-r" href="#reviews" aria-label="Rated ${rated.avg.toFixed(1)} out of 5, ${rated.n} rating${rated.n === 1 ? '' : 's'}"><b>${rated.avg.toFixed(1)}</b><i style="--r:${(rated.avg * 20).toFixed(0)}%" aria-hidden="true"></i><span>(${rated.n.toLocaleString('en-IN')})</span></a>` : ''}
        <p class="pd-line">${esc(spare ? cov(p.short_desc) : `${fam ? fam.line : cov(p.short_desc)}.${colour ? ` ${colour[1]}` : ''}`)}</p>
        ${fam ? homesBadge(fam, by, { test: isTest(req) }) : ''}
        <div data-section="price"><div class="pd-price">${price(p)}${off ? `<em>${off}% off</em>` : ''}</div>
        <p class="pd-tax">Includes all taxes. Free delivery across India.${Number(p.selling_price) <= COD_MAX ? ' Pay online or cash on delivery.' : ''}</p>${offer ? `<p class="pd-offer"><b>₹${inr(offer.price)}</b> with code <b>${esc(offer.code)}</b>${offer.online ? ' when you pay online' : ''}, until ${esc(offer.until)}</p>` : ''}</div>
        ${key.length ? `<ul class="pd-key" data-section="key_specs">${key.map(([a, b]) => `<li><b>${esc(a)}</b>${esc(b)}</li>`).join('')}</ul>` : ''}
        ${fam && fam.v.length > 1 ? `<div class="pd-col"><span>Colour: <b>${esc(fam.v.find((x) => x[0] === slug)[1])}</b></span><div class="sw">${fam.v.filter((x) => by[x[0]]).map((x) => `<a href="${productUrl(by[x[0]])}" aria-label="${esc(x[1])}" title="${esc(x[1])}"${x[0] === slug ? ' aria-current="true"' : ''}><i style="--c:${x[2]}"></i></a>`).join('')}</div></div>` : ''}
        <div class="pd-buy" id="buyBox" data-section="buy_box">
          <div class="qty" role="group" aria-label="Quantity"><button type="button" data-q="-1" aria-label="One less">−</button><output id="qty">1</output><button type="button" data-q="1" aria-label="One more">+</button></div>
          <button type="button" class="btn btn-line" id="addBtn"${out ? ' disabled' : ''}>Add to cart</button>
          <button type="button" class="btn btn-cu" id="buyBtn"${out ? ' disabled' : ''}>${out ? 'Out of stock' : 'Buy now'}</button>
        </div>
        <a class="pd-amz" data-section="amazon" href="${amazon(slug)}" target="_blank" rel="noopener" data-track="Buy on Amazon" aria-label="Buy ${esc(name)} on Amazon, opens in a new tab"><img src="/available-at-amazon.png" alt="Available at Amazon" width="92" height="49" decoding="async"><svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 11 11 5M6 5h5v5"/></svg></a>
        <ul class="pd-svc">
          ${spare ? `<li>${ic('truck')}<div><b>Free delivery across India</b>Prices include all taxes.</div></li><li>${ic('tool')}<div><b>Fits most domestic RO purifiers</b>Not sure it fits yours? <a ${ask} data-wa="Ask us on WhatsApp">Ask us for a call back</a></div></li>`
      : `<li data-section="installation">${ic('tool')}<div><b>${free ? 'Free installation at your home' : 'Installation at your home, ₹500–700 by area'}</b>A local technician visits within 24 hours of delivery.
            <div class="pin"><form data-pin><input inputmode="numeric" maxlength="6" placeholder="Your pincode" aria-label="Your pincode" autocomplete="postal-code"><button type="submit">Check</button></form><output aria-live="polite"></output></div></div></li>
          <li data-section="coverage">${ic('shield')}<div><b>${years(p)}-year coverage</b>${esc(freeService(p) ? 'Parts, filters, labour and service visits included.' : s.filter_life ? `Filters rated for ${s.filter_life}. Technician visits are chargeable.` : 'Technician visits are chargeable.')} <a href="/warranty">What’s covered</a></div></li>`}
          <li data-section="replacement">${ic('swap')}<div><b>${REPLACE_DAYS}-day replacement</b>Ask within ${REPLACE_DAYS} days of delivery. We pay for return shipping.</div></li>
        </ul>
        <p class="pd-ask">Questions first? You can <span hidden data-wa-on><a ${ask} data-wa="WhatsApp us">WhatsApp us</a>, </span><a href="tel:+919196068335">call +91 91960 68335</a>, ${spare ? 'or ' : ''}<a href="/contact.html" data-callback>request a call back</a>${spare ? '' : ', or <a href="/find">check it suits your water</a>'}.</p>
      </div>
    </div>
    ${feats.length ? `<section class="pd-sec" data-section="what_you_get"><h2>${spare ? 'What you get' : `What you get with ${esc(fam ? fam.name : name)}`}</h2><ul class="pd-feats">${feats.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></section>` : ''}
    ${Object.keys(s).length ? `<section class="pd-sec" data-section="specifications"><h2>Specifications</h2><div class="pd-specs">${specTables(p)}</div></section>` : ''}`;

    const others = spare ? list.filter((x) => x.slug !== slug && isSpare(x)).slice(0, 4).map((x) => spareCard(x)).join('')
      : FAMILIES.filter((f) => f !== fam).map((f) => ({ f, d: Math.abs(Number(by[f.v[0][0]]?.selling_price || 1e9) - Number(p.selling_price)) })).sort((x, y) => x.d - y.d).slice(0, 4)
        .sort((x, y) => FAMILIES.indexOf(x.f) - FAMILIES.indexOf(y.f)).map((x) => familyCard(x.f, by, { test: isTest(req) })).join('');
    const related = `<section class="pd-sec" data-section="related"><div class="sec-h"><h2>${spare ? 'Other spares' : 'Compare with'}</h2><a class="link" href="${spare ? '/shop#spares' : '/shop#compare'}">${spare ? 'All spares and kits' : 'Compare all side by side'}</a></div><div class="grid">${others}</div></section>`;

    const set = (html, re, value) => html.replace(re, (_, x) => x + esc(value));
    let html = read('product.html').replace('<!--SSR:head-->', () => HEAD);
    html = html.replace(/<title id="page-title">[^<]*/, () => `<title id="page-title">${esc(title)}`);
    html = set(html, /(<meta id="meta-desc"[^>]*content=")[^"]*/, desc);
    html = set(html, /(<link id="canonical-link"[^>]*href=")[^"]*/, url);
    html = set(html, /(<link rel="alternate" hreflang="en-IN" href=")[^"]*/, url);
    html = set(html, /(<meta id="og-url"[^>]*content=")[^"]*/, url);
    html = set(html, /(<meta id="og-title"[^>]*content=")[^"]*/, title);
    html = set(html, /(<meta id="og-desc"[^>]*content=")[^"]*/, desc);
    html = set(html, /(<meta (?:property="og:image"|name="twitter:image") content=")[^"]*/g, abs(img));
    const js = { slug, name, price: Number(p.selling_price), stock: Number(p.stock) || 0, img, amazon: amazon(slug), asin: ASIN[slug] || '', spare, family: fam ? fam.key : '', model: fam ? fam.name : '' };
    html = html.replace('</head>', () => `${ld(schema)}\n${ld(crumbs)}\n</head>`)
      .replace('<!--SSR:crumbs-->', () => `<a href="/">Home</a> / <a href="/shop${spare ? '#spares' : ''}">${spare ? 'Spares' : 'Purifiers'}</a> / ${esc(fam ? fam.name : String(p.name).replace(/^Knite /, ''))}`)
      .replace('<!--SSR:product-->', () => body)
      .replace('<!--SSR:related-->', () => related)
      .replace('<!--SSR:data-->', () => `<script>window.KNITE_PRODUCT=${JSON.stringify(js).replace(/</g, '\\u003c')}</script>`);
    if (spare) html = html.replace(/<!--purifier-only-->[\s\S]*?<!--\/purifier-only-->/g, '');
    send(res, applyTokens(html, list));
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
    const rows = [row('/', newest && day(newest)), row('/shop', newest && day(newest)), row('/find'), row('/faq'), row('/about'), row('/contact'), row('/blog.html'), row('/support'), row('/warranty'), row('/partner'),
      ...list.map((p) => row(productUrl(p), p.updated_at && day(p.updated_at))), ...posts];
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`);
  }

  return { home, page, PAGES, product, article, sitemap };
};
module.exports.FAMILIES = FAMILIES;
module.exports.familyOf = familyOf;
