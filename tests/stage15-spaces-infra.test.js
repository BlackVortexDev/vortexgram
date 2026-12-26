// Stage 15 item 1 — realistic Spaces mesh caps, LiveKit SFU caps/token path,
// TURN env merging, connection badge wiring and coturn docs.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function seedDb(dir) {
  const now = Date.now();
  const names = ['alice', 'bob', 'carol', 'dave', 'erin'];
  const users = names.map((u) => ({
    username: u, displayName: u[0].toUpperCase() + u.slice(1),
    isPremium: u === 'alice', banned: false, contacts: ['alice'],
  }));
  const sessions = {};
  for (const u of names) sessions['token' + u[0].toUpperCase() + u.slice(1)] = { username: u, exp: now + 3600000 };
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, JSON.stringify({ users, groups: [], messages: {}, sessions }));
  return file;
}

function startServer(env) {
  return spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env, DATABASE_URL: '', NODE_ENV: 'development', ALLOW_DEV_OTP: '1', VX_HIDE_CODE: '0', PREMIUM_FOR_ALL: 'false',
      LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '', LIVEKIT_WS_URL: '', LIVEKIT_URL: '', LIVEKIT_WSS_URL: '', LIVEKIT_KEY: '', LIVEKIT_SECRET: '',
      CALLS_ICE_SERVERS: '', TURN_URL: '', TURN_USER: '', TURN_PASS: '', CALLS_FORCE_RELAY: '0',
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
          flush: () => { inbox.length = 0; },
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

function jwtPayload(token) {
  const part = String(token || '').split('.')[1] || '';
  const padded = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
}

async function makeCall(base, token) {
  return async (method, p, body, tok) => {
    const headers = {};
    const use = tok === undefined ? token : tok;
    if (use) headers.Authorization = 'Bearer ' + use;
    let payload;
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + p, { method, headers, body: payload });
    const d = await r.json().catch(() => ({}));
    return { status: r.status, d };
  };
}

const stateOf = (id) => (d) => d.type === 'space-state' && d.space && d.space.id === id;

