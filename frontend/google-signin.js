/* "Continue with Google" button for the login and checkout pages.
   kniteGoogle.button(element, { clientId, onDone(result), onError(text) })
   kniteGoogle.inApp is true inside the Instagram and Facebook apps, where Google does not allow signing in. */
(function () {
  'use strict';
  var ua = navigator.userAgent;
  var inApp = /Instagram|FBAN|FBAV|FB_IAB/i.test(ua) || /Android.*; wv\)/.test(ua);
  var loading;
  function load() {
    return loading || (loading = new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = ok;
      s.onerror = function () { loading = null; fail(new Error('blocked')); };
      document.head.appendChild(s);
    }));
  }
  function button(el, o) {
    return load().then(function () {
      google.accounts.id.initialize({ client_id: o.clientId, ux_mode: 'popup', auto_select: false, callback: function (r) {
        fetch('/api/shop/auth/google', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: r.credential }) })
          .then(function (x) { return x.json().catch(function () { return {}; }).then(function (b) { if (!x.ok) throw new Error(b.error || 'Sign-in didn’t work. Please try again.'); o.onDone(b); }); })
          .catch(function (e) { o.onError(e.message); });
      } });
      google.accounts.id.renderButton(el, { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', logo_alignment: 'center', width: Math.min(400, Math.max(200, el.clientWidth || 320)) });
    }).catch(function () { o.onError('The Google button didn’t load. Check your connection and refresh the page.'); });
  }
  // Android can hand the page over to Chrome. iPhones can't, so there we explain it.
  function chromeLink(path) { return /Android/.test(ua) ? 'intent://' + location.host + path + '#Intent;scheme=https;package=com.android.chrome;end' : ''; }
  window.kniteGoogle = { button: button, inApp: inApp, chromeLink: chromeLink };
})();
