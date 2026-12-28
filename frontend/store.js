/* KNITE store behaviour: cart, colour swatches, pincode check, shop filters, product page. */
(function () {
  'use strict';
  var KEY = 'knite_cart_v1', MAX = 5;
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ── Cart (same storage as cart.html and checkout.html) ──
  function getCart() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } }
  function add(slug, qty) {
    var c = getCart(), it = c.filter(function (i) { return i.slug === slug; })[0];
    if (it) it.quantity = Math.min(MAX, it.quantity + qty); else c.push({ slug: slug, quantity: Math.min(MAX, qty) });
    try { localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) {}
    if (window.kniteUpdateCart) window.kniteUpdateCart();
  }
  var timer;
  function toast(msg, link, label) {
    var t = $('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.innerHTML = '<span>' + esc(msg) + '</span>' + (link ? '<a href="' + link + '">' + esc(label) + '</a>' : '');
    requestAnimationFrame(function () { t.classList.add('on'); });
    clearTimeout(timer); timer = setTimeout(function () { t.classList.remove('on'); }, 4000);
  }
  window.KN = { add: add, getCart: getCart, toast: toast, esc: esc };

  // ── Colour swatches on cards ──
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.pc .sw button'); if (!b) return;
    var c = b.closest('.pc'), d = b.dataset;
    $$('.sw button', c).forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
    $('.tile img', c).src = d.img;
    $('h3 a', c).href = d.href;
    $('.pc-price', c).innerHTML = '<b>₹' + esc(d.price) + '</b>' + (d.mrp ? '<s>₹' + esc(d.mrp) + '</s>' : '');
    var a = $('.pc-amz', c); if (a) a.href = d.amz;
  });

  // ── Pincode check ──
  document.addEventListener('input', function (e) { if (e.target.matches('[data-pin] input')) e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); });
  document.addEventListener('submit', function (e) {
    var f = e.target; if (!f.matches('[data-pin]')) return;
    e.preventDefault();
    var pin = $('input', f).value, out = f.parentNode.querySelector('output');
    function say(html, ok) { out.style.color = ok ? '#15703c' : ok === false ? '#a3470b' : '#55606e'; out.innerHTML = html; }
    if (pin.length !== 6) return say('Enter a 6-digit pincode.', false);
    say('Checking…');
    fetch('/api/support/check-pincode?pincode=' + pin).then(function (r) { return r.json(); }).then(function (d) {
      if (window.knTrack) window.knTrack('pincode_check', { result: !d.valid ? 'invalid' : d.serviceable ? 'available' : 'arranged' });
      if (!d.valid) return say('That pincode doesn’t look right. Please check it.', false);
      var place = esc([d.city, d.state].filter(Boolean).join(', ')) || pin;
      say((d.serviceable ? 'We install in ' + place + ' within 24 hours.' : 'We arrange installation in ' + place + ' through a local technician and confirm your slot when you book.') +
        (f.hasAttribute('data-book') ? ' <a href="/support?flow=install">Book installation</a>' : ''), true);
    }).catch(function () { say('Couldn’t check right now. Please try again, or message us on WhatsApp.', false); });
  });

  // ── Shop page: filters and search ──
  var shop = $('#shopFilters');
  if (shop) {
    var params = new URLSearchParams(location.search), q = (params.get('q') || '').trim().toLowerCase(), f = 'all';
    var tests = { all: function () { return true; }, under: function (c) { return +c.dataset.min < 10000; }, copper: function (c) { return c.dataset.copper === '1'; },
      free: function (c) { return c.dataset.free === '1'; }, long: function (c) { return +c.dataset.years >= 2; } };
    var words = q.split(/\s+/).filter(Boolean);
    function hit(c) { return words.every(function (w) { return c.dataset.tag.indexOf(w) !== -1; }); }
    function apply() {
      var n = 0, m = 0;
      $$('#purifiers .pc').forEach(function (c) { c.hidden = !(tests[f](c) && hit(c)); if (!c.hidden) n++; });
      $$('#spares .pc').forEach(function (c) { c.hidden = !hit(c); if (!c.hidden) m++; });
      $('#purifiers .grid').classList.toggle('range', f === 'all' && !q);
      if (!q) return;
      $('#searchNote').hidden = false;
      $('#searchNote').innerHTML = (n + m ? (n + m) + ' result' + (n + m === 1 ? '' : 's') : 'Nothing found') + ' for “' + esc(params.get('q')) + '”. <a class="link" href="/shop">Show everything</a>';
      $('#purifiers').hidden = !n && !!m; $('#spares').hidden = !m; $('#compare').hidden = true;
      if (!n && !m) { $('#purifiers').hidden = true; }
    }
    shop.addEventListener('click', function (e) {
      var b = e.target.closest('.chip'); if (!b) return;
      $$('.chip', shop).forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      f = b.dataset.f; apply();
    });
    apply();
  }

  // ── Product page ──
  var P = window.KNITE_PRODUCT;
  if (P) {
    // gallery: native scroller + thumbnails; photos that fail to load are dropped
    var main = $('#galMain'), th = $('#galThumbs');
    function figs() { return $$('figure', main); }
    function mark(i) { $$('button', th).forEach(function (b, j) { b.setAttribute('aria-pressed', i === j ? 'true' : 'false'); }); }
    function go(i) { var fg = figs()[i]; if (fg) main.scrollTo({ left: fg.offsetLeft - main.offsetLeft, behavior: 'smooth' }); mark(i); }
    th.addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) go($$('button', th).indexOf(b)); });
    var st; main.addEventListener('scroll', function () { clearTimeout(st); st = setTimeout(function () { mark(Math.round(main.scrollLeft / main.clientWidth)); }, 80); }, { passive: true });
    main.addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return; e.preventDefault();
      go(Math.max(0, Math.min(figs().length - 1, Math.round(main.scrollLeft / main.clientWidth) + d)));
    });
    function drop(img) { var fg = img.closest('figure'), i = figs().indexOf(fg); if (i < 1) return; fg.remove(); var b = $$('button', th)[i]; if (b) b.remove(); if ($$('button', th).length < 2) th.style.display = 'none'; }
    $$('figure img', main).forEach(function (im) { im.addEventListener('error', function () { drop(im); }); });
    $$('button img', th).forEach(function (im) { im.addEventListener('error', function () { var i = $$('button', th).indexOf(im.closest('button')); var fg = figs()[i]; if (fg && i > 0) drop($('img', fg)); }); });
    // some may have failed before this script ran
    $$('figure img', main).concat($$('button img', th)).forEach(function (im) { if (im.isConnected && im.complete && !im.naturalWidth) im.dispatchEvent(new Event('error')); });
    if (figs().length < 2) th.style.display = 'none';

    var qty = 1, max = Math.min(MAX, Math.max(1, P.stock));
    $('#buyBox').addEventListener('click', function (e) {
      var b = e.target.closest('[data-q]'); if (!b) return;
      qty = Math.max(1, Math.min(max, qty + +b.dataset.q)); $('#qty').textContent = qty;
    });
    function addNow() { add(P.slug, qty); toast(P.name + ' added', '/cart.html', 'View cart'); }
    function buyNow() { if (!getCart().some(function (i) { return i.slug === P.slug; })) add(P.slug, qty); location.href = '/checkout.html'; }
    $('#addBtn').addEventListener('click', addNow);
    $('#buyBtn').addEventListener('click', buyNow);

    // buy bar once the main buttons scroll away
    var bar = $('#buyBar');
    if (bar && P.stock > 0) {
      $('[data-bar=add]', bar).addEventListener('click', addNow);
      $('[data-bar=buy]', bar).addEventListener('click', buyNow);
      new IntersectionObserver(function (en) { bar.classList.toggle('on', !en[0].isIntersecting && (en[0].boundingClientRect.top < 0 || window.innerWidth <= 760)); }).observe($('#buyBox'));
    }
    reviews();
  }

  // ── Reviews ──
  var STAR = 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77 5.82 21l1.18-6.88-5-4.87 6.91-1.01z';
  function stars(n) { return '<span class="stars" role="img" aria-label="' + n + ' out of 5">' + [1, 2, 3, 4, 5].map(function (i) { return '<svg viewBox="0 0 24 24" width="17" height="17" fill="' + (i <= Math.round(n) ? '#c07a4a' : '#dfe3e8') + '" aria-hidden="true"><path d="' + STAR + '"/></svg>'; }).join('') + '</span>'; }
  function reviews() {
    var box = $('#reviewsBody'), u = '/api/shop/products/' + encodeURIComponent(P.slug);
    var amz = P.asin ? 'https://www.amazon.in/product-reviews/' + P.asin : P.amazon;
    var amzLink = '<a class="link" href="' + amz + '" target="_blank" rel="noopener">Read reviews on Amazon</a>';
    function none() { return '<p class="rv-none">' + ($('#reviews .az') ? 'No reviews written on knite.in yet.' : 'No reviews here yet. ' + amzLink) + '</p>'; }
    Promise.all([fetch(u + '/reviews').then(function (r) { return r.json(); }), fetch(u + '/review-eligibility').then(function (r) { return r.json(); }).catch(function () { return {}; })]).then(function (x) {
      var list = (x[0] && x[0].reviews) || [], ag = (x[0] && x[0].aggregate) || {}, el = x[1] || {};
      var html = '';
      if (ag.count) html += '<div class="rv-sum"><b>' + Number(ag.avg).toFixed(1) + '</b><div>' + stars(ag.avg) + '<span>' + ag.count + ' verified review' + (+ag.count === 1 ? '' : 's') + '</span></div>' + amzLink + '</div><div class="rv-list">' +
        list.map(function (r) { return '<article>' + stars(r.rating) + (r.title ? '<h3>' + esc(r.title) + '</h3>' : '') + '<p>' + esc(r.body) + '</p><small>' + esc(r.reviewer_name) + (r.reviewer_city ? ', ' + esc(r.reviewer_city) : '') + (r.is_verified ? ' · Verified buyer' : '') + '</small></article>'; }).join('') + '</div>';
      else html += none();
      if (el.canReview) html += '<form class="rv-form" id="rvForm"><h3>Review your ' + esc(P.name) + '</h3><fieldset><legend>Your rating</legend>' + [5, 4, 3, 2, 1].map(function (n) { return '<input type="radio" name="rating" id="rv' + n + '" value="' + n + '" required><label for="rv' + n + '" aria-label="' + n + ' stars">★</label>'; }).join('') + '</fieldset>' +
        '<label>Title (optional)<input name="title" maxlength="120"></label><label>Your review<textarea name="body" rows="4" minlength="10" maxlength="2000" required></textarea></label><button class="btn btn-ink">Submit review</button></form>';
      else if (el.reason === 'not-logged-in') html += '<p class="rv-none">Bought this from us? <a class="link" href="/login.html?next=' + encodeURIComponent('/product.html?slug=' + P.slug) + '">Log in to write a review</a></p>';
      box.innerHTML = html;
      var form = $('#rvForm');
      if (form) form.addEventListener('submit', function (e) {
        e.preventDefault();
        var b = $('button', form); b.disabled = true;
        fetch(u + '/reviews', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rating: +form.elements.rating.value, title: form.elements.title.value.trim(), body: form.elements.body.value.trim() }) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Could not submit'); toast('Thanks for your review'); setTimeout(reviews, 700); }); })
          .catch(function (err) { toast(err.message || 'Network error'); b.disabled = false; });
      });
    }).catch(function () { box.innerHTML = none(); });
  }
})();
