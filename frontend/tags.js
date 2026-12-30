/* Meta Pixel and Microsoft Clarity. Loaded by nav.js on customer pages.
   Both stay off until META_PIXEL_ID and CLARITY_ID are set in the server's .env.
   Never on login, account, order or admin pages: an order link holds a private key that opens the whole order.
   Never sends a name, phone number, email or address. Orders paid online are reported by the server (metaConversions.js), not here. */
(function () {
  'use strict';
  if (window.KNTags || navigator.globalPrivacyControl || navigator.webdriver) return;
  window.KNTags = true;
  var page = location.pathname.replace(/\.html$/, '').replace(/\/index$/, '/') || '/';
  if (!/^\/(|shop|product|find|cart|checkout|support|warranty|contact|about|faq|partner|privacy|blog|blog\/[\w-]+)$/.test(page)) return;
  // Both tools record the full link. If it holds anything we don't know, such as a phone number, don't load them on that page.
  var ok = true;
  new URLSearchParams(location.search).forEach(function (v, k) {
    if (!/^(slug|utm_[a-z]+|placement|fbclid|gclid|gbraid|wbraid|src|flow|test|q)$/.test(k)) ok = false;
    if (/^(q|src|flow|slug)$/.test(k) && (/\d(?:[\s-]?\d){9}/.test(v) || /@/.test(v))) ok = false;
  });
  if (!ok) return;

  var TEST = false, visit = '';
  try { TEST = localStorage.getItem('kn_test') === '1'; visit = (JSON.parse(localStorage.getItem('kn_visit')) || {}).id || ''; } catch (e) {}
  function load(src) { var s = document.createElement('script'); s.async = true; s.src = src; document.head.appendChild(s); }

  function clarity(id) {
    var c = window.clarity = window.clarity || function () { (c.q = c.q || []).push(arguments); };
    load('https://www.clarity.ms/tag/' + id);
    if (visit) c('set', 'visit', visit);          // finds the recording of a visit seen in our own reports
    if (TEST) c('set', 'test', 'yes');
  }

  function pixel(id) {
    var f = window.fbq = function () { f.callMethod ? f.callMethod.apply(f, arguments) : f.queue.push(arguments); };
    if (!window._fbq) window._fbq = f;
    f.push = f; f.loaded = true; f.version = '2.0'; f.queue = [];
    load('https://connect.facebook.net/en_US/fbevents.js');
    f('set', 'autoConfig', false, id);            // only the events below, not every button and form on the page
    f('init', id);
    f('track', 'PageView');
    var P = window.KNITE_PRODUCT;
    function product() { return { content_ids: [P.slug], content_name: P.name, content_type: 'product', value: P.price, currency: 'INR' }; }
    if (P) {
      f('track', 'ViewContent', product());
      document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('#addBtn,[data-bar=add]')) f('track', 'AddToCart', product()); });
    }
    var begun = false;
    function begin() { var c = window.KNITE_CHECKOUT; if (!c || begun) return; begun = true; f('track', 'InitiateCheckout', { content_ids: c.ids, content_type: 'product', num_items: c.items, value: c.value, currency: 'INR' }); }
    document.addEventListener('kn:checkout', begin); begin();
    // A cash on delivery order was placed (checkout.html). The server reports the same order with the same id, and Meta counts it once.
    // Orders paid online are reported by the server only: the page they come back to holds a private link.
    document.addEventListener('kn:ordered', function (e) { var c = window.KNITE_CHECKOUT || {}; f('track', 'Purchase', { content_ids: c.ids, content_type: 'product', num_items: c.items, value: c.value, currency: 'INR' }, { eventID: e.detail }); });
  }

  // Meta's terms ask for a visible notice, with a link, on every page that has the Pixel
  function notice(t) {
    var base = document.querySelector('.kn-foot-base'); if (!base) return;
    var p = document.createElement('span'); p.id = 'knNotice'; p.style.flexBasis = '100%';
    p.innerHTML = 'We use cookies, including ' + (t.pixel && t.clarity ? 'Meta’s and Microsoft’s' : t.pixel ? 'Meta’s' : 'Microsoft’s') + ', to measure visits' + (t.pixel ? ' and show relevant ads' : '') + '. <a href="/privacy" style="text-decoration:underline">Read more</a>';
    base.insertBefore(p, base.firstChild);
  }

  fetch('/api/tags').then(function (r) { return r.json(); }).then(function (t) {
    if (t.clarity || t.pixel) notice(t);
    if (t.clarity) clarity(t.clarity);
    if (t.pixel && !TEST) pixel(t.pixel);         // test visits never reach the ad account
  }).catch(function () {});
})();
