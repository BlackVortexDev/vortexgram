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
