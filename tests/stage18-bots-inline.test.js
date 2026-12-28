// Stage 18 phase 1 — Telegram-style inline keyboards, callbacks and live
// message editing.
// Run: node --test --test-concurrency=1 tests/stage18-bots-inline.test.js
//
// Covers:
//   * bots.validateReplyMarkup / publicInlineMarkup (8/row, 100/msg, 64-byte
//     callback_data, http(s)-only URLs, bundled webapps only, single action)
//   * /api/bot/sendMessage + per-viewer projection (callback_data never leaves
//     the server; visible to members only)
//   * callback tap → server-side row/col resolution + membership + bot
//     ownership + rate limit → enqueueBotUpdate(callback_query) → answer flow
//     (text / show_alert / url) + WS push + polling + expiry states
//   * editMessageText / editMessageReplyMarkup / deleteMessage ownership,
//     validation, live broadcasts, edited flag semantics
//   * mini-app launch from an inline-keyboard web_app button
//   * static client/CSS checks for glass buttons, consent dialog, a11y and
//     reduced-motion handling

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const PORT = 42020;
const PEPPER = 'test-pepper-value-that-is-at-least-32-chars-long-zzzz';
const bots = require(path.join(ROOT, 'server', 'bots.js'));
bots._setPepper(PEPPER);

function legacyHash(pw, salt) {
  return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex');
}

function seedDb(dir) {
  const users = [
    { username: 'alice', displayName: 'Alice', salt: 'aa', passHash: legacyHash('alicepw', 'aa'), phone: '09120000001' },
    { username: 'bob', displayName: 'Bob', salt: 'bb', passHash: legacyHash('bobpw', 'bb'), phone: '09120000002' },
    { username: 'carol', displayName: 'Carol', salt: 'cc', passHash: legacyHash('carolpw', 'cc'), phone: '09120000003', blocked: ['bot_owner1'] },
    { username: 'admin1', displayName: 'Admin', isAdmin: true, salt: 'ad', passHash: legacyHash('adminpw', 'ad'), phone: '09120000009' },
  ];
  const groups = [
    {
      id: 'g1', type: 'group', name: 'Group One', owner: 'alice', members: [
        { username: 'alice', role: 'owner' }, { username: 'bob', role: 'member' }, { username: 'bot_owner1', role: 'member' },
      ], createdAt: 1, avatar: null, username: 'group_one', visibility: 'private', description: 'test',
    },
    {
      id: 'g2', type: 'group', name: 'Group Two', owner: 'alice', members: [{ username: 'alice', role: 'owner' }],
      createdAt: 1, avatar: null, username: 'group_two', visibility: 'private', description: 'test',
    },
    {
      id: 'ch_foreign', type: 'channel', name: 'Foreign Channel', owner: 'alice',
      members: [{ username: 'alice', role: 'owner' }],
      createdAt: 1, avatar: null, username: 'foreign_channel', visibility: 'public', description: 'test',
    },
  ];
  const db = {
    users,
    groups,
    messages: {},
    pinned: {},
    scheduled: [],
    renameRequests: [],
    messageDeletions: [],
    botApiKeys: [],
    sessions: {
      tokenAlice: { username: 'alice', exp: Date.now() + 3600000 },
      tokenBob: { username: 'bob', exp: Date.now() + 3600000 },
      tokenCarol: { username: 'carol', exp: Date.now() + 3600000 },
      tokenAdmin1: { username: 'admin1', exp: Date.now() + 3600000 },
    },
  };
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, JSON.stringify(db));
  return file;
}

function startServer(env) {
  return spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env, DATABASE_URL: '', NODE_ENV: 'development', GROQ_API_KEYS_STR: '',
      BOT_KEY_PEPPER: PEPPER, BOT_PEPPER_FILE: path.join(os.tmpdir(), 'vx-bot-inline-test-pepper'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function waitForBanner(child, port) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server boot timeout')), 15000);
    let acc = '';
    child.stdout.on('data', (d) => {
      acc += d.toString();
      if (acc.includes('vortexgram on http://localhost:' + port)) { clearTimeout(to); resolve(); }
    });
    child.on('exit', (c) => reject(new Error('server exited early ' + c)));
    child.on('error', (e) => reject(e));
  });
}

async function api(base, method, pathname, token, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(base + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d, headers: r.headers };
}

