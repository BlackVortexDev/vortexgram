// Call media (stage 4) API + WS regression tests — spawned server.
// Run: node --test tests/call-media.test.js
// Covers auth, VIP gating (PREMIUM_FOR_ALL=false), upload ownership/licence
// confirmation, MIME/magic validation, list/delete ownership, state visibility
// and WS call:media relay (all / selected / self, play / pause / seek / stop).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 41994;

function seedDb(dir) {
  const users = [
    { username: 'alice', displayName: 'Alice', isPremium: true, banned: false },
    { username: 'bob', displayName: 'Bob', isPremium: false, banned: false },
    { username: 'carol', displayName: 'Carol', isPremium: true, banned: false },
  ];
  const db = {
    users,
    groups: [],
    messages: {},
    callMedia: [],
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
    env: { ...process.env, DATABASE_URL: '', NODE_ENV: 'development', ALLOW_DEV_OTP: '1', VX_HIDE_CODE: '0', PREMIUM_FOR_ALL: 'false', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function waitForBanner(child, port) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server boot timeout')), 15000);
    let acc = '';
    child.stdout.on('data', (d) => {
      acc += d.toString();
      if (acc.includes('vx-or-test') || acc.includes('vortexgram on http://localhost:' + port) || acc.includes('http://localhost:' + port)) { clearTimeout(to); resolve(); }
    });
    child.stderr.on('data', () => {});
    child.on('exit', (c) => reject(new Error('server exited early ' + c)));
    child.on('error', (e) => reject(e));
  });
}

function makeWav(seconds) {
  const rate = 8000;
  const samples = Math.floor(rate * (seconds || 1));
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000);
    buf.writeInt16LE(v, 44 + i * 2);
  }
  return buf;
}

function makeMp4Fake() {
  const buf = Buffer.alloc(64);
  buf[3] = 0x18;
  buf.write('ftypisom', 4, 'ascii');
  return buf;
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
      if (d.type === 'ready') { clearTimeout(to); resolve({ ws, inbox, wait: (pred, ms) => waitFor(inbox, waiters, pred, ms || 4000), send: (o) => ws.send(JSON.stringify(o)) }); return; }
      if (d.type === 'auth-failed') { clearTimeout(to); reject(new Error('ws auth failed')); return; }
      const wi = waiters.findIndex((w) => w.pred(d));
      if (wi >= 0) {
        const w = waiters.splice(wi, 1)[0];
        clearTimeout(w.timer);
        w.resolve(d);
      } else {
        inbox.push(d);
      }
    });
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.addEventListener('error', (e) => { clearTimeout(to); reject(new Error('ws error')); });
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

