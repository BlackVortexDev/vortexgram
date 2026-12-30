'use strict';
// Stage 23 phase 0 — regressions for the current media sheet and chat wallpaper.
// - Wallpaper root cause: tg/unify.css painted #conv-main with an opaque
//   --tg-chat-bg !important fill, hiding #conversation::after (z-index 0).
// - Send-sheet preview: every picked file owns a blob: object URL and every
//   code path that drops an item revokes it (remove, replace, close).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const WALL = read('public/tg/wallpaper.css');
const UNIFY = read('public/tg/unify.css');
const APP = read('public/app.js');
const INDEX = read('public/index.html');

test('phase 0: wallpaper layer is not buried under an opaque #conv-main fill', () => {
  // unify.css still owns the base surface, wallpaper.css must out-rank it.
  assert.match(UNIFY, /html\[data-theme\] #conversation,\s*html\[data-theme\] #conv-main\s*\{[\s\S]*?background:\s*var\(--tg-chat-bg\)\s*!important/);
  const m = WALL.match(/html\[data-wallpaper\]\[data-wallpaper\] body #conversation #conv-main\s*\{([^}]*)\}/);
  assert.ok(m, 'wallpaper.css defines a stronger transparent override for #conv-main');
  assert.match(m[1], /background:\s*transparent\s*!important/);
  assert.match(m[1], /background-image:\s*none\s*!important/);
  assert.match(WALL, /html\[data-wallpaper\]\[data-wallpaper\] body #conversation\s*\{[\s\S]*?background-color:\s*transparent\s*!important/);
  // specificity count beats html[data-theme] #conv-main
  const spec = (sel) => (sel.match(/#/g) || []).length * 100 + (sel.match(/\[/g) || []).length * 10 + (sel.match(/\.[a-z-]+/gi) || []).length;
  const overrideSel = 'html[data-wallpaper][data-wallpaper] body #conversation #conv-main';
  assert.ok(spec(overrideSel) > spec('html[data-theme] #conv-main'));
});

test('phase 0: send sheet preview object URLs are created and revoked on every exit path', () => {
  assert.match(APP, /function openAttachPreviewModal\(files, mode\)/);
  const start = APP.indexOf('function openAttachPreviewModal(files, mode)');
  const end = APP.indexOf('/* -------- music / audio as player message -------- */', start);
  assert.ok(start > 0 && end > start);
  const fn = APP.slice(start, end);
  assert.match(fn, /url:\s*URL\.createObjectURL\(f\)/, 'picked files get a blob URL');
  assert.match(fn, /function previewFor\(it\)[\s\S]*?im\.src\s*=\s*it\.url/, 'image preview uses the blob URL');
  assert.match(fn, /function cleanup\(opts\)[\s\S]*?URL\.revokeObjectURL\(it\.url\)/, 'cleanup revokes every item URL');
  assert.match(fn, /rm\.onclick[\s\S]*?removeItemAt\(j\)/, 'remove menu item routes through removeItemAt');
  assert.match(fn, /function discardUndo\(\)[\s\S]*?URL\.revokeObjectURL\(u\.item\.url\)/, 'removing/undo timeout revokes the removed item URL');
  assert.match(fn, /openPhotoEditor\(it\.file[\s\S]*?URL\.revokeObjectURL\(it\.url\)[\s\S]*?it\.url\s*=\s*URL\.createObjectURL\(it\.file\)/, 'edited image replaces and revokes the URL');
  // preview image must not be hidden by the modal styles
  const CSS = read('public/style.css');
  assert.match(CSS, /\.attach-pv-stage\.single \.attach-pv-cell\.big > img[\s\S]*?object-fit:\s*contain/);
  assert.match(CSS, /\.attach-pv-stage\.single \.attach-pv-cell\.big\s*\{[\s\S]*?background:\s*transparent/);
});

test('phase 0: index still loads the wallpaper stylesheet after unify.css', () => {
  const unify = INDEX.indexOf('tg/unify.css');
  const wall = INDEX.indexOf('tg/wallpaper.css');
  assert.ok(unify > 0 && wall > unify, 'wallpaper.css must come after unify.css');
});
