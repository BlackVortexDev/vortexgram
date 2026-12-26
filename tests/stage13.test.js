// Stage 13 regression tests — chat list previews/spacing, folder tab badges,
// story viewer chrome, viewers sheet and on-device smart features.
// Run: node --test tests/stage13.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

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

test('stage 13 · item 3: viewer top scrim, separated caption and clearer glass reply bar', () => {
  const js = read('public/stories.js');
  const css = read('public/tg/stories.css');
  const tokens = read('public/tg/tokens.css');

  // markup: the top bar is a gradient scrim, not a .vx-sg glass band; caption
  // and reply bar no longer share the generic glass helper.
  assert.ok(js.includes('<div class="vx-story-top">') && !js.includes('vx-story-top vx-sg'), 'top bar has its own scrim, not vx-sg');
  assert.ok(js.includes('<div class="vx-story-caption hidden"') && !js.includes('vx-story-caption vx-sg'), 'caption separated from glass helper');
  assert.ok(js.includes('<form class="vx-story-reply"') && !js.includes('vx-story-reply vx-sg'), 'reply bar styled on its own');

  // CSS: token-driven gradient (no literal gradients in stories.css)
  assert.match(css, /\.vx-story-top\s*\{[^}]*min-block-size:\s*132px[^}]*background:\s*var\(--tg-story-top-scrim\)/s, 'top scrim is 132px tall and token-driven');
  assert.match(css, /\.vx-story-caption\s*\{[^}]*background:\s*var\(--tg-story-caption-bg\)/s, 'caption has its own surface');
  assert.match(css, /\.vx-story-reply\s*\{[^}]*background:\s*var\(--tg-story-reply-bg\)/s, 'reply bar has a clearer glass surface');
  assert.match(css, /\.vx-story-reply\s*\{[^}]*inset 0 0 0 1px var\(--tg-story-reply-edge\)/s, 'reply bar gets a clearer edge');

  // tokens exist for dark, day and prefers-light
  const topCount = (tokens.match(/--tg-story-top-scrim:/g) || []).length;
  const replyCount = (tokens.match(/--tg-story-reply-bg:/g) || []).length;
  assert.ok(topCount >= 3 && replyCount >= 3, 'scrim and reply tokens declared for all theme blocks');
  assert.ok(/--tg-story-top-scrim:\s*linear-gradient\(180deg/.test(tokens), 'scrim token is a vertical gradient');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'stories.css remains gradient-literal free');
});

test('stage 13 · item 4: viewers sheet merges reactions per viewer and clears the safe area', () => {
  const js = read('public/stories.js');
  const css = read('public/tg/stories.css');
  const i = js.indexOf('function buildViewersPanel');
  const j = js.indexOf('/* delete (two-step) */', i);
  const panel = js.slice(i, j);
  assert.ok(i >= 0 && j > i, 'buildViewersPanel located');
  assert.ok(panel.includes('byUser') && panel.includes('reactByUser'), 'panel merges viewers and reactors by username');
  assert.ok(panel.includes('vx-story-react-badge') && panel.includes("aria-label', 'واکنش '"), 'reaction shown as a badge on the single viewer row');
  assert.ok(!panel.includes('vx-story-viewers-sub') && !panel.includes("'واکنش‌ها'"), 'no duplicate reactions section');
  // summary counter + chips are rendered before the list
  assert.ok(panel.indexOf('vx-story-viewers-head') < panel.indexOf('vx-story-viewers-list'), 'summary header sits above the list');
  assert.ok(panel.indexOf('vx-story-viewers-reacts') < panel.indexOf('vx-story-viewers-list'), 'reaction summary chips sit above the list');
  assert.match(css, /\.vx-story-viewers\s*\{[^}]*padding:\s*10px 10px calc\(16px \+ env\(safe-area-inset-bottom, 0px\)\)/s, 'sheet keeps safe-area + 16px bottom padding');
});

