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
