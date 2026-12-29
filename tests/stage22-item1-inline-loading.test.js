'use strict';
// Stage 22 item 1 — inline keyboard loading polish.
// Verifies the loading contract that keeps geometry stable: label fades to
// opacity .25, corner icons fade out, the spinner is an absolutely positioned
// box-sized square centred with inset:0 + margin:auto, and no busy rule changes
// padding / border / width / min-height.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'tg', 'bot-cards.css'), 'utf8');
const JS = fs.readFileSync(path.join(ROOT, 'public', 'bot-cards.js'), 'utf8');

function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp('(?:^|\\n)' + escaped + '\\s*\\{([^}]*)\\}'));
  return m ? m[1] : '';
}

test('stage22 item 1: inline keyboard busy label fades to opacity .25', () => {
  const labelBusy = ruleBody(CSS, '.vx-ikb-btn.is-busy .vx-ikb-txt');
  assert.ok(labelBusy, 'busy label rule exists');
  assert.match(labelBusy, /opacity:\s*\.25\s*;/, 'busy label opacity is exactly .25');
  assert.doesNotMatch(labelBusy, /opacity:\s*\.4\b/, 'old .4 opacity removed');
  const label = ruleBody(CSS, '.vx-ikb-txt');
  assert.match(label, /text-overflow:\s*ellipsis/, 'label still ellipsizes');
  assert.match(label, /transition:\s*opacity/, 'label opacity transition smooth');
});

test('stage22 item 1: spinner is box-sized, centred and never overlaps corner icons', () => {
  const spin = ruleBody(CSS, '.vx-ikb-spin');
  assert.match(spin, /position:\s*absolute/, 'spinner is out of flow');
  assert.match(spin, /inset:\s*0/, 'spinner anchors to all edges');
  assert.match(spin, /margin:\s*auto/, 'margin auto centres the spinner');
  assert.match(spin, /box-sizing:\s*border-box/, 'border is inside the declared spinner box');
  assert.match(spin, /width:\s*18px/, 'spinner width is 18px');
  assert.match(spin, /height:\s*18px/, 'spinner height is 18px');
  assert.match(spin, /pointer-events:\s*none/, 'spinner cannot intercept taps');

  const iconBusy = CSS.match(/\.vx-ikb-btn\.is-busy\s+\.vx-ikb-ico,\s*\.vx-ikb-btn\.is-busy\s+\.vx-ikb-ok\s*\{([^}]*)\}/);
  assert.ok(iconBusy, 'busy icon/check rule exists');
  assert.match(iconBusy[1], /opacity:\s*0\s*;/, 'corner icons fade out during loading');

  const btn = ruleBody(CSS, '.vx-ikb-btn');
  assert.match(btn, /box-sizing:\s*border-box/, 'button box is border-box');
  assert.match(btn, /min-width:\s*0/, 'button can shrink inside the row');
  const busyBtn = ruleBody(CSS, '.vx-ikb-btn.is-busy');
  assert.ok(!/padding|width|min-width|border|font-size|min-height/.test(busyBtn),
    'busy button rule does not alter layout dimensions');
});

test('stage22 item 1: busy state is toggled in place without rebuilding the button', () => {
  const fn = JS.match(/function setBtnBusy\(btn, on\)\s*\{([\s\S]*?)\n  \}/);
  assert.ok(fn, 'setBtnBusy exists');
  const body = fn[1];
  assert.match(body, /classList\.add\('is-busy'\)/, 'adds is-busy');
  assert.match(body, /classList\.remove\('is-busy'\)/, 'removes is-busy');
  assert.match(body, /setAttribute\('aria-busy', 'true'\)/, 'sets aria-busy');
  assert.match(body, /sp\.hidden = false/, 'reveals existing spinner');
  assert.match(body, /sp2\.hidden = true/, 'hides spinner when done');
  assert.ok(!/createElement|replaceWith|removeChild|appendChild/.test(body),
    'loading state never rebuilds or resizes the button');
});

test('stage22 item 1: reduced motion still suppresses spinner animation', () => {
  const idx = CSS.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(idx >= 0, 'reduced motion block exists');
  const block = CSS.slice(idx, CSS.indexOf('@media', idx + 10) > 0 ? CSS.indexOf('@media', idx + 10) : undefined);
  // The earlier reduced-motion block (before inline keyboard) also governs; either way a rule must exist.
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.vx-ikb-spin[\s\S]*animation:\s*none/, 'spinner animation disabled');
});
