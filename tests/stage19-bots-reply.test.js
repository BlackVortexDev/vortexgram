// Stage 19 phase 2 — Telegram-style reply keyboards, commands, bot profile,
// start/stop state and group privacy.
// Run: node --test --test-concurrency=1 tests/stage19-bots-reply.test.js
//
// Covers:
//   * bots.validateReplyMarkup for keyboard / remove_keyboard / force_reply
//     (limits, single action per button, bundled mini-apps, placeholders)
//     and publicReplyMarkup projection
//   * validateMenuButton (default / commands / web_app)
//   * /api/bot/sendMessage with reply keyboard, edit/clear via editMessageText
//     and editMessageReplyMarkup, live message-updated broadcasts, history
//     projection and fromBot flag
//   * getMe + sendChatAction typing broadcast flagged isBot
//   * setMyCommands / getMyCommands / deleteMyCommands scopes (default,
//     all_private_chats, all_group_chats, chat:<id>) and /api/bot-commands
//     resolution order + access control
//   * setChatMenuButton validation and projection
//   * PATCH /api/bots/:username profile fields, avatar upload ownership +
//     magic bytes, /api/user/:username bot projection and /b/:username deep
//     link HTML injection
//   * /api/bots/:username/start|stop state, /start update enqueue, stopped DM
//     silence, restart, group privacy on/off, allowGroups refusal, mini-app
//     result updates
//   * static client/CSS checks: DOM-built (no innerHTML), asset versions,
//     a11y labels, token-only CSS, reduced motion

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const PORT = 42120;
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
        { username: 'alice', role: 'owner' }, { username: 'bob', role: 'member' },
      ], createdAt: 1, avatar: null, username: 'group_one', visibility: 'private', description: 'test',
    },
    {
      id: 'g2', type: 'group', name: 'Group Two', owner: 'bob', members: [{ username: 'bob', role: 'owner' }],
      createdAt: 1, avatar: null, username: 'group_two', visibility: 'private', description: 'test',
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
      BOT_KEY_PEPPER: PEPPER, BOT_PEPPER_FILE: path.join(os.tmpdir(), 'vx-bot-reply-test-pepper'),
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
async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitUntil(pred, timeout = 4000) {
  const start = Date.now();
  for (;;) {
    if (await pred()) return true;
    if (Date.now() - start > timeout) return false;
    await sleep(60);
  }
}

let nextPort = PORT;
async function withServer(t, fn) {
  const port = nextPort++;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-bot-reply-'));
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

async function createBot(base, token, username, extra) {
  const r = await api(base, 'POST', '/api/bots', token, {
    username, displayName: 'Bot ' + username, bio: 'ربات تست',
    commands: [{ name: '/start', description: 'شروع' }],
    ...(extra || {}),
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
    ws, events, ready,
    send(obj) { ws.send(JSON.stringify(obj)); },
    waitFor(pred, timeout = 5000) {
      const found = events.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const to = setTimeout(() => reject(new Error('ws wait timeout')), timeout);
        waiters.push({ pred, resolve: (d) => { clearTimeout(to); resolve(d); } });
      });
    },
    history(roomId) {
      for (let i = events.length - 1; i >= 0; i--) {
        if (events[i].type === 'history' && events[i].roomId === roomId) events.splice(i, 1);
      }
      ws.send(JSON.stringify({ type: 'history', roomId }));
      return this.waitFor((d) => d.type === 'history' && d.roomId === roomId);
    },
    close() { try { ws.close(); } catch (e) {} }
  };
}

async function getUpdates(base, key, body) {
  const r = await api(base, 'POST', '/api/bot/getUpdates', key, body || { limit: 100 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.d));
  return r.d.updates || [];
}
async function clearUpdates(base, key) {
  const q = await getUpdates(base, key);
  const max = q.reduce((m, u) => Math.max(m, Number(u.update_id) || 0), 0);
  if (max) await api(base, 'POST', '/api/bot/getUpdates', key, { offset: max + 1, limit: 100 });
}

/* --------------------------------------------------------------------- */
/* Unit: reply markup + projection + menu button                         */
/* --------------------------------------------------------------------- */

test('stage19 ph2 unit: validateReplyMarkup supports reply keyboards/remove/force_reply and publicReplyMarkup projects them', () => {
  const keyboard = {
    keyboard: [
      [{ text: 'ارسال مخاطب', request_contact: true }, { text: 'موقعیت', request_location: true }],
      [{ text: 'نظرسنجی', request_poll: { type: 'quiz' } }, { text: 'مینی‌اپ', web_app: { app: 'poll' } }],
      [{ text: 'دکمهٔ ساده' }],
    ],
    resize_keyboard: true, one_time_keyboard: true, is_persistent: true,
    input_field_placeholder: 'یک گزینه انتخاب کن',
  };
  const v = bots.validateReplyMarkup(keyboard);
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  assert.deepStrictEqual(v.markup.keyboard[0][0], { text: 'ارسال مخاطب', request_contact: true });
  assert.deepStrictEqual(v.markup.keyboard[0][1], { text: 'موقعیت', request_location: true });
  assert.deepStrictEqual(v.markup.keyboard[1][0], { text: 'نظرسنجی', request_poll: { type: 'quiz' } });
  assert.deepStrictEqual(v.markup.keyboard[1][1], { text: 'مینی‌اپ', web_app: { app: 'poll', url: '/mini-apps/poll.html' } });
  assert.strictEqual(v.markup.resize_keyboard, true);
  assert.strictEqual(v.markup.one_time_keyboard, true);
  assert.strictEqual(v.markup.is_persistent, true);
  assert.strictEqual(v.markup.input_field_placeholder, 'یک گزینه انتخاب کن');

  const pub = bots.publicReplyMarkup(v.markup);
  assert.deepStrictEqual(pub.keyboard[1][1], { text: 'مینی‌اپ', web_app: { app: 'poll' } }, 'web_app URL not needed client-side');
  assert.strictEqual(pub.input_field_placeholder, 'یک گزینه انتخاب کن');
  assert.strictEqual(pub.one_time_keyboard, true);

  const removed = bots.validateReplyMarkup({ remove_keyboard: true, selective: true });
  assert.strictEqual(removed.ok, true);
  assert.deepStrictEqual(removed.markup, { remove_keyboard: true, selective: true });
  assert.deepStrictEqual(bots.publicReplyMarkup(removed.markup), { remove_keyboard: true });

  const fr = bots.validateReplyMarkup({ force_reply: true, input_field_placeholder: 'پاسخ' });
  assert.strictEqual(fr.ok, true);
  assert.strictEqual(fr.markup.force_reply, true);
  assert.strictEqual(fr.markup.input_field_placeholder, 'پاسخ');
  assert.deepStrictEqual(bots.publicReplyMarkup(fr.markup), { force_reply: true, input_field_placeholder: 'پاسخ' });

  const rows13 = Array.from({ length: 13 }, () => [{ text: 'x' }]);
  const ninePerRow = Array.from({ length: 9 }, (_, i) => ({ text: 'b' + i }));
  const sixtyOne = [];
  for (let r = 0; r < 9; r++) sixtyOne.push(Array.from({ length: 7 }, (_, i) => ({ text: 'b' + r + '_' + i })));
  const bad = [
    [{}, 'no markup type'],
    [{ keyboard: [] }, 'empty keyboard'],
    [{ keyboard: [[]] }, 'only empty rows'],
    [{ keyboard: rows13 }, 'more than 12 rows'],
    [{ keyboard: [ninePerRow] }, 'more than 8 per row'],
    [{ keyboard: sixtyOne }, 'more than 60 buttons'],
    [{ keyboard: [[{ text: '' }]] }, 'empty text'],
    [{ keyboard: [[{ text: 'x'.repeat(65) }]] }, 'text > 64'],
    [{ keyboard: [[{ text: 'x', request_contact: true, request_location: true }]] }, 'two actions on one button'],
    [{ keyboard: [[{ text: 'x', request_poll: 'quiz' }]] }, 'request_poll must be an object'],
    [{ keyboard: [[{ text: 'x', request_poll: { type: 'evil' } }]] }, 'bad poll type'],
    [{ keyboard: [[{ text: 'x', web_app: { app: 'evil' } }]] }, 'unknown mini-app'],
    [{ keyboard: [[{ text: 'x' }]], input_field_placeholder: 'p'.repeat(65) }, 'placeholder > 64'],
    [{ keyboard: [[{ text: 'x' }]], remove_keyboard: true }, 'keyboard + remove_keyboard'],
    [{ keyboard: [[{ text: 'x' }]], inline_keyboard: [[{ text: 'y', callback_data: 'z' }]] }, 'keyboard + inline_keyboard'],
    [{ remove_keyboard: true, force_reply: true }, 'remove_keyboard + force_reply'],
    [{ force_reply: 'yes' }, 'force_reply must be true'],
    [{ inline_keyboard: [] }, 'empty inline keyboard rejected on send'],
  ];
  for (const [input, label] of bad) {
    const r = bots.validateReplyMarkup(input);
    assert.strictEqual(r.ok, false, label + ' must be rejected');
    assert.ok(r.status >= 400, label + ' has http status');
  }
  const removeEmpty = bots.validateReplyMarkup({ remove_keyboard: false, keyboard: [[{ text: 'ok' }]] });
  assert.strictEqual(removeEmpty.ok, true);

  // Menu button
  assert.deepStrictEqual(bots.validateMenuButton({ type: 'default' }), { ok: true, menuButton: { type: 'default' } });
  assert.deepStrictEqual(bots.validateMenuButton({ type: 'commands' }), { ok: true, menuButton: { type: 'commands', text: 'منو' } });
  assert.deepStrictEqual(bots.validateMenuButton({ type: 'commands', text: 'دستورها' }), { ok: true, menuButton: { type: 'commands', text: 'دستورها' } });
  const webApp = bots.validateMenuButton({ type: 'web_app', text: 'نظرسنجی', web_app: { app: 'poll' } });
  assert.strictEqual(webApp.ok, true);
  assert.deepStrictEqual(webApp.menuButton, { type: 'web_app', text: 'نظرسنجی', web_app: { app: 'poll', url: '/mini-apps/poll.html' } });
  assert.strictEqual(bots.validateMenuButton({ type: 'web_app' }).ok, false, 'web_app without app rejected');
  assert.strictEqual(bots.validateMenuButton({ type: 'web_app', web_app: { app: 'evil' } }).ok, false, 'unknown app rejected');
  assert.strictEqual(bots.validateMenuButton({ type: 'wat' }).ok, false);
  assert.strictEqual(bots.validateMenuButton('commands').ok, false);
  assert.strictEqual(bots.validateMenuButton(null).menuButton, null);
});

/* --------------------------------------------------------------------- */
/* Integration A: keyboards + chat actions + commands + profile          */
/* --------------------------------------------------------------------- */

test('stage19 ph2 API: reply keyboards, typing, commands/scopes, menu button, profile + avatar + deep link', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const a = await createBot(base, 'tokenAlice', 'bot_owner1');
    const keyA = a.apiKey;
    const dm = 'dm:alice|bot_owner1';
    const aliceWs = wsConnect(base, 'tokenAlice');
    const bobWs = wsConnect(base, 'tokenBob');
    await Promise.all([aliceWs.ready, bobWs.ready]);
    t.after(() => { aliceWs.close(); bobWs.close(); });

    /* ---- getMe + typing ---- */
    assert.strictEqual((await api(base, 'GET', '/api/bot/getMe', 'tokenAlice')).status, 401, 'user token is not a bot key');
    const me = await api(base, 'GET', '/api/bot/getMe', keyA);
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.d.username, 'bot_owner1');
    assert.strictEqual(me.d.is_bot, true);
    assert.strictEqual(me.d.can_join_groups, true);
    assert.strictEqual(me.d.can_read_all_group_messages, false);

    assert.strictEqual((await api(base, 'POST', '/api/bot/sendChatAction', keyA, { chatId: 'alice', action: 'dancing' })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendChatAction', keyA, { action: 'typing' })).status, 400, 'target required');
    const typing = await api(base, 'POST', '/api/bot/sendChatAction', keyA, { chatId: 'alice', action: 'typing' });
    assert.strictEqual(typing.status, 200, JSON.stringify(typing.d));
    const typingEv = await aliceWs.waitFor((d) => d.type === 'typing' && d.roomId === dm && d.username === 'bot_owner1');
    assert.strictEqual(typingEv.isBot, true);
    assert.strictEqual(typingEv.action, 'typing');
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendChatAction', keyA, { roomId: 'dm:alice|bob', action: 'typing' })).status, 403, 'foreign DM refused');

    /* ---- send with reply keyboard + projection ---- */
    const kb = {
      keyboard: [
        [{ text: 'ارسال مخاطب', request_contact: true }],
        [{ text: 'موقعیت', request_location: true }, { text: 'نظرسنجی', request_poll: { type: 'regular' } }],
        [{ text: 'مینی‌اپ', web_app: { app: 'poll' } }],
        [{ text: 'دکمهٔ ساده' }],
      ],
      resize_keyboard: true, one_time_keyboard: true, input_field_placeholder: 'یک گزینه انتخاب کن',
    };
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'x', reply_markup: { keyboard: [] } })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'x', reply_markup: { keyboard: [[{ text: 'x', request_contact: true, request_location: true }]] } })).status, 400);
    const sent = await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'منوی ربات', reply_markup: kb });
    assert.strictEqual(sent.status, 201, JSON.stringify(sent.d));
    const mid = sent.d.messageId;
    const live = await aliceWs.waitFor((d) => d.type === 'message' && d.message && d.message.id === mid);
    assert.strictEqual(live.message.fromBot, true);
    assert.ok(!('botMsgId' in live.message), 'internal bot message id is not broadcast');
    assert.strictEqual(live.message.replyMarkup.keyboard.length, 4);
    assert.strictEqual(live.message.replyMarkup.keyboard[0][0].request_contact, true);
    assert.strictEqual(live.message.replyMarkup.keyboard[1][1].request_poll.type, 'regular');
    assert.deepStrictEqual(live.message.replyMarkup.keyboard[2][0].web_app, { app: 'poll' });

    const hist1 = await aliceWs.history(dm);
    const hm1 = hist1.messages.find((m) => m.id === mid);
    assert.ok(hm1 && hm1.replyMarkup && hm1.replyMarkup.keyboard, 'history carries reply keyboard');
    assert.strictEqual(hm1.replyMarkup.one_time_keyboard, true);
    assert.strictEqual(hm1.replyMarkup.resize_keyboard, true);
    assert.strictEqual(hm1.replyMarkup.input_field_placeholder, 'یک گزینه انتخاب کن');
    assert.strictEqual(hm1.fromBot, true);

    const db1 = await waitDb(dbFile, (d) => (d.messages[dm] || []).some((m) => m.id === mid));
    const raw1 = db1.messages[dm].find((m) => m.id === mid);
    assert.ok(raw1.replyMarkup && raw1.replyMarkup.keyboard, 'raw keyboard stored server-side');
    assert.ok(raw1.botMsgId > 0);

    /* ---- editMessageReplyMarkup → remove_keyboard, then clear ---- */
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageReplyMarkup', keyA, { roomId: dm, messageId: mid, reply_markup: { remove_keyboard: true } })).status, 200);
    const evRemove = await aliceWs.waitFor((d) => d.type === 'message-updated' && d.id === mid && d.botEdit && d.botEdit.replyMarkup);
    assert.strictEqual(evRemove.botEdit.replyMarkup.remove_keyboard, true);
    const histRm = await aliceWs.history(dm);
    assert.strictEqual(histRm.messages.find((m) => m.id === mid).replyMarkup.remove_keyboard, true);

    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageText', keyA, { roomId: dm, messageId: mid, text: 'منوی ربات', reply_markup: null })).status, 200);
    const evClear = await aliceWs.waitFor((d) => d.type === 'message-updated' && d.id === mid && d.botEdit && d.botEdit.replyMarkup === null);
    assert.strictEqual(evClear.botEdit.replyMarkup, null);
    const histClr = await aliceWs.history(dm);
    assert.ok(!histClr.messages.find((m) => m.id === mid).replyMarkup, 'markup cleared from history');

    /* ---- ForceReply + clear through empty inline keyboard ---- */
    const fr = await api(base, 'POST', '/api/bot/sendMessage', keyA, { chatId: 'alice', text: 'پاسخ بده', reply_markup: { force_reply: true, input_field_placeholder: 'نامت را بنویس' } });
    assert.strictEqual(fr.status, 201, JSON.stringify(fr.d));
    const frId = fr.d.messageId;
    const histFr = await aliceWs.history(dm);
    const frMsg = histFr.messages.find((m) => m.id === frId);
    assert.strictEqual(frMsg.replyMarkup.force_reply, true);
    assert.strictEqual(frMsg.replyMarkup.input_field_placeholder, 'نامت را بنویس');
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageReplyMarkup', keyA, { roomId: dm, messageId: frId, reply_markup: { inline_keyboard: [] } })).status, 200);
    const histFr2 = await aliceWs.history(dm);
    assert.ok(!histFr2.messages.find((m) => m.id === frId).replyMarkup, 'empty inline_keyboard clears ForceReply');
    assert.strictEqual((await api(base, 'POST', '/api/bot/editMessageReplyMarkup', keyA, { roomId: dm, messageId: frId })).status, 400, 'markup required');

    /* ---- setMyCommands / getMyCommands / scopes ---- */
    assert.strictEqual((await api(base, 'POST', '/api/bot/setMyCommands', 'tokenAlice', { commands: [] })).status, 401);
    assert.strictEqual((await api(base, 'POST', '/api/bot/setMyCommands', keyA, { commands: 'nope' })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/setMyCommands', keyA, { commands: [], scope: { type: 'evil' } })).status, 400);
    const scDef = await api(base, 'POST', '/api/bot/setMyCommands', keyA, { commands: [{ name: '/start', description: 'شروع' }, { name: 'help', description: 'راهنما' }] });
    assert.strictEqual(scDef.status, 200, JSON.stringify(scDef.d));
    assert.deepStrictEqual(scDef.d.commands, [{ name: 'start', description: 'شروع' }, { name: 'help', description: 'راهنما' }]);
    assert.deepStrictEqual(scDef.d.scope, { type: 'default' });

    const scPriv = await api(base, 'POST', '/api/bot/setMyCommands', keyA, { commands: [{ name: 'ping', description: 'پینگ' }], scope: { type: 'all_private_chats' } });
    assert.strictEqual(scPriv.status, 200, JSON.stringify(scPriv.d));
    const getPriv = await api(base, 'POST', '/api/bot/getMyCommands', keyA, { scope: { type: 'all_private_chats' } });
    assert.strictEqual(getPriv.status, 200);
    assert.deepStrictEqual(getPriv.d.commands, [{ name: 'ping', description: 'پینگ' }]);
    const getPrivQ = await api(base, 'GET', '/api/bot/getMyCommands?scope=' + encodeURIComponent(JSON.stringify({ type: 'all_private_chats' })), keyA);
    assert.strictEqual(getPrivQ.status, 200);
    assert.deepStrictEqual(getPrivQ.d.commands, [{ name: 'ping', description: 'پینگ' }]);

    assert.strictEqual((await api(base, 'POST', '/api/bot/setMyCommands', keyA, { commands: [{ name: 'x' }], scope: { type: 'chat', chat_id: 'group:g1' } })).status, 403, 'bot not in group');
    assert.strictEqual((await api(base, 'POST', '/api/bot/setMyCommands', keyA, { commands: [{ name: 'x' }], scope: { type: 'chat' } })).status, 400, 'chat scope needs chat_id');
    const scChat = await api(base, 'POST', '/api/bot/setMyCommands', keyA, { commands: [{ name: 'private_only', description: 'فقط این چت' }], scope: { type: 'chat', chat_id: dm } });
    assert.strictEqual(scChat.status, 200, JSON.stringify(scChat.d));
    assert.deepStrictEqual(scChat.d.scope, { type: 'chat', chat_id: dm });

    /* ---- /api/bot-commands resolution order ---- */
    assert.strictEqual((await api(base, 'GET', '/api/bot-commands?roomId=' + encodeURIComponent(dm), null)).status, 401);
    assert.strictEqual((await api(base, 'GET', '/api/bot-commands', 'tokenAlice')).status, 400, 'roomId required');
    assert.strictEqual((await api(base, 'GET', '/api/bot-commands?roomId=' + encodeURIComponent(dm), 'tokenBob')).status, 403, 'foreign DM denied');
    const bc1 = await api(base, 'GET', '/api/bot-commands?roomId=' + encodeURIComponent(dm), 'tokenAlice');
    assert.strictEqual(bc1.status, 200, JSON.stringify(bc1.d));
    assert.strictEqual(bc1.d.bots.length, 1);
    assert.strictEqual(bc1.d.bots[0].username, 'bot_owner1');
    assert.deepStrictEqual(bc1.d.bots[0].commands, [{ name: 'private_only', description: 'فقط این چت' }]);
    assert.strictEqual(bc1.d.bots[0].state.started, false);

    assert.strictEqual((await api(base, 'POST', '/api/bot/deleteMyCommands', keyA, { scope: { type: 'chat', chat_id: dm } })).status, 200);
    const bc2 = await api(base, 'GET', '/api/bot-commands?roomId=' + encodeURIComponent(dm), 'tokenAlice');
    assert.deepStrictEqual(bc2.d.bots[0].commands, [{ name: 'ping', description: 'پینگ' }], 'falls back to all_private_chats');
    assert.strictEqual((await api(base, 'POST', '/api/bot/deleteMyCommands', keyA, { scope: { type: 'all_private_chats' } })).status, 200);
    const bc3 = await api(base, 'GET', '/api/bot-commands?roomId=' + encodeURIComponent(dm), 'tokenAlice');
    assert.deepStrictEqual(bc3.d.bots[0].commands.map((c) => c.name), ['start', 'help'], 'falls back to default');

    /* ---- setChatMenuButton ---- */
    assert.strictEqual((await api(base, 'POST', '/api/bot/setChatMenuButton', keyA, {})).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/setChatMenuButton', keyA, { menu_button: { type: 'evil' } })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/setChatMenuButton', keyA, { menu_button: { type: 'web_app', web_app: { app: 'evil' } } })).status, 400);
    const mb1 = await api(base, 'POST', '/api/bot/setChatMenuButton', keyA, { menu_button: { type: 'commands', text: 'دستورها' } });
    assert.strictEqual(mb1.status, 200, JSON.stringify(mb1.d));
    assert.deepStrictEqual(mb1.d.menuButton, { type: 'commands', text: 'دستورها' });
    const mb2 = await api(base, 'POST', '/api/bot/setChatMenuButton', keyA, { menu_button: { type: 'web_app', text: 'نظرسنجی', web_app: { app: 'poll' } } });
    assert.strictEqual(mb2.status, 200, JSON.stringify(mb2.d));
    assert.strictEqual(mb2.d.menuButton.web_app.app, 'poll');
    assert.strictEqual(mb2.d.menuButton.web_app.url, '/mini-apps/poll.html');
    const bc4 = await api(base, 'GET', '/api/bot-commands?roomId=' + encodeURIComponent(dm), 'tokenAlice');
    assert.strictEqual(bc4.d.bots[0].menuButton.type, 'web_app');

    /* ---- PATCH profile fields + access control ---- */
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenBob', { shortDescription: 'hack' })).status, 403, 'non-owner denied');
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { shortDescription: 'x'.repeat(121) })).status, 400, 'shortDescription max');
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { description: 'x'.repeat(600) })).status, 400, 'description max');
    const patched = await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', {
      shortDescription: 'ربات نمونه برای تست',
      description: 'خط اول\nخط دوم',
      groupPrivacy: false,
      allowGroups: true,
      menuButton: { type: 'commands', text: 'منوی اصلی' },
      commands: [{ name: 'start', description: 'شروع' }, { name: 'help', description: 'کمک' }],
    });
    assert.strictEqual(patched.status, 200, JSON.stringify(patched.d));
    assert.strictEqual(patched.d.bot.profile.shortDescription, 'ربات نمونه برای تست');
    assert.strictEqual(patched.d.bot.profile.description, 'خط اول\nخط دوم');
    assert.strictEqual(patched.d.bot.profile.groupPrivacy, false);
    assert.strictEqual(patched.d.bot.profile.allowGroups, true);
    assert.strictEqual(patched.d.bot.profile.menuButton.text, 'منوی اصلی');
    assert.deepStrictEqual(patched.d.bot.profile.commands.map((c) => c.name), ['start', 'help']);

    const me2 = await api(base, 'GET', '/api/bot/getMe', keyA);
    assert.strictEqual(me2.d.can_read_all_group_messages, true, 'groupPrivacy false reflected in getMe');
    assert.strictEqual(me2.d.can_join_groups, true);

    /* ---- /api/user/:username bot projection ---- */
    const pub = await api(base, 'GET', '/api/user/bot_owner1', 'tokenBob');
    assert.strictEqual(pub.status, 200, JSON.stringify(pub.d));
    assert.strictEqual(pub.d.u.isBot, true);
    assert.strictEqual(pub.d.u.botOwner, 'alice');
    assert.strictEqual(pub.d.u.botProfile.shortDescription, 'ربات نمونه برای تست');
    assert.strictEqual(pub.d.u.botProfile.description, 'خط اول\nخط دوم');
    assert.deepStrictEqual(pub.d.u.botProfile.commands.map((c) => c.name), ['start', 'help']);
    assert.strictEqual(pub.d.u.botProfile.menuButton.type, 'commands');
    assert.strictEqual(pub.d.u.botProfile.groupPrivacy, false);
    assert.strictEqual(pub.d.u.botProfile.allowGroups, true);
    assert.strictEqual(pub.d.u.deepLink, '/b/bot_owner1');
    assert.deepStrictEqual(pub.d.u.botState, { stopped: false, started: false, startedAt: null, lastStartParam: null });
    assert.ok(!('webhookSecret' in (pub.d.u.botProfile || {})), 'webhook secret never in public profile');

    /* ---- avatar upload: owner only, magic bytes, clear ---- */
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    let uploadedAvatar = null;
    t.after(() => { try { if (uploadedAvatar && uploadedAvatar.startsWith('/uploads/')) fs.unlinkSync(path.join(ROOT, 'public', uploadedAvatar.replace(/^\/uploads\//, 'uploads/'))); } catch (e) {} });
    const fdBob = new FormData();
    fdBob.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
    const bUp = await fetch(base + '/api/bots/bot_owner1/avatar', { method: 'POST', headers: { Authorization: 'Bearer tokenBob' }, body: fdBob });
    assert.strictEqual(bUp.status, 403, 'non-owner avatar upload refused');
    const fd = new FormData();
    fd.append('file', new Blob([png], { type: 'image/png' }), 'avatar.png');
    const up = await fetch(base + '/api/bots/bot_owner1/avatar', { method: 'POST', headers: { Authorization: 'Bearer tokenAlice' }, body: fd });
    const upD = await up.json().catch(() => ({}));
    assert.strictEqual(up.status, 200, JSON.stringify(upD));
    assert.ok(upD.avatar && upD.avatar.startsWith('/uploads/'), 'avatar stored');
    uploadedAvatar = upD.avatar;
    const fdBad = new FormData();
    fdBad.append('file', new Blob([Buffer.from('not a png')], { type: 'image/png' }), 'bad.png');
    const upBad = await fetch(base + '/api/bots/bot_owner1/avatar', { method: 'POST', headers: { Authorization: 'Bearer tokenAlice' }, body: fdBad });
    assert.strictEqual(upBad.status, 400, 'magic bytes enforced');
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { avatarUrl: null })).status, 200);
    const pub2 = await api(base, 'GET', '/api/user/bot_owner1', 'tokenBob');
    assert.strictEqual(pub2.d.u.avatar || null, null, 'avatar cleared');

    /* ---- /b/:username deep link HTML ---- */
    const dl = await fetch(base + '/b/bot_owner1?start=promo_1');
    assert.strictEqual(dl.status, 200);
    const html = await dl.text();
    assert.ok(html.includes('<base href="/">'), 'base href injected for nested assets');
    assert.ok(html.includes('name="vx-bot-deeplink" content="bot_owner1"'), 'deeplink meta injected');
    assert.ok(html.includes('tg/bot-reply.js?v=3') && html.includes('id="composer-bot-menu"'), 'phase 2 client assets served');
    const badDl = await fetch(base + '/b/x', { redirect: 'manual' });
    assert.strictEqual(badDl.status, 302);
    assert.ok(String(badDl.headers.get('location') || '').includes('/app'));
  });
});

