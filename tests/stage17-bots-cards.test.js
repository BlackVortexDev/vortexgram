// Stage 17 item 7 — bot cards, mini-apps, creator management.
// Run: node --test --test-concurrency=1 tests/stage17-bots-cards.test.js
//
// Covers:
//   * bots.validateCard sanitization (markup stripped, allow-listed keys, http(s)
//     URLs only, allow-listed webapp ids, size/count bounds)
//   * validateCommands / validateFormValues / sanitizeWebappData
//   * bot webhook signing + SSRF-safe delivery (injected fetcher + default refusal)
//   * creator bot registration (one-time key, ownership isolation, rotate/revoke,
//     command settings, webhook config)
//   * /api/bot/send-card access control, idempotency, rate limit, stored card
//   * per-viewer projection over WS history / message-updated broadcasts
//   * card actions: callback, poll, form (single submit), mini-app result
//   * /api/bot/getUpdates offset/limit queue semantics
//   * mini-app static headers (SAMEORIGIN + frame-ancestors 'self'), no inline
//     scripts/handlers, sandboxed iframe without allow-same-origin

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const PORT = 41993;
const PEPPER = 'test-pepper-value-that-is-at-least-32-chars-long-yyyy';
const bots = require(path.join(ROOT, 'server', 'bots.js'));
const botWebhook = require(path.join(ROOT, 'server', 'bot-webhook.js'));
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
      id: 'ch_own', type: 'channel', name: 'Own Channel', owner: 'bot_owner1',
      members: [{ username: 'bot_owner1', role: 'owner' }],
      createdAt: 1, avatar: null, username: 'own_channel', visibility: 'public', description: 'test',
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
      BOT_KEY_PEPPER: PEPPER, BOT_PEPPER_FILE: path.join(os.tmpdir(), 'vx-bot-card-test-pepper'),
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
async function waitDb(file, pred, timeout = 5000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout) {
    try {
      const d = readDb(file);
      last = d;
      if (!pred || pred(d)) return d;
    } catch (e) { /* file mid-write */ }
    await new Promise((r) => setTimeout(r, 60));
  }
  return last || readDb(file);
}

