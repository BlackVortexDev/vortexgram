if ('serviceWorker' in navigator) {
  // بدون این بخش، کاربر تا وقتی خودش دستی پاک نکند، نسخه‌ی کهنه را از کش
  // می‌گیرد: sw.js نسخه‌دار با (?v=) برای همیشه cache-first است و browser هم
  // تا قبل از به‌روزرسانی worker، هیچ اعلانی نمی‌دهد. اینجا هر نسخه‌ی تازه
  // خودش را تحویل می‌گیرد و صفحه یک‌بار رفرش می‌شود.
  var reloading = false;
  /* On the very first visit there is no controller yet; the new worker claims
     this page right after install. That is not an update — reloading here
     throws away whatever the visitor already typed in the login form. */
  var hadController = !!navigator.serviceWorker.controller;
  var doReload = function () { if (reloading) return; reloading = true; location.reload(); };
  var applyUpdate = function () {
    try { if (typeof window.VXUpdateReady === 'function') { window.VXUpdateReady(doReload); return; } } catch (e) {}
    doReload();
  };
  navigator.serviceWorker.register('sw.js').then(function (reg) {
    reg.addEventListener('updatefound', function () {
      var sw = reg.installing;
      if (!sw) return;
      sw.addEventListener('statechange', function () {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) applyUpdate();
      });
    });
    if (reg.waiting && navigator.serviceWorker.controller) applyUpdate();
  }).catch(function () {});
  navigator.serviceWorker.addEventListener('controllerchange', function () { if (hadController) applyUpdate(); });
}
(function () {
  var q = new URLSearchParams(location.search);
  var inv = q.get('invite') || '';
  if (inv) { localStorage.setItem('vx_inviter', inv.replace('@', '').toLowerCase().slice(0, 50)); history.replaceState(null, '', location.pathname); }
  var jq = (q.get('join') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  var jm = location.pathname.match(/^\/(?:join|invite)\/([A-Za-z0-9_-]+)/);
  if (jq || jm) {
    localStorage.setItem('vx_group_invite', jq || jm[1].slice(0, 60));
    history.replaceState(null, '', '/app');
  }

  /* ── Install suggestion (Stage 24, Section 1) ────────────────────────────
     Rules:
       · shown only after the app has been opened on SEVERAL separate visits
         (VISIT_THRESHOLD different days/opens), never on the first run;
       · it is an in-flow glass chip at the end of the chat-list header, so it
         can never cover a chat row or the conversation;
       · "later" hides it for 30 days (not forever), installing hides it for
         good. A single visit counter keeps this cheap and privacy-friendly. */
  var VISIT_KEY = 'vx_pwa_visits';
  var DISMISS_KEY = 'vx_pwa_dismissed_until';
  var INSTALLED_KEY = 'vx_pwa_installed';
  var VISIT_THRESHOLD = 5;
  var DISMISS_MS = 30 * 24 * 60 * 60 * 1000;
  var def = null;
  var banner = null;

  function brand() { return window.VX_BRAND_NAME || 'VortexGram'; }
  function readNum(key) { try { return Number(localStorage.getItem(key) || 0) || 0; } catch (err) { return 0; } }
  function write(key, val) { try { localStorage.setItem(key, String(val)); } catch (err) {} }
  function isStandalone() {
    try {
      return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
    } catch (err) { return false; }
  }
  function countVisit() {
    if (isStandalone()) return;
    // One increment per browser session; a reload in the same session is not a new use.
    try {
      if (sessionStorage.getItem('vx_pwa_counted')) return;
      sessionStorage.setItem('vx_pwa_counted', '1');
    } catch (err) {}
    write(VISIT_KEY, readNum(VISIT_KEY) + 1);
  }
  function suppressed() {
    if (readNum(INSTALLED_KEY) === 1) return true;
    var until = readNum(DISMISS_KEY);
    return until > Date.now();
  }
  function dismiss() {
    write(DISMISS_KEY, Date.now() + DISMISS_MS);
    if (banner && banner.isConnected) banner.remove();
    banner = null;
  }

  function installFallback() {
    try {
      if (/iPad|iPhone|iPod/.test(navigator.userAgent)) {
        alert('برای نصب: روی Share بزنید و سپس «Add to Home Screen» را انتخاب کنید.');
      } else {
        alert('برای نصب: از منوی مرورگر (⋮) گزینه «Install app» یا «Add to Home screen» را انتخاب کنید.');
      }
    } catch (e) {}
  }

  function host() {
    // Prefer the chat-list header's flow (chips after the folder strip).
    var top = document.querySelector('#chat-list-column .cl-top');
    return top && top.isConnected ? top : null;
  }

  function build() {
    if (banner && banner.isConnected) return banner;
    var h = host();
    if (!h) return null;
    var el = document.createElement('div');
    el.id = 'pwa-banner';
    el.className = 'pwa-chip';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'نصب اپ ' + brand());
    var text = document.createElement('span');
    text.className = 'pwa-banner-text';
    text.textContent = brand() + ' را نصب کن';
    var install = document.createElement('button');
    install.type = 'button';
    install.className = 'pwa-banner-install';
    install.textContent = 'نصب';
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'pwa-banner-close';
    close.setAttribute('aria-label', 'بستن پیشنهاد نصب برای ۳۰ روز');
    close.textContent = '×';
    el.appendChild(text); el.appendChild(install); el.appendChild(close);
    h.appendChild(el);
    banner = el;
    install.addEventListener('click', function () {
      if (def) { try { def.prompt(); } catch (err) {} def = null; }
      else installFallback();
    });
    close.addEventListener('click', dismiss);
    return el;
  }

  function show() {
    if (isStandalone() || suppressed()) return;
    if (readNum(VISIT_KEY) < VISIT_THRESHOLD) return;
    build();
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    def = e;
    show();
  });

  countVisit();
  if (!isStandalone()) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(show, 1800); });
    else setTimeout(show, 1800);
  }

  window.addEventListener('appinstalled', function () {
    write(INSTALLED_KEY, 1);
    if (banner && banner.isConnected) banner.remove();
    banner = null;
  });
})();
