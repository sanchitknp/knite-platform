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
    var deal = $('.pc-deal b', c); if (deal) { deal.parentNode.hidden = !d.deal; if (d.deal) deal.textContent = '₹' + d.deal; }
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
      if (window.knTrack) window.knTrack('pincode_check', { result: !d.valid ? 'invalid' : d.soon ? 'available' : 'arranged' });
      if (!d.valid) return say('We couldn’t find that pincode. Please check it.', false);
      var place = esc([pin, d.state].filter(Boolean).join(', '));   // not the town: the list has a few wrong ones
      say('<b>Yes, we serve ' + place + '.</b> ' + (d.soon ? 'We install within 24 hours.' : 'We confirm your installation slot when you book.') +
        (f.hasAttribute('data-book') ? ' <a href="/support?flow=install">Book installation</a>' : ''), true);
    }).catch(function () { say('Couldn’t check right now. Please try again, or call us on +91 91960 68335.', false); });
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
  // Average, stars and one bar for each star, like a marketplace
  function summary(ag) {
    return '<div class="rv-sum"><b>' + Number(ag.avg).toFixed(1) + '</b><div><i class="sr" role="img" aria-label="' + Number(ag.avg).toFixed(1) + ' out of 5" style="--r:' + Math.round(ag.avg * 20) + '%"></i><span>' + ag.count + ' rating' + (+ag.count === 1 ? '' : 's') + (ag.written ? ', ' + ag.written + ' with a review' : '') + '</span></div></div><div class="rv-bars">' +
      [5, 4, 3, 2, 1].map(function (n) { var p = Math.round((+ag['r' + n] || 0) / ag.count * 100); return '<div><span>' + n + ' star</span><i><b style="width:' + p + '%"></b></i><span>' + p + '%</span></div>'; }).join('') + '</div>';
  }

  // Tap the rating on a card: star bars in a small window
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a.cp-r[data-slug]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || !window.HTMLDialogElement) return;
    e.preventDefault();
    fetch('/api/shop/products/' + encodeURIComponent(a.dataset.slug) + '/reviews').then(function (r) { return r.json(); }).then(function (d) {
      var ag = d.aggregate || {}; if (!+ag.count) { location.href = a.href; return; }
      var w = document.createElement('dialog'); w.className = 'rv-pop'; w.setAttribute('aria-label', a.dataset.name + ' ratings');
      w.innerHTML = '<button type="button" class="x" aria-label="Close">×</button><h2>' + esc(a.dataset.name) + '</h2>' + summary(ag) + '<a class="btn btn-ink" href="' + esc(a.getAttribute('href')) + '">See customer reviews</a>';
      w.addEventListener('click', function (ev) { if (ev.target === w || ev.target.closest('.x')) w.close(); });
      w.addEventListener('close', function () { w.remove(); a.focus({ preventScroll: true }); });
      document.body.appendChild(w); w.showModal();
    }).catch(function () { location.href = a.href; });
  });
  function reviews() {
    var box = $('#reviewsBody'), u = '/api/shop/products/' + encodeURIComponent(P.slug);
    var write = '<div class="rv-write"><h3>Review this product</h3><p>Own one? Tell other customers how it works for you.</p><a class="btn btn-line" href="/review?p=' + encodeURIComponent(P.family || P.slug) + '">Write a review</a></div>';
    function none() { return '<p class="rv-none">No reviews yet.</p>' + write; }
    function one(r) {
      return '<article tabindex="-1" data-id="' + esc(r.id) + '">' + stars(r.rating) + (r.title ? '<h3>' + esc(r.title) + '</h3>' : '') + '<p>' + esc(r.body).replace(/\n+/g, '<br>') + '</p><small><b>' + esc(r.reviewer_name) + '</b>' + (r.reviewer_city ? ', ' + esc(r.reviewer_city) : '') + ' · ' + new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) + (r.is_verified ? ' · Verified buyer' : '') + '</small>' +
        (r.reply ? '<div class="rv-reply"><b>KNITE replied</b><p>' + esc(r.reply).replace(/\n+/g, '<br>') + '</p></div>' : '') + '</article>';
    }
    // Ten reviews at a time, top rated or most recent first
    var sort = 'top', from = 0, turn = 0;
    function get() { return fetch(u + '/reviews?sort=' + sort + '&from=' + from).then(function (r) { if (!r.ok) throw 0; return r.json(); }); }
    function put(x, fresh) {
      var ls = $('.rv-items', box), more = $('.rv-more', box), btn = $('button', more), rows = x.reviews || [], total = +x.aggregate.written, first;
      if (fresh) ls.innerHTML = '';
      from += rows.length;
      rows.forEach(function (r) {                            // a review added meanwhile can move one we already show
        if ($$('article', ls).some(function (a) { return a.dataset.id === String(r.id); })) return;
        ls.insertAdjacentHTML('beforeend', one(r)); first = first || ls.lastElementChild;
      });
      var left = rows.length && from < total;
      btn.hidden = !left; btn.disabled = false; more.hidden = total <= 10;
      $('p', more).textContent = left ? 'Showing ' + $$('article', ls).length + ' of ' + total + ' reviews' : 'Showing all ' + total + ' reviews';
      if (!fresh && !left && first) first.focus({ preventScroll: true });
    }
    function load(fresh) {
      var t = ++turn, btn = $('.rv-more button', box), ls = $('.rv-items', box);
      if (fresh) from = 0; btn.disabled = true; ls.setAttribute('aria-busy', 'true');
      get().then(function (x) { if (t === turn) put(x, fresh); }).catch(function () {
        if (t !== turn) return;
        btn.disabled = false; $('.rv-more', box).hidden = false; $('.rv-more p', box).textContent = 'Could not load the reviews. Please try again.';
        if (fresh) { btn.hidden = true; ls.innerHTML = ''; $$('.rv-sort button', box).forEach(function (b) { b.setAttribute('aria-pressed', 'false'); }); sort = ''; }
      }).then(function () { if (t === turn) ls.removeAttribute('aria-busy'); });
    }
    get().then(function (x) {
      var ag = x.aggregate || {}, n = +ag.written;
      $('#reviews').classList.toggle('full', !!+ag.count);
      if (!+ag.count) { box.innerHTML = none(); return; }
      box.innerHTML = '<div class="rv-top"><div>' + summary(ag) + write + '</div><div class="rv-list">' + (n ? (n > 1 ? '<div class="rv-sort" role="group" aria-label="Sort reviews"><button type="button" data-sort="top" aria-pressed="true">Top rated</button><button type="button" data-sort="recent" aria-pressed="false">Most recent</button></div>' : '') +
        '<div class="rv-items"></div><div class="rv-more" hidden><button type="button" class="btn btn-line">Show more reviews<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button><p role="status"></p></div>' : '<p class="rv-none">No written reviews yet, only ratings.</p>') + '</div></div>';
      if (!n) return;
      put(x, true);
      $('.rv-more button', box).addEventListener('click', function () { load(false); });
      $$('.rv-sort button', box).forEach(function (b) {
        b.addEventListener('click', function () {
          if (b.dataset.sort === sort) return;
          sort = b.dataset.sort; $$('.rv-sort button', box).forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); }); load(true);
        });
      });
    }).catch(function () { box.innerHTML = none(); });
  }
})();
