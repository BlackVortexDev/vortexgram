var CACHE = 'vortex-v529';
var SHELL = ["/brand.js?v=1", "/tg/stage24.css?v=1", "/stage24.js?v=1", "/", "/app", "/manifest.json", "/landing.css?v=11", "/landing-theme.js?v=2", "/landing.js?v=9", "/privacy.html", "/terms.html", "/fonts/Vazirmatn-var.woff2", "/theme-boot.js?v=4", "/font-face.css?v=3", "/style.css?v=240", "/telegram-tokens.css?v=11", "/design-system.css?v=23", "/tokens.css?v=12", "/shell.css?v=36", "/group-settings.css?v=21", "/components.css?v=10", "/user-profile.css?v=5", "/vortex.css?v=15", "/tg/telegram-native.css?v=25", "/tg/tg-geometry.css?v=22", "/tg/glass.css?v=19", "/tg/attach-kit.css?v=4", "/tg/telegram-parity.css?v=35", "/tg/tokens.css?v=10", "/tg/unify.css?v=5", "/tg/screenshell.css?v=35", "/tg/phase4.css?v=4", "/icons.js?v=105", "/design.js?v=11", "/effects.js?v=80", "/sanitize.js?v=3", "/vendor/livekit-client.umd.js?v=7", "/auth-neural.js?v=6", "/media-upload.js?v=1", "/app.js?v=355", "/group-settings.js?v=13", "/tg/group-info.js?v=55", "/components/ConfirmModal.js?v=3", "/components/PermissionMatrix.js?v=3", "/components/AdminRightsPanel.js?v=3", "/components/InviteLinkManager.js?v=4", "/components/MemberList.js?v=3", "/components/AdminLog.js?v=3", "/components/AvatarUploader.js?v=5", "/components/BotManager.js?v=3", "/components/GroupManagementPanel.js?v=10", "/tg/bot-info.js?v=22", "/bot-cards.js?v=6", "/tg/bot-cards.css?v=9", "/tg/bot-reply.js?v=3", "/tg/bot-format.js?v=2", "/tg/bot-inline-mode.js?v=2", "/mini-apps/mini-app.css?v=1", "/mini-apps/mini-app.js?v=1", "/mini-apps/poll.js?v=1", "/mini-apps/expense.js?v=1", "/mini-apps/calendar.js?v=1", "/qr.js?v=7", "/tg/folder-flyout.js?v=4", "/tg/user-info.js?v=83", "/tg/form-kit.js?v=2", "/user-profile.js?v=7", "/photo-editor.js?v=12", "/photo-editor-worker.js?v=1", "/video-editor.js?v=1", "/tg/photo-editor.css?v=1", "/tg/video-editor.css?v=1", "/video-actions.js?v=4", "/map-picker.js?v=9", "/emoji-effect.js?v=9", "/pwa.js?v=11", "/tg/menu.css?v=8", "/tg/phase5.css?v=22", "/tg/liquid.css?v=4", "/tg/polish.css?v=5", "/tg/liquid-glass.css?v=1", "/tg/docs.css?v=6", "/tg/wallpaper.css?v=3", "/tg/upscale.css?v=1", "/tg/feed.css?v=1", "/tg/call-media.css?v=1", "/tg/stories.css?v=3", "/tg/smart.css?v=3", "/tg/threads.css?v=2", "/tg/spaces.css?v=3", "/tg/identity.css?v=2", "/tg/identity-public.css?v=2", "/upscaler.js?v=1", "/feed.js?v=4", "/call-media.js?v=1", "/stories.js?v=3", "/smart.js?v=5", "/smart-worker.js?v=3", "/threads.js?v=2", "/spaces.js?v=3", "/identity.js?v=4", "/vendor/marked.umd.js?v=1", "/vendor/dompurify.min.js?v=1", "/vendor/yjs.bundle.js?v=1", "/docs.js?v=7", "/liquid.js?v=2", "/tg/menu.js?v=10"];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

