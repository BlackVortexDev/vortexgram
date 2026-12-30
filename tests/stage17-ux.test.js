// Stage 17 — Persian UX/security upgrades.
// Run: node --test --test-concurrency=1 tests/stage17-ux.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('stage17 item 1: docs editor header has max 3 pills, ellipsis title (min 40% screen) and ⋯ menu with invite/history/comments/export', () => {
  const docs = read('public/docs.js');
  const css = read('public/tg/docs.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');

  // Header markup: back + title pill + trailing (only the ⋯ button visible).
  const topStart = docs.indexOf("el.innerHTML = '<header class=\"vx-docs-top\">'");
  assert.ok(topStart >= 0, 'editor header template present');
  const topEnd = docs.indexOf("+ '<div class=\"vx-docs-metabar\">'", topStart);
  assert.ok(topEnd > topStart, 'metabar follows header');
  const headerHtml = docs.slice(topStart, topEnd);
  const visibleInHeader = (headerHtml.match(/<button\b(?![^>]*\bhidden\b)[^>]*data-act=/g) || []);
  assert.strictEqual(visibleInHeader.length, 2, 'only back and ⋯ buttons are visible in the header');
  assert.ok(headerHtml.includes('data-act="back"') && headerHtml.includes('data-act="more"'), 'back and more present');
  assert.ok(headerHtml.includes('vx-docs-title-pill') && headerHtml.includes('vx-docs-title-input'), 'title pill present');
  // secondary actions moved into a hidden aux container (not extra header pills)
  assert.ok(headerHtml.includes('vx-docs-aux') && /vx-docs-aux[^>]*hidden/.test(headerHtml), 'aux actions container hidden');
  for (const act of ['share', 'history', 'comments', 'send']) {
    assert.ok(new RegExp('data-act="' + act + '"[^>]*hidden').test(headerHtml), act + ' kept hidden outside header');
  }
  assert.ok(css.includes('.vx-docs-aux { display: none !important; }'), 'aux container never renders as a pill');

  // Title pill: min 40% of screen + ellipsis/nowrap/overflow on the input.
  const pillCss = css.slice(css.indexOf('.vx-docs-title-pill {'), css.indexOf('.vx-docs-title-input {'));
  assert.ok(/min-inline-size:\s*40vw/.test(pillCss), 'title pill min width is 40% of the viewport');
  assert.ok(/flex:\s*1 1 40vw/.test(pillCss), 'title pill grows from the 40vw base');
  const inputCss = css.slice(css.indexOf('.vx-docs-title-input {'), css.indexOf('.vx-docs-title-input::placeholder'));
  assert.ok(/text-overflow:\s*ellipsis/.test(inputCss), 'title truncates with ellipsis');
  assert.ok(/white-space:\s*nowrap/.test(inputCss), 'title stays on one line');
  assert.ok(/overflow:\s*hidden/.test(inputCss), 'title clips inside the pill');
  assert.ok(docs.includes('dir="auto" maxlength="120"') || docs.includes('class="vx-docs-title-input" dir="auto"'), 'title input handles RTL/LTR');
  assert.ok(docs.includes('syncTitleTip') && docs.includes('titleIn.title = String(titleIn.value'), 'full title exposed as tooltip');

  // ⋯ menu consolidates invite/history/comments/export and announces state.
  const menuStart = docs.indexOf('const openMoreMenu = () => {');
  const menuEnd = docs.indexOf('moreBtn.onclick = openMoreMenu;', menuStart);
  const menu = docs.slice(menuStart, menuEnd);
  for (const label of ['همکاران و دعوت', 'تاریخچهٔ نسخه‌ها', 'نظرات', 'خروجی Markdown', 'خروجی PDF / چاپ', 'کپی متن', 'ارسال به چت']) {
    assert.ok(menu.includes(label), '⋯ menu item missing: ' + label);
  }
  assert.ok(menu.includes("id: 'share'") && menu.includes('disabled: !hasId'), 'invite lives in the ⋯ menu');
  assert.ok(docs.includes("moreBtn.setAttribute('aria-expanded', 'true')") && docs.includes("moreBtn.setAttribute('aria-expanded', 'false')"), 'expanded state announced');
  assert.ok(docs.includes('aria-haspopup="menu" aria-expanded="false"'), 'menu trigger semantics');

  // Badge sits fully inside the button edge, not floating.
  const badgeCss = css.slice(css.indexOf('.vx-docs-circle[data-count]'), css.indexOf('.vx-docs-group-row'));
  assert.ok(/inset-block-end:\s*4px/.test(badgeCss) && /inset-inline-end:\s*4px/.test(badgeCss), 'badge anchored inside the button edge');
  assert.ok(!/top:\s*-/.test(badgeCss) && !/inset-inline-end:\s*-/.test(badgeCss), 'badge uses no negative/floating offsets');
  assert.ok(!/top:\s*2px/.test(badgeCss) || /inset-block-end:/.test(badgeCss), 'old top-corner placement removed');

  // Asset versions + SW cache stay in sync.
  assert.ok(html.includes('docs.js?v=7') && html.includes('tg/docs.css?v=6'), 'docs assets bumped');
  assert.ok(sw.includes('/docs.js?v=7') && sw.includes('/tg/docs.css?v=6'), 'SW shell matches docs asset versions');
  assert.ok(/vortex-v(\d+)/.test(sw), 'SW cache version present');
});

