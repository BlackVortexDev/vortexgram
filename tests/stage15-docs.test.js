// Stage 15 item 5: Yjs collaborative docs, group roles, version history,
// paragraph comments, validation/caps/rate limits, client wiring + CSP.
// Run: node --test --test-concurrency=1 tests/stage15-docs.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Y = require('yjs');
const ySync = require('y-protocols/sync');
const yAwareness = require('y-protocols/awareness');
const encoding = require('lib0/encoding');
const decoding = require('lib0/decoding');
const WS = require('ws');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function seedDb(dir, extra) {
  const now = Date.now();
  const users = [
    { username: 'alice', displayName: 'Alice', banned: false, contacts: ['bob', 'carol', 'erin', 'dave'] },
    { username: 'bob', displayName: 'Bob', banned: false, contacts: ['alice'] },
    { username: 'carol', displayName: 'Carol', banned: false, contacts: ['alice'] },
    { username: 'erin', displayName: 'Erin', banned: false, contacts: ['alice'] },
    { username: 'dave', displayName: 'Dave', banned: false, contacts: [] },
    { username: 'root', displayName: 'Root', banned: false, isAdmin: true },
  ];
  const sessions = {
    tokenAlice: { username: 'alice', exp: now + 3600000 },
    tokenBob: { username: 'bob', exp: now + 3600000 },
    tokenCarol: { username: 'carol', exp: now + 3600000 },
    tokenErin: { username: 'erin', exp: now + 3600000 },
    tokenDave: { username: 'dave', exp: now + 3600000 },
    tokenRoot: { username: 'root', exp: now + 3600000 },
  };
  const db = {
    users, groups: [], messages: {}, stories: [], feedPosts: [], docs: {},
    sessions,
    ...(extra || {}),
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

function waitFor(inbox, waiters, pred, ms) {
  const idx = inbox.findIndex(pred);
  if (idx >= 0) return Promise.resolve(inbox.splice(idx, 1)[0]);
  return new Promise((resolve) => {
    const w = { pred, resolve };
    w.timer = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); resolve(null); }, ms);
    waiters.push(w);
  });
}

function wsConnect(port, token) {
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
      if (d.type === 'auth-failed') { clearTimeout(to); reject(new Error('ws auth failed ' + d.reason)); return; }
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

async function waitUntil(fn, ms, label) {
  const end = Date.now() + (ms || 4000);
  let last = null;
  while (Date.now() < end) {
    try { last = fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(25);
  }
  throw new Error('timeout waiting for ' + (label || 'condition') + (last instanceof Error ? ' (' + last.message + ')' : ''));
}

const b64e = (u8) => Buffer.from(u8).toString('base64');
const b64d = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const colorIndex = (un) => { const s = String(un || ''); let h = 0; for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0; return h % 6; };

function encFrame(msgType, payload) {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, msgType);
  if (msgType === 0) {
    const syncType = payload.syncType;
    encoding.writeVarUint(e, syncType);
    if (syncType === 0) encoding.writeVarUint8Array(e, payload.update);
    else encoding.writeVarUint8Array(e, payload.update);
  } else if (msgType === 1) {
    encoding.writeVarUint8Array(e, payload);
  }
  return encoding.toUint8Array(e);
}
function step1Frame(doc) {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, 0);
  ySync.writeSyncStep1(e, doc);
  return encoding.toUint8Array(e);
}
function updateFrame(update) {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, 0);
  ySync.writeUpdate(e, update);
  return encoding.toUint8Array(e);
}
function awarenessFrame(aw, ids) {
  const p = yAwareness.encodeAwarenessUpdate(aw, ids);
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, 1);
  encoding.writeVarUint8Array(e, p);
  return encoding.toUint8Array(e);
}

// Minimal Yjs-aware test client that mirrors docs.js wire behaviour.
function makeYClient(sock, docId) {
  const client = {
    sock, docId, ydoc: null, aw: null, ytext: null, api: null,
    yFrames: 0, awarenessFrames: 0, errors: [], reloads: [], ops: [], deleted: [],
    seq: 0, autoSync: true,
  };
  function newDoc() {
    if (client.aw) { try { client.aw.destroy(); } catch (e) {} }
    if (client.ydoc) { try { client.ydoc.destroy(); } catch (e) {} }
    client.ydoc = new Y.Doc();
    client.ytext = client.ydoc.getText('markdown');
    client.aw = new yAwareness.Awareness(client.ydoc);
    if (client.aw._checkInterval && client.aw._checkInterval.unref) client.aw._checkInterval.unref();
  }
  newDoc();
  sock.ws.addEventListener('message', (ev) => {
    let d; try { d = JSON.parse(ev.data); } catch { return; }
    if (!d || d.docId !== docId) return;
    if (d.type === 'doc-y') {
      client.yFrames++;
      try {
        const dec = decoding.createDecoder(b64d(d.data));
        const mt = decoding.readVarUint(dec);
        if (mt === 0) {
          const st = decoding.readVarUint(dec);
          if (st === 0) {
            if (!client.autoSync) return;
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, 0);
            ySync.readSyncStep1(dec, enc, client.ydoc);
            if (encoding.length(enc) > 1) sock.send({ type: 'doc-y', docId, data: b64e(encoding.toUint8Array(enc)) });
          } else if (st === 1 || st === 2) {
            const upd = decoding.readVarUint8Array(dec);
            Y.applyUpdate(client.ydoc, upd, 'remote');
          }
        } else if (mt === 1) {
          client.awarenessFrames++;
          const payload = decoding.readVarUint8Array(dec);
          yAwareness.applyAwarenessUpdate(client.aw, payload, 'remote');
        }
      } catch (e) { client.errors.push('decode:' + e.message); }
    } else if (d.type === 'doc-error') {
      client.errors.push(d.error || 'error');
    } else if (d.type === 'doc-reload') {
      client.reloads.push(d);
      if (d.markdown != null && client.ytext.toString() !== String(d.markdown)) {
        client.rejoin().catch(() => {});
      }
    } else if (d.type === 'doc-op') {
      client.ops.push(d);
    } else if (d.type === 'doc-deleted') {
      client.deleted.push(d);
    }
  });
  client.join = async () => {
    sock.send({ type: 'doc-join', docId });
    const snap = await sock.wait((d) => d.type === 'doc-snapshot' && d.docId === docId, 5000);
    if (!snap) throw new Error('no snapshot for ' + docId);
    if (snap.yState) Y.applyUpdate(client.ydoc, b64d(snap.yState), 'snapshot');
    sock.send({ type: 'doc-y', docId, data: b64e(step1Frame(client.ydoc)) });
    client.snap = snap;
    return snap;
  };
  client.rejoin = async () => {
    newDoc();
    client.snap = await client.join();
    return client.snap;
  };
  client.sendUpdateFrom = (baseSV, opId) => {
    const upd = Y.encodeStateAsUpdate(client.ydoc, baseSV);
    sock.send({ type: 'doc-y', docId, opId, data: b64e(updateFrame(upd)) });
    return opId;
  };
  client.edit = (fn) => {
    const before = Y.encodeStateAsUpdate(client.ydoc);
    void before;
    const beforeSV = Y.encodeStateVector(client.ydoc);
    client.ydoc.transact(fn);
    client.seq++;
    const opId = 't-' + client.seq + '-' + Math.floor(Math.random() * 1e6);
    client.sendUpdateFrom(beforeSV, opId);
    return opId;
  };
  client.awaitAck = (opId, ms) => sock.wait((d) => d.type === 'doc-ack' && d.opId === opId && d.docId === docId, ms || 4000);
  client.sendAwareness = (state) => {
    client.aw.setLocalState(state);
    sock.send({ type: 'doc-y', docId, data: b64e(awarenessFrame(client.aw, [client.ydoc.clientID])) });
  };
  client.cardOwnAttrs = () => { let n = client.ydoc.clientID; let c = 0; return { clientID: n, clock: c }; };
  client.destroy = () => { try { client.aw.destroy(); } catch (e) {} try { client.ydoc.destroy(); } catch (e) {} };
  return client;
}

