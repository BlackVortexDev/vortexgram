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
