// Stage 20 phase 3 — Telegram-style bot formatting, media/albums/polls/
// locations/contacts, forward/copy/pin/getFile, inline mode, webhooks and the
// universal Bot API facade `/bot<TOKEN>/METHOD`.
// Run: node --test --test-concurrency=1 tests/stage20-bots-format.test.js
//
// Covers:
//   * server/bot-format.js HTML / MarkdownV2 / legacy Markdown parsing,
//     allow-listed tags, reserved-char errors, limits and entity shapes
//   * createBotRateLimiter (30/s global + 1/s per chat) and magic-byte sniffing
//   * webhook buildRequest secret_token header + HMAC signature
//   * formatted sendMessage/editMessageText persistence and WS broadcasts
//   * media (photo/video/audio/voice/animation/document), albums, polls,
//     locations and contacts with magic-byte checks, SSRF refusal and caps
//   * forwardMessage / copyMessage / pin / unpin / getFile / file download
//   * inline mode: /api/inline-query -> getUpdates -> answerInlineQuery ->
//     poll/WS push -> choose, ownership/room checks and rate limits
//   * webhook HTTPS-only + secret_token + SSRF validation, deleteWebhook,
//     getWebhookInfo, drop_pending_updates
//   * facade /bot<TOKEN>/METHOD shapes, errors, rate limits, JSON-string
//     fields, numeric chat ids and loopback dispatch
//   * static client/CSS checks (DOM-only rendering, no innerHTML, versions,
//     SW cache, a11y, reduced motion, token-only CSS) and compatibility doc

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const PORT = 42140;
const PEPPER = 'test-pepper-value-that-is-at-least-32-chars-long-zzzz';

const botFormat = require(path.join(ROOT, 'server', 'bot-format.js'));
const phase3 = require(path.join(ROOT, 'server', 'bot-phase3-routes.js'));
const webhook = require(path.join(ROOT, 'server', 'bot-webhook.js'));
const bots = require(path.join(ROOT, 'server', 'bots.js'));
bots._setPepper(PEPPER);

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG = 'data:image/png;base64,' + PNG_B64;
const MP4 = 'data:video/mp4;base64,' + Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64');
const GIF = 'data:image/gif;base64,' + Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1').toString('base64');
const WAV = 'data:audio/wav;base64,' + Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00', 'latin1').toString('base64');
const OGG = 'data:audio/ogg;base64,' + Buffer.from('OggS\x00\x02' + '\x00'.repeat(20), 'latin1').toString('base64');
const TXT = 'data:text/plain;base64,' + Buffer.from('hello world').toString('base64');

function legacyHash(pw, salt) {
  return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex');
}

