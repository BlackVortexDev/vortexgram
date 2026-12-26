// Stage 14 item 3 — toasts above composer + chip row with dynamic height,
// max one toast on the chat page.
// Run: node --test tests/stage14-toast.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('stage 14 · item 3: toast offset is measured dynamically above composer and chips', () => {
  const app = read('public/app.js');
  assert.ok(app.includes('function isChatToastContext()'), 'detects an open chat room');
  assert.ok(app.includes('function calcToastBottom()'), 'computes toast bottom dynamically');
  assert.ok(app.includes('function syncToastOffset()'), 'syncs the CSS variable');
  assert.ok(app.includes('function initToastLayout()'), 'installs live layout watchers');
  assert.ok(app.includes("for (const id of ['smart-replies', 'reply-bar', 'upload-bar', 'channel-bar', 'composer'])"), 'measures all bottom-docked chat chrome');
  assert.ok(app.includes('window.innerHeight - minTop + 12'), 'places toast 12px above the tallest bottom UI');
  assert.ok(app.includes("root.style.setProperty('--vx-toast-bottom', bottom + 'px')"), 'feeds the measured offset to CSS');
  assert.ok(app.includes("root.classList.add('vx-toast-chat')"), 'activates the chat toast positioning class');
  assert.ok(app.includes('visualViewport.addEventListener(\'resize\''), 'reacts to keyboard/viewport resize');
  assert.ok(app.includes('new ResizeObserver(scheduleToastOffset)'), 'reacts to composer/chips resizing');
  assert.ok(app.includes('new MutationObserver(scheduleToastOffset)'), 'reacts to chip row show/hide');
  assert.match(app, /initToastLayout\(\);\s+syncToastOffset\(\);/, 'toast() re-measures before showing');
  assert.ok(app.includes('function isSpacesToastContext()') && app.includes("document.querySelector('.vx-spaces-overlay .vx-space-dock')"), 'stage 15: toasts lift above the Spaces dock');
  assert.ok(app.includes("document.querySelectorAll('.vx-spaces-sheet-wrap')"), 'stage 15: toasts lift above Spaces sheets');
  const style = read('public/style.css');
  assert.match(style, /#toast\.vx-toast-chat\{bottom:var\(--vx-toast-bottom/, 'chat toast uses the measured variable');
  assert.match(style, /#toast\.vx-toast-chat\{[^}]*!important/, 'chat offset overrides legacy fixed offsets');
  assert.match(style, /@media \(prefers-reduced-motion: reduce\)\{#toast\.vx-toast-chat\{transition:none;\}\}/, 'reduced motion disables the slide transition');
});

test('stage 14 · item 3 + stage 15: global single toast with FIFO queue', () => {
  const app = read('public/app.js');
  assert.ok(app.includes('let _toastQueue = [];') && app.includes('let _toastActive = null;'), 'global queue state');
  assert.ok(app.includes('const TOAST_QUEUE_MAX = 24;'), 'queue is bounded');
  assert.ok(app.includes('if (!_toastActive) return _renderToast(entry);'), 'first toast renders immediately');
  assert.ok(app.includes('_toastQueue.push(entry);'), 'later toasts wait in FIFO order');
  assert.ok(app.includes('_dequeueToast();'), 'next toast starts when the active one finishes');
  assert.ok(app.includes('root.querySelectorAll(\'.toast\').forEach((n) => n.remove());'), 'render guarantees a single visible toast');
  assert.ok(!app.includes('live.length >= 3'), 'old 3-toast stacking cap removed');
  assert.ok(app.includes('TOAST_QUEUE_MAX'), 'queue cap present');
  const clearStart = app.indexOf('function clearToasts()');
  const clearFn = app.slice(clearStart, clearStart + 500);
  assert.ok(clearFn.includes('_toastQueue.length = 0;') && clearFn.includes('_toastActive = null;'), 'navigation clear resets visible + queued toasts');
  assert.match(app, /scheduleToastOffset\(\);\s+_armToastTimer\(entry\);/, 'offset refreshes after appending');
});