// Ø­Ø±ÛŒÙ… Ø®ØµÙˆØµÛŒ:
//  - Ù¾Ø§Ø³Ø®â€ŒÙ‡Ø§ÛŒ /api/ Ùˆ ÙØ§ÛŒÙ„â€ŒÙ‡Ø§ÛŒ /uploads/ Ù‡Ø±Ú¯Ø² Ø¯Ø± Ú©Ø´Ù Ù…Ø´ØªØ±Ú©Ù Ø¨ÛŒÙ†â€ŒÚ©Ø§Ø±Ø¨Ø±ÛŒ Ø°Ø®ÛŒØ±Ù‡ Ù†Ù…ÛŒâ€ŒØ´ÙˆÙ†Ø¯
//    (Ø¯Ø± ØºÛŒØ± Ø§ÛŒÙ† ØµÙˆØ±Øª Ø¯Ø§Ø¯Ù‡â€ŒÛŒ Ø®ØµÙˆØµÛŒ ÛŒÚ© Ú©Ø§Ø±Ø¨Ø± Ø¨Ø±Ø§ÛŒ Ú©Ø§Ø±Ø¨Ø± Ø¨Ø¹Ø¯ÛŒÙ Ù‡Ù…ÛŒÙ† Ù…Ø±ÙˆØ±Ú¯Ø± Ø¯Ø± Ø¯Ø³ØªØ±Ø³ Ø¨ÙˆØ¯).
//    Ø¹Ú©Ø³â€ŒÙ‡Ø§ÛŒ /uploads/ Ø¨Ù‡ Ù„Ø·Ù Ù‡Ø¯Ø± `immutable` Ø³Ø±ÙˆØ± Ø¯Ø± Ú©Ø´Ù HTTP Ù…Ø±ÙˆØ±Ú¯Ø± Ù…ÛŒâ€ŒÙ…Ø§Ù†Ù†Ø¯ Ùˆ Ø¯ÙˆØ¨Ø§Ø±Ù‡ Ø¯Ø§Ù†Ù„ÙˆØ¯ Ù†Ù…ÛŒâ€ŒØ´ÙˆÙ†Ø¯.
//  - assetÙ‡Ø§ÛŒ Ù†Ø³Ø®Ù‡â€ŒØ¯Ø§Ø± (?v=) Ù‡Ù…ÛŒØ´Ù‡ ÛŒÚ©ØªØ§ Ù‡Ø³ØªÙ†Ø¯ â†’ cache-first: Ø¨Ø¹Ø¯ Ø§Ø² Ø§ÙˆÙ„ÛŒÙ† Ø¯Ø§Ù†Ù„ÙˆØ¯ØŒ Ù…Ø³ØªÙ‚ÛŒÙ… Ø§Ø² Ú©Ø´.
//  - Ø¨Ù‚ÛŒÙ‡ (Ø´ÙÙ„ØŒ Ú¯Ø§Ù„Ø±ÛŒ) â†’ stale-while-revalidate: Ø¢Ù†ÛŒ Ø§Ø² Ú©Ø´ + ØªØ§Ø²Ù‡â€ŒØ³Ø§Ø²ÛŒ Ø¯Ø± Ù¾Ø³â€ŒØ²Ù…ÛŒÙ†Ù‡.

function isPrivate(url) {
  return url.pathname.indexOf('/api/') === 0 || url.pathname.indexOf('/uploads/') === 0;
}

