/* Single source of truth for the product name shown in the UI.
   Static HTML carries the same string as a fallback; this file overrides every
   [data-vx-brand] node, the document title and the PWA meta tags from one
   constant so a future rename is a one-line change. */
(function () {
  var BRAND_NAME = 'VortexGram';
  window.VX_BRAND_NAME = BRAND_NAME;
  function apply() {
    try {
      document.querySelectorAll('[data-vx-brand]').forEach(function (el) { el.textContent = BRAND_NAME; });
      document.title = BRAND_NAME + ' — پیام‌رسان';
      ['og:title', 'apple-mobile-web-app-title'].forEach(function (key) {
        var sel = key === 'og:title' ? 'meta[property="og:title"]' : 'meta[name="' + key + '"]';
        var m = document.querySelector(sel);
        if (m) m.setAttribute('content', BRAND_NAME);
      });
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();
})();
