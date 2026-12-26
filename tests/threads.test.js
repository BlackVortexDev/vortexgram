// Threaded replies + live reactions (stage 7) API + WS regression tests.
// Run: node --test tests/threads.test.js
// Covers auth/access on /api/thread, server-derived threadRootId (direct and
// nested replies), cross-room reply injection rejection, thread-updated WS
// summaries, hiddenFor filtering, delete updates, thread typing passthrough,
// reaction broadcast and client/version wiring (CSP untouched).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 41986;

function seedDb(dir) {
  const users = [
    { username: 'alice', displayName: 'Alice', banned: false, contacts: ['bob', 'carol'] },
    { username: 'bob', displayName: 'Bob', banned: false, contacts: ['alice'] },
    { username: 'carol', displayName: 'Carol', banned: false, contacts: ['alice'] },
  ];
  const now = Date.now();
  const db = {
    users,
    groups: [],
    messages: {},
    stories: [],
    feedPosts: [],
    sessions: {
      tokenAlice: { username: 'alice', exp: now + 3600000 },
      tokenBob: { username: 'bob', exp: now + 3600000 },
      tokenCarol: { username: 'carol', exp: now + 3600000 },
    },
  };
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, JSON.stringify(db));
  return file;
}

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
    child.on('error', (e) => reject(e));
  });
}

function wsConnect(port, token) {
  const WS = require('ws');
  return new Promise((resolve, reject) => {
    const ws = new WS('ws://127.0.0.1:' + port, { origin: 'http://127.0.0.1:' + port });
    const inbox = [];
    const waiters = [];
    const to = setTimeout(() => reject(new Error('ws auth timeout')), 8000);
    ws.addEventListener('message', (ev) => {
      let d; try { d = JSON.parse(ev.data); } catch { return; }
      if (d.type === 'ready') {
        clearTimeout(to);
        resolve({
          ws, inbox,
          wait: (pred, ms) => waitFor(inbox, waiters, pred, ms || 4000),
          send: (o) => ws.send(JSON.stringify(o)),
        });
        return;
      }
      if (d.type === 'auth-failed') { clearTimeout(to); reject(new Error('ws auth failed')); return; }
      const wi = waiters.findIndex((w) => w.pred(d));
      if (wi >= 0) {
        const w = waiters.splice(wi, 1)[0];
        clearTimeout(w.timer);
        w.resolve(d);
      } else inbox.push(d);
    });
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.addEventListener('error', () => { clearTimeout(to); reject(new Error('ws error')); });
  });
}

function waitFor(inbox, waiters, pred, ms) {
  const idx = inbox.findIndex(pred);
  if (idx >= 0) return Promise.resolve(inbox.splice(idx, 1)[0]);
  return new Promise((resolve) => {
    const w = { pred, resolve };
    w.timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); resolve(null); }, ms);
    waiters.push(w);
  });
}

