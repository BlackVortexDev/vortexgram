// Live audio Spaces (stage 9) API + WS regression tests.
// Run: node --test tests/spaces.test.js
// Covers REST lobby/create/end rules, VIP music gate, WS join/leave presence,
// hand raise, host promotion/demotion, mic + mute-all, stepdown, kick,
// reactions, WebRTC relay limits, VIP call:media in `space:<id>` rooms
// (access + forced audience 'all' + sync on join + stop on vipMusic off),
// host disconnect cleanup, client wiring, version sync and CSP.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 41987;

function seedDb(dir) {
  const now = Date.now();
  const users = [
    { username: 'alice', displayName: 'Alice', isPremium: true, banned: false, contacts: ['bob', 'carol'] },
    { username: 'bob', displayName: 'Bob', isPremium: false, banned: false, contacts: ['alice'] },
    { username: 'carol', displayName: 'Carol', isPremium: false, banned: false, contacts: ['alice'] },
    { username: 'dave', displayName: 'Dave', isPremium: false, banned: false, contacts: ['alice'] },
  ];
  const db = {
    users,
    groups: [],
    messages: {},
    callMedia: [
      {
        id: 'cm-audio-1', owner: 'alice', title: 'Track One', kind: 'audio',
        mime: 'audio/wav', url: '/uploads/fake.wav', size: 1000, license: 'own', createdAt: now,
      },
    ],
    sessions: {
      tokenAlice: { username: 'alice', exp: now + 3600000 },
      tokenBob: { username: 'bob', exp: now + 3600000 },
      tokenCarol: { username: 'carol', exp: now + 3600000 },
      tokenDave: { username: 'dave', exp: now + 3600000 },
    },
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

const stateOf = (id) => (d) => d.type === 'space-state' && d.space && d.space.id === id;
const memberOf = (ev, username) => ev.space.members.find((m) => m.username === username);

test('spaces REST + WS: rooms, roles, mic/mute-all, reactions, RTC relay, VIP media, cleanup', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-spaces-'));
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

    // 1) auth required
    assert.strictEqual((await call(null, 'GET', '/api/spaces')).status, 401, 'list requires auth');
    assert.strictEqual((await call(null, 'POST', '/api/spaces', { title: 'x' })).status, 401, 'create requires auth');

    // 2) lobby basics
    let r = await call('tokenAlice', 'GET', '/api/spaces');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.d.spaces, []);
    assert.strictEqual(r.d.vip, true, 'alice is VIP');
    assert.strictEqual(r.d.maxSpeakers, 4, 'mesh default speaker cap');
    assert.strictEqual(r.d.maxListeners, 8, 'mesh default listener cap');
    assert.strictEqual(r.d.transport, 'mesh', 'mesh is the default transport');
    assert.strictEqual(r.d.maxMembers, 200);
    r = await call('tokenBob', 'GET', '/api/spaces');
    assert.strictEqual(r.d.vip, false, 'bob is not VIP');

    // 3) create validation
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/spaces', { title: '   ' })).status, 400, 'empty title rejected');
    r = await call('tokenBob', 'POST', '/api/spaces', { title: 'Bob room', vipMusic: true });
    assert.strictEqual(r.status, 403, 'non-VIP cannot enable VIP music');
    r = await call('tokenAlice', 'POST', '/api/spaces', { title: 'شب موسیقی', topic: 'گفتگو', vipMusic: true });
    assert.strictEqual(r.status, 200, 'VIP creates room');
    const sp = r.d.space;
    assert.ok(/^sp-/.test(sp.id), 'space id prefix');
    assert.strictEqual(sp.host, 'alice');
    assert.strictEqual(sp.hostName, 'Alice');
    assert.strictEqual(sp.vipMusic, true);
    assert.strictEqual(sp.memberCount, 1);
    assert.strictEqual(sp.speakersCount, 1);
    assert.strictEqual(sp.listenersCount, 0);
    assert.strictEqual(sp.members[0].role, 'host');
    const sid = sp.id;

    // duplicate host room
    r = await call('tokenAlice', 'POST', '/api/spaces', { title: 'دوم' });
    assert.strictEqual(r.status, 409, 'one live room per host');
    assert.strictEqual(r.d.spaceId, sid);

    // 4) lobby list + detail
    r = await call('tokenBob', 'GET', '/api/spaces');
    assert.strictEqual(r.d.spaces.length, 1);
    assert.strictEqual(r.d.spaces[0].id, sid);
    assert.strictEqual(r.d.spaces[0].title, 'شب موسیقی');
    assert.strictEqual(r.d.spaces[0].speakerCards.length, 1);
    assert.strictEqual(r.d.spaces[0].speakerCards[0].username, 'alice');
    r = await call('tokenBob', 'GET', '/api/spaces/' + sid);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.joined, false);
    assert.strictEqual(r.d.vip, false);
    assert.strictEqual(r.d.space.memberCount, 1);
    assert.strictEqual((await call('tokenBob', 'GET', '/api/spaces/sp-missing')).status, 404);

    // 5) WS presence
    const alice = await wsConnect(PORT, 'tokenAlice'); sockets.push(alice);
    const bob = await wsConnect(PORT, 'tokenBob'); sockets.push(bob);
    const carol = await wsConnect(PORT, 'tokenCarol'); sockets.push(carol);

    bob.send({ type: 'space-join', spaceId: sid });
    let ev = await bob.wait(stateOf(sid));
    assert.ok(ev, 'bob gets state on join');
    assert.strictEqual(ev.space.memberCount, 2);
    assert.strictEqual(memberOf(ev, 'bob').role, 'listener');
    ev = await alice.wait(stateOf(sid));
    assert.ok(ev && ev.space.memberCount === 2, 'alice sees bob join');
    ev = await carol.wait((d) => d.type === 'spaces-updated' && d.spaces.some((x) => x.id === sid && x.memberCount === 2));
    assert.ok(ev, 'lobby list broadcast on join');

    // 6) hand raise + listener restrictions
    bob.send({ type: 'space-hand', spaceId: sid, up: true });
    ev = await alice.wait(stateOf(sid));
    assert.ok(ev && memberOf(ev, 'bob').handRaised === true, 'host sees raised hand');
    bob.send({ type: 'space-mic', spaceId: sid, on: true });
    ev = await bob.wait((d) => d.type === 'space-error' && d.spaceId === sid && /سخنران/.test(d.error));
    assert.ok(ev, 'listener cannot unmute');
    carol.send({ type: 'space-hand', spaceId: sid, up: true });
    ev = await carol.wait((d) => d.type === 'space-error' && d.spaceId === sid && /عضو این اتاق/.test(d.error));
    assert.ok(ev, 'non-member hand rejected');
    alice.send({ type: 'space-hand', spaceId: sid, username: 'bob', up: false });
    ev = await bob.wait((d) => stateOf(sid)(d) && memberOf(d, 'bob').handRaised === false);
    assert.ok(ev, 'host can dismiss a raised hand');
    bob.send({ type: 'space-hand', spaceId: sid, up: true });
    await alice.wait((d) => stateOf(sid)(d) && memberOf(d, 'bob').handRaised === true);

    // 7) promotion / demotion permissions
    bob.send({ type: 'space-invite-speaker', spaceId: sid, username: 'alice', on: true });
    ev = await bob.wait((d) => d.type === 'space-error' && d.spaceId === sid && /میزبان/.test(d.error));
    assert.ok(ev, 'non-host cannot promote');
    alice.flush();
    bob.flush();
    alice.send({ type: 'space-invite-speaker', spaceId: sid, username: 'bob', on: true });
    ev = await bob.wait((d) => d.type === 'space-promoted' && d.spaceId === sid);
    assert.ok(ev, 'bob promoted');
    ev = await alice.wait((d) => stateOf(sid)(d) && memberOf(d, 'bob').role === 'speaker');
    assert.ok(ev && ev.space.speakersCount === 2 && ev.space.listenersCount === 0, 'stage updated');
    assert.strictEqual(memberOf(ev, 'bob').handRaised, false, 'hand cleared on promote');

    // 8) mic + mute-all
    bob.send({ type: 'space-mic', spaceId: sid, on: false });
    ev = await alice.wait((d) => stateOf(sid)(d) && memberOf(d, 'bob').muted === true);
    assert.ok(ev, 'speaker muted self');
    bob.send({ type: 'space-mic', spaceId: sid, on: true });
    ev = await alice.wait((d) => stateOf(sid)(d) && memberOf(d, 'bob').muted === false);
    assert.ok(ev, 'speaker unmuted self');
    bob.send({ type: 'space-mute-all', spaceId: sid, muted: true });
    ev = await bob.wait((d) => d.type === 'space-error' && d.spaceId === sid && /میزبان/.test(d.error));
    assert.ok(ev, 'non-host cannot mute all');
    alice.send({ type: 'space-mute-all', spaceId: sid, muted: true });
    ev = await bob.wait((d) => stateOf(sid)(d) && d.space.mutedAll === true && memberOf(d, 'bob').muted === true);
    assert.ok(ev, 'mute-all mutes speakers');
    bob.send({ type: 'space-mic', spaceId: sid, on: true });
    ev = await bob.wait((d) => d.type === 'space-error' && d.spaceId === sid && /بی‌صدا/.test(d.error));
    assert.ok(ev, 'speaker cannot unmute under mute-all');
    alice.send({ type: 'space-mute-all', spaceId: sid, muted: false });
    ev = await bob.wait((d) => stateOf(sid)(d) && d.space.mutedAll === false);
    assert.ok(ev, 'mute-all lifted');

    // 9) stepdown
    alice.send({ type: 'space-stepdown', spaceId: sid });
    ev = await alice.wait((d) => d.type === 'space-error' && d.spaceId === sid && /پایان/.test(d.error));
    assert.ok(ev, 'host cannot step down');
    bob.send({ type: 'space-stepdown', spaceId: sid });
    ev = await bob.wait((d) => stateOf(sid)(d) && memberOf(d, 'bob').role === 'listener');
    assert.ok(ev, 'speaker stepped down');

    // 10) reactions
    carol.send({ type: 'space-join', spaceId: sid });
    ev = await carol.wait(stateOf(sid));
    assert.ok(ev && ev.space.memberCount === 3, 'carol joined');
    await alice.wait(stateOf(sid));
    carol.send({ type: 'space-react', spaceId: sid, emoji: '💩' });
    carol.send({ type: 'space-react', spaceId: sid, emoji: '🔥' });
    ev = await alice.wait((d) => d.type === 'space-react' && d.spaceId === sid);
    assert.ok(ev, 'reaction relayed');
    assert.strictEqual(ev.emoji, '🔥', 'invalid emoji ignored, valid relayed');
    assert.strictEqual(ev.from, 'carol');
    assert.strictEqual(ev.name, 'Carol');
    const selfReact = await carol.wait((d) => d.type === 'space-react' && d.spaceId === sid, 300);
    assert.strictEqual(selfReact, null, 'sender does not get own reaction back');

    // 11) WebRTC relay (member-to-member, size cap, no self)
    carol.send({ type: 'space-rtc', spaceId: sid, to: 'alice', data: { kind: 'offer', sdp: 'v=0' } });
    ev = await alice.wait((d) => d.type === 'space-rtc' && d.spaceId === sid);
    assert.ok(ev, 'rtc relayed');
    assert.strictEqual(ev.from, 'carol');
    assert.deepStrictEqual(ev.data, { kind: 'offer', sdp: 'v=0' });
    carol.send({ type: 'space-rtc', spaceId: sid, to: 'bob', data: { junk: 'x'.repeat(25000) } });
    carol.send({ type: 'space-rtc', spaceId: sid, to: 'carol', data: { self: true } });
    const badRtc = await bob.wait((d) => d.type === 'space-rtc' && d.spaceId === sid, 300);
    assert.strictEqual(badRtc, null, 'oversized rtc dropped');

    // 12) VIP media inside space:<id> (forced audience all + access)
    alice.send({ type: 'call:media', room: 'space:' + sid, action: 'load', itemId: 'cm-audio-1', playing: true, position: 0, audience: 'selected', audienceUsers: ['bob'] });
    ev = await carol.wait((d) => d.type === 'call:media' && d.room === 'space:' + sid && d.action === 'load');
    assert.ok(ev, 'carol receives load in space room');
    assert.strictEqual(ev.state.audience, 'all', 'space audience forced to all');
    assert.deepStrictEqual(ev.state.audienceUsers, []);
    assert.strictEqual(ev.state.itemId, 'cm-audio-1');
    ev = await alice.wait((d) => d.type === 'call:media' && d.room === 'space:' + sid && d.action === 'load', 500);
    assert.strictEqual(ev, null, 'load is not echoed to sender');
    r = await call('tokenCarol', 'GET', '/api/call-media/state?room=' + encodeURIComponent('space:' + sid));
    assert.strictEqual(r.status, 200, 'member reads space media state');
    assert.strictEqual(r.d.state.itemId, 'cm-audio-1');
    r = await call('tokenDave', 'GET', '/api/call-media/state?room=' + encodeURIComponent('space:' + sid));
    assert.strictEqual(r.status, 403, 'non-member cannot read space media state');
    bob.send({ type: 'space-join', spaceId: sid });
    ev = await bob.wait((d) => d.type === 'call:media' && d.room === 'space:' + sid && d.action === 'load');
    assert.ok(ev && ev.state.itemId === 'cm-audio-1', 'late joiner receives current media sync');
    await bob.wait(stateOf(sid));
    carol.send({ type: 'call:media', room: 'space:' + sid, action: 'pause' });
    ev = await carol.wait((d) => d.type === 'call:media-error' && d.room === 'space:' + sid && /VIP/.test(d.error));
    assert.ok(ev, 'non-VIP cannot control space media');
    alice.send({ type: 'call:media', room: 'space:' + sid, action: 'pause' });
    ev = await carol.wait((d) => d.type === 'call:media' && d.room === 'space:' + sid && d.action === 'pause');
    assert.ok(ev && ev.state.playing === false, 'host pauses space media');
    alice.send({ type: 'call:media', room: 'space:' + sid, action: 'seek', position: 3.5 });
    ev = await carol.wait((d) => d.type === 'call:media' && d.room === 'space:' + sid && d.action === 'seek');
    assert.ok(ev && Math.abs(ev.state.position - 3.5) < 0.001, 'host seeks space media');

    // 13) update title/topic + vipMusic off stops playback
    carol.send({ type: 'space-update', spaceId: sid, title: 'hack' });
    ev = await carol.wait((d) => d.type === 'space-error' && d.spaceId === sid && /میزبان/.test(d.error));
    assert.ok(ev, 'non-host cannot update room');
    alice.send({ type: 'space-update', spaceId: sid, title: '  عنوان تازه  ', topic: 'موضوع تازه' });
    ev = await carol.wait((d) => stateOf(sid)(d) && d.space.title === 'عنوان تازه' && d.space.topic === 'موضوع تازه');
    assert.ok(ev, 'title/topic updated + trimmed');
    alice.send({ type: 'space-update', spaceId: sid, vipMusic: false });
    ev = await carol.wait((d) => d.type === 'call:media' && d.room === 'space:' + sid && d.action === 'stop');
    assert.ok(ev, 'turning VIP music off stops playback');
    ev = await carol.wait((d) => stateOf(sid)(d) && d.space.vipMusic === false);
    assert.ok(ev, 'vipMusic false in state');
    r = await call('tokenCarol', 'GET', '/api/call-media/state?room=' + encodeURIComponent('space:' + sid));
    assert.strictEqual(r.d.state, null, 'media state cleared after stop');

    // 14) kick
    alice.send({ type: 'space-kick', spaceId: sid, username: 'bob' });
    ev = await bob.wait((d) => d.type === 'space-kicked' && d.spaceId === sid);
    assert.ok(ev, 'bob kicked');
    ev = await alice.wait((d) => stateOf(sid)(d) && !d.space.members.some((m) => m.username === 'bob'));
    assert.ok(ev && ev.space.memberCount === 2, 'bob removed from state');
    bob.send({ type: 'space-join', spaceId: sid });
    ev = await bob.wait((d) => d.type === 'space-error' && d.spaceId === sid && /بسته/.test(d.error));
    assert.ok(ev, 'kicked user cannot rejoin');
    r = await call('tokenBob', 'GET', '/api/call-media/state?room=' + encodeURIComponent('space:' + sid));
    assert.strictEqual(r.status, 403, 'kicked user cannot read space media state');

    // 15) host leaves → room ends for everyone
    alice.send({ type: 'space-leave', spaceId: sid });
    ev = await carol.wait((d) => d.type === 'space-ended' && d.spaceId === sid);
    assert.ok(ev, 'member gets space-ended on host leave');
    assert.strictEqual(ev.reason, 'host-left');
    assert.strictEqual(ev.title, 'عنوان تازه');
    r = await call('tokenBob', 'GET', '/api/spaces/' + sid);
    assert.strictEqual(r.status, 404, 'ended room removed');
    r = await call('tokenBob', 'GET', '/api/spaces');
    assert.deepStrictEqual(r.d.spaces, [], 'lobby empty after end');

    // 16) host disconnect cleanup + REST end rules
    r = await call('tokenAlice', 'POST', '/api/spaces', { title: 'اتاق دوم' });
    assert.strictEqual(r.status, 200);
    const sid2 = r.d.space.id;
    bob.send({ type: 'space-join', spaceId: sid2 });
    await bob.wait(stateOf(sid2));
    await alice.wait(stateOf(sid2));
    r = await call('tokenBob', 'POST', '/api/spaces/' + sid2 + '/end');
    assert.strictEqual(r.status, 403, 'non-host cannot end via REST');
    r = await call('tokenAlice', 'POST', '/api/spaces/' + sid2 + '/end');
    assert.strictEqual(r.status, 200, 'host ends via REST');
    ev = await bob.wait((d) => d.type === 'space-ended' && d.spaceId === sid2);
    assert.ok(ev && ev.reason === 'ended', 'REST end notifies members');

    r = await call('tokenAlice', 'POST', '/api/spaces', { title: 'اتاق سوم' });
    const sid3 = r.d.space.id;
    bob.send({ type: 'space-join', spaceId: sid3 });
    await bob.wait(stateOf(sid3));
    await alice.wait(stateOf(sid3));
    alice.ws.close();
    ev = await bob.wait((d) => d.type === 'space-ended' && d.spaceId === sid3, 4000);
    assert.ok(ev, 'host disconnect ends room');
    assert.strictEqual(ev.reason, 'host-left');
    r = await call('tokenBob', 'GET', '/api/spaces');
    assert.deepStrictEqual(r.d.spaces, [], 'room removed after host disconnect');
  } finally {
    for (const s of sockets) { try { s.ws.close(); } catch (e) {} }
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('spaces client wiring, version sync, theme constraints and CSP', async () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const spaces = read('public/spaces.js');
  const app = read('public/app.js');
  const css = read('public/tg/spaces.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');

  // client module surface
  assert.ok(spaces.includes('window.VXSpaces'), 'VXSpaces exported');
  for (const fn of ['function renderList', 'function openRoom', 'function close', 'function isOpen', 'function onSocketMessage', 'function onSocketOpen', 'function onSocketClose', 'function onSignal', 'function debugState']) {
    assert.ok(spaces.includes(fn), 'missing ' + fn);
  }
  assert.ok(spaces.includes("'/api/spaces'"), 'uses spaces REST API');
  assert.ok(spaces.includes("'space-join'") && spaces.includes("'space-leave'"), 'join/leave WS frames');
  for (const t of ['space-hand', 'space-invite-speaker', 'space-stepdown', 'space-mic', 'space-mute-all', 'space-update', 'space-end', 'space-kick', 'space-react', 'space-rtc']) {
    assert.ok(spaces.includes(t), 'handles ' + t);
  }
  assert.ok(spaces.includes('RTCPeerConnection'), 'WebRTC mesh');
  assert.ok(spaces.includes('getUserMedia'), 'microphone capture');
  assert.ok(spaces.includes('createMediaStreamSource') || spaces.includes('AnalyserNode') || spaces.includes('createAnalyser'), 'speaking analyser');
  assert.ok(spaces.includes("'space:' +"), 'VIP media room key');
  assert.ok(spaces.includes('vx-spaces-overlay') && spaces.includes('VX_FULL_OVERLAYS'), 'overlay registered');
  assert.ok(spaces.includes('navigator.vibrate'), 'haptic feedback');
  assert.ok(spaces.includes('textContent'), 'uses textContent for user text');
  assert.ok(!/innerHTML\s*=\s*(m|root|text|d|r|item|name|title)/i.test(spaces), 'untrusted text not via innerHTML');

  // app wiring
  assert.ok(app.includes("id: 'spaces'"), 'NAV entry');
  assert.ok(app.includes('VXSpaces.renderList(wrap)'), 'view render hook');
  assert.ok(app.includes('VXSpaces.onSocketMessage(d)'), 'WS forwarding');
  assert.ok(app.includes('/^spaces?-/.test'), 'WS forwarding includes spaces-updated');
  assert.ok(app.includes('VXSpaces.onSocketOpen()'), 'socket open hook');
  assert.ok(app.includes('VXSpaces.onSocketClose()'), 'socket close hook');
  assert.ok(app.includes('VXSpaces.onSignal(d)'), 'space media routing');
  assert.ok(app.includes("sel: '.vx-spaces-overlay'"), 'back button overlay registration');

  // server surface
  const server = read('server.js');
  assert.ok(server.includes("app.get('/api/spaces', auth"), 'list endpoint');
  assert.ok(server.includes("app.post('/api/spaces', auth"), 'create endpoint');
  assert.ok(server.includes('function spaceHandleWS(ws, username, data)'), 'WS handler');
  assert.ok(server.includes('function spaceOnDisconnect(username)'), 'disconnect cleanup');
  assert.ok(server.includes('spaceCanAccess(room') && server.includes('spaceMediaUsers(rid)'), 'call:media space patches');
  assert.ok(server.includes('SPACE_REACTION_SET') && server.includes('SPACES_MESH_MAX_SPEAKERS') && server.includes('SPACES_SFU_MAX_LISTENERS'), 'transport-based limits defined');

  // css constraints
  assert.ok(css.includes('.vx-spaces-overlay') && css.includes('.vx-space-stage'), 'styles present');
  assert.ok(css.includes('44px'), '44px targets');
  assert.ok(css.includes('prefers-reduced-motion: reduce'), 'reduced motion in CSS');
  assert.ok(!/linear-gradient|radial-gradient/.test(css), 'no gradients in spaces.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in spaces.css');
  for (const m of css.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    const val = m[1].trim();
    assert.ok(/^(var\(--tg-(glass|shadow)-|0\b|none\b|inset\b)/i.test(val), 'box-shadow token-only: ' + val);
  }

  // version sync
  assert.ok(html.includes('tg/spaces.css?v=2'), 'index links spaces.css');
  assert.ok(html.includes('spaces.js?v=2'), 'index loads spaces.js');
  assert.ok(html.includes('tg/group-info.js?v=54'), 'index loads group-info for Stage 14 space entry');
  const appNum = Number((html.match(/app\.js\?v=(\d+)/) || [])[1] || 0);
  assert.ok(appNum >= 328, 'app.js bumped to at least 328');
  const cacheN = Number((sw.match(/vortex-v(\d+)/) || [])[1] || 0);
  assert.ok(cacheN >= 499, 'SW cache bumped to at least 499');
  for (const entry of ['/tg/spaces.css?v=2', '/spaces.js?v=2', '/tg/group-info.js?v=54', '/app.js?v=' + appNum]) {
    assert.ok(sw.includes(entry), 'SHELL includes ' + entry);
  }

  // served page CSP untouched
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-spaces-csp-'));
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
    assert.ok(body.includes('spaces.js?v=2') && body.includes('tg/spaces.css?v=2'), 'served app references spaces assets');
    const js = await fetch('http://127.0.0.1:' + (PORT + 1) + '/spaces.js?v=2', { headers: { 'Sec-Fetch-Dest': 'script' } });
    assert.strictEqual(js.status, 200);
    assert.ok((js.headers.get('content-type') || '').includes('javascript'), 'spaces.js served as JS');
    const cssRes = await fetch('http://127.0.0.1:' + (PORT + 1) + '/tg/spaces.css?v=2');
    assert.strictEqual(cssRes.status, 200);
    assert.ok((cssRes.headers.get('content-type') || '').includes('text/css'), 'spaces.css served as CSS');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});
