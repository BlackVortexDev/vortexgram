// Stage 16 item 2: reactions + threads (long-press glass reaction bar with
// spring + haptics, action menu with save-as-doc, multi-reaction counters and
// who-reacted list, full-screen animated reactions with reduced-motion,
// full-screen mobile thread sheet, participant-only thread notifications).
// Run: node --test --test-concurrency=1 tests/stage16-reactions-threads.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('stage16 reactions: long-press glass bar, action menu, multi-reactions, who-reacted, full-screen FX', () => {
  const app = read('public/app.js');
  const css = read('public/tg/threads.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const menu = read('public/tg/menu.js');

  // Long-press replaces auto multi-select with a floating glass reaction bar
  // plus the action menu (reply / thread / edit / pin / forward / save-as-doc).
  assert.ok(app.includes('function lpStart(e)'), 'long-press handler present');
  assert.ok(app.includes('openReactionFloat(m, bubble, point)'), 'long-press opens reaction bar');
  assert.ok(app.includes('class="vx-react-float"') || app.includes("className = 'vx-react-float'"), 'floating bar element');
  assert.ok(app.includes('function openLongPressMenu'), 'long-press menu');
  for (const label of ['پاسخ', 'پاسخ در رشته', 'ویرایش', 'فوروارد', 'ذخیره به‌عنوان سند']) {
    assert.ok(app.includes("label: '" + label + "'"), 'menu item: ' + label);
  }
  assert.ok(app.includes('function saveMessageAsDoc'), 'save-as-doc action');
  assert.ok(app.includes("api('/api/docs', { method: 'POST'"), 'save-as-doc posts to docs API');
  assert.ok(app.includes('vxHaptic('), 'haptic helper');
  assert.ok(app.includes('navigator.vibrate'), 'haptic uses vibration API');
  assert.ok(app.includes('transition: transform 420ms cubic-bezier(.34, 1.56, .64, 1)') || css.includes('cubic-bezier(.34, 1.56, .64, 1)'), 'spring animation');
  assert.ok(css.includes('.vx-react-float') && css.includes('.vx-rf-btn'), 'floating bar styles');
  assert.ok(css.includes('min-block-size: 44px'), '44px touch targets');
  assert.ok(menu.includes("closest('.vx-react-float')"), 'action menu stays open while using the reaction bar');

  // Multiple reactions with counters + who-reacted list
  assert.ok(app.includes('class="reac-count"') && app.includes('users.length'), 'reaction counters');
  assert.ok(app.includes('function showReactionsSheet'), 'who-reacted sheet');
  assert.ok(app.includes("headTitle.textContent = 'چه کسی واکنش داد؟'"), 'who-reacted title');
  assert.ok(app.includes('rs-group-head') && app.includes('rs-group-count'), 'grouped who-reacted list');
  assert.ok(app.includes('VXReactions = {') && app.includes('showWho: showReactionsSheet'), 'shared reactions API');

  // Full-screen animated reactions for specific emojis, disabled on reduced motion
  assert.ok(app.includes('const VX_REACTION_FX'), 'specific emoji map');
  assert.ok(app.includes("'❤️': 'hearts'") && app.includes("'🔥': 'fire'"), 'specific emojis');
  assert.ok(app.includes('function playReactionFx'), 'full-screen FX function');
  assert.ok(app.includes('if (vxReducedMotion()) return false;'), 'FX respects reduced motion');
  assert.ok(app.includes('vx-rfx-item') && app.includes('fx-'), 'FX layer classes');
  assert.ok(css.includes('.vx-reaction-fx') && css.includes('@keyframes vxRfxFloat'), 'FX animation styles');
  assert.ok(/prefers-reduced-motion: reduce[\s\S]*\.vx-rfx-item/.test(css), 'FX respects reduced motion in CSS');
  assert.ok(app.includes('playReactionFx(em)'), 'toggleReaction plays full-screen FX');
  assert.ok(read('public/threads.js').includes('VXReactions.playFx'), 'threads plays shared FX');

  // versions + CSP-safe asset wiring
  assert.ok(html.includes('tg/threads.css?v=2'), 'threads.css bumped');
  assert.ok(html.includes('threads.js?v=2'), 'threads.js bumped');
  assert.ok(html.includes('tg/menu.js?v=10') && html.includes('tg/menu.css?v=8'), 'menu assets bumped');
  assert.ok(sw.includes('/tg/threads.css?v=2') && sw.includes('/threads.js?v=2'), 'SW shell matches');
  assert.ok(sw.includes('/tg/menu.js?v=10') && sw.includes('/tg/menu.css?v=8'), 'SW menu shell matches');

  // css constraints (token-only, no gradients/colour literals)
  assert.ok(!/linear-gradient|radial-gradient/.test(css), 'no gradients in threads.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in threads.css');
});

test('stage16 threads: full-screen mobile sheet and participant-only notifications', () => {
  const app = read('public/app.js');
  const threads = read('public/threads.js');
  const css = read('public/tg/threads.css');
  const server = read('server.js');

  // Mobile thread panel is full-screen
  assert.ok(threads.includes('vx-thread-panel'), 'thread panel');
  assert.ok(/@media \(max-width: 767px\)[\s\S]*?\.vx-thread-panel[\s\S]*?block-size: 100dvh/.test(css), 'mobile full-screen sheet');
  assert.ok(/@media \(max-width: 767px\)[\s\S]*?\.vx-thread-panel[\s\S]*?border-radius: 0/.test(css), 'mobile full-screen corners');

  // Reply counter under root + live update from thread-updated
  assert.ok(app.includes('state.threadCounts') && app.includes('threadCounts: {}'), 'thread count cache');
  assert.ok(app.includes('applyReplyBadge') && app.includes("case 'thread-updated'"), 'thread-updated updates reply chip');
  assert.ok(css.includes('.vx-th-reac') && threads.includes('window.VXReactions.showWho'), 'thread reaction who list');
  assert.ok(threads.includes('window.VXReactions.playFx'), 'thread live reactions play FX');

  // Server computes participant list for thread replies only
  assert.ok(server.includes('let replyTo, threadRootId, threadNotify'), 'server derives threadNotify');
  assert.ok(server.includes('threadNotify = Array.from(seed)'), 'participant list computed');
  assert.ok(server.includes('replyTo, threadRootId, threadNotify,'), 'threadNotify attached to message');

  // Client notifies only thread participants (mentions still win)
  assert.ok(app.includes('function threadNotifyAllowed(m)'), 'participant gate');
  assert.ok(app.includes('if (!threadNotifyAllowed(m)) return;'), 'gate applied to notifications');
  assert.ok(app.includes("m.threadNotify.indexOf(me) >= 0"), 'allows participants');
  assert.ok(app.includes("c.includes('@' + me)"), 'direct mention bypass');
});

test('stage16 docs API: save-as-doc payload shape accepted', () => {
  const server = read('server.js');
  assert.ok(server.includes("app.post('/api/docs', auth"), 'docs create endpoint');
  assert.ok(server.includes('markdown') && server.includes('title'), 'docs accepts title/markdown');
});