/* --------------------------------------------------------------------- */
/* Integration B: start/stop, group privacy, allowGroups, mini-app       */
/* --------------------------------------------------------------------- */

test('stage19 ph2 API: start/stop lifecycle, stopped DM silence, group privacy, allowGroups and mini-app results', async (t) => {
  await withServer(t, async ({ base }) => {
    const a = await createBot(base, 'tokenAlice', 'bot_owner1');
    const keyA = a.apiKey;
    const dm = 'dm:bob|bot_owner1';
    const bobWs = wsConnect(base, 'tokenBob');
    await bobWs.ready;
    t.after(() => bobWs.close());

    /* allowGroups false → refused with 403 + getMe false */
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { allowGroups: false })).status, 200);
    assert.strictEqual((await api(base, 'GET', '/api/bot/getMe', keyA)).d.can_join_groups, false);
    const addRefused = await api(base, 'POST', '/api/groups/g1/members', 'tokenAlice', { username: 'bot_owner1' });
    assert.strictEqual(addRefused.status, 403, 'allowGroups false blocks adding to groups');
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { allowGroups: true })).status, 200);
    assert.strictEqual((await api(base, 'GET', '/api/bot/getMe', keyA)).d.can_join_groups, true);
    assert.strictEqual((await api(base, 'POST', '/api/groups/g1/members', 'tokenAlice', { username: 'bot_owner1' })).status, 200, 'owner adds bot to group');
    await clearUpdates(base, keyA);

    /* group privacy ON (default): only commands, mentions, replies */
    bobWs.send({ type: 'message', roomId: 'group:g1', kind: 'text', content: 'پیام معمولی گروه' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === 'پیام معمولی گروه');
    await sleep(150);
    assert.strictEqual((await getUpdates(base, keyA)).filter((u) => u.text === 'پیام معمولی گروه').length, 0, 'plain group message not delivered with privacy on');

    bobWs.send({ type: 'message', roomId: 'group:g1', kind: 'text', content: '/help@bot_owner1' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === '/help@bot_owner1');
    let got = await waitUntil(async () => (await getUpdates(base, keyA)).some((u) => u.type === 'message' && u.text === '/help@bot_owner1'));
    assert.ok(got, 'group command /help@bot delivered');
    await clearUpdates(base, keyA);

    bobWs.send({ type: 'message', roomId: 'group:g1', kind: 'text', content: '@bot_owner1 سلام ربات' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === '@bot_owner1 سلام ربات');
    got = await waitUntil(async () => (await getUpdates(base, keyA)).some((u) => u.type === 'message' && u.text === '@bot_owner1 سلام ربات'));
    assert.ok(got, 'group @mention delivered');
    await clearUpdates(base, keyA);

    // Reply to the bot's own message
    const botGroupMsg = await api(base, 'POST', '/api/bot/sendMessage', keyA, { roomId: 'group:g1', text: 'پیام ربات در گروه' });
    assert.strictEqual(botGroupMsg.status, 201, JSON.stringify(botGroupMsg.d));
    bobWs.send({
      type: 'message', roomId: 'group:g1', kind: 'text', content: 'پاسخ به ربات',
      replyTo: { id: botGroupMsg.d.messageId, name: 'Bot bot_owner1', snippet: 'پیام ربات در گروه' },
    });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === 'پاسخ به ربات');
    got = await waitUntil(async () => (await getUpdates(base, keyA)).some((u) => u.type === 'message' && u.text === 'پاسخ به ربات'));
    assert.ok(got, 'group reply to bot message delivered');
    await clearUpdates(base, keyA);

    // Command for another bot is ignored
    bobWs.send({ type: 'message', roomId: 'group:g1', kind: 'text', content: '/start@other_bot' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === '/start@other_bot');
    bobWs.send({ type: 'message', roomId: 'group:g1', kind: 'text', content: 'بعد از دستور دیگری' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === 'بعد از دستور دیگری');
    await sleep(150);
    const afterOther = await getUpdates(base, keyA);
    assert.strictEqual(afterOther.filter((u) => u.text === '/start@other_bot' || u.text === 'بعد از دستور دیگری').length, 0, 'commands for another bot ignored');

    /* group privacy OFF: every group message delivered */
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { groupPrivacy: false })).status, 200);
    bobWs.send({ type: 'message', roomId: 'group:g1', kind: 'text', content: 'پیام عمومی بدون منشن' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === 'پیام عمومی بدون منشن');
    got = await waitUntil(async () => (await getUpdates(base, keyA)).some((u) => u.type === 'message' && u.text === 'پیام عمومی بدون منشن'));
    assert.ok(got, 'privacy off delivers plain group messages');

    /* mini-app result from reply keyboard */
    await clearUpdates(base, keyA);
    assert.strictEqual((await api(base, 'POST', '/api/bots/bot_owner1/miniapp-result', 'tokenBob', { app: 'evil', roomId: 'group:g1', data: {} })).status, 400);
    const mr = await api(base, 'POST', '/api/bots/bot_owner1/miniapp-result', 'tokenBob', {
      app: 'poll', roomId: 'group:g1', data: { question: 'سوال', options: ['الف', 'ب'] }, context: 'reply_keyboard',
    });
    assert.strictEqual(mr.status, 200, JSON.stringify(mr.d));
    got = await waitUntil(async () => (await getUpdates(base, keyA)).some((u) => u.type === 'miniapp_result' && u.app === 'poll'));
    assert.ok(got, 'miniapp_result update enqueued');
    const mrUpd = (await getUpdates(base, keyA)).find((u) => u.type === 'miniapp_result');
    assert.strictEqual(mrUpd.context, 'reply_keyboard');

    /* start / stop lifecycle */
    assert.strictEqual((await api(base, 'POST', '/api/bots/bot_owner1/start', null, {})).status, 401);
    assert.strictEqual((await api(base, 'POST', '/api/bots/nope_bot/start', 'tokenBob', {})).status, 404);
    assert.strictEqual((await api(base, 'POST', '/api/bots/bot_owner1/start', 'tokenBob', { param: 'bad param!' })).status, 400);
    await clearUpdates(base, keyA);
    const st1 = await api(base, 'POST', '/api/bots/bot_owner1/start', 'tokenBob', { param: 'promo_1' });
    assert.strictEqual(st1.status, 200, JSON.stringify(st1.d));
    assert.strictEqual(st1.d.roomId, dm);
    assert.strictEqual(st1.d.state.started, true);
    assert.strictEqual(st1.d.state.stopped, false);
    assert.strictEqual(st1.d.state.lastStartParam, 'promo_1');
    got = await waitUntil(async () => (await getUpdates(base, keyA)).some((u) => u.type === 'message' && u.command === 'start' && u.start_param === 'promo_1'));
    assert.ok(got, '/start update enqueued with start_param');

    const userAfterStart = await api(base, 'GET', '/api/user/bot_owner1', 'tokenBob');
    assert.strictEqual(userAfterStart.d.u.botState.started, true);
    assert.strictEqual(userAfterStart.d.u.botState.lastStartParam, 'promo_1');

    /* DM message while started is delivered */
    await clearUpdates(base, keyA);
    bobWs.send({ type: 'message', roomId: dm, kind: 'text', content: 'سلام خصوصی' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === 'سلام خصوصی');
    got = await waitUntil(async () => (await getUpdates(base, keyA)).some((u) => u.type === 'message' && u.text === 'سلام خصوصی'));
    assert.ok(got, 'started bot receives DM');

    /* stop → DM ignored; REST /start restarts */
    const stop1 = await api(base, 'POST', '/api/bots/bot_owner1/stop', 'tokenBob', {});
    assert.strictEqual(stop1.status, 200, JSON.stringify(stop1.d));
    assert.strictEqual(stop1.d.state.stopped, true);
    const userStopped = await api(base, 'GET', '/api/user/bot_owner1', 'tokenBob');
    assert.strictEqual(userStopped.d.u.botState.stopped, true);
    await clearUpdates(base, keyA);
    bobWs.send({ type: 'message', roomId: dm, kind: 'text', content: 'بعد از توقف' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === 'بعد از توقف');
    await sleep(180);
    assert.strictEqual((await getUpdates(base, keyA)).filter((u) => u.text === 'بعد از توقف').length, 0, 'stopped bot ignores DM');

    /* /start typed in DM wakes the bot with start payload */
    bobWs.send({ type: 'message', roomId: dm, kind: 'text', content: '/start mystart' });
    await bobWs.waitFor((d) => d.type === 'message' && d.message && d.message.content === '/start mystart');
    got = await waitUntil(async () => (await getUpdates(base, keyA)).some((u) => u.type === 'message' && u.command === 'start' && u.start_param === 'mystart'));
    assert.ok(got, 'typed /start wakes stopped bot');
    const userRestarted = await api(base, 'GET', '/api/user/bot_owner1', 'tokenBob');
    assert.strictEqual(userRestarted.d.u.botState.stopped, false);
    assert.strictEqual(userRestarted.d.u.botState.lastStartParam, 'mystart');

    /* stop again then REST restart with empty param */
    assert.strictEqual((await api(base, 'POST', '/api/bots/bot_owner1/stop', 'tokenBob', {})).status, 200);
    const st2 = await api(base, 'POST', '/api/bots/bot_owner1/start', 'tokenBob', {});
    assert.strictEqual(st2.status, 200);
    assert.strictEqual(st2.d.state.stopped, false);
    assert.strictEqual(st2.d.state.started, true);
  });
});