test('threads API + WS: replies, root derivation, injection, hiddenFor, delete, typing, reactions', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-threads-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  const sockets = [];
  try {
    await waitForBanner(child, PORT);
    const base = 'http://127.0.0.1:' + PORT;
    const call = async (token, method, p, body) => {
      const headers = {};
      if (token) headers.Authorization = 'Bearer ' + token;
      let payload;
      if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const r = await fetch(base + p, { method, headers, body: payload });
      const d = await r.json().catch(() => ({}));
      return { status: r.status, d };
    };

    const alice = await wsConnect(PORT, 'tokenAlice'); sockets.push(alice);
    const bob = await wsConnect(PORT, 'tokenBob'); sockets.push(bob);
    const carol = await wsConnect(PORT, 'tokenCarol'); sockets.push(carol);

    const dm = 'dm:alice|bob';
    const otherDm = 'dm:alice|carol';

    // 0) a message in another room to try cross-room reply injection
    alice.send({ type: 'message', roomId: otherDm, kind: 'text', content: 'carol secret' });
    const otherMsg = await alice.wait((d) => d.type === 'message' && d.message && d.message.roomId === otherDm && d.message.content === 'carol secret');
    assert.ok(otherMsg, 'other-room message broadcast');

    // 1) root message in the DM
    alice.send({ type: 'message', roomId: dm, kind: 'text', content: 'root question' });
    const rootEvt = await bob.wait((d) => d.type === 'message' && d.message && d.message.roomId === dm && d.message.content === 'root question');
    assert.ok(rootEvt, 'root delivered to bob');
    const rootId = rootEvt.message.id;
    assert.strictEqual(rootEvt.message.threadRootId, undefined, 'root has no threadRootId');
    assert.strictEqual(rootEvt.message.replyTo, undefined);

    // 2) direct reply → threadRootId === root id; thread-updated broadcast
    bob.send({ type: 'message', roomId: dm, kind: 'text', content: 'first reply', replyTo: { id: rootId, name: 'alice', snippet: 'root question' } });
    const r1Evt = await alice.wait((d) => d.type === 'message' && d.message && d.message.roomId === dm && d.message.content === 'first reply');
    assert.ok(r1Evt, 'direct reply delivered');
    const r1Id = r1Evt.message.id;
    assert.strictEqual(r1Evt.message.replyTo.id, rootId);
    assert.strictEqual(r1Evt.message.threadRootId, rootId, 'server derives threadRootId for direct reply');
    const tu1 = await alice.wait((d) => d.type === 'thread-updated' && d.roomId === dm && d.rootId === rootId && d.count === 1);
    assert.ok(tu1, 'thread-updated count=1');
    assert.strictEqual(tu1.participants, 1);
    assert.strictEqual(tu1.lastReplyFrom, 'bob');
    assert.strictEqual(tu1.lastReplyName, 'Bob');

    // 3) reply to a reply → inherits the same root
    alice.send({ type: 'message', roomId: dm, kind: 'text', content: 'nested reply', replyTo: { id: r1Id, name: 'bob', snippet: 'first reply' } });
    const r2Evt = await bob.wait((d) => d.type === 'message' && d.message && d.message.roomId === dm && d.message.content === 'nested reply');
    assert.ok(r2Evt, 'nested reply delivered');
    const r2Id = r2Evt.message.id;
    assert.strictEqual(r2Evt.message.threadRootId, rootId, 'nested reply inherits root');
    const tu2 = await bob.wait((d) => d.type === 'thread-updated' && d.roomId === dm && d.rootId === rootId && d.count === 2);
    assert.ok(tu2, 'thread-updated count=2');
    assert.strictEqual(tu2.participants, 2);

    // 4) cross-room reply injection & client-supplied fake threadRootId are ignored
    bob.send({ type: 'message', roomId: dm, kind: 'text', content: 'injected reply', replyTo: { id: otherMsg.message.id, name: 'mallory', snippet: 'secret' }, threadRootId: rootId });
    const inj = await alice.wait((d) => d.type === 'message' && d.message && d.message.roomId === dm && d.message.content === 'injected reply');
    assert.ok(inj, 'injected message stored without reply');
    assert.strictEqual(inj.message.replyTo, undefined, 'reply to other-room message dropped');
    assert.strictEqual(inj.message.threadRootId, undefined, 'client threadRootId not trusted');

    // 5) another direct reply, then GET /api/thread
    alice.send({ type: 'message', roomId: dm, kind: 'text', content: 'third reply', replyTo: { id: rootId, name: 'alice', snippet: 'root question' } });
    const r3Evt = await bob.wait((d) => d.type === 'message' && d.message && d.message.roomId === dm && d.message.content === 'third reply');
    assert.ok(r3Evt, 'third reply delivered');
    const r3Id = r3Evt.message.id;
    await bob.wait((d) => d.type === 'thread-updated' && d.roomId === dm && d.rootId === rootId && d.count === 3);

    assert.strictEqual((await call(null, 'GET', '/api/thread/' + rootId + '?roomId=' + encodeURIComponent(dm))).status, 401, 'auth required');
    assert.strictEqual((await call('tokenCarol', 'GET', '/api/thread/' + rootId + '?roomId=' + encodeURIComponent(dm))).status, 403, 'non-member denied');
    assert.strictEqual((await call('tokenBob', 'GET', '/api/thread/nope?roomId=' + encodeURIComponent(dm))).status, 404, 'unknown message 404');
    assert.strictEqual((await call('tokenBob', 'GET', '/api/thread/' + rootId + '?roomId=' + encodeURIComponent(otherDm))).status, 403, 'bob denied in other room');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/thread/' + rootId + '?roomId=' + encodeURIComponent(otherDm))).status, 404, 'root not in room 404');

    let r = await call('tokenBob', 'GET', '/api/thread/' + rootId + '?roomId=' + encodeURIComponent(dm));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.rootId, rootId);
    assert.strictEqual(r.d.root.id, rootId);
    assert.deepStrictEqual(r.d.replies.map((x) => x.id), [r1Id, r2Id, r3Id], 'all replies in order, injected excluded');
    assert.ok(r.d.replies.every((x) => x.hiddenFor === undefined), 'hiddenFor stripped');
    assert.strictEqual(r.d.count, 3);

    // nested reply id resolves to the top-level root
    r = await call('tokenBob', 'GET', '/api/thread/' + r1Id + '?roomId=' + encodeURIComponent(dm));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.rootId, rootId, 'asking for a reply resolves the root');
    assert.strictEqual(r.d.replies.length, 3);

    // 6) hiddenFor filtering ("delete for me")
    bob.send({ type: 'delete-message', roomId: dm, id: r1Id, forEveryone: false });
    await bob.wait((d) => d.type === 'message-deleted' && d.id === r1Id);
    const bobView = await call('tokenBob', 'GET', '/api/thread/' + rootId + '?roomId=' + encodeURIComponent(dm));
    assert.strictEqual(bobView.d.replies.length, 2, 'hidden reply omitted for bob');
    assert.ok(!bobView.d.replies.some((x) => x.id === r1Id));
    const aliceView = await call('tokenAlice', 'GET', '/api/thread/' + rootId + '?roomId=' + encodeURIComponent(dm));
    assert.strictEqual(aliceView.d.replies.length, 3, 'hidden-for-bob reply still visible to alice');

    // 7) global delete of a reply → thread-updated with lower count
    alice.send({ type: 'delete-message', roomId: dm, id: r2Id, forEveryone: true });
    const tuDel = await bob.wait((d) => d.type === 'thread-updated' && d.roomId === dm && d.rootId === rootId && d.count === 2);
    assert.ok(tuDel, 'thread-updated after reply delete');
    const afterDel = await call('tokenBob', 'GET', '/api/thread/' + rootId + '?roomId=' + encodeURIComponent(dm));
    assert.strictEqual(afterDel.d.replies.length, 1);
    assert.strictEqual(afterDel.d.replies[0].id, r3Id);

    // 8) thread typing passthrough (and fake root stripped)
    alice.send({ type: 'typing', roomId: dm, threadRootId: rootId, on: true });
    const typ = await bob.wait((d) => d.type === 'typing' && d.roomId === dm && d.threadRootId === rootId && d.username === 'alice');
    assert.ok(typ, 'typing carries valid threadRootId');
    assert.strictEqual(typ.on, true);
    alice.send({ type: 'typing', roomId: dm, threadRootId: 'fake-root-id', on: true });
    const typFake = await bob.wait((d) => d.type === 'typing' && d.roomId === dm && d.username === 'alice' && d.threadRootId === undefined);
    assert.ok(typFake, 'fake threadRootId dropped from typing');

    // 9) live reactions still broadcast message-updated to peers
    r = await call('tokenBob', 'POST', '/api/reactions', { roomId: dm, msgId: r3Id, emoji: '🔥' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.d.reactions['🔥'], ['bob']);
    const upd = await alice.wait((d) => d.type === 'message-updated' && d.roomId === dm && d.id === r3Id);
    assert.ok(upd, 'reaction broadcast message-updated');
    assert.deepStrictEqual(upd.message.reactions['🔥'], ['bob']);
  } finally {
    for (const s of sockets) { try { s.ws.close(); } catch (e) {} }
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('threads client wiring, version sync, privacy surface and CSP', async () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const threads = read('public/threads.js');
  const app = read('public/app.js');
  const css = read('public/tg/threads.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');

  // client module surface
  assert.ok(threads.includes('window.VXThreads'), 'VXThreads exported');
  for (const fn of ['function openThread', 'function closeThread', 'function onMessage(', 'function onMessageUpdated', 'function onThreadUpdated', 'function onTyping', 'function onReactionsChanged', 'function debugState']) {
    assert.ok(threads.includes(fn), 'missing ' + fn);
  }
  assert.ok(threads.includes("apiCall('/api/thread/'"), 'loads thread via API');
  assert.ok(threads.includes("type: 'message'") && threads.includes('replyTo:') && threads.includes('kind: \'text\''), 'sends replies over WS');
  assert.ok(threads.includes('VX_FULL_OVERLAYS') && threads.includes("sel: '.vx-thread-panel'"), 'back button overlay registered');
  assert.ok(threads.includes("e.key === 'Escape'") && threads.includes("e.key === 'Tab'"), 'escape + focus trap');
  assert.ok(threads.includes('prefers-reduced-motion: reduce') || threads.includes('prefers-reduced-motion'), 'reduced motion respected');
  assert.ok(threads.includes('navigator.vibrate'), 'haptic feedback');
  // dynamic text never via innerHTML (only the static icn() icon helper does)
  assert.ok(!/innerHTML\s*=\s*(m|root|text|d|r|reply|item)/i.test(threads), 'untrusted text not via innerHTML');
  assert.ok(threads.includes('textContent'), 'uses textContent');
  assert.ok(threads.includes('encodeURIComponent(rootId)') && threads.includes('encodeURIComponent(rid)'), 'URL params encoded');

  // app wiring
  assert.ok(app.includes('window.VXThreads.open(state.room, id, ev.currentTarget'), 'reply badge opens thread with opener');
  assert.ok(app.includes('data-a="thread"'), 'message action rail has thread button');
  assert.ok(threads.includes('function isFocusableVisible') && threads.includes('function restoreFocus'), 'focus restoration fallback');
  assert.ok(app.includes("case 'thread-updated'"), 'WS thread-updated handled');
  assert.ok(app.includes('VXThreads.onMessage(d.message)'), 'WS message forwarded');
  assert.ok(app.includes('VXThreads.onMessageUpdated(d)'), 'WS message-updated forwarded');
  assert.ok(app.includes('VXThreads.onMessageEdited(d)'), 'WS message-edited forwarded');
  assert.ok(app.includes('VXThreads.onMessageDeleted(d)'), 'WS message-deleted forwarded');
  assert.ok(app.includes('VXThreads.onTyping(d)'), 'WS typing forwarded');
  assert.ok(app.includes('VXThreads.onReactionsChanged'), 'live reaction diff hook');
  assert.ok(app.includes('VXThreads.init()'), 'init hook in ws ready');
  assert.ok(app.includes('VXThreads.onRoomChange(rid)'), 'room change hook');
  assert.ok(app.includes("mk('پاسخ در رشته'"), 'context menu entry');

  // server surface
  const server = read('server.js');
  assert.ok(server.includes("app.get('/api/thread/:msgId', auth"), 'thread endpoint auth');
  assert.ok(server.includes('threadRootOf') && server.includes('threadSummaryFor'), 'root derivation + summary');
  assert.ok(server.includes("type: 'thread-updated'"), 'thread-updated emitted');
  assert.ok(server.includes('threadRootId') && server.includes('typThread'), 'server derives thread root and validates typing root');

  // css constraints
  assert.ok(css.includes('.vx-thread-panel') && css.includes('.vx-live-pill'), 'styles present');
  assert.ok(css.includes('min-block-size: 44px') || css.includes('inline-size: 44px'), '44px targets');
  assert.ok(css.includes('prefers-reduced-motion: reduce'), 'reduced motion in CSS');
  assert.ok(!/linear-gradient|radial-gradient/.test(css), 'no gradients in threads.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in threads.css');

  // version sync
  assert.ok(html.includes('tg/threads.css?v=2'), 'index links threads.css');
  assert.ok(html.includes('threads.js?v=2'), 'index loads threads.js');
  const appNum = Number((html.match(/app\.js\?v=(\d+)/) || [])[1] || 0);
  assert.ok(appNum >= 326, 'app.js bumped to at least 326');
  const cacheN = Number((sw.match(/vortex-v(\d+)/) || [])[1] || 0);
  assert.ok(cacheN >= 489, 'SW cache bumped to at least 489');
  for (const entry of ['/tg/threads.css?v=2', '/threads.js?v=2', '/app.js?v=' + appNum]) {
    assert.ok(sw.includes(entry), 'SHELL includes ' + entry);
  }

  // served page CSP untouched
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-threads-csp-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT + 1) });
  try {
    await waitForBanner(child, PORT + 1);
    const r = await fetch('http://127.0.0.1:' + (PORT + 1) + '/app');
    const csp = r.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("script-src 'self'"), 'script-src self kept');
    assert.ok(!csp.includes("script-src 'self' 'unsafe-inline'"), 'no unsafe-inline added');
    assert.ok(csp.includes("worker-src 'self' blob:"), 'worker-src kept');
    const body = await r.text();
    assert.ok(body.includes('threads.js?v=2') && body.includes('tg/threads.css?v=2'), 'served app references threads assets');
    const js = await fetch('http://127.0.0.1:' + (PORT + 1) + '/threads.js?v=2', { headers: { 'Sec-Fetch-Dest': 'script' } });
    assert.strictEqual(js.status, 200);
    assert.ok((js.headers.get('content-type') || '').includes('javascript'), 'threads.js served as JS');
    const cssRes = await fetch('http://127.0.0.1:' + (PORT + 1) + '/tg/threads.css?v=2');
    assert.strictEqual(cssRes.status, 200);
    assert.ok((cssRes.headers.get('content-type') || '').includes('text/css'), 'threads.css served as CSS');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});
