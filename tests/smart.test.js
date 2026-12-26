// Stage 6 — on-device smart chat regression tests.
// Run: node --test tests/smart.test.js
//
// Covers:
//   * the worker engine really runs (node:vm sandbox) for suggest/summarize/
//     rewrite/tasks/ask and returns deterministic local results;
//   * the privacy contract: public/smart-worker.js contains NO network API
//     (fetch / XHR / WebSocket / EventSource / importScripts / sendBeacon);
//   * public/smart.js only talks to /smart-worker.js and uses textContent for
//     model text; remote /api/ai endpoints stay opt-in in the cloud tab;
//   * version sync between public/index.html and public/sw.js (CACHE v498);
//   * server delivery: worker is served with a JavaScript MIME type and the
//     CSP still allows worker-src 'self' blob:.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = 41996;

function loadEngine() {
  const code = fs.readFileSync(path.join(PUBLIC, 'smart-worker.js'), 'utf8');
  const posted = [];
  const ctx = { self: { postMessage: (m) => posted.push(m) } };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const call = (op, payload) => {
    posted.length = 0;
    ctx.self.onmessage({ data: Object.assign({ id: 7, op }, payload) });
    assert.strictEqual(posted.length, 1, 'worker posts exactly one reply');
    assert.strictEqual(posted[0].id, 7, 'worker echoes the request id');
    return posted[0];
  };
  return { call, engine: ctx.self.__VX_SMART_ENGINE__, code };
}