function readDb(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
async function waitDb(file, pred, timeout = 6000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout) {
    try {
      last = readDb(file);
      if (!pred || pred(last)) return last;
    } catch (e) { /* mid-write */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('waitDb timeout; last=' + JSON.stringify(last && Object.keys(last)));
}

let nextPort = PORT;
async function withServer(t, fn) {
  const port = nextPort++;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-bot-inline-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(port) });
  try {
    await waitForBanner(child, port);
    await fn({ base: 'http://127.0.0.1:' + port, dbFile, tmp });
  } finally {
    try { child.kill('SIGKILL'); } catch (e) {}
    await new Promise((r) => setTimeout(r, 80));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function createBot(base, token, username) {
  const r = await api(base, 'POST', '/api/bots', token, {
    username, displayName: 'Bot ' + username, bio: 'ربات تست',
    commands: [{ name: '/start', description: 'شروع' }],
  });
  assert.strictEqual(r.status, 201, JSON.stringify(r.d));
  return r.d;
}

function wsConnect(base, token) {
  const ws = new WebSocket(base.replace(/^http/, 'ws'), { origin: base });
  const events = [];
  const waiters = [];
  let readyResolve;
  const ready = new Promise((res) => { readyResolve = res; });
  ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
  ws.on('message', (raw) => {
    const d = JSON.parse(raw.toString());
    events.push(d);
    if (d.type === 'ready') readyResolve(d);
    if (d.type === 'auth-failed') readyResolve(null);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(d)) { waiters[i].resolve(d); waiters.splice(i, 1); }
    }
  });
  return {
    ws,
    events,
    ready,
    send(obj) { ws.send(JSON.stringify(obj)); },
    waitFor(pred, timeout = 5000) {
      const found = events.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const to = setTimeout(() => reject(new Error('ws wait timeout')), timeout);
        waiters.push({ pred, resolve: (d) => { clearTimeout(to); resolve(d); } });
      });
    },
    close() { try { ws.close(); } catch (e) {} }
  };
}

function richMarkup() {
  return {
    inline_keyboard: [
      [{ text: 'تأیید', callback_data: 'ok:1' }, { text: 'سایت', url: 'https://example.com/docs' }],
      [{ text: 'نظرسنجی', web_app: { app: 'poll' } }, { text: 'کپی کد', copy_text: { text: 'کد: 123' } }],
      [{ text: 'ورود', login_url: { url: 'https://example.com/login?next=%2Fhome' } }, { text: 'جست‌وجو', switch_inline_query: 'hello' }],
      [{ text: 'همین‌جا', switch_inline_query_current_chat: 'q' }],
    ],
  };
}

/* --------------------------------------------------------------------- */
/* Unit: reply_markup validation + projection                            */
/* --------------------------------------------------------------------- */

test('stage18 ph1 unit: validateReplyMarkup enforces Telegram limits, actions and safe URLs; publicInlineMarkup strips callback_data', () => {
  const good = bots.validateReplyMarkup(richMarkup());
  assert.strictEqual(good.ok, true, JSON.stringify(good));
  assert.strictEqual(good.markup.inline_keyboard.length, 4);
  assert.strictEqual(good.markup.inline_keyboard[0][0].callback_data, 'ok:1');
  assert.deepStrictEqual(good.markup.inline_keyboard[1][0].web_app, { app: 'poll', url: '/mini-apps/poll.html' });
  assert.strictEqual(good.markup.inline_keyboard[1][1].copy_text.text, 'کد: 123');

  const pub = bots.publicInlineMarkup(good.markup);
  const s = JSON.stringify(pub);
  assert.ok(!s.includes('callback_data') && !s.includes('ok:1'), 'raw callback_data never projected');
  assert.strictEqual(pub.inline_keyboard[0][0].callback, true);
  assert.strictEqual(pub.inline_keyboard[0][1].url, 'https://example.com/docs');
  assert.deepStrictEqual(pub.inline_keyboard[1][0].web_app, { app: 'poll' });
  assert.deepStrictEqual(pub.inline_keyboard[1][1].copy_text, { text: 'کد: 123' });
  assert.deepStrictEqual(pub.inline_keyboard[2][0].login_url, { url: 'https://example.com/login?next=%2Fhome' });
  assert.strictEqual(pub.inline_keyboard[2][1].switch_inline_query, 'hello');
  assert.strictEqual(pub.inline_keyboard[3][0].switch_inline_query_current_chat, 'q');
  assert.strictEqual(bots.publicInlineMarkup({ inline_keyboard: [] }), null);
  assert.strictEqual(bots.publicInlineMarkup(null), null);

  const row9 = Array.from({ length: 9 }, (_, i) => ({ text: 'b' + i, callback_data: 'd' + i }));
  const rows101 = Array.from({ length: 13 }, () => Array.from({ length: 8 }, () => ({ text: 'x', callback_data: 'y' })));
  const bad = [
    [null, 'null'],
    [{}, 'no inline_keyboard'],
    [{ inline_keyboard: [] }, 'empty default'],
    [{ inline_keyboard: [row9] }, '9 buttons per row'],
    [{ inline_keyboard: rows101 }, 'more than 100 buttons'],
    [{ inline_keyboard: [[{ text: 'x', callback_data: 'a'.repeat(65) }]] }, 'callback_data > 64 bytes'],
    [{ inline_keyboard: [[{ text: 'x', callback_data: 'a'.repeat(64) }]] }, null],
    [{ inline_keyboard: [[{ text: 'x', callback_data: 'a'.repeat(33) }]] }, null],
    [{ inline_keyboard: [[{ text: '', callback_data: 'x' }]] }, 'empty label'],
    [{ inline_keyboard: [[{ text: 'x'.repeat(65), callback_data: 'x' }]] }, 'label > 64'],
    [{ inline_keyboard: [[{ text: 'x' }]] }, 'no action'],
    [{ inline_keyboard: [[{ text: 'x', callback_data: 'a', url: 'https://example.com' }]] }, 'two actions'],
    [{ inline_keyboard: [[{ text: 'x', url: 'javascript:alert(1)' }]] }, 'javascript url'],
    [{ inline_keyboard: [[{ text: 'x', url: 'data:text/html,hi' }]] }, 'data url'],
    [{ inline_keyboard: [[{ text: 'x', url: 'https://user:pass@example.com' }]] }, 'url with credentials'],
    [{ inline_keyboard: [[{ text: 'x', url: 'http://127.0.0.1/x' }]] }, 'private url'],
    [{ inline_keyboard: [[{ text: 'x', url: 'https://example.com/' + 'a'.repeat(1100) }]] }, 'url too long'],
    [{ inline_keyboard: [[{ text: 'x', login_url: { url: 'http://localhost/login' } }]] }, 'login_url localhost'],
    [{ inline_keyboard: [[{ text: 'x', web_app: { app: 'evil' } }]] }, 'unknown mini-app'],
    [{ inline_keyboard: [[{ text: 'x', web_app: { url: 'https://evil.example/x' } }]] }, 'external web_app url'],
    [{ inline_keyboard: [[{ text: 'x', web_app: { url: '/mini-apps/expense.html' } }]] }, null],
    [{ inline_keyboard: [[{ text: 'x', copy_text: { text: '' } }]] }, 'empty copy_text'],
    [{ inline_keyboard: [[{ text: 'x', copy_text: { text: 'z'.repeat(257) } }]] }, 'copy_text too long'],
    [{ inline_keyboard: [[{ text: 'x', switch_inline_query: 'q'.repeat(65) }]] }, 'inline query too long'],
    [{ inline_keyboard: [['not-an-object']] }, 'string button'],
    [{ inline_keyboard: ['row'] }, 'string row'],
    [{ reply_markup: {} }, 'not inline_keyboard'],
  ];
  for (const [input, label] of bad) {
    const v = bots.validateReplyMarkup(input);
    if (label === null) {
      assert.strictEqual(v.ok, true, 'must be accepted: ' + JSON.stringify(input).slice(0, 80));
      continue;
    }
    assert.strictEqual(v.ok, false, label + ' must be rejected');
    assert.ok(v.status >= 400, label + ' has http status');
  }

  const removed = bots.validateReplyMarkup({ inline_keyboard: [] }, { allowEmpty: true });
  assert.strictEqual(removed.ok, true);
  assert.deepStrictEqual(removed.markup, { inline_keyboard: [] });
  const emptyRemoved = bots.validateReplyMarkup({ inline_keyboard: [[]] }, { allowEmpty: true });
  assert.strictEqual(emptyRemoved.ok, true);
  assert.deepStrictEqual(emptyRemoved.markup, { inline_keyboard: [] });
});