function seedDb(dir) {
  const users = [
    { username: 'alice', uid: 101, displayName: 'Alice', salt: 'aa', passHash: legacyHash('alicepw', 'aa'), phone: '09120000001' },
    { username: 'bob', uid: 102, displayName: 'Bob', salt: 'bb', passHash: legacyHash('bobpw', 'bb'), phone: '09120000002' },
    { username: 'carol', uid: 103, displayName: 'Carol', salt: 'cc', passHash: legacyHash('carolpw', 'cc'), phone: '09120000003' },
  ];
  const groups = [
    {
      id: 'g1', type: 'group', name: 'Group One', owner: 'alice', members: [
        { username: 'alice', role: 'owner' }, { username: 'bob', role: 'member' },
      ], createdAt: 1, avatar: null, username: 'group_one', visibility: 'private', description: 'test',
    },
  ];
  const db = {
    users, groups, messages: {}, pinned: {}, scheduled: [], renameRequests: [],
    messageDeletions: [], botApiKeys: [],
    sessions: {
      tokenAlice: { username: 'alice', exp: Date.now() + 3600000 },
      tokenBob: { username: 'bob', exp: Date.now() + 3600000 },
      tokenCarol: { username: 'carol', exp: Date.now() + 3600000 },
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
      BOT_KEY_PEPPER: PEPPER, BOT_PEPPER_FILE: path.join(os.tmpdir(), 'vx-ph3-test-pepper'),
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
async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
// The server flushes db.json on a 250ms debounce; poll until the expected
// state is persisted instead of reading the file immediately.
async function waitDb(file, pred, timeout = 6000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout) {
    try {
      last = readDb(file);
      if (!pred || pred(last)) return last;
    } catch (e) { /* mid-write */ }
    await sleep(40);
  }
  throw new Error('waitDb timeout; keys=' + JSON.stringify(last && Object.keys(last)));
}
function waitMsg(dbFile, room, pred, timeout = 6000) {
  return waitDb(dbFile, (d) => {
    const list = d.messages && d.messages[room];
    return Array.isArray(list) && list.some(pred);
  }, timeout).then((d) => d.messages[room].find(pred));
}

function cleanupUploads(dbFile) {
  try {
    const db = readDb(dbFile);
    const files = db.botFiles && typeof db.botFiles === 'object' ? Object.values(db.botFiles) : [];
    for (const f of files) {
      if (!f || !f.url) continue;
      const m = /\/uploads\/(bot-[A-Za-z0-9._-]+)$/.exec(String(f.url));
      if (!m) continue;
      try { fs.unlinkSync(path.join(ROOT, 'public', 'uploads', path.basename(m[1]))); } catch (e) {}
    }
  } catch (e) {}
}

let nextPort = PORT;
async function withServer(t, fn) {
  const port = nextPort++;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-ph3-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(port) });
  try {
    await waitForBanner(child, port);
    await fn({ base: 'http://127.0.0.1:' + port, dbFile, tmp });
  } finally {
    try { child.kill('SIGKILL'); } catch (e) {}
    await sleep(80);
    cleanupUploads(dbFile);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function createBot(base, token, username, extra) {
  const r = await api(base, 'POST', '/api/bots', token, {
    username, displayName: 'Bot ' + username, bio: 'ربات تست',
    commands: [{ name: '/start', description: 'شروع' }, { name: '/help', description: 'راهنما' }],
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

/* --------------------------------------------------------------------- */
/* Unit: formatting parser                                               */
/* --------------------------------------------------------------------- */

test('stage20 ph3 unit: HTML formatting parses allow-listed tags into plain text + entities', () => {
  const src = 'a <b>bold</b> <i>it</i> <u>u</u> <s>s</s> <tg-spoiler>sp</tg-spoiler> <span class="tg-spoiler">sp2</span> <code>c()</code> <a href="https://example.com/a?b=1&amp;c=2">link</a>';
  const r = botFormat.parseFormatting(src, 'HTML', 4096);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.text, 'a bold it u s sp sp2 c() link');
  const types = r.entities.map((e) => e.type);
  assert.deepStrictEqual(types, ['bold', 'italic', 'underline', 'strikethrough', 'spoiler', 'spoiler', 'code', 'text_link']);
  const link = r.entities.find((e) => e.type === 'text_link');
  assert.strictEqual(link.url, 'https://example.com/a?b=1&c=2');
  assert.strictEqual(r.text.slice(link.offset, link.offset + link.length), 'link');
  const bold = r.entities.find((e) => e.type === 'bold');
  assert.strictEqual(r.text.slice(bold.offset, bold.offset + bold.length), 'bold');

  const pre = botFormat.parseFormatting('<pre><code class="language-js">let x = 1 &lt; 2;\nconsole.log(x);</code></pre>', 'HTML', 4096);
  assert.strictEqual(pre.ok, true, JSON.stringify(pre));
  assert.strictEqual(pre.text, 'let x = 1 < 2;\nconsole.log(x);');
  assert.deepStrictEqual(pre.entities.map((e) => ({ type: e.type, language: e.language })), [{ type: 'pre', language: 'js' }]);

  const q = botFormat.parseFormatting('<blockquote>line 1\nline 2</blockquote>', 'HTML', 4096);
  assert.strictEqual(q.ok, true);
  assert.strictEqual(q.text, 'line 1\nline 2');
  assert.strictEqual(q.entities[0].type, 'blockquote');

  const eq = botFormat.parseFormatting('<blockquote expandable>hidden</blockquote>', 'HTML', 4096);
  assert.strictEqual(eq.ok, true);
  assert.strictEqual(eq.entities[0].type, 'expandable_blockquote');

  assert.strictEqual(botFormat.parseFormatting('a &lt; b &amp;&amp; c &gt; d &#x21; &#63;', 'HTML', 4096).text, 'a < b && c > d ! ?');
  assert.deepStrictEqual(botFormat.normalizeParseMode('HTML'), 'HTML');
  assert.strictEqual(botFormat.normalizeParseMode('html'), null, 'parse_mode is case-sensitive');
  assert.strictEqual(botFormat.normalizeParseMode(undefined), '');
  assert.strictEqual(botFormat.isSafeLinkUrl('https://example.com/x'), 'https://example.com/x');
  assert.strictEqual(botFormat.isSafeLinkUrl('javascript:alert(1)'), null);
  assert.strictEqual(botFormat.isSafeLinkUrl('https://example.com/a b'), null);
});

test('stage20 ph3 unit: HTML rejects scripts, unclosed/mismatched tags, bad attrs/links, limits', () => {
  const bad = [
    ['<b>unclosed', 'unclosed'],
    ['<b>x</i>', 'mismatched'],
    ['<script>alert(1)</script>', 'script'],
    ['<img src=x onerror=1>', 'img'],
    ['<b onclick="x">x</b>', 'event attr'],
    ['<a href="javascript:alert(1)">x</a>', 'javascript link'],
    ['<a href="https://e.com" onclick="x">x</a>', 'extra attr'],
    ['<a>x</a>', 'missing href'],
    ['<span class="evil">x</span>', 'bad span'],
    ['<blockquote foo="1">x</blockquote>', 'bad quote attr'],
    ['<blockquote><blockquote>x</blockquote></blockquote>', 'nested quote'],
    ['<pre><b>x</b></pre>', 'format in pre'],
    ['<code class="language-js">x</code><pre>y</pre>', 'allowed tags separately'],
    ['plain < text', 'stray <'],
  ];
  // last item is only "bad" because stray '<' without a closing '>'.
  for (const [src, label] of bad) {
    if (label === 'allowed tags separately') {
      assert.strictEqual(botFormat.parseFormatting(src, 'HTML', 4096).ok, true);
      continue;
    }
    const r = botFormat.parseFormatting(src, 'HTML', 4096);
    assert.strictEqual(r.ok, false, label + ' must fail: ' + JSON.stringify(r));
  }
  assert.strictEqual(botFormat.parseFormatting('<b>' + 'x'.repeat(4097) + '</b>', 'HTML', 4096).ok, false, 'text length cap');
  assert.strictEqual(botFormat.parseFormatting(Array.from({ length: 101 }, (_, i) => '<b>' + i + '</b>').join(''), 'HTML', 4096).ok, false, 'entity cap 100');
  let deep = 'x';
  for (let i = 0; i < 17; i++) deep = '<b>' + deep + '</b>';
  assert.strictEqual(botFormat.parseFormatting(deep, 'HTML', 4096).ok, false, 'depth cap');
  assert.strictEqual(botFormat.parseFormatting('a\u202eb', 'HTML', 4096).ok, true, 'parser itself keeps bidi; route rejects');
});

test('stage20 ph3 unit: MarkdownV2 formatting, reserved chars and quotes', () => {
  const r = botFormat.parseFormatting('*b* _i_ __u__ ~s~ ||sp|| `c` [l](https://example.com) \\. end', 'MarkdownV2', 4096);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.text, 'b i u s sp c l . end');
  assert.deepStrictEqual(r.entities.map((e) => e.type), ['bold', 'italic', 'underline', 'strikethrough', 'spoiler', 'code', 'text_link']);
  assert.strictEqual(r.entities.find((e) => e.type === 'text_link').url, 'https://example.com/');

  const pre = botFormat.parseFormatting('```js\nlet x = 1;\nconsole.log(x);\n```', 'MarkdownV2', 4096);
  assert.strictEqual(pre.ok, true, JSON.stringify(pre));
  assert.strictEqual(pre.text, 'let x = 1;\nconsole.log(x);\n');
  assert.strictEqual(pre.entities[0].type, 'pre');
  assert.strictEqual(pre.entities[0].language, 'js');

  const quote = botFormat.parseFormatting('> q1\n> q2', 'MarkdownV2', 4096);
  assert.strictEqual(quote.ok, true, JSON.stringify(quote));
  assert.strictEqual(quote.text, 'q1\nq2');
  assert.strictEqual(quote.entities[0].type, 'blockquote');

  const exp = botFormat.parseFormatting('**>نقل‌قول *مهم*||', 'MarkdownV2', 4096);
  assert.strictEqual(exp.ok, true, JSON.stringify(exp));
  assert.strictEqual(exp.text, 'نقل‌قول مهم');
  const expTypes = exp.entities.map((e) => e.type).sort();
  assert.deepStrictEqual(expTypes, ['bold', 'expandable_blockquote']);

  const json = botFormat.parseFormatting('\\{"a"\\:1\\}\\!', 'MarkdownV2', 4096);
  assert.strictEqual(json.ok, true);
  assert.strictEqual(json.text, '{"a":1}!');

  for (const [src, label] of [
    ['bad. char', 'unescaped dot'],
    ['hello!', 'unescaped bang'],
    ['a-b', 'unescaped dash'],
    ['*unclosed', 'unclosed bold'],
    ['__unclosed', 'unclosed underline'],
    ['`unclosed', 'unclosed code'],
    ['```js\nunclosed', 'unclosed pre'],
    ['[x](javascript:alert(1))', 'javascript link'],
    ['[x](https://example.com/a(b))', 'bad paren in url'],
    ['|single', 'single pipe'],
    ['**>quote', 'unclosed expandable quote'],
    ['a\\', 'trailing backslash'],
  ]) {
    const rr = botFormat.parseFormatting(src, 'MarkdownV2', 4096);
    assert.strictEqual(rr.ok, false, label + ' must fail: ' + JSON.stringify(rr));
  }
});

test('stage20 ph3 unit: legacy Markdown is tolerant and supports a safe subset', () => {
  const r = botFormat.parseFormatting('*b* _i_ `c` [l](https://example.com/x) plain. text!', 'Markdown', 4096);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.text, 'b i c l plain. text!');
  assert.deepStrictEqual(r.entities.map((e) => e.type), ['bold', 'italic', 'code', 'text_link']);
  const loose = botFormat.parseFormatting('unclosed *star and [bad](javascript:1) and ```code', 'Markdown', 4096);
  assert.strictEqual(loose.ok, true, JSON.stringify(loose));
  assert.strictEqual(loose.text, 'unclosed *star and [bad](javascript:1) and ```code');
  assert.strictEqual(loose.entities.length, 0);
  const pre = botFormat.parseFormatting('```let x = 1;```', 'Markdown', 4096);
  assert.strictEqual(pre.ok, true);
  assert.strictEqual(pre.text, 'let x = 1;');
  assert.strictEqual(pre.entities[0].type, 'pre');
});

/* --------------------------------------------------------------------- */
/* Unit: rate limiter + magic bytes + webhook builder + static checks    */
/* --------------------------------------------------------------------- */

test('stage20 ph3 unit: facade rate limiter enforces 30/s global and 1/s per chat', () => {
  let now = 1000000;
  const lim = phase3.createBotRateLimiter({ now: () => now });
  for (let i = 0; i < 30; i++) {
    const r = lim.checkGlobal('bot_a');
    assert.strictEqual(r.ok, true, 'global hit ' + i);
  }
  const blocked = lim.checkGlobal('bot_a');
  assert.strictEqual(blocked.ok, false);
  assert.strictEqual(blocked.retryAfter, 1);
  assert.strictEqual(lim.checkGlobal('bot_b').ok, true, 'limit is per bot');
  now += 1001;
  assert.strictEqual(lim.checkGlobal('bot_a').ok, true, 'window slides');
  now = 2000000;
  assert.strictEqual(lim.checkChat('bot_a', 'alice').ok, true);
  const again = lim.checkChat('bot_a', 'alice');
  assert.strictEqual(again.ok, false);
  assert.strictEqual(again.retryAfter, 1);
  assert.strictEqual(lim.checkChat('bot_a', 'bob').ok, true, 'per-chat keys are independent');
  assert.strictEqual(lim.checkChat('bot_b', 'alice').ok, true, 'per-bot keys are independent');
  now += 1000;
  assert.strictEqual(lim.checkChat('bot_a', 'alice').ok, true);
  lim.reset();
  assert.strictEqual(lim.checkChat('bot_a', 'alice').ok, true);
});

test('stage20 ph3 unit: sniffBytes detects magic bytes and webhook buildRequest adds secret header', () => {
  assert.strictEqual(phase3.sniffBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2])).family, 'png');
  assert.strictEqual(phase3.sniffBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0])).family, 'jpeg');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('GIF89a', 'latin1')).family, 'gif');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'latin1')).family, 'webp');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('RIFF\x00\x00\x00\x00WAVE', 'latin1')).family, 'wav');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('\x00\x00\x00\x18ftypmp42', 'latin1')).family, 'ftyp');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('\x1a\x45\xdf\xa3', 'latin1')).family, 'webm');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('OggS\x00\x02', 'latin1')).family, 'ogg');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('ID3\x04', 'latin1')).family, 'mp3');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('%PDF-1.7', 'latin1')).family, 'pdf');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('PK\x03\x04', 'latin1')).family, 'zip');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('hello world')).family, 'txt');
  assert.strictEqual(phase3.sniffBytes(Buffer.from('MZ\x90\x00', 'latin1')), null, 'exe rejected');
  assert.strictEqual(phase3.sniffBytes(Buffer.from([0, 1, 2, 3])), null, 'binary rejected');

  const req = webhook.buildRequest({ webhookUrl: '', webhookSecret: 'sigsecret', webhookSecretToken: 'tok_ABC-123' }, { type: 'message', update_id: 7 });
  assert.strictEqual(req.headers['X-Telegram-Bot-Api-Secret-Token'], 'tok_ABC-123');
  assert.ok(/^sha256=[0-9a-f]{64}$/.test(req.headers['X-Vortex-Signature']));
  const raw = webhook.buildRequest({ webhookUrl: '', webhookSecret: 'sigsecret' }, { type: 'message', update_id: 7 });
  assert.strictEqual(raw.headers['X-Telegram-Bot-Api-Secret-Token'], undefined, 'no secret token when unset');
  assert.strictEqual(raw.headers['X-Vortex-Signature'], req.headers['X-Vortex-Signature'], 'HMAC unaffected by secret_token');
});

