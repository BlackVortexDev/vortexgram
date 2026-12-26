// Stage 14 item 1 — honest on-device smart tools.
// Run: node --test tests/stage14-smart.test.js
//
// Verifies with real inputs and validated outputs:
//   * translation (phrasebook/dictionary, both directions, honest fields);
//   * unread summary (extractive bullets/topics/actions, validated content);
//   * speech-to-text honesty (caption passthrough only, explicit unavailable);
//   * quick replies (real input → validated suggestions, own message → none);
//   * real model byte size, Cache Storage usage and absence of false
//     WebGPU/WASM/neural claims.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = 41998;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function loadWorker() {
  const code = read('public/smart-worker.js');
  const posted = [];
  const ctx = { self: { postMessage: (m) => posted.push(m) } };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const call = (op, payload) => {
    posted.length = 0;
    ctx.self.onmessage({ data: Object.assign({ id: 21, op }, payload) });
    assert.strictEqual(posted.length, 1, 'worker posts exactly one reply');
    assert.strictEqual(posted[0].id, 21);
    return posted[0];
  };
  return { call };
}

function loadModel() {
  const text = read('public/models/on-device-v1.json');
  return { text, model: JSON.parse(text) };
}

test('stage 14 · item 1: model asset real size and honest runtime labels', () => {
  const { text, model } = loadModel();
  assert.strictEqual(model.name, 'vortex-ondevice-lite');
  assert.strictEqual(model.runtime, 'javascript-dictionary');
  const bytes = Buffer.byteLength(text, 'utf8');
  assert.strictEqual(bytes, 9808, 'real UTF-8 size of the bundled phrasebook');
  const client = read('public/smart.js');
  assert.ok(client.includes('MODEL_BYTES = ' + bytes), 'client consent/progress uses the real byte size');
  assert.ok(client.includes('MODEL_URL = \'/models/on-device-v1.json?v=2\''), 'client fetches the bundled asset');
  assert.ok(client.includes('MODEL_CACHE = \'vx-ondevice-model-v1\''), 'Cache Storage name declared');
  assert.ok(client.includes('MODEL_CACHE_KEY = \'/models/on-device-v1.json?v=2\''), 'Cache Storage key is the real asset');
  assert.ok(client.includes('cache.put(key, new Response(text'), 'model is stored in Cache Storage');
  assert.ok(client.includes('cache.delete(key)'), 'model deletion clears Cache Storage');
  assert.ok(client.includes('cache.match(key)'), 'model is restored from Cache Storage');
  assert.ok(client.includes('AbortController') && client.includes('cancelDownload'), 'download can be cancelled');
  assert.ok(client.includes('smart-progress') && client.includes('aria-valuenow'), 'consent shows a progress bar');
  for (const needle of ['AbortController', 'cancelDownload', 'deleteModel', 'Cache Storage']) {
    assert.ok(client.includes(needle), 'lifecycle hook present: ' + needle);
  }
  // No false claims of neural models or GPU/WASM acceleration (comments may
  // explain that they are absent; runtime code must not reference them).
  const clientCode = client.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  for (const banned of ['navigator.gpu', 'requestAdapter', 'WebAssembly', 'GPUDevice', 'GPUBuffer']) {
    assert.strictEqual(clientCode.includes(banned), false, 'smart.js does not use ' + banned);
  }
  assert.strictEqual(/WASM/.test(clientCode), false, 'smart.js runtime code does not reference WASM');
  assert.ok(client.includes('بدون مدل عصبی'), 'UI clearly states there is no neural model');
  assert.ok(client.includes('غیرفعال کردن ابزارهای متنی روی دستگاه'), 'settings offers a disable action');
  const app = read('public/app.js');
  assert.ok(app.includes('ابزارهای متنی روی دستگاه'), 'settings section uses honest wording');
  assert.ok(!app.includes('هوش مصنوعی روی دستگاه'), 'no stale neural AI label in settings');
});

test('stage 14 · item 1: translation with real inputs is dictionary-based and honest', () => {
  const { model } = loadModel();
  const { call } = loadWorker();
  const loaded = call('loadModel', { model });
  assert.strictEqual(loaded.ok, true);
  assert.strictEqual(loaded.result.loaded, true);
  assert.strictEqual(loaded.result.backend, 'js');
  assert.strictEqual(loaded.result.kind, 'phrasebook');
  assert.strictEqual(loaded.result.neural, false);

  const fa2en = call('translate', { text: 'فردا ساعت ۵ جلسه داریم؟' }).result;
  assert.strictEqual(fa2en.sourceLang, 'fa');
  assert.strictEqual(fa2en.targetLang, 'en');
  assert.match(fa2en.text, /meeting tomorrow at 5\?/i);
  assert.strictEqual(fa2en.engine, 'phrasebook');
  assert.strictEqual(fa2en.method, 'dictionary');
  assert.strictEqual(fa2en.generative, false);
  assert.strictEqual(fa2en.backend, 'js');

  const en2fa = call('translate', { text: 'Good morning' }).result;
  assert.strictEqual(en2fa.sourceLang, 'en');
  assert.strictEqual(en2fa.targetLang, 'fa');
  assert.strictEqual(en2fa.text, 'صبح بخیر');
  assert.strictEqual(en2fa.generative, false);

  const word = call('translate', { text: 'گزارش' }).result;
  assert.strictEqual(word.text.toLowerCase(), 'report');
  assert.ok(word.translated >= 1);

  const empty = call('translate', { text: '   ' }).result;
  assert.strictEqual(empty.text, '');
  assert.strictEqual(empty.changed, false);
});

