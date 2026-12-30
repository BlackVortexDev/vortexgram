'use strict';
// Stage 24 — chat list & conversation refresh (Liquid Glass, Stage 24).
// Static guarantees for Section 1 (brand/install), Section 2 (chat list),
// Section 3 (conversation) and Section 4 (quality/design system).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = read('public/app.js');
const STAGE = read('public/stage24.js');
const CSS = read('public/tg/stage24.css');
const PWA = read('public/pwa.js');
const BRAND = read('public/brand.js');
const INDEX = read('public/index.html');
const SW = read('public/sw.js');
const SERVER = read('server.js');
const MANIFEST = read('public/manifest.json');

test('section 1: one brand name across UI, manifest, identity and server', () => {
  assert.ok(BRAND.includes("var BRAND_NAME = 'VortexGram'"), 'brand.js is the single source');
  assert.ok(BRAND.includes('window.VX_BRAND_NAME = BRAND_NAME'));
  assert.ok(BRAND.includes('[data-vx-brand]'), 'brand is applied to marked nodes');
  assert.ok(SERVER.includes("const BRAND_NAME = 'VortexGram'"), 'server brand constant');
  const manifest = JSON.parse(MANIFEST);
  assert.ok(manifest.name.includes('VortexGram') && manifest.short_name === 'VortexGram');
  assert.ok(INDEX.includes('<title>VortexGram — پیام‌رسان</title>'));
  assert.ok(INDEX.includes('property="og:title" content="VortexGram"'));
  assert.ok(!/URIDOX/i.test(INDEX), 'no old brand in index.html');
  assert.ok(!/URIDOX/i.test(MANIFEST), 'no old brand in manifest');
  for (const f of ['public/landing.html', 'public/privacy.html', 'public/terms.html']) {
    assert.ok(!/URIDOX/i.test(read(f)), 'no old brand in ' + f);
  }
  assert.ok(INDEX.indexOf('brand.js?v=1') < INDEX.indexOf('theme-boot.js'), 'brand loads before theme boot');
});