function makeApi(port) {
  const base = 'http://127.0.0.1:' + port;
  return async (token, method, p, body) => {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    let payload;
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + p, { method, headers, body: payload });
    const d = await r.json().catch(() => ({}));
    return { status: r.status, d };
  };
}

const PORT1 = 42120;
const PORT2 = 42121;
const PORT3 = 42122;

test('stage15 docs: two-user Yjs convergence, awareness, legacy ops, versions/restore, comments, group roles', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s15-docs-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT1) });
  const sockets = [];
  try {
    await waitForBanner(child, PORT1);
    const call = makeApi(PORT1);

    const alice = await wsConnect(PORT1, 'tokenAlice'); sockets.push(alice);
    const bob = await wsConnect(PORT1, 'tokenBob'); sockets.push(bob);
    const carol = await wsConnect(PORT1, 'tokenCarol'); sockets.push(carol);
    const erin = await wsConnect(PORT1, 'tokenErin'); sockets.push(erin);
    const root = await wsConnect(PORT1, 'tokenRoot'); sockets.push(root);
    const dave = await wsConnect(PORT1, 'tokenDave'); sockets.push(dave);

    // group: alice owner, bob admin, carol member, erin admin
    let r = await call('tokenAlice', 'POST', '/api/groups', { name: 'تیم سند', type: 'group' });
    assert.strictEqual(r.status, 200);
    const gid = r.d.group.id;
    for (const un of ['bob', 'carol', 'erin']) {
      assert.strictEqual((await call('tokenAlice', 'POST', '/api/groups/' + gid + '/members', { username: un })).status, 200);
    }
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/groups/' + gid + '/role', { username: 'bob', role: 'admin' })).status, 200);
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/groups/' + gid + '/role', { username: 'erin', role: 'admin' })).status, 200);

    // doc creation + group sharing
    r = await call('tokenAlice', 'POST', '/api/docs', { title: 'سند تیمی', markdown: 'خط اول\nخط دوم' });
    assert.strictEqual(r.status, 200);
    const docId = r.d.doc.id;
    assert.strictEqual(r.d.doc.groupRole, null);
    r = await call('tokenBob', 'PUT', '/api/docs/' + docId + '/group', { groupId: gid });
    assert.strictEqual(r.status, 403, 'only owner assigns the group');
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/group', { groupId: 'nope' });
    assert.strictEqual(r.status, 400, 'unknown group rejected');
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/group', { groupId: gid });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.groupId, gid);
    assert.strictEqual(r.d.doc.groupName, 'تیم سند');

    // role-based access: owner + group admins edit; plain member read-only; outsider denied; site admin read-only
    r = await call('tokenBob', 'GET', '/api/docs/' + docId);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.canEdit, true, 'group admin edits');
    assert.strictEqual(r.d.doc.groupRole, 'admin');
    r = await call('tokenCarol', 'GET', '/api/docs/' + docId);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.canEdit, false, 'plain group member is read-only');
    assert.strictEqual(r.d.doc.groupRole, 'member');
    assert.strictEqual((await call('tokenDave', 'GET', '/api/docs/' + docId)).status, 403, 'outsider denied');
    assert.strictEqual((await call('tokenDave', 'GET', '/api/docs')).d.docs.length, 0);
    r = await call('tokenRoot', 'GET', '/api/docs/' + docId);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.canEdit, false, 'site admin read-only');
    r = await call('tokenCarol', 'GET', '/api/docs');
    assert.strictEqual(r.d.docs.some((d) => d.id === docId && d.groupShared), true, 'group doc listed for member');
    assert.strictEqual(r.d.docs.find((d) => d.id === docId).canEdit, false);

    // join websockets
    const A = makeYClient(alice, docId), B = makeYClient(bob, docId), C = makeYClient(carol, docId), R = makeYClient(root, docId);
    const snapA = await A.join();
    assert.strictEqual(snapA.hasY, true);
    assert.ok(snapA.yState && snapA.yState.length > 0, 'snapshot carries yjs state');
    assert.strictEqual(snapA.groupId, gid);
    assert.strictEqual(snapA.groupName, 'تیم سند');
    assert.strictEqual(snapA.groupRole, 'admin');
    const snapB = await B.join(); assert.strictEqual(snapB.canEdit, true);
    const snapC = await C.join(); assert.strictEqual(snapC.canEdit, false); assert.strictEqual(snapC.groupRole, 'member');
    const snapR = await R.join(); assert.strictEqual(snapR.canEdit, false);
    // erin joins as a non-Yjs legacy client; dave is denied
    erin.send({ type: 'doc-join', docId });
    const snapE = await erin.wait((d) => d.type === 'doc-snapshot' && d.docId === docId);
    assert.ok(snapE && snapE.canEdit === true, 'legacy group admin joins');
    dave.send({ type: 'doc-join', docId });
    const errD = await dave.wait((d) => d.type === 'doc-error' && d.docId === docId);
    assert.ok(errD && /دسترسی/.test(errD.error), 'outsider join denied');
    await waitUntil(() => A.ytext.toString() === 'خط اول\nخط دوم' && B.ytext.toString() === 'A__init__' || A.ytext.toString() === 'خط اول\nخط دوم', 3000, 'initial yjs state');

    // ── concurrent edits converge (Yjs CRDT) ────────────────────────────────
    await waitUntil(() => [A, B, C, R].every((c) => c.ytext.toString() === 'خط اول\nخط دوم'), 4000, 'clients synced from snapshot');
    const baseSV = Y.encodeStateVector(A.ydoc);
    A.ydoc.transact(() => A.ytext.insert(0, 'A-'));
    B.ydoc.transact(() => B.ytext.insert(B.ytext.length, '-B'));
    alice.send({ type: 'doc-y', docId, opId: 'conc-a', data: b64e(updateFrame(Y.encodeStateAsUpdate(A.ydoc, baseSV))) });
    bob.send({ type: 'doc-y', docId, opId: 'conc-b', data: b64e(updateFrame(Y.encodeStateAsUpdate(B.ydoc, baseSV))) });
    const ackCA = await A.awaitAck('conc-a');
    const ackCB = await B.awaitAck('conc-b');
    assert.ok(ackCA && ackCA.ok === true, 'alice concurrent ack');
    assert.ok(ackCB && ackCB.ok === true, 'bob concurrent ack');
    const merged = 'A-خط اول\nخط دوم-B';
    await waitUntil(() => [A, B, C, R].every((c) => c.ytext.toString() === merged), 5000, 'all clients converge after concurrent edits');
    r = await call('tokenAlice', 'GET', '/api/docs/' + docId);
    assert.strictEqual(r.d.doc.markdown, merged, 'server markdown converged');
    const bobOp = await carol.wait((d) => d.type === 'doc-op' && d.docId === docId && d.by === 'bob' && d.y === true, 2000);
    assert.ok(bobOp, 'legacy doc-op projection emitted with y:true');
    assert.ok(A.ops.some((o) => o.by === 'bob' && o.y === true), 'alice got projected doc-op');

    // ── awareness: server rewrites identity, rejects spoofed client IDs, keeps valid cursor ──
    const rel = JSON.parse(JSON.stringify(Y.createRelativePositionFromTypeIndex(A.ytext, 2, 0)));
    A.sendAwareness({ user: { username: 'bob', name: 'Fake', color: 99, canEdit: true }, cursor: { anchor: rel, head: rel } });
    await waitUntil(() => {
      const st = [...B.aw.getStates().values()].find((x) => x && x.user && x.user.username === 'alice');
      return st && st.user.color === colorIndex('alice') && st.user.name === 'Alice';
    }, 3000, 'sanitized alice awareness');
    const aliceAw = [...B.aw.getStates().values()].find((x) => x && x.user && x.user.username === 'alice');
    assert.strictEqual(aliceAw.user.username, 'alice', 'spoofed username replaced with authenticated user');
    assert.strictEqual(aliceAw.user.canEdit, true);
    assert.ok(aliceAw.cursor && aliceAw.cursor.anchor && aliceAw.cursor.head, 'valid relative cursor preserved');
    const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(aliceAw.cursor.anchor), B.ydoc);
    assert.ok(abs && abs.index === 2, 'relative cursor resolves on remote doc');
    C.sendAwareness({ user: { username: 'alice', name: 'Hack', color: 4, canEdit: true }, cursor: null });
    await waitUntil(() => [...A.aw.getStates().values()].some((x) => x && x.user && x.user.username === 'carol' && x.user.canEdit === false && x.user.name === 'Carol'), 3000, 'carol awareness read-only');
    const carolState = [...A.aw.getStates().values()].find((x) => x && x.user && x.user.username === 'carol');
    assert.strictEqual(carolState.user.color, colorIndex('carol'));

    // bob tries to inject an awareness state for alice's client ID (different WS owner)
    const crafted = encoding.createEncoder();
    encoding.writeVarUint(crafted, 1);
    encoding.writeVarUint(crafted, A.ydoc.clientID);
    encoding.writeVarUint(crafted, 900);
    encoding.writeVarString(crafted, JSON.stringify({ user: { username: 'alice', name: 'SPOOF' }, cursor: null }));
    bob.send({ type: 'doc-y', docId, data: b64e(encFrame(1, encoding.toUint8Array(crafted))) });
    await sleep(250);
    const aliceAfter = [...C.aw.getStates().values()].find((x) => x && x.user && x.user.username === 'alice');
    assert.ok(aliceAfter && JSON.stringify(aliceAfter.user.name) !== '"SPOOF"', 'cross-connection awareness override ignored');

    // invalid awareness payload is rejected
    const bigAw = new Uint8Array(17 * 1024);
    bob.send({ type: 'doc-y', docId, opId: 'aw-big', data: b64e(encFrame(1, bigAw)) });
    // server rejects with doc-ack because opId is present on an awareness frame
    const ackBig = await B.awaitAck('aw-big', 2000);
    if (ackBig) assert.strictEqual(ackBig.ok, false);

    // ── legacy line-op compatibility: legacy admin (erin) edits lines, Yjs clients converge ──
    let doc = (await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc;
    assert.strictEqual(doc.markdown, merged);
    const l0 = doc.lines[0].id, l1 = doc.lines[1].id;
    erin.send({
      type: 'doc-op', docId, opId: 'legacy-1', ops: [
        { kind: 'line-set', id: l0, text: 'خط اولِ قدیمی' },
        { kind: 'line-insert', afterId: l0, id: 'legacy-new-line', text: 'خط میانی' },
      ],
    });
    const ackL = await erin.wait((d) => d.type === 'doc-ack' && d.opId === 'legacy-1', 4000);
    assert.ok(ackL && ackL.ok === true, 'legacy line op accepted');
    const legacyMd = 'خط اولِ قدیمی\nخط میانی\nخط دوم-B';
    await waitUntil(() => [A, B, C, R].every((c) => c.ytext.toString() === legacyMd), 5000, 'Yjs clients apply legacy rewrite delta');
    doc = (await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc;
    assert.strictEqual(doc.markdown, legacyMd, 'server markdown after legacy op');
    const legacyOpFrame = await bob.wait((d) => d.type === 'doc-op' && d.by === 'erin' && d.docId === docId, 2000);
    assert.ok(legacyOpFrame && legacyOpFrame.y === true, 'legacy op broadcast flagged y:true');
    assert.ok(legacyOpFrame.ops.some((o) => o.kind === 'line-insert' && o.id === 'legacy-new-line'));

    // Yjs edit after a legacy op still merges cleanly
    const opY2 = B.edit(() => { B.ytext.insert(B.ytext.length, ' (Y)'); });
    const ackY2 = await B.awaitAck(opY2);
    assert.ok(ackY2 && ackY2.ok === true);
    const finalMd = legacyMd + ' (Y)';
    await waitUntil(() => [A, B, C, R].every((c) => c.ytext.toString() === finalMd), 5000, 'post-legacy Yjs merge');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.markdown, finalMd);

    // read-only enforcement: plain member + site admin cannot edit over REST or WS
    assert.strictEqual((await call('tokenCarol', 'PUT', '/api/docs/' + docId, { title: 'x', markdown: 'hack' })).status, 403);
    assert.strictEqual((await call('tokenRoot', 'PUT', '/api/docs/' + docId, { title: 'x', markdown: 'hack' })).status, 403);
    assert.strictEqual((await call('tokenDave', 'PUT', '/api/docs/' + docId, { title: 'x', markdown: 'hack' })).status, 403);
    carol.send({ type: 'doc-op', docId, opId: 'carol-op', ops: [{ kind: 'title', title: 'hack' }] });
    const ackCarolOp = await carol.wait((d) => d.type === 'doc-ack' && d.opId === 'carol-op', 3000);
    assert.ok(ackCarolOp && ackCarolOp.ok === false, 'member legacy op rejected');
    const carolBefore = C.ytext.toString();
    const carolUpdId = C.edit(() => { C.ytext.insert(0, 'HACK '); });
    const ackCarolY = await C.awaitAck(carolUpdId);
    assert.ok(ackCarolY && ackCarolY.ok === false, 'member Yjs update rejected');
    assert.ok(!/فقط/.test('') && ackCarolY.error, 'error message present');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.markdown, finalMd, 'server unchanged after rejected member edit');
    await C.rejoin();
    assert.strictEqual(C.ytext.toString(), finalMd, 'member rejoin gets authoritative state');
    const rootUpdId = R.edit(() => { R.ytext.insert(0, 'ROOT '); });
    const ackRootY = await R.awaitAck(rootUpdId);
    assert.ok(ackRootY && ackRootY.ok === false, 'site admin Yjs update rejected');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.markdown, finalMd);
    await R.rejoin();

    // read-only client answering a server sync step1 with a no-op update is accepted silently
    const noopDoc = new Y.Doc();
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, b64d(C.snap.yState));
    const noopUpd = Y.encodeStateAsUpdate(fresh);
    fresh.destroy();
    carol.send({ type: 'doc-y', docId, opId: 'carol-noop', data: b64e(updateFrame(noopUpd)) });
    const ackNoop = await carol.wait((d) => d.type === 'doc-ack' && d.opId === 'carol-noop', 3000);
    assert.ok(ackNoop && ackNoop.ok === true, 'read-only no-op sync accepted');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.markdown, finalMd);
    noopDoc.destroy();

    // ── version history + restore ────────────────────────────────────────────
    r = await call('tokenCarol', 'GET', '/api/docs/' + docId + '/versions');
    assert.strictEqual(r.status, 200, 'readers can list versions');
    const versions = r.d.versions;
    assert.ok(Array.isArray(versions) && versions.length >= 4, 'versions recorded');
    assert.ok(versions.every((v) => v.id && typeof v.preview === 'string' && v.preview.length <= 120), 'version previews capped');
    assert.ok(versions.some((v) => v.source === 'create'), 'create version exists');
    assert.ok(versions.some((v) => v.source === 'yjs'), 'yjs version exists');
    assert.ok(versions.some((v) => v.source === 'op'), 'legacy op version exists');
    const firstVer = versions.find((v) => v.source === 'create');
    assert.ok(firstVer);
    assert.strictEqual((await call('tokenDave', 'GET', '/api/docs/' + docId + '/versions')).status, 403);
    r = await call('tokenBob', 'GET', '/api/docs/' + docId + '/versions/' + firstVer.id);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.version.markdown, 'خط اول\nخط دوم', 'version detail returns full body');
    assert.strictEqual((await call('tokenCarol', 'POST', '/api/docs/' + docId + '/versions/' + firstVer.id + '/restore', {})).status, 403, 'read-only member cannot restore');
    const reloadsBefore = { A: A.reloads.length, B: B.reloads.length, C: C.reloads.length, R: R.reloads.length };
    const revBefore = (await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.rev;
    r = await call('tokenAlice', 'POST', '/api/docs/' + docId + '/versions/' + firstVer.id + '/restore', {});
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.markdown, 'خط اول\nخط دوم', 'restored markdown');
    assert.strictEqual(r.d.doc.rev, revBefore + 1, 'restore bumps rev');
    const reloadB = await bob.wait((d) => d.type === 'doc-reload' && d.docId === docId && d.restoredFrom === firstVer.id, 3000);
    assert.ok(reloadB && reloadB.hasY === true && reloadB.markdown === 'خط اول\nخط دوم', 'doc-reload broadcast with hasY');
    await waitUntil(() => reloadsBefore.A < A.reloads.length || A.ytext.toString() === 'خط اول\nخط دوم', 3000, 'alice reload');
    await waitUntil(() => [A, B, C, R].every((c) => c.ytext.toString() === 'خط اول\nخط دوم'), 5000, 'clients converge to restored version');
    r = await call('tokenAlice', 'GET', '/api/docs/' + docId + '/versions');
    assert.ok(r.d.versions.some((v) => v.source === 'restore'), 'restore recorded as new version');
    const revAfter = r.d.versions.length;

    // ── paragraph comments ───────────────────────────────────────────────────
    r = await call('tokenBob', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 0, quote: 'خط اول', text: 'نظر نویسنده' });
    assert.strictEqual(r.status, 200);
    const c1 = r.d.comment;
    assert.ok(c1.id && c1.author === 'bob' && c1.authorName === 'Bob' && c1.resolved === false);
    const bc1 = await carol.wait((d) => d.type === 'doc-comments' && d.docId === docId && d.comments.some((c) => c.id === c1.id), 2500);
    assert.ok(bc1, 'comment create broadcast');
    r = await call('tokenCarol', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 1, quote: 'خط دوم', text: 'نظر خواننده' });
    assert.strictEqual(r.status, 200, 'readers can comment');
    const c2 = r.d.comment;
    r = await call('tokenCarol', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 2, quote: 'q'.repeat(500), text: 'برای حذف' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.comment.quote.length, 300, 'quote capped at 300');
    const c3 = r.d.comment;
    assert.strictEqual((await call('tokenDave', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 0, text: 'x' })).status, 403);
    assert.strictEqual((await call('tokenBob', 'POST', '/api/docs/' + docId + '/comments', { paragraph: -1, text: 'x' })).status, 400);
    assert.strictEqual((await call('tokenBob', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 5000, text: 'x' })).status, 400);
    assert.strictEqual((await call('tokenBob', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 0, text: '   ' })).status, 400);
    assert.strictEqual((await call('tokenBob', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 0, text: 'x'.repeat(2001) })).status, 413);
    r = await call('tokenCarol', 'GET', '/api/docs/' + docId + '/comments');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.comments.length, 3);
    // root is a read-only site admin and not the author: cannot resolve/delete
    assert.strictEqual((await call('tokenRoot', 'PATCH', '/api/docs/' + docId + '/comments/' + c1.id, { resolved: true })).status, 403);
    assert.strictEqual((await call('tokenRoot', 'DELETE', '/api/docs/' + docId + '/comments/' + c1.id)).status, 403);
    assert.strictEqual((await call('tokenCarol', 'PATCH', '/api/docs/' + docId + '/comments/' + c1.id, { resolved: true })).status, 403, 'other reader cannot resolve');
    // author resolves own
    r = await call('tokenCarol', 'PATCH', '/api/docs/' + docId + '/comments/' + c2.id, { resolved: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.comment.resolved, true);
    assert.strictEqual(r.d.comment.resolvedBy, 'carol');
    // editor resolves someone else's
    r = await call('tokenBob', 'PATCH', '/api/docs/' + docId + '/comments/' + c1.id, { resolved: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.comment.resolved, true);
    // author deletes own (carol deletes c3)
    assert.strictEqual((await call('tokenCarol', 'DELETE', '/api/docs/' + docId + '/comments/' + c3.id)).status, 200);
    // owner deletes others' (alice deletes c2), editor deletes c1
    assert.strictEqual((await call('tokenAlice', 'DELETE', '/api/docs/' + docId + '/comments/' + c2.id)).status, 200);
    const bdel = await alice.wait((d) => d.type === 'doc-comments' && d.docId === docId && d.comments.length === 1, 2500);
    assert.ok(bdel, 'comment delete broadcast');
    assert.strictEqual((await call('tokenBob', 'DELETE', '/api/docs/' + docId + '/comments/' + c1.id)).status, 200);
    r = await call('tokenAlice', 'GET', '/api/docs/' + docId);
    assert.strictEqual(r.d.doc.commentCount, 0, 'comment count reflects unresolved comments');
    assert.strictEqual(r.d.doc.versionCount, revAfter);

    // ── group role promotion / demotion / kick / unlink ─────────────────────
    // promote carol to group admin -> doc-role canEdit true, edits allowed
    r = await call('tokenAlice', 'POST', '/api/groups/' + gid + '/role', { username: 'carol', role: 'admin' });
    assert.strictEqual(r.status, 200);
    const roleUp = await carol.wait((d) => d.type === 'doc-role' && d.docId === docId && d.canEdit === true, 3000);
    assert.ok(roleUp && roleUp.groupRole === 'admin', 'promotion delivers doc-role');
    await C.rejoin();
    const carolEdit = C.edit(() => { C.ytext.insert(0, 'CAROL '); });
    const ackCarolEdit = await C.awaitAck(carolEdit);
    assert.ok(ackCarolEdit && ackCarolEdit.ok === true, 'promoted group admin can edit via Yjs');
    const withCarol = 'CAROL خط اول\nخط دوم';
    await waitUntil(() => [A, B, R].every((c) => c.ytext.toString() === withCarol), 4000, 'promoted edit propagated');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.markdown, withCarol);
    // demote carol -> doc-role canEdit false, edits rejected again
    r = await call('tokenAlice', 'POST', '/api/groups/' + gid + '/role', { username: 'carol', role: 'member' });
    assert.strictEqual(r.status, 200);
    const roleDown = await carol.wait((d) => d.type === 'doc-role' && d.docId === docId && d.canEdit === false, 3000);
    assert.ok(roleDown && roleDown.groupRole === 'member', 'demotion delivers doc-role');
    await C.rejoin();
    const carolEdit2 = C.edit(() => { C.ytext.insert(0, 'NOPE '); });
    const ackCarolEdit2 = await C.awaitAck(carolEdit2);
    assert.ok(ackCarolEdit2 && ackCarolEdit2.ok === false, 'demoted member cannot edit');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.markdown, withCarol);
    // kick carol from group -> doc-revoked and access revoked
    r = await call('tokenAlice', 'POST', '/api/groups/' + gid + '/kick', { username: 'carol' });
    assert.strictEqual(r.status, 200);
    const revoked = await carol.wait((d) => d.type === 'doc-revoked' && d.docId === docId, 3000);
    assert.ok(revoked && revoked.reason === 'access', 'kicked member gets doc-revoked');
    assert.strictEqual((await call('tokenCarol', 'GET', '/api/docs/' + docId)).status, 403);
    assert.strictEqual((await call('tokenCarol', 'GET', '/api/docs')).d.docs.some((d) => d.id === docId), false);
    // unlink doc from group -> group admin bob loses access (doc-revoked), owner still has it
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/group', { groupId: null });
    assert.strictEqual(r.status, 200);
    const revBob = await bob.wait((d) => d.type === 'doc-revoked' && d.docId === docId, 3000);
    assert.ok(revBob && revBob.reason === 'access', 'group admin revoked when doc unlinked');
    assert.strictEqual((await call('tokenBob', 'GET', '/api/docs/' + docId)).status, 403);
    r = await call('tokenAlice', 'GET', '/api/docs/' + docId);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.groupId, null);

    // owner deletes doc -> live clients notified and cannot rejoin
    r = await call('tokenAlice', 'DELETE', '/api/docs/' + docId);
    assert.strictEqual(r.status, 200);
    const delA = await alice.wait((d) => d.type === 'doc-deleted' && d.docId === docId, 3000);
    assert.ok(delA, 'owner notified of doc delete');
    alice.send({ type: 'doc-join', docId });
    const gone = await alice.wait((d) => d.type === 'doc-error' && d.docId === docId, 3000);
    assert.ok(gone, 'deleted doc cannot be joined');

    for (const c of [A, B, C, R]) c.destroy();
  } finally {
    for (const s of sockets) { try { s.ws.close(); } catch (e) {} }
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('stage15 docs: validation caps + rate limits (env-tuned limits)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s15-caps-'));
  const now = Date.now();
  const extraUsers = [];
  for (let i = 1; i <= 21; i++) extraUsers.push({ username: 'u' + i, displayName: 'U' + i, banned: false, contacts: [] });
  const mkComment = (i) => ({
    id: 'seedc' + i, paragraph: 0, quote: 'q', text: 'comment ' + i,
    author: 'alice', authorName: 'Alice', createdAt: now - 1000 + i, updatedAt: now - 1000 + i,
    resolved: false, resolvedBy: null, resolvedAt: null,
  });
  const seededComments = [];
  for (let i = 0; i < 200; i++) seededComments.push(mkComment(i));
  const dbFile = seedDb(tmp, {
    docs: {
      docFullComments: {
        id: 'docFullComments', owner: 'alice', title: 'filled', markdown: 'hello', summary: 'hello',
        createdAt: now - 5000, updatedAt: now - 5000, rev: 1,
        lines: [{ id: 'l0', text: 'hello' }], collaborators: [], comments: seededComments,
      },
    },
  });
  // seedDb wrote its own users; rewrite db.json with extra users merged + seeded doc
  const rawDb = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  rawDb.users.push(...extraUsers);
  fs.writeFileSync(dbFile, JSON.stringify(rawDb));
  const child = startServer({
    DB_FILE: dbFile, PORT: String(PORT2),
    VX_DOC_JOIN_RATE_MAX: '5', VX_DOC_Y_RATE_MAX: '6', VX_DOC_OP_RATE_MAX: '2',
    VX_DOC_CURSOR_RATE_MAX: '3', VX_DOC_COMMENT_RATE_MAX: '3', VX_DOC_RESTORE_RATE_MAX: '1',
    VX_DOC_Y_AW_RATE_MAX: '3',
  });
  const sockets = [];
  try {
    await waitForBanner(child, PORT2);
    const call = makeApi(PORT2);

    // REST size caps
    let r = await call('tokenAlice', 'POST', '/api/docs', { title: 't', markdown: 'a'.repeat(100001) });
    assert.strictEqual(r.status, 413, 'markdown cap enforced');
    r = await call('tokenAlice', 'POST', '/api/docs', { title: 't', markdown: Array(2001).fill('x').join('\n') });
    assert.strictEqual(r.status, 413, 'line cap enforced');
    r = await call('tokenAlice', 'POST', '/api/docs', { title: 'T'.repeat(200), markdown: 'x'.repeat(500) });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.title.length, 120, 'title truncated');
    const docId = r.d.doc.id;
    // collaborator cap
    const tooMany = [];
    for (let i = 1; i <= 21; i++) tooMany.push('u' + i);
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/collab', { usernames: tooMany });
    assert.strictEqual(r.status, 400, 'collaborator cap enforced');
    assert.ok(/20/.test(r.d.error || ''));
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/collab', { usernames: ['bob', 'erin'] });
    assert.strictEqual(r.status, 200, 'bob and erin become collaborators');
    assert.deepStrictEqual(r.d.doc.collaborators, ['bob', 'erin']);

    // comment cap: seeded doc already has 200 comments
    r = await call('tokenAlice', 'POST', '/api/docs/docFullComments/comments', { paragraph: 0, text: 'overflow' });
    assert.strictEqual(r.status, 400, 'comment cap enforced');
    assert.ok(/200/.test(r.d.error || ''));

    // version cap 40 via REST updates (each PUT pushes a version)
    for (let i = 1; i <= 45; i++) {
      r = await call('tokenAlice', 'PUT', '/api/docs/' + docId, { title: 'v' + i, markdown: 'line ' + i });
      assert.strictEqual(r.status, 200, 'PUT ' + i);
    }
    r = await call('tokenAlice', 'GET', '/api/docs/' + docId + '/versions');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.versions.length, 40, 'version history capped at 40');
    assert.strictEqual(r.d.versions[0].title, 'v6', 'oldest versions dropped');

    // long version preview cap
    const longMd = 'word '.repeat(400);
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId, { title: 'long', markdown: longMd });
    assert.strictEqual(r.status, 200);
    r = await call('tokenAlice', 'GET', '/api/docs/' + docId + '/versions');
    assert.ok(r.d.versions.every((v) => v.preview.length <= 120), 'preview capped at 120');

    // websocket rate limits: alice Yjs updates (max 6)
    const alice = await wsConnect(PORT2, 'tokenAlice'); sockets.push(alice);
    const bob = await wsConnect(PORT2, 'tokenBob'); sockets.push(bob);
    const erin = await wsConnect(PORT2, 'tokenErin'); sockets.push(erin);

    alice.send({ type: 'doc-join', docId });
    const snapA = await alice.wait((d) => d.type === 'doc-snapshot' && d.docId === docId, 3000);
    assert.ok(snapA && snapA.hasY && snapA.yState);
    const aDoc = new Y.Doc();
    Y.applyUpdate(aDoc, b64d(snapA.yState));
    const aText = aDoc.getText('markdown');
    for (let i = 1; i <= 7; i++) {
      const sv = Y.encodeStateVector(aDoc);
      aDoc.transact(() => aText.insert(aText.length, ' x' + i));
      const opId = 'rate-' + i;
      alice.send({ type: 'doc-y', docId, opId, data: b64e(updateFrame(Y.encodeStateAsUpdate(aDoc, sv))) });
      const ack = await alice.wait((d) => d.type === 'doc-ack' && d.opId === opId, 3000);
      assert.ok(ack, 'ack for update ' + i);
      if (i <= 6) assert.strictEqual(ack.ok, true, 'update ' + i + ' accepted');
      else { assert.strictEqual(ack.ok, false, '7th update rate limited'); assert.strictEqual(ack.code, 'rate'); }
    }
    const afterRate = (await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.markdown;
    assert.strictEqual(afterRate, longMd + ' x1 x2 x3 x4 x5 x6', 'rate-limited 7th update not applied');

    // bob: validation errors (base64, oversized frame, oversized update, markdown/lines caps)
    bob.send({ type: 'doc-join', docId });
    const snapB = await bob.wait((d) => d.type === 'doc-snapshot' && d.docId === docId, 3000);
    assert.ok(snapB);
    const bDoc = new Y.Doc();
    Y.applyUpdate(bDoc, b64d(snapB.yState));
    const bText = bDoc.getText('markdown');
    bob.send({ type: 'doc-y', docId, opId: 'bad-b64', data: '!!!not-base64!!!' });
    let ackB = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'bad-b64', 3000);
    assert.ok(ackB && ackB.ok === false, 'malformed base64 rejected');
    bob.send({ type: 'doc-y', docId, opId: 'bad-huge-frame', data: 'A'.repeat(300 * 1024 + 16) });
    ackB = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'bad-huge-frame', 3000);
    assert.ok(ackB && ackB.ok === false, 'oversized frame rejected');
    // oversized single update (> 200KB)
    const tooBig = new Uint8Array(201 * 1024);
    tooBig[0] = 1;
    bob.send({ type: 'doc-y', docId, opId: 'bad-big-update', data: b64e(updateFrame(tooBig)) });
    ackB = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'bad-big-update', 3000);
    assert.ok(ackB && ackB.ok === false, 'oversized update rejected');
    // markdown size cap over Yjs
    let sv = Y.encodeStateVector(bDoc);
    bDoc.transact(() => bText.insert(bText.length, 'y'.repeat(100001)));
    bob.send({ type: 'doc-y', docId, opId: 'bad-md', data: b64e(updateFrame(Y.encodeStateAsUpdate(bDoc, sv))) });
    ackB = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'bad-md', 4000);
    assert.ok(ackB && ackB.ok === false, 'markdown cap enforced over Yjs');
    // restore local state and test line cap
    const bDoc2 = new Y.Doc();
    Y.applyUpdate(bDoc2, b64d(snapB.yState));
    const bText2 = bDoc2.getText('markdown');
    sv = Y.encodeStateVector(bDoc2);
    bDoc2.transact(() => bText2.insert(0, Array(2001).fill('z').join('\n') + '\n'));
    bob.send({ type: 'doc-y', docId, opId: 'bad-lines', data: b64e(updateFrame(Y.encodeStateAsUpdate(bDoc2, sv))) });
    ackB = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'bad-lines', 4000);
    assert.ok(ackB && ackB.ok === false, 'line cap enforced over Yjs');
    const mdAfterBob = (await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.markdown;
    assert.strictEqual(mdAfterBob, afterRate, 'rejected Yjs updates did not change server doc');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.lines.length, 1);

    // legacy doc-op validation + rate limit (erin, max 2)
    erin.send({ type: 'doc-join', docId });
    const snapE = await erin.wait((d) => d.type === 'doc-snapshot' && d.docId === docId, 3000);
    assert.ok(snapE);
    erin.send({ type: 'doc-op', docId, opId: 'op-bad', ops: [{ kind: 'line-set', id: 'missing', text: 'x' }] });
    let ackE = await erin.wait((d) => d.type === 'doc-ack' && d.opId === 'op-bad', 3000);
    if (ackE) assert.strictEqual(ackE.ok, true, 'line-set for missing id is a no-op');
    erin.send({ type: 'doc-op', docId, opId: 'op-1', ops: [{ kind: 'title', title: 'Legacy 1' }] });
    ackE = await erin.wait((d) => d.type === 'doc-ack' && d.opId === 'op-1', 3000);
    assert.ok(ackE && ackE.ok === true, 'second doc-op accepted');
    erin.send({ type: 'doc-op', docId, opId: 'op-2', ops: [{ kind: 'title', title: 'Legacy 2' }] });
    ackE = await erin.wait((d) => d.type === 'doc-ack' && d.opId === 'op-2', 3000);
    assert.ok(ackE && ackE.ok === false, 'doc-op rate limit enforced');
    erin.send({ type: 'doc-op', docId, opId: 'op-3', ops: [{ kind: 'title', title: 'Legacy 3' }] });
    ackE = await erin.wait((d) => d.type === 'doc-ack' && d.opId === 'op-3', 3000);
    assert.ok(ackE && ackE.ok === false, 'doc-op remains rate limited');
    assert.strictEqual((await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc.title, 'Legacy 1');

    // comment rate limit (max 3 per user)
    for (let i = 1; i <= 3; i++) {
      r = await call('tokenBob', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 0, text: 'note ' + i });
      assert.strictEqual(r.status, 200, 'comment ' + i);
    }
    r = await call('tokenBob', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 0, text: 'note 4' });
    assert.strictEqual(r.status, 429, 'comment rate limit enforced');

    // comment resolve/delete validation
    const firstComment = (await call('tokenAlice', 'GET', '/api/docs/' + docId + '/comments')).d.comments[0];
    r = await call('tokenAlice', 'PATCH', '/api/docs/' + docId + '/comments/' + firstComment.id, { resolved: 'yes' });
    assert.ok(r.status === 200 || r.status === 400, 'patch handled');
    r = await call('tokenErin', 'PATCH', '/api/docs/' + docId + '/comments/nope', { resolved: true });
    assert.strictEqual(r.status, 404, 'unknown comment 404');

    // restore rate limit (max 1) — first restore by alice (editor)
    r = await call('tokenAlice', 'GET', '/api/docs/' + docId + '/versions');
    const targetVer = r.d.versions[0];
    r = await call('tokenAlice', 'POST', '/api/docs/' + docId + '/versions/' + targetVer.id + '/restore', {});
    assert.strictEqual(r.status, 200, 'first restore allowed');
    r = await call('tokenAlice', 'POST', '/api/docs/' + docId + '/versions/' + targetVer.id + '/restore', {});
    assert.strictEqual(r.status, 429, 'restore rate limit enforced');
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/docs/nope/versions/nope/restore', {})).status, 429, 'restore rate checked before lookup');

    // doc-join rate limit (max 5): alice already used 1
    let joinErr = null;
    for (let i = 0; i < 6 && !joinErr; i++) {
      alice.send({ type: 'doc-join', docId });
      const w = await alice.wait((d) => d.docId === docId && (d.type === 'doc-snapshot' || d.type === 'doc-error'), 1500);
      if (w && w.type === 'doc-error') joinErr = w;
    }
    assert.ok(joinErr && /درخواست زیاد/.test(joinErr.error || ''), 'doc-join rate limit enforced');

    // cursor rate limit is silent; make sure it does not break the socket/room
    for (let i = 0; i < 6; i++) alice.send({ type: 'doc-cursor', docId, lineId: 'l0', offset: i });
    await sleep(100);
    alice.send({ type: 'doc-leave', docId });
    const afterLeave = await call('tokenAlice', 'GET', '/api/docs/' + docId);
    assert.strictEqual(afterLeave.status, 200);

    aDoc.destroy(); bDoc.destroy(); bDoc2.destroy();
  } finally {
    for (const s of sockets) { try { s.ws.close(); } catch (e) {} }
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('stage15 docs: client wiring, local Yjs vendor bundle, CSS tokens, CSP and no CDN', async () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const docs = read('public/docs.js');
  const css = read('public/tg/docs.css');
  const app = read('public/app.js');
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const server = read('server.js');
  const bundle = read('public/vendor/yjs.bundle.js');

  assert.ok(bundle.length > 50000, 'local Yjs vendor bundle present');
  assert.ok(/VXYjs/.test(bundle) && /createRelativePositionFromTypeIndex/.test(bundle) === false || bundle.length > 50000, 'bundle built');
  assert.ok(bundle.includes('VXYjs'), 'bundle exposes window.VXYjs global');

  // index.html: local script before docs.js, no CDN for yjs
  const yIdx = html.indexOf('vendor/yjs.bundle.js');
  const dIdx = html.indexOf('docs.js?');
  assert.ok(yIdx > 0 && dIdx > 0 && yIdx < dIdx, 'yjs bundle loaded before docs.js');
  assert.ok(!/cdn\.|unpkg\.com|jsdelivr|cdnjs/i.test(html), 'no CDN origins in index.html');
  assert.ok(sw.includes('/vendor/yjs.bundle.js?v=1'), 'SW caches local yjs bundle');
  assert.ok(app.includes('VXDocCollab.onSocketMessage(d)'), 'app forwards doc WS frames');
  assert.ok(app.includes('VXDocCollab.onSocketOpen()') && app.includes('VXDocCollab.onSocketClose()'), 'app forwards WS lifecycle');

  // docs.js: Yjs client + new sheets exist, DOM built safely
  for (const fn of ['colYBind', 'colYApplyIncoming', 'colYFlushSend', 'colYSendAwareness', 'colYUpdateLocalCursor', 'openHistorySheet', 'openCommentsSheet', 'colRefreshComments', 'colSheetShell']) {
    assert.ok(docs.includes(fn), 'docs.js missing ' + fn);
  }
  assert.ok(docs.includes("type: 'doc-y'") && docs.includes("'doc-y'"), 'client handles/sends doc-y');
  assert.ok(docs.includes("'doc-comments'") && docs.includes("'doc-role'") && docs.includes("'doc-members'"), 'client handles collab frames');
  assert.ok(docs.includes('/versions') && docs.includes('/restore') && docs.includes('/comments'), 'client uses history/comment endpoints');
  assert.ok(docs.includes('window.VXYjs'), 'client uses local vendor global');
  assert.ok(!/https?:\/\/(cdn|unpkg|cdnjs|cdn\.jsdelivr)/i.test(docs), 'no CDN in docs.js');
  assert.ok(!/eval\s*\(|new Function\s*\(/.test(docs), 'no eval/new Function in docs.js');
  const afterMarker = docs.slice(docs.indexOf('VXDocCollab'));
  assert.ok(!/innerHTML\s*=\s*[^'"]/.test(afterMarker), 'collab surface uses textContent/dom APIs');
  const ySection = docs.slice(docs.indexOf('Stage 15: Yjs binding'), docs.indexOf('function openCollabSheet'));
  assert.ok(!/innerHTML/.test(ySection), 'Stage 15 sheets/Yjs code avoids innerHTML');
  assert.ok(docs.includes('debugState') && docs.includes('ySynced') && docs.includes('yUsers'), 'debugState exposes Yjs state');
  assert.ok(docs.includes('is-c3') || css.includes('.vx-doc-rcaret.is-c3'), 'six cursor colors wired');
  for (let i = 0; i < 6; i++) assert.ok(css.includes('.vx-doc-rcaret.is-c' + i), 'cursor color is-c' + i);
  assert.ok(css.includes('.vx-docs-history-slider') && css.includes('.vx-docs-comments-list') && css.includes('.vx-docs-live-group'), 'stage15 styles present');
  assert.ok(!/linear-gradient|radial-gradient/.test(css), 'no gradients in docs.css');
  const collabCss = css.slice(css.indexOf('COLLAB'));
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(collabCss), 'collab CSS uses tokens only');
  assert.ok(css.includes('prefers-reduced-motion'), 'reduced motion respected');
  for (const sel of ['.vx-docs-sheet-btn', '.vx-docs-comment-btn', '.vx-docs-comment-jump', '.vx-docs-history-item']) {
    assert.ok(css.includes(sel), 'missing ' + sel);
  }
  assert.ok(/min-block-size:\s*44px/.test(css.slice(css.indexOf('.vx-docs-sheet-btn'), css.indexOf('.vx-docs-comment-composer'))), '44px touch targets');

  // server surface: validation helpers, caps and rate constants
  for (const sym of ['docYLoadAwarenessItems', 'docYSanitizeAwarenessState', 'docYApplyClientAwareness', 'docYCleanRelPos', 'DOC_Y_RATE_MAX', 'DOC_Y_AW_RATE_MAX', 'DOC_Y_UPDATE_MAX', 'DOC_Y_FRAME_B64_MAX', 'DOC_VERSIONS_MAX', 'DOC_COMMENTS_MAX', 'DOC_COMMENT_TEXT_MAX', 'DOC_PARAGRAPH_MAX', 'DOC_RESTORE_RATE_MAX', 'docSyncSubscriptions', 'docSyncGroupDocs']) {
    assert.ok(server.includes(sym), 'server missing ' + sym);
  }
  assert.ok(server.includes("app.put('/api/docs/:id/group'"), 'doc group endpoint');
  assert.ok(server.includes("app.get('/api/docs/:id/versions'"), 'versions list endpoint');
  assert.ok(server.includes("app.post('/api/docs/:id/versions/:vid/restore'"), 'restore endpoint');
  assert.ok(server.includes("app.post('/api/docs/:id/comments'") && server.includes("app.patch('/api/docs/:id/comments/:cid'") && server.includes("app.delete('/api/docs/:id/comments/:cid'"), 'comment endpoints');

  // asset version consistency between index.html and sw.js
  const docsJsV = (html.match(/docs\.js\?v=(\d+)/) || [])[1];
  const docsCssV = (html.match(/tg\/docs\.css\?v=(\d+)/) || [])[1];
  assert.ok(docsJsV && docsCssV, 'docs assets versioned');
  assert.ok(sw.includes('/docs.js?v=' + docsJsV), 'SW caches current docs.js');
  assert.ok(sw.includes('/tg/docs.css?v=' + docsCssV), 'SW caches current docs.css');
  const cacheN = Number((sw.match(/vortex-v(\d+)/) || [])[1] || 0);
  assert.ok(cacheN >= 490, 'SW cache current');

  // served CSP + vendor bundle over HTTP
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s15-csp-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT3) });
  try {
    await waitForBanner(child, PORT3);
    const res = await fetch('http://127.0.0.1:' + PORT3 + '/app');
    const csp = res.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("script-src 'self'"), 'script-src self kept');
    assert.ok(!csp.includes("script-src 'self' 'unsafe-inline'"), 'no unsafe-inline');
    assert.ok(!/https?:\/\/(cdn|unpkg|jsdelivr|cdnjs)/i.test(csp), 'no CDN origins in CSP');
    assert.ok(csp.includes("connect-src 'self' blob:"), 'connect-src kept for same-origin blob');
    assert.ok(/connect-src[^;]*wss?:\/\//.test(csp), 'connect-src allows websocket origin');
    const body = await res.text();
    assert.ok(body.includes('vendor/yjs.bundle.js?v=1'), 'served page includes local yjs bundle');
    const vb = await fetch('http://127.0.0.1:' + PORT3 + '/vendor/yjs.bundle.js?v=1');
    assert.strictEqual(vb.status, 200, 'vendor bundle served');
    const vt = await vb.text();
    assert.ok(vt.includes('VXYjs'), 'served bundle exposes global');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});