test('stage 14 · item 1: unread summary extracts real bullets, topics and actions', () => {
  const { call } = loadWorker();
  const messages = [
    { id: 'm1', name: 'سارا', mine: false, time: 1, text: 'سلام! فردا ساعت ۵ جلسه داریم و گزارش را باید بیاورید.' },
    { id: 'm2', name: 'علی', mine: true, time: 2, text: 'سلام سارا، من فایل گزارش را تا فردا صبح می‌فرستم.' },
    { id: 'm3', name: 'سارا', mine: false, time: 3, text: 'لطفاً فایل گزارش را قبل از جلسه بررسی کن و نتیجه را بفرست.' },
    { id: 'm4', name: 'علی', mine: true, time: 4, text: 'حتماً، الان چک می‌کنم و نتیجه را می‌فرستم.' },
  ];
  const res = call('summarize', { messages }).result;
  assert.strictEqual(res.empty, false);
  assert.ok(res.bullets.length >= 1 && res.bullets.length <= 4);
  for (const b of res.bullets) {
    assert.strictEqual(typeof b.text, 'string');
    assert.ok(b.text.length > 8);
    assert.ok(b.text.length <= 201);
  }
  assert.ok(res.bullets.some((b) => /جلسه|گزارش/.test(b.text)), 'summary keeps key content from the chat');
  assert.ok(res.topics.includes('جلسه') || res.topics.includes('گزارش'), 'topics come from real words');
  assert.ok(res.actions.some((a) => /جلسه|گزارش|بررسی|بفرست/.test(a.text)), 'action items detected');
  assert.ok(res.participants.some((p) => p.name === 'سارا' && p.count >= 2));
  assert.ok(res.participants.some((p) => p.name === 'علی' && p.count >= 2));
  assert.strictEqual(res.engine, 'extractive-heuristic');
  assert.strictEqual(res.generative, false);
  assert.strictEqual(res.backend, 'js');
});

test('stage 14 · item 1: speech-to-text is absent, caption passthrough says so', () => {
  const { call } = loadWorker();
  const none = call('transcribe', { duration: 7 }).result;
  assert.strictEqual(none.unavailable, true);
  assert.strictEqual(none.text, '');
  assert.strictEqual(none.speechRecognition, false);
  assert.strictEqual(none.engine, 'none');
  assert.ok(/وجود ندارد|تشخیص گفتار|مدل گفتار/.test(none.reason), 'unavailable reason is honest');

  const cap = call('transcribe', { caption: 'فردا جلسه داریم', duration: 7 }).result;
  assert.strictEqual(cap.unavailable, false);
  assert.strictEqual(cap.text, 'فردا جلسه داریم');
  assert.strictEqual(cap.source, 'caption');
  assert.strictEqual(cap.speechRecognition, false);
  assert.strictEqual(cap.method, 'caption-passthrough');

  const tr = call('transcribe', { transcript: 'Hello team', duration: 3 }).result;
  assert.strictEqual(tr.text, 'Hello team');
  assert.strictEqual(tr.source, 'transcript');

  const client = read('public/smart.js');
  assert.ok(client.includes('بدون تشخیص گفتار'), 'client transcript UI is honestly labelled');
});

test('stage 14 · item 1: quick replies for a real message are valid and context-aware', () => {
  const { call } = loadWorker();
  const res = call('suggest', {
    messages: [{ id: 'q1', mine: false, name: 'سارا', text: 'فردا ساعت ۵ جلسه داریم؟' }],
  }).result;
  assert.strictEqual(res.intent, 'meeting');
  assert.ok(res.suggestions.length >= 2 && res.suggestions.length <= 3);
  assert.ok(res.suggestions.every((s) => typeof s.text === 'string' && s.text.trim().length > 0));
  assert.ok(res.suggestions.some((s) => s.text.includes('فردا')), 'reply reuses the extracted day');
  assert.ok(res.suggestions.some((s) => s.text.includes('۵')), 'reply reuses the extracted clock');
  assert.strictEqual(res.generative, false);
  assert.strictEqual(res.backend, 'js');

  const own = call('suggest', { messages: [{ id: 'q2', mine: true, text: 'فردا ساعت ۵ جلسه داریم؟' }] }).result;
  assert.strictEqual(own.suggestions.length, 0, 'no quick replies for own message');
  const empty = call('suggest', { messages: [] }).result;
  assert.strictEqual(empty.suggestions.length, 0);
});

test('stage 14 · item 1: server serves the real model asset with its exact byte length', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s14-smart-'));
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
    const res = await fetch('http://127.0.0.1:' + PORT + '/models/on-device-v1.json?v=2');
    assert.strictEqual(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.strictEqual(buf.length, 9808, 'served bytes match the real model size');
    const parsed = JSON.parse(buf.toString('utf8'));
    assert.strictEqual(parsed.runtime, 'javascript-dictionary');
    const page = await fetch('http://127.0.0.1:' + PORT + '/app');
    const html = await page.text();
    assert.ok(html.includes('smart.js?v=3'), 'index serves the bumped smart.js');
  } finally {
    try { child.kill(); } catch (e) {}
  }
});
