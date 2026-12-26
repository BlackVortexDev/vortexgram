// Stage 14 item 4 — live audio Spaces inside groups/channels.
// Run: node --test tests/stage14-spaces.test.js
//
// Covers, against a real server + WebSocket:
//   * scoped rooms: group membership gates visibility / detail / join,
//     channel rooms only creatable by owner/admin, scope metadata persisted;
//   * explicit listener cap (8 on mesh, Stage 15) independent from the 200-member ceiling;
//   * host per-speaker mute (space-mute) + forced frame + own-unmute block,
//     unmute by host, demote resets host mute, kick/remove still works;
//   * VIP music relay regression inside a scoped room (audience forced all);
//   * client wiring for group/channel entry, radial analyser waveform bars,
//     scope badge, listener cap UI, version sync and token-only CSS.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 41996;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function seedDb(dir) {
  const now = Date.now();
  const users = [
    { username: 'alice', displayName: 'Alice', isPremium: true, banned: false, contacts: ['bob', 'carol'] },
    { username: 'bob', displayName: 'Bob', isPremium: false, banned: false, contacts: ['alice'] },
    { username: 'carol', displayName: 'Carol', isPremium: false, banned: false, contacts: ['alice'] },
    { username: 'dave', displayName: 'Dave', isPremium: false, banned: false, contacts: ['alice'] },
    { username: 'erin', displayName: 'Erin', isPremium: false, banned: false, contacts: ['alice'] },
  ];
  const sessions = {
    tokenAlice: { username: 'alice', exp: now + 3600000 },
    tokenBob: { username: 'bob', exp: now + 3600000 },
    tokenCarol: { username: 'carol', exp: now + 3600000 },
    tokenDave: { username: 'dave', exp: now + 3600000 },
    tokenErin: { username: 'erin', exp: now + 3600000 },
  };
  for (let i = 1; i <= 21; i++) {
    const un = 'l' + i;
    users.push({ username: un, displayName: 'Listener ' + i, isPremium: false, banned: false, contacts: [] });
    sessions['tokenL' + i] = { username: un, exp: now + 3600000 };
  }
  const db = {
    users,
    groups: [
      {
        id: 'g-team', type: 'group', name: 'تیم وورتکس', owner: 'alice',
        members: [{ username: 'alice', role: 'owner' }, { username: 'bob', role: 'member' }, { username: 'carol', role: 'member' }],
        createdAt: now,
      },
      {
        id: 'c-news', type: 'channel', name: 'اخبار وورتکس', owner: 'alice',
        members: [{ username: 'alice', role: 'owner' }, { username: 'bob', role: 'admin' }, { username: 'carol', role: 'member' }],
        createdAt: now,
      },
    ],
    messages: {},
    callMedia: [
      {
        id: 'cm-audio-1', owner: 'alice', title: 'Track One', kind: 'audio',
        mime: 'audio/wav', url: '/uploads/fake.wav', size: 1000, license: 'own', createdAt: now,
      },
    ],
    sessions,
  };
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, JSON.stringify(db));
  return file;
}