test('stage20 ph3 static: DOM-only client assets, versions, SW cache, CSS tokens and compatibility doc', () => {
  const fmt = fs.readFileSync(path.join(ROOT, 'public', 'tg', 'bot-format.js'), 'utf8');
  const inline = fs.readFileSync(path.join(ROOT, 'public', 'tg', 'bot-inline-mode.js'), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(fmt.replace(/\/\*[\s\S]*?\*\//g, '')), 'bot-format.js has no markup-string sinks');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(inline.replace(/\/\*[\s\S]*?\*\//g, '')), 'bot-inline-mode.js has no markup-string sinks');
  assert.ok(fmt.includes('window.VXBotFormat') && fmt.includes('createElement') && fmt.includes('textContent'), 'VXBotFormat DOM API');
  assert.ok(fmt.includes('vxf-spoiler') && fmt.includes('vxf-pre') && fmt.includes('vxf-copy') && fmt.includes('details') && fmt.includes('noopener noreferrer nofollow'), 'renderer covers spoiler/code/copy/quote/link');
  assert.ok(fmt.includes("'aria-expanded'") && fmt.includes("tabindex") && fmt.includes('keydown'), 'spoiler/copy keyboard accessible');
  assert.ok(inline.includes('window.VXBotInlineMode') && inline.includes('/api/inline-query') && inline.includes("'inline-pop'") && inline.includes('aria-activedescendant') && inline.includes('ArrowDown') && inline.includes('Escape'), 'inline popup API + keyboard');

  const css = fs.readFileSync(path.join(ROOT, 'public', 'tg', 'bot-cards.css'), 'utf8');
  const phase3Start = css.indexOf('Stage 20 phase 3');
  assert.ok(phase3Start > 0, 'phase 3 CSS appended');
  const phase3Css = css.slice(phase3Start);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(phase3Css), 'phase 3 CSS uses theme tokens only');
  assert.ok(/min-height:\s*40px/.test(phase3Css), '40px touch target minimum');
  assert.ok(phase3Css.includes('prefers-reduced-motion') && phase3Css.includes(':focus-visible'), 'reduced motion and focus ring');
  assert.ok(phase3Css.includes('.vxf-spoiler') && phase3Css.includes('.vxf-quote') && phase3Css.includes('#inline-pop'), 'phase 3 CSS covers entities and inline popup');
  assert.ok(!/overflow-x:\s*scroll/.test(phase3Css), 'no horizontal page scroll'); // code block pre has overflow-x auto on pre only

  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.ok(html.includes('tg/bot-format.js?v=1') && html.includes('tg/bot-inline-mode.js?v=1'), 'phase 3 scripts included');
  assert.ok(html.indexOf('tg/bot-format.js?v=1') < html.indexOf('app.js?v=345'), 'bot-format loads before app.js');
  assert.ok(html.indexOf('tg/bot-reply.js?v=2') < html.indexOf('tg/bot-inline-mode.js?v=1'), 'bot-inline-mode loads after bot-reply');
  assert.ok(html.includes('tg/bot-cards.css?v=7') && html.includes('app.js?v=345'), 'asset versions bumped');
  assert.ok(sw.includes("var CACHE = 'vortex-v517'"), 'SW cache bumped');
  for (const asset of ['/tg/bot-format.js?v=1', '/tg/bot-inline-mode.js?v=1', '/tg/bot-cards.css?v=7', '/app.js?v=345']) {
    assert.ok(sw.includes('"' + asset + '"'), 'SW shell includes ' + asset);
  }

  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(app.includes('window.VXBotFormat.hasEntities(m)') && app.includes('window.VXBotInlineMode') && app.includes("inline-query-answer"), 'app integrates entities + inline mode');

  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'BOT_API_COMPATIBILITY.md'), 'utf8');
  for (const needle of ['/bot<TOKEN>/<method>', 'MarkdownV2', 'secret_token', '30 requests/second', '1 message/second', 'sendMediaGroup', 'answerInlineQuery', 'Not supported', 'getUpdates', 'getFile']) {
    assert.ok(doc.includes(needle), 'compat doc mentions ' + needle);
  }
});

/* --------------------------------------------------------------------- */
/* Integration: formatting API + persistence + WS broadcasts             */
/* --------------------------------------------------------------------- */