test('stage 13 · item 5: on-device smart — local model, translation, unread summary and voice text', () => {
  // 1) local model asset + worker ops (loadModel / translate / transcribe)
  const modelText = read('public/models/on-device-v1.json');
  const model = JSON.parse(modelText);
  assert.strictEqual(model.name, 'vortex-ondevice-lite');
  assert.ok(modelText.length > 1000 && modelText.length < 128000, 'model is small and bundled locally');
  assert.ok(Object.keys(model.phrases['fa>en']).length >= 20 && Object.keys(model.words['en>fa']).length >= 20);

  const workerCode = read('public/smart-worker.js');
  const posted = [];
  const ctx = { self: { postMessage: (m) => posted.push(m) } };
  vm.createContext(ctx);
  vm.runInContext(workerCode, ctx);
  const call = (op, payload) => {
    posted.length = 0;
    ctx.self.onmessage({ data: Object.assign({ id: 9, op }, payload) });
    assert.strictEqual(posted.length, 1, 'worker posts exactly one reply');
    return posted[0];
  };
  const loaded = call('loadModel', { model }).result;
  assert.strictEqual(loaded.loaded, true);
  assert.strictEqual(loaded.backend, 'js');
  assert.strictEqual(loaded.neural, false);
  const fa2en = call('translate', { text: 'سلام' }).result;
  assert.strictEqual(fa2en.sourceLang, 'fa');
  assert.strictEqual(fa2en.targetLang, 'en');
  assert.ok(/hello/i.test(fa2en.text), 'fa → en translation works');
  assert.strictEqual(fa2en.engine, 'phrasebook');
  assert.strictEqual(fa2en.method, 'dictionary');
  assert.strictEqual(fa2en.generative, false);
  assert.strictEqual(fa2en.backend, 'js');
  const en2fa = call('translate', { text: 'Hello' }).result;
  assert.strictEqual(en2fa.sourceLang, 'en');
  assert.strictEqual(en2fa.targetLang, 'fa');
  assert.ok(/سلام/.test(en2fa.text), 'en → fa translation works');
  const longTr = call('translate', { text: 'فردا ساعت ۵ جلسه داریم؟' }).result;
  assert.ok(/meeting tomorrow at 5/i.test(longTr.text), 'phrase translation covers full sentences');
  const trCap = call('transcribe', { caption: 'فردا جلسه داریم', duration: 7 }).result;
  assert.strictEqual(trCap.unavailable, false);
  assert.ok(trCap.text.includes('جلسه'));
  assert.strictEqual(trCap.speechRecognition, false);
  assert.strictEqual(trCap.method, 'caption-passthrough');
  const trNone = call('transcribe', { duration: 7 }).result;
  assert.strictEqual(trNone.unavailable, true);
  assert.ok(trNone.reason.length > 0, 'missing local speech model explains itself');

  // 2) client consent / model lifecycle + UI wiring
  const client = read('public/smart.js');
  const app = read('public/app.js');
  const server = read('server.js');
  const sw = read('public/sw.js');
  const css = read('public/tg/smart.css');
  for (const needle of [
    'openConsentDialog', 'MODEL_URL', 'AbortController', 'cancelDownload', 'deleteModel',
    'ensureOnDeviceReady', 'Cache Storage', 'caches.open', 'clearModelCache', 'weakReasonText', 'ai.onDevice',
    'translateMessage', 'transcribeMessage', 'openUnreadSummary', 'renderSettingsCard',
    'نمایش متن اصلی', 'غیرفعال کردن ابزارهای متنی روی دستگاه'
  ]) {
    assert.ok(client.includes(needle), 'smart.js contains ' + needle);
  }
  assert.ok(client.includes('fetch(MODEL_URL'), 'model is fetched by the client on consent');
  assert.ok(!sw.includes('/models/on-device-v1.json'), 'service worker does not preload the model without consent');
  assert.ok(server.includes("'ai.onDevice'") && server.includes('ai: { enabled: true, onDevice: false }'), 'server stores ai.onDevice default off');
  assert.ok(app.includes('ai: { enabled: true, onDevice: false }'), 'client settings default ai.onDevice off');
  assert.ok(app.includes("setSwitchRow('ai-ondevice', 'ابزارهای متنی روی دستگاه'"), 'settings toggle present');
  assert.ok(!client.includes('requestAdapter') && !client.includes('WebAssembly') && !client.includes('navigator.gpu'), 'no false WebGPU/WASM claims in client');
  assert.strictEqual(model.runtime, 'javascript-dictionary');
  assert.strictEqual(Buffer.byteLength(modelText, 'utf8'), 9808);
  assert.ok(client.includes('MODEL_BYTES = 9808'), 'client shows the real model byte size');
  assert.ok(client.includes("MODEL_CACHE = 'vx-ondevice-model-v1'") && client.includes("MODEL_CACHE_KEY = '/models/on-device-v1.json?v=2'"), 'Cache Storage key is the real model asset');
  assert.ok(app.includes("mk('ترجمه', 'languages'") && app.includes('translateMessage(m, ctxBubble)'), 'long-press menu has ترجمه');
  assert.ok(app.includes('hint.count > 20') && app.includes("rid.startsWith('group:')") && app.includes('unread-summary-btn'), 'group unread > 20 shows summary button');
  assert.ok(app.includes('if (r.previewOnly && state.ws && state.ws.readyState === 1) return;'), 'preview-only render keeps the unread hint for full history');
  assert.ok(app.includes('openUnreadSummary(rid, { mark: hint.mark, count: hint.count })'), 'summary button wires the local summary');
  assert.ok(app.includes('voice-tr') && app.includes('transcribeMessage(m, d.closest'), 'voice note has on-device transcript action');
  assert.ok(app.includes('decorateMessageBubble(m, bubble)'), 'cached local translations restore with messages');

  // 3) CSS: token-only, touch targets, reduced motion
  for (const cls of ['.msg-local-tr', '.unread-summary-btn', '.voice-tr', '.smart-progress', '.smart-consent-actions', '.smart-settings-card']) {
    assert.ok(css.includes(cls), 'smart.css styles ' + cls);
  }
  assert.ok(css.includes('44px') && css.includes('prefers-reduced-motion: reduce'), 'touch targets and reduced motion kept');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'smart.css stays gradient-literal free');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'smart.css stays colour-literal free');
});