function startServer(env) {
  return spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env, DATABASE_URL: '', NODE_ENV: 'development', ALLOW_DEV_OTP: '1', VX_HIDE_CODE: '0', PREMIUM_FOR_ALL: 'false',
      LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '', LIVEKIT_WS_URL: '', LIVEKIT_URL: '', LIVEKIT_WSS_URL: '', LIVEKIT_KEY: '', LIVEKIT_SECRET: '',
      CALLS_ICE_SERVERS: '', TURN_URL: '', TURN_USER: '', TURN_PASS: '',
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

function waitFor(inbox, waiters, pred, ms) {
  const idx = inbox.findIndex(pred);
  if (idx >= 0) return Promise.resolve(inbox.splice(idx, 1)[0]);
  return new Promise((resolve) => {
    const w = { pred, resolve };
    w.timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); resolve(null); }, ms);
    waiters.push(w);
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
          wait: (pred, ms) => waitFor(inbox, waiters, pred, ms || 5000),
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

const stateOf = (id) => (d) => d.type === 'space-state' && d.space && d.space.id === id;
const memberOf = (ev, username) => ev.space.members.find((m) => m.username === username);

test('stage 14 spaces: scoped group/channel rooms, listener cap, host mute/remove and VIP music regression', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-spaces14-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  const sockets = [];
  const connect = async (token) => { const s = await wsConnect(PORT, token); sockets.push(s); return s; };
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

    // 1) lobby exposes explicit listener cap, waveform bar count and transport
    let r = await call('tokenAlice', 'GET', '/api/spaces');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.maxListeners, 8, 'explicit listener cap');
    assert.strictEqual(r.d.maxSpeakers, 4, 'mesh speaker cap');
    assert.strictEqual(r.d.waveBars, 24, 'waveform bar count');
    assert.strictEqual(r.d.transport, 'mesh', 'mesh transport honestly reported');

    // 2) scope validation
    r = await call('tokenDave', 'POST', '/api/spaces', { title: 'x', scopeId: 'g-team', scopeType: 'group' });
    assert.strictEqual(r.status, 403, 'non-member cannot create a group-scoped room');
    r = await call('tokenCarol', 'POST', '/api/spaces', { title: 'x', scopeId: 'c-news', scopeType: 'channel' });
    assert.strictEqual(r.status, 403, 'channel subscriber who is not admin cannot create a channel room');
    r = await call('tokenBob', 'POST', '/api/spaces', { title: 'x', scopeId: 'g-team', scopeType: 'channel' });
    assert.strictEqual(r.status, 400, 'scope type mismatch rejected');
    r = await call('tokenAlice', 'POST', '/api/spaces', { title: 'x', scopeId: 'g-missing' });
    assert.strictEqual(r.status, 404, 'unknown group rejected');

    // 3) group-scoped room: created by member, visible only to members
    r = await call('tokenAlice', 'POST', '/api/spaces', { title: 'گفتگوی زندهٔ تیم', topic: 'هم‌اندیشی', scopeId: 'g-team', scopeType: 'group', vipMusic: true });
    assert.strictEqual(r.status, 200, 'group member creates group-scoped VIP room');
    const spG = r.d.space;
    const sidG = spG.id;
    assert.strictEqual(spG.scopeType, 'group');
    assert.strictEqual(spG.scopeId, 'g-team');
    assert.strictEqual(spG.scopeName, 'تیم وورتکس');
    assert.strictEqual(spG.transport, 'mesh');
    assert.strictEqual(spG.maxListeners, 8);
    assert.strictEqual(spG.maxSpeakers, 4);
    assert.strictEqual(spG.waveBars, 24);
    assert.strictEqual(spG.vipMusic, true);
    assert.strictEqual(memberOf({ space: spG }, 'alice').hostMuted, false, 'hostMuted exposed on cards');

    r = await call('tokenBob', 'GET', '/api/spaces');
    assert.ok(r.d.spaces.some((s) => s.id === sidG && s.scopeName === 'تیم وورتکس' && s.maxListeners === 8), 'group member sees scoped room with scope metadata');
    r = await call('tokenDave', 'GET', '/api/spaces');
    assert.ok(!r.d.spaces.some((s) => s.id === sidG), 'non-member does not see scoped room in lobby');
    r = await call('tokenDave', 'GET', '/api/spaces/' + sidG);
    assert.strictEqual(r.status, 403, 'non-member cannot fetch scoped room detail');
    r = await call('tokenBob', 'GET', '/api/spaces/' + sidG);
    assert.strictEqual(r.status, 200, 'member can fetch scoped room detail');

    // 4) WS join gate + host mute + remove + VIP media
    const alice = await connect('tokenAlice');
    const bob = await connect('tokenBob');
    const carol = await connect('tokenCarol');
    const dave = await connect('tokenDave');

    dave.send({ type: 'space-join', spaceId: sidG });
    let ev = await dave.wait((d) => d.type === 'space-error' && d.spaceId === sidG && /مخصوص اعضای/.test(d.error));
    assert.ok(ev, 'non-member WS join rejected with scope reason');
    r = await call('tokenBob', 'GET', '/api/spaces/' + sidG);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.space.memberCount, 1, 'rejected join never mutated membership');

    bob.send({ type: 'space-join', spaceId: sidG });
    ev = await bob.wait(stateOf(sidG));
    assert.ok(ev && memberOf(ev, 'bob').role === 'listener' && memberOf(ev, 'bob').hostMuted === false, 'member joins as listener');
    await alice.wait(stateOf(sidG));
    carol.send({ type: 'space-join', spaceId: sidG });
    await carol.wait(stateOf(sidG));
    await alice.wait(stateOf(sidG));

    alice.send({ type: 'space-invite-speaker', spaceId: sidG, username: 'bob', on: true });
    ev = await bob.wait((d) => d.type === 'space-promoted' && d.spaceId === sidG);
    assert.ok(ev, 'bob promoted to speaker');
    await alice.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').role === 'speaker');

    bob.send({ type: 'space-mic', spaceId: sidG, on: true });
    ev = await alice.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').muted === false);
    assert.ok(ev, 'speaker mic on');

    bob.send({ type: 'space-mute', spaceId: sidG, username: 'alice', muted: true });
    ev = await bob.wait((d) => d.type === 'space-error' && d.spaceId === sidG && /میزبان/.test(d.error));
    assert.ok(ev, 'non-host cannot use host per-speaker mute');

    alice.send({ type: 'space-mute', spaceId: sidG, username: 'carol', muted: true });
    ev = await alice.wait((d) => d.type === 'space-error' && d.spaceId === sidG && /سخنران/.test(d.error));
    assert.ok(ev, 'host mute targets speakers only');
    alice.send({ type: 'space-mute', spaceId: sidG, username: 'alice', muted: true });
    ev = await alice.wait((d) => d.type === 'space-error' && d.spaceId === sidG && /سخنران/.test(d.error));
    assert.ok(ev, 'host cannot host-mute self');

    alice.send({ type: 'space-mute', spaceId: sidG, username: 'bob', muted: true });
    ev = await bob.wait((d) => d.type === 'space-force-mute' && d.spaceId === sidG && d.muted === true);
    assert.ok(ev, 'target receives space-force-mute frame to stop capture immediately');
    ev = await bob.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').hostMuted === true && memberOf(d, 'bob').muted === true);
    assert.ok(ev, 'hostMuted + muted reflected in state');
    await alice.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').hostMuted === true);

    bob.send({ type: 'space-mic', spaceId: sidG, on: true });
    ev = await bob.wait((d) => d.type === 'space-error' && d.spaceId === sidG && /بی‌صدا/.test(d.error));
    assert.ok(ev, 'host-muted speaker cannot unmute self');
    ev = await bob.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').muted === true, 300);
    assert.strictEqual(ev, null, 'blocked unmute leaves state muted');

    alice.send({ type: 'space-mute', spaceId: sidG, username: 'bob', muted: false });
    ev = await bob.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').hostMuted === false && memberOf(d, 'bob').muted === true);
    assert.ok(ev, 'host lifts host mute; speaker stays muted until they unmute');
    bob.send({ type: 'space-mic', spaceId: sidG, on: true });
    ev = await alice.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').muted === false);
    assert.ok(ev, 'speaker can unmute after host lifts mute');

    // host mute resets when speaker is demoted to listener
    alice.send({ type: 'space-mute', spaceId: sidG, username: 'bob', muted: true });
    await alice.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').hostMuted === true);
    alice.send({ type: 'space-invite-speaker', spaceId: sidG, username: 'bob', on: false });
    ev = await alice.wait((d) => stateOf(sidG)(d) && memberOf(d, 'bob').role === 'listener' && memberOf(d, 'bob').hostMuted === false);
    assert.ok(ev, 'demotion clears hostMuted and muted');

    // VIP music relay regression inside scoped room
    alice.send({ type: 'call:media', room: 'space:' + sidG, action: 'load', itemId: 'cm-audio-1', playing: true, position: 0, audience: 'selected', audienceUsers: ['bob'] });
    ev = await carol.wait((d) => d.type === 'call:media' && d.room === 'space:' + sidG && d.action === 'load');
    assert.ok(ev, 'member in scoped room receives VIP load');
    assert.strictEqual(ev.state.audience, 'all', 'audience forced to all in scoped room');
    assert.deepStrictEqual(ev.state.audienceUsers, []);
    const leaked = await dave.wait((d) => d.type === 'call:media' && d.room === 'space:' + sidG, 300);
    assert.strictEqual(leaked, null, 'non-member never receives scoped room media');
    r = await call('tokenDave', 'GET', '/api/call-media/state?room=' + encodeURIComponent('space:' + sidG));
    assert.strictEqual(r.status, 403, 'non-member cannot read scoped room media state');
    r = await call('tokenBob', 'GET', '/api/call-media/state?room=' + encodeURIComponent('space:' + sidG));
    assert.strictEqual(r.status, 200, 'member reads scoped room media state');

    // host removes (kicks) a listener from the group room
    alice.send({ type: 'space-kick', spaceId: sidG, username: 'carol' });
    ev = await carol.wait((d) => d.type === 'space-kicked' && d.spaceId === sidG);
    assert.ok(ev, 'host removes listener from scoped room');
    ev = await alice.wait((d) => stateOf(sidG)(d) && !d.space.members.some((m) => m.username === 'carol'));
    assert.ok(ev && ev.space.memberCount === 2, 'removed member gone from state');
    carol.send({ type: 'space-join', spaceId: sidG });
    ev = await carol.wait((d) => d.type === 'space-error' && d.spaceId === sidG && /بسته/.test(d.error));
    assert.ok(ev, 'kicked member cannot rejoin');

    r = await call('tokenAlice', 'POST', '/api/spaces/' + sidG + '/end');
    assert.strictEqual(r.status, 200, 'host ends group room');
    await bob.wait((d) => d.type === 'space-ended' && d.spaceId === sidG);

    // 5) channel-scoped room: admin can create, subscriber can join, non-member cannot see
    r = await call('tokenBob', 'POST', '/api/spaces', { title: 'پخش زندهٔ اخبار', scopeId: 'c-news', scopeType: 'channel' });
    assert.strictEqual(r.status, 200, 'channel admin creates channel-scoped room');
    const spC = r.d.space;
    const sidC = spC.id;
    assert.strictEqual(spC.scopeType, 'channel');
    assert.strictEqual(spC.scopeId, 'c-news');
    assert.strictEqual(spC.scopeName, 'اخبار وورتکس');
    r = await call('tokenCarol', 'GET', '/api/spaces');
    assert.ok(r.d.spaces.some((s) => s.id === sidC), 'channel subscriber sees channel room');
    r = await call('tokenDave', 'GET', '/api/spaces');
    assert.ok(!r.d.spaces.some((s) => s.id === sidC), 'non-member does not see channel room');
    r = await call('tokenCarol', 'GET', '/api/spaces/' + sidC);
    assert.strictEqual(r.status, 200, 'channel subscriber opens channel room detail');
    r = await call('tokenDave', 'GET', '/api/spaces/' + sidC);
    assert.strictEqual(r.status, 403, 'non-member blocked from channel room detail');
    carol.send({ type: 'space-join', spaceId: sidC });
    ev = await carol.wait(stateOf(sidC));
    assert.ok(ev && memberOf(ev, 'carol').role === 'listener', 'channel subscriber joins channel room');
    r = await call('tokenBob', 'POST', '/api/spaces/' + sidC + '/end');
    assert.strictEqual(r.status, 200, 'channel admin ends channel room');
    await carol.wait((d) => d.type === 'space-ended' && d.spaceId === sidC);

    // 6) explicit mesh listener ceiling (8) with a 9th listener trying to join
    r = await call('tokenAlice', 'POST', '/api/spaces', { title: 'اتاق ظرفیت' });
    assert.strictEqual(r.status, 200);
    const sidCap = r.d.space.id;
    const listeners = [];
    for (let i = 1; i <= 8; i++) {
      const s = await connect('tokenL' + i);
      listeners.push(s);
      s.send({ type: 'space-join', spaceId: sidCap });
      const st = await s.wait(stateOf(sidCap));
      assert.ok(st, 'listener ' + i + ' joined under cap');
    }
    r = await call('tokenAlice', 'GET', '/api/spaces/' + sidCap);
    assert.strictEqual(r.d.space.listenersCount, 8, '8 listeners on the room');
    assert.strictEqual(r.d.space.maxListeners, 8);
    const overflow = await connect('tokenL9');
    overflow.send({ type: 'space-join', spaceId: sidCap });
    ev = await overflow.wait((d) => d.type === 'space-error' && d.spaceId === sidCap && /ظرفیت شنوندگان/.test(d.error));
    assert.ok(ev, '9th listener rejected by explicit mesh listener cap');
    assert.match(ev.error, /حداکثر 8 شنونده/, 'capacity error states the actual cap');
    r = await call('tokenAlice', 'GET', '/api/spaces/' + sidCap);
    assert.strictEqual(r.d.space.listenersCount, 8, 'rejected listener not counted');
    assert.strictEqual(r.d.space.memberCount, 9, 'host + 8 listeners');
    r = await call('tokenAlice', 'POST', '/api/spaces/' + sidCap + '/end');
    assert.strictEqual(r.status, 200);
  } finally {
    for (const s of sockets) { try { s.ws.close(); } catch (e) {} }
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('stage 14 spaces: client wiring (group/channel entry, waveform bars, host mute), versions and CSS constraints', () => {
  const spaces = read('public/spaces.js');
  const css = read('public/tg/spaces.css');
  const gi = read('public/tg/group-info.js');
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const server = read('server.js');

  // server surface
  assert.ok(server.includes('SPACES_MESH_MAX_LISTENERS') && server.includes('SPACES_WAVE_BARS'), 'stage 14 limits defined');
  assert.ok(server.includes("data.type === 'space-mute'"), 'host per-speaker mute handler');
  assert.ok(server.includes("type: 'space-force-mute'"), 'forced mute frame');
  assert.ok(server.includes('function spaceScopeAllows') && server.includes('function spaceListenersCount'), 'scope + listener helpers');
  assert.ok(server.includes("spaceCleanText(g.name"), 'scope name taken from group record');

  // client surface
  assert.ok(spaces.includes('function createForRoom'), 'createForRoom exported for group/channel info');
  assert.ok(spaces.includes('V.createForRoom = createForRoom'), 'createForRoom on VXSpaces');
  assert.ok(spaces.includes("type: 'space-mute'"), 'client sends host per-speaker mute');
  assert.ok(spaces.includes("d.type === 'space-force-mute'"), 'client handles force-mute');
  assert.ok(spaces.includes("a === 'host-mute'"), 'host mute button handler');
  assert.ok(spaces.includes('hostMuted'), 'hostMuted state rendered');
  assert.ok(spaces.includes('vx-space-wave-bar') && spaces.includes('vx-space-wave'), 'waveform bars rendered');
  assert.ok(spaces.includes('getByteFrequencyData') && spaces.includes('getByteTimeDomainData'), 'waveform driven by real analyser data');
  assert.ok(spaces.includes("function speakUser") && spaces.includes("'__self__'"), 'local analyser key maps to current user card');
  assert.ok(spaces.includes('prefReduce') && spaces.includes('prefers-reduced-motion'), 'reduced-motion branch for waveform');
  assert.ok(spaces.includes('maxListeners'), 'listener cap wired in UI');
  assert.ok(spaces.includes("payload.scopeId = opts.scopeId"), 'create sheet sends scopeId/scopeType');
  assert.ok(spaces.includes('vx-space-scope-badge') && spaces.includes('vx-spaces-scope'), 'scope badge / sheet scope block');
  assert.ok(!/innerHTML\s*=\s*[^;]*(title|name|scope|query)/i.test(spaces), 'no untrusted innerHTML');
  assert.ok(!/https?:\/\/(?!127\.0\.0\.1)/.test(spaces), 'no external CDN in client');

  // group/channel info entry point
  assert.ok(gi.includes("mgRow('live-space'"), 'group-info has live-space entry row');
  assert.ok(gi.includes('window.VXSpaces') && gi.includes('createForRoom'), 'group-info opens scoped space');
  assert.ok(gi.includes("isCh ? 'اتاق صوتی زندهٔ کانال' : 'اتاق صوتی زندهٔ گروه'"), 'entry label names group/channel');

  // css constraints + new styles
  assert.ok(css.includes('.vx-space-wave') && css.includes('.vx-space-wave-bar') && css.includes('.vx-space-scope-badge'), 'stage 14 styles present');
  assert.ok(css.includes('.vx-spaces-scope') && css.includes('.vx-space-mini.is-active'), 'sheet scope + host mute active styles');
  assert.ok(css.includes('prefers-reduced-motion: reduce') && /vx-space-wave-bar/.test(css.slice(css.indexOf('prefers-reduced-motion: reduce'))), 'waveform bars respect reduced motion');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'no gradients in spaces.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in spaces.css');
  for (const m of css.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    const val = m[1].trim();
    assert.ok(/^(var\(--tg-(glass|shadow)-|0\b|none\b|inset\b)/i.test(val), 'box-shadow token-only: ' + val);
  }

  // version sync
  assert.ok(html.includes('tg/spaces.css?v=3'), 'index links spaces.css v2');
  assert.ok(html.includes('spaces.js?v=3'), 'index loads spaces.js v2');
  assert.ok(html.includes('tg/group-info.js?v=55'), 'index loads group-info v54');
  const cacheN = Number((sw.match(/vortex-v(\d+)/) || [])[1] || 0);
  assert.ok(cacheN >= 499, 'SW cache bumped to at least 499');
  for (const entry of ['/tg/spaces.css?v=3', '/spaces.js?v=3', '/tg/group-info.js?v=55']) {
    assert.ok(sw.includes(entry), 'SHELL includes ' + entry);
  }
  const shellArr = (sw.match(/var SHELL = \[[\s\S]*?\];/) || [''])[0];
  assert.ok(shellArr.includes('/spaces.js?v=3') && shellArr.includes('/tg/spaces.css?v=3') && shellArr.includes('/tg/group-info.js?v=55'), 'SHELL entries present');
});
