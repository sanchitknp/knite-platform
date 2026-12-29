/* The coupon box in the cart and checkout summaries. The server works out every discount; this only shows it.
   KNCoupon.code()              the saved code, sent with the cart
   KNCoupon.row(cart)           the "Discount" row for the totals
   KNCoupon.box(cart)           offers to tap, or a place to type a code
   KNCoupon.listen(el, reload)  taps inside el; reload() must fetch the cart again */
(function () {
  'use strict';
  var KEY = 'kn_coupon', open = false, typed = '';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var inr = function (n) { return '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }); };
  function code() { try { return localStorage.getItem(KEY) || ''; } catch (e) { return typed; } }
  function set(c) { typed = c; try { if (c) localStorage.setItem(KEY, c); else localStorage.removeItem(KEY); } catch (e) {} }

  var css = document.createElement('style');
  css.textContent = '.cpn{margin:12px 0 4px;font:15px/1.4 Inter,system-ui,sans-serif;color:#0a1628}.sm .cpn,.sm .cpn .cpn-o>div{display:block;padding:0}.sm .cpn .cpn-f{padding:0}' +
    '.cpn .cpn-o{display:flex;align-items:center;justify-content:space-between;gap:12px;background:#fff;border:1.5px dashed #c07a4a;border-radius:12px;padding:8px 8px 8px 14px;margin-bottom:8px}' +
    '.cpn-o span{display:block;font-size:14px;color:#55606e}.cpn-o b{font-weight:600;letter-spacing:.02em}' +
    '.cpn button{font:600 15px Inter,system-ui,sans-serif;min-height:44px;border-radius:10px;cursor:pointer;color:#0a1628}.cpn-o button,.cpn-f button{border:0;background:#0a1628;color:#fff;padding:0 18px;flex:none}' +
    '.cpn .cpn-t{border:0;background:none;padding:0;font-weight:500;text-decoration:underline;text-underline-offset:3px}' +
    '.cpn .cpn-f{display:flex;gap:8px}.cpn-f input{flex:1;min-width:0;height:48px;border:1.5px solid #cdd3db;border-radius:10px;padding:0 14px;font:500 16px Inter,system-ui,sans-serif;text-transform:uppercase;color:#0a1628;background:#fff}.cpn-f input::placeholder{text-transform:none;color:#6b7683}.cpn-f input:focus{outline:none;border-color:#c07a4a;box-shadow:0 0 0 3px rgba(192,122,74,.18)}.cpn-f button{min-height:48px}' +
    '.cpn p.cpn-e{margin:6px 0 4px;color:#b42318;font-size:14px}.cpn button:disabled{opacity:.6}' +
    '.cpn-r{color:#15703c}.cpn-r button{border:0;background:none;color:#55606e;font:14px Inter,system-ui,sans-serif;text-decoration:underline;text-underline-offset:3px;cursor:pointer;padding:12px 6px;margin:-12px 0}';
  document.head.appendChild(css);

  function row(d) {
    return d.discount > 0 && d.coupon ? '<div class="cpn-r"><span>Discount (' + esc(d.coupon.code) + ')<button type="button" data-cpn-x aria-label="Remove coupon ' + esc(d.coupon.code) + '">Remove</button></span><span>−' + inr(d.discount) + '</span></div>' : '';
  }
  function box(d) {
    if (d.coupon && d.coupon.ok || !d.coupons_on && !d.coupon) return '';      // nothing about coupons until one is live
    var bad = d.coupon && d.coupon.error, offers = d.offers || [];
    var form = open || bad || !offers.length && code();
    return '<div class="cpn">' + offers.map(function (o) {
      return '<div class="cpn-o"><div><b>' + esc(o.code) + '</b><span>' + esc(o.text) + ', until ' + esc(o.until) + '</span></div><button type="button" data-cpn="' + esc(o.code) + '" aria-label="Apply ' + esc(o.code) + '">Apply</button></div>';
    }).join('') + (form ? '<div class="cpn-f"><input data-cpn-in maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Coupon code" aria-label="Coupon code" value="' + esc(bad ? d.coupon.code : '') + '"' + (bad ? ' aria-invalid="true" aria-describedby="cpnErr"' : '') + '><button type="button" data-cpn-go>Apply</button></div>' + (bad ? '<p class="cpn-e" id="cpnErr" role="alert">' + esc(d.coupon.error) + '.</p>' : '')
      : '<button type="button" class="cpn-t" data-cpn-open>' + (offers.length ? 'Use another code' : 'Have a coupon code?') + '</button>') + '</div>';
  }
  function listen(el, reload) {
    function use(c, b) { c = c.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (!c) { var i = el.querySelector('[data-cpn-in]'); if (i) i.focus(); return; } if (b) b.disabled = true; set(c); open = false; reload(); }
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.cpn) use(b.dataset.cpn, b);
      else if ('cpnGo' in b.dataset) use(el.querySelector('[data-cpn-in]').value, b);
      else if ('cpnX' in b.dataset) { b.disabled = true; set(''); open = false; reload(); }
      else if ('cpnOpen' in b.dataset) { open = true; var f = document.createElement('div'); f.className = 'cpn-f'; f.innerHTML = '<input data-cpn-in maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Coupon code" aria-label="Coupon code"><button type="button" data-cpn-go>Apply</button>'; b.replaceWith(f); f.firstChild.focus(); }
    });
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.matches('[data-cpn-in]')) { e.preventDefault(); use(e.target.value, el.querySelector('[data-cpn-go]')); } });
  }
  window.KNCoupon = { code: code, clear: function () { set(''); open = false; }, row: row, box: box, listen: listen };
})();
