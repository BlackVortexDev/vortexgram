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
  const style = read('public/style.css');
  assert.match(style, /#toast\.vx-toast-chat\{bottom:var\(--vx-toast-bottom/, 'chat toast uses the measured variable');
  assert.match(style, /#toast\.vx-toast-chat\{[^}]*!important/, 'chat offset overrides legacy fixed offsets');
  assert.match(style, /@media \(prefers-reduced-motion: reduce\)\{#toast\.vx-toast-chat\{transition:none;\}\}/, 'reduced motion disables the slide transition');
});

test('stage 14 · item 3: chat page shows at most one toast at a time', () => {
  const app = read('public/app.js');
  const start = app.indexOf('function toast(m, type, opts)');
  const fn = app.slice(start, start + 4200);
  assert.ok(fn.includes('if (isChatToastContext()) {'), 'chat branch exists');
  assert.ok(fn.includes("root.querySelectorAll('.toast').forEach((n) => n.remove())"), 'chat branch clears every visible toast');
  assert.ok(fn.includes('if (live.length >= 3)'), 'non-chat pages keep the 3-toast cap');
  assert.match(app, /scheduleToastOffset\(\);\s+if \(!opts\.persistent\)/, 'offset refreshes after appending');
});