function cachePut(req, r) {
  if (r && r.ok) { var cl = r.clone(); caches.open(CACHE).then(function (c) { c.put(req, cl); }); }
}
function cacheMatch(req) { return caches.match(req); }

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method !== 'GET') return;

  if (isPrivate(url)) {
    // Never fabricate a 503 for API/media â€” pass the real network result through.
    // A synthetic offline body made callers show misleading errors.
    e.respondWith(fetch(e.request));
    return;
  }

  if (e.request.mode === 'navigate') {
    // Ø´Ø¨Ú©Ù‡ Ø§ÙˆÙ„Ø› Ø¯Ø± Ù…ÙˆÙÙ‚ÛŒØªØŒ HTML ØªØ§Ø²Ù‡ Ù‡Ù… Ø¯Ø± Ú©Ø´ Ù…ÛŒâ€ŒÙ†Ø´ÛŒÙ†Ø¯ ØªØ§ fallback Ø¢ÛŒÙ†Ø¯Ù‡ Ù‡ÛŒÚ†â€ŒÙˆÙ‚Øª Ú©Ù‡Ù†Ù‡ Ù†Ø¨Ø§Ø´Ø¯.
    e.respondWith(fetch(e.request).then(function (r) {
      cachePut(e.request, r);
      return r;
    }).catch(function () {
      if (url.pathname === '/' || url.pathname === '/index.html') return caches.match('/');
      // /app?room=... ÛŒÚ© Ú©Ù„ÛŒØ¯ Ú©Ø´ Ù…ØªÙØ§ÙˆØª Ø§Ø³Øª â‡’ Ø¨Ø¯ÙˆÙ† ?v Ùˆ search Ù‡Ù… Ø§Ù…ØªØ­Ø§Ù† Ù…ÛŒâ€ŒÚ©Ù†ÛŒÙ…
      return caches.match(e.request).then(function (m) {
        return m || caches.match(e.request, { ignoreSearch: true }).then(function (m2) {
          return m2 || caches.match('/app') || new Response('offline', { status: 503, statusText: 'Offline' });
        });
      });
    }));
    return;
  }

  var isVersioned = url.search.indexOf('?v=') >= 0;

  if (isVersioned) {
    // Ù†Ø³Ø®Ù‡â€ŒØ¯Ø§Ø± = ØºÛŒØ±Ù‚Ø§Ø¨Ù„ ØªØºÛŒÛŒØ± â†’ Ø¨Ø¹Ø¯ Ø§Ø² Ú©Ø´â€ŒØ´Ø¯Ù† Ù‡Ø±Ú¯Ø² Ø¯ÙˆØ¨Ø§Ø±Ù‡ Ø¯Ø§Ù†Ù„ÙˆØ¯ Ù†Ù…ÛŒâ€ŒØ´ÙˆØ¯ (Ù¾Ø±Øªâ€ŒØªØ±ÛŒÙ†Ù Ø§ÛŒÙ†ØªØ±Ù†Øª)
    e.respondWith(cacheMatch(e.request).then(function (m) {
      if (m) return m;
      return fetch(e.request).then(function (r) { cachePut(e.request, r); return r; }).catch(function () {
        return new Response('offline', { status: 503, statusText: 'Offline' });
      });
    }));
    return;
  }

  // Ø¨Ù‚ÛŒÙ‡: stale-while-revalidate â€” Ù¾Ø§Ø³Ø® Ø¢Ù†ÛŒ Ø§Ø² Ú©Ø´ØŒ ØªØ§Ø²Ù‡â€ŒØ³Ø§Ø²ÛŒ Ø¨ÛŒâ€ŒØµØ¯Ø§ Ø¯Ø± Ù¾Ø³â€ŒØ²Ù…ÛŒÙ†Ù‡
  e.respondWith(cacheMatch(e.request).then(function (m) {
    if (m) {
      fetch(e.request).then(function (r) { cachePut(e.request, r); }).catch(function () {});
      return m;
    }
    return fetch(e.request).then(function (r) { cachePut(e.request, r); return r; }).catch(function () {
      if (url.pathname.indexOf('/img/') === 0) return new Response('', { status: 503, statusText: 'Offline' });
      return new Response('offline', { status: 503, statusText: 'Offline' });
    });
  }));
});

