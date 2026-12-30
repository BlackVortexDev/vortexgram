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
  assert.match(CSS, /\.attach-pv-thumb\s*\{[\s\S]*?inline-size:\s*60px[\s\S]*?block-size:\s*60px/);
  assert.match(CSS, /\.attach-pv-send\s*\{[\s\S]*?inline-size:\s*56px[\s\S]*?block-size:\s*56px/);
  assert.match(CSS, /\.vx-menu\.vx-menu-sheet\.vx-menu-attach\s*\{[\s\S]*?border-radius:\s*var\(--vx-r-sheet-top\)/);
  assert.match(CSS, /inset-inline-end:/);
  assert.match(CSS, /prefers-reduced-motion:\s*reduce/);
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CSS, /dashed/);
  assert.ok(INDEX.indexOf('tg/attach-kit.css') > INDEX.indexOf('tg/glass.css'), 'attach-kit.css loads after glass.css');
  assert.ok(SW.includes('/tg/attach-kit.css?v=4'), 'service worker precaches attach-kit.css');
});

test('phase 1 fixes: fixture library has 8 varied images plus 2 videos for deterministic screenshots', () => {
  const dir = path.join(ROOT, 'tests', 'fixtures', 'stage23');
  const names = [
    '01-landscape-day.jpg', '02-portrait-person.jpg', '03-night-city.jpg', '04-vertical-tall.jpg',
    '05-horizontal-wide.jpg', '06-abstract-square.jpg', '07-transparent-badge.png', '08-panorama.jpg',
    '09-video-landscape.mp4', '10-video-portrait.mp4'
  ];
  for (const n of names) {
    const p = path.join(dir, n);
    assert.ok(fs.existsSync(p), 'fixture exists: ' + n);
    assert.ok(fs.statSync(p).size > 3000, 'fixture is not empty: ' + n);
  }
  const png = fs.readFileSync(path.join(dir, '07-transparent-badge.png'));
  assert.ok(png.slice(1, 4).toString() === 'PNG', 'transparent fixture is a PNG');
  for (const v of ['09-video-landscape.mp4', '10-video-portrait.mp4']) {
    const head = fs.readFileSync(path.join(dir, v)).slice(4, 8).toString('latin1');
    assert.strictEqual(head, 'ftyp', v + ' is an MP4');
  }
});

test('phase 1 fixes: preview has glass counter chip, page dots, 60px thumbs with active ring, active-only delete, drag delete hint and Undo toast', () => {
  assert.match(APP, /attach-pv-pager/);
  assert.match(APP, /attach-pv-thumb-del/);
  assert.match(APP, /attach-pv-drag-hint/);
  assert.match(APP, /attach-pv-thumb-vic/);
  assert.match(APP, /function removeItemAt\(idx\)/);
  assert.match(APP, /undoRemoved/);
  assert.match(APP, /function discardUndo\(\)/);
  assert.match(APP, /بازگردانی/);
  assert.match(APP, /actionLabel:\s*'بازگردانی'/);
  assert.match(APP, /will-delete/);
  assert.match(APP, /delete-ready/);
  assert.match(APP, /function moveItem\(from, to\)/);
  assert.match(APP, /getComputedStyle\(thumbs\)\.direction === 'rtl'/);
  assert.match(APP, /function closeAttachPop\(opts\)[\s\S]*?opts\.clearSelection \|\| opts\.keepSelection === false/);
  assert.match(APP, /function _armToastTimer\([\s\S]*?opts\.actionLabel/);
  assert.match(APP, /class = 'toast-act'|toast-act/);
  assert.match(CSS, /\.attach-pv-pager\s*\{[\s\S]*?inset-block-start:\s*calc\(env\(safe-area-inset-top, 0px\) \+ 100px\)/);
  assert.match(CSS, /\.attach-pv-pager i\.on\s*\{[\s\S]*?inline-size:\s*18px/);
  assert.match(CSS, /\.attach-pv-thumb\.active\s*\{[\s\S]*?outline:\s*3px solid var\(--tg-accent\)/);
  assert.match(CSS, /\.attach-pv-thumb\.active\s*\{[\s\S]*?transform:\s*scale\(1\.08\)/);
  assert.match(CSS, /\.attach-pv-thumb-del\s*\{[\s\S]*?inline-size:\s*26px[\s\S]*?block-size:\s*26px/);
  assert.match(CSS, /\.attach-pv-thumb-del::after\s*\{[\s\S]*?inset:\s*-9px/);
  assert.match(CSS, /\.attach-pv-thumb\.will-delete\s*\{[\s\S]*?outline:\s*3px solid var\(--tg-destructive\)/);
  assert.match(CSS, /\.attach-pv-drag-hint\.show\s*\{/);
  assert.match(CSS, /\.attach-pv-thumb\s*\{[\s\S]*?touch-action:\s*pan-x/);
  const STYLE = read('public/style.css');
  assert.match(STYLE, /\.toast-act\{[^}]*min-block-size:44px/);
});

test('phase 1 fixes: preview and tray glass show the chat wallpaper (and a stronger default night mesh) instead of an opaque slab', () => {
  const WALL = read('public/tg/wallpaper.css');
  assert.match(CSS, /\.attach-preview-ov\.modal-ov::before\s*\{[\s\S]*?background-image:\s*var\(--wall-noise, none\), var\(--wall-image, var\(--attach-pv-wall-fallback\)\)/);
  assert.match(CSS, /\.attach-preview-ov\.modal-ov::before\s*\{[\s\S]*?filter:\s*blur\(18px\) saturate\(1\.35\)/);
  assert.match(CSS, /\.attach-preview-ov\.modal-ov \.attach-preview-modal\s*\{[\s\S]*?--attach-pv-bg:\s*linear-gradient\(/);
  assert.match(CSS, /body\.attach-pv-open #toast\s*\{[\s\S]*?inset-block-end:\s*calc\(env\(safe-area-inset-bottom, 0px\) \+ 208px\)/);
  assert.match(WALL, /:root\[data-theme="night"\]\[data-wallpaper="none"\][\s\S]*?--wall-image:[\s\S]*?var\(--tg-accent\) 24%/);
  assert.match(WALL, /:root\[data-theme="night"\]\[data-wallpaper="none"\][\s\S]*?--wall-image:[\s\S]*?var\(--tg-tone-purple\) 16%/);
  assert.match(WALL, /html\[data-wallpaper\]\[data-wallpaper\] body #conversation #conv-main #messages,\s*html\[data-wallpaper\]\[data-wallpaper\] body #conversation #conv-main #conv-empty\s*\{[\s\S]*?background:\s*transparent\s*!important/);
  assert.match(WALL, /background-repeat:\s*repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat/);
  assert.match(WALL, /background-size:\s*180px 180px, cover, cover, cover, cover, cover, cover/);
  assert.match(WALL, /html\[data-wall-perf="low"\] #conversation::after\s*\{[\s\S]*?background-repeat:\s*no-repeat;[\s\S]*?background-size:\s*cover;/);
});

test('phase 1: menu supports opt-in forceSheet for the tablet attachment sheet', () => {
  assert.match(MENU, /if \(opts && opts\.forceSheet\) return true;/);
  assert.match(APP, /forceSheet: true/);
});