test('stage20 ph3 api: formatted sendMessage/editMessageText stores entities and broadcasts them', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const created = await createBot(base, 'tokenAlice', 'fmt_bot');
    const key = created.apiKey;
    const room = 'dm:alice|fmt_bot';
    const ws = wsConnect(base, 'tokenAlice');
    await ws.ready;
    try {
      const html = '<b>سلام</b> <i>دنیا</i> <u>خط</u> <s>حذف</s> <tg-spoiler>مخفی</tg-spoiler> <code>x=1</code> <pre><code class="language-js">let a = 1;</code></pre> <blockquote>نقل</blockquote> <blockquote expandable>بازشدنی</blockquote> <a href="https://example.com/x">لینک</a>';
      const r1 = await api(base, 'POST', '/api/bot/sendMessage', key, { roomId: room, text: html, parse_mode: 'HTML' });
      assert.strictEqual(r1.status, 201, JSON.stringify(r1.d));
      assert.strictEqual(r1.d.ok, true);
      assert.strictEqual(typeof r1.d.text, 'string');
      assert.strictEqual(r1.d.text, 'سلام دنیا خط حذف مخفی x=1 let a = 1; نقل بازشدنی لینک');
      const types = r1.d.entities.map((e) => e.type);
      for (const want of ['bold', 'italic', 'underline', 'strikethrough', 'spoiler', 'code', 'pre', 'blockquote', 'expandable_blockquote', 'text_link']) {
        assert.ok(types.includes(want), 'entity ' + want + ' present');
      }
      const preEnt = r1.d.entities.find((e) => e.type === 'pre');
      assert.strictEqual(preEnt.language, 'js');
      const linkEnt = r1.d.entities.find((e) => e.type === 'text_link');
      assert.strictEqual(linkEnt.url, 'https://example.com/x');
      const ev = await ws.waitFor((d) => d.type === 'message' && d.message && d.message.id === r1.d.messageId);
      assert.deepStrictEqual(ev.message.entities, r1.d.entities);

      const stored = await waitMsg(dbFile, room, (m) => m.id === r1.d.messageId);
      assert.strictEqual(stored.content, r1.d.text);
      assert.deepStrictEqual(stored.entities, r1.d.entities);
      assert.ok(stored.botMsgId > 0);
      assert.ok(!stored.content.includes('<b>'), 'raw markup never stored');

      // history projection keeps entities and hides botMsgId
      const hist = await ws.history(room);
      const hm = hist.messages.find((m) => m.id === r1.d.messageId);
      assert.ok(hm && Array.isArray(hm.entities) && hm.entities.length === r1.d.entities.length);
      assert.strictEqual(hm.botMsgId, undefined);
      assert.strictEqual(hm.fromBot, true);

      // MarkdownV2
      const r2 = await api(base, 'POST', '/api/bot/sendMessage', key, { roomId: room, text: '*پررنگ* _مورب_ __زیر__ ~خط‌خورده~ ||مخفی|| [لینک](https://example.com/y) \\.', parse_mode: 'MarkdownV2' });
      assert.strictEqual(r2.status, 201, JSON.stringify(r2.d));
      assert.deepStrictEqual(r2.d.entities.map((e) => e.type), ['bold', 'italic', 'underline', 'strikethrough', 'spoiler', 'text_link']);
      assert.strictEqual(r2.d.text, 'پررنگ مورب زیر خط‌خورده مخفی لینک .');

      const rExp = await api(base, 'POST', '/api/bot/sendMessage', key, { roomId: room, text: '**>نقل‌قول||', parse_mode: 'MarkdownV2' });
      assert.strictEqual(rExp.status, 201, JSON.stringify(rExp.d));
      assert.strictEqual(rExp.d.entities[0].type, 'expandable_blockquote');

      // legacy Markdown
      const r3 = await api(base, 'POST', '/api/bot/sendMessage', key, { roomId: room, text: '*b* _i_ `c` [l](https://e.com) hi.', parse_mode: 'Markdown' });
      assert.strictEqual(r3.status, 201, JSON.stringify(r3.d));
      assert.deepStrictEqual(r3.d.entities.map((e) => e.type), ['bold', 'italic', 'code', 'text_link']);

      // plain text (no entities) remains supported
      const rPlain = await api(base, 'POST', '/api/bot/sendMessage', key, { roomId: room, text: 'متن ساده' });
      assert.strictEqual(rPlain.status, 201, JSON.stringify(rPlain.d));
      assert.deepStrictEqual(rPlain.d.entities, []);

      // rejections
      for (const [body, label] of [
        [{ roomId: room, text: 'x', parse_mode: 'html' }, 'lowercase parse_mode'],
        [{ roomId: room, text: '<script>x</script>', parse_mode: 'HTML' }, 'script tag'],
        [{ roomId: room, text: 'hello.', parse_mode: 'MarkdownV2' }, 'unescaped reserved char'],
        [{ roomId: room, text: '*unclosed', parse_mode: 'MarkdownV2' }, 'unclosed bold'],
        [{ roomId: room, text: '<b></b>', parse_mode: 'HTML' }, 'empty formatted text'],
        [{ roomId: room, text: 'x'.repeat(4097) }, 'too long text'],
        [{ roomId: room, text: '<b>a</b>' + '\u202e', parse_mode: 'HTML' }, 'bidi control'],
      ]) {
        const rr = await api(base, 'POST', '/api/bot/sendMessage', key, body);
        assert.strictEqual(rr.status, 400, label + ' -> ' + JSON.stringify(rr.d));
        assert.ok(rr.d.error, label + ' error message');
      }

      // editMessageText re-parses and updates entities, broadcasts message-updated
      const edit1 = await api(base, 'POST', '/api/bot/editMessageText', key, {
        roomId: room, messageId: rPlain.d.messageId, text: '<b>ویرایش</b> <code>v2</code>', parse_mode: 'HTML',
      });
      assert.strictEqual(edit1.status, 200, JSON.stringify(edit1.d));
      assert.strictEqual(edit1.d.text, 'ویرایش v2');
      assert.deepStrictEqual(edit1.d.entities.map((e) => e.type), ['bold', 'code']);
      const ev2 = await ws.waitFor((d) => d.type === 'message-updated' && d.id === rPlain.d.messageId && d.botEdit && d.botEdit.content === 'ویرایش v2');
      assert.deepStrictEqual(ev2.botEdit.entities, edit1.d.entities);
      await waitDb(dbFile, (d) => { const m = (d.messages[room] || []).find((x) => x.id === rPlain.d.messageId); return m && m.content === 'ویرایش v2'; });
      const stored2 = readDb(dbFile).messages[room].find((m) => m.id === rPlain.d.messageId);
      assert.deepStrictEqual(stored2.entities, edit1.d.entities);

      // editing with plain text clears stale entities
      const edit2 = await api(base, 'POST', '/api/bot/editMessageText', key, { roomId: room, messageId: rPlain.d.messageId, text: 'ساده شد' });
      assert.strictEqual(edit2.status, 200, JSON.stringify(edit2.d));
      await waitDb(dbFile, (d) => { const m = (d.messages[room] || []).find((x) => x.id === rPlain.d.messageId); return m && m.content === 'ساده شد'; });
      const stored3 = readDb(dbFile).messages[room].find((m) => m.id === rPlain.d.messageId);
      assert.strictEqual(stored3.entities, undefined);

      // another bot cannot edit this bot's message
      const other = await createBot(base, 'tokenBob', 'fmt_other');
      const badEdit = await api(base, 'POST', '/api/bot/editMessageText', other.apiKey, { roomId: room, messageId: rPlain.d.messageId, text: 'hack' });
      assert.strictEqual(badEdit.status, 403, JSON.stringify(badEdit.d));
    } finally { ws.close(); }
  });
});

/* --------------------------------------------------------------------- */
/* Integration: media, albums, polls, locations, contacts                */
/* --------------------------------------------------------------------- */