test('call-media API + WS: VIP gate, licence confirmation, relay, audience', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-callmedia-'));
  const dbFile = seedDb(tmp);
  // Use a dedicated upload dir under the temp folder? UPLOAD_DIR is fixed to public/uploads; clean up our created files at the end by DELETE.
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  const createdUrls = [];
  let aliceWs = null, carolWs = null;
  try {
    await waitForBanner(child, PORT);
    const base = 'http://127.0.0.1:' + PORT;
    const call = async (token, method, p, body) => {
      const headers = {};
      if (token) headers.Authorization = 'Bearer ' + token;
      let payload;
      if (body instanceof FormData) payload = body;
      else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const r = await fetch(base + p, { method, headers, body: payload });
      const d = await r.json().catch(() => ({}));
      return { status: r.status, d };
    };
    const upload = (token, buf, name, type, fields) => {
      const fd = new FormData();
      fd.append('file', new Blob([buf], { type }), name);
      for (const [k, v] of Object.entries(fields || {})) fd.append(k, v);
      return call(token, 'POST', '/api/call-media', fd);
    };

    // 1) auth required
    assert.strictEqual((await call(null, 'GET', '/api/call-media')).status, 401, 'GET requires auth');
    assert.strictEqual((await call(null, 'GET', '/api/call-media/state?room=dm:alice|bob')).status, 401, 'state requires auth');
    assert.strictEqual((await call(null, 'DELETE', '/api/call-media/x')).status, 401, 'DELETE requires auth');

    // 2) VIP gating: alice premium, bob free
    let r = await call('tokenAlice', 'GET', '/api/call-media');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.vip, true, 'alice is VIP');
    assert.deepStrictEqual(r.d.items, []);
    assert.strictEqual(r.d.maxItems > 0, true);
    assert.strictEqual(r.d.licenses.length, 2);
    r = await call('tokenBob', 'GET', '/api/call-media');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.vip, false, 'bob is not VIP');
    assert.deepStrictEqual(r.d.items, [], 'non-VIP library hidden/empty');

    // 3) upload validation
    r = await upload('tokenAlice', makeWav(0.2), 'tone.wav', 'audio/wav', { title: 'Tone', license: 'own' });
    assert.strictEqual(r.status, 400, 'missing licence confirmation rejected');
    r = await upload('tokenAlice', Buffer.from('plain text'), 'a.txt', 'text/plain', { licenseConfirm: '1' });
    assert.strictEqual(r.status, 400, 'non media mime rejected');
    r = await upload('tokenAlice', Buffer.from('not a wav file at all'), 'bad.wav', 'audio/wav', { licenseConfirm: '1' });
    assert.strictEqual(r.status, 400, 'magic bytes mismatch rejected');
    r = await upload('tokenAlice', makeWav(0.2), 'tone.wav', 'audio/wav', { licenseConfirm: '1', license: 'stolen' });
    assert.strictEqual(r.status, 400, 'invalid licence kind rejected');
    r = await upload('tokenBob', makeWav(0.2), 'tone.wav', 'audio/wav', { licenseConfirm: '1' });
    assert.strictEqual(r.status, 403, 'non-VIP upload forbidden');

    // 4) valid uploads (audio + video)
    const wav = makeWav(1.2);
    r = await upload('tokenAlice', wav, 'tone.wav', 'audio/wav', { title: 'آهنگ تست', license: 'own', licenseConfirm: '1' });
    assert.strictEqual(r.status, 200, 'valid audio upload accepted');
    assert.strictEqual(r.d.item.kind, 'audio');
    assert.strictEqual(r.d.item.license, 'own');
    assert.strictEqual(r.d.item.title, 'آهنگ تست');
    assert.ok(/^\/uploads\/|^https?:\/\//.test(r.d.item.url));
    const audioItem = r.d.item;
    createdUrls.push(audioItem.url);

    r = await upload('tokenAlice', makeMp4Fake(), 'clip.mp4', 'video/mp4', { title: 'کلیپ تست', license: 'licensed', licenseConfirm: '1' });
    assert.strictEqual(r.status, 200, 'valid video upload accepted');
    assert.strictEqual(r.d.item.kind, 'video');
    assert.strictEqual(r.d.item.license, 'licensed');
    const videoItem = r.d.item;
    createdUrls.push(videoItem.url);

    r = await call('tokenAlice', 'GET', '/api/call-media');
    assert.strictEqual(r.d.items.length, 2, 'library lists own uploads');
    assert.ok(r.d.items.every((x) => x.owner === 'alice'));
    r = await call('tokenCarol', 'GET', '/api/call-media');
    assert.deepStrictEqual(r.d.items, [], 'carol does not see alice items');

    // 5) state + canAccess
    r = await call('tokenBob', 'GET', '/api/call-media/state?room=' + encodeURIComponent('dm:alice|carol'));
    assert.strictEqual(r.status, 403, 'non-participant cannot read call state');
    r = await call('tokenAlice', 'GET', '/api/call-media/state?room=' + encodeURIComponent('dm:alice|bob'));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.vip, true);
    assert.strictEqual(r.d.state, null);
    assert.strictEqual(r.d.participants.some((p) => p.username === 'bob'), true, 'participants include peer');

    // 6) WS relay
    aliceWs = await wsConnect(PORT, 'tokenAlice');
    carolWs = await wsConnect(PORT, 'tokenCarol');
    const roomAC = 'dm:alice|carol';

    // sync returns null initially
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'sync' });
    let ev = await aliceWs.wait((d) => d.type === 'call:media' && d.action === 'sync');
    assert.ok(ev, 'sync reply received');
    assert.strictEqual(ev.state, null);

    // load by non-participant room -> error
    aliceWs.send({ type: 'call:media', room: 'dm:bob|carol', action: 'load', itemId: audioItem.id, playing: true, audience: 'all' });
    ev = await aliceWs.wait((d) => d.type === 'call:media-error' && /دسترسی/.test(d.error || ''));
    assert.ok(ev, 'room access error relayed');

    // load with audience 'all' -> carol receives state
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'load', itemId: audioItem.id, playing: true, position: 0, audience: 'all' });
    ev = await carolWs.wait((d) => d.type === 'call:media' && d.action === 'load' && d.from === 'alice');
    assert.ok(ev, 'carol receives load broadcast');
    assert.strictEqual(ev.state.itemId, audioItem.id);
    assert.strictEqual(ev.state.item.owner, 'alice');
    assert.strictEqual(ev.state.playing, true);
    assert.strictEqual(ev.state.audience, 'all');

    // state endpoint visible to carol
    r = await call('tokenCarol', 'GET', '/api/call-media/state?room=' + encodeURIComponent(roomAC));
    assert.ok(r.d.state && r.d.state.itemId === audioItem.id, 'state visible to audience');

    // pause / seek relay
    await new Promise((res) => setTimeout(res, 30));
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'pause' });
    ev = await carolWs.wait((d) => d.type === 'call:media' && d.action === 'pause');
    assert.ok(ev, 'carol receives pause');
    assert.strictEqual(ev.state.playing, false);
    assert.ok(ev.state.position >= 0);
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'seek', position: 0.5 });
    ev = await carolWs.wait((d) => d.type === 'call:media' && d.action === 'seek');
    assert.ok(ev && Math.abs(ev.state.position - 0.5) < 0.001, 'seek position relayed');

    // carol cannot control alice's playback
    carolWs.send({ type: 'call:media', room: roomAC, action: 'pause' });
    ev = await carolWs.wait((d) => d.type === 'call:media-error' && /صاحب فایل/.test(d.error || ''));
    assert.ok(ev, 'listener cannot control playback');

    // alice cannot play carol's/non-owned item (none) or bogus item
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'load', itemId: 'does-not-exist', audience: 'all' });
    ev = await aliceWs.wait((d) => d.type === 'call:media-error');
    assert.ok(ev, 'unknown item rejected');

    // audience 'self': carol gets stop, state hidden
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'audience', audience: 'self' });
    ev = await carolWs.wait((d) => d.type === 'call:media' && d.action === 'stop');
    assert.ok(ev, 'carol gets stop when audience switches to self');
    r = await call('tokenCarol', 'GET', '/api/call-media/state?room=' + encodeURIComponent(roomAC));
    assert.strictEqual(r.d.state, null, 'self audience state hidden from peer');
    r = await call('tokenAlice', 'GET', '/api/call-media/state?room=' + encodeURIComponent(roomAC));
    assert.ok(r.d.state && r.d.state.audience === 'self', 'owner still sees own state');
    // play/pause while audience=self produces no relay to carol
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'pause' });
    const noEv = await carolWs.wait((d) => d.type === 'call:media' && d.action === 'pause', 300);
    assert.strictEqual(noEv, null, 'no relay while audience=self');

    // audience 'selected' validation
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'audience', audience: 'selected', audienceUsers: [] });
    ev = await aliceWs.wait((d) => d.type === 'call:media-error' && /مخاطب/.test(d.error || ''));
    assert.ok(ev, 'empty selected audience rejected');

    // audience selected with carol -> carol receives audience update, state visible
    aliceWs.send({ type: 'call:media', room: roomAC, action: 'audience', audience: 'selected', audienceUsers: ['carol', 'bob'] });
    ev = await carolWs.wait((d) => d.type === 'call:media' && d.action === 'audience');
    assert.ok(ev, 'selected audience broadcast');
    assert.deepStrictEqual(ev.state.audienceUsers, ['carol'], 'only room members kept');
    r = await call('tokenCarol', 'GET', '/api/call-media/state?room=' + encodeURIComponent(roomAC));
    assert.ok(r.d.state && r.d.state.audience === 'selected', 'selected audience visible to picked user');

    // selected audience not including a third listener -> hidden (test with bob? bob is in dm:alice|bob; use new room)
    const roomAB = 'dm:alice|bob';
    const bobWs = await wsConnect(PORT, 'tokenBob');
    // bob is non-VIP: cannot control media
    bobWs.send({ type: 'call:media', room: roomAB, action: 'load', itemId: audioItem.id, audience: 'all' });
    ev = await bobWs.wait((d) => d.type === 'call:media-error' && /VIP/.test(d.error || ''));
    assert.ok(ev, 'non-VIP WS actions rejected');
    // alice picks only carol; bob in dm:alice|bob? carol not in that room, so use roomAC with a selected carol and check carol; already done
    bobWs.ws.close();

    // delete ownership: carol cannot delete alice's item
    r = await call('tokenCarol', 'DELETE', '/api/call-media/' + encodeURIComponent(audioItem.id));
    assert.strictEqual(r.status, 403, 'non-owner cannot delete');
    // alice deletes audio item while shared -> carol receives stop
    r = await call('tokenAlice', 'DELETE', '/api/call-media/' + encodeURIComponent(audioItem.id));
    assert.strictEqual(r.status, 200);
    ev = await carolWs.wait((d) => d.type === 'call:media' && d.action === 'stop' && d.state === null);
    assert.ok(ev, 'deleting shared item stops listeners');
    r = await call('tokenAlice', 'GET', '/api/call-media');
    assert.strictEqual(r.d.items.length, 1, 'item removed from library');
    // deleting non-existent -> 404
    r = await call('tokenAlice', 'DELETE', '/api/call-media/nope');
    assert.strictEqual(r.status, 404);

    // cleanup remaining item via API
    r = await call('tokenAlice', 'DELETE', '/api/call-media/' + encodeURIComponent(videoItem.id));
    assert.strictEqual(r.status, 200);
  } finally {
    try { if (aliceWs) aliceWs.ws.close(); } catch (e) {}
    try { if (carolWs) carolWs.ws.close(); } catch (e) {}
    try { child.kill(); } catch (e) {}
    // Best-effort cleanup of uploaded files in public/uploads.
    for (const u of createdUrls) {
      try {
        if (u.startsWith('/uploads/')) fs.unlinkSync(path.join(ROOT, 'public', 'uploads', path.basename(u)));
      } catch (e) {}
    }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});