test('spaces transport/caps matrix: mesh defaults, SFU raise, TURN merge, LiveKit tokens and mesh speaker cap', async () => {
  // ── A) default mesh server ──────────────────────────────────────────────
  const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s15-mesh-'));
  const PORT_A = 42016;
  const childA = startServer({ DB_FILE: seedDb(tmpA), PORT: String(PORT_A) });
  const socketsA = [];
  try {
    await waitForBanner(childA, PORT_A);
    const base = 'http://127.0.0.1:' + PORT_A;
    const callAs = await makeCall(base, 'tokenAlice');
    let r = await callAs('GET', '/api/calls/config');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.enabled, false, 'LiveKit disabled without credentials');
    assert.deepStrictEqual(r.d.iceServers, [], 'no ICE servers configured');
    r = await callAs('GET', '/api/spaces');
    assert.strictEqual(r.d.transport, 'mesh');
    assert.strictEqual(r.d.maxSpeakers, 4);
    assert.strictEqual(r.d.maxListeners, 8);
    assert.ok(r.d.capacityMessages && /ظرفیت سخنرانان پر است/.test(r.d.capacityMessages.speakers) && /حداکثر 4/.test(r.d.capacityMessages.speakers), 'speaker cap message');
    assert.ok(/ظرفیت شنوندگان پر است/.test(r.d.capacityMessages.listeners) && /حداکثر 8/.test(r.d.capacityMessages.listeners), 'listener cap message');

    r = await callAs('POST', '/api/spaces', { title: 'Mesh room' });
    assert.strictEqual(r.status, 200);
    const sid = r.d.space.id;
    assert.strictEqual(r.d.space.transport, 'mesh');
    assert.strictEqual(r.d.space.maxSpeakers, 4);
    assert.strictEqual(r.d.space.maxListeners, 8);
    r = await callAs('POST', '/api/spaces/' + sid + '/livekit-token');
    assert.strictEqual(r.status, 503, 'SFU token endpoint honestly unavailable on mesh');

    // Mesh speaker cap: host + 3 promoted speakers = 4, 4th promotion rejected.
    const alice = await wsConnect(PORT_A, 'tokenAlice'); socketsA.push(alice);
    const names = ['bob', 'carol', 'dave', 'erin'];
    const socks = {};
    for (const n of names) {
      const s = await wsConnect(PORT_A, 'token' + n[0].toUpperCase() + n.slice(1));
      socketsA.push(s); socks[n] = s;
      s.send({ type: 'space-join', spaceId: sid });
      const st = await s.wait(stateOf(sid));
      assert.ok(st, n + ' joined');
    }
    alice.flush(); socks.bob.flush(); socks.carol.flush(); socks.dave.flush(); socks.erin.flush();
    for (const n of ['bob', 'carol', 'dave']) {
      alice.send({ type: 'space-invite-speaker', spaceId: sid, username: n, on: true });
      const st = await alice.wait((d) => stateOf(sid)(d) && d.space.members.some((m) => m.username === n && m.role === 'speaker'));
      assert.ok(st, n + ' promoted');
    }
    r = await callAs('GET', '/api/spaces/' + sid);
    assert.strictEqual(r.d.space.speakersCount, 4, 'host + 3 speakers fills mesh cap');
    alice.flush();
    alice.send({ type: 'space-invite-speaker', spaceId: sid, username: 'erin', on: true });
    const ev = await alice.wait((d) => d.type === 'space-error' && d.spaceId === sid && /ظرفیت سخنرانان/.test(d.error));
    assert.ok(ev, '4th promoted speaker rejected');
    assert.match(ev.error, /حداکثر 4 سخنران/, 'speaker cap error states the cap');
    r = await callAs('GET', '/api/spaces/' + sid);
    assert.strictEqual(r.d.space.speakersCount, 4, 'rejected promotion does not change stage');
    await callAs('POST', '/api/spaces/' + sid + '/end');
  } finally {
    for (const s of socketsA) { try { s.ws.close(); } catch (e) {} }
    try { childA.kill(); } catch (e) {}
    try { fs.rmSync(tmpA, { recursive: true, force: true }); } catch (e) {}
  }

  // ── B) LiveKit + TURN configured server ─────────────────────────────────
  const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s15-sfu-'));
  const PORT_B = 42017;
  const childB = startServer({
    DB_FILE: seedDb(tmpB), PORT: String(PORT_B),
    LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'secret-for-stage15-tests-0123456789',
    LIVEKIT_WS_URL: 'wss://livekit.example.test',
    CALLS_ICE_SERVERS: '[{"urls":"stun:stun.example.test:3478"}]',
    TURN_URL: 'turn:turn.example.test:3478, turns:turn.example.test:5349',
    TURN_USER: 'vortex', TURN_PASS: 'turn-pass',
  });
  const socketsB = [];
  try {
    await waitForBanner(childB, PORT_B);
    const base = 'http://127.0.0.1:' + PORT_B;
    const callAs = await makeCall(base, 'tokenAlice');
    let r = await callAs('GET', '/api/calls/config');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.enabled, true, 'LiveKit advertised when configured');
    assert.strictEqual(r.d.wsUrl, 'wss://livekit.example.test');
    assert.strictEqual(r.d.forceRelay, false);
    assert.strictEqual(r.d.iceServers.length, 2, 'STUN JSON + merged TURN');
    assert.deepStrictEqual(r.d.iceServers[0], { urls: ['stun:stun.example.test:3478'] }, 'single string URL normalized to array');
    const turn = r.d.iceServers[1];
    assert.deepStrictEqual(turn.urls, ['turn:turn.example.test:3478', 'turns:turn.example.test:5349']);
    assert.strictEqual(turn.username, 'vortex');
    assert.strictEqual(turn.credential, 'turn-pass');

    r = await callAs('GET', '/api/spaces');
    assert.strictEqual(r.d.transport, 'sfu', 'SFU transport advertised');
    assert.strictEqual(r.d.maxSpeakers, 12, 'SFU speaker cap raised');
    assert.strictEqual(r.d.maxListeners, 100, 'SFU listener cap raised');
    assert.ok(/حداکثر 100 شنونده/.test(r.d.capacityMessages.listeners));

    r = await callAs('POST', '/api/spaces', { title: 'SFU room' });
    assert.strictEqual(r.status, 200);
    const sp = r.d.space;
    assert.strictEqual(sp.transport, 'sfu');
    assert.strictEqual(sp.maxSpeakers, 12);
    assert.strictEqual(sp.maxListeners, 100);

    // token endpoint auth + membership gates
    const callAsBobEarly = await makeCall(base, 'tokenBob');
    r = await callAs('POST', '/api/spaces/' + sp.id + '/livekit-token', undefined, null);
    assert.strictEqual(r.status, 401, 'token requires auth');
    r = await callAsBobEarly('POST', '/api/spaces/' + sp.id + '/livekit-token');
    assert.strictEqual(r.status, 409, 'non-member must join room before token');
    r = await callAs('POST', '/api/spaces/sp-missing/livekit-token');
    assert.strictEqual(r.status, 404, 'unknown room rejected');

    const alice = await wsConnect(PORT_B, 'tokenAlice'); socketsB.push(alice);
    const bob = await wsConnect(PORT_B, 'tokenBob'); socketsB.push(bob);
    alice.send({ type: 'space-join', spaceId: sp.id });
    await alice.wait(stateOf(sp.id));
    bob.send({ type: 'space-join', spaceId: sp.id });
    await bob.wait(stateOf(sp.id));

    r = await callAs('POST', '/api/spaces/' + sp.id + '/livekit-token');
    assert.strictEqual(r.status, 200, 'host gets SFU token');
    assert.strictEqual(r.d.wsUrl, 'wss://livekit.example.test');
    assert.strictEqual(r.d.room, 'space:' + sp.id);
    assert.strictEqual(r.d.transport, 'sfu');
    assert.strictEqual(r.d.canPublish, true);
    let payload = jwtPayload(r.d.token);
    assert.strictEqual(payload.video.room, 'space:' + sp.id);
    assert.strictEqual(payload.video.roomJoin, true);
    assert.strictEqual(payload.video.canPublish, true, 'host may publish');
    assert.strictEqual(payload.video.canSubscribe, true);
    assert.strictEqual(payload.sub, 'alice');

    const callAsBob = await makeCall(base, 'tokenBob');
    r = await callAsBob('POST', '/api/spaces/' + sp.id + '/livekit-token');
    assert.strictEqual(r.status, 200, 'listener gets SFU token');
    assert.strictEqual(r.d.canPublish, false, 'listener token subscribe-only');
    payload = jwtPayload(r.d.token);
    assert.strictEqual(payload.video.canPublish, false, 'listener cannot publish in SFU');
    assert.strictEqual(payload.video.roomJoin, true);
    assert.strictEqual(payload.sub, 'bob');

    await callAs('POST', '/api/spaces/' + sp.id + '/end');
  } finally {
    for (const s of socketsB) { try { s.ws.close(); } catch (e) {} }
    try { childB.kill(); } catch (e) {}
    try { fs.rmSync(tmpB, { recursive: true, force: true }); } catch (e) {}
  }

  // ── C) invalid TURN_URL is ignored; existing TURN JSON is not duplicated ─
  const tmpC = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s15-turn-'));
  const PORT_C = 42018;
  const childC = startServer({
    DB_FILE: seedDb(tmpC), PORT: String(PORT_C),
    TURN_URL: 'http://not-turn.example.test',
    CALLS_ICE_SERVERS: '[{"urls":"stun:stun.example.test:3478"}]',
  });
  try {
    await waitForBanner(childC, PORT_C);
    const base = 'http://127.0.0.1:' + PORT_C;
    const callAs = await makeCall(base, 'tokenAlice');
    const r = await callAs('GET', '/api/calls/config');
    assert.strictEqual(r.d.enabled, false);
    assert.deepStrictEqual(r.d.iceServers, [{ urls: ['stun:stun.example.test:3478'] }], 'non-turn URL ignored');
  } finally {
    try { childC.kill(); } catch (e) {}
    try { fs.rmSync(tmpC, { recursive: true, force: true }); } catch (e) {}
  }
});

