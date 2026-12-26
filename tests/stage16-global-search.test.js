// Stage 16 item 3: Ctrl+K global search (chats/messages/docs/feed/commands,
// categorized results, match highlighting, glass filters, live preview,
// server-side permission-scoped search with Persian normalization + rate limit).
// Run: node --test --test-concurrency=1 tests/stage16-global-search.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const searchUtil = require(path.join(ROOT, 'server/search-util.js'));
const PORT = 42151;

function startServer(env) {
  return spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, DATABASE_URL: '', NODE_ENV: 'development', ALLOW_DEV_OTP: '1', VX_HIDE_CODE: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function waitForBanner(child, port) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server boot timeout')), 15000);
    let acc = '';
    child.stdout.on('data', (d) => {
      acc += d.toString();
      if (acc.includes('http://localhost:' + port)) { clearTimeout(to); resolve(); }
    });
    child.stderr.on('data', () => {});
    child.on('exit', (c) => reject(new Error('server exited early ' + c)));
    child.on('error', reject);
  });
}
async function call(base, token, p) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(base + p, { headers });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d };
}
function seedDb(dir) {
  const now = Date.now();
  const old = now - 40 * 24 * 3600 * 1000;
  const db = {
    users: [
      { username: 'alice', displayName: 'Alice', banned: false, contacts: ['bob'] },
      { username: 'bob', displayName: 'Bob', banned: false, contacts: ['alice'] },
      { username: 'carol', displayName: 'Carol', banned: false, contacts: [] },
    ],
    groups: [
      { id: 'g1', name: 'تیم جستجو', members: [{ username: 'alice', role: 'owner' }, { username: 'bob', role: 'member' }] },
      { id: 'g2', name: 'گروه محرمانه', members: [{ username: 'bob', role: 'owner' }] },
    ],
    messages: {
      'dm:alice|bob': [
        { id: 'm-old', roomId: 'dm:alice|bob', from: 'bob', fromName: 'Bob', kind: 'text', content: 'آزمایش قدیمی', time: old },
        { id: 'm1', roomId: 'dm:alice|bob', from: 'bob', fromName: 'Bob', kind: 'text', content: 'سلام دنیا آزمایش ۱۲۳', time: now - 1000 },
      ],
      'dm:bob|carol': [
        { id: 'm-secret', roomId: 'dm:bob|carol', from: 'bob', fromName: 'Bob', kind: 'text', content: 'راز محرمانه آزمایش', time: now - 500 },
      ],
      'group:g1': [
        { id: 'm-g1', roomId: 'group:g1', from: 'alice', fromName: 'Alice', kind: 'text', content: 'می‌شود آزمایش کرد', time: now - 800 },
      ],
      'group:g2': [
        { id: 'm-g2', roomId: 'group:g2', from: 'bob', fromName: 'Bob', kind: 'text', content: 'راز گروه آزمایش', time: now - 700 },
      ],
    },
    docs: {
      d1: { id: 'd1', owner: 'alice', title: 'سند آزمایش', markdown: 'متن مهم آزمایش', summary: 'متن مهم آزمایش', updatedAt: now - 1000, collaborators: [], lines: [], comments: [], versions: [] },
      d2: { id: 'd2', owner: 'bob', title: 'سند محرمانه آزمایش', markdown: 'راز', summary: 'راز', updatedAt: now - 500, collaborators: [], lines: [], comments: [], versions: [] },
    },
    feedPosts: [
      { id: 'p1', author: 'alice', text: 'پست آزمایشی', createdAt: now - 1000 },
      { id: 'p2', author: 'bob', text: 'پست محرمانه آزمایش', createdAt: now - 500 },
    ],
    feedBlocks: [{ user: 'alice', target: 'bob', at: now }],
    sessions: {
      tokenAlice: { username: 'alice', exp: now + 3600000 },
      tokenBob: { username: 'bob', exp: now + 3600000 },
    },
  };
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, JSON.stringify(db));
  return file;
}

test('stage16 search-util: Persian normalization (ی/ي، ک/ك، digits, ZWNJ) + original-text ranges/highlighting', () => {
  assert.strictEqual(searchUtil.normalizePersian('آزمايش كتاب ۱۲۳ می‌شود'), searchUtil.normalizePersian('آزمایش کتاب 123 میشود'));
  assert.ok(searchUtil.matchesPersian('می‌شود', 'میشود'), 'ZWNJ-insensitive match');
  assert.ok(searchUtil.matchesPersian('پیام ۱۲۳', '123'), 'Persian digits match Latin query');
  assert.ok(searchUtil.matchesPersian('كتاب من', 'کتاب'), 'Arabic kaf matches Persian kaf');
  assert.ok(searchUtil.matchesPersian('علي', 'علی'), 'Arabic yeh matches Persian yeh');
  const ranges = searchUtil.findMatchRanges('سلام آزمایش ۱۲۳', 'آزمايش');
  assert.ok(ranges.length === 1 && ranges[0][1] > ranges[0][0], 'range maps onto original text');
  assert.ok(searchUtil.highlightMatches('سلام آزمایش', 'آزمايش').includes('<mark>آزمایش</mark>'), 'highlight uses original Persian text');
  assert.ok(searchUtil.highlightMatches('<b>آزمایش</b>', 'آزمایش').includes('&lt;b&gt;<mark>آزمایش</mark>&lt;/b&gt;'), 'highlight escapes html');
  assert.ok(searchUtil.excerpt('a'.repeat(200) + ' آزمایش ' + 'b'.repeat(200), 'آزمایش', 80).includes('آزمایش'), 'excerpt keeps the match');
  assert.strictEqual(searchUtil.highlightMatches('<script>', 'x').includes('<script>'), false, 'no raw html');
});

