/* ============================================================
   Knite — Shared Header (nav.js), redesign Dec 2026
   Drop into any page with:
     <script src="/nav.js" defer></script>
   Optional anchor:
     <div id="knite-nav"></div>   (else injects at <body> top)
   "Purifiers" opens a photo menu; everything secondary sits under "More".
   The same file adds the site footer.
   Below 960px the bar shows logo, cart and a menu button that opens a full list.
   ============================================================ */
(function () {
  const CART_KEY = 'knite_cart_v1';
  const STORE = 'https://www.amazon.in/stores/page/E975AF9C-4DD6-4BFC-B725-20BCC52B0C9F';
  const FLIPKART = 'https://www.flipkart.com/search?q=knite+ro+water+purifier';
  const INSTAGRAM = 'https://www.instagram.com/knite.india/';

  const ICON = {
    search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    user: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
    cart: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 4h2l2.4 11h11l2-8H6.5"/><circle cx="9" cy="19" r="1.5"/><circle cx="17" cy="19" r="1.5"/></svg>',
    menu: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    close: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>'
  };

  const CHEV = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2.5 4.5L6 8l3.5-3.5"/></svg>';
  // Purifier menu: name, product page, photo, one line
  const RANGE = [
    ['Edge', 'knite-edge-silver', '4 years, service included'],
    ['Edge Max', 'knite-edge-max-titanium', '6 years, service included'],
    ['Shield', 'knite-shield-copper', 'UV inside the tank'],
    ['Prime', 'knite-prime-white', 'Copper and alkaline'],
    ['Core', 'knite-core', 'For hard water'],
    ['Flux', 'knite-flux-white', 'TDS control'],
    ['Aqua Flux', 'knite-aqua-flux', '12 L tank']
  ];
  const MAIN = [
    ['Spares', '/shop#spares'],
    ['Help me choose', '/find'],
    ['Support', '/support']
  ];
  const MORE = [
    ['Learn', [['Blog and water guides', '/blog.html'], ['Common questions', '/faq'], ['Compare all purifiers', '/shop#compare']]],
    ['Your KNITE', [['Track my order', '/order.html'], ['Check my coverage', '/warranty'], ['Book installation', '/support?flow=install'], ['Raise a service request', '/support?flow=ticket']]],
    ['Company', [['About KNITE', '/about'], ['Service areas', '/about#areas'], ['Become a service partner', '/partner'], ['Contact us', '/contact']]],
    ['Also on', [['Amazon', STORE, 1], ['Flipkart', FLIPKART, 1], ['Instagram', INSTAGRAM, 1]]]
  ];
  const photo = (slug) => `/products/clean/${slug}.webp`;

  const css = `
  body { padding-top: 68px; }
  .kn-nav { position: fixed; top: 0; left: 0; right: 0; z-index: 1000; background: #fff; border-bottom: 1px solid #e2e8f0;
    font-family: 'Inter', system-ui, sans-serif; color: #0a1628; transition: box-shadow .2s; }
  .kn-nav.kn-scrolled { box-shadow: 0 4px 20px rgba(10,22,40,.08); }
  .kn-bar { max-width: 1240px; margin: 0 auto; height: 68px; padding: 0 24px; display: flex; align-items: center; gap: 26px; box-sizing: border-box; }
  .kn-logo { display: flex; align-items: center; gap: 10px; text-decoration: none; color: #0a1628; flex: none; }
  .kn-logo-mark { width: 36px; height: 36px; border-radius: 50%; background: #0a1628; color: #fff; font: 700 14px 'Poppins', sans-serif;
    display: flex; align-items: center; justify-content: center; }
  .kn-logo-img { height: 26px; width: auto; display: block; }
  .kn-links { display: flex; gap: 4px; list-style: none; margin: 0; padding: 0; }
  .kn-links > li > a, .kn-links > li > button { display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 12px; border: 0; border-radius: 10px; background: none;
    color: #0a1628; text-decoration: none; font: 500 15px 'Inter', sans-serif; white-space: nowrap; cursor: pointer; }
  .kn-links > li > a:hover, .kn-links > li > button:hover, .kn-links > li.open > a, .kn-links > li.open > button { background: #f1f2f4; }
  .kn-panel a:hover, .kn-drawer a:hover { color: #8c5a3c; }
  .kn-right { margin-left: auto; display: flex; align-items: center; gap: 8px; }
  .kn-search { display: flex; align-items: center; gap: 8px; border: 1px solid #cbd5e1; border-radius: 10px; padding: 0 12px; height: 44px; width: 220px; color: #55606e; background: #fff; box-sizing: border-box; }
  .kn-search input { border: 0; outline: 0; font: 14px 'Inter', sans-serif; width: 100%; color: #0a1628; background: transparent; }
  .kn-icon { position: relative; width: 44px; height: 44px; border-radius: 10px; border: 0; background: none; color: #0a1628;
    display: inline-flex; align-items: center; justify-content: center; text-decoration: none; cursor: pointer; padding: 0; }
  .kn-icon:hover { background: #f1f2f4; }
  .kn-count { position: absolute; top: 2px; right: 0; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: #c07a4a;
    color: #0a1628; font: 700 11px 'Inter', sans-serif; display: flex; align-items: center; justify-content: center; box-sizing: border-box; }
  .kn-acct { position: relative; }
  .kn-acct-name { display: none; }
  .kn-acct.kn-in .kn-icon { width: auto; padding: 0 12px; gap: 8px; }
  .kn-acct.kn-in .kn-acct-name { display: inline; font-size: 14px; font-weight: 600; max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kn-acct-menu { position: absolute; top: calc(100% + 10px); right: 0; width: 230px; background: #fff; border: 1px solid #e2e8f0; border-radius: 14px;
    box-shadow: 0 16px 40px rgba(10,22,40,.12); padding: 8px 16px; display: none; }
  .kn-acct.open .kn-acct-menu { display: block; }
  .kn-acct-menu a { display: block; padding: 9px 0; color: #1e293b; text-decoration: none; font-size: 15px; }
  .kn-panel { display: none; position: absolute; top: 68px; left: 0; right: 0; border-top: 1px solid #e4e7eb; background: #fff; box-shadow: 0 24px 40px rgba(10,22,40,.10); }
  .kn-panel.open { display: block; }
  .kn-panel-in { max-width: 1240px; margin: 0 auto; padding: 24px; box-sizing: border-box; }
  .kn-cols { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 24px; }
  .kn-head { display: block; font: 600 15px 'Poppins', sans-serif; color: #0a1628; margin-bottom: 4px; }
  .kn-panel .kn-cols a { display: block; padding: 8px 0; color: #38434f; text-decoration: none; font-size: 15px; }
  .kn-range { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 12px; }
  .kn-range a { text-decoration: none; color: #0a1628; display: block; }
  .kn-range span { display: block; background: #f1f2f4; border-radius: 12px; overflow: hidden; margin-bottom: 10px; }
  .kn-range img { width: 100%; height: auto; aspect-ratio: 1; display: block; mix-blend-mode: multiply; }
  .kn-range b { display: block; font: 600 15px 'Poppins', sans-serif; }
  .kn-range small { display: block; font-size: 13px; color: #55606e; line-height: 1.35; }
  .kn-panel-foot { display: flex; gap: 28px; margin-top: 18px; padding-top: 16px; border-top: 1px solid #e4e7eb; }
  .kn-panel-foot a { font-weight: 600; font-size: 15px; color: #8c5a3c; text-decoration: none; }
  .kn-burger { display: none; }
  .kn-drawer { display: none; position: fixed; top: 68px; left: 0; right: 0; bottom: 0; background: #fff; overflow-y: auto; padding: 12px 20px 40px; box-sizing: border-box; }
  .kn-drawer.open { display: block; }
  .kn-drawer .kn-big { display: flex; justify-content: space-between; align-items: center; min-height: 50px; text-decoration: none;
    font: 600 17px 'Poppins', sans-serif; color: #0a1628; border-bottom: 1px solid #eceef1; }
  .kn-drawer .kn-range { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px 8px; margin: 8px 0 12px; }
  .kn-drawer .kn-range b { font-size: 13px; } .kn-drawer .kn-range small { display: none; }
  .kn-drawer .kn-range span { margin-bottom: 6px; border-radius: 10px; }
  .kn-drawer .kn-small { display: block; padding: 10px 0; color: #1e293b; text-decoration: none; font-size: 15px; }
  .kn-drawer .kn-head { margin-top: 20px; }
  .kn-drawer-acct { display: flex; align-items: center; gap: 12px; background: #f8fafc; border-radius: 14px; padding: 14px; text-decoration: none; color: #0a1628; margin-bottom: 8px; }
  .kn-drawer-search { display: flex; align-items: center; gap: 8px; border: 1px solid #cbd5e1; border-radius: 10px; padding: 0 12px; height: 48px; margin-bottom: 12px; color: #64748b; }
  .kn-drawer-search input { border: 0; outline: 0; font: 16px 'Inter', sans-serif; width: 100%; background: transparent; }
  @media (max-width: 1100px) { .kn-search { width: 150px; } }
  .kn-go { display: none; }
  @media (max-width: 960px) {
    .kn-links, .kn-acct, .kn-search { display: none; }
    .kn-go { display: inline-flex; }
    .kn-burger { display: inline-flex; }
    .kn-bar { padding: 0 16px; gap: 12px; }
    .kn-panel { display: none !important; }
  }
  body.kn-lock { overflow: hidden; }
  .kn-foot { background: #0a1628; color: #c5cfdb; font: 15px/1.55 'Inter', system-ui, sans-serif; padding: 52px 0 28px; margin-top: 0; }
  .kn-foot * { box-sizing: border-box; }
  .kn-foot-in { max-width: 1240px; margin: 0 auto; padding: 0 24px; }
  .kn-foot-grid { display: grid; grid-template-columns: 1.5fr repeat(4, minmax(0, 1fr)); gap: 32px 24px; }
  .kn-foot a { color: #c5cfdb; text-decoration: none; }
  .kn-foot a:hover { color: #fff; text-decoration: underline; text-underline-offset: 3px; }
  .kn-foot-grid > div > a { display: block; padding: 5px 0; }
  .kn-foot strong { display: block; color: #fff; font: 600 15px 'Poppins', sans-serif; margin-bottom: 6px; }
  .kn-foot-brand img { height: 24px; width: auto; display: block; margin-bottom: 16px; }
  .kn-foot-base { border-top: 1px solid rgba(255,255,255,.14); margin-top: 36px; padding-top: 18px; display: flex; flex-wrap: wrap; gap: 6px 24px; font-size: 14px; }
  @media (max-width: 760px) { .kn-foot { padding: 40px 0 24px; } .kn-foot-in { padding: 0 16px; } .kn-foot-grid { grid-template-columns: 1fr 1fr; } .kn-foot-brand { grid-column: 1 / -1; } }
  `;

  const ext = (x) => (x[2] ? ' target="_blank" rel="noopener"' : '');
  const range = RANGE.map((x) => `<a href="/product.html?slug=${x[1]}"><span><img src="${photo(x[1])}" width="150" height="150" alt="" loading="lazy"></span><b>${x[0]}</b><small>${x[2]}</small></a>`).join('');
  const panelCols = MORE.map(([h, items]) =>
    `<div><span class="kn-head">${h}</span>${items.map((x) => `<a href="${x[1]}"${ext(x)}>${x[0]}</a>`).join('')}</div>`).join('');
  const drawerMore = MORE.map(([h, items]) =>
    `<span class="kn-head">${h}</span>${items.map((x) => `<a class="kn-small" href="${x[1]}"${ext(x)}>${x[0]}</a>`).join('')}`).join('');

  const html = `
  <nav class="kn-nav" id="kniteNav" aria-label="Main">
    <div class="kn-bar">
      <a href="/" class="kn-logo" aria-label="KNITE home"><img class="kn-logo-img" src="/knite-logo.png?v=20260619" width="660" height="135" alt="KNITE"></a>
      <ul class="kn-links">
        <li data-panel="kniteRange"><a href="/shop" aria-haspopup="true" aria-expanded="false">Purifiers ${CHEV}</a></li>
        ${MAIN.map((x) => `<li><a href="${x[1]}">${x[0]}</a></li>`).join('')}
        <li data-panel="knitePanel"><button type="button" aria-expanded="false" aria-controls="knitePanel">More ${CHEV}</button></li>
      </ul>
      <div class="kn-right">
        <form class="kn-search" role="search" action="/shop" method="get">${ICON.search}<input name="q" type="search" placeholder="Search" aria-label="Search purifiers and filters"></form>
        <div class="kn-acct" id="kniteAcct">
          <a href="/login.html" class="kn-icon" id="kniteAccountLink" aria-label="Log in or sign up">${ICON.user}<span class="kn-acct-name" id="kniteAccountName"></span></a>
          <div class="kn-acct-menu" id="kniteAcctMenu">
            <a href="/account.html#orders">My orders</a>
            <a href="/account.html#addresses">Saved addresses</a>
            <a href="/account.html#profile">Profile</a>
            <a href="#" onclick="event.preventDefault();kniteLogout()" style="color:#b91c1c">Sign out</a>
          </div>
        </div>
        <button type="button" class="kn-icon kn-go" id="kniteGoSearch" aria-label="Search">${ICON.search.replace(/16/g, '20')}</button>
        <a href="/cart.html" class="kn-icon" id="kniteCartLi" aria-label="Cart">${ICON.cart}<span class="kn-count" id="kniteCartCount" style="display:none">0</span></a>
        <button type="button" class="kn-icon kn-burger" id="kniteHam" aria-expanded="false" aria-controls="kniteDrawer" aria-label="Open menu">${ICON.menu.replace(/18"/g, '22"')}</button>
      </div>
    </div>
    <div class="kn-panel" id="kniteRange"><div class="kn-panel-in"><div class="kn-range">${range}</div>
      <div class="kn-panel-foot"><a href="/shop">See all purifiers</a><a href="/shop#compare">Compare them side by side</a><a href="/find">Help me choose</a></div></div></div>
    <div class="kn-panel" id="knitePanel"><div class="kn-panel-in kn-cols">${panelCols}</div></div>
    <div class="kn-drawer" id="kniteDrawer">
      <form class="kn-drawer-search" role="search" action="/shop" method="get">${ICON.search}<input id="kniteDrawerQ" name="q" type="search" placeholder="Search purifiers and filters" aria-label="Search purifiers and filters"></form>
      <a class="kn-big" href="/shop">Purifiers<span aria-hidden="true">›</span></a>
      <div class="kn-range">${range}<a href="/shop#compare"><span style="aspect-ratio:1;display:flex;align-items:center;justify-content:center;font:600 13px Poppins,sans-serif">All 7</span><b>Compare</b></a></div>
      ${MAIN.map((x) => `<a class="kn-big" href="${x[1]}">${x[0]}<span aria-hidden="true">›</span></a>`).join('')}
      <a class="kn-drawer-acct" id="kniteDrawerAcct" href="/login.html" style="margin-top:16px"><span class="kn-logo-mark" style="width:40px;height:40px">${ICON.user}</span><span><strong style="display:block" id="kniteDrawerAcctTitle">Log in or sign up</strong><span style="font-size:13px;color:#475569">Orders, addresses and profile</span></span></a>
      ${drawerMore}
    </div>
  </nav>`;

  const L = (items) => items.map((x) => `<a href="${x[1]}"${ext(x)}>${x[0]}</a>`).join('');
  const footer = `
  <footer class="kn-foot"><div class="kn-foot-in">
    <div class="kn-foot-grid">
      <div class="kn-foot-brand"><img src="/knite-logo.png?v=20260619" width="660" height="135" alt="KNITE">
        Axios Enterprise LLP, New Delhi<a href="tel:+919196068335">+91 91960 68335</a><a href="mailto:support@knite.in">support@knite.in</a><a href="/contact.html" data-callback data-wa="WhatsApp us">Request a call back</a></div>
      <div><strong>Purifiers</strong>${L(RANGE.map((x) => [x[0], '/product.html?slug=' + x[1]]))}</div>
      <div><strong>Shop</strong>${L([['All purifiers', '/shop'], ['Spares and service kits', '/shop#spares'], ['Compare models', '/shop#compare'], ['Help me choose', '/find'], ['KNITE on Amazon', STORE, 1], ['KNITE on Flipkart', FLIPKART, 1]])}</div>
      <div><strong>Support</strong>${L([['Book installation', '/support?flow=install'], ['Service request', '/support?flow=ticket'], ['Track my order', '/order.html'], ['Check my coverage', '/warranty'], ['Common questions', '/faq']])}</div>
      <div><strong>Company</strong>${L([['About KNITE', '/about'], ['Blog and guides', '/blog.html'], ['Service areas', '/about#areas'], ['Service partners', '/partner'], ['Contact us', '/contact'], ['Instagram', INSTAGRAM, 1]])}</div>
    </div>
    <div class="kn-foot-base"><span>© 2026 Axios Enterprise LLP</span><span>Made in India</span><a href="/privacy">Privacy</a><a href="/sitemap.xml">Sitemap</a></div>
  </div></footer>`;

  const style = document.createElement('style');
  style.id = 'knite-nav-css';
  style.textContent = css;
  document.head.appendChild(style);

  function insert() {
    const slot = document.getElementById('knite-nav');
    if (slot) slot.outerHTML = html;
    else document.body.insertAdjacentHTML('afterbegin', html);
    wireUp();
  }
  // One footer for the whole site; replaces older page footers
  function addFooter() {
    const old = document.querySelector('body > footer');
    if (old) old.outerHTML = footer;
    else {
      const last = [...document.body.children].filter((e) => !/^(SCRIPT|STYLE)$/.test(e.tagName) && !e.classList.contains('toast')).pop();
      last.insertAdjacentHTML('afterend', footer);
    }
  }
  if (document.body) insert();
  else document.addEventListener('DOMContentLoaded', insert);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addFooter); else addFooter();

  function wireUp() {
    // ── Cart count ──
    function updateCart() {
      try {
        const cart = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
        const total = cart.reduce((s, i) => s + (i.quantity || 0), 0);
        const el = document.getElementById('kniteCartCount');
        if (el) { el.textContent = total; el.style.display = total > 0 ? '' : 'none'; }
        const li = document.getElementById('kniteCartLi');
        if (li) li.setAttribute('aria-label', total > 0 ? `Cart, ${total} item${total > 1 ? 's' : ''}` : 'Cart');
      } catch (e) {}
    }
    updateCart();
    window.addEventListener('storage', updateCart);
    window.addEventListener('focus', updateCart);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) updateCart(); });
    window.kniteUpdateCart = updateCart;
    if (!localStorage.__kniteWrapped) {
      const _set = localStorage.setItem.bind(localStorage);
      const _rem = localStorage.removeItem.bind(localStorage);
      const _clr = localStorage.clear.bind(localStorage);
      localStorage.setItem = function (k, v) { _set(k, v); if (k === CART_KEY) updateCart(); };
      localStorage.removeItem = function (k) { _rem(k); if (k === CART_KEY) updateCart(); };
      localStorage.clear = function () { _clr(); updateCart(); };
      Object.defineProperty(localStorage, '__kniteWrapped', { value: true, writable: false });
    }

    const acct = document.getElementById('kniteAcct');
    const menus = [...document.querySelectorAll('.kn-links [data-panel]')];
    const ham = document.getElementById('kniteHam');
    const drawer = document.getElementById('kniteDrawer');

    function closeAll(except) {
      if (except !== 'acct' && acct) acct.classList.remove('open');
      menus.forEach((li) => { if (li !== except) setMenu(li, false); });
    }
    function setMenu(li, open) {
      li.classList.toggle('open', open);
      li.firstElementChild.setAttribute('aria-expanded', open ? 'true' : 'false');
      document.getElementById(li.dataset.panel).classList.toggle('open', open);
    }

    // ── Account: name and menu once logged in ──
    fetch('/api/shop/me', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        if (!d || !d.logged_in) return;
        const first = (d.customer && d.customer.name) ? d.customer.name.split(' ')[0] : 'Account';
        const link = document.getElementById('kniteAccountLink');
        document.getElementById('kniteAccountName').textContent = first;
        acct.classList.add('kn-in');
        link.href = '#';
        link.setAttribute('aria-label', 'Account menu');
        link.setAttribute('aria-haspopup', 'true');
        link.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeAll('acct'); acct.classList.toggle('open'); });
        const da = document.getElementById('kniteDrawerAcct');
        da.href = '/account.html#orders';
        document.getElementById('kniteDrawerAcctTitle').textContent = `Hi ${first}`;
      })
      .catch(() => {});
    window.kniteLogout = async function () {
      try { await fetch('/api/shop/auth/logout', { method: 'POST', credentials: 'include' }); } catch (e) {}
      window.location.replace('/');
    };

    // ── Purifiers and More menus: open on hover (mouse) or click/Enter ──
    const hover = window.matchMedia('(hover: hover) and (min-width: 961px)');
    menus.forEach((li) => {
      const panel = document.getElementById(li.dataset.panel), trigger = li.firstElementChild;
      let t;
      const later = () => { clearTimeout(t); t = setTimeout(() => setMenu(li, false), 180); };
      const now = () => { if (!hover.matches) return; clearTimeout(t); t = setTimeout(() => { closeAll(li); setMenu(li, true); }, 90); };
      li.addEventListener('mouseenter', now);
      panel.addEventListener('mouseenter', () => clearTimeout(t));
      li.addEventListener('mouseleave', later);
      panel.addEventListener('mouseleave', later);
      if (trigger.tagName === 'BUTTON') trigger.addEventListener('click', () => { clearTimeout(t); closeAll(li); setMenu(li, hover.matches ? true : !li.classList.contains('open')); });
      else trigger.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); closeAll(li); setMenu(li, true); panel.querySelector('a').focus(); } });
      panel.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(li, false); });
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('#kniteNav')) closeAll(); });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      closeAll();
      if (drawer.classList.contains('open')) toggleDrawer(false);
    });

    // ── Phone menu ──
    function toggleDrawer(force) {
      const open = typeof force === 'boolean' ? force : !drawer.classList.contains('open');
      drawer.classList.toggle('open', open);
      document.body.classList.toggle('kn-lock', open);
      ham.setAttribute('aria-expanded', open ? 'true' : 'false');
      ham.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      ham.innerHTML = (open ? ICON.close : ICON.menu).replace(/18"/g, '22"');
    }
    ham.addEventListener('click', () => toggleDrawer());
    document.getElementById('kniteGoSearch').addEventListener('click', () => { toggleDrawer(true); document.getElementById('kniteDrawerQ').focus(); });
    drawer.addEventListener('click', (e) => { if (e.target.closest('a')) toggleDrawer(false); });

    // ── Shadow once the page scrolls ──
    const nav = document.getElementById('kniteNav');
    const onScroll = () => nav.classList.toggle('kn-scrolled', window.scrollY > 10);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // WhatsApp on or off for the whole site. Off since 29 December 2026: the account is under review.
  // Off, the pages show what is written in them. On, [data-wa] turns into a WhatsApp link with that text, and [data-wa-on] appears.
  const WHATSAPP = false;
  window.KN_WHATSAPP = WHATSAPP;
  const showWhatsApp = () => {
    document.querySelectorAll('[data-wa]').forEach((el) => {
      el.innerHTML = el.dataset.wa; el.removeAttribute('data-wa');
      if (el.tagName !== 'A') return;
      el.href = 'https://wa.me/919196068335' + (el.dataset.waText ? '?text=' + encodeURIComponent(el.dataset.waText) : '');
      el.target = '_blank'; el.rel = 'noopener'; el.removeAttribute('data-callback');
    });
    document.querySelectorAll('[data-wa-on]').forEach((el) => { el.hidden = false; el.removeAttribute('data-wa-on'); });
  };
  if (WHATSAPP) { showWhatsApp(); new MutationObserver(showWhatsApp).observe(document.documentElement, { childList: true, subtree: true }); }

  // Visits, clicks and reading time for Admin > Website Clicks, then Meta Pixel and Clarity (only once their ids are set)
  ['/insights.js?v=20261229f', '/tags.js?v=20261229b'].forEach((src) => {
    const s = document.createElement('script');
    s.src = src; s.async = false;   // in this order, without holding up the page
    document.head.appendChild(s);
  });
})();