test('stage20 ph3 api: media/albums/polls/locations/contacts validate and persist', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const created = await createBot(base, 'tokenAlice', 'media_bot');
    const key = created.apiKey;
    const room = 'dm:alice|media_bot';

    // photo with formatted caption
    const photo = await api(base, 'POST', '/api/bot/sendPhoto', key, { roomId: room, photo: PNG, caption: '<b>کپشن</b> <tg-spoiler>مخفی</tg-spoiler>', parse_mode: 'HTML' });
    assert.strictEqual(photo.status, 201, JSON.stringify(photo.d));
    assert.strictEqual(photo.d.ok, true);
    assert.ok(photo.d.fileId && photo.d.entities.length === 2);
    const photoMsg = await waitMsg(dbFile, room, (m) => m.id === photo.d.messageId);
    assert.strictEqual(photoMsg.kind, 'image');
    assert.strictEqual(photoMsg.content, 'کپشن مخفی');
    assert.deepStrictEqual(photoMsg.entities.map((e) => e.type), ['bold', 'spoiler']);
    assert.ok(photoMsg.url.startsWith('/uploads/bot-') && photoMsg.size === Buffer.from(PNG_B64, 'base64').length);
    assert.strictEqual(photoMsg.mime, 'image/png');

    // video / audio / voice / animation / document
    const video = await api(base, 'POST', '/api/bot/sendVideo', key, { roomId: room, video: MP4, duration: 12, caption: 'کلیپ' });
    assert.strictEqual(video.status, 201, JSON.stringify(video.d));
    assert.strictEqual((await waitMsg(dbFile, room, (m) => m.id === video.d.messageId)).kind, 'video');
    const audio = await api(base, 'POST', '/api/bot/sendAudio', key, { roomId: room, audio: WAV, title: 'آهنگ', duration: 3 });
    assert.strictEqual(audio.status, 201, JSON.stringify(audio.d));
    const audioMsg = await waitMsg(dbFile, room, (m) => m.id === audio.d.messageId);
    assert.strictEqual(audioMsg.kind, 'audio');
    assert.strictEqual(audioMsg.mime, 'audio/wav');
    assert.strictEqual(audioMsg.name, 'آهنگ');
    const voice = await api(base, 'POST', '/api/bot/sendVoice', key, { roomId: room, voice: OGG, duration: 5 });
    assert.strictEqual(voice.status, 201, JSON.stringify(voice.d));
    assert.strictEqual((await waitMsg(dbFile, room, (m) => m.id === voice.d.messageId)).kind, 'voice');
    const anim = await api(base, 'POST', '/api/bot/sendAnimation', key, { roomId: room, animation: GIF });
    assert.strictEqual(anim.status, 201, JSON.stringify(anim.d));
    assert.strictEqual((await waitMsg(dbFile, room, (m) => m.id === anim.d.messageId)).kind, 'gif');
    const doc = await api(base, 'POST', '/api/bot/sendDocument', key, { roomId: room, document: TXT, file_name: 'notes.txt' });
    assert.strictEqual(doc.status, 201, JSON.stringify(doc.d));
    const docMsg = await waitMsg(dbFile, room, (m) => m.id === doc.d.messageId);
    assert.strictEqual(docMsg.kind, 'file');
    assert.strictEqual(docMsg.name, 'notes.txt');
    assert.strictEqual(docMsg.mime, 'text/plain');

    // media rejections: type confusion, bad data URL, SSRF private URL, ftp
    const pngDoc = await api(base, 'POST', '/api/bot/sendVideo', key, { roomId: room, video: PNG });
    assert.strictEqual(pngDoc.status, 400, 'video rejects png');
    const txtPhoto = await api(base, 'POST', '/api/bot/sendPhoto', key, { roomId: room, photo: TXT });
    assert.strictEqual(txtPhoto.status, 400, 'photo rejects text');
    const badData = await api(base, 'POST', '/api/bot/sendPhoto', key, { roomId: room, photo: 'data:image/png;base64,@@@' });
    assert.strictEqual(badData.status, 400, 'bad data url rejected');
    const privateUrl = await api(base, 'POST', '/api/bot/sendPhoto', key, { roomId: room, photo: 'http://127.0.0.1:9/x.png' });
    assert.strictEqual(privateUrl.status, 400, 'SSRF private URL rejected');
    const ftpUrl = await api(base, 'POST', '/api/bot/sendPhoto', key, { roomId: room, photo: 'ftp://example.com/x.png' });
    assert.strictEqual(ftpUrl.status, 400, 'ftp rejected');
    const badCaption = await api(base, 'POST', '/api/bot/sendPhoto', key, { roomId: room, photo: PNG, caption: 'c'.repeat(1025) });
    assert.strictEqual(badCaption.status, 400, 'caption > 1024 rejected');
    const badScene = await api(base, 'POST', '/api/bot/sendPhoto', key, { roomId: room, photo: 'https://example.com/x.png' });
    // network fetch may fail (offline) — either way it must not 201/store a fetched file
    assert.ok([400, 502].includes(badScene.status) || badScene.status === 400, 'remote fetch failures do not 201: ' + badScene.status);
    assert.notStrictEqual(badScene.status, 201);

    // album
    const album = await api(base, 'POST', '/api/bot/sendMediaGroup', key, {
      roomId: room, caption: '*آلبوم*', parse_mode: 'MarkdownV2',
      media: [{ type: 'photo', media: PNG, caption: 'یک' }, { type: 'photo', media: PNG }, { type: 'video', media: MP4 }],
    });
    assert.strictEqual(album.status, 201, JSON.stringify(album.d));
    assert.strictEqual(album.d.fileIds.length, 3);
    const albumMsg = await waitMsg(dbFile, room, (m) => m.id === album.d.messageId);
    assert.strictEqual(albumMsg.kind, 'album');
    assert.strictEqual(albumMsg.album.length, 3);
    assert.strictEqual(albumMsg.content, 'آلبوم');
    assert.deepStrictEqual(albumMsg.entities.map((e) => e.type), ['bold']);
    for (const bad of [
      { media: [PNG] },
      { media: Array.from({ length: 11 }, () => ({ type: 'photo', media: PNG })) },
      { media: [{ type: 'photo', media: PNG }, { type: 'video', media: PNG }] },
      { media: [{ type: 'photo', media: PNG }, { type: 'photo' }] },
    ]) {
      const rr = await api(base, 'POST', '/api/bot/sendMediaGroup', key, { roomId: room, ...bad });
      assert.strictEqual(rr.status, 400, 'bad album -> ' + JSON.stringify(bad).slice(0, 60));
    }

    // poll
    const poll = await api(base, 'POST', '/api/bot/sendPoll', key, {
      roomId: room, question: 'کدام گزینه؟', options: ['اول', 'دوم', { text: 'سوم' }], type: 'quiz', correct_option_id: 2,
    });
    assert.strictEqual(poll.status, 201, JSON.stringify(poll.d));
    const pollMsg = await waitMsg(dbFile, room, (m) => m.id === poll.d.messageId);
    assert.strictEqual(pollMsg.kind, 'poll');
    assert.deepStrictEqual(pollMsg.poll, { question: 'کدام گزینه؟', options: ['اول', 'دوم', 'سوم'], quiz: true, correct: 2, votes: {} });
    for (const bad of [
      { question: 'q', options: ['only'], type: 'regular' },
      { question: '', options: ['a', 'b'] },
      { question: 'q', options: ['a', 'b'], type: 'quiz' },
      { question: 'q', options: ['a', 'b'], type: 'quiz', correct_option_id: 2 },
      { question: 'q', options: ['a', 'b'], type: 'quiz', correct_option_id: -1 },
    ]) {
      const rr = await api(base, 'POST', '/api/bot/sendPoll', key, { roomId: room, ...bad });
      assert.strictEqual(rr.status, 400, 'bad poll -> ' + JSON.stringify(bad));
    }

    // location
    const loc = await api(base, 'POST', '/api/bot/sendLocation', key, { roomId: room, latitude: 35.6892, longitude: 51.389, label: 'تهران' });
    assert.strictEqual(loc.status, 201, JSON.stringify(loc.d));
    const locMsg = await waitMsg(dbFile, room, (m) => m.id === loc.d.messageId);
    assert.strictEqual(locMsg.kind, 'location');
    assert.deepStrictEqual(locMsg.geo, { lat: 35.6892, lng: 51.389, label: 'تهران' });
    for (const bad of [
      { latitude: 91, longitude: 0 },
      { latitude: 0, longitude: 181 },
      { latitude: 'x', longitude: 0 },
      { latitude: 10, longitude: 20, label: 'x'.repeat(161) },
    ]) {
      const rr = await api(base, 'POST', '/api/bot/sendLocation', key, { roomId: room, ...bad });
      assert.strictEqual(rr.status, 400, 'bad location -> ' + JSON.stringify(bad).slice(0, 50));
    }

    // contact
    const contact = await api(base, 'POST', '/api/bot/sendContact', key, { roomId: room, phone_number: '+989121234567', first_name: 'علی', last_name: 'رضایی', username: 'ali_x' });
    assert.strictEqual(contact.status, 201, JSON.stringify(contact.d));
    const contactMsg = await waitMsg(dbFile, room, (m) => m.id === contact.d.messageId);
    assert.strictEqual(contactMsg.kind, 'contact');
    assert.deepStrictEqual(contactMsg.contact, { username: 'ali_x', name: 'علی رضایی', phone: '+989121234567' });
    for (const bad of [
      { phone_number: '12', first_name: 'A' },
      { phone_number: '+989120000000' },
      { phone_number: '+989120000000', first_name: 'A', first_name: 'x'.repeat(61) },
    ]) {
      const rr = await api(base, 'POST', '/api/bot/sendContact', key, { roomId: room, ...bad });
      assert.strictEqual(rr.status, 400, 'bad contact -> ' + JSON.stringify(bad).slice(0, 50));
    }

    // bot cannot send to a group it is not a member of
    const notMember = await api(base, 'POST', '/api/bot/sendMessage', key, { roomId: 'group:g1', text: 'hi' });
    assert.strictEqual(notMember.status, 403, JSON.stringify(notMember.d));
  });
});

/* --------------------------------------------------------------------- */
/* Integration: forward/copy/pin/unpin/getFile/download                  */
/* --------------------------------------------------------------------- */