let nextPort = PORT;
async function withServer(t, fn) {
  const port = nextPort++;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-bot-card-'));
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

async function createBot(base, token, username = 'bot_owner1') {
  const r = await api(base, 'POST', '/api/bots', token, {
    username, displayName: 'Bot Owner One', bio: 'ربات تست',
    commands: [{ name: '/start', description: 'شروع' }, { name: 'poll', description: 'نظرسنجی' }],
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

/* --------------------------------------------------------------------- */
/* Unit: card validation + sanitization                                  */
/* --------------------------------------------------------------------- */

test('stage17 item7 unit: validateCard strips markup, drops unknown keys and rejects unsafe URLs/apps', () => {
  const clean = bots.validateCard({
    title: '<script>alert(1)</script>عنوان کارت',
    text: '<b>متن</b> <img src=x onerror=alert(2)>مهم',
    html: '<iframe src="https://evil.example"></iframe>',
    dangerous: { __proto__: { x: 1 } },
    poll: { question: '<b>کدام؟</b>', options: ['یک', 'دو', '<i>سه</i>'] },
    form: {
      title: 'فرم کوتاه',
      fields: [
        { name: 'full_name', label: '<b>نام</b>', type: 'text', required: true },
        { name: 'color', label: 'رنگ', type: 'select', options: ['قرمز', 'آبی'] },
        { name: 'count', label: 'تعداد', type: 'number' },
      ],
    },
    buttons: [
      { type: 'callback', label: '<i>تأیید</i>', data: 'ok' },
      { type: 'link', label: 'سایت', url: 'https://example.com/page?x=1' },
      { type: 'webapp', label: 'تقسیم هزینه', app: 'expense' },
    ],
  });
  assert.strictEqual(clean.ok, true, JSON.stringify(clean));
  const card = clean.card;
  assert.strictEqual(card.html, undefined, 'unknown top-level keys are dropped');
  assert.strictEqual(card.dangerous, undefined);
  const serialized = JSON.stringify(card);
  assert.ok(!serialized.includes('<') && !serialized.includes('>'), 'no angle brackets survive anywhere: ' + serialized);
  assert.ok(card.title.includes('عنوان کارت') && !card.title.includes('script'));
  assert.ok(card.text.includes('متن') && card.text.includes('مهم'));
  assert.strictEqual(card.poll.question, 'کدام؟');
  assert.deepStrictEqual(card.poll.options, ['یک', 'دو', 'سه']);
  assert.strictEqual(card.poll.votes && Object.keys(card.poll.votes).length, 0);
  assert.strictEqual(card.form.fields.length, 3);
  assert.strictEqual(card.form.fields[0].name, 'full_name');
  assert.strictEqual(card.buttons.length, 3);
  assert.strictEqual(card.buttons[0].type, 'callback');
  assert.strictEqual(card.buttons[0].label, 'تأیید');
  assert.strictEqual(card.buttons[1].url, 'https://example.com/page?x=1');
  assert.strictEqual(card.buttons[2].app, 'expense');

  const bad = [
    [{}, 'empty'],
    [{ imageUrl: 'javascript:alert(1)', text: 'x' }, 'javascript image'],
    [{ imageUrl: 'http://127.0.0.1/x.png', text: 'x' }, 'private image'],
    [{ imageUrl: 'https://example.com/x.svg', text: 'x' }, 'svg image'],
    [{ text: 'x', buttons: [{ type: 'link', label: 'x', url: 'javascript:alert(1)' }] }, 'js link'],
    [{ text: 'x', buttons: [{ type: 'webapp', label: 'x', app: 'evil' }] }, 'unknown mini-app'],
    [{ text: 'x', buttons: [{ type: 'bogus', label: 'x' }] }, 'unknown button type'],
    [{ poll: { question: 'تنها؟', options: ['یک'] } }, 'poll needs 2 options'],
    [{ form: { title: 'خالی', fields: [] } }, 'form needs a field'],
    [{ text: 'x', buttons: Array.from({ length: 9 }, (_, i) => ({ type: 'callback', label: 'b' + i, data: 'd' + i })) }, 'too many buttons'],
  ];
  for (const [input, label] of bad) {
    const v = bots.validateCard(input);
    assert.strictEqual(v.ok, false, label + ' must be rejected');
    assert.ok(v.status >= 400, label + ' has http status');
  }
  assert.ok(bots.LIMITS.cardBytesMax > 0 && bots.LIMITS.cardRateMax > 0, 'card limits are defined');
  assert.deepStrictEqual([...bots.MINI_APPS].sort(), ['calendar', 'expense', 'poll']);
});

test('stage17 item7 unit: validateCommands / validateFormValues / sanitizeWebappData bound and clean input', () => {
  const cmds = bots.validateCommands([
    '/Start', { name: 'help', description: 'راهنما' }, { name: 'help', description: 'تکراری' },
    { name: 'bad name!', description: 'x' }, 'survey', ...Array.from({ length: 30 }, (_, i) => ({ name: 'c' + i, description: 'd' }))
  ]);
  assert.ok(cmds.length <= bots.LIMITS.commandsMax, 'commands capped');
  assert.strictEqual(cmds[0].name, 'start');
  assert.strictEqual(cmds[1].name, 'help');
  assert.strictEqual(cmds.filter((c) => c.name === 'help').length, 1, 'duplicates dropped');
  assert.ok(!cmds.some((c) => c.name.includes(' ')), 'invalid names dropped');

  const form = { fields: [
    { name: 'name', label: 'نام', type: 'text', required: true },
    { name: 'age', label: 'سن', type: 'number' },
    { name: 'color', label: 'رنگ', type: 'select', options: ['قرمز', 'آبی'] },
    { name: 'email', label: 'ایمیل', type: 'email' },
  ] };
  assert.strictEqual(bots.validateFormValues(form, { age: 12 }).status, 400, 'required field enforced');
  assert.strictEqual(bots.validateFormValues(form, { name: 'علی', color: 'سبز' }).status, 400, 'select option enforced');
  const ok = bots.validateFormValues(form, { name: '<b>علی</b>', age: '42', color: 'آبی', email: 'a@b.co', extra: 'drop', __proto__: 'x' });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(ok.values.name, 'علی');
  assert.strictEqual(ok.values.age, 42);
  assert.strictEqual(ok.values.color, 'آبی');
  assert.strictEqual(ok.values.extra, undefined, 'unknown form keys dropped');

  const web = bots.sanitizeWebappData({ title: '<b>شام</b>', total: 500000, people: ['علی', '<i>سارا</i>'], meta: { note: '<script>x</script>ok', __proto__: { bad: 1 } } });
  assert.strictEqual(web.ok, true);
  assert.strictEqual(web.data.title, 'شام');
  assert.strictEqual(web.data.total, 500000);
  assert.deepStrictEqual(web.data.people, ['علی', 'سارا']);
  assert.strictEqual(web.data.meta.note, 'xok');
  assert.strictEqual(web.data.meta.bad, undefined);
  assert.strictEqual(bots.sanitizeWebappData(null).ok, false);
  assert.strictEqual(bots.sanitizeWebappData({}).ok, false);
});

/* --------------------------------------------------------------------- */
/* Unit: webhook signing + SSRF-safe delivery                            */
/* --------------------------------------------------------------------- */

test('stage17 item7 unit: bot webhook signs bodies with HMAC and delivers via injected fetcher only', async () => {
  const profile = { webhookUrl: 'https://hooks.example.com/vx', webhookSecret: 's3cret-key-123' };
  const update = { update_id: 7, type: 'callback', from: 'alice', data: 'yes' };
  const req = botWebhook.buildRequest(profile, update);
  assert.strictEqual(req.method, 'POST');
  assert.strictEqual(req.url, profile.webhookUrl);
  const expectedSig = 'sha256=' + crypto.createHmac('sha256', profile.webhookSecret).update(req.body).digest('hex');
  assert.strictEqual(botWebhook.signature(profile.webhookSecret, req.body), expectedSig);
  assert.strictEqual(req.headers['X-Vortex-Signature'], expectedSig);
  assert.strictEqual(req.headers['X-Vortex-Event'], 'callback');
  assert.deepStrictEqual(JSON.parse(req.body), { update });

  const calls = [];
  const okRes = await botWebhook.deliverWebhook(profile, update, {
    fetcher: async (url, opts) => { calls.push({ url, opts }); return { statusCode: 204, resume() {} }; },
  });
  assert.strictEqual(okRes.ok, true);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].opts.method, 'POST');
  assert.strictEqual(calls[0].opts.body, req.body);
  assert.strictEqual(calls[0].opts.headers['X-Vortex-Signature'], expectedSig);

  const non2xx = await botWebhook.deliverWebhook(profile, update, {
    fetcher: async () => ({ statusCode: 500, resume() {} }),
  });
  assert.strictEqual(non2xx.ok, false);
  assert.strictEqual(non2xx.status, 500);

  const failed = await botWebhook.deliverWebhook(profile, update, {
    fetcher: async () => { throw new Error('boom'); },
  });
  assert.strictEqual(failed.ok, false);
  assert.match(failed.error, /boom/);

  // Default fetcher must refuse loopback/private destinations before connecting.
  const ssrf = await botWebhook.deliverWebhook({ webhookUrl: 'http://127.0.0.1:9/hook', webhookSecret: 'x' }, update);
  assert.strictEqual(ssrf.ok, false, 'loopback webhook must be refused');
});

/* --------------------------------------------------------------------- */
/* Integration: creator management + token lifecycle                     */
/* --------------------------------------------------------------------- */

test('stage17 item7 API: creator creates bot, receives key once, manages commands/webhook, rotate/revoke isolate owners', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const created = await createBot(base, 'tokenAlice');
    assert.ok(created.apiKey && created.apiKey.startsWith('vxk_'), 'raw key returned once');
    assert.ok(created.warning && created.warning.includes('یک‌بار'));
    assert.strictEqual(created.bot.username, 'bot_owner1');
    assert.strictEqual(created.bot.profile.owner, 'alice');
    assert.deepStrictEqual(created.bot.profile.commands.map((c) => c.name), ['start', 'poll']);
    assert.ok(created.bot.keys.some((k) => k.status === 'active'));

    const db = await waitDb(dbFile, (d) => d.botProfiles && d.botProfiles.bot_owner1);
    assert.ok(!JSON.stringify(db).includes(created.apiKey), 'raw key is never persisted');
    assert.strictEqual(db.botProfiles.bot_owner1.owner, 'alice');
    assert.ok(Array.isArray(db.botProfiles.bot_owner1.commands));

    // Validation / reserved / taken
    assert.strictEqual((await api(base, 'POST', '/api/bots', 'tokenBob', { username: 'vortex_bot', displayName: 'XY' })).status, 409);
    assert.strictEqual((await api(base, 'POST', '/api/bots', 'tokenBob', { username: 'alice', displayName: 'XY' })).status, 409);
    assert.strictEqual((await api(base, 'POST', '/api/bots', 'tokenBob', { username: 'Bad Name', displayName: 'XY' })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bots', 'tokenBob', { username: 'bot_owner1', displayName: 'XY' })).status, 409);
    assert.strictEqual((await api(base, 'POST', '/api/bots', 'tokenBob', { username: 'bot_bob1', displayName: 'XY' })).status, 201);

    // Ownership isolation
    const mineAlice = await api(base, 'GET', '/api/bots/mine', 'tokenAlice');
    assert.strictEqual(mineAlice.status, 200);
    assert.deepStrictEqual(mineAlice.d.bots.map((b) => b.username), ['bot_owner1']);
    const mineBob = await api(base, 'GET', '/api/bots/mine', 'tokenBob');
    assert.deepStrictEqual(mineBob.d.bots.map((b) => b.username), ['bot_bob1']);
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenBob', { displayName: 'Hacked' })).status, 403);
    assert.strictEqual((await api(base, 'POST', '/api/bots/bot_owner1/rotate-key', 'tokenBob', {})).status, 403);
    assert.strictEqual((await api(base, 'POST', '/api/bots/bot_owner1/revoke-keys', 'tokenBob', {})).status, 403);
    assert.strictEqual((await api(base, 'GET', '/api/bots/mine', null)).status, 401);

    // Webhook config validation + secret generation
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { webhookUrl: 'http://127.0.0.1:9/x' })).status, 400);
    assert.strictEqual((await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { webhookUrl: 'javascript:alert(1)' })).status, 400);
    const hooked = await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', {
      webhookUrl: 'https://hooks.example.com/bot', commands: [{ name: 'start', description: 'شروع' }, { name: 'help', description: 'راهنما' }, { name: 'start', description: 'dup' }],
      bio: 'بیو تازه',
    });
    assert.strictEqual(hooked.status, 200, JSON.stringify(hooked.d));
    assert.strictEqual(hooked.d.bot.profile.webhookUrl, 'https://hooks.example.com/bot');
    assert.ok(hooked.d.bot.profile.webhookSecret && hooked.d.bot.profile.webhookSecret.length >= 32, 'secret generated');
    assert.deepStrictEqual(hooked.d.bot.profile.commands.map((c) => c.name), ['start', 'help']);
    assert.strictEqual(hooked.d.bot.bio, 'بیو تازه');
    const rotatedSecret = await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { rotateWebhookSecret: true });
    assert.strictEqual(rotatedSecret.status, 200);
    assert.notStrictEqual(rotatedSecret.d.bot.profile.webhookSecret, hooked.d.bot.profile.webhookSecret);
    const cleared = await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAlice', { webhookUrl: null });
    assert.strictEqual(cleared.status, 200);
    assert.strictEqual(cleared.d.bot.profile.webhookUrl, null);
    assert.strictEqual(cleared.d.bot.profile.webhookSecret, null);

    // Admin may also manage, but not another non-admin owner's bot. Rotate invalidates old key.
    const rot = await api(base, 'POST', '/api/bots/bot_owner1/rotate-key', 'tokenAlice', {});
    assert.strictEqual(rot.status, 200);
    const rotatedKey = rot.d.apiKey;
    assert.ok(rotatedKey && rotatedKey !== created.apiKey);
    assert.strictEqual((await api(base, 'POST', '/api/bot/getUpdates', created.apiKey, {})).status, 401, 'old key dead');
    assert.strictEqual((await api(base, 'POST', '/api/bot/getUpdates', rotatedKey, {})).status, 200, 'new key works');
    const rev = await api(base, 'POST', '/api/bots/bot_owner1/revoke-keys', 'tokenAlice', {});
    assert.strictEqual(rev.status, 200);
    assert.ok(rev.d.revoked >= 1);
    assert.strictEqual((await api(base, 'POST', '/api/bot/getUpdates', rotatedKey, {})).status, 401, 'revoked key dead');

    // Admin management path
    const byAdmin = await api(base, 'PATCH', '/api/bots/bot_owner1', 'tokenAdmin1', { displayName: 'Admin Edited' });
    assert.strictEqual(byAdmin.status, 200);
    assert.strictEqual(byAdmin.d.bot.displayName, 'Admin Edited');
  });
});

