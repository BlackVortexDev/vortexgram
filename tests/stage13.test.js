// Stage 13 regression tests — chat list previews/spacing, folder tab badges,
// story viewer chrome, viewers sheet and on-device smart features.
// Run: node --test tests/stage13.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('stage 13 · item 2: empty folder badges stay hidden and labels/counts stay correct', () => {
  const polish = read('public/tg/polish.css');
  const app = read('public/app.js');
  const badge = polish.indexOf('.vx-folder .cnt {');
  const hidden = polish.indexOf('.vx-folder .cnt[hidden]');
  assert.ok(badge >= 0, 'folder count badge rule exists');
  assert.ok(hidden > badge, 'hidden badge override comes after the display rule');
  assert.match(polish.slice(hidden, hidden + 260), /display:\s*none\s*!important/, 'hidden count badge wins over !important inline-flex');
  assert.ok(app.includes("cnt.hidden = !n"), 'updateFolderCounts hides zero counts');
  assert.ok(app.includes("'<span class=\"cnt\"' + (n ? '' : ' hidden')"), 'renderFolderBar marks zero counts hidden');
  for (const label of ['همه', 'خوانده‌نشده', 'خصوصی', 'گروه‌ها', 'کانال‌ها', 'ربات‌ها']) {
    assert.ok(app.includes("label: '" + label + "'"), 'smart folder label present: ' + label);
  }
});

test('stage 13 · item 3: viewer top scrim, separated caption and clearer glass reply bar', () => {
  const js = read('public/stories.js');
  const css = read('public/tg/stories.css');
  const tokens = read('public/tg/tokens.css');

  // markup: the top bar is a gradient scrim, not a .vx-sg glass band; caption
  // and reply bar no longer share the generic glass helper.
  assert.ok(js.includes('<div class="vx-story-top">') && !js.includes('vx-story-top vx-sg'), 'top bar has its own scrim, not vx-sg');
  assert.ok(js.includes('<div class="vx-story-caption hidden"') && !js.includes('vx-story-caption vx-sg'), 'caption separated from glass helper');
  assert.ok(js.includes('<form class="vx-story-reply"') && !js.includes('vx-story-reply vx-sg'), 'reply bar styled on its own');

  // CSS: token-driven gradient (no literal gradients in stories.css)
  assert.match(css, /\.vx-story-top\s*\{[^}]*min-block-size:\s*132px[^}]*background:\s*var\(--tg-story-top-scrim\)/s, 'top scrim is 132px tall and token-driven');
  assert.match(css, /\.vx-story-caption\s*\{[^}]*background:\s*var\(--tg-story-caption-bg\)/s, 'caption has its own surface');
  assert.match(css, /\.vx-story-reply\s*\{[^}]*background:\s*var\(--tg-story-reply-bg\)/s, 'reply bar has a clearer glass surface');
  assert.match(css, /\.vx-story-reply\s*\{[^}]*inset 0 0 0 1px var\(--tg-story-reply-edge\)/s, 'reply bar gets a clearer edge');

  // tokens exist for dark, day and prefers-light
  const topCount = (tokens.match(/--tg-story-top-scrim:/g) || []).length;
  const replyCount = (tokens.match(/--tg-story-reply-bg:/g) || []).length;
  assert.ok(topCount >= 3 && replyCount >= 3, 'scrim and reply tokens declared for all theme blocks');
  assert.ok(/--tg-story-top-scrim:\s*linear-gradient\(180deg/.test(tokens), 'scrim token is a vertical gradient');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'stories.css remains gradient-literal free');
});

test('stage 13 · item 4: viewers sheet merges reactions per viewer and clears the safe area', () => {
  const js = read('public/stories.js');
  const css = read('public/tg/stories.css');
  const i = js.indexOf('function buildViewersPanel');
  const j = js.indexOf('/* delete (two-step) */', i);
  const panel = js.slice(i, j);
  assert.ok(i >= 0 && j > i, 'buildViewersPanel located');
  assert.ok(panel.includes('byUser') && panel.includes('reactByUser'), 'panel merges viewers and reactors by username');
  assert.ok(panel.includes('vx-story-react-badge') && panel.includes("aria-label', 'واکنش '"), 'reaction shown as a badge on the single viewer row');
  assert.ok(!panel.includes('vx-story-viewers-sub') && !panel.includes("'واکنش‌ها'"), 'no duplicate reactions section');
  // summary counter + chips are rendered before the list
  assert.ok(panel.indexOf('vx-story-viewers-head') < panel.indexOf('vx-story-viewers-list'), 'summary header sits above the list');
  assert.ok(panel.indexOf('vx-story-viewers-reacts') < panel.indexOf('vx-story-viewers-list'), 'reaction summary chips sit above the list');
  assert.match(css, /\.vx-story-viewers\s*\{[^}]*padding:\s*10px 10px calc\(16px \+ env\(safe-area-inset-bottom, 0px\)\)/s, 'sheet keeps safe-area + 16px bottom padding');
});
