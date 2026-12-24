/* knite-sync.js (22 Dec 2026)
 * Keeps knite.in in step with the products table (which mirrors Amazon):
 *  - homepage: product grid and a spares grid rendered from /api/shop/products
 *  - product page: Amazon image gallery, coverage wording, installation terms, Amazon link
 *  - everywhere: "warranty" -> "coverage"
 * Loaded with <script src="/knite-sync.js" defer>. If the API fails, the page stays as it was.
 */
(function () {
  'use strict';
  var ASIN = {
    'knite-core': 'B0HBKVG455', 'knite-flux': 'B0H6SNBZTS', 'knite-flux-white': 'B0H6NSN3PB',
    'knite-prime-white': 'B0HBKVZVVS', 'knite-prime-black': 'B0HBKL9SYF',
    'knite-shield-copper': 'B0HBKL9119', 'knite-shield-silver': 'B0HBL5VBJ1',
    'knite-edge-black': 'B0HBKZN3GM', 'knite-edge-silver': 'B0HBKS56MD',
    'knite-edge-max-silver': 'B0HWXT7G34', 'knite-edge-max-titanium': 'B0HWXG8SQK',
    'knite-aqua-flux': 'B0HJSQDWXS',
    'knite-service-kit-80': 'B0HX1T1RNN', 'knite-service-kit-alkaline-100': 'B0HX1X6J4Q',
    'knite-service-kit-uv-alkaline-100': 'B0HX1T1HH8', 'knite-ro-membrane-100': 'B0HX1W9CV6',
    'knite-inline-filter-set': 'B0HX1QQ1R1', 'knite-alkaline-mineralizer': 'B0HX1CRFND',
    'knite-uv-led-chamber': 'B0HX1PQDJ1', 'knite-pre-filter-kit': 'B0HX1M9BMW',
    'knite-spun-filter-4pk': 'B0HX1VXQVB', 'knite-booster-pump-100': 'B0HX1GY5CS'
  };
  var REPL = [
    [/up to [24]-year warranty/gi, 'up to 6-year coverage'],
    [/Free pan-India installation/g, 'Pan-India installation'],
    [/Free installation, nationwide service/g, 'Nationwide installation and service'],
    [/Warranty Claim/g, 'Coverage Claim'],
    [/WARRANTY/g, 'COVERAGE'], [/Warranty/g, 'Coverage'], [/warranty/g, 'coverage']
  ];
  function fixText(root) {
    if (!root) return;
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var p = n.parentNode && n.parentNode.nodeName;
        return (p === 'SCRIPT' || p === 'STYLE' || p === 'NOSCRIPT') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
    });
    var n, list = [];
    while ((n = w.nextNode())) if (/warranty|installation/i.test(n.nodeValue)) list.push(n);
    list.forEach(function (t) {
      var v = t.nodeValue;
      REPL.forEach(function (r) { v = v.replace(r[0], r[1]); });
      if (v !== t.nodeValue) t.nodeValue = v;
    });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function inr(x) { return Number(x).toLocaleString('en-IN', { maximumFractionDigits: 0 }); }
  function years(p) { var y = Math.round((Number(p.warranty_months) || 12) / 12); return y + '-Year'; }
  function imgs(p) {
    return (Array.isArray(p.images) ? p.images : []).map(function (i) { return i && i.url; })
      .filter(function (u) { return u && /^https?:\/\//.test(u); });
  }
  function isSpare(p) { return p.category === 'Spares'; }
  function freeInstall(p) { return p.specs && p.specs.installation === 'Free'; }

  function card(p) {
    var s = p.specs || {}, im = imgs(p)[0] || ('/products/' + p.slug + '.jpg');
    var pills = isSpare(p)
      ? [s.max_input_tds ? s.max_input_tds.replace('Up to ', '').replace(' ppm', ' TDS') : 'Universal fit']
      : [s.total_stages, s.storage_tank ? s.storage_tank + ' Tank' : '', s.max_input_tds ? s.max_input_tds.replace('Up to ', '').replace(' ppm', ' TDS') : '', s.uv_sterilisation === 'In-tank UV' ? 'In-tank UV' : ''];
    var perk = isSpare(p) ? 'Ships from New Delhi'
      : freeInstall(p) ? 'Free installation + service'
      : (s.filter_life ? s.filter_life + ' filter life' : 'Free pre-filter set');
    var rating = (p.review_count > 0 && p.rating_avg > 0)
      ? '<div class="product-rating"><span class="rating-num">★ ' + Number(p.rating_avg).toFixed(1) + ' (' + p.review_count + ')</span></div>' : '';
    var tag = isSpare(p) ? (p.short_desc || '').split('. ')[0] : [s.total_stages, s.purification_technology].filter(Boolean).join(' ');
    return '<a href="/product.html?slug=' + encodeURIComponent(p.slug) + '" class="product-card" aria-label="' + esc(p.name) + '">' +
      '<div class="product-image-area"><img class="product-photo" src="' + esc(im) + '" alt="' + esc(p.name) + '" loading="lazy" style="object-fit:contain"></div>' +
      '<div class="product-info">' + rating + '<h3>' + esc(p.name) + '</h3>' +
      '<p class="product-tagline">' + esc(tag) + '</p>' +
      '<div class="product-specs">' + pills.filter(Boolean).map(function (x) { return '<span class="spec-pill">' + esc(x) + '</span>'; }).join('') + '</div>' +
      (isSpare(p) ? '' : '<div class="card-warranty"><span class="cw-ic">🛡️</span><span class="cw-text"><strong>' + years(p) + ' Coverage</strong> · ' + esc(perk) + '</span></div>') +
      '<div class="product-price-row"><div class="price-block">' +
      (Number(p.mrp) > Number(p.selling_price) ? '<div class="price-meta"><span class="price-mrp">₹' + inr(p.mrp) + '</span></div>' : '') +
      '<div class="product-price"><sup>₹</sup>' + inr(p.selling_price) + '<small>all-incl.</small></div></div>' +
      '<span class="btn-buy">Buy Now</span></div></div></a>';
  }

  function homepage() {
    var grid = document.querySelector('#products .products-grid');
    if (!grid || grid.children.length && grid.hasAttribute('data-ssr')) return;   // already rendered on the server
    fetch('/api/shop/products').then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (list) {
        if (!Array.isArray(list) || !list.length) return;
        var pur = list.filter(function (p) { return !isSpare(p); });
        var sp = list.filter(isSpare);
        if (pur.length) grid.innerHTML = pur.map(card).join('');
        if (sp.length && !document.getElementById('spares')) {
          var sec = document.createElement('section');
          sec.className = 'products'; sec.id = 'spares';
          sec.innerHTML = '<div><div class="section-label">Spares &amp; Service</div><h2 class="section-title">RO Spares &amp; <span>Service Kits</span></h2></div>' +
            '<div class="products-grid">' + sp.map(card).join('') + '</div>';
          var prod = document.getElementById('products');
          prod.parentNode.insertBefore(sec, prod.nextSibling);
        }
      })
      .catch(function (e) { if (window.console) console.warn('knite-sync: product grid not refreshed', e); });
  }

  var cache = {};
  function getProduct(slug) {
    if (!cache[slug]) cache[slug] = fetch('/api/shop/products/' + encodeURIComponent(slug)).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
    return cache[slug];
  }
  function enhancePdp(root) {
    var pdp = root.querySelector('section.pdp');
    if (!pdp || pdp.getAttribute('data-ks')) return;
    pdp.setAttribute('data-ks', '1');
    var slug = new URLSearchParams(location.search).get('slug');
    if (!slug) return;
    getProduct(slug).then(function (p) {
      var g = imgs(p);
      var first = pdp.firstElementChild;
      if (g.length && first && (first.classList.contains('pdp-gallery') || first.classList.contains('pdp-img'))) {
        window.__gal = g; window.__galIdx = 0;
        var many = g.length > 1;
        var thumbs = many ? '<div class="pdp-thumbs">' + g.map(function (s, i) {
          return '<button type="button" class="pdp-thumb' + (i === 0 ? ' active' : '') + '" onmouseenter="setMainImg(' + i + ')" onfocus="setMainImg(' + i + ')" onclick="setMainImg(' + i + ')" aria-label="View ' + (i + 1) + '"><img src="' + esc(s) + '" alt="' + esc(p.name) + ' view ' + (i + 1) + '" loading="lazy"></button>';
        }).join('') + '</div>' : '';
        var arrows = many ? '<button type="button" class="gal-arrow gal-prev" onclick="galNav(-1)" aria-label="Previous image">&#8249;</button><button type="button" class="gal-arrow gal-next" onclick="galNav(1)" aria-label="Next image">&#8250;</button>' : '';
        var wrap = document.createElement('div');
        wrap.innerHTML = '<div class="pdp-gallery' + (many ? '' : ' single') + '"><div class="pdp-main" ontouchstart="galTouchStart(event)" ontouchend="galTouchEnd(event)"><img id="pdpMainImg" src="' + esc(g[0]) + '" alt="' + esc(p.name) + '" style="object-fit:contain">' + arrows + '</div>' + thumbs + '</div>';
        pdp.replaceChild(wrap.firstChild, first);
      }
      var spare = isSpare(p), free = freeInstall(p), y = years(p);
      var inst = spare ? '' : (free ? ' · Free installation' : ' · Installation chargeable (₹500–700 by area)');
      var pi = pdp.querySelector('.price-incl');
      if (pi) pi.textContent = 'Inclusive of all taxes' + inst + (spare ? '' : ' · ' + y.toLowerCase() + ' coverage');
      var wh = pdp.querySelector('.warranty-highlight');
      if (wh) {
        if (spare) wh.style.display = 'none';
        else {
          var st = wh.querySelector('strong'), sp = wh.querySelector('.wh-text span');
          if (st) st.textContent = y + ' Coverage' + (Number(p.warranty_months) >= 48 || /unconditional/i.test((p.specs || {}).warranty || '') ? ', unconditional' : '');
          if (sp) sp.textContent = (p.features && p.features[1]) || '';
        }
      }
      [].forEach.call(pdp.querySelectorAll('.trust-item'), function (t) {
        if (/Installation/i.test(t.textContent) && !free) t.innerHTML = '<span class="ic">🔧</span>' + (spare ? 'Easy DIY fit' : 'Installation ₹500–700');
        if (/Warranty|Coverage/i.test(t.textContent)) {
          if (spare) t.style.display = 'none'; else t.innerHTML = '<span class="ic">🛡️</span>' + y + ' Coverage';
        }
      });
      var asin = ASIN[slug], act = pdp.querySelector('.pdp-actions');
      if (asin && act && !pdp.querySelector('.ks-amazon')) {
        var a = document.createElement('a');
        a.className = 'ks-amazon'; a.href = 'https://www.amazon.in/dp/' + asin; a.target = '_blank'; a.rel = 'noopener';
        a.textContent = 'Also available on Amazon →';
        a.style.cssText = 'display:inline-block;margin:12px 0 4px;font-weight:600;color:#0369a1;text-decoration:underline';
        act.parentNode.insertBefore(a, act.nextSibling);
      }
      fixText(pdp);
    }).catch(function (e) { if (window.console) console.warn('knite-sync: product page not enhanced', e); });
  }

  function start() {
    fixText(document.body);
    homepage();
    var root = document.getElementById('pdp-root');
    if (root) {
      enhancePdp(root);
      new MutationObserver(function () { enhancePdp(root); fixText(root); }).observe(root, { childList: true, subtree: true });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