/* --------------------------------------------------------------------- */
/* Integration: send-card + card actions + projection + updates          */
/* --------------------------------------------------------------------- */

test('stage17 item7 API: send-card access control, sanitization, idempotency, card actions and per-viewer projection', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const created = await createBot(base, 'tokenAlice');
    const key = created.apiKey;

    const richCard = () => ({
      title: '<script>alert(1)</script>کارت تیمی',
      text: '<b>متن</b> <img src=x onerror=1>',
      html: '<iframe src=//evil></iframe>',
      poll: { question: 'کدام گزینه؟', options: ['الف', 'ب'] },
      form: { title: 'نظرسنجی کوتاه', fields: [{ name: 'name', label: '<b>نام</b>', type: 'text', required: true }] },
      buttons: [
        { type: 'callback', label: 'تأیید', data: 'yes' },
        { type: 'link', label: 'سایت', url: 'https://example.com/' },
        { type: 'webapp', label: 'تقسیم هزینه', app: 'expense' },
      ],
    });

    // human session / missing key rejected
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', 'tokenAlice', { roomId: 'dm:bot_owner1|alice', card: { text: 'x' } })).status, 401);
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', null, { roomId: 'dm:bot_owner1|alice', card: { text: 'x' } })).status, 401);

    // invalid cards rejected before storing
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { roomId: 'dm:bot_owner1|alice', card: {} })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { roomId: 'dm:bot_owner1|alice', card: { text: 'x', buttons: [{ type: 'link', label: 'bad', url: 'javascript:alert(1)' }] } })).status, 400);

    // Send to Alice by chatId (DM room derived) with markup payload
    const sent = await api(base, 'POST', '/api/bot/send-card', key, { chatId: 'alice', card: richCard(), idempotencyKey: 'card-1' });
    assert.strictEqual(sent.status, 201, JSON.stringify(sent.d));
    assert.strictEqual(sent.d.roomId, 'dm:alice|bot_owner1');
    assert.ok(sent.d.messageId);

    // Idempotent replay returns same message without duplicating
    const replay = await api(base, 'POST', '/api/bot/send-card', key, { chatId: 'alice', card: richCard(), idempotencyKey: 'card-1' });
    assert.strictEqual(replay.status, 200);
    assert.strictEqual(replay.d.duplicate, true);
    assert.strictEqual(replay.d.messageId, sent.d.messageId);
    const dbAfter = await waitDb(dbFile, (d) => d.messages && d.messages['dm:alice|bot_owner1']);
    assert.strictEqual(dbAfter.messages['dm:alice|bot_owner1'].length, 1);
    const stored = dbAfter.messages['dm:alice|bot_owner1'][0];
    assert.strictEqual(stored.kind, 'card');
    assert.strictEqual(stored.from, 'bot_owner1');
    assert.strictEqual(stored.fromBot, true);
    const storedJson = JSON.stringify(stored.card);
    assert.ok(!storedJson.includes('<') && !storedJson.includes('>'), 'stored card has no markup');
    assert.strictEqual(stored.card.html, undefined);
    assert.ok(stored.content.includes('کارت تیمی'), 'fallback content set');
    assert.ok(!JSON.stringify(dbAfter).includes(key), 'raw key never stored');

    // Access control
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { roomId: 'dm:alice|bob', card: { text: 'x' } })).status, 403, 'DM not involving bot');
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { chatId: 'carol', card: { text: 'x' } })).status, 403, 'blocked user');
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { roomId: 'group:g2', card: { text: 'x' } })).status, 403, 'not a member');
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { roomId: 'group:nope', card: { text: 'x' } })).status, 404);
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { card: { text: 'x' } })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { roomId: 'group:ch_foreign', card: { text: 'x' } })).status, 403, 'channel without admin');
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { roomId: 'group:g1', card: richCard() })).status, 201, 'member can post in group');
    assert.strictEqual((await api(base, 'POST', '/api/bot/send-card', key, { roomId: 'group:ch_own', card: richCard() })).status, 201, 'owner bot can post in own channel');

    const ghist = await (async () => {
      const ws = wsConnect(base, 'tokenAlice');
      await ws.ready;
      ws.send({ type: 'history', roomId: 'group:g1' });
      const h = await ws.waitFor((d) => d.type === 'history' && d.roomId === 'group:g1');
      ws.close();
      return h;
    })();
    const groupMsg = ghist.messages.find((m) => m.kind === 'card');
    assert.ok(groupMsg, 'group card appears in history');
    assert.ok(Array.isArray(groupMsg.card.buttons) && groupMsg.card.buttons[0].index === 0, 'buttons get indices for the client');
    assert.ok(!('callbacks' in groupMsg.card), 'raw callbacks map is never sent');

    // ── Card interactions need a human session with room access ──
    assert.strictEqual((await api(base, 'POST', '/api/card/callback', null, { roomId: 'group:g1', msgId: groupMsg.id, index: 0 })).status, 401);
    assert.strictEqual((await api(base, 'POST', '/api/card/callback', key, { roomId: 'group:g1', msgId: groupMsg.id, index: 0 })).status, 401);
    assert.strictEqual((await api(base, 'POST', '/api/card/callback', 'tokenCarol', { roomId: 'group:g1', msgId: groupMsg.id, index: 0 })).status, 403);

    // Live broadcast projection: Alice's update carries her callback, Bob's does not.
    const wsA = wsConnect(base, 'tokenAlice');
    const wsB = wsConnect(base, 'tokenBob');
    await Promise.all([wsA.ready, wsB.ready]);

    const cbBad = await api(base, 'POST', '/api/card/callback', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, index: 0, data: 'WRONG' });
    assert.strictEqual(cbBad.status, 400, 'callback data mismatch rejected');
    const cbMissing = await api(base, 'POST', '/api/card/callback', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, index: 99 });
    assert.strictEqual(cbMissing.status, 404);
    const cbOk = await api(base, 'POST', '/api/card/callback', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, index: 0, data: 'yes' });
    assert.strictEqual(cbOk.status, 200, JSON.stringify(cbOk.d));
    assert.strictEqual(cbOk.d.card.myCallback.index, 0);
    assert.ok(!('callbacks' in cbOk.d.card));

    const evA = await wsA.waitFor((d) => d.type === 'message-updated' && d.id === groupMsg.id && d.card && d.card.myCallback);
    const evB = await wsB.waitFor((d) => d.type === 'message-updated' && d.id === groupMsg.id && d.card && !d.card.myCallback);
    assert.ok(evA.card.myCallback && evB.card.myCallback === undefined, 'per-viewer projection on broadcast');

    // Poll
    assert.strictEqual((await api(base, 'POST', '/api/card/vote', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, option: 9 })).status, 400);
    const vote = await api(base, 'POST', '/api/card/vote', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, option: 1 });
    assert.strictEqual(vote.status, 200);
    assert.strictEqual(vote.d.card.poll.votes.alice, 1);
    assert.strictEqual(vote.d.poll.votes.alice, 1);

    // Form (single submit per user, required field validated)
    assert.strictEqual((await api(base, 'POST', '/api/card/form', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, values: {} })).status, 400);
    const form1 = await api(base, 'POST', '/api/card/form', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, values: { name: '<b>علی</b>', extra: 'x' } });
    assert.strictEqual(form1.status, 200, JSON.stringify(form1.d));
    assert.strictEqual(form1.d.card.form.submitted, true);
    const dup = await api(base, 'POST', '/api/card/form', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, values: { name: 'دوباره' } });
    assert.strictEqual(dup.status, 409, 'second submission rejected');
    const dbSubs = await waitDb(dbFile, (d) => d.cardSubmissions && d.cardSubmissions[groupMsg.id]);
    assert.strictEqual(dbSubs.cardSubmissions[groupMsg.id].alice.values.name, 'علی');
    assert.strictEqual(dbSubs.cardSubmissions[groupMsg.id].alice.values.extra, undefined);

    // Mini-app result: only allow-listed app that is on the card, sanitized payload
    assert.strictEqual((await api(base, 'POST', '/api/card/miniapp', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, app: 'calendar', data: { title: 'x' } })).status, 403, 'app not on card');
    assert.strictEqual((await api(base, 'POST', '/api/card/miniapp', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, app: 'evil', data: { x: 1 } })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/card/miniapp', 'tokenAlice', { roomId: 'group:g1', msgId: groupMsg.id, app: 'expense', data: {} })).status, 400);
    const mini = await api(base, 'POST', '/api/card/miniapp', 'tokenAlice', {
      roomId: 'group:g1', msgId: groupMsg.id, app: 'expense',
      data: { title: '<b>شام</b>', total: 300000, people: ['علی', '<i>سارا</i>'] },
    });
    assert.strictEqual(mini.status, 200, JSON.stringify(mini.d));
    assert.strictEqual(mini.d.result.data.title, 'شام');
    assert.deepStrictEqual(mini.d.result.data.people, ['علی', 'سارا']);
    assert.strictEqual(mini.d.card.myWebapp.app, 'expense');

    // Bob's history projection does not leak Alice's callback/form/submission state.
    wsB.send({ type: 'history', roomId: 'group:g1' });
    const bh = await wsB.waitFor((d) => d.type === 'history' && d.roomId === 'group:g1');
    const bobCard = bh.messages.find((m) => m.id === groupMsg.id).card;
    assert.strictEqual(bobCard.myCallback, undefined);
    assert.strictEqual(bobCard.form.submitted, false);
    assert.strictEqual(bobCard.myWebapp, undefined);
    assert.strictEqual(bobCard.poll.votes.alice, 1, 'poll totals are shared');

    wsA.close(); wsB.close();

    // getUpdates queue: events + dedupe not needed; offset removes older records.
    const u1 = await api(base, 'POST', '/api/bot/getUpdates', key, { limit: 100 });
    assert.strictEqual(u1.status, 200);
    const types = u1.d.updates.map((u) => u.type);
    for (const want of ['card_sent', 'callback', 'form_submit', 'miniapp_result']) assert.ok(types.includes(want), 'queue has ' + want + ' (got ' + types.join(',') + ')');
    const cbUp = u1.d.updates.find((u) => u.type === 'callback');
    assert.strictEqual(cbUp.from, 'alice');
    assert.strictEqual(cbUp.data, 'yes');
    assert.strictEqual(cbUp.roomId, 'group:g1');
    assert.strictEqual(cbUp.msgId, groupMsg.id);
    const maxId = Math.max(...u1.d.updates.map((u) => u.update_id));
    const u2 = await api(base, 'POST', '/api/bot/getUpdates', key, { offset: maxId + 1 });
    assert.strictEqual(u2.d.updates.length, 0, 'offset acknowledged earlier updates');
    const dbQ = await waitDb(dbFile, (d) => d.botUpdates && Array.isArray(d.botUpdates.bot_owner1) && d.botUpdates.bot_owner1.length === 0);
    assert.strictEqual((dbQ.botUpdates.bot_owner1 || []).length, 0);

    // getUpdates limit clamp
    await api(base, 'POST', '/api/bot/send-card', key, { chatId: 'alice', card: { text: 'one' } });
    await api(base, 'POST', '/api/bot/send-card', key, { chatId: 'alice', card: { text: 'two' } });
    const limited = await api(base, 'POST', '/api/bot/getUpdates', key, { limit: 1 });
    assert.strictEqual(limited.d.updates.length, 1);
  });
});