test('stage17 item 2: doc paragraph comments are a <768px bottom sheet (max 70dvh) and a desktop side panel (min 320px) without squeezing the editor', () => {
  const docs = read('public/docs.js');
  const css = read('public/tg/docs.css');

  // JS: responsive placement on body + scrim + resize cleanup.
  assert.ok(docs.includes('function isNarrowPanel()') && docs.includes('window.innerWidth < 768'), '768px breakpoint');
  assert.ok(docs.includes('ensurePanelScrim') && docs.includes('removePanelScrim'), 'mobile scrim managed');
  const place = docs.slice(docs.indexOf('function placePanel() {'), docs.indexOf('async function resolveComment'));
  assert.ok(place.includes("document.body.appendChild(panel)"), 'panel mounts on body, not inside the editor panes');
  assert.ok(!place.includes('writeHost.appendChild(panel)') && !place.includes('insertAdjacentElement'), 'panel no longer compresses editor/preview');
  assert.ok(place.includes("panel.classList.add('is-sheet')") && place.includes("panel.classList.add('is-side')"), 'sheet and side variants wired');
  assert.ok(place.includes("panel.setAttribute('role', 'dialog')") && place.includes("panel.setAttribute('aria-modal', 'true')"), 'bottom sheet is modal dialog');
  assert.ok(docs.includes('onWinResize') && docs.includes("window.addEventListener('resize', onWinResize)") && docs.includes("window.removeEventListener('resize', onWinResize)"), 'resize re-places and cleans up');
  assert.ok(docs.includes('scrimEl.addEventListener') && docs.includes('removePanelScrim();'), 'scrim closes and is removed on close/destroy');

  // CSS: sheet max 70dvh at <768px, side panel min 320px, token-only.
  const cssCollab = css.slice(css.indexOf('COLLAB'));
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(cssCollab), 'collab CSS remains token-only');
  assert.ok(!/linear-gradient|radial-gradient/.test(css), 'no gradients');
  const sheetCss = css.slice(css.indexOf('.vx-docs-inline-comments.is-sheet {'), css.indexOf('.vx-docs-inline-comments.is-side {'));
  assert.ok(/position:\s*fixed/.test(sheetCss), 'sheet is fixed overlay');
  assert.ok(/max-block-size:\s*70dvh/.test(sheetCss), 'sheet capped at 70% viewport height');
  assert.ok(/inset-block-end:\s*0/.test(sheetCss), 'sheet docked to the bottom');
  const sideCss = css.slice(css.indexOf('.vx-docs-inline-comments.is-side {'), css.indexOf('@media (max-width: 767px)', css.indexOf('.vx-docs-inline-comments.is-side {')));
  assert.ok(/position:\s*fixed/.test(sideCss), 'desktop side panel is fixed');
  assert.ok(/min-inline-size:\s*320px/.test(sideCss), 'desktop side panel is at least 320px wide');
  assert.ok(css.includes('.vx-docs-inline-scrim') && /z-index:\s*calc\(var\(--z-viewer/.test(css), 'scrim uses token z-index');
  assert.ok(/@media \(max-width: 767px\)[\s\S]*?\.vx-docs-comments-sheet\s*\{\s*max-block-size:\s*70dvh/.test(css), 'comments sheet also capped at 70dvh on mobile');
  assert.ok(/@media \(min-width: 768px\)[\s\S]*?\.vx-docs-comments-sheet\s*\{\s*min-inline-size:\s*320px/.test(css), 'comments panel min width 320px on desktop');
});

test('stage17 item 3: reply quote summarises 2 lines or a media label, jumping highlights original for several seconds', () => {
  const app = read('public/app.js');
  const css = read('public/style.css');
  const server = read('server.js');

  // Media labels exactly as requested + bounded text summary.
  assert.ok(app.includes('function replyMediaLabel(m)'), 'media label helper present');
  const labelFn = app.slice(app.indexOf('function replyMediaLabel(m) {'), app.indexOf('function replySummaryFromSnippet'));
  assert.ok(labelFn.includes("case 'image': case 'gif': case 'album': return 'عکس'"), 'image/album label');
  assert.ok(labelFn.includes("case 'file': return 'فایل'"), 'file label');
  assert.ok(labelFn.includes("case 'voice': case 'audio': return 'صوتی'"), 'voice/audio label');
  assert.ok(app.includes('function replySummaryText(m)') && /slice\(0,\s*139\)/.test(app), 'text summary truncated to a bounded snippet');
  assert.ok(app.includes("r.classList.add('is-media')") && app.includes('data-kind='), 'media quote marked for styling');
  assert.ok(app.includes("m.replyTo = { id: rt.id, name: rt.from || '', snippet: replySummaryText(rt), kind: replyMediaLabel(rt) || undefined }"), 'outgoing reply carries summary + media kind');
  assert.ok(server.includes('targetMsg.kind') && server.includes('replyTo.kind = String(targetMsg.kind)'), 'server derives reply kind from the real target');

  // Quote is clamped to two lines, not one-line nowrap.
  const rrStart = css.indexOf('.reply-ref .rr-text{');
  const rr = css.slice(rrStart, css.indexOf('.msg.mine .reply-ref{', rrStart));
  assert.ok(/-webkit-line-clamp:2/.test(rr), 'quote clamps to 2 lines');
  assert.ok(/white-space:normal/.test(rr), 'long quotes wrap');
  assert.ok(!/white-space:nowrap/.test(rr), 'no single-line nowrap');

  // Tapping the quote jumps + keeps highlight for several seconds.
  const jumpStart = app.indexOf('function jumpToMsg(id) {');
  const jump = app.slice(jumpStart, app.indexOf('function ', jumpStart + 10));
  assert.ok(jump.includes('scrollIntoView'), 'jump scrolls to the original message');
  assert.ok(jump.includes("el.classList.add('reply-jump-highlight'") && jump.includes('3200'), 'highlight lasts several seconds (3.2s)');
  assert.ok(app.includes("r.onclick = (ev) => { ev.stopPropagation(); if (targetId) jumpToMsg(targetId); };"), 'quote click handler jumps');
  assert.ok(app.includes("r.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ')"), 'quote keyboard accessible');
  const hl = css.slice(css.indexOf('.msg.reply-jump-highlight > .bubble'), css.indexOf('.sys-msg'));
  assert.ok(hl.includes('box-shadow') && hl.includes('animation: replyJumpGlow 3.2s'), 'visible highlight animation for 3.2s');
  assert.ok(css.includes('@keyframes replyJumpGlow') && css.includes('75% { box-shadow:'), 'highlight holds for most of the duration');
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  assert.ok(html.includes('app.js?v=354') && html.includes('style.css?v=240'), 'assets bumped');
  assert.ok(sw.includes('/app.js?v=354') && sw.includes('/style.css?v=240') && sw.includes('vortex-v528'), 'SW shell matches');
});

test('stage17 item 4: long-press lifts the message, dims/blurs the background, reaction bar above and action menu below with edge detection', () => {
  const app = read('public/app.js');
  const css = read('public/style.css');

  // Spotlight lifecycle: active class + scrim + body flag, cleaned on close.
  assert.ok(app.includes('function closeLongPressUi()') && app.includes('let _lpUi = null;'), 'spotlight cleanup helper');
  const lp = app.slice(app.indexOf('function openLongPressMenu(m, msgEl, point) {'), app.indexOf('function lpStart(e) {'));
  assert.ok(lp.includes("scrim.className = 'vx-lp-scrim'") && lp.includes('document.body.appendChild(scrim)'), 'scrim created');
  assert.ok(lp.includes("document.body.classList.add('vx-lp-open')"), 'body dim/blur state');
  assert.ok(lp.includes("msgEl.classList.add('vx-lp-active')"), 'selected message lifted');
  assert.ok(/onClose: function \(\) \{\s*closeReactionFloat\(\);\s*closeLongPressUi\(\);\s*\}/.test(lp), 'menu close clears spotlight');
  assert.ok(app.includes("try { if (cur.msgEl) cur.msgEl.classList.remove('vx-lp-active'); }") && app.includes("document.body.classList.remove('vx-lp-open')"), 'cleanup removes classes');
  assert.ok(app.includes("if (cur.scrim && cur.scrim.parentNode) cur.scrim.parentNode.removeChild(cur.scrim)"), 'scrim removed');

  // Reaction bar placement is above the bubble when space allows and flips below at the top edge.
  const rf = app.slice(app.indexOf('function openReactionFloat(m, anchor, point) {'), app.indexOf('function reactionsEl(m) {'));
  assert.ok(/let top = r\.top - bh - 10;/.test(rf), 'reaction bar placed directly above the message');
  assert.ok(/if \(top < 8\) \{ top = Math\.min\(window\.innerHeight - bh - 8, r\.bottom \+ 10\); placement = 'below'; \}/.test(rf), 'edge detection flips bar below near the top');
  assert.ok(rf.includes("bar.dataset.placement = placement;"), 'placement exposed for layout/tests');
  assert.ok(/left = Math\.max\(8, Math\.min\(left, window\.innerWidth - bw - 8\)\)/.test(rf), 'horizontal edge clamp');
  assert.ok(rf.includes('Math.max(8, top)'), 'vertical edge clamp');

  // Action menu receives a virtual anchor covering bubble + reaction bar so it
  // stays below the bubble and flips above the bar near the bottom edge.
  assert.ok(lp.includes('menuRect = { left: br.left, right: br.right, top: barTop, bottom: br.bottom'), 'menu anchor extends up to reaction bar');
  assert.ok(lp.includes('menuRect = { left: br.left, right: br.right, top: br.top, bottom: barBottom'), 'or down to reaction bar when flipped');
  assert.ok(lp.includes('rect: menuRect || undefined'), 'menu placed below / flipped with edge detection');

  // CSS: scrim dims + blurs, selected message scales + shadow, z-order tokens.
  assert.ok(/\.vx-lp-scrim\s*\{[\s\S]*position:\s*fixed[\s\S]*backdrop-filter:\s*blur\(6px\)/.test(css), 'background blurred by scrim');
  assert.ok(/\.vx-lp-scrim\s*\{[\s\S]*background:\s*var\(--tg-scrim\)/.test(css), 'background dimmed with token');
  assert.ok(/body\.vx-lp-open #conversation\s*\{[\s\S]*z-index:\s*calc\(var\(--z-dropdown\) - 3\)/.test(css), 'conversation raised above scrim, below menu');
  assert.ok(/body\.vx-lp-open #messages \.msg\s*\{[\s\S]*opacity:\s*\.32[\s\S]*filter:\s*blur\(1\.2px\)/.test(css), 'other messages dimmed/blurred');
  assert.ok(/body\.vx-lp-open #conv-main > \*:not\(#messages\)\s*\{[\s\S]*opacity:\s*\.35[\s\S]*filter:\s*blur\(1px\)/.test(css), 'chrome dimmed/blurred');
  assert.ok(/\.msg\.vx-lp-active > \.bubble\s*\{[\s\S]*transform:\s*scale\(1\.025\)[\s\S]*box-shadow:/.test(css), 'selected message lifts with scale + shadow');
  assert.ok(/prefers-reduced-motion: reduce[\s\S]*\.msg\.vx-lp-active > \.bubble \{ transform: none; \}/.test(css), 'lift respects reduced motion');

  const html = read('public/index.html');
  const sw = read('public/sw.js');
  assert.ok(html.includes('app.js?v=354') && html.includes('style.css?v=240'), 'assets bumped');
  assert.ok(sw.includes('/app.js?v=354') && sw.includes('/style.css?v=240') && sw.includes('vortex-v528'), 'SW bumped');
});

test('stage17 item 5: mobile search hides keyboard hints, opens preview via long-press or «پیش‌نمایش», and gives results full height', () => {
  const app = read('public/app.js');
  const css = read('public/shell.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');

  // Desktop-only keyboard hints.
  const mobileCss = css.slice(css.indexOf('@media (max-width: 767px)'), css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('.vx-palette-box')));
  assert.ok(/\.vx-palette-search \.vx-kbd,\s*\.vx-palette-foot\s*\{\s*display:\s*none;\s*\}/.test(css), 'Ctrl K badge and shortcut footer hidden on mobile');
  assert.ok(html.includes('<kbd class="vx-kbd">Ctrl K</kbd>'), 'Ctrl K badge present for desktop');

  // Preview button per row + long-press gesture (mobile only).
  assert.ok(app.includes('function vxPaletteIsMobile()') && app.includes("window.innerWidth < 768"), 'mobile breakpoint detection');
  assert.ok(app.includes("pvBtn.className = 'vx-palette-pvbtn'") && app.includes("pvBtn.textContent = 'پیش‌نمایش'"), 'preview button labelled پیش‌نمایش');
  assert.ok(app.includes('function vxPaletteOpenPreview(idx)') && app.includes("el.classList.add('vx-pv-open')"), 'mobile preview opens');
  assert.ok(app.includes('function vxPaletteClosePreview()') && app.includes("el.classList.remove('vx-pv-open')"), 'mobile preview closes');
  assert.ok(app.includes("classList.add('vx-pv-open')") && app.includes("textContent = 'بستن'"), 'close control inside preview');
  const lp = app.slice(app.indexOf("list.addEventListener('pointerdown', (e) => {"), app.indexOf("list.addEventListener('pointermove', (e) => {"));
  assert.ok(lp.includes('vxPaletteIsMobile()') && lp.includes('setTimeout(') && lp.includes('vxPaletteOpenPreview(idx)'), 'long-press opens preview on mobile only');
  assert.ok(lp.includes("e.target.closest('.vx-palette-pvbtn')"), 'preview button does not start long-press');
  assert.ok(app.includes('vxPaletteCancelLp()') && app.includes("Math.abs(e.clientX - _vpLp.x) > 10"), 'move cancels long-press so list scroll works');
  assert.ok(app.includes('vxPalette.previewOpen = false') && app.includes("el.classList.remove('vx-pv-open')"), 'state reset on open/close');

  // CSS: row layout, mobile preview sheet, full-height list and box.
  assert.ok(css.includes('.vx-palette-row') && css.includes('.vx-palette-pvbtn'), 'row + preview button CSS');
  assert.ok(/\.vx-palette-pvbtn\s*\{[\s\S]*display:\s*none;[\s\S]*min-height:\s*44px/.test(css), 'preview button hidden on desktop with 44px target');
  assert.ok(/\.vx-palette-box\s*\{[\s\S]*height:\s*calc\(100dvh - 16px\)[\s\S]*max-height:\s*calc\(100dvh - 16px\)/.test(mobileCss), 'mobile palette fills viewport height');
  assert.ok(/\.vx-palette-list\s*\{[\s\S]*flex:\s*1 1 auto;[\s\S]*min-height:\s*0;[\s\S]*overflow-y:\s*auto/.test(mobileCss), 'results list takes full remaining height');
  assert.ok(/\.vx-palette-preview\s*\{\s*display:\s*none;\s*\}/.test(mobileCss), 'preview hidden by default on mobile');
  assert.ok(/\.vx-palette\.vx-pv-open \.vx-palette-preview\s*\{[\s\S]*display:\s*flex;[\s\S]*position:\s*absolute;[\s\S]*bottom:\s*0/.test(css), 'preview opens as bottom overlay sheet on mobile');
  assert.ok(/\.vx-palette-pvbtn\s*\{\s*display:\s*inline-flex;\s*\}/.test(css), 'preview button shown on mobile');

  assert.ok(html.includes('app.js?v=354') && html.includes('shell.css?v=36'), 'assets bumped');
  assert.ok(sw.includes('/app.js?v=354') && sw.includes('/shell.css?v=36') && sw.includes('vortex-v528'), 'SW bumped');
});

test('stage17 item 6: reaction chips wrap inside the message without overlapping the next bubble; group avatars fit their gutter and stay inside the viewport', () => {
  const app = read('public/app.js');
  const css = read('public/style.css');
  const parity = read('public/tg/telegram-parity.css');
  const geometry = read('public/tg/tg-geometry.css');
  const shell = read('public/shell.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');

  // Group avatar shares the 30px gutter/container instead of overflowing it.
  assert.ok(/\.msg-av\s*\{\s*width:\s*30px\s*!important;\s*height:\s*30px\s*!important;\s*\}/.test(geometry), 'avatar container is 30px');
  assert.ok(shell.includes('padding-left: 30px'), 'message reserves a 30px avatar gutter');
  const parityAv = parity.slice(parity.indexOf('/* Group avatars:'), parity.indexOf('7. Profile action buttons'));
  assert.ok(/\.msg \.msg-av \.av\s*\{\s*width:\s*30px\s*!important;\s*height:\s*30px\s*!important;\s*\}/.test(parityAv), 'avatar fits the 30px container');
  assert.ok(!/\.msg \.msg-av \.av\s*\{[^}]*40px/.test(parity), 'no 40px avatar override remains');
  assert.ok(/\.msg \.msg-av \.av\s*\{\s*width:\s*30px/.test(parity), 'avatar override compiled');

  // Reaction chips: own wrapping row constrained to the message width; never shrink or spill.
  const reactionsCss = css.slice(css.indexOf('.reactions{'), css.indexOf('.reply-ref{'));
  const row = reactionsCss.slice(reactionsCss.indexOf('.reactions{'), reactionsCss.indexOf('.reac{'));
  assert.ok(/display:\s*flex/.test(row) && /flex-wrap:\s*wrap/.test(row), 'chips wrap onto multiple lines');
  // width:0 keeps the intrinsic width at zero so the reaction row cannot make
  // the shrink-to-fit .msg wider than the bubble; min-width:100% then stretches
  // it back to exactly the bubble width and max-width:100% caps/wraps it.
  assert.ok(/width:\s*0/.test(row) && /min-width:\s*100%/.test(row) && /max-width:\s*100%/.test(row), 'chip row is constrained to the bubble width and never widens the message');
  assert.ok(/align-self:\s*stretch/.test(row) && /box-sizing:\s*border-box/.test(row), 'row spans the message content box without overflow');
  assert.ok(/gap:\s*4px/.test(row) && /margin-top:\s*3px/.test(row), 'row spacing stays in normal flow');
  const chip = reactionsCss.slice(reactionsCss.indexOf('.reac{'), reactionsCss.indexOf('.reac .reac-em'));
  assert.ok(/flex:\s*0 0 auto/.test(chip) && /max-width:\s*100%/.test(chip) && /min-width:\s*0/.test(chip), 'chips never shrink below their content or exceed the row');
  assert.ok(/white-space:\s*nowrap/.test(chip), 'chip label stays on one line');
  assert.ok(app.includes("wrap.appendChild(reactionsEl(m));") && app.includes("if (hasReactions) wrap.appendChild(reactionsEl(m));"), 'reaction row lives in normal flow after the bubble, before the next message');

  assert.ok(html.includes('style.css?v=240') && html.includes('tg/telegram-parity.css?v=35'), 'assets bumped');
  assert.ok(sw.includes('/style.css?v=240') && sw.includes('/tg/telegram-parity.css?v=35') && sw.includes('vortex-v528'), 'SW bumped');
});

test('stage17 item 7: bot card renderer, mini-apps and creator page are wired in the shell with bumped cache versions', () => {
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const app = read('public/app.js');

  assert.ok(html.includes('tg/bot-cards.css?v=9'), 'bot card stylesheet included');
  assert.ok(html.includes('bot-cards.js?v=6'), 'bot card renderer included');
  assert.ok(html.includes('app.js?v=354'), 'app.js version bumped');
  assert.ok(sw.includes('/tg/bot-cards.css?v=9') && sw.includes('/bot-cards.js?v=6'), 'SW shell includes card assets');
  assert.ok(sw.includes('/app.js?v=354') && sw.includes('vortex-v528'), 'SW cache bumped');
  for (const f of ['mini-app.css', 'mini-app.js', 'poll.html', 'poll.js', 'expense.html', 'expense.js', 'calendar.html', 'calendar.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'mini-apps', f)), 'mini-app asset exists: ' + f);
    if (f.endsWith('.css') || f.endsWith('.js')) assert.ok(sw.includes('/mini-apps/' + f), 'SW shell includes /mini-apps/' + f);
  }
  assert.ok(app.includes("'my-bots'") && app.includes('VXBotCards.renderCreatorPage'), 'settings exposes creator bots page');
  assert.ok(app.includes("m.kind === 'card'") && app.includes('VXBotCards.render'), 'message bubbles hook the card renderer');
  assert.ok(app.includes("case 'card': return 'کارت'"), 'reply/label helpers understand cards');
});

test('stage17 follow-up: creator counters/status badge, night font parity, FAB avoids card forms and creator page padding', () => {
  const botCards = read('public/bot-cards.js');
  const botCss = read('public/tg/bot-cards.css');
  const style = read('public/style.css');
  const parity = read('public/tg/telegram-parity.css');
  const app = read('public/app.js');

  // 1) LTR fields mirror the reserved counter padding so counters never cover text/placeholders.
  const pageCss = botCss.slice(botCss.indexOf('.vx-bots-page {'), botCss.indexOf('.vx-bots-lead'));
  assert.ok(/padding-inline:\s*16px/.test(pageCss), 'my-bots page has horizontal padding');
  assert.ok(botCss.includes('.vx-bots-page .vx-fi-wrap:has(> [dir="ltr"])'), 'counter padding targets LTR bot fields');
  assert.ok(/padding-inline-start:\s*58px\s*!important/.test(botCss) && /padding-inline-end:\s*14px\s*!important/.test(botCss), 'LTR fields reserve the counter gutter');

  // 2) Key prefix stays monospace/LTR; the status badge is normal RTL text with no tracking.
  assert.ok(botCards.includes("el('span', 'vx-bot-key-prefix', prefix + '…')"), 'key prefix and ellipsis share an isolated LTR span');
  assert.ok(botCards.includes("el('span', 'vx-bot-key-status'"), 'status badge has its own class');
  const statusCss = botCss.slice(botCss.indexOf('.vx-bot-key-status {'), botCss.indexOf('.vx-bot-key.is-active'));
  assert.ok(/direction:\s*rtl/.test(statusCss) && /font-family:\s*var\(--font\)/.test(statusCss) && /letter-spacing:\s*0/.test(statusCss), 'status badge is non-monospace RTL with zero letter-spacing');

  // 3) Reaction row cannot widen the shrink-to-fit message beyond the bubble.
  assert.ok(/\.reactions\{[^}]*width:0;min-width:100%/.test(style), 'reaction row width constrained to bubble');

  // 4) Night uses the same font stack and bubble typography as day.
  assert.ok(!/SF Pro/.test(parity), 'no night-only SF Pro font override');
  assert.ok(!/html\[data-theme="night"\]\s+#conversation[\s\S]{0,200}font-family/.test(parity), 'conversation keeps theme font at night');
  assert.ok(style.includes("--font:'Vazirmatn',system-ui,-apple-system,'Segoe UI',Tahoma,Roboto,sans-serif;"), 'day/night font token stacks match');

  // 5) Jump-to-bottom hides while it would overlap card form fields; 6) see padding above.
  assert.ok(app.includes('function scrollFabOverlapsCardForm(fab)') && app.includes("fab.classList.toggle('is-over-card', overCard)"), 'scroll FAB overlap guard wired');
  assert.ok(style.includes('.scroll-fab.is-over-card{') && parity.includes('html[data-theme] #scroll-fab.is-over-card'), 'FAB hidden state styled for both base and parity layers');
});
