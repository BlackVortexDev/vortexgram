// Stage 12 — toast behaviour regression tests (static client/CSS assertions).
// Run: node --test tests/toasts.test.js
// Covers duplicate-toast prevention, dedupe/cap, clear-on-navigation,
// safe-area/keyboard/bottom-nav positioning and the identity-editor status fix.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('toasts: dedupe, cap, clear on navigation, keyboard/safe-area positioning and no duplicate identity status', () => {
  const app = read('public/app.js');
  const css = read('public/style.css');
  const glass = read('public/tg/glass.css');
  const identity = read('public/identity.js');

  // 1) global clear helper wired to navigation / overlays
  assert.ok(app.includes('function clearToasts()'), 'clearToasts() helper exists');
  assert.ok(app.includes('window.clearToasts = clearToasts'), 'clearToasts is exposed');
  const clearCalls = (app.match(/clearToasts\(\)/g) || []).length;
  assert.ok(clearCalls >= 5, 'clearToasts() called from navigation/overlay transitions (got ' + clearCalls + ')');
  const around = (name) => {
    const i = app.indexOf('function ' + name);
    assert.ok(i >= 0, name + ' exists');
    return app.slice(i, i + 2600);
  };
  assert.ok(around('switchNav').includes('clearToasts()'), 'switching tabs clears toasts');
  assert.ok(around('openRoom').includes('clearToasts()'), 'opening a room clears toasts');
  assert.ok(around('openOwnProfile').includes('clearToasts()'), 'opening own profile clears toasts');
  assert.ok(around('vxOverlayOpen').includes('clearToasts()'), 'opening an overlay clears toasts');
  assert.ok(around('vxOverlayClose').includes('clearToasts()'), 'closing an overlay clears toasts');

  // 2) duplicate suppression by trimmed text/id + global single-toast queue
  assert.ok(app.includes('const msgKey = msg.trim()'), 'toast dedupe key is the trimmed text');
  assert.ok(app.includes('el.dataset.toastMsg = entry.msg'), 'toast stores its message for dedupe');
  assert.ok(app.includes('const sameEntry = (e) =>'), 'active/queued duplicates coalesce');
  assert.ok(app.includes('if (_toastQueue.some(sameEntry)) return null;'), 'queued duplicate ignored');
  assert.ok(app.includes('TOAST_QUEUE_MAX = 24'), 'queue bounded');
  assert.ok(!app.includes('live.length >= 3'), 'no multi-toast stacking anywhere');
  assert.ok(read('public/tg/spaces.css').includes('.vx-space-dock'), 'Spaces dock selector measured for toast offset');

  // 3) positioning above bottom nav, safe-area and mobile keyboard
  assert.ok(css.includes('body.has-bottom-nav #toast') && css.includes('--bottom-nav-h'), 'toast sits above the bottom nav');
  assert.ok(css.includes('body.keyboard-open #toast'), 'toast lifts above the mobile keyboard');
  assert.ok(css.includes('--keyboard-h') && css.includes('env(safe-area-inset-bottom, 0px)'), 'toast respects keyboard height and safe area');
  assert.ok(glass.includes('body.keyboard-open #toast') && glass.includes('--keyboard-h'), 'glass overrides keep keyboard-aware toast positioning');

  // 4) identity save shows a short inline status + a single toast (no duplicate wording)
  assert.ok(identity.includes("setStatus(o, 'ذخیره شد ✓', true)"), 'inline save status is the short variant');
  const dupes = (identity.match(/کارت هویت ذخیره شد/g) || []).length;
  assert.strictEqual(dupes, 1, 'the «کارت هویت ذخیره شد» text appears once (toast only)');
  assert.ok(identity.includes("say('کارت هویت ذخیره شد')"), 'save still shows the confirmation toast');
});
