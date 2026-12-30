'use strict';
// Stage 23 phase 1 — attachment picker sheet, multi-select recents grid,
// full-page drag & drop overlay, clipboard paste and magic-byte validation.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = read('public/app.js');
const CSS = read('public/tg/attach-kit.css');
const INDEX = read('public/index.html');
const SW = read('public/sw.js');
const MENU = read('public/tg/menu.js');

test('phase 1: redesign sheet has a draggable grabber, quick-action rail, camera/device tiles and a multi-select recents grid capped at 10', () => {
  const start = APP.indexOf('function buildAttachSheetBody()');
  const end = APP.indexOf('function handleAttachOption(type)', start);
  assert.ok(start > 0 && end > start);
  const fn = APP.slice(start, end);
  assert.match(fn, /attach-grab/);
  assert.match(fn, /attach-sheet-head/);
  assert.match(fn, /attach-quick/);
  for (const t of ['gallery', 'camera', 'file', 'location', 'contact', 'poll', 'document']) assert.match(fn, new RegExp("type: '" + t + "'"));
  assert.match(fn, /attach-cam-tile/);
  assert.match(fn, /attach-cam-video/);
  assert.match(fn, /attach-pick-device/);
  assert.match(fn, /attach-recent-grid/);
  assert.match(fn, /attach-sel-bar/);
  assert.match(fn, /attach-sel-send/);
  assert.match(fn, /attach-recent-badge/);
  assert.match(APP, /function attachToggleRecent\(id\)[\s\S]*?attachSelection\.length >= ATTACH_MAX_FILES/);
  assert.match(APP, /function attachSendSelection\(\)[\s\S]*?openAttachPreviewModal\(files\.slice\(0, ATTACH_MAX_FILES\), 'gallery'\)/);
  assert.match(APP, /const ATTACH_RECENT_MAX = 12;/);
  assert.match(APP, /function attachSheetStops\(\)/);
  assert.match(APP, /attach-stop-half/);
  assert.match(APP, /attach-stop-full/);
  assert.match(APP, /forceSheet: true,\s*noSheetDrag: true/);
});

test('phase 1: formats cover AVIF/HEIC/WebM/MOV and magic-byte validation rejects disguised files', () => {
  const typesLine = APP.match(/const ATTACH_IMAGE_TYPES = \[[^\]]*\];/)[0];
  for (const t of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/heic']) assert.ok(typesLine.includes(t), t);
  const videoLine = APP.match(/const ATTACH_VIDEO_TYPES = \[[^\]]*\];/)[0];
  for (const t of ['video/mp4', 'video/webm', 'video/quicktime']) assert.ok(videoLine.includes(t), t);
  assert.match(APP, /async function sniffMediaKind\(file\)/);
  assert.match(APP, /async function validateAttachFile\(f, type\)/);
  assert.match(APP, /f\.size > limit/);
  assert.match(APP, /async function convertHeicToJpeg\(file\)/);
  assert.match(APP, /این مرورگر HEIC را رمزگشایی نمی‌کند/);
  assert.match(APP, /attachIsMediaNameOrType/);
});

test('phase 1: full-page drag & drop overlay and clipboard paste route through validation', () => {
  assert.match(APP, /id = 'attach-drop-ov'/);
  assert.match(APP, /className = 'attach-drop-ov'/);
  assert.match(APP, /window\.addEventListener\('dragenter'/);
  assert.match(APP, /window\.addEventListener\('dragover'/);
  assert.match(APP, /window\.addEventListener\('drop'/);
  assert.match(APP, /async function attachRouteFiles\(files\)/);
  assert.match(APP, /async function vxPasteFromClipboard\(\)/);
  assert.match(APP, /navigator\.clipboard\.read/);
  assert.match(APP, /initAttachLongPressPaste/);
  assert.match(APP, /attachRouteFiles\(\[named\]\)/);
  assert.doesNotMatch(APP, /convEl\.addEventListener\('drop'/, 'legacy per-conversation drop is replaced by the window overlay');
});

test('phase 1: attach-kit stylesheet is token-only, RTL aware, 44px targets and reduced-motion friendly', () => {
  assert.match(CSS, /\.attach-grab\s*\{[\s\S]*?block-size:\s*22px/);
  assert.match(CSS, /\.attach-quick-ic\s*\{[\s\S]*?inline-size:\s*48px[\s\S]*?block-size:\s*48px/);
  assert.match(CSS, /\.attach-round-btn\s*\{[\s\S]*?inline-size:\s*44px[\s\S]*?block-size:\s*44px/);
  assert.match(CSS, /\.attach-sel-send\s*\{[\s\S]*?inline-size:\s*48px[\s\S]*?block-size:\s*48px/);
  assert.match(CSS, /\.attach-pv-tool\s*\{[\s\S]*?inline-size:\s*44px[\s\S]*?block-size:\s*44px/);
  assert.match(CSS, /\.attach-pv-thumb\s*\{[\s\S]*?inline-size:\s*56px[\s\S]*?block-size:\s*56px/);
  assert.match(CSS, /\.attach-pv-send\s*\{[\s\S]*?inline-size:\s*56px[\s\S]*?block-size:\s*56px/);
  assert.match(CSS, /\.vx-menu\.vx-menu-sheet\.vx-menu-attach\s*\{[\s\S]*?border-radius:\s*var\(--vx-r-sheet-top\)/);
  assert.match(CSS, /inset-inline-end:/);
  assert.match(CSS, /prefers-reduced-motion:\s*reduce/);
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CSS, /dashed/);
  assert.ok(INDEX.indexOf('tg/attach-kit.css') > INDEX.indexOf('tg/glass.css'), 'attach-kit.css loads after glass.css');
  assert.ok(SW.includes('/tg/attach-kit.css?v=3'), 'service worker precaches attach-kit.css');
});

test('phase 1: menu supports opt-in forceSheet for the tablet attachment sheet', () => {
  assert.match(MENU, /if \(opts && opts\.forceSheet\) return true;/);
  assert.match(APP, /forceSheet: true/);
});