test('stage20 ph3 api: forward/copy/pin/unpin/getFile and file download enforce ownership', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const a = await createBot(base, 'tokenAlice', 'fwd_bot');
    const b = await createBot(base, 'tokenBob', 'other_bot');
    const key = a.apiKey;
    const room = 'dm:alice|fwd_bot';
    const ws = wsConnect(base, 'tokenAlice');
    await ws.ready;
    try {
      const sent = await api(base, 'POST', '/api/bot/sendMessage', key, { roomId: room, text: '<b>مبدأ</b>', parse_mode: 'HTML' });
      assert.strictEqual(sent.status, 201, JSON.stringify(sent.d));
      const srcId = sent.d.messageId;

      // forward by Telegram-style numeric botMsgId
      const fwd = await api(base, 'POST', '/api/bot/forwardMessage', key, { roomId: room, from_chat_id: 'alice', message_id: sent.d.botMessageId });
      assert.strictEqual(fwd.status, 201, JSON.stringify(fwd.d));
      assert.notStrictEqual(fwd.d.messageId, srcId);
      const fwdMsg = await waitMsg(dbFile, room, (m) => m.id === fwd.d.messageId);
      assert.strictEqual(fwdMsg.fwdFrom, 'fwd_bot');
      assert.deepStrictEqual(fwdMsg.entities, sent.d.entities);
      assert.strictEqual(fwdMsg.content, 'مبدأ');

      // copy by UUID without forward attribution; new inline markup accepted
      const copy = await api(base, 'POST', '/api/bot/copyMessage', key, {
        roomId: room, from_chat_id: 'alice', message_id: srcId,
        reply_markup: { inline_keyboard: [[{ text: 'کپی', callback_data: 'copy_1' }]] },
      });
      assert.strictEqual(copy.status, 201, JSON.stringify(copy.d));
      const copyMsg = await waitMsg(dbFile, room, (m) => m.id === copy.d.messageId);
      assert.strictEqual(copyMsg.fwdFrom, undefined);
      assert.ok(copyMsg.replyMarkup && Array.isArray(copyMsg.replyMarkup.inline_keyboard));

      // forwarding an image registers a new file_id; getFile works for owner only
      const photo = await api(base, 'POST', '/api/bot/sendPhoto', key, { roomId: room, photo: PNG });
      assert.strictEqual(photo.status, 201, JSON.stringify(photo.d));
      const fwdPhoto = await api(base, 'POST', '/api/bot/forwardMessage', key, { roomId: room, from_chat_id: 'alice', message_id: photo.d.messageId });
      assert.strictEqual(fwdPhoto.status, 201, JSON.stringify(fwdPhoto.d));
      assert.ok(fwdPhoto.d.fileId);
      const fileInfo = await api(base, 'POST', '/api/bot/getFile', key, { file_id: fwdPhoto.d.fileId });
      assert.strictEqual(fileInfo.status, 200, JSON.stringify(fileInfo.d));
      assert.ok(fileInfo.d.file_path.startsWith('bot-'));
      assert.strictEqual(fileInfo.d.mime, 'image/png');
      const byName = await api(base, 'POST', '/api/bot/getFile', key, { file_id: fileInfo.d.file_path });
      assert.strictEqual(byName.status, 200, JSON.stringify(byName.d));
      assert.ok(/^f_[0-9a-f]+$/.test(byName.d.file_id), 'lookup by filename returns a registered file_id');
      assert.strictEqual(byName.d.file_path, fileInfo.d.file_path);
      assert.strictEqual(byName.d.file_size, fileInfo.d.file_size);
      const otherGet = await api(base, 'POST', '/api/bot/getFile', b.apiKey, { file_id: fwdPhoto.d.fileId });
      assert.strictEqual(otherGet.status, 404, 'other bot cannot getFile');
      const missingFile = await api(base, 'POST', '/api/bot/getFile', key, { file_id: 'f_does_not_exist' });
      assert.strictEqual(missingFile.status, 404);
      const noFileId = await api(base, 'POST', '/api/bot/getFile', key, {});
      assert.strictEqual(noFileId.status, 400);

      // download via /file/bot<TOKEN>/<filename>
      let dl = await fetch(base + '/file/bot' + key + '/' + fileInfo.d.file_path);
      assert.strictEqual(dl.status, 200);
      assert.strictEqual(dl.headers.get('content-type'), 'image/png');
      assert.strictEqual(dl.headers.get('x-content-type-options'), 'nosniff');
      const bytes = Buffer.from(await dl.arrayBuffer());
      assert.ok(bytes.equals(Buffer.from(PNG_B64, 'base64')));
      dl = await fetch(base + '/file/bot' + b.apiKey + '/' + fileInfo.d.file_path);
      assert.strictEqual(dl.status, 404, 'other bot token cannot download');
      dl = await fetch(base + '/file/botvxk_bad_bad/' + fileInfo.d.file_path);
      assert.strictEqual(dl.status, 401, 'bad token cannot download');

      // cross-bot ownership: other bot cannot target fwd_bot's DM or read its messages
      const badTarget = await api(base, 'POST', '/api/bot/forwardMessage', b.apiKey, { roomId: room, from_chat_id: 'alice', message_id: srcId });
      assert.strictEqual(badTarget.status, 403, JSON.stringify(badTarget.d));
      const badSource = await api(base, 'POST', '/api/bot/forwardMessage', b.apiKey, { roomId: 'dm:alice|other_bot', from_chat_id: 'dm:alice|fwd_bot', message_id: srcId });
      assert.strictEqual(badSource.status, 403, JSON.stringify(badSource.d));
      const notFound = await api(base, 'POST', '/api/bot/forwardMessage', key, { roomId: room, from_chat_id: 'alice', message_id: 'no-such-message' });
      assert.strictEqual(notFound.status, 404);

      // pin / unpin
      const pin = await api(base, 'POST', '/api/bot/pinChatMessage', key, { roomId: room, message_id: srcId });
      assert.strictEqual(pin.status, 200, JSON.stringify(pin.d));
      assert.strictEqual(pin.d.pinned, true);
      await waitDb(dbFile, (d) => d.pinned && d.pinned[room] && d.pinned[room].includes(srcId));
      assert.ok(readDb(dbFile).pinned[room].includes(srcId));
      const pinEv = await ws.waitFor((d) => d.type === 'pinned-updated' && d.roomId === room && d.ids.includes(srcId));
      assert.ok(pinEv);
      const pinMissing = await api(base, 'POST', '/api/bot/pinChatMessage', key, { roomId: room, message_id: 'nope' });
      assert.strictEqual(pinMissing.status, 404);
      const unpin = await api(base, 'POST', '/api/bot/unpinChatMessage', key, { roomId: room, message_id: srcId });
      assert.strictEqual(unpin.status, 200, JSON.stringify(unpin.d));
      assert.strictEqual(unpin.d.removed, srcId);
      await waitDb(dbFile, (d) => d.pinned && d.pinned[room] && !d.pinned[room].includes(srcId));
      assert.ok(!readDb(dbFile).pinned[room].includes(srcId));
      // unpin without id removes the first pinned message
      await api(base, 'POST', '/api/bot/pinChatMessage', key, { roomId: room, message_id: copy.d.messageId });
      const unpinFirst = await api(base, 'POST', '/api/bot/unpinChatMessage', key, { roomId: room });
      assert.strictEqual(unpinFirst.status, 200);
      assert.strictEqual(unpinFirst.d.removed, copy.d.messageId);
    } finally { ws.close(); }
  });
});

/* --------------------------------------------------------------------- */
/* Integration: inline mode                                              */
/* --------------------------------------------------------------------- */