/* --------------------------------------------------------------------- */
/* Integration: send / project / tap / answer / edit / delete            */
/* --------------------------------------------------------------------- */

test('stage18 ph1 API: inline keyboards, callbacks, editing and deletion with ownership and projection', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const a = await createBot(base, 'tokenAlice', 'bot_owner1');
    const b = await createBot(base, 'tokenBob', 'bot_owner2');
    const keyA = a.apiKey, keyB = b.apiKey;
    const aliceWs = wsConnect(base, 'tokenAlice');
    const bobWs = wsConnect(base, 'tokenBob');
    await Promise.all([aliceWs.ready, bobWs.ready]);
    t.after(() => { aliceWs.close(); bobWs.close(); });

    /* ---- auth + validation on sendMessage ---- */
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', null, { chatId: 'alice', text: 'x' })).status, 401);
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', 'tokenAlice', { chatId: 'alice', text: 'x' })).status, 401, 'user session token is not a bot key');
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: '' })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'x'.repeat(4097) })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice' })).status, 400, 'text required');
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'x', reply_markup: { inline_keyboard: [] } })).status, 400, 'empty markup rejected on send');

    const badMarkups = [
      { inline_keyboard: [Array.from({ length: 9 }, (_, i) => ({ text: 'b' + i, callback_data: 'd' + i }))] },
      { inline_keyboard: [[{ text: 'x', callback_data: 'a'.repeat(65) }]] },
      { inline_keyboard: [[{ text: 'x', url: 'javascript:alert(1)' }]] },
      { inline_keyboard: [[{ text: 'x', url: 'http://127.0.0.1/secret' }]] },
      { inline_keyboard: [[{ text: 'x', web_app: { app: 'evil' } }]] },
      { inline_keyboard: [[{ text: 'x', copy_text: { text: 'z'.repeat(257) } }]] },
    ];
    for (const mk of badMarkups) {
      const r = await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'x', reply_markup: mk });
      assert.strictEqual(r.status, 400, 'bad markup rejected: ' + JSON.stringify(mk).slice(0, 60));
    }

    /* ---- access control on targets ---- */
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { roomId: 'dm:alice|bob', text: 'x' })).status, 403, 'DM not involving bot');
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'carol', text: 'x' })).status, 403, 'blocked user');
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { roomId: 'group:g2', text: 'x' })).status, 403, 'not a group member');
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { roomId: 'group:ch_foreign', text: 'x' })).status, 403, 'channel admin required');
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { roomId: 'group:nope', text: 'x' })).status, 404);

    /* ---- send with rich markup + per-viewer projection ---- */
    const sent = await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'پیام با دکمه', reply_markup: richMarkup(), idempotencyKey: 'inline-1' });
    assert.strictEqual(sent.status, 201, JSON.stringify(sent.d));
    const msgId = sent.d.messageId;
    assert.ok(msgId && sent.d.botMessageId > 0, 'ids returned');
    assert.strictEqual(sent.d.roomId, 'dm:alice|bot_owner1');
    assert.ok(!JSON.stringify(sent.d).includes('callback_data'), 'send response has no raw callback_data');
    const stored = await waitDb(dbFile, (d) => d.messages['dm:alice|bot_owner1'] && d.messages['dm:alice|bot_owner1'].some((m) => m.id === msgId));
    const storedMsg = stored.messages['dm:alice|bot_owner1'].find((m) => m.id === msgId);
    assert.strictEqual(storedMsg.replyMarkup.inline_keyboard[0][0].callback_data, 'ok:1', 'raw callback_data lives server-side only');

    const replay = await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'پیام با دکمه', reply_markup: richMarkup(), idempotencyKey: 'inline-1' });
    assert.strictEqual(replay.status, 200);
    assert.strictEqual(replay.d.duplicate, true);
    assert.strictEqual(replay.d.messageId, msgId, 'idempotent replay returns the same message');

    // custom keyboard is stored before broadcast; history must be projected
    await new Promise((r) => setTimeout(r, 120));
    aliceWs.send({ type: 'history', roomId: 'dm:alice|bot_owner1' });
    const hist = await aliceWs.waitFor((d) => d.type === 'history' && d.roomId === 'dm:alice|bot_owner1');
    const hMsg = hist.messages.find((m) => m.id === msgId);
    assert.ok(hMsg && hMsg.replyMarkup, 'history carries projected replyMarkup');
    const hStr = JSON.stringify(hMsg);
    assert.ok(!hStr.includes('callback_data') && !hStr.includes('ok:1'), 'history never leaks raw callback_data');
    assert.strictEqual(hMsg.replyMarkup.inline_keyboard[0][0].callback, true);
    assert.strictEqual(hMsg.replyMarkup.inline_keyboard[0][1].url, 'https://example.com/docs');
    assert.deepStrictEqual(hMsg.replyMarkup.inline_keyboard[1][0].web_app, { app: 'poll' });
    assert.strictEqual(hMsg.botMsgId, undefined, 'internal bot message id is not exposed to clients');

    // live broadcast to both members (alice, and bot itself is not a user client)
    const sent2 = await api(base, 'POST', '/api/bot/sendMessage', keyA, { roomId: 'group:g1', text: 'سلام گروه', reply_markup: { inline_keyboard: [[{ text: 'اوکی', callback_data: 'g-ok' }]] } });
    assert.strictEqual(sent2.status, 201, JSON.stringify(sent2.d));
    const liveAlice = await aliceWs.waitFor((d) => d.type === 'message' && d.message && d.message.id === sent2.d.messageId);
    const liveBob = await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.id === sent2.d.messageId);
    for (const ev of [liveAlice, liveBob]) {
      assert.ok(!JSON.stringify(ev).includes('g-ok'), 'broadcast projects callback data');
      assert.strictEqual(ev.message.replyMarkup.inline_keyboard[0][0].callback, true);
    }

    /* ---- tap security ---- */
    const tapPath = '/api/bot-callback/tap';
    assert.strictEqual((await api(base, 'POST', tapPath, null, { roomId: 'dm:alice|bot_owner1', msgId })).status, 401);
    assert.strictEqual((await api(base, 'POST', tapPath, 'tokenCarol', { roomId: 'dm:alice|bot_owner1', msgId, row: 0, col: 0 })).status, 403, 'non-member carol rejected');
    assert.strictEqual((await api(base, 'POST', tapPath, 'tokenBob', { roomId: 'dm:alice|bot_owner1', msgId, row: 0, col: 0 })).status, 403, 'bob rejected from alice DM');
    assert.strictEqual((await api(base, 'POST', tapPath, 'tokenAlice', { roomId: 'dm:alice|bot_owner1', msgId, row: 0, col: 1 })).status, 400, 'url button has no callback');
    assert.strictEqual((await api(base, 'POST', tapPath, 'tokenAlice', { roomId: 'dm:alice|bot_owner1', msgId, row: 9, col: 0 })).status, 404, 'bad row');
    assert.strictEqual((await api(base, 'POST', tapPath, 'tokenAlice', { roomId: 'dm:alice|bot_owner1', msgId, row: '0', col: '0' })).status, 200, 'numeric strings work');
    // Bob cannot tap a group message he can see? He can (group member) — but a non-member cannot.
    assert.strictEqual((await api(base, 'POST', tapPath, 'tokenCarol', { roomId: 'group:g1', msgId: sent2.d.messageId, row: 0, col: 0 })).status, 403, 'carol not in g1');

    // clean queue: consume updates from the earlier valid numeric-string tap
    let updates = (await api(base, 'POST', '/api/bot/getUpdates', keyA, { limit: 100 })).d.updates || [];
    const cq = updates.filter((u) => u.type === 'callback_query');
    assert.ok(cq.some((u) => u.data === 'ok:1' && u.from === 'alice' && u.roomId === 'dm:alice|bot_owner1' && u.messageId === msgId), 'bot receives callback_query update with raw data');
    const lastId = Math.max(0, ...updates.map((u) => u.update_id));
    await api(base, 'POST', '/api/bot/getUpdates', keyA, { offset: lastId + 1 });

    /* ---- tap → answer flow ---- */
    const tap1 = await api(base, 'POST', tapPath, 'tokenAlice', { roomId: 'dm:alice|bot_owner1', msgId, row: 0, col: 0, callback_data: 'forged' });
    assert.strictEqual(tap1.status, 200, JSON.stringify(tap1.d));
    const qid = tap1.d.queryId;
    assert.ok(qid && /^cbq_[a-f0-9]+$/.test(qid), 'query id issued');
    assert.ok(!JSON.stringify(tap1.d).includes('ok:1') && !JSON.stringify(tap1.d).includes('data'), 'tap response never reveals callback data');
    const afterTap = await waitDb(dbFile, (d) => d.botUpdates && d.botUpdates.bot_owner1 && d.botUpdates.bot_owner1.some((u) => u.type === 'callback_query' && u.callback_query_id === qid));
    assert.ok(afterTap.botUpdates && afterTap.botUpdates.bot_owner1, 'update queue persisted');
    const tapUpdate = afterTap.botUpdates.bot_owner1.find((u) => u.type === 'callback_query' && u.callback_query_id === qid);
    assert.ok(tapUpdate && tapUpdate.data === 'ok:1', 'server resolves callback_data from stored message, ignoring forged body');

    const pending = await api(base, 'GET', '/api/bot-callback/answer/' + qid, 'tokenAlice');
    assert.strictEqual(pending.status, 200);
    assert.strictEqual(pending.d.status, 'pending');
    assert.strictEqual((await api(base, 'GET', '/api/bot-callback/answer/' + qid, 'tokenBob')).status, 403, 'other user cannot poll this query');
    assert.strictEqual((await api(base, 'POST', '/api/bot/answerCallbackQuery', keyB, { callback_query_id: qid, text: 'hijack' })).status, 403, 'other bot cannot answer');
    assert.strictEqual((await api(base, 'POST', '/api/bot/answerCallbackQuery', keyA, { text: 'x' })).status, 400, 'callback_query_id required');
    assert.strictEqual((await api(base, 'POST', '/api/bot/answerCallbackQuery', keyA, { callback_query_id: 'cbq_unknown', text: 'x' })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/answerCallbackQuery', keyA, { callback_query_id: qid, show_alert: true })).status, 400, 'alert needs text');
    assert.strictEqual((await api(base, 'POST', '/api/bot/answerCallbackQuery', keyA, { callback_query_id: qid, text: 'x', url: 'javascript:alert(1)' })).status, 400, 'unsafe answer url rejected');
    // still pending after rejected answers
    assert.strictEqual((await api(base, 'GET', '/api/bot-callback/answer/' + qid, 'tokenAlice')).d.status, 'pending');

    const ans = await api(base, 'POST', '/api/bot/answerCallbackQuery', keyA, { callback_query_id: qid, text: 'انجام شد', url: 'https://example.com/done' });
    assert.strictEqual(ans.status, 200, JSON.stringify(ans.d));
    const push = await aliceWs.waitFor((d) => d.type === 'callback-answer' && d.queryId === qid);
    assert.strictEqual(push.text, 'انجام شد');
    assert.strictEqual(push.show_alert, false);
    assert.strictEqual(push.url, 'https://example.com/done');
    const done = await api(base, 'GET', '/api/bot-callback/answer/' + qid, 'tokenAlice');
    assert.strictEqual(done.d.status, 'answered');
    assert.strictEqual(done.d.text, 'انجام شد');
    assert.strictEqual(done.d.url, 'https://example.com/done');
    assert.strictEqual((await api(base, 'POST', '/api/bot/answerCallbackQuery', keyA, { callback_query_id: qid, text: 'again' })).status, 400, 'double answer rejected');

    // show_alert answer
    const tap2 = await api(base, 'POST', tapPath, 'tokenAlice', { roomId: 'dm:alice|bot_owner1', msgId, row: 0, col: 0 });
    const qid2 = tap2.d.queryId;
    assert.strictEqual((await api(base, 'POST', '/api/bot/answerCallbackQuery', keyA, { callback_query_id: qid2, text: 'هشدار مهم', show_alert: true })).status, 200);
    const alertPoll = await api(base, 'GET', '/api/bot-callback/answer/' + qid2, 'tokenAlice');
    assert.strictEqual(alertPoll.d.status, 'answered');
    assert.strictEqual(alertPoll.d.show_alert, true);
    assert.strictEqual(alertPoll.d.text, 'هشدار مهم');

    /* ---- editMessageText ---- */
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageText', keyB, { roomId: 'dm:alice|bot_owner1', messageId: msgId, text: 'hijack' })).status, 403, 'other bot cannot edit');
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageText', keyA, { roomId: 'dm:alice|bot_owner1', messageId: msgId, text: '' })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageText', keyA, { roomId: 'dm:alice|bot_owner1', messageId: msgId, text: 'x', reply_markup: { inline_keyboard: [[{ text: 'bad', url: 'javascript:1' }]] } })).status, 400, 'invalid markup on edit rejected');
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageText', keyA, { roomId: 'dm:alice|bot_owner1', messageId: msgId, text: 'پیام با دکمه' })).status, 400, 'no-op edit rejected');

    const ed1 = await api(base, 'POST', '/api/bot/editMessageText', keyA, { roomId: 'dm:alice|bot_owner1', messageId: msgId, text: 'نسخهٔ دوم' });
    assert.strictEqual(ed1.status, 200, JSON.stringify(ed1.d));
    const upd1 = await aliceWs.waitFor((d) => d.type === 'message-updated' && d.id === msgId && d.botEdit && d.botEdit.content === 'نسخهٔ دوم');
    assert.strictEqual(upd1.botEdit.edited, true);
    assert.ok(upd1.botEdit.replyMarkup, 'omitted reply_markup keeps the existing keyboard');
    assert.ok(!JSON.stringify(upd1).includes('ok:1') && !JSON.stringify(upd1).includes('callback_data'), 'edit broadcast projected');
    const afterEd1 = await waitDb(dbFile, (d) => { const m = (d.messages['dm:alice|bot_owner1'] || []).find((x) => x.id === msgId); return m && m.content === 'نسخهٔ دوم'; });
    let cur = afterEd1.messages['dm:alice|bot_owner1'].find((m) => m.id === msgId);
    assert.strictEqual(cur.content, 'نسخهٔ دوم');
    assert.strictEqual(cur.edited, true);
    assert.ok(cur.editedAt > 0);
    assert.deepStrictEqual(cur.replyMarkup.inline_keyboard[0][0], { text: 'تأیید', callback_data: 'ok:1' });

    const ed2 = await api(base, 'POST', '/api/bot/editMessageText', keyA, { roomId: 'dm:alice|bot_owner1', messageId: String(sent.d.botMessageId), text: 'نسخهٔ سوم', reply_markup: { inline_keyboard: [] } });
    assert.strictEqual(ed2.status, 200, 'addressing by botMessageId works');
    const upd2 = await aliceWs.waitFor((d) => d.type === 'message-updated' && d.id === msgId && d.botEdit && d.botEdit.content === 'نسخهٔ سوم');
    assert.strictEqual(upd2.botEdit.replyMarkup, null, 'empty keyboard removes markup');
    const afterEd2 = await waitDb(dbFile, (d) => { const m = (d.messages['dm:alice|bot_owner1'] || []).find((x) => x.id === msgId); return m && m.content === 'نسخهٔ سوم' && m.replyMarkup === undefined; });
    cur = afterEd2.messages['dm:alice|bot_owner1'].find((m) => m.id === msgId);
    assert.strictEqual(cur.replyMarkup, undefined);
    assert.strictEqual((await api(base, 'POST', tapPath, 'tokenAlice', { roomId: 'dm:alice|bot_owner1', msgId, row: 0, col: 0 })).status, 404, 'removed keyboard cannot be tapped');

    /* ---- editMessageReplyMarkup ---- */
    const m3 = await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'پیام دوم' });
    assert.strictEqual(m3.status, 201);
    const id3 = m3.d.messageId;
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageReplyMarkup', keyA, { roomId: 'dm:alice|bot_owner1', messageId: id3 })).status, 400, 'reply_markup required');
    const mk3 = await api(base, 'POST', '/api/bot/editMessageReplyMarkup', keyA, { roomId: 'dm:alice|bot_owner1', messageId: id3, reply_markup: { inline_keyboard: [[{ text: 'باز کن', url: 'https://example.com/open' }]] } });
    assert.strictEqual(mk3.status, 200, JSON.stringify(mk3.d));
    const upd3 = await aliceWs.waitFor((d) => d.type === 'message-updated' && d.id === id3 && d.botEdit && d.botEdit.replyMarkup);
    assert.strictEqual(upd3.botEdit.replyMarkup.inline_keyboard[0][0].url, 'https://example.com/open');
    assert.strictEqual(upd3.botEdit.edited, undefined, 'markup-only edit does not mark the message as edited');
    const afterMk3 = await waitDb(dbFile, (d) => { const m = (d.messages['dm:alice|bot_owner1'] || []).find((x) => x.id === id3); return m && m.replyMarkup && m.replyMarkup.inline_keyboard[0][0].url === 'https://example.com/open'; });
    let cur3 = afterMk3.messages['dm:alice|bot_owner1'].find((m) => m.id === id3);
    assert.notStrictEqual(cur3.edited, true, 'edited flag untouched by markup-only edit');
    const same3 = await api(base, 'POST', '/api/bot/editMessageReplyMarkup', keyA, { roomId: 'dm:alice|bot_owner1', messageId: id3, reply_markup: { inline_keyboard: [[{ text: 'باز کن', url: 'https://example.com/open' }]] } });
    assert.strictEqual(same3.status, 200);
    assert.strictEqual(same3.d.unchanged, true);
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageReplyMarkup', keyB, { roomId: 'dm:alice|bot_owner1', messageId: id3, reply_markup: { inline_keyboard: [] } })).status, 403, 'other bot cannot edit markup');
    // markup-only edit must not broadcast an edited flag
    aliceWs.events.length = 0;
    await api(base, 'POST', '/api/bot/editMessageReplyMarkup', keyA, { roomId: 'dm:alice|bot_owner1', messageId: id3, reply_markup: { inline_keyboard: [] } });
    const upd4 = await aliceWs.waitFor((d) => d.type === 'message-updated' && d.id === id3);
    assert.strictEqual(upd4.botEdit.replyMarkup, null);
    const afterMk4 = await waitDb(dbFile, (d) => { const m = (d.messages['dm:alice|bot_owner1'] || []).find((x) => x.id === id3); return m && m.replyMarkup === undefined; });
    cur3 = afterMk4.messages['dm:alice|bot_owner1'].find((m) => m.id === id3);
    assert.strictEqual(cur3.replyMarkup, undefined);
    assert.notStrictEqual(cur3.edited, true);

    /* ---- deleteMessage ---- */
    assert.strictEqual((await api(base, 'POST', '/api/bot/deleteMessage', keyB, { roomId: 'dm:alice|bot_owner1', messageId: id3 })).status, 403, 'other bot cannot delete');
    assert.strictEqual((await api(base, 'POST', '/api/bot/deleteMessage', keyA, { roomId: 'dm:alice|bot_owner1', messageId: 'does-not-exist' })).status, 404);
    const del = await api(base, 'POST', '/api/bot/deleteMessage', keyA, { roomId: 'dm:alice|bot_owner1', messageId: id3 });
    assert.strictEqual(del.status, 200, JSON.stringify(del.d));
    const delEv = await aliceWs.waitFor((d) => d.type === 'message-deleted' && d.id === id3);
    assert.strictEqual(delEv.roomId, 'dm:alice|bot_owner1');
    const afterDel = await waitDb(dbFile, (d) => !(d.messages['dm:alice|bot_owner1'] || []).some((m) => m.id === id3) && (d.messageDeletions || []).some((x) => x.msg && x.msg.id === id3));
    assert.ok(!afterDel.messages['dm:alice|bot_owner1'].some((m) => m.id === id3), 'message removed from store');
    assert.ok(afterDel.messageDeletions.some((d) => d.msg && d.msg.id === id3), 'deletion archived');
    assert.strictEqual((await api(base, 'POST', '/api/bot/deleteMessage', keyA, { roomId: 'dm:alice|bot_owner1', messageId: id3 })).status, 404, 'double delete 404');

    /* ---- mini-app from inline keyboard ---- */
    const m4 = await api(base, 'POST', '/api/bot/sendMessage', keyA, {
      chatId: 'alice', text: 'مینی‌اپ',
      reply_markup: { inline_keyboard: [[{ text: 'نظرسنجی', web_app: { app: 'poll' } }, { text: 'تقسیم', web_app: { app: 'expense' } }]] },
    });
    assert.strictEqual(m4.status, 201);
    const id4 = m4.d.messageId;
    assert.strictEqual((await api(base, 'POST', '/api/card/miniapp', 'tokenAlice', { roomId: 'dm:alice|bot_owner1', msgId: id4, app: 'calendar', data: {} })).status, 403, 'app not attached to this message');
    assert.strictEqual((await api(base, 'POST', '/api/card/miniapp', 'tokenBob', { roomId: 'dm:alice|bot_owner1', msgId: id4, app: 'poll', data: {} })).status, 403, 'non-member rejected');
    const pollRes = await api(base, 'POST', '/api/card/miniapp', 'tokenAlice', { roomId: 'dm:alice|bot_owner1', msgId: id4, app: 'poll', data: { question: 'ناهار؟', options: ['بله', 'خیر'] } });
    assert.strictEqual(pollRes.status, 200, JSON.stringify(pollRes.d));
    assert.strictEqual(pollRes.d.ok, true);

    /* ---- rate limit on taps (20 per 10s per user; earlier taps count too) ---- */
    let okTaps = 0;
    let limited = null;
    for (let i = 0; i < 30 && !limited; i++) {
      const r = await api(base, 'POST', tapPath, 'tokenAlice', { roomId: 'group:g1', msgId: sent2.d.messageId, row: 0, col: 0 });
      if (r.status === 200) okTaps++;
      else if (r.status === 429) limited = r;
      else assert.fail('unexpected tap status ' + r.status + ' ' + JSON.stringify(r.d));
    }
    assert.ok(limited, 'a 21st tap within 10s is rate limited');
    assert.ok(okTaps >= 10, 'taps under the 20/10s limit still succeed (' + okTaps + ')');
    assert.ok(limited.d.error && limited.d.error.includes('کلیک'), 'rate limit message is clear');
    // Another user has an independent budget.
    const bobTap = await api(base, 'POST', tapPath, 'tokenBob', { roomId: 'group:g1', msgId: sent2.d.messageId, row: 0, col: 0 });
    assert.strictEqual(bobTap.status, 200, 'bob is not affected by alice rate limit');
  });
});