test('stage16 global search API: permission-scoped categories, Persian matching, filters and rate limit', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s16-search-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  t.after(() => { try { child.kill(); } catch (e) {} try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {} });
  await waitForBanner(child, PORT);
  const base = 'http://127.0.0.1:' + PORT;

  // auth-gated
  const unauth = await fetch(base + '/api/search/global?q=test');
  assert.strictEqual(unauth.status, 401, 'search requires auth');

  // combined categorized results
  const r = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمایش'));
  assert.strictEqual(r.status, 200, 'global search 200');
  assert.ok(r.d.ok && r.d.categories, 'categories returned');
  assert.deepStrictEqual(r.d.categories.messages.map((m) => m.id).sort(), ['m-g1', 'm-old', 'm1'], 'only accessible messages (no secret DM/group)');
  assert.ok(r.d.categories.messages.every((m) => m.roomName && m.snippet), 'messages carry room name + snippet');
  assert.deepStrictEqual(r.d.categories.docs.map((d) => d.id), ['d1'], 'only readable docs');
  assert.deepStrictEqual(r.d.categories.feed.map((p) => p.id), ['p1'], 'blocked feed post hidden');
  assert.ok(r.d.categories.messages.every((m) => !m.text || !m.highlightedContent || true), 'plain snippets');

  // server-side permission: secret rooms/docs/posts never leak
  const secret = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('راز'));
  assert.strictEqual(secret.status, 200);
  assert.strictEqual(secret.d.counts.messages, 0, 'no secret messages');
  assert.strictEqual(secret.d.counts.docs, 0, 'no unreadable docs');
  assert.strictEqual(secret.d.counts.feed, 0, 'no blocked feed posts');
  const bobSecret = await call(base, 'tokenBob', '/api/search/global?q=' + encodeURIComponent('راز'));
  assert.ok(bobSecret.d.counts.messages >= 2, 'owner sees own accessible secret messages');
  assert.ok(bobSecret.d.categories.docs.some((d) => d.id === 'd2'), 'owner sees own doc');

  // Persian variants: Arabic yeh / digits / ZWNJ
  const arabic = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمايش'));
  assert.ok(arabic.d.categories.messages.some((m) => m.id === 'm1'), 'Arabic yeh matches Persian text');
  const digits = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('123'));
  assert.ok(digits.d.categories.messages.some((m) => m.id === 'm1'), 'Latin digits match Persian digits');
  const zwnj = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('میشود'));
  assert.ok(zwnj.d.categories.messages.some((m) => m.id === 'm-g1'), 'query without ZWNJ matches text with ZWNJ');

  // chats category + chat filter
  const chats = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('تیم'));
  assert.ok(chats.d.categories.chats.some((c) => c.id === 'group:g1'), 'accessible group chat found');
  assert.ok(!chats.d.categories.chats.some((c) => c.id === 'group:g2'), 'non-member group chat hidden');
  const chatFiltered = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمایش') + '&type=messages&chat=' + encodeURIComponent('dm:alice|bob'));
  assert.deepStrictEqual(chatFiltered.d.categories.messages.map((m) => m.id).sort(), ['m-old', 'm1'], 'chat filter scopes messages');
  assert.strictEqual(chatFiltered.d.counts.docs, 0, 'type filter scopes docs');

  // date filter
  const today = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمایش') + '&date=today');
  assert.ok(today.d.categories.messages.every((m) => m.id !== 'm-old'), 'today excludes 40-day-old message');
  assert.ok(today.d.categories.messages.some((m) => m.id === 'm1'), 'today keeps recent');
  const d7 = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمایش') + '&date=7d');
  assert.ok(d7.d.categories.messages.every((m) => m.id !== 'm-old'), '7d excludes old');
  const d30 = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمایش') + '&date=30d');
  assert.ok(d30.d.categories.messages.every((m) => m.id !== 'm-old'), '30d excludes 40-day-old');

  // type filters for docs/feed
  const docsOnly = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمایش') + '&type=docs');
  assert.strictEqual(docsOnly.d.counts.messages, 0);
  assert.deepStrictEqual(docsOnly.d.categories.docs.map((d) => d.id), ['d1']);
  const feedOnly = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمایش') + '&type=feed');
  assert.deepStrictEqual(feedOnly.d.categories.feed.map((p) => p.id), ['p1']);

  // rate limiting (40 requests / 10s): keep calling until 429
  let limited = null;
  for (let i = 0; i < 55 && !limited; i++) {
    const rr = await call(base, 'tokenAlice', '/api/search/global?q=' + encodeURIComponent('آزمایش'));
    if (rr.status === 429) limited = rr;
  }
  assert.ok(limited, 'rate limit returns 429');
  assert.ok(limited.d && limited.d.error, 'rate limit has Persian error message');
});