test('stage20 ph3 api: inline query lifecycle, ownership checks, WS push and choose', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const a = await createBot(base, 'tokenAlice', 'inline_bot');
    const b = await createBot(base, 'tokenBob', 'inline_other');
    const key = a.apiKey;
    const room = 'dm:alice|inline_bot';
    const ws = wsConnect(base, 'tokenAlice');
    await ws.ready;
    try {
      assert.strictEqual((await api(base, 'POST', '/api/inline-query', null, { roomId: room, bot: 'inline_bot', query: 'x' })).status, 401);
      assert.strictEqual((await api(base, 'POST', '/api/inline-query', 'tokenAlice', { roomId: 'bad', bot: 'inline_bot', query: 'x' })).status, 400);
      assert.strictEqual((await api(base, 'POST', '/api/inline-query', 'tokenAlice', { roomId: room, bot: 'no_such_bot', query: 'x' })).status, 404);
      assert.strictEqual((await api(base, 'POST', '/api/inline-query', 'tokenAlice', { roomId: 'dm:alice|inline_other', bot: 'inline_bot', query: 'x' })).status, 403, 'bot not in the DM room');
      assert.strictEqual((await api(base, 'POST', '/api/inline-query', 'tokenBob', { roomId: room, bot: 'inline_bot', query: 'x' })).status, 403, 'user cannot access room');
      assert.strictEqual((await api(base, 'POST', '/api/inline-query', 'tokenAlice', { roomId: room, bot: 'inline_bot', query: 'q'.repeat(257) })).status, 400);

      const q = await api(base, 'POST', '/api/inline-query', 'tokenAlice', { roomId: room, bot: 'inline_bot', query: 'کتاب' });
      assert.strictEqual(q.status, 200, JSON.stringify(q.d));
      assert.strictEqual(q.d.ok, true);
      assert.ok(/^iq_[0-9a-f]+$/.test(q.d.queryId));
      const qid = q.d.queryId;

      // pending poll + other user cannot read
      let poll = await api(base, 'GET', '/api/inline-query/' + qid, 'tokenAlice');
      assert.strictEqual(poll.status, 200);
      assert.strictEqual(poll.d.status, 'pending');
      assert.ok(poll.d.expiresIn > 0 && poll.d.expiresIn <= 15000);
      assert.strictEqual((await api(base, 'GET', '/api/inline-query/' + qid, 'tokenBob')).status, 403);
      assert.strictEqual((await api(base, 'GET', '/api/inline-query/iq_unknown', 'tokenAlice')).d.status, 'expired');

      // GET facade converts the queued inline_query update to Telegram shape
      const up = await api(base, 'POST', '/bot' + key + '/getUpdates', null, { limit: 100 });
      assert.strictEqual(up.status, 200, JSON.stringify(up.d));
      assert.strictEqual(up.d.ok, true);
      assert.ok(Array.isArray(up.d.result));
      const iqUpd = up.d.result.find((u) => u.inline_query && u.inline_query.id === qid);
      assert.ok(iqUpd, 'facade getUpdates includes inline_query');
      assert.strictEqual(iqUpd.inline_query.query, 'کتاب');
      assert.strictEqual(iqUpd.inline_query.from.username, 'alice');

      // other bot cannot answer
      const wrongBot = await api(base, 'POST', '/api/bot/answerInlineQuery', b.apiKey, { inline_query_id: qid, results: [] });
      assert.strictEqual(wrongBot.status, 403, JSON.stringify(wrongBot.d));
      const unknownQ = await api(base, 'POST', '/api/bot/answerInlineQuery', key, { inline_query_id: 'iq_nope', results: [] });
      assert.strictEqual(unknownQ.status, 400);

      // validation of results
      const goodResult = {
        type: 'article', id: 'a1', title: 'کتاب اول', description: 'توضیح کوتاه',
        thumbnail_url: 'https://example.com/thumb.png',
        input_message_content: { message_text: '<b>متن</b> <tg-spoiler>مخفی</tg-spoiler>', parse_mode: 'HTML' },
        reply_markup: { inline_keyboard: [[{ text: 'باز کن', callback_data: 'open_1' }]] },
      };
      for (const [body, label] of [
        [{ inline_query_id: qid, results: [{ ...goodResult, type: 'photo' }] }, 'non-article result'],
        [{ inline_query_id: qid, results: [{ ...goodResult, id: '' }] }, 'empty result id'],
        [{ inline_query_id: qid, results: [goodResult, { ...goodResult }] }, 'duplicate result id'],
        [{ inline_query_id: qid, results: [{ ...goodResult, input_message_content: null }] }, 'missing input_message_content'],
        [{ inline_query_id: qid, results: [{ ...goodResult, input_message_content: { message_text: '<script>x</script>', parse_mode: 'HTML' } }] }, 'unsafe formatted result text'],
        [{ inline_query_id: qid, results: [{ ...goodResult, thumbnail_url: 'http://127.0.0.1/t.png' }] }, 'SSRF thumbnail'],
        [{ inline_query_id: qid, results: [{ ...goodResult, thumbnail_url: 'javascript:alert(1)' }] }, 'javascript thumbnail'],
        [{ inline_query_id: qid, results: [{ ...goodResult, reply_markup: { keyboard: [[{ text: 'x' }]] } }] }, 'non-inline markup'],
        [{ inline_query_id: qid, results: Array.from({ length: 51 }, (_, i) => ({ ...goodResult, id: 'r' + i })) }, 'more than 50 results'],
      ]) {
        const rr = await api(base, 'POST', '/api/bot/answerInlineQuery', key, body);
        assert.strictEqual(rr.status, 400, label + ' -> ' + JSON.stringify(rr.d).slice(0, 200));
      }

      // answer via facade with JSON-string results
      const answer = await api(base, 'POST', '/bot' + key + '/answerInlineQuery', null, {
        inline_query_id: qid,
        results: JSON.stringify([goodResult, { type: 'article', id: 'a2', title: 'دوم', input_message_content: { message_text: 'ساده' } }]),
        cache_time: 60,
      });
      assert.strictEqual(answer.status, 200, JSON.stringify(answer.d));
      assert.strictEqual(answer.d.ok, true);
      const ansEv = await ws.waitFor((d) => d.type === 'inline-query-answer' && d.queryId === qid);
      assert.ok(ansEv, 'WS inline-query-answer push');

      poll = await api(base, 'GET', '/api/inline-query/' + qid, 'tokenAlice');
      assert.strictEqual(poll.status, 200, JSON.stringify(poll.d));
      assert.strictEqual(poll.d.status, 'answered');
      assert.strictEqual(poll.d.results.length, 2);
      assert.deepStrictEqual(poll.d.results[0], { id: 'a1', type: 'article', title: 'کتاب اول', description: 'توضیح کوتاه', thumbnailUrl: 'https://example.com/thumb.png' });
      assert.strictEqual(poll.d.results[1].thumbnailUrl, null);

      // cannot answer twice
      const twice = await api(base, 'POST', '/api/bot/answerInlineQuery', key, { inline_query_id: qid, results: [] });
      assert.strictEqual(twice.status, 400);

      // choose permissions
      assert.strictEqual((await api(base, 'POST', '/api/inline-query/' + qid + '/choose', 'tokenBob', { resultId: 'a1' })).status, 403, 'other user cannot choose');
      assert.strictEqual((await api(base, 'POST', '/api/inline-query/' + qid + '/choose', 'tokenAlice', { resultId: 'zzz' })).status, 404, 'unknown result id');
      assert.strictEqual((await api(base, 'POST', '/api/inline-query/iq_nope/choose', 'tokenAlice', { resultId: 'a1' })).status, 404, 'unknown query id');

      const chosen = await api(base, 'POST', '/api/inline-query/' + qid + '/choose', 'tokenAlice', { resultId: 'a1' });
      assert.strictEqual(chosen.status, 201, JSON.stringify(chosen.d));
      assert.strictEqual(chosen.d.ok, true);
      assert.strictEqual(chosen.d.chosenId, 'a1');
      assert.strictEqual(chosen.d.roomId, room);
      assert.deepStrictEqual(chosen.d.entities.map((e) => e.type), ['bold', 'spoiler']);
      const msgEv = await ws.waitFor((d) => d.type === 'message' && d.message && d.message.id === chosen.d.messageId);
      assert.strictEqual(msgEv.message.content, 'متن مخفی');
      assert.deepStrictEqual(msgEv.message.entities, chosen.d.entities);
      const stored = await waitMsg(dbFile, room, (m) => m.id === chosen.d.messageId);
      assert.strictEqual(stored.from, 'inline_bot');
      assert.strictEqual(stored.fromBot, true);
      assert.strictEqual(stored.content, 'متن مخفی');
      assert.ok(stored.replyMarkup && stored.replyMarkup.inline_keyboard[0][0].callback_data === 'open_1');
      assert.ok(!JSON.stringify(msgEv.message).includes('open_1'), 'raw callback_data not broadcast to clients');

      // client inline-query creation rate limit: 30 per 10s per user
      let limited = false;
      for (let i = 0; i < 31; i++) {
        const rr = await api(base, 'POST', '/api/inline-query', 'tokenAlice', { roomId: room, bot: 'inline_bot', query: 'n' + i });
        if (rr.status === 429) { limited = true; assert.ok(rr.d.error); break; }
      }
      assert.strictEqual(limited, true, 'inline query rate limit triggers after 30 requests');
    } finally { ws.close(); }
  });
});

/* --------------------------------------------------------------------- */
/* Integration: webhooks + Bot API facade                                */
/* --------------------------------------------------------------------- */

