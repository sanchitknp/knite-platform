/* knite-sync.js (22 Dec 2026)
 * Keeps knite.in in step with the products table (which mirrors Amazon):
 *  - homepage: product grid and a spares grid rendered from /api/shop/products
 *  - product page: Amazon image gallery, coverage wording, installation terms, Amazon link
 *  - everywhere: "warranty" -> "coverage"
 *  - 24 Dec 2026: Amazon Brand Store linked (hero badge, where-to-buy, footer, below product grid, product pages)
 *  - 24 Dec 2026: "Buy on Amazon" button (amazon.in/dp/ASIN) on every product card and product page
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
  var STORE = 'https://www.amazon.in/stores/page/E975AF9C-4DD6-4BFC-B725-20BCC52B0C9F';
  function storeLinks() {
    // old marketplace-search links -> the KNITE Brand Store
    [].forEach.call(document.querySelectorAll('a[href*="amazon.in/s?k="]'), function (a) { a.href = STORE; a.rel = 'noopener'; });
    [].forEach.call(document.querySelectorAll('.platform-card-amazon .platform-card-text span'), function (sp) { sp.textContent = 'Visit the KNITE Brand Store'; });
    [].forEach.call(document.querySelectorAll('a.catalogue-link'), function (a) { if (/amazon/i.test(a.textContent)) a.textContent = '🛒 Shop the full KNITE range on our Amazon Brand Store →'; });
    var prod = document.querySelector('#products .products-grid');
    if (prod && !document.querySelector('.ks-store-cta')) {
      prod.insertAdjacentHTML('afterend', '<div class="ks-store-cta" style="text-align:center;margin:28px 0 8px"><a class="ks-amz" href="' + STORE + '" target="_blank" rel="noopener" style="padding:13px 22px;font-size:15px">Visit the KNITE Brand Store on Amazon →</a></div>');
    }
    var col = document.querySelector('footer .footer-col ul');
    if (col && !col.querySelector('.ks-store-li')) {
      col.insertAdjacentHTML('beforeend', '<li class="ks-store-li"><a href="' + STORE + '" target="_blank" rel="noopener">KNITE Store on Amazon</a></li>');
    }
  }
  function amz(slug) { return ASIN[slug] ? 'https://www.amazon.in/dp/' + ASIN[slug] : ''; }
  var AMZ_CSS = '.ks-amz{display:inline-flex;align-items:center;justify-content:center;gap:6px;background:#ff9900;color:#111;font-weight:700;border-radius:10px;text-decoration:none;cursor:pointer;white-space:nowrap;border:1px solid #e88b00;transition:background .15s}' +
    '.ks-amz:hover{background:#f08800}.ks-amz img{height:14px;width:auto;display:block}' +
    '.ks-amz-card{margin-top:10px;padding:9px 12px;font-size:13px;width:100%}' +
    '.ks-amz-pdp{padding:13px 18px;font-size:15px;margin:4px 0 20px;width:100%;max-width:420px}.ks-amz-pdp img{height:18px}';
  function addCss() {
    if (document.getElementById('ks-amz-css')) return;
    var st = document.createElement('style'); st.id = 'ks-amz-css'; st.textContent = AMZ_CSS; document.head.appendChild(st);
  }
  function isSpare(p) { return p.category === 'Spares'; }
  function freeInstall(p) { return p.specs && p.specs.installation === 'Free'; }

  function card(p) {
    var s = p.specs || {}, im = imgs(p)[0] || ('/products/' + p.slug + '.jpg');
    var pills = isSpare(p)
      ? [s.max_input_tds ? s.max_input_tds.replace('Up to ', '').replace(' ppm', ' TDS') : 'Universal fit']
      : [s.total_stages, s.storage_tank ? s.storage_tank + ' Tank' : '', s.max_input_tds ? s.max_input_tds.replace('Up to ', '').replace(' ppm', ' TDS') : '', s.uv_sterilisation === 'In-tank UV' ? 'In-tank UV' : ''];
    var perk = isSpare(p) ? 'Ships from New Delhi'
      : freeInstall(p) ? (/^knite-edge/.test(p.slug) ? 'Free installation + service' : 'Free installation')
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
      '<span class="btn-buy">Buy Now</span></div>' +
      amzSpan(p.slug, p.name) +
      '</div></a>';
  }

  function amzSpan(slug, name) {
    var u = amz(slug);
    return u ? '<span class="ks-amz ks-amz-card" role="link" tabindex="0" data-amz="' + esc(u) + '" aria-label="Buy ' + esc(name) + ' on Amazon">Buy on Amazon →</span>' : '';
  }
  function addCardButtons() {   // cards already in the page (server-rendered) get the Amazon button too
    [].forEach.call(document.querySelectorAll('a.product-card'), function (a) {
      if (a.querySelector('.ks-amz')) return;
      var slug; try { slug = new URL(a.href, location.href).searchParams.get('slug'); } catch (e) { return; }
      var html = amzSpan(slug, a.getAttribute('aria-label') || '');
      var info = a.querySelector('.product-info');
      if (html && info) info.insertAdjacentHTML('beforeend', html);
    });
  }
  function homepage() {
    addCardButtons();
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
      var url = amz(slug), act = pdp.querySelector('.pdp-actions');
      if (url && act && !pdp.querySelector('.ks-amz-pdp')) {
        var a = document.createElement('a');
        a.className = 'ks-amz ks-amz-pdp'; a.href = url; a.target = '_blank'; a.rel = 'noopener';
        a.setAttribute('aria-label', 'Buy ' + p.name + ' on Amazon');
        a.innerHTML = 'Buy on Amazon →';
        act.parentNode.insertBefore(a, act.nextSibling);
        a.insertAdjacentHTML('afterend', '<div class="ks-store-pdp" style="margin:-12px 0 20px;font-size:13px"><a href="' + STORE + '" target="_blank" rel="noopener" style="color:#0369a1;font-weight:600;text-decoration:underline">See all KNITE products on our Amazon Brand Store →</a>' +
          ' &nbsp;·&nbsp; <a href="https://www.amazon.in/product-reviews/' + ASIN[slug] + '" target="_blank" rel="noopener" style="color:#0369a1;font-weight:600;text-decoration:underline">Read customer reviews on Amazon →</a></div>');
      }
      fixQty();
      if (PREVIEW) previewPdp(pdp, p);
      fixText(pdp);
    }).catch(function (e) { if (window.console) console.warn('knite-sync: product page not enhanced', e); });
  }

  function openAmz(e) {
    var t = e.target.closest && e.target.closest('[data-amz]');
    if (!t) return;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault(); e.stopPropagation();
    window.open(t.getAttribute('data-amz'), '_blank', 'noopener');
  }

  /* ---------- 24 Dec 2026: UI fixes (live) ---------- */
  function fixQty() {
    var q = document.getElementById('qty'), b = document.getElementById('buyBtn');
    if (!q || !b || q.getAttribute('data-ks')) return;
    q.setAttribute('data-ks', '1');
    var out = b.dataset.outOfStock || /out of stock/i.test(b.textContent);
    if (!out && (parseInt(q.value, 10) || 0) < 1) { q.value = 1; q.min = 1; b.disabled = false; }
    if (typeof window.changeQty === 'function' && !window.changeQty.ks) {
      var orig = window.changeQty;
      window.changeQty = function (d) {
        var v = (parseInt(q.value, 10) || 1) + d;
        if (v < 1) return;               // never drop to 0
        orig(d);
      };
      window.changeQty.ks = true;
    }
  }
  function fadeFix() {
    // reveal-on-scroll was slow and staggered, so cards looked blank while scrolling past
    var css = document.createElement('style');
    css.textContent = '.fade-up{transition:opacity .35s ease,transform .35s ease!important}';
    document.head.appendChild(css);
    if (!('IntersectionObserver' in window)) { [].forEach.call(document.querySelectorAll('.fade-up'), function (e) { e.classList.add('visible'); }); return; }
    var io = new IntersectionObserver(function (en) {
      en.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('visible'); io.unobserve(e.target); } });
    }, { threshold: 0, rootMargin: '0px 0px 120px 0px' });
    [].forEach.call(document.querySelectorAll('.fade-up:not(.visible)'), function (e) { io.observe(e); });
  }
  function trustStrip() {
    var hero = document.querySelector('section.hero');
    if (!hero || document.querySelector('.ks-trust')) return;
    var items = [['🔧', 'Installation within 24 hours'], ['🛠️', 'Technician within 24 hours of a ticket'], ['🛡️', '1 to 6-year coverage'], ['🇮🇳', 'Made in India']];
    var st = document.createElement('style');
    st.textContent = '.ks-trust{background:#0b1a2b;border-top:1px solid rgba(255,255,255,.08);border-bottom:1px solid rgba(255,255,255,.08)}' +
      '.ks-trust-in{max-width:1200px;margin:0 auto;display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:16px 5%}' +
      '.ks-trust-i{display:flex;align-items:center;justify-content:center;gap:10px;color:#e2e8f0;font-size:14px;font-weight:600;text-align:left}' +
      '.ks-trust-i span{font-size:20px}' +
      '@media(max-width:760px){.ks-trust-in{grid-template-columns:1fr 1fr;gap:12px}.ks-trust-i{justify-content:flex-start;font-size:13px}}';
    document.head.appendChild(st);
    var d = document.createElement('div');
    d.className = 'ks-trust';
    d.innerHTML = '<div class="ks-trust-in">' + items.map(function (x) { return '<div class="ks-trust-i"><span>' + x[0] + '</span>' + x[1] + '</div>'; }).join('') + '</div>';
    hero.parentNode.insertBefore(d, hero.nextSibling);
  }
  function pinChecker() {
    var map = document.getElementById('coverage-map');
    if (!map || document.querySelector('.ks-pin')) return;
    var box = document.createElement('div');
    box.className = 'ks-pin';
    box.style.cssText = 'max-width:560px;margin:26px auto 0;background:#fff;border:1px solid #d6e0ea;border-radius:16px;padding:18px;box-shadow:0 6px 20px rgba(10,22,40,.06)';
    box.innerHTML = '<div style="font-weight:700;color:#0a1628;margin-bottom:10px">Check installation at your PIN code</div>' +
      '<form style="display:flex;gap:10px"><input inputmode="numeric" maxlength="6" placeholder="Enter 6-digit PIN code" aria-label="PIN code" style="flex:1;padding:12px 14px;border:1px solid #cbd5e1;border-radius:10px;font-size:15px">' +
      '<button type="submit" style="padding:12px 18px;border:0;border-radius:10px;background:#8c5a3c;color:#fff;font-weight:700;cursor:pointer">Check</button></form>' +
      '<div class="ks-pin-out" style="margin-top:10px;font-size:14px;min-height:20px"></div>';
    map.parentNode.insertBefore(box, map);
    var inp = box.querySelector('input'), out = box.querySelector('.ks-pin-out');
    inp.addEventListener('input', function () { inp.value = inp.value.replace(/\D/g, '').slice(0, 6); });
    box.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      var pin = inp.value;
      if (pin.length !== 6) { out.style.color = '#b45309'; out.textContent = 'Please enter a 6-digit PIN code.'; return; }
      out.style.color = '#64748b'; out.textContent = 'Checking…';
      fetch('/api/support/check-pincode?pincode=' + pin).then(function (r) { return r.json(); }).then(function (d) {
        if (!d.valid) { out.style.color = '#b45309'; out.textContent = 'That PIN code doesn\u2019t look right. Please check it.'; return; }
        var place = [d.city, d.state].filter(Boolean).join(', ');
        out.style.color = '#15803d';
        out.innerHTML = d.serviceable
          ? '✓ We install at ' + pin + (place ? ' (' + esc(place) + ')' : '') + ' within 24 hours. <a href="/support?flow=install" style="color:#8c5a3c;font-weight:700;text-decoration:underline">Book installation →</a>'
          : '✓ We arrange installation at ' + pin + (place ? ' (' + esc(place) + ')' : '') + ' through a local technician and confirm your slot when you book. <a href="/support?flow=install" style="color:#8c5a3c;font-weight:700;text-decoration:underline">Book installation →</a>';
      }).catch(function () { out.style.color = '#b45309'; out.textContent = 'Couldn\u2019t check right now. Please try again, or message us on WhatsApp.'; });
    });
  }

  /* ---------- 24 Dec 2026: redesign PREVIEW (only with ?preview=1; not shown to normal visitors) ---------- */
  var PREVIEW = (function () {
    try {
      var q = new URLSearchParams(location.search).get('preview');
      if (q === '1') sessionStorage.setItem('ksPreview', '1');
      if (q === '0') sessionStorage.removeItem('ksPreview');
      return sessionStorage.getItem('ksPreview') === '1';
    } catch (e) { return /[?&]preview=1/.test(location.search); }
  })();
  var WA = 'https://wa.me/919196068335';
  function previewCommon() {
    var st = document.createElement('style');
    st.textContent =
      '.ks-wa{position:fixed;right:18px;bottom:18px;z-index:9998;width:56px;height:56px;border-radius:50%;background:#25d366;display:flex;align-items:center;justify-content:center;box-shadow:0 8px 24px rgba(0,0,0,.25);color:#fff;font-size:28px;text-decoration:none}' +
      '.ks-wa:hover{transform:scale(1.06)}' +
      '.ks-prev-badge{position:fixed;left:12px;bottom:12px;z-index:9998;background:#111;color:#fff;font:600 12px/1.2 system-ui;padding:8px 10px;border-radius:8px;opacity:.85}' +
      '.ks-prev-badge a{color:#ffb84d;margin-left:6px}' +
      'body.ks-has-bar .ks-wa{bottom:86px}';
    document.head.appendChild(st);
    var a = document.createElement('a');
    a.className = 'ks-wa'; a.href = WA + '?text=' + encodeURIComponent('Hi KNITE, I have a question about a water purifier.');
    a.target = '_blank'; a.rel = 'noopener'; a.setAttribute('aria-label', 'Chat with KNITE on WhatsApp');
    a.innerHTML = '<svg width="30" height="30" viewBox="0 0 32 32" fill="#fff" aria-hidden="true"><path d="M16 3C9 3 3.3 8.6 3.3 15.6c0 2.4.7 4.7 1.9 6.7L3 29l6.9-2.2c1.9 1 4 1.6 6.1 1.6 7 0 12.7-5.6 12.7-12.6S23 3 16 3zm0 23.1c-1.9 0-3.8-.5-5.4-1.5l-.4-.2-4.1 1.3 1.3-4-.3-.4c-1.1-1.7-1.7-3.6-1.7-5.6C5.4 9.8 10.2 5 16 5s10.6 4.8 10.6 10.6S21.8 26.1 16 26.1zm5.8-7.9c-.3-.2-1.9-.9-2.2-1s-.5-.2-.7.2-.8 1-1 1.2-.4.2-.7.1c-.3-.2-1.3-.5-2.5-1.6-.9-.8-1.6-1.9-1.7-2.2s0-.5.1-.6l.5-.6c.2-.2.2-.4.3-.6s0-.4 0-.6l-1-2.4c-.3-.6-.5-.5-.7-.5h-.6c-.2 0-.6.1-.9.4s-1.2 1.1-1.2 2.8 1.2 3.2 1.4 3.5 2.4 3.6 5.8 5c.8.4 1.4.6 1.9.7.8.3 1.6.2 2.2.1.7-.1 1.9-.8 2.2-1.5s.3-1.3.2-1.5c-.1-.1-.3-.2-.6-.3z"/></svg>';
    document.body.appendChild(a);
    var b = document.createElement('div');
    b.className = 'ks-prev-badge';
    b.innerHTML = 'Redesign preview<a href="?preview=0">Exit</a>';
    document.body.appendChild(b);
  }
  function previewHome() {
    var hero = document.querySelector('section.hero');
    if (!hero) return;
    var st = document.createElement('style');
    st.textContent =
      'section.hero{min-height:auto!important;padding:120px 5% 64px!important}' +
      'section.hero .hero-scroll{display:none!important}' +
      'section.hero .hero-product-card{transform:scale(1.15);transform-origin:center}' +
      '.ks-from{display:inline-block;margin:6px 0 18px;color:#e2e8f0;font-size:15px}.ks-from b{color:#ffb27a;font-size:22px}' +
      '.ks-tabs{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 22px}' +
      '.ks-tab{padding:9px 16px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#0a1628;font-weight:600;font-size:14px;cursor:pointer}' +
      '.ks-tab.on{background:#0a1628;color:#fff;border-color:#0a1628}' +
      '#feedback{display:none!important}' +
      '@media(max-width:760px){section.hero{padding:96px 5% 40px!important}section.hero .hero-product-card{transform:none}}';
    document.head.appendChild(st);
    // starting price line under the hero text
    var sub = hero.querySelector('.hero-content p');
    if (sub && !hero.querySelector('.ks-from')) sub.insertAdjacentHTML('afterend', '<div class="ks-from">Starting at <b>₹4,399</b> · all-inclusive</div>');
    // "Book Free Demo" -> WhatsApp (the demo form section is hidden in the preview)
    [].forEach.call(hero.querySelectorAll('a'), function (a) {
      if (/demo/i.test(a.textContent)) { a.textContent = 'Chat on WhatsApp'; a.href = WA; a.target = '_blank'; a.rel = 'noopener'; }
    });
    // price filter tabs above the purifier grid
    var grid = document.querySelector('#products .products-grid');
    if (grid && !document.querySelector('.ks-tabs')) {
      var tabs = [['All', 0, 1e9], ['Under ₹5,000', 0, 5000], ['₹5,000–10,000', 5000, 10000], ['Premium ₹10,000+', 10000, 1e9]];
      var bar = document.createElement('div');
      bar.className = 'ks-tabs';
      bar.innerHTML = tabs.map(function (t, i) { return '<button type="button" class="ks-tab' + (i ? '' : ' on') + '" data-lo="' + t[1] + '" data-hi="' + t[2] + '">' + t[0] + '</button>'; }).join('');
      grid.parentNode.insertBefore(bar, grid);
      bar.addEventListener('click', function (e) {
        var b = e.target.closest('.ks-tab'); if (!b) return;
        [].forEach.call(bar.children, function (x) { x.classList.toggle('on', x === b); });
        var lo = +b.dataset.lo, hi = +b.dataset.hi;
        [].forEach.call(grid.querySelectorAll('.product-card'), function (c) {
          var pe = c.querySelector('.product-price');
          var price = pe ? parseInt(pe.textContent.replace(/[^0-9]/g, ''), 10) : 0;
          c.style.display = (price >= lo && price < hi) ? '' : 'none';
        });
      });
    }
  }
  function previewPdp(pdp, p) {
    if (pdp.getAttribute('data-ksprev')) return;
    pdp.setAttribute('data-ksprev', '1');
    var spare = isSpare(p);
    // delivery / installation / coverage right under the price
    var pi = pdp.querySelector('.price-incl');
    if (pi && !spare) {
      pi.insertAdjacentHTML('afterend', '<div style="display:grid;gap:6px;margin:10px 0 14px;padding:12px 14px;border:1px solid #e2e8f0;border-radius:12px;background:#f8fafc;font-size:14px;color:#0a1628">' +
        '<div>🚚 <b>Free delivery</b> across India</div>' +
        '<div>🔧 <b>Installation within 24 hours</b> of delivery' + (freeInstall(p) ? ' (free)' : ' (₹500–700 by area)') + '</div>' +
        '<div>🛠️ <b>Technician within 24 hours</b> if anything goes wrong</div>' +
        '<div>🛡️ <b>' + years(p) + ' coverage</b></div></div>');
    }
    // sticky buy bar once the main buy box scrolls out of view
    var box = pdp.querySelector('.pdp-actions');
    if (!box || document.querySelector('.ks-bar')) return;
    var st = document.createElement('style');
    st.textContent = '.ks-bar{position:fixed;left:0;right:0;bottom:0;z-index:9997;background:#fff;border-top:1px solid #e2e8f0;box-shadow:0 -6px 20px rgba(10,22,40,.08);transform:translateY(110%);transition:transform .25s}' +
      '.ks-bar.on{transform:none}.ks-bar-in{max-width:1200px;margin:0 auto;display:flex;align-items:center;gap:12px;padding:10px 16px}' +
      '.ks-bar-n{flex:1;min-width:0}.ks-bar-n b{display:block;font-size:14px;color:#0a1628;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ks-bar-n span{font-size:16px;font-weight:800;color:#0a1628}' +
      '.ks-bar button,.ks-bar a{padding:11px 16px;border-radius:10px;font-weight:700;font-size:14px;white-space:nowrap;cursor:pointer;text-decoration:none;border:0}' +
      '.ks-bar button{background:#0a1628;color:#fff}.ks-bar a{background:#ff9900;color:#111}' +
      '@media(max-width:520px){.ks-bar-in{gap:8px}.ks-bar button,.ks-bar a{padding:10px 12px;font-size:13px}.ks-bar a .ks-long{display:none}}';
    document.head.appendChild(st);
    var bar = document.createElement('div');
    bar.className = 'ks-bar';
    bar.innerHTML = '<div class="ks-bar-in"><div class="ks-bar-n"><b>' + esc(p.name) + '</b><span>₹' + inr(p.selling_price) + '</span></div>' +
      '<button type="button">Buy Now</button>' + (amz(p.slug) ? '<a href="' + amz(p.slug) + '" target="_blank" rel="noopener">Amazon<span class="ks-long"> →</span></a>' : '') + '</div>';
    document.body.appendChild(bar);
    bar.querySelector('button').addEventListener('click', function () {
      var q = document.getElementById('qty'); if (q && (parseInt(q.value, 10) || 0) < 1) q.value = 1;
      if (typeof window.buyNow === 'function') window.buyNow();
    });
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (en) {
        var show = !en[0].isIntersecting && en[0].boundingClientRect.top < 0;
        bar.classList.toggle('on', show); document.body.classList.toggle('ks-has-bar', show);
      }).observe(box);
    }
  }
  function start() {
    addCss();
    storeLinks();
    document.addEventListener('click', openAmz, true);
    document.addEventListener('keydown', openAmz, true);
    fixText(document.body);
    homepage();
    trustStrip();
    pinChecker();
    fadeFix();
    if (PREVIEW) { previewCommon(); previewHome(); }
    var root = document.getElementById('pdp-root');
    if (root) {
      enhancePdp(root);
      new MutationObserver(function () { enhancePdp(root); fixText(root); }).observe(root, { childList: true, subtree: true });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