test('spaces client wiring: SFU transport, connection badge states and TURN/docs', () => {
  const js = read('public/spaces.js');
  const css = read('public/tg/spaces.css');
  const server = read('server.js');
  const env = read('.env.example');
  const coturn = read('tasks/coturn.md');

  // server surface
  assert.ok(server.includes("function spaceTransport() { return LIVEKIT_ENABLED ? 'sfu' : 'mesh'; }"), 'transport derives from LiveKit config');
  assert.ok(server.includes('SPACES_MESH_MAX_SPEAKERS = 4') && server.includes('SPACES_MESH_MAX_LISTENERS = 8'), 'mesh caps');
  assert.ok(server.includes('SPACES_SFU_MAX_SPEAKERS = 12') && server.includes('SPACES_SFU_MAX_LISTENERS = 100'), 'SFU caps');
  assert.ok(server.includes('function buildTurnIceServer') && server.includes('TURN_URL') && server.includes('TURN_USER') && server.includes('TURN_PASS'), 'TURN env parsing');
  assert.ok(server.includes('/api/spaces/:id/livekit-token') && server.includes('canPublish: onStage'), 'SFU token endpoint with role grant');

  // client transport + badge wiring
  assert.ok(js.includes('maxSpeakers: 4') && js.includes('maxListeners: 8'), 'client defaults match mesh caps');
  assert.ok(js.includes("d.transport === 'sfu' ? 'sfu' : 'mesh'") && js.includes('function syncSfu(') && js.includes('function connectSfu('), 'SFU transport wiring');
  assert.ok(js.includes('/livekit-token') && js.includes('window.LivekitClient') && js.includes('new LK.Room('), 'LiveKit client used for SFU');
  assert.ok(js.includes("on('TrackSubscribed'") && js.includes('function attachSfuTrack') && js.includes('function syncSfuAudio'), 'remote tracks attached and role/mute synced');
  assert.ok(js.includes("setMicrophoneEnabled(onStage ? !effectiveMuted() : false)"), 'only stage members publish');
  assert.ok(js.includes("closeSfu()"), 'SFU cleanup wired');
  assert.ok(js.includes("if (CALL.forceRelay) cfg.iceTransportPolicy = 'relay';"), 'forceRelay passed to WebRTC/LiveKit');

  assert.ok(js.includes('function refreshConnBadge()') && js.includes('function connView()'), 'connection badge derived state');
  for (const st of ["state: 'offline'", "state: 'weak'", "state: 'connected'", "state: 'connecting'"]) {
    assert.ok(js.includes(st), 'badge state ' + st);
  }
  assert.ok(js.includes("vx-space-conn") && js.includes('connBadge.dataset.state') && js.includes("'aria-label', 'وضعیت اتصال: '"), 'badge DOM + accessibility');
  assert.ok(js.includes("on('Reconnecting'") && js.includes("on('Reconnected'") && js.includes('SignalReconnecting'), 'SFU reconnect states drive weak badge');
  assert.ok(js.includes('function refreshRtcWeak()') && js.includes('wirePeerConn(pc)'), 'mesh ICE/RTC failure drives weak badge');
  assert.ok(js.includes("addEventListener('online'") && js.includes("addEventListener('offline'") && js.includes("removeEventListener('offline'"), 'browser network events wired and cleaned');

  // CSS constraints
  assert.ok(css.includes('.vx-space-conn') && css.includes('.vx-space-conn[data-state="weak"]') && css.includes('.vx-space-conn[data-state="offline"]'), 'badge styles');
  assert.ok(css.includes('backdrop-filter: blur(14px)') && css.includes('var(--tg-glass-shadow)'), 'glass badge styling');
  assert.ok(css.includes('.vx-space-conn-dot'), 'reduced-motion list covers badge dot');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'no gradients in spaces.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in spaces.css');
  for (const m of css.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    const val = m[1].trim();
    assert.ok(/^(var\(--tg-(glass|shadow)-|0\b|none\b|inset\b)/i.test(val), 'box-shadow token-only: ' + val);
  }

  // docs
  assert.ok(env.includes('TURN_URL=') && env.includes('TURN_USER=') && env.includes('TURN_PASS='), '.env.example documents TURN');
  assert.ok(coturn.includes('coturn') && coturn.includes('turnserver.conf') && coturn.includes('TURN_URL') && coturn.includes('/api/calls/config'), 'coturn guide');
});