/* --------------------------------------------------------------------- */
/* Static: client assets, a11y, DOM-only, token-only CSS                 */
/* --------------------------------------------------------------------- */

test('stage19 ph2 static: client files are DOM-built, assets bumped, CSS token-only and accessible', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const reply = read('public/tg/bot-reply.js');
  const info = read('public/tg/bot-info.js');
  const cards = read('public/bot-cards.js');
  const css = read('public/tg/bot-cards.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const app = read('public/app.js');
  const icons = read('public/icons.js');

  for (const [name, src] of [['bot-reply.js', reply], ['bot-info.js', info], ['bot-cards.js', cards]]) {
    assert.ok(!/\binnerHTML\s*=/.test(src), name + ' must not assign innerHTML');
    assert.ok(!/\bouterHTML\s*=/.test(src), name + ' must not assign outerHTML');
  }

  // Reply keyboard / ForceReply / commands / bot menu / consent wiring
  assert.ok(reply.includes('window.VXBotReply'), 'exports VXBotReply');
  for (const token of [
    'request_contact', 'request_location', 'request_poll', 'web_app', 'remove_keyboard', 'force_reply',
    'one_time_keyboard', 'is_persistent', 'input_field_placeholder', '/api/bot-commands',
    'showDialog', 'openMiniApp', 'openBotMenu', 'composer-bot-menu', 'composer-kb-toggle',
    'reply-kb', 'vx-rkb', 'aria-expanded',
  ]) {
    assert.ok(reply.includes(token), 'bot-reply.js handles ' + token);
  }

  // Bot profile sheet
  assert.ok(info.includes('window.VXBotInfo'), 'exports VXBotInfo');
  for (const token of [
    '/start', '/stop', 'راه‌اندازی مجدد', 'شروع', 'باز کردن گفتگو', 'توقف ربات',
    'deepLinkFor', 'vx-botp-cta', 'vx-botp-actions', 'vx-botp-cmd', 'showDialog', 'allowGroups',
    'aria-modal', 'Escape', 'role', 'shortDescription', 'description', 'groupPrivacy',
  ]) {
    assert.ok(info.includes(token), 'bot-info.js includes ' + token);
  }
  assert.ok(info.includes("icon('chevron-right')") || info.includes("icon('arrow-right')"), 'back icon set');

  // Creator management adds profile fields / menu button / avatar upload
  for (const token of ['shortDescription', 'description', 'groupPrivacy', 'allowGroups', '/avatar', 'menuButton', 'showDialog', 'miniapp-result']) {
    assert.ok(cards.includes(token), 'bot-cards.js includes ' + token);
  }

  // index.html + sw.js asset versions and hooks
  assert.ok(html.includes('id="composer-bot-menu"') && html.includes('id="composer-kb-toggle"'), 'composer buttons present');
  assert.ok(html.includes('tg/bot-reply.js?v=3'), 'bot-reply script included');
  assert.ok(html.includes('tg/bot-cards.css?v=9') && html.includes('bot-cards.js?v=6'), 'bot assets bumped');
  assert.ok(html.includes('app.js?v=356') && html.includes('tg/bot-info.js?v=22') && html.includes('icons.js?v=105'), 'client assets bumped');
  assert.ok(sw.includes("vortex-v530"), 'SW cache bumped');
  for (const asset of ['/tg/bot-reply.js?v=3', '/tg/bot-cards.css?v=9', '/bot-cards.js?v=6', '/tg/bot-info.js?v=22', '/app.js?v=356', '/icons.js?v=105']) {
    assert.ok(sw.includes(asset), 'SW shell includes ' + asset);
  }
  assert.ok(app.includes('vx-bot-deeplink') && app.includes('_deepBot') && app.includes('VXBotInfo.open'), 'deep link handling in app.js');
  assert.ok(app.includes('renderCommandPop') && app.includes('insertCommand') && app.includes('VXBotReply'), 'command palette + reply hooks in app.js');
  for (const ic of ["'keyboard'", "'chevron-up'", "'robot'", "'refresh-cw'"]) {
    assert.ok(icons.includes(ic), 'icons.js has ' + ic);
  }

  // Phase 2 CSS block: token-only colours, touch targets, focus, reduced motion
  const marker = css.indexOf('Stage 19 (Phase 2)');
  assert.ok(marker > 0, 'Stage 19 CSS block present');
  // Scope to the Phase 2 block only: later stages append their own CSS.
  const nextStage = css.indexOf('Stage 20 phase 3', marker);
  const block = css.slice(marker, nextStage > 0 ? nextStage : undefined);
  for (const sel of ['#reply-kb.vx-rkb', '.vx-rkb-row', '.vx-rkb-btn', '.vx-botp-cta', '.vx-botp-act', '.vx-botp-cmd', '#mention-pop .vx-cmd-item', '.vx-cmd-av']) {
    assert.ok(block.includes(sel), 'CSS has ' + sel);
  }
  assert.ok(block.includes('min-height: 52px') && block.includes('min-height: 42px') && block.includes('min-height: 40px'), 'touch targets sized');
  assert.ok(block.includes(':focus-visible'), 'focus-visible styles');
  assert.ok(block.includes('@media (prefers-reduced-motion: reduce)'), 'reduced motion honored');
  assert.ok(block.includes('@media (max-width: 430px)'), 'narrow mobile layout');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), 'no hardcoded hex colors in Phase 2 CSS');
  assert.ok(!/\brgba?\(|\bhsla?\(/i.test(block), 'no hardcoded rgb/hsl colors in Phase 2 CSS');
  assert.ok(!/overflow-x\s*:\s*(scroll|auto)/i.test(block), 'no forced horizontal overflow');
});
