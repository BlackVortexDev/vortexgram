// Stage 15 item 2 — Spaces room UI: in-card host controls, one end-room action
// with host confirmation, explicit rail switch states in both themes.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('spaces room: speaker controls stay inside an auto-sized card without overflow', () => {
  const css = read('public/tg/spaces.css');
  const card = (css.match(/\.vx-space-card\s*\{[\s\S]*?\n\}/) || [''])[0];
  assert.ok(card.includes('inline-size: auto;'), 'card width grows with content');
  assert.ok(card.includes('block-size: auto;'), 'card height grows automatically');
  assert.ok(card.includes('min-inline-size: 104px;') && card.includes('max-inline-size: 100%;'), 'card stays bounded by the stage');
  const acts = (css.match(/\.vx-space-card-acts\s*\{[\s\S]*?\n\}/) || [''])[0];
  assert.ok(acts.includes('inline-size: 100%;') && acts.includes('flex-wrap: wrap;'), 'host action row stays inside the card and wraps if needed');
  assert.ok(acts.includes('min-inline-size: 0;'), 'actions can shrink inside the card');
  const js = read('public/spaces.js');
  assert.ok(js.includes('var acts = el(\'div\', \'vx-space-card-acts\');') && js.includes('card.appendChild(acts);'), 'host controls are appended inside the speaker card');
  assert.ok(js.includes('inline-size: 44px') || css.includes('inline-size: 44px;'), '44px touch targets preserved');
});

test('spaces room: end-room button exists once and asks the host to confirm', () => {
  const js = read('public/spaces.js');
  assert.ok(!js.includes('endTop'), 'duplicate header end button removed');
  assert.ok(!js.includes("dataset.a = 'end-top'"), 'legacy end-top button removed');
  assert.strictEqual((js.match(/dockBtn\('end'/g) || []).length, 1, 'exactly one end-room button is rendered');
  const fn = js.slice(js.indexOf('function endRoom()'), js.indexOf('function endRoom()') + 1800);
  assert.ok(fn.includes('if (!R || R.ending) return;'), 'duplicate clicks are locked');
  assert.ok(fn.includes("sp.host !== R.me"), 'only the host may end the room from the UI');
  assert.ok(fn.includes('window.VXShared.confirmDialog'), 'uses the in-app confirmation dialog');
  assert.ok(fn.includes("title: 'پایان اتاق؟'") && fn.includes('danger: true'), 'danger confirmation dialog content');
  assert.ok(fn.includes('if (!ok)') && fn.includes('R.ending = false'), 'cancel unlocks the action');
  assert.ok(fn.includes("wsSend({ type: 'space-end', spaceId: R.id })"), 'only sends space-end after confirmation');
  assert.ok(js.includes('if (R.ending) endBtn.disabled = true;'), 'button shows busy/disabled state');
});

test('spaces room: rail switches expose readable on/off states in day and night themes', () => {
  const js = read('public/spaces.js');
  const css = read('public/tg/spaces.css');
  assert.ok(js.includes('function toggleDockBtn('), 'toggle helper renders state chip');
  assert.ok(js.includes("var stateText = on ? 'روشن' : 'خاموش';"), 'explicit Persian on/off text');
  assert.ok(js.includes("b.setAttribute('aria-pressed', on ? 'true' : 'false');"), 'aria-pressed mirrors state');
  assert.ok(js.includes("toggleDockBtn('hand'") && js.includes("toggleDockBtn('mic'") && js.includes("toggleDockBtn('mute-all'"), 'hand, mic and mute-all use the toggle helper');
  assert.ok(js.includes("vx-spaces-toggle-state") && js.includes("vipState.dataset.state = chk.checked ? 'on' : 'off';"), 'VIP sheet switch also shows explicit state');
  assert.ok(css.includes('.vx-space-togglebtn.is-on') && css.includes('.vx-space-togglebtn.is-off'), 'rail switch on/off classes styled');
  assert.ok(css.includes('.vx-space-dstate') && css.includes('.vx-spaces-toggle-state[data-state="on"]'), 'state chip styles');
  assert.ok(css.includes('html[data-theme="day"] .vx-space-togglebtn.is-off') && css.includes('html[data-theme="night"] .vx-space-togglebtn.is-off'), 'explicit day and night rules');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'no gradients in spaces.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in spaces.css');
  for (const m of css.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    const val = m[1].trim();
    assert.ok(/^(var\(--tg-(glass|shadow)-|0\b|none\b|inset\b)/i.test(val), 'box-shadow token-only: ' + val);
  }
});
