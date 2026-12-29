'use strict';
// Stage 22 item 3 — size badge on small images (<140px) must shrink to fit and
// never be clipped by the rounded media frame.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');

test('stage22 item 3: small media gets an is-compact/is-small-media state from its rendered width', () => {
  assert.match(APP, /function fmtBytesShort\(n\)/, 'compact formatter exists');
  const badgeBlock = APP.slice(APP.indexOf('let sizeEl = holder.querySelector(\'.dl-size\')'), APP.indexOf('const reveal =', APP.indexOf('let sizeEl = holder.querySelector(\'.dl-size\')')));
  assert.match(badgeBlock, /const compact = width > 0 && width < 140;/, 'threshold is rendered width < 140px');
  assert.match(badgeBlock, /sizeEl\.classList\.toggle\('is-compact', compact\)/, 'badge gets compact class');
  assert.match(badgeBlock, /holder\.classList\.toggle\('is-small-media', compact\)/, 'holder gets small-media class');
  assert.match(badgeBlock, /new ResizeObserver\(syncSizeBadge\)\.observe\(holder\)|new ResizeObserver\(syncSizeBadge\); ro\.observe\(holder\)/, 're-evaluates on resize');
  assert.match(badgeBlock, /im\.addEventListener\('load', syncSizeBadge/, 're-evaluates when image loads');
  assert.match(badgeBlock, /sizeEl\.textContent = next|sizeEl\.textContent !== next/, 'switches between full and short labels');
  assert.match(APP, /function fmtBytesShort\(n\)[\s\S]*?' KB'[\s\S]*?' MB'[\s\S]*?' GB'/, 'short label uses KB/MB/GB');
});

test('stage22 item 3: short label stays readable with Persian digits and fits tiny frames', () => {
  const m = APP.match(/function fmtBytesShort\(n\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'fmtBytesShort source found');
  const ctx = { faNum: (v) => String(v).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]) };
  vm.runInNewContext(m[0] + '; globalThis.f = fmtBytesShort;', ctx);
  assert.strictEqual(ctx.f(0), '');
  assert.strictEqual(ctx.f(512 * 1024), '۵۱۲ KB');
  assert.strictEqual(ctx.f(1536 * 1024), '۱.۵ MB');
  assert.strictEqual(ctx.f(5 * 1024 * 1024), '۵ MB');
  assert.strictEqual(ctx.f(2.5 * 1024 * 1024 * 1024), '۲.۵ GB');
});

test('stage22 item 3: CSS keeps the badge inside narrow images and shrinks it below 140px', () => {
  assert.match(CSS, /\.vx-photo \.dl-size\.media-size \{[^}]*box-sizing: border-box;[^}]*max-width: calc\(100% - 12px\);[^}]*overflow: hidden;/, 'base badge is bounded and clip-safe');
  assert.match(CSS, /\.vx-photo\.is-small-media \.dl-size\.media-size,\s*\.vx-photo \.dl-size\.media-size\.is-compact \{[^}]*inset-inline-start: 3px;[^}]*bottom: 3px;[^}]*padding: 0 4px;[^}]*font-size: 9px;[^}]*max-width: calc\(100% - 6px\);/, 'small single image badge is compact and inside the frame');
  assert.match(CSS, /\.album-item \.dl-size\.media-size\.is-compact \{[^}]*bottom: 3px;[^}]*padding: 0 4px;[^}]*font-size: 9px;[^}]*max-width: calc\(100% - 6px\);/, 'album thumbnail badge is compact and inside the cell');
  assert.match(CSS, /\.album-item \.dl-size\.media-size \{[^}]*max-width: calc\(100% - 8px\);/, 'album badge base width is bounded');
});
