// Stage 21 — bot UX polish fixes (items 1–9):
//   * avatar fallback for bots without a photo (coloured initial disc)
//   * bot profile icons + section padding
//   * authenticated media loading, real size, blur-up and fullscreen
//   * bidi isolation for commands/usernames/links/code
//   * inline/command popup opacity, anchor, RTL columns, toast suppression
//   * inline composer send button
//   * in-app location card (no external tiles without consent/CSP)
//   * Bot API multipart/form-data uploads with attach://
//   * dedicated inline-keyboard screenshots
//
// Run: node --test --test-concurrency=1 tests/stage21-bot-polish.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function blockBetween(src, startToken, endToken) {
  const start = src.indexOf(startToken);
  assert.ok(start >= 0, 'missing block start: ' + startToken);
  const end = endToken ? src.indexOf(endToken, start + startToken.length) : -1;
  return src.slice(start, end > 0 ? end : undefined);
}

/* --------------------------------------------------------------------- */
/* Item 1 — bot avatar fallback (chat list, header, profile sheet)        */
/* --------------------------------------------------------------------- */

test('stage21 item1: bot profile avatar paints a coloured initial disc and falls back on image error', () => {
  const info = read('public/tg/bot-info.js');
  const css = read('public/tg/bot-cards.css');
  const app = read('public/app.js');

  assert.ok(/function avatarGradClass\(/.test(info), 'bot-info has stable gradient hash helper');
  assert.ok(/var hg = 'hg-' \+ \(h % 6\)/.test(info) || /avatarGradClass\(display\)/.test(info), 'hero core receives gradient class');
  assert.ok(info.includes("var core = el('span', 'vx-hero-av-core ' + avatarGradClass(display));"), 'hero core is tagged with hg-N');
  // Initial is always painted under the photo; a broken photo restores it.
  const heroBlock = blockBetween(info, "var core = el('span', 'vx-hero-av-core", 'ring.appendChild(core);');
  const initialIdx = heroBlock.indexOf('core.textContent = initial;');
  const imgIdx = heroBlock.indexOf("img.src = av;");
  assert.ok(initialIdx >= 0 && imgIdx > initialIdx, 'initial is painted before the image');
  assert.ok(/img\.onerror\s*=\s*function\s*\(\)\s*\{[\s\S]*?img\.remove\(\)[\s\S]*?core\.textContent = initial;/.test(heroBlock), 'broken photo removes img and restores initial');

  // Chat list + header use avatarEl, which keeps hg-N on the .av and restores
  // the initial when an image fails.
  assert.ok(app.includes("i.onerror = function(){ if (i.parentNode) i.parentNode.removeChild(i); if (!a.textContent) a.textContent = initial(display); };"), 'avatarEl falls back to initial on image error');
  assert.ok(app.includes("a.classList.add('hg-' + (g % 6));"), 'avatarEl always assigns a gradient bucket');
  assert.ok(app.includes("const av = avatarEl(avSrc ? { avatar: avSrc, displayName: r.title } : { displayName: r.title }, 'md');"), 'chat list bot row uses avatarEl with gradient fallback');
  assert.ok(app.includes("const av = avatarEl(avSrc ? { avatar: avSrc, displayName: roomTitle(state.room) } : { displayName: roomTitle(state.room) }, 'sm');"), 'chat header uses avatarEl with gradient fallback');

  // Bot-specific CSS overrides the generic flat hero disc for day + night.
  const botAv = blockBetween(css, '.vx-botp-ring {', '.vx-botp-short');
  assert.ok(botAv.includes('html[data-theme] body .vx-info-panel.vx-botp .vx-hero-av-core'), 'bot profile core override present');
  assert.ok(botAv.includes('background-image: var(--av-grad-0) !important'), 'default gradient applied');
  for (let i = 1; i <= 5; i++) {
    assert.ok(botAv.includes('.hg-' + i + ' { background-image: var(--av-grad-' + i + ') !important; }'), 'gradient bucket hg-' + i);
  }
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(botAv), 'avatar fix uses theme tokens only');
});

/* --------------------------------------------------------------------- */
/* Item 2 — bot profile topbar pill icons + section label padding         */
/* --------------------------------------------------------------------- */

test('stage21 item2: bot profile renders real SVG icons and keeps labels inside card padding', () => {
  const info = read('public/tg/bot-info.js');
  const css = read('public/tg/bot-cards.css');

  // The old helper shadowed itself and recursed until stack overflow.
  assert.ok(!/function applyIcons\s*\(/.test(info), 'bot-info no longer defines recursive applyIcons');
  assert.ok(!/typeof applyIcons === 'function'/.test(info), 'no self-referential icon check');
  assert.ok(/function renderIcons\(root\)/.test(info), 'renderIcons helper exists');
  assert.ok(/window\.lucide\.createIcons\(root\)/.test(info), 'renderIcons calls the lucide shim with the sheet scope');
  assert.ok(info.includes('renderIcons(sheet);'), 'sheet icons are rendered after build');
  assert.ok(info.includes('renderIcons(topErr);'), 'error-state topbar icons are rendered');
  assert.ok(info.includes('renderIcons(m);'), 'admin bot-edit sheet icons are rendered');

  // Topbar pills carry real icon placeholders + aria-labels.
  const topbar = blockBetween(info, 'function buildTopbar(username, u, isAdmin)', 'window.VXBotInfo');
  assert.ok(topbar.includes("back.appendChild(icon('chevron-right'));"), 'back pill icon');
  assert.ok(topbar.includes("edit.appendChild(icon('pencil'));"), 'admin edit pill icon');
  assert.ok(topbar.includes("more.appendChild(icon('more-horizontal'));"), 'more pill icon');
  assert.ok(topbar.includes("back.setAttribute('aria-label', 'بازگشت')"), 'back label');
  assert.ok(topbar.includes("more.setAttribute('aria-label'"), 'more label');
  assert.ok(topbar.includes('vx-topbar-btn'), 'uses real topbar button class');

  // Section labels get real inner padding and cannot clip at the card edge.
  const cardBlock = blockBetween(css, '.vx-botp-card { padding: 12px 14px; }', '.vx-botp-desc');
  assert.ok(cardBlock.includes('.vx-info-panel.vx-botp .vx-info-scroll .vx-botp-card'), 'bot-specific card selector beats generic zero-padding');
  assert.ok(/\.vx-botp-card\s*\{[\s\S]*?padding:\s*12px 14px !important;/.test(cardBlock), 'card padding restored');
  assert.ok(/\.vx-botp-sec-title\s*\{[\s\S]*?margin:\s*0 0 6px !important;/.test(cardBlock), 'section title margin restored');
  assert.ok(/\.vx-botp-sec-title\s*\{[\s\S]*?white-space:\s*normal !important;/.test(cardBlock), 'section title can wrap instead of clipping');
});

/* --------------------------------------------------------------------- */
/* Item 3 — authenticated photo/album loading, size, blur-up, fullscreen  */
/* --------------------------------------------------------------------- */

test('stage21 item3: photos and albums auto-load with auth, Persian size, blur-up reveal and fullscreen on tap', () => {
  const app = read('public/app.js');
  const css = read('public/style.css');

  // Auth-aware fetch helpers for gated /uploads/*.
  const helpers = blockBetween(app, 'function isUploadUrl(url)', 'function fetchMediaStream(');
  assert.ok(helpers.includes("if (s.indexOf('/uploads/') === 0) return true;"), 'relative upload URLs are recognised');
  assert.ok(helpers.includes('u.origin === location.origin'), 'same-origin check');
  assert.ok(helpers.includes("headers.Authorization = 'Bearer ' + tok;"), 'Bearer token attached to upload requests');
  assert.ok(helpers.includes("credentials: 'same-origin'"), 'cookie session still sent');
  assert.ok(/function mediaCleanType\(/.test(helpers), 'content-type cleanup exists');
  assert.ok(/function mediaBlobWithType\(/.test(helpers), 'blob content-type repair exists');
  assert.ok(/function isUploadUrl\(/.test(app) && /function mediaFetch\(/.test(app) && /function mediaBlobWithType\(/.test(app), 'helpers are top-level');

  // Download stream uses auth + preserves type.
  const stream = blockBetween(app, 'function fetchMediaStream(', 'function attachImageTransfer(');
  assert.ok(stream.includes('mediaFetch(url, { signal: ctl.signal })'), 'fetchMediaStream is authenticated');
  assert.ok(stream.includes('new Blob(chunks, { type: ctype })'), 'stream preserves server Content-Type');

  // IDB warm-up and video streaming use the same authenticated fetch.
  const idbPut = blockBetween(app, 'async function vxIdbPutFromUrl(', 'function vxIdbGet(');
  assert.ok(idbPut.includes('await mediaFetch(url, { cache: \'force-cache\' })'), 'IDB warm-up is authenticated');
  assert.ok(idbPut.includes('mediaBlobWithType(await res.blob(), url)'), 'IDB warm-up repairs mime');
  const videoBlock = blockBetween(app, 'function attachVideoTransfer(', 'function dlErr(');
  assert.ok(videoBlock.includes('mediaFetch(src, { signal: st.ctl.signal })'), 'video streaming is authenticated');
  assert.ok(videoBlock.includes('mediaBlobWithType(new Blob(st.chunks, { type: ct }), src)'), 'video blob keeps type');

  // Photo bubble: auto loads lazily, shows Persian size, blur-up, tap opens viewer.
  const photo = blockBetween(app, 'function attachImageTransfer(', 'function attachVideoTransfer(');
  assert.ok(!photo.includes('showManual'), 'no manual download overlay for photos');
  assert.ok(!photo.includes('dl-manual'), 'no dl-manual button for photos');
  assert.ok(photo.includes('dlLazy(holder, () => { if (!done) begin(); });'), 'photo begins downloading when near viewport');
  assert.ok(photo.includes("sizeEl.className = 'dl-size media-size';"), 'size badge appended to media');
  assert.ok(photo.includes('sizeEl.textContent = fmtBytes(sz);'), 'size badge uses Persian formatter');
  assert.ok(photo.includes("sizeEl.setAttribute('dir', 'rtl');"), 'size badge is RTL');
  assert.ok(photo.includes("sizeEl.setAttribute('aria-label', 'حجم فایل ' + fmtBytes(sz));"), 'size badge is labelled');
  assert.ok(photo.includes("ov.setAttribute('role', 'button')") && photo.includes("ov.setAttribute('tabindex', '0')"), 'blur placeholder is tappable + keyboard accessible');
  assert.ok(photo.includes('ov.onclick = openFromOverlay;') && photo.includes('ov.onkeydown = openFromOverlay;'), 'placeholder opens fullscreen viewer on tap/Enter');
  assert.ok(photo.includes('im.onclick = openView;'), 'loaded photo opens fullscreen viewer on tap');
  assert.ok(photo.includes("openViewer(src, 'image', src)"), 'viewer receives the original upload URL');
  assert.ok(photo.includes("im.classList.add('vx-blur-up');"), 'blur-up class applied before decode');
  assert.ok(photo.includes("im.classList.remove('vx-blur-up')"), 'blur-up removed after load');
  assert.ok(photo.includes("holder.classList.add('dl-ready');"), 'ready state marked after reveal');
  assert.ok(photo.includes('vxIdbGet(src).then'), 'IDB cache consulted before network');
  assert.ok(photo.includes('memCacheSet(src, burl, typed);'), 'fetched blob cached in memory + IDB');
  assert.ok(photo.includes('mediaBlobWithType(blb, src)'), 'blob type repaired before object URL');

  // Album items pass sizes and no longer override the loader click handler.
  const album = blockBetween(app, 'function albumEl(m)', 'function fileEl(m)');
  assert.ok(album.includes('attachImageTransfer(item, im, url, { size: Number(item.dataset.size || 0) })'), 'album item passes its real size');
  const albumPhotoBranch = album.slice(album.indexOf('attachImageTransfer(item, im, url, { size:'), album.indexOf('d.appendChild(item);'));
  assert.ok(!albumPhotoBranch.includes('im.onclick'), 'album photo branch no longer replaces attachImageTransfer onclick');
  assert.ok(!album.includes('warmMedia(url)'), 'album does not double-download via warmMedia');

  // Fullscreen viewer resolves upload URLs through authenticated fetch on cache miss.
  const viewer = blockBetween(app, 'function mediaSrcFor(u)', 'let loadSeq = 0;');
  assert.ok(viewer.includes('isUploadUrl(u)'), 'viewer recognises absolute upload URLs');
  assert.ok(viewer.includes('mediaFetch(u)'), 'viewer fetches with auth on cache miss');
  assert.ok(viewer.includes('memCacheSet(u, burl, typed)'), 'viewer caches decoded blob for neighbours');

  // Persian size formatting.
  const fmtSrc = blockBetween(app, 'const FA_DIGITS', 'function fetchMediaStream(');
  const fmtBytes = new Function(fmtSrc + '; return fmtBytes;')();
  assert.strictEqual(fmtBytes(128 * 1024), '۱۲۸ کیلوبایت', '128 KB reads ۱۲۸ کیلوبایت');
  assert.strictEqual(fmtBytes(2.5 * 1024 * 1024), '۲٫۵ مگابایت'.replace('٫', '.'), '2.5 MB uses Persian digits');
  assert.strictEqual(fmtBytes(0), '', 'no size -> empty');

  // Blur-up + badge CSS uses theme tokens and respects reduced motion.
  const mediaCss = blockBetween(css, '/* ---- Blur-up photos + size badge (stage 21 item 3) ---- */', undefined);
  assert.ok(mediaCss.includes('.vx-photo img.vx-blur-up'), 'blur-up CSS present');
  assert.ok(mediaCss.includes('transition: filter .32s var(--ease)'), 'transition enabled');
  assert.ok(mediaCss.includes('pointer-events: none'), 'size badge does not swallow taps');
  assert.ok(mediaCss.includes('@media (prefers-reduced-motion: reduce)'), 'reduced motion honoured');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(mediaCss), 'new CSS is token-only');
});
