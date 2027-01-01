/* KNITE visits, clicks, reading time and checkout steps, shown in Admin > Website Clicks.
   First party only. Visit records never hold names, phone numbers, addresses or anything typed into a form.
   A visit id is random and is replaced after 30 minutes without activity. The visitor id is random too and tells a returning visitor from a new one.
   Other pages report a step with  knTrack('checkout_start', { total: 4399 })  and what may be sent is listed in insightsController.js. */
(function () {
  'use strict';
  if (window.KNInsights) return;
  window.KNInsights = true;

  var page = location.pathname.replace(/\.html$/, '').replace(/\/index$/, '/') || '/';
  if (/^\/(admin|admin-login|simulator|pay|logo-picker|visiting-cards)$/.test(page)) return;

  // ── Test mode: open any page with ?test=1 once, and ?test=0 to stop. Test visits, orders and numbers stay out of every report ──
  var params = new URLSearchParams(location.search), TEST = false;
  try {
    if (params.get('test') === '1') localStorage.setItem('kn_test', '1'); else if (params.get('test') === '0') localStorage.removeItem('kn_test');
    TEST = localStorage.getItem('kn_test') === '1';
  } catch (e) {}
  if (TEST) {
    var off = new URL(location.href), tag = document.createElement('a'); off.searchParams.set('test', '0');
    tag.href = off.pathname + off.search; tag.textContent = 'TEST MODE · turn off'; tag.id = 'knTest';
    tag.style.cssText = 'position:fixed;left:8px;top:76px;z-index:1001;background:#b91c1c;color:#fff;font:600 12px/1 Inter,system-ui,sans-serif;padding:7px 10px;border-radius:8px;text-decoration:none';
    document.body.appendChild(tag);
  }

  if (navigator.globalPrivacyControl || navigator.webdriver) return;
  var viewsOnly = /^\/(login|checkout|account|order)$/.test(page);          // personal pages: count the visit, not the clicks
  var limited = /^\/(support|warranty|review)$/.test(page);                        // forms: only menus, contact links and the two main choices

  // ── Visit: random id, where it came from ──
  var KEY = 'kn_visit', HALF_HOUR = 1800000, now = Date.now(), visit;
  function clean(s, n) { return String(s || '').toLowerCase().replace(/[^a-z0-9 ._-]/g, ' ').trim().slice(0, n || 40); }
  function sourceName() {
    if (params.get('utm_source')) return clean(params.get('utm_source'));
    if (params.get('gclid')) return 'google ads';
    var ua = navigator.userAgent, h = '';
    try { h = document.referrer ? new URL(document.referrer).hostname.replace(/^(www|m|l|lm)\./, '') : ''; } catch (e) {}
    if (/Instagram/i.test(ua) || /instagram\./.test(h)) return 'instagram';
    if (/FBAN|FBAV/i.test(ua) || /facebook\.|^fb\./.test(h)) return 'facebook';
    if (/whatsapp|^wa\.me/.test(h)) return 'whatsapp';
    if (/(^|\.)google\./.test(h)) return 'google';
    if (/(^|\.)amazon\./.test(h)) return 'amazon';
    if (/youtube\.|youtu\.be/.test(h)) return 'youtube';
    if (!h || h === location.hostname.replace(/^www\./, '')) return 'direct';
    return clean(h);
  }
  function random(bytes) { var a = new Uint8Array(bytes); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  try { visit = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
  if (!visit || !visit.id || now - visit.t > HALF_HOUR) {
    // The ad's link carries utm_campaign, utm_term (ad set), utm_content (ad) and placement
    visit = { id: random(9), src: sourceName(), cmp: clean(params.get('utm_campaign'), 60), set: clean(params.get('utm_term'), 60), ad: clean(params.get('utm_content'), 60), pl: clean(params.get('placement') || params.get('utm_placement'), 60) };
  }
  var visitor = '';
  try { visitor = localStorage.getItem('kn_visitor') || ''; if (!visitor) { visitor = random(9); localStorage.setItem('kn_visitor', visitor); } } catch (e) {}
  function touch() { visit.t = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(visit)); } catch (e) {} }
  touch();

  // ── Sending: in small batches, and always before the page closes ──
  var pv = random(6), queue = [], timer, device = window.innerWidth <= 760 ? 'phone' : window.innerWidth <= 1040 ? 'tablet' : 'computer';
  function flush() {
    clearTimeout(timer); timer = null;
    if (!queue.length) return;
    var body = JSON.stringify({ v: visit.id, u: visitor, s: visit.src, c: visit.cmp, as: visit.set, ad: visit.ad, pl: visit.pl, d: device, t: TEST ? 1 : 0, e: queue.splice(0, 40) });
    var sent = navigator.sendBeacon && navigator.sendBeacon('/api/insights', new Blob([body], { type: 'application/json' }));
    if (!sent) fetch('/api/insights', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true }).catch(function () {});
  }
  function push(ev) { touch(); ev.page = page; ev.pv = pv; queue.push(ev); if (queue.length >= 15 || ev.type === 'order_problem') flush(); else if (!timer) timer = setTimeout(flush, 4000); }
  function leaving() { try { leave(); } catch (e) {} flush(); }
  addEventListener('pagehide', leaving);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') leaving(); });

  // ── Page views and searches ──
  function slugOf(href) { try { var u = new URL(href, location.href); return u.origin === location.origin && /^\/product(\.html)?$/.test(u.pathname) ? (u.searchParams.get('slug') || '') : ''; } catch (e) { return ''; } }
  var here = (window.KNITE_PRODUCT && window.KNITE_PRODUCT.slug) || slugOf(location.href);
  function hideNumbers(s) { return s.replace(/\+?\d[\d\s-]{6,}\d/g, '').replace(/\S+@\S+/g, ''); }
  function view() { push({ type: 'view', product: here }); }
  view();
  addEventListener('pageshow', function (e) { if (e.persisted) { restart(); view(); } });   // back button: counts as opening the page again

  // ── Steps reported by the page itself (checkout, pincode check) ──
  window.knTrack = function (type, data) { push({ type: type, product: here, data: data }); };
  (window.knQueue || []).forEach(function (x) { window.knTrack(x[0], x[1]); });

  // ── Reading time: only while the page is visible and was used in the last 30 seconds ──
  var seconds, scroll, last, sections, onScreen = [], used, sent;
  function restart() { pv = random(6); reset(); }
  function reset() { seconds = 0; scroll = 0; last = null; sections = {}; used = Date.now(); sent = ''; }
  reset();
  function leave() {
    var d = { seconds: seconds, scroll: scroll, last_section: last || undefined, sections: sections }, s = JSON.stringify(d);
    if (s !== sent) { sent = s; push({ type: 'page_leave', product: here, data: d }); }
  }
  function look() {
    var h = document.documentElement.scrollHeight;
    scroll = Math.max(scroll, Math.min(100, Math.round((scrollY + innerHeight) / h * 100)));
    var el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    el = el && el.closest('[data-section]');
    if (el) last = el.dataset.section;
  }
  ['scroll', 'pointerdown', 'keydown'].forEach(function (e) { addEventListener(e, function () { used = Date.now(); }, { passive: true }); });
  if (window.IntersectionObserver) {
    // A part counts when half of it, or half of the screen, is showing
    var steps = []; for (var i = 0; i <= 20; i++) steps.push(i / 20);
    var io = new IntersectionObserver(function (items) {
      items.forEach(function (x) {
        var name = x.target.dataset.section, at = onScreen.indexOf(name), seen = x.isIntersecting && (x.intersectionRatio >= 0.5 || x.intersectionRect.height >= innerHeight * 0.5);
        if (seen && at < 0) onScreen.push(name); else if (!seen && at >= 0) onScreen.splice(at, 1);
      });
    }, { threshold: steps });
    document.querySelectorAll('[data-section]').forEach(function (el) { io.observe(el); });
  }
  setInterval(function () {
    if (document.visibilityState !== 'visible' || Date.now() - used > 30000) return;
    seconds++; look();
    onScreen.forEach(function (s) { sections[s] = (sections[s] || 0) + 1; });
    // Closing the Facebook or Instagram browser often gives no warning, so the totals are also sent along the way. Reports use the largest row of each page view.
    if ([3, 6, 10, 20, 40, 80, 160, 320].indexOf(seconds) >= 0) { leave(); flush(); }
    if (seconds === 40) ask();
  }, 1000);

  // ── How fast the page opened ──
  var lcp;
  try { new PerformanceObserver(function (l) { var x = l.getEntries().pop(); if (x) lcp = Math.round(x.startTime); }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) {}
  function speed() { setTimeout(function () { var n = performance.getEntriesByType && performance.getEntriesByType('navigation')[0]; if (n && n.loadEventEnd) push({ type: 'page_speed', data: { load_ms: Math.round(n.loadEventEnd), lcp_ms: lcp } }); }, 1500); }
  if (document.readyState === 'complete') speed(); else addEventListener('load', speed);

  // ── Errors: scripts that broke, and shop requests that failed ──
  var errors = 0;
  function problem(message, status) { if (errors++ < 5) push({ type: 'error', data: { message: hideNumbers(String(message || 'Unknown').replace(/[?#]\S*/g, '')).slice(0, 120), status: status } }); }
  addEventListener('error', function (e) { if (e.message && String(e.filename || '').indexOf(location.origin) === 0) problem(e.message); });
  addEventListener('unhandledrejection', function (e) { var r = e.reason; if (r && r.name !== 'AbortError') problem(r.message || r); });
  var realFetch = window.fetch;
  window.fetch = function (u) {
    var path = ''; try { path = new URL(u && u.url || u, location.href).pathname; } catch (e) {}
    var p = realFetch.apply(this, arguments);
    if (path.indexOf('/api/shop/') === 0) p.then(function (r) { if (!r.ok && r.status !== 401) problem(path.replace(/\d+/g, 'N'), r.status); }, function () { setTimeout(function () { problem(path.replace(/\d+/g, 'N') + ' no connection'); }, 500); });
    return p;
  };
  var q = page === '/shop' && hideNumbers(params.get('q') || '').trim();
  if (q) setTimeout(function () { push({ type: 'search', label: q.toLowerCase(), target: String(document.querySelectorAll('.pc:not([hidden])').length) }); }, 400);

  // ── Clicks ──
  var AREAS = [['.kn-foot', 'Footer'], ['.kn-drawer', 'Phone menu'], ['#kniteRange', 'Purifiers menu'], ['#knitePanel', 'More menu'], ['.kn-nav', 'Header'],
    ['.hero', 'Home banner'], ['.src', 'Water source section'], ['.after', 'How it works'], ['.help', 'Help links'], ['#buyBar', 'Buy bar at the bottom'], ['.pd-gal', 'Product photos'], ['.pd-col', 'Colour choice'],
    ['.pd-info', 'Buy box'], ['.pd-two', 'Questions and reviews'], ['.alt', 'Finder: also consider'], ['.rs', 'Finder result'], ['#peek', 'Finder result'], ['.fd-q', 'Finder questions'], ['#shopFilters', 'Shop filters'],
    ['#compare', 'Compare table'], ['#spares', 'Spares'], ['#products', 'Purifier cards'], ['#purifiers', 'Purifier cards'], ['.pd-sec', 'Related products'], ['.sm', 'Cart summary'], ['.it', 'Cart items'], ['.qa', 'Questions'],
    ['.ct-ch', 'Contact options'], ['.toast', 'Added-to-cart message'], ['.featured', 'Blog'], ['[data-p=blog] main,[data-p=blog] .container', 'Blog'], ['article', 'Article'], ['.sup-contacts,.flow-card', 'Support choices']];
  function areaOf(el) { for (var i = 0; i < AREAS.length; i++) if (el.closest(AREAS[i][0])) return AREAS[i][1]; return 'Page'; }

  function textOf(el) {
    if (el.id === 'kniteAccountLink' || el.id === 'kniteDrawerAcct' || el.closest('#kniteAcctMenu')) return 'Account';   // shows the customer's name when signed in
    if (el.closest('.kn-logo')) return 'KNITE logo';
    if (el.id === 'kniteCartLi') return 'Cart';
    if (el.matches('[data-q]')) return el.getAttribute('aria-label');
    var b = el.closest('.kn-range') && el.querySelector('b'), t = el.getAttribute('data-track') || (b ? b.textContent : '') || el.textContent || '';
    if (el.matches('.src-g a,.alt a,.peek,#peek,.ct-ch a')) t = (el.querySelector('b') || el).textContent;
    t = hideNumbers(t.replace(/[›→←‹]/g, ' ')).replace(/\s+/g, ' ').trim();
    var img = el.querySelector('img[alt]');
    return (t || el.getAttribute('aria-label') || (img && img.alt) || el.title || 'Unnamed').slice(0, 70);
  }

  function describe(el) {
    var ev = { type: 'click', area: areaOf(el), label: textOf(el), kind: 'button', target: '', product: '' };
    var card = el.closest('.pc'), cardLink = card && card.querySelector('h3 a'), near = cardLink ? slugOf(cardLink.href) : '';
    if (el.matches('#addBtn,[data-bar=add],#rsAdd')) { ev.kind = 'cart'; ev.product = here; if (el.id === 'rsAdd') { var r = document.querySelector('.rs .rs-img'); ev.product = r ? slugOf(r.href) : ''; } return ev; }
    if (el.matches('#buyBtn,[data-bar=buy]')) { ev.kind = 'buy'; ev.product = here; return ev; }
    if (page === '/cart' && el.matches('.sm .btn')) { ev.kind = 'checkout'; return ev; }
    if (el.matches('.sw button')) { ev.kind = 'colour'; ev.product = slugOf(el.dataset.href); return ev; }
    if (el.matches('.pd-col a')) { ev.kind = 'colour'; ev.label = el.getAttribute('aria-label') || ev.label; ev.product = slugOf(el.href); return ev; }
    if (el.matches('[data-callback]')) { ev.product = here; return ev; }
    if (el.tagName === 'SUMMARY') { ev.kind = 'question'; ev.product = here; return ev; }
    if (el.tagName !== 'A') { ev.product = near || here; return ev; }
    var u; try { u = new URL(el.href, location.href); } catch (e) { return ev; }
    if (u.protocol === 'tel:') { ev.kind = 'call'; ev.label = 'Call us'; ev.product = here; return ev; }
    if (u.protocol === 'mailto:') { ev.kind = 'email'; ev.label = 'Email us'; ev.product = here; return ev; }
    if (u.origin !== location.origin) {
      var h = u.hostname.replace(/^www\./, '');
      ev.kind = /amazon\./.test(h) ? 'amazon' : /flipkart\./.test(h) ? 'flipkart' : /^wa\.me$|whatsapp\./.test(h) ? 'whatsapp' : /instagram\./.test(h) ? 'instagram' : 'external';
      ev.target = h; ev.product = near || here;
      return ev;
    }
    var s = slugOf(u.href);
    ev.kind = s ? 'product' : 'page';
    ev.product = s;
    ev.target = s ? '' : (u.pathname.replace(/\.html$/, '') + (/^#[a-z-]{1,24}$/.test(u.hash) ? u.hash : ''));
    if (u.pathname === '/find' && u.searchParams.get('src')) ev.target += ' (' + clean(u.searchParams.get('src'), 12) + ')';
    return ev;
  }

  // ── Three quick taps on the same spot: something looks tappable but does nothing, or is too slow ──
  var taps = [];
  document.addEventListener('pointerdown', function (e) {
    if (!e.isPrimary || !e.target.closest || e.target.closest('.qty,.pd-gal,input,textarea,select,.leaflet-container')) { taps = []; return; }
    taps = taps.filter(function (t) { return e.timeStamp - t.at < 1000 && Math.abs(t.x - e.clientX) < 30 && Math.abs(t.y - e.clientY) < 30; });
    taps.push({ at: e.timeStamp, x: e.clientX, y: e.clientY });
    if (taps.length < 3) return;
    taps = [];
    var el = e.target.closest('a,button,summary'), personal = viewsOnly || limited;
    push({ type: 'rage_tap', area: areaOf(e.target), label: personal ? (el && el.id === 'btn' ? 'Pay or continue button' : '') : el ? textOf(el) : 'Not a button' + (e.target.closest('[data-section]') ? ', in ' + e.target.closest('[data-section]').dataset.section.replace(/_/g, ' ') : ''), product: here });
  }, true);

  // ── "What's stopping you from buying today?" Once per visitor, after 40 seconds of reading a product without tapping Buy or Add. Then "Want a call back?"
  // ask(link) opens the call-back step straight away, from "request a call back" on the page. Without this script that link goes to the Contact page ──
  var bought = false;
  function ask(link) {
    if (link && document.getElementById('knAsk')) return window.knOffer();
    try { if (!link && (page !== '/product' || !here || bought || localStorage.getItem('kn_poll') || JSON.parse(localStorage.getItem('knite_cart_v1') || '[]').length)) return; localStorage.setItem('kn_poll', '1'); } catch (e) { if (!link) return; }
    var A = [['price', 'Price'], ['installation', 'Installation cost'], ['warranty', 'Coverage or service'], ['trust', 'Not sure about the brand'], ['comparing', 'Comparing others'], ['looking', 'Just looking']];
    var box = document.createElement('section'), css = document.createElement('style'), bar = document.getElementById('buyBar');
    css.textContent = '#knAsk{position:fixed;z-index:890;right:20px;bottom:20px;width:360px;max-width:calc(100vw - 24px);background:#fff;color:#0a1628;border:1px solid #e4e7eb;border-radius:16px;box-shadow:0 16px 40px rgba(10,22,40,.18);padding:14px 16px 16px;font:15px/1.4 Inter,system-ui,sans-serif;transition:bottom .2s}' +
      '#knAsk>div:first-child{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}#knAsk b{font-weight:600}#knAsk .x{border:0;background:none;width:44px;height:44px;margin:-6px -10px -6px 0;font-size:22px;color:#55606e;cursor:pointer}' +
      '#knAsk .a{display:grid;grid-template-columns:1fr 1fr;gap:8px}#knAsk .a button{min-height:44px;border:1.5px solid #c8ced6;border-radius:12px;background:#fff;color:inherit;font:500 14px/1.25 Inter,system-ui,sans-serif;padding:6px 10px;cursor:pointer}#knAsk .a button:hover{border-color:#0a1628}' +
      '#knAsk b:focus{outline:0}#knAsk p{margin:0 0 12px;color:#3d4856;font-size:15px}#knAsk form{all:unset;display:block}#knAsk label{display:block;font-weight:500;font-size:14px;margin-bottom:6px}#knAsk .n{display:flex;align-items:center;border:1.5px solid #8b95a1;border-radius:12px;overflow:hidden}#knAsk .n:focus-within{border-color:#0a1628;box-shadow:0 0 0 3px rgba(10,22,40,.12)}#knAsk .n span{padding-left:14px;color:#55606e}' +
      '#knAsk input{flex:1;min-width:0;height:48px;border:0;outline:0;background:none;color:inherit;font:500 17px Inter,system-ui,sans-serif;padding:0 12px 0 8px}#knErr{color:#b42318;font-size:14px}#knErr:not(:empty){margin-top:6px}' +
      '#knAsk.typing p,#knAsk.typing small{display:none}#knAsk form>button{width:100%;height:48px;margin-top:10px;border:0;border-radius:12px;background:#0a1628;color:#fff;font:600 16px Inter,system-ui,sans-serif;cursor:pointer}#knAsk form>button:disabled{opacity:.6}#knAsk small{display:block;margin-top:8px;color:#55606e;font-size:13px}' +
      '@media (max-width:760px){#knAsk{left:12px;right:12px;bottom:12px;width:auto}}';
    box.id = 'knAsk'; box.setAttribute('aria-label', 'One question'); box.setAttribute('data-clarity-mask', 'true');
    box.innerHTML = '<div><b>What’s stopping you from buying today?</b><button type="button" class="x" aria-label="Close">×</button></div><div class="a">' + A.map(function (x) { return '<button type="button" data-a="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>';
    // Always above the Buy now bar, and above the keyboard while they type
    var view = window.visualViewport;
    function place() {
      var on = bar && bar.classList.contains('on'), keys = view && view.scale < 1.05 ? innerHeight - view.height - view.offsetTop : 0;
      box.classList.toggle('typing', keys > 120);       // less text, so the box and its button fit above the keyboard
      box.style.bottom = keys > 120 ? Math.round(keys) + 10 + 'px' : on ? bar.offsetHeight + 10 + 'px' : '';
    }
    if (view) { view.addEventListener('resize', place); view.addEventListener('scroll', place); }
    var done;
    function close() { var had = box.contains(document.activeElement); clearTimeout(done); box.remove(); if (link && had) link.focus({ preventScroll: true }); if (watch) watch.disconnect(); if (view) { view.removeEventListener('resize', place); view.removeEventListener('scroll', place); } }
    var watch = bar && new MutationObserver(place); if (watch) watch.observe(bar, { attributes: true, attributeFilter: ['class'] });
    box.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || b.type === 'submit') return;
      if (b.dataset.a) { push({ type: 'poll_answer', product: here, data: { answer: b.dataset.a } }); flush(); offer(b.dataset.a); } else close();
    });
    // After the answer: leave a number and we call back. The number goes to Admin > Website Leads, never into the visit records.
    function offer(answer) {
      clearTimeout(done);
      var about = { price: 'the price', installation: 'installation and its cost', warranty: 'coverage and service', trust: 'any question about KNITE', comparing: 'comparing your options', looking: 'any question you have' }[answer || 'looking'];
      box.setAttribute('aria-label', 'Call back');
      box.innerHTML = '<div><b tabindex="-1">' + (answer ? 'Want a call back?' : 'Request a call back') + '</b><button type="button" class="x" aria-label="Close">×</button></div><p>Leave your number and our team will help you with ' + about + '.</p>' +
        '<form novalidate><label for="knTel">Mobile number</label><div class="n"><span>+91</span><input id="knTel" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="16" aria-describedby="knErr"></div><div id="knErr" role="alert"></div><button type="submit">Call me back</button></form><small>We call every day, 9 am to 7 pm.</small>';
      var form = box.querySelector('form'), tel = box.querySelector('input'), err = box.querySelector('#knErr'), go = form.querySelector('button');
      if (device === 'computer' || !answer) tel.focus(); else box.querySelector('b').focus({ preventScroll: true });      // on a phone, no keyboard until they tap the box
      function fail(m) { err.textContent = m; tel.setAttribute('aria-invalid', 'true'); go.disabled = false; go.textContent = 'Call me back'; }
      tel.addEventListener('input', function () { err.textContent = ''; tel.removeAttribute('aria-invalid'); });
      form.addEventListener('submit', function (e) {
        e.preventDefault(); if (go.disabled) return;
        var n = tel.value.replace(/\D/g, '').replace(/^(?:0|91)(?=\d{10}$)/, '');
        if (!/^[6-9]\d{9}$/.test(n)) { fail('Enter a valid 10-digit mobile number.'); tel.focus(); return; }
        go.disabled = true; go.textContent = 'Sending…';
        fetch('/api/website/callback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: n, answer: answer, product: here, visit: visit.id, test: TEST }) })
          .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return r.ok ? null : d.error || 'Could not send. Please try again.'; }); }, function () { return 'No connection. Please try again.'; })
          .then(function (m) {
            if (m) return fail(m);
            if (!viewsOnly) { push({ type: 'callback_request', product: here, data: { from: answer ? 'question' : 'link' } }); flush(); }
            box.innerHTML = '<div role="status"><b>Thank you. We’ll call you on ' + n.slice(0, 5) + '&nbsp;' + n.slice(5) + '.</b><button type="button" class="x" aria-label="Close">×</button></div><p style="margin:0">Our team calls every day, 9 am to 7 pm.</p>';
            done = setTimeout(close, 8000);
          });
      });
      place();
    }
    function put() {
      if (bought) return;
      if (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { setTimeout(put, 3000); return; }   // not while they are typing
      document.head.appendChild(css); document.body.appendChild(box); place(); push({ type: 'poll_shown', product: here });
    }
    window.knCloseAsk = close;
    window.knOffer = function () { var tel = box.querySelector('input'); if (tel) tel.focus(); else offer(); };
    if (!link) return put();
    document.head.appendChild(css); document.body.appendChild(box); offer();
  }
  document.addEventListener('click', function (e) {      // on every page
    var link = e.target.closest && e.target.closest('a[data-callback]');
    if (link && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); ask(link); }
  });

  if (!viewsOnly) {
    var onClick = function (e) {
      if (e.type === 'auxclick' && e.button !== 1) return;
      var el = e.target.closest && e.target.closest('a[href],button,summary');
      if (!el || el.closest('.leaflet-container')) return;
      if (limited && !el.closest('.kn-nav,.kn-foot,.sup-contacts,.flow-card')) return;
      if (el.closest('#knAsk,#knTest')) return;
      try {
        var ev = describe(el); push(ev);
        if (ev.kind === 'buy' || ev.kind === 'cart') { bought = true; if (window.knCloseAsk) window.knCloseAsk(); }
        if (page === '/product' && ev.target === '/warranty' && el.closest('.pd-svc')) push({ type: 'coverage_open', product: here });
      } catch (err) {}
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
  }
})();