/* --------------------------------------------------------------------- */
/* Static: client + CSS contract                                         */
/* --------------------------------------------------------------------- */

test('stage18 ph1 static: client renders glass inline keyboards with consent, spinner, clipboard and live edits; CSS keeps 40px targets and tokens', () => {
  const client = fs.readFileSync(path.join(ROOT, 'public', 'bot-cards.js'), 'utf8');
  const code = client.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/innerHTML/.test(code), 'bot-cards.js never uses innerHTML');
  for (const needle of [
    'renderInlineKeyboard', 'applyInlineBotUpdate', '/api/bot-callback/tap', '/api/bot-callback/answer/',
    'باز کردن این لینک؟', 'دامنه: ', 'sessionStorage', 'noopener,noreferrer', 'navigator.clipboard',
    'vx-callback-answer', 'callback-answer', 'aria-busy', 'Escape', 'aria-modal', 'kindOfButton',
  ]) assert.ok(client.includes(needle), 'bot-cards.js includes ' + needle);
  assert.ok(client.includes("'callback'") && client.includes('b.callback === true'), 'callback projection is recognized');
  assert.ok(!/raw\s*callback_data|b\.callback_data/.test(code), 'client never reads raw callback_data');
  // Consent dialog is required before opening links: no direct window.open on url/login_url buttons.
  assert.ok(/openExternalLink\(b\.url,\s*false\)/.test(code), 'url buttons go through consent');
  assert.ok(/openExternalLink\(b\.login_url && b\.login_url\.url,\s*true\)/.test(code), 'login_url always asks for consent');
  assert.ok(/function safeHttpUrl/.test(client) && /protocol !== 'http:'/.test(client), 'only http(s) links accepted client-side');
  assert.ok(/setBtnBusy\(btn, true\)/.test(code) && /is-busy/.test(code), 'spinner shown on tapped button');
  assert.ok(/CB_TIMEOUT_MS/.test(code) && /مهلت پاسخ/.test(client), 'callback timeout handled');
  assert.ok(/پیش‌فرض|prefillInlineQuery/.test(client) && /switch_inline_query_current_chat/.test(client), 'switch_inline buttons supported');

  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(app.includes('VXBotCards.renderInlineKeyboard'), 'messages render the inline keyboard');
  assert.ok(app.includes('VXBotCards.applyInlineBotUpdate'), 'live bot edits are applied');
  assert.ok(app.includes("case 'callback-answer'"), 'WS callback-answer is forwarded');
  assert.ok(app.includes('vx-msg-leaving') && app.includes('prefers-reduced-motion: reduce'), 'delete transition respects reduced motion');
  assert.ok(app.includes("d.botEdit") && app.includes("editMessageText"), 'bot edit comments present');

  const css = fs.readFileSync(path.join(ROOT, 'public', 'tg', 'bot-cards.css'), 'utf8');
  assert.ok(/\.vx-ikb\s*\{[^}]*gap:\s*4px/.test(css), 'keyboard gap 4px');
  assert.ok(/\.vx-ikb-row\s*\{[^}]*gap:\s*4px/.test(css), 'row gap 4px');
  assert.ok(/\.vx-ikb-btn\s*\{[^}]*min-height:\s*4[0-9]px/.test(css), 'touch target >= 40px');
  assert.ok(/\.vx-ikb-btn\s*\{[^}]*backdrop-filter:\s*blur/.test(css), 'glass blur on buttons');
  assert.ok(/\.vx-ikb-btn:active\s*\{[^}]*scale\(\.97\)/.test(css), 'press scale .97');
  assert.ok(/\.vx-ikb-btn:focus-visible/.test(css), 'visible keyboard focus');
  assert.ok(/\.vx-ikb-txt\s*\{[^}]*text-overflow:\s*ellipsis/.test(css), 'label ellipsis');
  assert.ok(/\.msg:has\(> \.vx-ikb\)/.test(css), 'keyboard matches bubble width outside the bubble');
  assert.ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.vx-ikb-btn/.test(css), 'reduced-motion override');
  assert.ok(/\.vx-tg-dialog-backdrop/.test(css) && /\.vx-tg-dialog-btn\s*\{[^}]*min-height:\s*4[0-9]px/.test(css), 'glass dialog with 40px actions');
  const addedCss = css.slice(css.indexOf('Stage 18 phase 1'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(addedCss), 'no hardcoded colours in new CSS');
});
