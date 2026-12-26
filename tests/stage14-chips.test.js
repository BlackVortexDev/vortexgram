// Stage 14 item 2 — quick-reply chip sizing, smooth horizontal scroll and edge fades.
// Run: node --test tests/stage14-chips.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('stage 14 · item 2: chips cap at 80vw with ellipsis and never clip', () => {
  const css = read('public/tg/smart.css');
  const chip = css.slice(css.indexOf('.smart-chip {'), css.indexOf('.smart-chip::before'));
  assert.match(chip, /max-inline-size:\s*min\(80vw,\s*100%\)/, 'chip width is capped at 80% of the viewport');
  assert.match(chip, /min-inline-size:\s*0/, 'chip can shrink inside the row');
  const txt = css.slice(css.indexOf('.smart-chip-txt {'), css.indexOf('.smart-chip.is-skel'));
  assert.match(txt, /overflow:\s*hidden/, 'label clips inside the chip');
  assert.match(txt, /text-overflow:\s*ellipsis/, 'long labels end with an ellipsis');
  assert.match(txt, /white-space:\s*nowrap/, 'labels stay on one line');
  assert.match(txt, /min-inline-size:\s*0/, 'label can shrink');
});

test('stage 14 · item 2: row scrolls smoothly with token-driven edge fades', () => {
  const css = read('public/tg/smart.css');
  const tokens = read('public/tg/tokens.css');
  const row = css.slice(css.indexOf('.smart-replies-row {'), css.indexOf('.smart-chip {'));
  assert.match(row, /overflow-x:\s*auto/, 'horizontal scroll container');
  assert.match(row, /-webkit-overflow-scrolling:\s*touch/, 'momentum scrolling on touch');
  assert.match(row, /scroll-behavior:\s*smooth/, 'smooth scrolling');
  assert.match(row, /scroll-snap-type:\s*x proximity/, 'snap scrolling');
  assert.match(row, /padding:\s*3px 4px/, 'room for focus rings without clipping');
  assert.match(css, /\.smart-replies-row\.fade-left\s*\{[^}]*mask-image:\s*var\(--tg-chips-fade-left\)/s);
  assert.match(css, /\.smart-replies-row\.fade-right\s*\{[^}]*mask-image:\s*var\(--tg-chips-fade-right\)/s);
  assert.match(css, /\.smart-replies-row\.fade-left\.fade-right\s*\{[^}]*mask-image:\s*var\(--tg-chips-fade-both\)/s);
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'smart.css stays gradient-literal free');
  for (const t of ['--tg-chips-fade-left', '--tg-chips-fade-right', '--tg-chips-fade-both']) {
    assert.ok(tokens.includes(t + ':'), 'token declared: ' + t);
  }
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.smart-replies-row\s*\{\s*scroll-behavior:\s*auto/, 'reduced motion disables smooth scroll');
});

test('stage 14 · item 2: JS toggles edge fades by real overflow and direction', () => {
  const js = read('public/smart.js');
  assert.ok(js.includes('function updateRowFades(row)'), 'fade updater exists');
  assert.ok(js.includes('row.scrollWidth - row.clientWidth'), 'measures real overflow');
  assert.ok(js.includes("getComputedStyle(row).direction === 'rtl'"), 'handles RTL');
  assert.ok(js.includes("classList.toggle('fade-right', fadeRight)") && js.includes("classList.toggle('fade-left', fadeLeft)"), 'toggles physical edge classes');
  assert.ok(js.includes('function bindRowScroll(row)'), 'row scroll binding exists');
  assert.ok(js.includes('ResizeObserver'), 'recomputes on resize');
  assert.ok(js.includes('bindRowScroll(row)') && js.includes('bindRowScroll(list)'), 'bound for skeleton and real chips');
  assert.ok(js.includes('S.chips.rowRO.disconnect()'), 'observer cleaned up on hide/re-render');
});
