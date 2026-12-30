'use strict';
// Stage 23 phase 2 — full photo editor (crop, live filters, adjustments, pen,
// text, stickers, blur region, on-device upscale, EXIF/GPS strip, export
// quality estimates and send-as-file).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = read('public/app.js');
const PE = read('public/photo-editor.js');
const WORKER = read('public/photo-editor-worker.js');
const CSS = read('public/tg/photo-editor.css');
const INDEX = read('public/index.html');
const SW = read('public/sw.js');

test('phase 2: editor exposes the tool rail, per-tool panels and ratios from the design spec', () => {
  for (const tool of ['crop', 'filter', 'adjust', 'pen', 'text', 'sticker', 'blur', 'upscale']) {
    assert.ok(PE.includes("id: '" + tool + "'"), 'tool exists: ' + tool);
  }
  for (const ratio of ['free', "'1'", "'45'", "'169'", "'34'", "'916'", 'orig']) {
    assert.ok(PE.includes(ratio + (ratio.length === 1 ? '' : '')), 'ratio exists: ' + ratio);
  }
  const filters = PE.match(/\{ id: '([a-z]+)', label:/g) || [];
  assert.ok(filters.length >= 11, 'at least 11 filter presets (incl. original)');
  for (const pen of ['pen', 'marker', 'brush', 'neon', 'hilite']) assert.ok(PE.includes("id: '" + pen + "', label:"), 'pen type: ' + pen);
  assert.match(PE, /pe-panel-crop/);
  assert.match(PE, /pe-panel-filter/);
  assert.match(PE, /pe-panel-adjust/);
  assert.match(PE, /pe-panel-text/);
  assert.match(PE, /pe-panel-sticker/);
  assert.match(PE, /pe-panel-blur/);
  assert.match(PE, /pe-panel-upscale/);
  assert.match(PE, /data-panel=\"pen\"/);
});

test('phase 2: heavy pixel work runs in a Worker with OffscreenCanvas and a sync fallback', () => {
  assert.match(PE, /new Worker\('\/photo-editor-worker\.js\?v=1'\)/);
  assert.match(PE, /typeof OffscreenCanvas === 'undefined'/);
  assert.match(PE, /function peProcessSync\(/);
  assert.match(PE, /function peApplyParamsData\(/);
  assert.match(WORKER, /new OffscreenCanvas\(/);
  assert.match(WORKER, /getImageData\(/);
  assert.match(WORKER, /putImageData\(/);
  assert.match(WORKER, /transferToImageBitmap/);
  assert.match(WORKER, /m\.type !== 'process'/);
  // worker remains a classic script: no import/export syntax
  assert.doesNotMatch(WORKER, /^\s*(import|export)\s/m);
});

test('phase 2: live adjustments, filters, text/emoji objects, blur mask and two-finger rotation exist', () => {
  for (const key of ['brightness', 'contrast', 'saturation', 'warmth']) {
    assert.ok(PE.includes('data-adj=\"' + key + '\"'), 'adjustment slider: ' + key);
  }
  assert.match(PE, /pe-filter-intensity/);
  assert.match(PE, /peCombinedParams\(/);
  assert.match(PE, /IE_FILTER|peApplyParamsData\(img\.data/);
  assert.match(PE, /fontSizePx\(o\)/);
  assert.match(PE, /o\.type === 'emoji'/);
  assert.match(PE, /ctx\.setLineDash|setLineDash/);
  assert.match(PE, /activePts\.size === 2/);
  assert.match(PE, /startTwoFinger\(\)/);
  assert.match(PE, /destination-in/);
  assert.match(PE, /blur\(/);
  assert.match(PE, /pe-obj-del/);
});

test('phase 2: undo/redo, crop rotate/flip, EXIF/GPS stripping and orientation fix', () => {
  assert.match(PE, /function pushHistory\(/);
  assert.match(PE, /function undo\(/);
  assert.match(PE, /function redo\(/);
  assert.match(PE, /id=\"pe-undo\"/);
  assert.match(PE, /id=\"pe-redo\"/);
  assert.match(PE, /function rotate90\(/);
  assert.match(PE, /function flipAxis\(/);
  assert.match(PE, /function bakeCrop\(/);
  assert.match(PE, /createImageBitmap\(file, \{ imageOrientation: 'from-image' \}\)/);
  assert.match(PE, /function peReadExif\(/);
  assert.match(PE, /0x0112/);
  assert.match(PE, /0x8825/);
  assert.match(PE, /hasGps/);
  assert.match(PE, /EXIF\/GPS/);
});

test('phase 2: on-device upscale, real size estimates per quality and send-as-file metadata', () => {
  assert.match(PE, /window\.VXUpscaler\.planUpscale/);
  assert.match(PE, /window\.VXUpscaler\.run\(/);
  assert.match(PE, /pe-prog-cancel/);
  assert.match(PE, /PE_QUALITIES = \[/);
  for (const q of ['auto', 'hd', 'orig']) assert.ok(PE.includes("id: '" + q + "'"), 'quality: ' + q);
  assert.match(PE, /canvas\.toBlob/);
  assert.match(PE, /peBytes\(blob\.size\)/);
  assert.match(PE, /pe-asfile/);
  assert.match(PE, /onDone\(blob, nm, \{ asFile: sendAsFile, quality: exportQuality/);
});

test('phase 2: app treats editor output as final bytes and forces file kind when send-as-file is on', () => {
  assert.match(APP, /openPhotoEditor\(it\.file, \(blob, nm, meta\) =>/);
  assert.match(APP, /it\.editorEncoded = !!\(meta && meta\.quality\)/);
  assert.match(APP, /it\.sendAsFile = !!\(meta && meta\.asFile\)/);
  assert.match(APP, /if \(it\.upscaled \|\| it\.editorEncoded\) \{ \/\* keep chosen bytes \*\/ \}/);
  assert.match(APP, /const keepOrig = !!\(prefs\.original \|\| prefs\.compress === false \|\| prefs\.compress === 0 \|\| it\.sendAsFile\)|const keepOrig = !!\(prefs\.original \|\| !prefs\.compress \|\| it\.sendAsFile\)/);
  assert.match(APP, /const mediaAll = items\.every\(\(it\) => isMediaFile\(it\.file\) && !it\.sendAsFile\)/);
  assert.match(APP, /tool === 'crop' \|\| tool === 'pen' \|\| tool === 'filter' \|\| tool === 'text' \|\| tool === 'emoji'/);
  assert.match(APP, /const startTool = editId === 'crop' \? 'crop' : editId === 'pen' \? 'pen' : editId === 'text' \? 'text' : editId === 'emoji' \? 'sticker' : 'filter'/);
});

test('phase 2: stylesheet is token-only, glass-based, RTL aware, 44px targets and reduced-motion friendly', () => {
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CSS, /\brgba?\(/);
  assert.doesNotMatch(CSS, /\bhsla?\(/);
  assert.doesNotMatch(CSS, /dashed/);
  assert.match(CSS, /--pe-glass:\s*color-mix\(in srgb, var\(--tg-surface\)/);
  assert.match(CSS, /backdrop-filter:\s*blur\(/);
  assert.match(CSS, /inset-inline|padding-inline|margin-inline/);
  assert.match(CSS, /\.pe-ov \.pe-ib\s*\{[\s\S]*?width:\s*44px[\s\S]*?height:\s*44px/);
  assert.match(CSS, /\.pe-ov \.pe-color[\s\S]*?inline-size:\s*30px[\s\S]*?block-size:\s*30px/);
  assert.match(CSS, /\.pe-ov \[hidden\]\s*\{\s*display:\s*none\s*!important/);
  assert.match(CSS, /prefers-reduced-motion:\s*reduce/);
  assert.match(CSS, /@media \(max-width: 719px\)/);
});

test('phase 2: stylesheet and worker are precached, versions bumped and design board committed', () => {
  assert.ok(INDEX.indexOf('tg/photo-editor.css') > INDEX.indexOf('style.css'), 'photo-editor.css loads after style.css');
  assert.ok(INDEX.includes('photo-editor.js?v=12'));
  assert.ok(SW.includes('/tg/photo-editor.css?v=1'));
  assert.ok(SW.includes('/photo-editor-worker.js?v=1'));
  assert.ok(SW.includes('/photo-editor.js?v=12'));
  assert.ok(SW.includes("var CACHE = 'vortex-v528'"));
  assert.ok(fs.existsSync(path.join(ROOT, 'design', 'photo-editor', 'index.html')));
  assert.ok(fs.existsSync(path.join(ROOT, 'design', 'photo-editor', 'style.css')));
  const SW_JS = read('public/sw.js');
  assert.ok(!/\.tgs\?/.test(SW_JS), 'never version .tgs requests');
});