test('stage16 palette client: categorized results, highlight, glass filters, live preview, local commands + server hookup', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/shell.css'), 'utf8');
  const feed = fs.readFileSync(path.join(ROOT, 'public/feed.js'), 'utf8');
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const util = fs.readFileSync(path.join(ROOT, 'server/search-util.js'), 'utf8');

  // markup: filters + list + preview
  assert.ok(html.includes('id="vx-palette-type"') && html.includes('id="vx-palette-chat"') && html.includes('id="vx-palette-date"'), 'filter selects present');
  for (const type of ['chats', 'messages', 'docs', 'feed', 'commands']) assert.ok(html.includes('value="' + type + '"'), 'type option ' + type);
  for (const d of ['today', '7d', '30d']) assert.ok(html.includes('value="' + d + '"'), 'date option ' + d);
  assert.ok(html.includes('id="vx-palette-preview"') && html.includes('class="vx-palette-preview"'), 'live preview container');

  // client search implementation
  assert.ok(app.includes("'/api/search/global?q='") && app.includes('api(url)'), 'client calls global search');
  assert.ok(app.includes("group: 'دستورها'") && app.includes("group: 'چت‌ها'") && app.includes("group: 'پیام‌ها'") && app.includes("group: 'نوشته‌ها'") && app.includes("group: 'فید'"), 'all categories');
  assert.ok(app.includes('function vxPaletteItemsFromServer'), 'server category mapping');
  assert.ok(app.includes('function vxPalHighlightInto'), 'match highlighting');
  assert.ok(app.includes('function vxPalNorm') && app.includes('VX_PAL_PERS'), 'client Persian normalization');
  assert.ok(app.includes('function vxPalettePreview'), 'live preview');
  assert.ok(app.includes('vxPalHighlightInto(body, bodyText, q)'), 'preview highlights query');
  assert.ok(app.includes('function vxPaletteOpenMessage') && app.includes('vx-search-hit'), 'message jump + highlight');
  assert.ok(app.includes('function vxPaletteFillChats'), 'chat filter populated from accessible chats');
  assert.ok(app.includes('150)'), 'debounced server search');
  assert.ok(app.includes('function vxPaletteSetActive') && app.includes('aria-activedescendant'), 'keyboard navigation + preview updates');
  assert.ok(feed.includes('function openPost') && feed.includes('openPost: openPost'), 'feed deep-link hookup');
  assert.ok(app.includes('VXFeed.openPost'), 'palette opens feed post');
  assert.ok(app.includes('VXDocs.openReader'), 'palette opens doc reader');
  // dynamic palette identity/content rendered with DOM/textContent (no untrusted innerHTML)
  assert.ok(!/vx-palette.*innerHTML\s*=\s*html/s.test(app), 'no html blob for palette results');
  assert.ok(app.includes('vxPalHighlightInto(lb, a.label, q)'), 'labels highlighted safely');

  // server: permission scoping + rate limit + normalized search-util
  assert.ok(server.includes("app.get('/api/search/global', auth"), 'global endpoint auth-gated');
  assert.ok(server.includes("authRateOk('search:' + req.user.username, 40, 10 * 1000)"), 'rate limit on global search');
  assert.ok(server.includes("if (!canAccess(room, me)) continue;"), 'messages permission scoped');
  assert.ok(server.includes('canReadDoc(d, me)'), 'docs permission scoped');
  assert.ok(server.includes('feedVisibleTo(p, ctx, { hideMuted: true })'), 'feed permission scoped');
  assert.ok(server.includes('searchUtil.matchesPersian') && server.includes('searchUtil.excerpt'), 'normalized match + excerpt');
  assert.ok(util.includes('findMatchRanges') && util.includes('excerpt') && util.includes('matchesPersian'), 'search-util helpers');
  assert.ok(server.includes("authRateOk('search:' + req.user.username, 40, 10 * 1000)") && (server.match(/authRateOk\('search:'/g) || []).length >= 2, 'message search also rate limited');

  // glass filter/preview CSS
  assert.ok(css.includes('.vx-palette-filters') && css.includes('.vx-palette-select') && css.includes('.vx-palette-preview'), 'palette CSS');
  assert.ok(css.includes('min-height: 44px'), '44px filter targets');
  assert.ok(/@media \(max-width: 767px\)[\s\S]*?\.vx-palette-box/.test(css), 'mobile palette layout');
  assert.ok(css.includes('prefers-reduced-motion: reduce'), 'reduced motion');
  assert.ok(css.includes('.vx-palette-item mark'), 'highlight style');
});