test('smart-worker privacy contract: no network primitives in source', () => {
  const code = fs.readFileSync(path.join(PUBLIC, 'smart-worker.js'), 'utf8');
  const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  for (const banned of [
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\bEventSource\b/,
    /\bimportScripts\s*\(/,
    /\bsendBeacon\s*\(/,
    /\bimport\s*\(/,
    /\brequire\s*\(/,
    /\bnavigator\.sendBeacon\b/,
  ]) {
    assert.strictEqual(banned.test(stripped), false, 'worker must not use ' + banned);
  }
  assert.ok(!/https?:\/\//.test(stripped), 'worker must not embed any remote URL');
  assert.ok(/self\.onmessage\s*=/.test(code), 'worker handles messages');
});

test('smart-worker engine: suggestions for Persian and English messages', () => {
  const { call } = loadEngine();
  const thanks = call('suggest', { messages: [{ id: 'a', mine: false, name: 'سارا', text: 'مرسی از کمکت!' }] });
  assert.strictEqual(thanks.ok, true);
  assert.strictEqual(thanks.result.intent, 'thanks');
  assert.ok(thanks.result.suggestions.length >= 2 && thanks.result.suggestions.length <= 3);
  assert.ok(thanks.result.suggestions.every((s) => typeof s.text === 'string' && s.text.length > 0));
  assert.ok(thanks.result.suggestions.some((s) => /خواهش|قابلی/.test(s.text)));

  const meet = call('suggest', { messages: [{ id: 'b', mine: false, text: 'فردا ساعت ۵ جلسه داریم؟' }] });
  assert.strictEqual(meet.result.intent, 'meeting');
  assert.ok(meet.result.suggestions.some((s) => s.text.includes('فردا')), 'reuses the extracted time');
  assert.ok(meet.result.suggestions.some((s) => s.text.includes('۵')), 'reuses the extracted clock');

  const en = call('suggest', { messages: [{ id: 'c', mine: false, text: 'Can you send the report tomorrow?' }] });
  assert.strictEqual(en.result.language, 'en');
  assert.ok(en.result.suggestions.every((s) => /[A-Za-z]/.test(s.text) && !/[\u0600-\u06FF]/.test(s.text)), 'English message → English replies');
  assert.ok(en.result.suggestions.some((s) => /tomorrow/i.test(s.text)));

  const own = call('suggest', { messages: [{ id: 'd', mine: true, text: 'hello there' }] });
  assert.strictEqual(own.result.suggestions.length, 0, 'no chips after my own message');
  const none = call('suggest', { messages: [] });
  assert.strictEqual(none.result.suggestions.length, 0);

  const greeting = call('suggest', { messages: [{ id: 'e', mine: false, text: 'سلام' }] });
  assert.strictEqual(greeting.result.intent, 'greeting');
  assert.ok(greeting.result.suggestions.length >= 2);
});

test('smart-worker engine: extractive summary, topics, participants and tasks', () => {
  const { call } = loadEngine();
  const messages = [
    { id: 'm1', name: 'سارا', mine: false, time: 1, text: 'سلام! فردا ساعت ۵ جلسه داریم؟' },
    { id: 'm2', name: 'شما', mine: true, time: 2, text: 'سلام، بله حتماً میام.' },
    { id: 'm3', name: 'سارا', mine: false, time: 3, text: 'لطفا فایل گزارش رو تا فردا صبح برام بفرست. ممنون!' },
    { id: 'm4', name: 'شما', mine: true, time: 4, text: 'چشم، الان می‌فرستم.' },
  ];
  const res = call('summarize', { messages }).result;
  assert.strictEqual(res.empty, false);
  assert.ok(res.bullets.length >= 1 && res.bullets.length <= 4, 'summary respects bullet cap');
  assert.ok(res.summary.length > 10);
  assert.ok(res.topics.length > 0 && res.topics.includes('جلسه'));
  assert.ok(res.participants.some((p) => p.name === 'سارا' && p.count >= 2));
  assert.ok(res.actions.some((a) => /بفرست/.test(a.text)), 'detects the request as an action');
  assert.ok(res.dates.includes('فردا'));
  assert.strictEqual(typeof res.wordCount, 'number');

  const empty = call('summarize', { text: '   \n  ' }).result;
  assert.strictEqual(empty.empty, true);
  assert.strictEqual(empty.bullets.length, 0);

  const textSum = call('summarize', {
    text: 'امروز جلسهٔ تیم برگزار شد و دربارهٔ بودجه صحبت کردیم. سارا گفت بودجه تا هفتهٔ بعد مشخص می‌شود. قرار شد گزارش نهایی را علی تا فردا ارسال کند. در پایان دربارهٔ طراحی صفحهٔ اصلی هم تصمیم گرفتیم.',
    maxBullets: 2
  }).result;
  assert.strictEqual(textSum.source, 'text');
  assert.ok(textSum.bullets.length >= 1 && textSum.bullets.length <= 2);
  assert.ok(textSum.bullets.every((b) => b.text.length <= 201));

  const tasks = call('tasks', { messages }).result;
  assert.ok(tasks.tasks.length >= 1);
  assert.ok(tasks.topics.length > 0);
  assert.ok(tasks.messageCount >= 4);
});

test('smart-worker engine: rewrites (polish/formal/friendly/short) keep meaning', () => {
  const { call } = loadEngine();
  const polish = call('rewrite', { text: 'سلام   چطوری؟   خوبی', mode: 'polish' }).result;
  assert.strictEqual(polish.mode, 'polish');
  assert.strictEqual(polish.text, 'سلام چطوری؟ خوبی.');
  assert.ok(!/ {2,}/.test(polish.text), 'collapses repeated spaces');
  assert.strictEqual(polish.changed, true);

  const polishEn = call('rewrite', { text: 'hello, can you  send me the file', mode: 'polish' }).result;
  assert.ok(/^Hello/.test(polishEn.text));
  assert.ok(/[.?]$/.test(polishEn.text));

  const formal = call('rewrite', { text: 'سلام، فردا می‌خوام میتونی بیای؟', mode: 'formal' }).result;
  assert.ok(formal.text.startsWith('با سلام و احترام'));
  assert.ok(formal.text.includes('می‌خواهم'));
  assert.ok(!/میتونی|میخوام/.test(formal.text));
  assert.ok(formal.text.length > 0);

  const friendly = call('rewrite', { text: 'با سلام و احترام، می‌شود فایل را بفرستید.', mode: 'friendly' }).result;
  assert.ok(friendly.text.startsWith('سلام!'));
  assert.ok(friendly.text.includes('می‌شه'));
  assert.ok(/😊/.test(friendly.text));

  const short = call('rewrite', { text: 'راستش من واقعاً خیلی خسته شدم و دیگه نمی‌تونم ادامه بدم، لطفاً کمکم کن', mode: 'short' }).result;
  assert.ok(short.text.length < 70, 'short mode condenses');
  assert.ok(short.text.endsWith('.') || short.text.endsWith('؟'));
  assert.ok(short.text.length <= 121);

  const longShort = call('rewrite', { text: 'این یک متن بسیار طولانی است '.repeat(20), mode: 'short' }).result;
  assert.ok(longShort.text.length <= 121);
  assert.ok(/…$/.test(longShort.text));

  const formalEn = call('rewrite', { text: 'hi, can u send pls', mode: 'formal' }).result;
  assert.ok(/^Hello/.test(formalEn.text));

  const empty = call('rewrite', { text: '', mode: 'formal' }).result;
  assert.strictEqual(empty.text, '');
});

test('smart-worker engine: local Q&A and error handling', () => {
  const { call } = loadEngine();
  const messages = [
    { id: '1', name: 'سارا', mine: false, text: 'فردا ساعت ۵ جلسه داریم؟' },
    { id: '2', name: 'شما', mine: true, text: 'بله، من فایل گزارش را می‌آورم.' },
    { id: '3', name: 'سارا', mine: false, text: 'لطفاً آدرس دفتر را هم بفرست.' },
  ];
  const ask = call('ask', { messages, query: 'جلسه' }).result;
  assert.strictEqual(ask.found, true);
  assert.ok(ask.matches.length >= 1 && ask.matches.length <= 3);
  assert.ok(ask.matches[0].text.includes('جلسه'));

  const askReport = call('ask', { messages, query: 'گزارش' }).result;
  assert.ok(askReport.found);
  assert.ok(askReport.matches.some((m) => m.text.includes('گزارش') && m.mine === true));

  const miss = call('ask', { messages, query: 'زهرا' }).result;
  assert.strictEqual(miss.found, false);
  assert.strictEqual(miss.matches.length, 0);
  assert.ok(Array.isArray(miss.topics));

  const emptyQ = call('ask', { messages, query: '' }).result;
  assert.strictEqual(emptyQ.found, false);

  // no query → no matches even for empty conversation, no throw
  const emptyConv = call('ask', { messages: [], query: 'چیزی' }).result;
  assert.strictEqual(emptyConv.found, false);

  const bad = call('totally-unknown-op', {});
  assert.strictEqual(bad.ok, false);
  assert.ok(/ناشناخته/.test(bad.error));

  // malformed payloads never throw inside the worker
  const noPayload = call('summarize', {});
  assert.strictEqual(noPayload.ok, true);
  assert.strictEqual(noPayload.result.empty, true);
});

test('smart client version sync with index.html and service worker', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');
  const m = sw.match(/var CACHE = '([^']+)'/);
  assert.ok(m, 'CACHE constant present');
  const cacheN = Number((m[1].match(/^vortex-v(\d+)$/) || [])[1] || 0);
  assert.ok(cacheN >= 488, 'service worker cache is at least Stage 6');

  for (const asset of [
    'tg/smart.css?v=3',
    'smart.js?v=5',
    'feed.js?v=3',
    'stories.js?v=3',
  ]) {
    assert.ok(html.includes(asset), 'index.html references ' + asset);
    assert.ok(sw.includes('"/' + asset + '"'), 'sw.js SHELL caches ' + asset);
  }
  const docsV = (html.match(/docs\.js\?v=(\d+)/) || [])[1];
  assert.ok(Number(docsV) >= 2, 'index.html references docs.js version >= 2');
  assert.ok(sw.includes('"/docs.js?v=' + docsV + '"'), 'sw.js caches the current docs.js version');
  assert.ok(sw.includes('"/smart-worker.js?v=3"'), 'sw.js caches the worker');
  const appV = (html.match(/app\.js\?v=(\d+)/) || [])[1];
  assert.ok(appV && sw.includes('"/app.js?v=' + appV + '"'), 'sw.js caches the current app.js version');

  const client = fs.readFileSync(path.join(PUBLIC, 'smart.js'), 'utf8');
  assert.ok(client.includes("'/smart-worker.js?v=3'"), 'client loads the versioned worker');
  assert.ok(client.includes('new Worker(WORKER_URL'), 'client uses a real Web Worker');
  assert.ok(client.includes('window.VXSmart'), 'public API is exposed');

  // Local result rendering must use textContent for message/model text, never
  // build HTML from it (only static icon markup goes through innerHTML).
  assert.ok(/tx\.textContent = it\.text/.test(client), 'chip labels use textContent');
  assert.ok(client.includes('tx.textContent = s.text'), 'suggestions use textContent');
  assert.ok(client.includes('tx.textContent = b.text'), 'summary bullets use textContent');
  assert.ok(client.includes('tx.textContent = m.text'), 'Q&A matches use textContent');
  assert.ok(client.includes('p.textContent = res.text'), 'rewritten text uses textContent');
  assert.strictEqual(/innerHTML\s*=\s*[^;]*\b(it|s|b|m|res)\.text\b/.test(client), false, 'untrusted text never goes through innerHTML');

  // Minimal app wiring: conv-ai must not be disabled when server AI is off.
  const app = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
  assert.ok(!/convAi\.disabled\s*=\s*!AI_CAP\.enabled/.test(app), 'conv-ai is not gated by server AI');
  assert.ok(/VXSmart\.openRoomSheet/.test(app), 'conv-ai opens the local sheet');
  assert.ok(/VXSmart\.onRoomActivity/.test(app), 'room activity refreshes chips');

  const feed = fs.readFileSync(path.join(PUBLIC, 'feed.js'), 'utf8');
  assert.ok(feed.includes('VXSmart.polish'), 'feed composer uses local polish');
  const docs = fs.readFileSync(path.join(PUBLIC, 'docs.js'), 'utf8');
  assert.ok(docs.includes('smart-polish') && docs.includes('smart-summary'), 'docs toolbar hooks local tools');
  assert.ok(docs.includes('smart.summarizeText(src)'), 'docs summary uses the local worker');
});

test('server serves the smart worker with JS MIME and worker-src CSP', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-smart-'));
  const dbFile = path.join(tmp, 'db.json');
  fs.writeFileSync(dbFile, JSON.stringify({ users: [], groups: [], messages: {}, sessions: {} }));
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, DATABASE_URL: '', NODE_ENV: 'development', ALLOW_DEV_OTP: '1', VX_HIDE_CODE: '0', DB_FILE: dbFile, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('server boot timeout')), 15000);
      let acc = '';
      child.stdout.on('data', (d) => {
        acc += d.toString();
        if (acc.includes('http://localhost:' + PORT)) { clearTimeout(to); resolve(); }
      });
      child.stderr.on('data', () => {});
      child.on('exit', (c) => reject(new Error('server exited early ' + c)));
      child.on('error', (e) => reject(e));
    });
    const base = 'http://127.0.0.1:' + PORT;
    const w = await fetch(base + '/smart-worker.js?v=3');
    assert.strictEqual(w.status, 200);
    assert.ok(/javascript/i.test(w.headers.get('content-type') || ''), 'worker delivered as JavaScript');
    assert.ok((await w.text()).includes('__VX_SMART_ENGINE__'));

    const page = await fetch(base + '/app');
    assert.strictEqual(page.status, 200);
    const csp = page.headers.get('content-security-policy') || '';
    assert.ok(/worker-src\s+'self'\s+blob:/.test(csp), "CSP worker-src allows 'self' blob:");
    assert.ok(/script-src\s+'self'/.test(csp), "CSP script-src stays 'self'");
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), 'no unsafe-inline scripts');
    const html = await page.text();
    assert.ok(html.includes('smart.js?v=5') && html.includes('tg/smart.css?v=3'));
  } finally {
    try { child.kill(); } catch (e) {}
  }
});