test('stage20 ph3 api: webhook HTTPS/secret_token rules and facade shapes/errors/rate limits', async (t) => {
  await withServer(t, async ({ base, dbFile }) => {
    const a = await createBot(base, 'tokenAlice', 'api_bot');
    const key = a.apiKey;
    const room = 'dm:alice|api_bot';

    // getMe (GET facade) shape
    let r = await api(base, 'GET', '/bot' + key + '/getMe', null);
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, true);
    assert.strictEqual(r.d.result.is_bot, true);
    assert.strictEqual(r.d.result.username, 'api_bot');
    assert.strictEqual(r.d.result.supports_inline_queries, true);
    assert.ok(r.d.result.id > 0);

    // unknown method / invalid token / malformed token
    r = await api(base, 'POST', '/bot' + key + '/noSuchMethod', null, {});
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.d.ok, false);
    assert.strictEqual(r.d.error_code, 404);
    assert.ok(r.d.description.includes('noSuchMethod'));
    r = await api(base, 'POST', '/botvxk_bad_bad/getMe', null, {});
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.d.ok, false);
    assert.strictEqual(r.d.error_code, 401);

    // setWebhook validation: http, private IP, bad secret_token
    r = await api(base, 'POST', '/bot' + key + '/setWebhook', null, { url: 'http://example.com/hook' });
    assert.strictEqual(r.status, 400, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, false);
    assert.strictEqual(r.d.error_code, 400);
    assert.strictEqual(typeof r.d.description, 'string');
    r = await api(base, 'POST', '/bot' + key + '/setWebhook', null, { url: 'https://127.0.0.1/hook' });
    assert.strictEqual(r.status, 400, 'private webhook host rejected');
    r = await api(base, 'POST', '/bot' + key + '/setWebhook', null, { url: 'https://example.com/hook', secret_token: 'bad token!' });
    assert.strictEqual(r.status, 400, 'bad secret_token charset rejected');
    r = await api(base, 'POST', '/api/bot/set-webhook', key, { url: 'https://example.com/hook', secret: 'short' });
    assert.strictEqual(r.status, 400, 'short signing secret rejected');

    // setWebhook valid via facade
    r = await api(base, 'POST', '/bot' + key + '/setWebhook', null, { url: 'https://example.com/hook', secret_token: 'tok_ABC-123' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, true);
    assert.strictEqual(r.d.result, true);
    await waitDb(dbFile, (d) => d.botProfiles && d.botProfiles.api_bot && d.botProfiles.api_bot.webhookUrl === 'https://example.com/hook');
    const prof = readDb(dbFile).botProfiles && readDb(dbFile).botProfiles.api_bot;
    assert.ok(prof && prof.webhookUrl === 'https://example.com/hook' && prof.webhookSecretToken === 'tok_ABC-123' && prof.webhookSecret);

    r = await api(base, 'POST', '/bot' + key + '/getWebhookInfo', null, {});
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, true);
    assert.strictEqual(r.d.result.url, 'https://example.com/hook');
    assert.strictEqual(r.d.result.has_custom_certificate, false);
    assert.strictEqual(r.d.result.max_connections, 40);
    assert.strictEqual(r.d.result.pending_update_count, 0);
    r = await api(base, 'POST', '/api/bot/getWebhookInfo', key, {});
    assert.strictEqual(r.d.secretTokenSet, true);

    // PATCH bot profile also enforces HTTPS
    r = await api(base, 'PATCH', '/api/bots/api_bot', 'tokenAlice', { webhookUrl: 'http://example.com/hook' });
    assert.strictEqual(r.status, 400);
    r = await api(base, 'PATCH', '/api/bots/api_bot', 'tokenAlice', { webhookUrl: 'https://hooks.example.org/vx' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    await waitDb(dbFile, (d) => d.botProfiles && d.botProfiles.api_bot && d.botProfiles.api_bot.webhookUrl === 'https://hooks.example.org/vx');
    assert.strictEqual(readDb(dbFile).botProfiles.api_bot.webhookUrl, 'https://hooks.example.org/vx');

    // enqueue an update, then setWebhook with drop_pending_updates clears queue
    const q = await api(base, 'POST', '/api/inline-query', 'tokenAlice', { roomId: room, bot: 'api_bot', query: 'drop me' });
    assert.strictEqual(q.status, 200, JSON.stringify(q.d));
    r = await api(base, 'POST', '/bot' + key + '/setWebhook', null, { url: 'https://example.com/hook2', secret_token: 'tok_2', drop_pending_updates: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual((await api(base, 'POST', '/api/bot/getUpdates', key, { limit: 100 })).d.updates.length, 0, 'drop_pending_updates cleared queue');

    // deleteWebhook + getWebhookInfo
    r = await api(base, 'POST', '/bot' + key + '/deleteWebhook', null, { drop_pending_updates: true });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, true);
    assert.strictEqual(r.d.result, true);
    r = await api(base, 'POST', '/api/bot/getWebhookInfo', key, {});
    assert.strictEqual(r.d.url, '');
    assert.strictEqual(r.d.secretTokenSet, false);
    assert.strictEqual(r.d.pendingUpdateCount, 0);

    // The server normalizes out-of-range seeded uids at boot (UID_MIN..UID_MAX)
    // and flushes on the next save; read the persisted uid for the numeric test.
    await waitDb(dbFile, (d) => { const u = d.users.find((x) => x.username === 'alice'); return u && u.uid >= 100001 && u.uid <= 999999; });
    const aliceUid = readDb(dbFile).users.find((u) => u.username === 'alice').uid;

    // facade sendMessage: numeric chat_id, JSON-string reply_markup, HTML parsing
    r = await api(base, 'POST', '/bot' + key + '/sendMessage', null, {
      chat_id: aliceUid, text: '<b>سلام</b> API', parse_mode: 'HTML',
      reply_markup: JSON.stringify({ inline_keyboard: [[{ text: 'دکمه', callback_data: 'btn_1' }]] }),
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, true);
    const rm = r.d.result;
    assert.ok(rm.message_id > 0);
    assert.strictEqual(rm.chat.type, 'private');
    assert.strictEqual(rm.from.is_bot, true);
    assert.strictEqual(rm.from.username, 'api_bot');
    assert.strictEqual(rm.text, 'سلام API');
    const nativeMsg = await waitMsg(dbFile, room, (m) => m.botMsgId === rm.message_id);
    assert.ok(nativeMsg && nativeMsg.content === 'سلام API');
    assert.deepStrictEqual(nativeMsg.entities.map((e) => e.type), ['bold']);
    assert.ok(nativeMsg.replyMarkup);

    // arbitrary per-chat 1/s rate limit on facade sends
    r = await api(base, 'POST', '/bot' + key + '/sendMessage', null, { chat_id: aliceUid, text: 'again' });
    assert.strictEqual(r.status, 429, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, false);
    assert.strictEqual(r.d.error_code, 429);
    assert.ok(r.d.parameters && r.d.parameters.retry_after >= 1);
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
    // other chat is allowed immediately
    r = await api(base, 'POST', '/bot' + key + '/sendMessage', null, { chat_id: 'bob', text: 'to bob' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    // sendPhoto to carol then mediaGroup after 1s
    r = await api(base, 'POST', '/bot' + key + '/sendPhoto', null, { chat_id: 'carol', photo: PNG, caption: '<i>عکس</i>', parse_mode: 'HTML' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.ok(r.d.result.message_id > 0);
    assert.ok(r.d.result.file_id);
    const photoFileId = r.d.result.file_id;
    await sleep(1100);
    r = await api(base, 'POST', '/bot' + key + '/sendMediaGroup', null, {
      chat_id: 'carol', caption: 'آلبوم', media: JSON.stringify([{ type: 'photo', media: PNG }, { type: 'photo', media: PNG }]),
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.ok(Array.isArray(r.d.result) && r.d.result.length === 1 && r.d.result[0].message_id > 0);

    // facade editMessageText uses parsed plain text + returns Message
    r = await api(base, 'POST', '/bot' + key + '/editMessageText', null, { chat_id: aliceUid, message_id: rm.message_id, text: '<u>ویرایش</u>', parse_mode: 'HTML' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, true);
    assert.strictEqual(r.d.result.message_id, rm.message_id);
    assert.strictEqual(r.d.result.text, 'ویرایش');

    // facade getFile + file download
    r = await api(base, 'POST', '/bot' + key + '/getFile', null, { file_id: photoFileId });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, true);
    assert.ok(r.d.result.file_id && r.d.result.file_path.startsWith('bot-'));
    const dl = await fetch(base + '/file/bot' + key + '/' + r.d.result.file_path);
    assert.strictEqual(dl.status, 200);
    assert.strictEqual(dl.headers.get('content-type'), 'image/png');

    // native errors surface as Telegram errors; group access enforced
    r = await api(base, 'POST', '/bot' + key + '/sendMessage', null, { chat_id: 'ghost_user', text: 'hi' });
    assert.strictEqual(r.status, 400, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, false);
    assert.strictEqual(r.d.error_code, 400);
    r = await api(base, 'POST', '/bot' + key + '/sendMessage', null, { chat_id: 'group:g1', text: 'hi' });
    assert.strictEqual(r.status, 403, JSON.stringify(r.d));
    assert.strictEqual(r.d.ok, false);
    assert.strictEqual(r.d.error_code, 403);

    // native getUpdates keeps legacy shape; facade maps to Telegram update shape
    r = await api(base, 'POST', '/api/bot/getUpdates', key, { limit: 100 });
    assert.strictEqual(r.status, 200);
    assert.ok(Array.isArray(r.d.updates));
  });
});
