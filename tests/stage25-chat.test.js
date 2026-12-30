'use strict';
// Stage 25 - conversation page polish (6 visual bugs, DM + group, day/night).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = read('public/app.js');
const STAGE = read('public/stage24.js');
const CSS = read('public/tg/stage24.css');
const TOKENS = read('public/tg/tokens.css');
const WALL = read('public/tg/wallpaper.css');

function lum(hex) {
  const h = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const f = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const [r, g, b] = rgb.map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const l1 = lum(a), l2 = lum(b);
  const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

test('bug 1: failed image keeps a visible retry placeholder, never an empty bubble', () => {
  assert.match(APP, /dl-err-label/);
  assert.match(APP, /holder\.querySelector\('\.dl-err-label'\)/);
  assert.match(APP, /lab\.textContent = '[^']*بارگیری ناموفق/);
  assert.match(CSS, /#messages \.media\.dl-error\s*\{[\s\S]*?min-width:\s*180px;[\s\S]*?min-height:\s*150px;/);
  assert.match(CSS, /#messages \.media\.dl-error \.dl-err-label/);
  // retry and success paths remove the label again
  assert.match(APP, /const lab0 = holder\.querySelector\('\.dl-err-label'\); if \(lab0\) lab0\.remove\(\);/);
  assert.match(APP, /const lab1 = holder\.querySelector\('\.dl-err-label'\); if \(lab1\) lab1\.remove\(\);/);
});

test('bug 2: link preview dedupes domain/title and only shows a decoded cover', () => {
  assert.match(STAGE, /function norm\(s\)/);
  assert.match(STAGE, /var sameAsHost =/);
  assert.match(STAGE, /if \(shownHost && !sameAsHost\)/);
  assert.match(STAGE, /'s24-link-title' \+ \(sameAsHost \? ' is-domain' : ''\)/);
  assert.match(STAGE, /var desc = \(rawTitle && rawDesc && norm\(rawDesc\) !== norm\(rawTitle\)\) \? rawDesc : '';/);
  // image is inserted only after load, rejected on error
  assert.match(STAGE, /im\.onload = function \(\) \{ if \(!card\.querySelector\('\.s24-link-img'\)\) card\.insertBefore\(im, card\.firstChild\); \};/);
  assert.match(STAGE, /im\.onerror = function \(\) \{ im\.remove\(\); \};/);
  assert.match(CSS, /\.s24-link-title\.is-domain/);
});

test('bug 3: group avatar gutter, closing-bubble avatar and trailing emoji stay together', () => {
  assert.match(CSS, /#messages \.msg:not\(\.mine\):not\(\.no-av\)\s*\{[\s\S]*?padding-left:\s*42px !important;/);
  assert.match(CSS, /#messages \.msg:not\(\.mine\):not\(\.no-av\) > \.msg-av\s*\{[\s\S]*?left:\s*0;[\s\S]*?width:\s*30px;/);
  assert.match(CSS, /:not\(\.grp-last\):not\(\.grp-only\) > \.msg-av\s*\{\s*display:\s*none !important;/);
  assert.match(STAGE, /function keepTrailingEmoji\(bubble\)/);
  assert.match(STAGE, /s24-emoji-tail/);
  assert.match(CSS, /\.s24-emoji-tail\s*\{\s*white-space:\s*nowrap;\s*\}/);
});

test('bug 4: scroll-to-bottom badge sits inside the FAB without clipping or icon overlap', () => {
  assert.match(CSS, /#scroll-fab \.sf-badge\s*\{[\s\S]*?inset-inline-start:\s*auto !important;[\s\S]*?inset-inline-end:\s*auto !important;[\s\S]*?left:\s*-6px !important;[\s\S]*?top:\s*-8px !important;/);
  assert.match(CSS, /#scroll-fab \.sf-badge\s*\{[\s\S]*?line-height:\s*16px !important;/);
});

test('bug 5: header avatar is square, round and inset from the capsule edge', () => {
  assert.match(CSS, /html\[data-theme\]\[data-theme\] body #conversation \.conv-head\.glass-header \.conv-title-pill\s*\{[\s\S]*?padding-inline-start:\s*7px !important;/);
  assert.match(CSS, /#conversation \.conv-title-pill #conv-av,[\s\S]*?width:\s*34px !important;[\s\S]*?height:\s*34px !important;[\s\S]*?overflow:\s*hidden !important;/);
  assert.match(CSS, /#conversation \.conv-title-pill \.av img[\s\S]*?object-fit:\s*cover !important;/);
});

test('bug 6: blue day outgoing bubble, AA night bubbles and calm night wallpaper', () => {
  assert.match(TOKENS, /--tg-conv-bubble-out:\s*#1e6ac4;/);
  assert.match(TOKENS, /--tg-conv-bubble-out:\s*#2b5278;/);
  assert.match(CSS, /--s24-bubble-in:\s*var\(--tg-conv-bubble-in\);/);
  assert.match(CSS, /--s24-bubble-out:\s*var\(--tg-conv-bubble-out\);/);
  assert.match(CSS, /#messages \.msg\.mine \.msg-time\.is-read[\s\S]*?color:\s*var\(--s24-accent-out\) !important;/);
  // WCAG AA (4.5:1) for body text, times and ticks on both themes
  const pairs = [
    ['#1e6ac4', '#ffffff', 'day outgoing text'],
    ['#1e6ac4', '#e8f1ff', 'day outgoing time'],
    ['#5b6573', '#ffffff', 'day incoming time'],
    ['#252b3a', '#f3f6fb', 'night incoming text'],
    ['#252b3a', '#b6c1d1', 'night incoming time'],
    ['#2b5278', '#ffffff', 'night outgoing text'],
    ['#2b5278', '#cfe0f2', 'night outgoing time'],
    ['#2b5278', '#9bd4ff', 'night read ticks'],
  ];
  for (const [bg, fg, label] of pairs) {
    assert.ok(contrast(bg, fg) >= 4.5, label + ' contrast ' + contrast(bg, fg).toFixed(2));
  }
  // night default wallpaper: lower noise and calmer two-glow canvas
  assert.match(WALL, /:root\[data-theme="night"\]\[data-wallpaper="none"\][\s\S]*?opacity='\.06'/);
  const nightBlock = WALL.slice(WALL.indexOf(':root[data-theme="night"][data-wallpaper="none"]'), WALL.indexOf('/* ---------- Presets ---------- */'));
  assert.ok((nightBlock.match(/radial-gradient\(/g) || []).length <= 2, 'night wallpaper uses at most two soft glows');
});

test('shipping: stage 25 asset pins and service worker cache are bumped', () => {
  const INDEX = read('public/index.html');
  const SW = read('public/sw.js');
  assert.ok(INDEX.includes('app.js?v=356'));
  assert.ok(INDEX.includes('tg/stage24.css?v=2'));
  assert.ok(INDEX.includes('stage24.js?v=2'));
  assert.ok(INDEX.includes('tg/tokens.css?v=11'));
  assert.ok(INDEX.includes('tg/wallpaper.css?v=4'));
  assert.ok(SW.includes("var CACHE = 'vortex-v530'"));
  for (const asset of ['/app.js?v=356', '/tg/stage24.css?v=2', '/stage24.js?v=2', '/tg/tokens.css?v=11', '/tg/wallpaper.css?v=4']) {
    assert.ok(SW.includes(asset), 'SW precaches ' + asset);
  }
  assert.ok(read('package.json').includes('tests/stage25-chat.test.js'), 'test registered in npm test');
});
