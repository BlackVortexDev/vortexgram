'use strict';
// Stage 23 phase 3 — video editor: thumbnail timeline trim, mute, cover picker,
// on-device WebCodecs compression + honest MediaRecorder fallback, quality
// presets (480/720/1080/original) with size estimates and cancellable progress.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = read('public/app.js');
const VE = read('public/video-editor.js');
const CSS = read('public/tg/video-editor.css');
const INDEX = read('public/index.html');
const SW = read('public/sw.js');

test('phase 3: editor exposes four tools and the full API without clobbering legacy openVideoEditor', () => {
  for (const tool of ['trim', 'sound', 'cover', 'quality']) {
    assert.ok(VE.includes("id: '" + tool + "'"), 'tool exists: ' + tool);
  }
  assert.match(VE, /window\.VXVideoEditor\s*=\s*\{/);
  assert.match(VE, /async function open\(file, onDone, opts\)/);
  assert.doesNotMatch(VE, /window\.openVideoEditor\s*=/);
  assert.match(VE, /async function open\(file, onDone, opts\)/);
  assert.match(VE, /opts = opts \|\| \{\}/);
});

test('phase 3: trim panel uses thumbnail timeline with draggable handles and keyboard support', () => {
  assert.match(VE, /async function extractThumbs\(url, dur, count\)/);
  assert.match(VE, /toDataURL\('image\/jpeg'/);
  assert.match(VE, /function renderTrim\(\)/);
  assert.match(VE, /vde-tl-cells/);
  assert.match(VE, /vde-tl-cell/);
  assert.match(VE, /vde-handle-l/);
  assert.match(VE, /vde-handle-r/);
  assert.match(VE, /beginDrag\('start', e\)/);
  assert.match(VE, /beginDrag\('end', e\)/);
  assert.match(VE, /beginDrag\('sel', e/);
  assert.match(VE, /portrait|pointermove/);
  assert.match(VE, /addEventListener\('pointermove', onMove/);
  assert.match(VE, /hL\.addEventListener\('keydown'/);
  assert.match(VE, /hR\.addEventListener\('keydown'/);
  assert.match(VE, /aria-valuenow/);
});

test('phase 3: mute toggle, cover frame picker and cover poster metadata exist', () => {
  assert.match(VE, /function renderSound\(\)/);
  assert.match(VE, /id="vde-muted-toggle"/);
  assert.match(VE, /state\.muted = !!cb\.checked/);
  assert.match(VE, /function renderCover\(\)/);
  assert.match(VE, /vde-coverstrip/);
  assert.match(VE, /className = 'vde-cover'/);
  assert.match(VE, /state\.coverTime = th\.t/);
  assert.match(VE, /state\.coverPoster = th\.url/);
  assert.match(VE, /captureFrame\(url, th\.t, 640\)/);
  assert.match(VE, /coverTime: state\.coverTime, coverPoster: state\.coverPoster/);
});

test('phase 3: quality presets 480/720/1080/original with no-upscale sizes, bitrates and estimates', () => {
  assert.match(VE, /id: '480'/);
  assert.match(VE, /id: '720'/);
  assert.match(VE, /id: '1080'/);
  assert.match(VE, /id: 'orig'/);
  assert.match(VE, /function outSize\(srcW, srcH, presetId\)/);
  assert.match(VE, /Math\.min\(1, target \/ short\)/);
  assert.match(VE, /function estimate\(preset, st, meta\)/);
  assert.match(VE, /preset\.id === 'orig' && full && !st\.muted/);
  assert.match(VE, /var abr = st\.muted \? 0 : preset\.abr/);
  assert.match(VE, /function fmtBytes\(n\)/);
  assert.match(VE, /مگابایت/);
  assert.match(VE, /کیلوبایت/);
  assert.match(VE, /بایت/);
  assert.match(VE, /بدون بزرگ‌نمایی/);
  assert.match(VE, /passthrough/);
});

test('phase 3: WebCodecs encode (VP9/VP8 + Opus) with self-written WebM muxer and honest MediaRecorder fallback', () => {
  assert.match(VE, /typeof VideoEncoder !== 'undefined'/);
  assert.match(VE, /vp09\.00\.10\.08/);
  assert.match(VE, /codec: 'vp8'/);
  assert.match(VE, /VideoEncoder\.isConfigSupported/);
  assert.match(VE, /new VideoEncoder\(/);
  assert.match(VE, /new VideoFrame\(/);
  assert.match(VE, /function muxWebM\(opts\)/);
  assert.match(VE, /EBML:/);
  assert.match(VE, /V_VP9/);
  assert.match(VE, /V_VP8/);
  assert.match(VE, /A_OPUS/);
  assert.match(VE, /function opusHead\(/);
  assert.match(VE, /new AudioEncoder\(/);
  assert.match(VE, /codec: 'opus'/);
  assert.match(VE, /decodeAudioData/);
  assert.match(VE, /OfflineAudioContext/);
  assert.match(VE, /async function encodeMediaRecorder\(o\)/);
  assert.match(VE, /getAudioTracks\(\)/);
  assert.match(VE, /engine: 'mediarecorder'/);
  assert.match(VE, /engine: 'webcodecs'/);
  assert.match(VE, /fallbackReason/);
  assert.match(VE, /ضبط مرورگر/);
  assert.match(VE, /صادقانه/);
  assert.doesNotMatch(VE, /https?:\/\//, 'no external CDN/network dependency in editor');
});

test('phase 3: export progress is cancellable in both engines and returns rich metadata', () => {
  assert.match(VE, /id="vde-prog-cancel"/);
  assert.match(VE, /activeAbort = \{ cancelled: false \}/);
  assert.match(VE, /var isCancelled = function \(\)/);
  assert.match(VE, /progCancel\.onclick/);
  assert.match(VE, /activeAbort\.cancelled = true/);
  assert.match(VE, /e\.code === 'cancelled'/);
  assert.match(VE, /if \(o\.isCancelled && o\.isCancelled\(\)\) throw cancelledError\(\)/);
  assert.match(VE, /setProgress\(/);
  assert.match(VE, /finishExport\(result\.blob, nm, finalMeta\)/);
  assert.match(VE, /trimStart: state\.start, trimEnd: state\.end, muted: !!state\.muted/);
  assert.match(VE, /engine: result\.engine/);
  assert.match(VE, /outputSize: result\.blob\.size/);
});

test('phase 3: app integration — attach preview video edit pill, menu entry, poster preview and final-byte handling', () => {
  assert.match(APP, /id="attach-pv-video-edit"/);
  assert.match(APP, /data-act="videoedit"/);
  assert.match(APP, /function editVideoItem\(it, startTool\)/);
  assert.match(APP, /window\.VXVideoEditor\.open\(it\.file, \(blob, nm, meta\) =>/);
  assert.match(APP, /it\.videoEncoded = true/);
  assert.match(APP, /it\.coverTime = meta && meta\.coverTime/);
  assert.match(APP, /it\.coverPoster = meta && meta\.coverPoster/);
  assert.match(APP, /it\.sendAsFile = !!\(meta && meta\.asFile\)/);
  assert.match(APP, /v\.poster = it\.coverPoster/);
  assert.match(APP, /if \(t === 'videoedit'\)/);
  assert.match(APP, /if \(tool === 'videoedit'\) \{ hideEmojiBar\(\); editVideoItem\(it, 'trim'\); return; \}/);
});

test('phase 3: stylesheet is token-only glass, RTL aware, 44px targets and reduced-motion friendly', () => {
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CSS, /\brgba?\(/);
  assert.doesNotMatch(CSS, /\bhsla?\(/);
  assert.doesNotMatch(CSS, /dashed/);
  assert.match(CSS, /--vde-glass:\s*color-mix\(in srgb, var\(--tg-surface\)/);
  assert.match(CSS, /backdrop-filter:\s*blur\(/);
  assert.match(CSS, /inset-inline|padding-inline|margin-inline/);
  assert.match(CSS, /\.vde-ov \.vde-ib\s*\{[\s\S]*?width:\s*44px[\s\S]*?height:\s*44px/);
  assert.match(CSS, /\.vde-ov \.vde-tool\s*\{[\s\S]*?height:\s*52px/);
  assert.match(CSS, /\.vde-ov \.vde-tl\s*\{[\s\S]*?touch-action:\s*none/);
  assert.match(CSS, /\.vde-ov \.vde-prog/);
  assert.match(CSS, /\.vde-ov \[hidden\]\s*\{\s*display:\s*none\s*!important/);
  assert.match(CSS, /prefers-reduced-motion:\s*reduce/);
  assert.match(CSS, /@media \(max-width: 719px\)/);
  assert.match(CSS, /\.attach-pv-tools \.attach-pv-tool\[hidden\]/);
});

test('phase 3: asset versions, service worker precache and static design board', () => {
  assert.ok(INDEX.indexOf('tg/video-editor.css') > INDEX.indexOf('style.css'), 'video-editor.css loads after style.css');
  assert.ok(INDEX.includes('video-editor.js?v=1'));
  assert.ok(INDEX.includes('tg/video-editor.css?v=1'));
  assert.ok(INDEX.includes('app.js?v=355'));
  assert.ok(SW.includes('/tg/video-editor.css?v=1'));
  assert.ok(SW.includes('/video-editor.js?v=1'));
  assert.ok(SW.includes('/app.js?v=355'));
  assert.ok(SW.includes("var CACHE = 'vortex-v529'"));
  assert.ok(!/\.tgs\?/.test(SW), 'never version .tgs requests');
  assert.ok(fs.existsSync(path.join(ROOT, 'design', 'video-editor', 'index.html')));
  assert.ok(fs.existsSync(path.join(ROOT, 'design', 'video-editor', 'style.css')));
  const board = read('design/video-editor/index.html');
  for (const word of ['برش', 'صدا', 'کاور', 'کیفیت', 'WebCodecs', 'لغو']) assert.ok(board.includes(word), 'board covers ' + word);
  const designCss = read('design/video-editor/style.css');
  assert.match(designCss, /\.timeline/);
  assert.match(designCss, /\.qual/);
  assert.match(designCss, /\.prog/);
});
