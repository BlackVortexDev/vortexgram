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
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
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

/* --------------------------------------------------------------------- */
/* Item 4 — bidi isolation for commands, usernames, links and code       */
/* --------------------------------------------------------------------- */

test('stage21 item4: commands, usernames, links and code are bidi-isolated in bubbles, composer and palette', () => {
  const app = read('public/app.js');
  const fmt = read('public/tg/bot-format.js');
  const inline = read('public/tg/bot-inline-mode.js');
  const html = read('public/index.html');
  const css = read('public/style.css');
  const botCss = read('public/tg/bot-cards.css');
  const sanitize = require('../public/sanitize.js');

  // app.js formatText isolates tokens in normal user bubbles.
  assert.ok(/function bidiIsolateText\(/.test(app), 'bidi text helper exists');
  assert.ok(/function bidiIsolateHtml\(/.test(app), 'bidi html helper exists');
  const format = blockBetween(app, 'function formatText(t)', 'window.copyCodeBlock');
  assert.ok(format.includes('return bidiIsolateHtml(html);'), 'formatText isolates rendered bubble HTML');
  const bidiSrc = blockBetween(app, '/* Stage 21 item 4:', '/* MARKDOWN TEXT FORMATTING');
  const bidi = new Function(bidiSrc + '\nreturn { bidiIsolateText, bidiIsolateHtml };')();
  const out = bidi.bidiIsolateHtml(sanitize.formatText('سلام /start @demo_bot https://example.com/a?b=1 و `npm test`'));
  assert.ok(out.includes('<bdi dir="ltr" class="vx-bidi">/start</bdi>'), 'command isolated LTR');
  assert.ok(out.includes('<bdi dir="ltr" class="vx-bidi vx-bidi-mention">@demo_bot</bdi>'), 'username isolated LTR');
  assert.ok(out.includes('<bdi dir="ltr" class="vx-bidi">https://example.com/a?b=1</bdi>'), 'URL isolated LTR');
  assert.ok(out.includes('<code dir="ltr"><bdi dir="ltr">npm test</bdi></code>'), 'inline code isolated LTR');
  const linked = bidi.bidiIsolateHtml(sanitize.formatText('[Example](https://example.com/x)'));
  assert.ok(/<a\b[^>]*><bdi dir="auto">Example<\/bdi><\/a>/.test(linked), 'link label isolated with bdi dir=auto');
  assert.ok(!bidi.bidiIsolateText('a/b').includes('<bdi'), 'slash inside words is not treated as a command');
  const block = bidi.bidiIsolateHtml('<div class="code-block"><code>const x = 1;</code></div>');
  assert.ok(block.includes('<code dir="ltr"><bdi dir="ltr">const x = 1;</bdi></code>'), 'code blocks stay LTR isolated');
  assert.ok(block.includes('<div class="code-block">'), 'surrounding markup preserved');

  // VXBotFormat DOM renderer isolates tokens without markup strings.
  assert.ok(fmt.includes('function appendIsolatedText('), 'DOM token isolator exists');
  assert.ok(fmt.includes("bdi.setAttribute('dir', 'ltr');"), 'tokens get dir=ltr');
  assert.ok(fmt.includes("linkBdi.setAttribute('dir', 'auto')"), 'link labels get bdi dir=auto');
  assert.ok(fmt.includes("codeBdi.setAttribute('dir', 'ltr')"), 'inline code gets bdi dir=ltr');
  assert.ok(fmt.includes("preBdi.setAttribute('dir', 'ltr')"), 'code blocks get bdi dir=ltr');
  assert.ok(fmt.includes('function plain(') && fmt.includes('plain: plain'), 'plain DOM renderer exported');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(fmt.replace(/\/\*[\s\S]*?\*\//g, '')), 'bot-format remains DOM-only');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(inline.replace(/\/\*[\s\S]*?\*\//g, '')), 'inline popup remains DOM-only');
  assert.ok(inline.includes('function appendBidiText(') && inline.includes("bdi.setAttribute('dir', 'ltr')"), 'inline rows isolate tokens');

  // Plain captions use the DOM isolator too.
  const cap = blockBetween(app, 'function _renderCaptionNode(el, m)', 'function _captionAbove');
  assert.ok(cap.includes('window.VXBotFormat.plain(el, txt)'), 'plain captions isolate tokens');

  // Composer textarea uses auto base direction + plaintext bidi algorithm.
  assert.ok(/<textarea id="composer-input"[^>]*\bdir="auto"/.test(html), 'composer textarea dir=auto');
  assert.ok(/\.composer textarea\{[^}]*unicode-bidi:plaintext/.test(css), 'composer textarea uses plaintext bidi');

  // Command palette + mention popover rows isolate tokens.
  const cmdPop = blockBetween(app, 'function renderCommandPop(entries, isGroup)', 'function insertCommand(');
  assert.ok(cmdPop.includes('<bdi dir="ltr">/${esc(e.name)}</bdi>'), 'command token isolated');
  assert.ok(cmdPop.includes('<bdi dir="auto">${esc(e.desc)}</bdi>'), 'description isolated');
  assert.ok(cmdPop.includes('<bdi dir="ltr">@${esc(e.username)}</bdi>'), 'group bot username isolated');
  const mentionPop = blockBetween(app, 'function renderMentionPop(users)', 'function hideMentionPop(');
  assert.ok(mentionPop.includes('<bdi dir="ltr">@${esc(u.username)}</bdi>'), 'mention username isolated');

  // CSS isolation rules live after the phase 3 marker and stay literal-free.
  const phase3Start = botCss.indexOf('Stage 20 phase 3');
  assert.ok(phase3Start > 0, 'phase 3 marker present');
  const tail = botCss.slice(phase3Start);
  assert.ok(tail.includes('.vxf-bidi, .vx-bidi { unicode-bidi: isolate; }'), 'isolation CSS present');
  assert.ok(tail.includes('.vxf-bidi[dir="ltr"]'), 'LTR direction CSS present');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(tail), 'CSS after phase 3 marker remains token-only');
});

/* --------------------------------------------------------------------- */
/* Item 5 — popup/palette polish, anchoring, RTL order, toast exclusion   */
/* --------------------------------------------------------------------- */

test('stage21 item5: inline popup and command palette are opaque, anchored, RTL-ordered and exclude toasts', () => {
  const botCss = read('public/tg/bot-cards.css');
  const app = read('public/app.js');
  const inline = read('public/tg/bot-inline-mode.js');
  const design = read('public/design-system.css');

  const mentionBlock = blockBetween(botCss, 'html[data-theme] .composer .composer-field #mention-pop {', '#mention-pop .vx-cmd-item {');
  assert.ok(mentionBlock.includes('background: color-mix(in srgb, var(--tg-surface) 95%, transparent);'), 'palette uses near-opaque surface');
  assert.ok(mentionBlock.includes('backdrop-filter: blur(30px) saturate(190%);'), 'palette strong backdrop-filter');
  assert.ok(mentionBlock.includes('-webkit-backdrop-filter: blur(30px) saturate(190%);'), 'palette prefixed backdrop-filter');
  assert.ok(mentionBlock.includes('box-shadow: var(--tg-glass-shadow), 0 18px 44px var(--tg-shadow);'), 'palette shadow');
  assert.ok(mentionBlock.includes('max-height: min(48vh, 340px);') && mentionBlock.includes('overflow-y: auto;') && mentionBlock.includes('overscroll-behavior: contain;'), 'palette max-height + internal scroll');
  assert.ok(mentionBlock.includes('position: absolute !important;') && mentionBlock.includes('bottom: calc(100% + 14px) !important;'), 'palette anchored above composer field');
  assert.ok(mentionBlock.includes('direction: rtl;'), 'palette RTL direction');

  const inlineBlock = blockBetween(botCss, 'html[data-theme] .composer .composer-field #inline-pop,', '.inline-head {');
  assert.ok(inlineBlock.includes('background: color-mix(in srgb, var(--tg-surface) 95%, transparent);'), 'inline popup near-opaque surface');
  assert.ok(inlineBlock.includes('backdrop-filter: blur(30px) saturate(190%);'), 'inline popup strong backdrop-filter');
  assert.ok(inlineBlock.includes('box-shadow: var(--tg-glass-shadow), 0 18px 44px var(--tg-shadow);'), 'inline popup shadow');
  assert.ok(inlineBlock.includes('max-height: min(50vh, 340px);'), 'inline popup max-height');
  assert.ok(inlineBlock.includes('position: absolute;') && inlineBlock.includes('bottom: calc(100% + 14px);'), 'inline popup anchored above composer field');
  assert.ok(inlineBlock.includes('direction: rtl;'), 'inline popup RTL direction');
  const inlineList = blockBetween(botCss, '.inline-list {', '.inline-item {');
  assert.ok(inlineList.includes('overflow-y: auto;') && inlineList.includes('min-height: 0;'), 'inline list scrolls inside popup');

  // Explicit RTL column order: icon right, text middle, description left.
  const orderBlock = blockBetween(botCss, '/* RTL column order:', '#mention-pop .vx-cmd-av {');
  assert.ok(orderBlock.includes('#mention-pop .mention-item { direction: rtl; flex-wrap: nowrap; }'), 'palette rows explicit RTL');
  assert.ok(orderBlock.includes('#mention-pop .mention-item > .mention-av { order: 1; flex: none; }'), 'icon column first (right in RTL)');
  assert.ok(orderBlock.includes('#mention-pop .mention-item > .mention-name { order: 2; }'), 'text column middle');
  assert.ok(orderBlock.includes('#mention-pop .mention-item > .mention-sub { order: 3; }'), 'description column left');
  const cmdRows = blockBetween(app, 'function renderCommandPop(entries, isGroup)', 'function insertCommand(');
  assert.ok(cmdRows.indexOf('vx-cmd-av') < cmdRows.indexOf('mention-name'), 'DOM: icon before text');
  assert.ok(cmdRows.indexOf('mention-name') < cmdRows.indexOf('mention-sub'), 'DOM: text before description');
  const inlineItemBlock = blockBetween(botCss, '.inline-item {', '.inline-thumb {');
  assert.ok(inlineItemBlock.includes('direction: rtl;'), 'inline item RTL');
  assert.ok(/\.inline-thumb\s*\{[^}]*order:\s*1;/.test(botCss), 'inline thumb right');
  assert.ok(/\.inline-info\s*\{[^}]*order:\s*2;/.test(botCss), 'inline info next');

  // Toasts never co-display with either popup; queued calls flush on close.
  assert.ok(app.includes('function _botPopupOpen()') && app.includes('function syncBotPopupToastState()'), 'popup/toast coordination helpers');
  assert.ok(app.includes("document.body.classList.toggle('vx-bot-pop-open', open)"), 'body class tracks popup state');
  assert.ok(app.includes('if (_botPopupOpen()) {') && app.includes('_toastQueue.push(entry);'), 'toasts queue while popup open');
  const autocomplete = blockBetween(app, 'async function handleMentionAutocomplete()', 'function renderMentionPop(users)');
  assert.ok((autocomplete.match(/syncBotPopupToastState\(\);/g) || []).length >= 2, 'both palette branches sync toast state');
  const hidePop = blockBetween(app, 'function hideMentionPop()', 'function insertMention(');
  assert.ok(hidePop.includes('syncBotPopupToastState();'), 'closing palette flushes toasts');
  assert.ok(inline.includes('function syncToastState()') && inline.includes('window.syncBotPopupToastState()'), 'inline popup syncs toast state');
  assert.ok((inline.match(/syncToastState\(\);/g) || []).length >= 2, 'inline show/hide sync toasts');
  assert.ok(botCss.includes('html[data-theme] body.vx-bot-pop-open #toast { visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }'), 'CSS hides toasts while popup open');
  const zToast = Number((design.match(/--z-toast:\s*(\d+)/) || [])[1]);
  assert.ok(zToast >= 1300 && zToast > 71, 'toasts stack above popups');
  const phase3Tail = botCss.slice(botCss.indexOf('Stage 20 phase 3'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(phase3Tail), 'phase 3+ CSS remains literal-free');
});

/* --------------------------------------------------------------------- */
/* Item 6 ? inline-mode composer send button                              */
/* --------------------------------------------------------------------- */

test('stage21 item6: inline-mode composer send button is a crisp accent disc with a readable arrow', () => {
  const botCss = read('public/tg/bot-cards.css');
  const inline = read('public/tg/bot-inline-mode.js');
  assert.ok(inline.includes("comp.classList.add('vx-inline-open')"), 'inline popup adds composer state class');
  assert.ok(inline.includes("comp.classList.remove('vx-inline-open')"), 'closing popup removes composer state class');
  const block = blockBetween(botCss, '/* Stage 21 item 6:', '');
  assert.ok(block.includes('#composer.vx-inline-open .composer-actions .send-btn'), 'inline selector targets send button');
  assert.ok(block.includes('background: var(--tg-accent) !important;'), 'send button uses theme accent');
  assert.ok(block.includes('background-image: none !important;'), 'send button drops pale bubble gradient');
  assert.ok(block.includes('color: var(--tg-accent-text) !important;'), 'send button foreground uses accent contrast token');
  assert.ok(block.includes('opacity: 1 !important;'), 'send button is fully opaque');
  assert.ok(block.includes('stroke: currentColor !important;'), 'arrow icon inherits contrast colour');
  assert.ok(block.includes('#composer.has-text .composer-actions .send-btn'), 'regular has-text composer matches');
  const tail = botCss.slice(botCss.indexOf('Stage 20 phase 3'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(tail), 'phase 3+ CSS remains literal-free');
});

/* --------------------------------------------------------------------- */
/* Item 7 ? in-app location card without external tiles                   */
/* --------------------------------------------------------------------- */

test('stage21 item7: location card is a static in-app preview with coordinates and a safe map link', () => {
  const map = read('public/map-picker.js');
  const css = read('public/style.css');
  const server = read('server.js');

  const card = blockBetween(map, 'function buildStaticLocPreview(stage)', 'window.VXMapOpenPicker');
  assert.ok(card.includes('vxloc-map vxloc-static'), 'card uses static in-app preview class');
  assert.ok(card.includes('buildStaticLocPreview(stage)'), 'card builds static svg preview');
  assert.ok(!card.includes('new VXMap('), 'location card never instantiates a tile map');
  assert.ok(!/tile\.openstreetmap|el\.src\s*=/.test(card), 'location card performs no tile requests');
  assert.ok(card.includes('<small class="vxloc-coord" dir="ltr">'), 'coordinates shown in LTR isolated small');
  assert.ok(card.includes('\u0628\u0627\u0632 \u06a9\u0631\u062f\u0646 \u062f\u0631 \u0646\u0642\u0634\u0647'), 'safe open-in-maps link text');
  assert.ok(card.includes('target="_blank" rel="noopener noreferrer nofollow"'), 'external link opens safely');
  assert.ok(card.includes('var safeHref = googleViewUrl(lat, lng, label);'), 'link URL built from validated numeric coords');
  assert.ok(card.includes("stage.setAttribute('role', 'button')") && card.includes("stage.setAttribute('tabindex', '0')"), 'static preview is keyboard accessible');
  assert.ok(!/data-a="neshan"|data-a="google"/.test(card), 'no direct app deep links from the card buttons');

  // External tile policy: consent + server CSP gate, default off.
  assert.ok(map.includes("var TILE_CONSENT_KEY = 'vx_map_tiles_consent';"), 'tile consent key');
  assert.ok(map.includes('tilesAllowed: !!(d && d.tilesAllowed)'), 'config records server tile allowance');
  const tilesOn = blockBetween(map, 'VXMap.prototype._tilesOn', 'VXMap.prototype._ensureCfg');
  assert.ok(tilesOn.includes('if (!CFG || !CFG.tilesAllowed) return false;') && tilesOn.includes('return hasTileConsent();'), 'tiles need both server allowance and local consent');
  const renderIdx = map.indexOf('VXMap.prototype._render = function');
  const renderStart = map.slice(renderIdx, map.indexOf('var cfg = this.custom || TILE_STYLES', renderIdx));
  assert.ok(renderStart.includes('if (!this._tilesOn())') && renderStart.includes("this.el.classList.add('vxmap-static')") && renderStart.includes('return;'), 'render short-circuits to static before tile loop');
  assert.ok(server.includes("tilesAllowed: process.env.VX_MAP_TILES_ALLOWED === '1',"), 'server disables external tiles by default');
  assert.ok(server.includes('tileConsentRequired: true,'), 'server flags consent requirement');
  const cspLine = (server.match(/res\.setHeader\('Content-Security-Policy',[^\n]+/) || [''])[0];
  assert.ok(cspLine.includes("img-src 'self' data: blob: https:"), 'CSP img-src unchanged / single-line');
  assert.ok(map.includes('window.VXMapHasTileConsent') && map.includes('window.VXMapSetTileConsent'), 'consent helpers exported');

  // Static preview styling uses theme tokens, 40px targets and focus rings.
  assert.ok(/\.vxloc-bg\{[^}]*width:100%/.test(css), 'static svg fills preview');
  assert.ok(/\.vxloc-bg-base\{fill:var\(--map-bg\);\}/.test(css), 'static base uses token');
  assert.ok(/\.vxloc-blk\{fill:var\(--surface-container-high\);\}/.test(css), 'static blocks use token');
  assert.ok(/\.vxloc-pin\{[^}]*left:50%/.test(css), 'pin centred on preview');
  assert.ok(/\.vxloc-b\{[^}]*min-height:40px/.test(css), 'link/button targets >= 40px');
  assert.ok(css.includes('.vxloc-static:focus-visible') && css.includes('.vxloc-b:focus-visible'), 'focus-visible styles');
});

/* --------------------------------------------------------------------- */
/* Item 8 — Bot API multipart/form-data uploads                           */
/* --------------------------------------------------------------------- */

test('stage21 item8: facade parses multipart after auth, caps sizes, sniffs bytes and stores safely', () => {
  const src = read('server/bot-phase3-routes.js');
  const doc = read('docs/BOT_API_COMPATIBILITY.md');
  const pkg = JSON.parse(read('package.json'));

  assert.ok(src.includes("const multer = require('multer');"), 'multer used');
  assert.ok(src.includes('facadeUpload = multer({') && src.includes('storage: multer.memoryStorage()'), 'multipart parsed in memory');
  assert.ok(src.includes('const FACADE_UPLOAD_MAX_BYTES = 20 * MB;') && src.includes('const FACADE_UPLOAD_MAX_TOTAL_BYTES = 40 * MB;'), 'multipart hard size caps');
  assert.ok(src.includes("const UPLOAD_REF_PREFIX = 'vxupload:';") && src.includes('PENDING_UPLOAD_TTL_MS = 60 * 1000'), 'short-lived upload refs');
  assert.ok(src.includes('if (rec.bot !== botUsername) return null;'), 'upload refs are bot-bound');
  assert.ok(src.includes("if (raw.startsWith(UPLOAD_REF_PREFIX))"), 'native media ingest accepts internal upload refs');
  assert.ok(src.includes('const sniffed = sniffBytes(buf);') && src.includes('!spec.families.includes(resolved.family)'), 'magic-byte sniffing enforces media family');
  assert.ok(src.includes("const filename = 'bot-' + Date.now() + '-' + crypto.randomBytes(12).toString('hex') + ext;"), 'server-generated storage filename');
  assert.ok(src.includes("const ct = String(req.headers['content-type'] || '').toLowerCase();") && src.includes("ct.startsWith('multipart/form-data')"), 'multipart parsed in facade handler after auth');
  assert.ok(src.includes('const uploadPrep = applyMultipartUploads(method, payload, req.files, bot.username);'), 'facade maps uploaded files to payload');
  assert.ok(src.includes("if (method === 'sendMediaGroup')") && src.includes("mediaStr.startsWith('attach://')"), 'sendMediaGroup resolves attach:// references');
  assert.ok(src.includes('facadeUrlencoded = require(\'express\').urlencoded('), 'form-urlencoded bodies accepted');

  // Compatibility doc reflects real multipart support and removes the old denial.
  assert.ok(doc.includes('multipart/form-data') && doc.includes('attach://<field_name>'), 'compat doc documents multipart + attach://');
  assert.ok(!doc.includes('Uploading media by multipart `file_id` / `attach://`'), 'old not-supported bullet removed');
  assert.ok(doc.includes('grammY') && doc.includes('python-telegram-bot'), 'compat doc names real libraries');

  assert.ok(pkg.devDependencies && pkg.devDependencies.grammy, 'grammY present for real-library test');
});

const MP_PEPPER = 'test-pepper-value-that-is-at-least-32-chars-long-zzzz';
const MP_PORT = 42151;
const MP_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const MP_PDF = Buffer.from('%PDF-1.4\n% multipart test\n', 'latin1');
const MP_OGG = Buffer.concat([Buffer.from('OggS\x00\x02', 'latin1'), Buffer.alloc(24)]);
const MP_MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42', 'latin1'), Buffer.alloc(8)]);
const MP_MP3 = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'latin1'), Buffer.alloc(16)]);

function mpLegacyHash(pw, salt) {
  return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex');
}

function mpSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function mpSeedDb(dir) {
  const db = {
    users: [{ username: 'alice', uid: 101, displayName: 'Alice', salt: 'aa', passHash: mpLegacyHash('alicepw', 'aa'), phone: '09120000001' }],
    groups: [], messages: {}, pinned: {}, scheduled: [], renameRequests: [],
    messageDeletions: [], botApiKeys: [],
    sessions: { tokenAlice: { username: 'alice', exp: Date.now() + 3600000 } },
  };
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, JSON.stringify(db));
  return file;
}

function mpStartServer(env) {
  return spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env, DATABASE_URL: '', NODE_ENV: 'development', GROQ_API_KEYS_STR: '',
      BOT_KEY_PEPPER: MP_PEPPER, BOT_PEPPER_FILE: path.join(os.tmpdir(), 'vx-stage21-mp-pepper'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function mpWaitForBanner(child, port) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server boot timeout')), 20000);
    let acc = '';
    child.stdout.on('data', (d) => {
      acc += d.toString();
      if (acc.includes('vortexgram on http://localhost:' + port)) { clearTimeout(to); resolve(); }
    });
    child.stderr.on('data', (d) => { acc += d.toString(); });
    child.on('exit', (c) => reject(new Error('server exited early ' + c + '\n' + acc)));
    child.on('error', (e) => reject(e));
  });
}

function mpReadDb(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

async function mpWaitDb(file, pred, timeout = 6000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout) {
    try {
      last = mpReadDb(file);
      if (!pred || pred(last)) return last;
    } catch (e) { /* mid-write */ }
    await mpSleep(40);
  }
  throw new Error('mp waitDb timeout');
}

function mpCleanupUploads(dbFile) {
  try {
    const db = mpReadDb(dbFile);
    const urls = [];
    for (const list of Object.values(db.messages || {})) {
      for (const m of (Array.isArray(list) ? list : [])) {
        if (m && typeof m.url === 'string') urls.push(m.url);
        if (m && Array.isArray(m.album)) urls.push(...m.album);
      }
    }
    for (const u of urls) {
      const m = /\/uploads\/(bot-[A-Za-z0-9._-]+)$/.exec(String(u));
      if (m) { try { fs.unlinkSync(path.join(ROOT, 'public', 'uploads', path.basename(m[1]))); } catch (e) {} }
    }
  } catch (e) { /* best effort */ }
}

test('stage21 item8 API: grammY and raw multipart uploads actually send photo/document/voice/video/audio/album', async () => {
  const { Bot, InputFile } = require('grammy');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-stage21-mp-'));
  const dbFile = mpSeedDb(tmp);
  const child = mpStartServer({ DB_FILE: dbFile, PORT: String(MP_PORT) });
  try {
    await mpWaitForBanner(child, MP_PORT);
    const base = 'http://127.0.0.1:' + MP_PORT;
    const createdRes = await fetch(base + '/api/bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tokenAlice' },
      body: JSON.stringify({ username: 'mp_bot', displayName: 'MP Bot', bio: 'x', commands: [{ name: '/start', description: 'start' }] }),
    });
    assert.strictEqual(createdRes.status, 201);
    const created = await createdRes.json();
    const key = created.apiKey;
    assert.ok(key && key.startsWith('vxk_'));
    const room = 'dm:alice|mp_bot';
    const bot = new Bot(key, { client: { apiRoot: base, timeoutSeconds: 15 } });
    const safePattern = /^\/uploads\/bot-\d+-[a-f0-9]{24}\.[a-z0-9]+$/;

    // Real grammY client with InputFile -> multipart/form-data.
    let sent = await bot.api.sendPhoto(room, new InputFile(MP_PNG, 'photo.png'), { caption: 'multipart photo' });
    assert.ok(sent.message_id > 0 && sent.file_id, 'grammY sendPhoto result');
    let db = await mpWaitDb(dbFile, (d) => (d.messages[room] || []).some((m) => m.content === 'multipart photo'));
    let msg = db.messages[room].find((m) => m.content === 'multipart photo');
    assert.strictEqual(msg.kind, 'image');
    assert.strictEqual(msg.mime, 'image/png');
    assert.strictEqual(msg.size, MP_PNG.length);
    assert.match(msg.url, safePattern, 'server-generated safe filename');
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'uploads', path.basename(msg.url))), 'uploaded bytes stored under uploads');
    assert.ok(!fs.existsSync(path.join(ROOT, 'public', 'uploads', 'photo.png')), 'client filename never used as storage path');

    await mpSleep(1050);
    sent = await bot.api.sendDocument(room, new InputFile(MP_PDF, 'secret.pdf'), { caption: 'multipart doc' });
    assert.ok(sent.message_id > 0, 'grammY sendDocument result');
    db = await mpWaitDb(dbFile, (d) => (d.messages[room] || []).some((m) => m.content === 'multipart doc'));
    msg = db.messages[room].find((m) => m.content === 'multipart doc');
    assert.strictEqual(msg.kind, 'file');
    assert.strictEqual(msg.mime, 'application/pdf');
    assert.strictEqual(msg.size, MP_PDF.length);
    assert.match(msg.url, safePattern);
    assert.ok(!fs.existsSync(path.join(ROOT, 'public', 'uploads', 'secret.pdf')), 'client document filename never used as storage path');

    await mpSleep(1050);
    sent = await bot.api.sendVoice(room, new InputFile(MP_OGG, 'voice.ogg'));
    assert.ok(sent.message_id > 0, 'grammY sendVoice result');
    db = await mpWaitDb(dbFile, (d) => (d.messages[room] || []).some((m) => m.kind === 'voice'));
    msg = db.messages[room].find((m) => m.kind === 'voice');
    assert.strictEqual(msg.mime, 'audio/ogg');
    assert.strictEqual(msg.size, MP_OGG.length);

    await mpSleep(1050);
    sent = await bot.api.sendVideo(room, new InputFile(MP_MP4, 'clip.mp4'));
    assert.ok(sent.message_id > 0, 'grammY sendVideo result');
    db = await mpWaitDb(dbFile, (d) => (d.messages[room] || []).some((m) => m.kind === 'video'));
    msg = db.messages[room].find((m) => m.kind === 'video');
    assert.strictEqual(msg.mime, 'video/mp4');

    await mpSleep(1050);
    sent = await bot.api.sendAudio(room, new InputFile(MP_MP3, 'tune.mp3'));
    assert.ok(sent.message_id > 0, 'grammY sendAudio result');
    db = await mpWaitDb(dbFile, (d) => (d.messages[room] || []).some((m) => m.kind === 'audio'));
    msg = db.messages[room].find((m) => m.kind === 'audio');
    assert.strictEqual(msg.mime, 'audio/mpeg');

    // sendMediaGroup with real InputFiles (grammY emits attach:// references).
    await mpSleep(1050);
    const albumRes = await bot.api.sendMediaGroup(room, [
      { type: 'photo', media: new InputFile(MP_PNG, 'a.png') },
      { type: 'photo', media: new InputFile(MP_PNG, 'b.png') },
    ]);
    assert.ok(Array.isArray(albumRes) && albumRes.length === 1 && albumRes[0].message_id > 0, 'grammY sendMediaGroup result');
    db = await mpWaitDb(dbFile, (d) => (d.messages[room] || []).some((m) => m.kind === 'album'));
    msg = db.messages[room].find((m) => m.kind === 'album');
    assert.strictEqual(msg.album.length, 2);
    for (const u of msg.album) assert.match(u, safePattern);
    assert.deepStrictEqual(msg.sizes, [MP_PNG.length, MP_PNG.length]);

    // Raw multipart: attach://<custom_field> resolution.
    await mpSleep(1050);
    const attachFd = new FormData();
    attachFd.append('chat_id', room);
    attachFd.append('caption', 'attach raw');
    attachFd.append('media', JSON.stringify([
      { type: 'photo', media: 'attach://my_photo_field' },
      { type: 'photo', media: 'attach://second_photo' },
    ]));
    attachFd.append('my_photo_field', new Blob([MP_PNG], { type: 'image/png' }), '../../evil.png');
    attachFd.append('second_photo', new Blob([MP_PNG], { type: 'image/png' }), 'y.png');
    let r = await fetch(base + '/bot' + key + '/sendMediaGroup', { method: 'POST', body: attachFd });
    let j = await r.json();
    assert.strictEqual(r.status, 200, JSON.stringify(j));
    assert.ok(j.ok && Array.isArray(j.result) && j.result.length === 1, 'attach:// sendMediaGroup succeeded');
    db = await mpWaitDb(dbFile, (d) => (d.messages[room] || []).some((m) => m.content === 'attach raw'));
    msg = db.messages[room].find((m) => m.content === 'attach raw');
    assert.strictEqual(msg.album.length, 2);
    for (const u of msg.album) assert.match(u, safePattern, 'traversal filename ignored, safe path generated');
    assert.ok(!msg.album.some((u) => String(u).includes('..') || String(u).includes('evil')), 'no traversal path in stored urls');
    assert.ok(!fs.existsSync(path.join(ROOT, 'public', 'uploads', 'evil.png')) && !fs.existsSync(path.join(ROOT, 'public', 'evil.png')), 'no traversal filename written');

    // Magic-byte mismatch: text bytes declared as image/png must be rejected.
    await mpSleep(1050);
    const badFd = new FormData();
    badFd.append('chat_id', room);
    badFd.append('photo', new Blob([Buffer.from('not an image at all')], { type: 'image/png' }), 'fake.png');
    r = await fetch(base + '/bot' + key + '/sendPhoto', { method: 'POST', body: badFd });
    j = await r.json();
    assert.strictEqual(r.status, 400, JSON.stringify(j));
    assert.strictEqual(j.ok, false);
    assert.strictEqual(j.error_code, 400);
    assert.ok(!(mpReadDb(dbFile).messages[room] || []).some((m) => m.name === 'fake.png'), 'rejected bytes never stored');

    // Missing attach:// target returns a Telegram-style 400.
    await mpSleep(1050);
    const missFd = new FormData();
    missFd.append('chat_id', room);
    missFd.append('media', JSON.stringify([
      { type: 'photo', media: 'attach://missing_1' },
      { type: 'photo', media: 'attach://missing_2' },
    ]));
    r = await fetch(base + '/bot' + key + '/sendMediaGroup', { method: 'POST', body: missFd });
    j = await r.json();
    assert.strictEqual(r.status, 400, JSON.stringify(j));
    assert.ok(j.description && j.description.includes('missing_1'), 'missing attach target named');

    // Size cap: a photo above 5 MB is rejected by the media spec (400).
    await mpSleep(1050);
    const bigPhoto = Buffer.concat([MP_PNG, Buffer.alloc(5 * 1024 * 1024 + 16)]);
    const bigFd = new FormData();
    bigFd.append('chat_id', room);
    bigFd.append('photo', new Blob([bigPhoto], { type: 'image/png' }), 'big.png');
    r = await fetch(base + '/bot' + key + '/sendPhoto', { method: 'POST', body: bigFd });
    j = await r.json();
    assert.strictEqual(r.status, 400, JSON.stringify(j));
    assert.strictEqual(j.ok, false);

    // form-urlencoded bodies also reach the facade parser.
    await mpSleep(1050);
    r = await fetch(base + '/bot' + key + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ chat_id: room, text: 'form urlencoded' }).toString(),
    });
    j = await r.json();
    assert.strictEqual(r.status, 200, JSON.stringify(j));
    assert.ok(j.result && j.result.message_id > 0);
  } finally {
    try { child.kill('SIGKILL'); } catch (e) {}
    await mpSleep(100);
    mpCleanupUploads(dbFile);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/* --------------------------------------------------------------------- */
/* Item 9 ? dedicated inline-keyboard screenshots                         */
/* --------------------------------------------------------------------- */

test('stage21 item9: inline-keyboard showcase script covers multi-row/icons/loading/edited for day+night x 390+768', () => {
  const script = read('scripts/capture-stage21-inline-keyboard.js');
  const cards = read('public/bot-cards.js');
  const app = read('public/app.js');
  const css = read('public/tg/bot-cards.css');
  const icons = read('public/icons.js');

  // The capture script drives a real browser through the full state machine.
  assert.ok(script.includes("require(path.join(__dirname, '..', 'node_modules', 'playwright'))"), 'uses real Playwright browser');
  assert.ok(script.includes("const combinations = [['day', 'light', 390, 844], ['night', 'dark', 390, 844], ['day', 'light', 768, 1024], ['night', 'dark', 768, 1024]];"), 'day/night x 390/768 matrix');
  for (const needle of [
    'inline_keyboard', "callback_data: 'order:confirm'", "web_app: { app: 'poll' }", "url: 'https://example.com/docs'",
    'rows: rows.length', "belowBubble: kr.top >= br.bottom - 1", 'urlIcons', 'webAppIcons', 'iconRightAligned',
    'is-busy[aria-busy="true"] .vx-ikb-spin:not([hidden])', "busyA.anim === 'vx-ikb-spin'",
    "'/api/bot/editMessageText'", "reply_markup: EDITED_MARKUP", 'ویرایش‌شده', 'editedMark',
    'item9-inline-keyboard-results.json', "item9-inline-keyboard-'" , "item9-inline-keyboard-edited-'", "item9-inline-keyboard-loading-'",
    'keyboard stays below bubble and inside viewport with no overflow',
  ]) assert.ok(script.includes(needle), 'capture script covers: ' + needle);

  // Client/CSS contract the screenshots rely on.
  assert.ok(cards.includes('function renderInlineKeyboard') && cards.includes('function kindOfButton') && cards.includes('function iconNameForButton'), 'inline keyboard renderer present');
  assert.ok(cards.includes("if (kind === 'url') return 'corner-up-right';") && cards.includes("if (kind === 'web_app') return 'layout';"), 'link and web_app icons mapped');
  assert.ok(icons.includes("'corner-up-right':") && icons.includes("'layout':"), 'both icon glyphs exist');
  assert.ok(cards.includes('setBtnBusy(btn, true)') && cards.includes("btn.setAttribute('aria-busy', 'true')") && cards.includes('.vx-ikb-spin'), 'loading state marks button busy and reveals spinner');
  assert.ok(cards.includes('function applyInlineBotUpdate') && cards.includes('bubble.after(fresh)'), 'edited keyboard is re-rendered after bot edit');
  assert.ok(app.includes("ed.textContent = 'ویرایش‌شده'") && app.includes('VXBotCards.applyInlineBotUpdate(d.id, d.roomId, d.botEdit)'), 'edited message applies live bot edit in the chat');
  assert.ok(/\.msg:has\(> \.vx-ikb\)/.test(css) && /\.vx-ikb-spin\s*\{[^}]*animation:\s*vx-ikb-spin/.test(css) && /\.vx-ikb-btn\.is-busy \.vx-ikb-txt\s*\{[^}]*opacity/.test(css), 'keyboard under bubble + loading CSS');

  // When the showcase has been captured locally, the generated evidence must be complete and green.
  const out = path.join(ROOT, 'screenshots', 'stage21');
  const resFile = path.join(out, 'item9-inline-keyboard-results.json');
  if (fs.existsSync(resFile)) {
    const res = JSON.parse(fs.readFileSync(resFile, 'utf8'));
    assert.strictEqual(res.failed, 0, 'showcase has no failed checks');
    assert.ok(res.passed >= 32 && res.total >= 32, 'showcase covers all 4 combinations x checks');
    for (const theme of ['day', 'night']) {
      for (const w of [390, 768]) {
        for (const kind of ['', '-edited', '-loading']) {
          const f = path.join(out, 'item9-inline-keyboard' + kind + '-' + theme + '-' + w + '.png');
          assert.ok(fs.existsSync(f) && fs.statSync(f).size > 3000, 'screenshot exists: ' + path.basename(f));
        }
      }
    }
  }
});
