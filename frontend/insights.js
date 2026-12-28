/* KNITE visit and click counts, shown in Admin > Website Clicks.
   First party only. Never records names, phone numbers, addresses, form entries or IP addresses.
   A visit id is random and is replaced after 30 minutes without activity. */
(function () {
  'use strict';
  if (window.KNInsights || navigator.globalPrivacyControl || navigator.webdriver) return;
  window.KNInsights = true;

  var page = location.pathname.replace(/\.html$/, '').replace(/\/index$/, '/') || '/';
  if (/^\/(admin|admin-login|simulator|pay|logo-picker|visiting-cards)$/.test(page)) return;
  var viewsOnly = /^\/(login|checkout|account|order)$/.test(page);          // personal pages: count the visit, not the clicks
  var limited = /^\/(support|warranty)$/.test(page);                        // forms: only menus, contact links and the two main choices
  var params = new URLSearchParams(location.search);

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
  try { visit = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
  if (!visit || !visit.id || now - visit.t > HALF_HOUR) {
    var a = new Uint8Array(9); crypto.getRandomValues(a);
    visit = { id: Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''), src: sourceName(), cmp: clean(params.get('utm_campaign'), 60) };
  }
  function touch() { visit.t = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(visit)); } catch (e) {} }
  touch();

  // ── Sending: in small batches, and always before the page closes ──
  var queue = [], timer, device = window.innerWidth <= 760 ? 'phone' : window.innerWidth <= 1040 ? 'tablet' : 'computer';
  function flush() {
    clearTimeout(timer); timer = null;
    if (!queue.length) return;
    var body = JSON.stringify({ v: visit.id, s: visit.src, c: visit.cmp, d: device, e: queue.splice(0, 40) });
    var sent = navigator.sendBeacon && navigator.sendBeacon('/api/insights', new Blob([body], { type: 'application/json' }));
    if (!sent) fetch('/api/insights', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true }).catch(function () {});
  }
  function push(ev) { touch(); ev.page = page; queue.push(ev); if (queue.length >= 15) flush(); else if (!timer) timer = setTimeout(flush, 4000); }
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });

  // ── Page views and searches ──
  function slugOf(href) { try { var u = new URL(href, location.href); return u.origin === location.origin && /^\/product(\.html)?$/.test(u.pathname) ? (u.searchParams.get('slug') || '') : ''; } catch (e) { return ''; } }
  var here = (window.KNITE_PRODUCT && window.KNITE_PRODUCT.slug) || slugOf(location.href);
  function hideNumbers(s) { return s.replace(/\+?\d[\d\s-]{6,}\d/g, '').replace(/\S+@\S+/g, ''); }
  function view() { push({ type: 'view', product: here }); }
  view();
  addEventListener('pageshow', function (e) { if (e.persisted) view(); });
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

  if (!viewsOnly) {
    var onClick = function (e) {
      if (e.type === 'auxclick' && e.button !== 1) return;
      var el = e.target.closest && e.target.closest('a[href],button,summary');
      if (!el || el.closest('.leaflet-container')) return;
      if (limited && !el.closest('.kn-nav,.kn-foot,.sup-contacts,.flow-card')) return;
      try { push(describe(el)); } catch (err) {}
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
  }
})();