/* --------------------------------------------------------------------- */
/* Integration: set-webhook endpoint + rate limit                        */
/* --------------------------------------------------------------------- */

test('stage17 item7 API: set-webhook validates public URL and card send rate limit returns 429', async (t) => {
  await withServer(t, async ({ base }) => {
    const created = await createBot(base, 'tokenAlice');
    const key = created.apiKey;

    assert.strictEqual((await api(base, 'POST', '/api/bot/set-webhook', key, { url: 'http://127.0.0.1:9/hook' })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/set-webhook', key, { url: 'http://localhost/hook' })).status, 400);
    assert.strictEqual((await api(base, 'POST', '/api/bot/set-webhook', key, { url: 'javascript:alert(1)' })).status, 400);
    const set = await api(base, 'POST', '/api/bot/set-webhook', key, { url: 'https://hooks.example.com/vx' });
    assert.strictEqual(set.status, 200, JSON.stringify(set.d));
    assert.strictEqual(set.d.webhookConfigured, true);
    assert.ok(set.d.webhookSecret && set.d.webhookSecret.length >= 32);
    const off = await api(base, 'POST', '/api/bot/set-webhook', key, { url: '' });
    assert.strictEqual(off.status, 200);
    assert.strictEqual(off.d.webhookConfigured, false);

    // 30 sends/min allowed; the next one hits the per-bot card budget.
    let last = null;
    for (let i = 0; i < bots.LIMITS.cardRateMax + 1; i++) {
      last = await api(base, 'POST', '/api/bot/send-card', key, { chatId: 'alice', card: { text: 'spam ' + i } });
      if (last.status === 429) break;
      assert.strictEqual(last.status, 201, 'send ' + i + ': ' + JSON.stringify(last.d));
    }
    assert.strictEqual(last.status, 429, 'card send budget enforced');
  });
});

/* --------------------------------------------------------------------- */
/* Static: mini-app sandbox, headers, no inline scripts                   */
/* --------------------------------------------------------------------- */

test('stage17 item7 static: mini-apps are framed same-origin only, sandboxed without same-origin, no inline scripts/handlers', async (t) => {
  await withServer(t, async ({ base }) => {
    for (const app of ['poll', 'expense', 'calendar']) {
      const r = await fetch(base + '/mini-apps/' + app + '.html');
      assert.strictEqual(r.status, 200, app + '.html should be served');
      assert.strictEqual(r.headers.get('x-frame-options'), 'SAMEORIGIN', app + ': XFO relaxed only to SAMEORIGIN');
      const csp = r.headers.get('content-security-policy') || '';
      assert.ok(/frame-ancestors 'self'/.test(csp), app + ': CSP frame-ancestors self');
      assert.ok(!/frame-ancestors 'none'/.test(csp), app + ': global DENY overridden');
      assert.ok(/(?:^|;\s*)sandbox allow-scripts allow-forms(?:;|$)/.test(csp), app + ': CSP response sandbox allows scripts/forms');
      assert.ok(!/allow-same-origin/.test(csp), app + ': CSP sandbox never grants same-origin');
      assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), app + ': no unsafe-inline scripts');
    }
    const root = await fetch(base + '/');
    assert.strictEqual(root.headers.get('x-frame-options'), 'DENY', 'global pages stay DENY');
    assert.ok(/frame-ancestors 'none'/.test(root.headers.get('content-security-policy') || ''), 'global CSP stays none');
    const css = await fetch(base + '/mini-apps/mini-app.css');
    assert.strictEqual(css.status, 200);
    // The sandboxed iframe has an opaque origin, so its scripts/stylesheets are
    // cross-origin subresources: those assets must opt out of CORP same-origin
    // or Chrome blocks them (ERR_BLOCKED_BY_RESPONSE.NotSameOrigin).
    const maJs = await fetch(base + '/mini-apps/mini-app.js');
    assert.strictEqual(maJs.headers.get('cross-origin-resource-policy'), 'cross-origin', 'mini-app script CORP cross-origin');
    const tokensCss = await fetch(base + '/tg/tokens.css');
    assert.strictEqual(tokensCss.headers.get('cross-origin-resource-policy'), 'cross-origin', 'theme tokens CORP cross-origin for mini-apps');
    const html = await fetch(base + '/');
    assert.strictEqual(html.headers.get('cross-origin-resource-policy'), 'same-origin', 'other pages keep CORP same-origin');
  });

  const dir = path.join(ROOT, 'public', 'mini-apps');
  const shared = fs.readFileSync(path.join(dir, 'mini-app.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/localStorage|sessionStorage|document\.cookie|ft_token|parent\.document/.test(shared), 'mini-app bridge cannot touch parent storage/token');
  for (const app of ['poll', 'expense', 'calendar']) {
    const html = fs.readFileSync(path.join(dir, app + '.html'), 'utf8');
    assert.ok(!/<script\b(?![^>]*\bsrc=)[^>]*>/i.test(html), app + '.html has no inline executable script');
    assert.ok(!/<[a-zA-Z][^>]*\son[a-zA-Z]+\s*=/i.test(html), app + '.html has no inline event handler');
    assert.ok(/\/mini-apps\/mini-app\.js/.test(html) && new RegExp('/mini-apps/' + app + '\\.js').test(html), app + ' loads external scripts');
    const js = fs.readFileSync(path.join(dir, app + '.js'), 'utf8');
    assert.ok(!/innerHTML/.test(js), app + '.js builds DOM without innerHTML');
    assert.ok(!/localStorage|sessionStorage|document\.cookie|ft_token/.test(js), app + '.js cannot access storage/token');
  }

  const client = fs.readFileSync(path.join(ROOT, 'public', 'bot-cards.js'), 'utf8');
  const clientCode = client.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/innerHTML/.test(clientCode), 'bot-cards.js never uses innerHTML');
  assert.ok(/textContent/.test(client), 'card renderer uses textContent');
  assert.ok(/IFRAME_SANDBOX = 'allow-scripts allow-forms'/.test(client), 'iframe sandbox is allow-scripts allow-forms');
  assert.ok(!/allow-same-origin/.test(client.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'no allow-same-origin anywhere in executable code');
  assert.ok(/referrerpolicy', 'no-referrer'/.test(client), 'iframe referrerpolicy no-referrer');
  assert.ok(/ev\.source !== iframe\.contentWindow/.test(client), 'postMessage sender verified against iframe window');
  for (const t of ['vx-miniapp-ready', 'vx-miniapp-submit', 'vx-miniapp-close', 'vx-miniapp-resize']) {
    assert.ok(client.includes("'" + t + "'"), 'allow-listed message ' + t);
  }
  assert.ok(!/postMessage\([^)]*token\(\)/.test(client), 'never posts the session token to the iframe');
  assert.ok(/\/api\/bots\/mine/.test(client) && /\/api\/bots/.test(client) && /rotate-key/.test(client) && /revoke-keys/.test(client), 'creator UI talks to owner bot endpoints');
  assert.ok(client.includes('ربات‌های من') || fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8').includes('ربات‌های من'), 'creator management entry exists');
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(app.includes("'my-bots'") && app.includes('renderCreatorPage'), 'settings exposes ربات‌های من');
  assert.ok(app.includes("m.kind === 'card'") && app.includes('VXBotCards'), 'message rendering hooks bot cards');
  const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.ok(/\/bot-cards\.js\?v=\d+/.test(sw) && /\/tg\/bot-cards\.css\?v=\d+/.test(sw), 'SW shell includes new card assets');
});