test('section 1: install chip is visits-gated, in-flow and dismissible for 30 days', () => {
  assert.match(PWA, /var VISIT_KEY = 'vx_pwa_visits'/);
  assert.match(PWA, /var DISMISS_KEY = 'vx_pwa_dismissed_until'/);
  assert.match(PWA, /var INSTALLED_KEY = 'vx_pwa_installed'/);
  assert.match(PWA, /var DISMISS_MS = 30 \* 24 \* 60 \* 60 \* 1000/);
  assert.match(PWA, /sessionStorage\.getItem\('vx_pwa_counted'\)/);
  assert.match(PWA, /function brand\(\) \{ return window\.VX_BRAND_NAME \|\| 'VortexGram'; \}/);
  assert.match(PWA, /document\.querySelector\('#chat-list-column \.cl-top'\)/, 'chip lives inside the list header flow');
  assert.ok(/#pwa-banner\.pwa-chip\s*\{[\s\S]*?position:\s*static/.test(CSS), 'chip is in-flow, never an overlay');
  assert.ok(!/\.pwa-banner\s*\{[^}]*position:\s*fixed/.test(CSS));
});

test('section 2: chat list enhancements are wired', () => {
  assert.ok(INDEX.includes('tg/stage24.css?v=2') && INDEX.includes('stage24.js?v=2'));
  assert.ok(INDEX.indexOf('tg/stage24.css') > INDEX.indexOf('style.css'));
  assert.ok(INDEX.includes('app.js?v=356'));
  assert.ok(INDEX.includes('pwa.js?v=11'));
  assert.ok(INDEX.indexOf('stage24.js') > INDEX.indexOf('pwa.js'), 'stage24.js runs after pwa.js');
  // smart time: today clock / yesterday word / compact date
  assert.match(APP, /function fmtChatTime\(t\)/);
  assert.match(APP, /const time = r\.lastTime \? fmtChatTime\(r\.lastTime\) : '';/);
  assert.match(APP, /return hh \+ ':' \+ mm;/);
  assert.match(APP, /return 'دیروز';/);
  // virtualiser threshold + fixed row height
  assert.match(STAGE, /var VROW = 74;/);
  assert.match(STAGE, /rows\.length < 140/);
  assert.match(STAGE, /renderVirtualWindow/);
  assert.match(STAGE, /s24-vspacer/);
  // swipe extras, long press menu, pull to search, invite empty state
  assert.match(STAGE, /addSwipeAction\(end, 's24-pin'/);
  assert.match(STAGE, /addSwipeAction\(end, 's24-del'/);
  assert.match(STAGE, /openChatMenu\(ev, rid\)/);
  assert.match(STAGE, /initPullSearch/);
  assert.match(STAGE, /s24-empty-cta/);
  assert.match(STAGE, /شروع چت/);
  // folder chips target the real tab buttons
  assert.ok(CSS.includes('#chat-list-column .cl-tabs button'));
  assert.ok(CSS.includes('#chat-list-column .cl-tabs [aria-selected="true"]'));
  // avatars from DM contacts and muted badge grey
  assert.match(APP, /else if \(u && u\.avatar\) avatar = u\.avatar;/);
  assert.match(APP, /else if \(r\.avatar\) \{\s*avSrc = r\.avatar;/);
  assert.match(CSS, /\.ci-badge[^{]*\{[\s\S]*?/);
  // unread badge grey when muted is covered through muted color-mix
  assert.match(CSS, /muted/);
});

test('section 3: conversation grouping, separators, FAB, previews and composer', () => {
  assert.match(APP, /function applyMsgGrouping/);
  assert.match(STAGE, /grp-first/);
  assert.match(STAGE, /grp-only/);
  assert.match(STAGE, /s24-sender/);
  assert.match(STAGE, /senderColorClass/);
  for (let i = 0; i < 6; i++) assert.ok(CSS.includes('.s24-c' + i), 'sender colour ' + i);
  assert.match(STAGE, /\/api\/link-preview\?url=/);
  assert.match(STAGE, /s24-link-card/);
  assert.match(STAGE, /s24-link-img/);
  assert.match(STAGE, /unread-sep/);
  assert.match(STAGE, /s24-jump/);
  assert.match(APP, /scroll-fab/);
  assert.match(APP, /sf-badge/);
  assert.match(CSS, /#scroll-fab \.sf-badge/);
  assert.match(STAGE, /composer-send/);
  assert.match(CSS, /#composer #composer-mic/);
  assert.match(CSS, /#composer #composer-send/);
  assert.match(STAGE, /groupSenderName/);
  assert.match(STAGE, /typingText/);
  // day separator sticks under the floating header (clearance subtracted)
  assert.match(CSS, /#messages \.day-sep \{[\s\S]*?position: sticky;[\s\S]*?top: calc\(8px - var\(--tg-lg-clearance, 76px\)\)/);
  assert.match(CSS, /#messages \.day-sep > span \{[\s\S]*?background: transparent !important/);
  // bubbles: content-sized capped width + grouped corners
  assert.match(CSS, /width: max-content;[\s\S]*?max-width: min\(84%, 560px\)/);
  assert.match(CSS, /#messages \.msg\.grp-first \{ margin-top: 8px !important; \}/);
  assert.ok(CSS.includes('.voice-wave') && CSS.includes('.voice-speed') && CSS.includes('.voice-tr'));
  // header live typing / member subtitle
  assert.match(APP, /const ok = roomVerified|roomVerified\(state\.room\)/);
  assert.match(APP, /' عضو'/);
});

test('section 4: design system, a11y, RTL and reduced motion', () => {
  const tokens = read('public/tg/tokens.css');
  assert.ok(tokens.length > 0);
  assert.ok(CSS.includes('--s24-r-sheet: 28px;'));
  assert.ok(CSS.includes('--s24-r-tile: 12px;'));
  assert.ok(CSS.includes('--s24-r-pill: 999px;'));
  assert.ok(CSS.includes('--s24-fs-11: 11px;') && CSS.includes('--s24-fs-13: 13px;') && CSS.includes('--s24-fs-17: 17px;'));
  assert.ok(CSS.includes('--s24-accent: var(--tg-accent);'));
  assert.match(CSS, /prefers-reduced-motion: reduce/);
  assert.match(CSS, /inset-inline|padding-inline|margin-inline|border-start-start/);
  assert.match(CSS, /focus-visible/);
  assert.match(STAGE, /aria-label/);
  assert.match(CSS, /min-height: 44px/);
  assert.ok(!/dashed/.test(CSS), 'no dashed borders');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(CSS.replace(/\/\*[\s\S]*?\*\//g, '')), 'no raw hex colours in stage24.css');
  assert.ok(!/rgba?\(\s*\d/.test(CSS.replace(/\/\*[\s\S]*?\*\//g, '')), 'no raw rgb colours in stage24.css');
  // layout stability: header overlays list instead of double-reserving space
  assert.match(CSS, /#chat-list-column \.cl-top \{[\s\S]*?position: absolute !important;/);
  assert.ok(!/#chat-list-column \.cl-top \{[^}]*position: sticky/.test(CSS));
});

test('shipping: service worker precache, cache bump and design board', () => {
  assert.ok(SW.includes("var CACHE = 'vortex-v530'"));
  for (const asset of ['/brand.js?v=1', '/tg/stage24.css?v=2', '/stage24.js?v=2', '/pwa.js?v=11', '/app.js?v=356']) {
    assert.ok(SW.includes(asset), 'SW precaches ' + asset);
  }
  assert.ok(!/\.tgs\?/.test(SW), 'never version .tgs requests');
  assert.ok(fs.existsSync(path.join(ROOT, 'design', 'chat-refresh', 'index.html')));
  const board = read('design/chat-refresh/index.html');
  for (const word of ['Liquid Glass', 'Stage 24', 'آناتومی ردیف چت', 'آناتومی گفتگو', 'چک‌لیست نقد', 'مجازی‌سازی']) {
    assert.ok(board.toLowerCase().includes(word.toLowerCase()), 'board covers ' + word);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'design', 'chat-refresh', 'README.md')));
  assert.ok(read('package.json').includes('tests/stage24-chat.test.js'), 'test registered in npm test');
});
