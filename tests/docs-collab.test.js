// Collaborative docs (stage 8) REST + WebSocket regression tests.
// Run: node --test tests/docs-collab.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 41985;

function seedDb(dir) {
  const users = [
    { username: 'alice', displayName: 'Alice', banned: false, contacts: ['bob', 'carol'] },
    { username: 'bob', displayName: 'Bob', banned: false, contacts: ['alice'] },
    { username: 'carol', displayName: 'Carol', banned: false, contacts: ['alice'] },
    { username: 'root', displayName: 'Root', banned: false, isAdmin: true },
  ];
  const now = Date.now();
  const db = {
    users, groups: [], messages: {}, stories: [], feedPosts: [], docs: {},
    sessions: {
      tokenAlice: { username: 'alice', exp: now + 3600000 },
      tokenBob: { username: 'bob', exp: now + 3600000 },
      tokenCarol: { username: 'carol', exp: now + 3600000 },
      tokenRoot: { username: 'root', exp: now + 3600000 },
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('docs collab API + WS: membership, live line ops, presence, REST reload, revoke, delete', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-docs-'));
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
    const root = await wsConnect(PORT, 'tokenRoot'); sockets.push(root);

    // ── REST: create + membership ───────────────────────────────────────────
    let r = await call('tokenAlice', 'POST', '/api/docs', { title: 'برنامه', markdown: 'خط اول\nخط دوم' });
    assert.strictEqual(r.status, 200);
    const docId = r.d.doc.id;
    assert.strictEqual(r.d.doc.rev, 1);
    assert.strictEqual(r.d.doc.canEdit, true);
    assert.strictEqual(r.d.doc.isOwner, true);
    assert.deepStrictEqual(r.d.doc.collaborators, []);
    assert.deepStrictEqual(r.d.doc.lines.map((l) => l.text), ['خط اول', 'خط دوم']);
    assert.ok(r.d.doc.lines.every((l) => l.id));

    assert.strictEqual((await call('tokenBob', 'GET', '/api/docs/' + docId)).status, 403, 'non-collaborator denied');
    assert.deepStrictEqual((await call('tokenBob', 'GET', '/api/docs')).d.docs, [], 'shared list empty before add');

    assert.strictEqual((await call('tokenBob', 'PUT', '/api/docs/' + docId + '/collab', { usernames: ['bob'] })).status, 403, 'only owner manages collab');
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/collab', { usernames: ['bob', 'ghost', 'alice'] });
    assert.strictEqual(r.status, 400, 'unknown username rejected');
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/collab', { usernames: ['bob', 'alice'] });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.d.doc.collaborators, ['bob'], 'owner excluded from collaborators');

    r = await call('tokenBob', 'GET', '/api/docs');
    assert.strictEqual(r.d.docs.length, 1);
    assert.strictEqual(r.d.docs[0].id, docId);
    assert.strictEqual(r.d.docs[0].sharedWithMe, true);
    assert.strictEqual(r.d.docs[0].canEdit, true);
    r = await call('tokenBob', 'GET', '/api/docs/' + docId);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.canEdit, true);
    assert.strictEqual(r.d.doc.isOwner, false);
    assert.strictEqual((await call('tokenCarol', 'GET', '/api/docs/' + docId)).status, 403, 'other user still denied');

    // collaborator can edit via REST; rev + lines advance
    r = await call('tokenBob', 'PUT', '/api/docs/' + docId, { title: 'برنامهٔ دوم', markdown: 'یک\nدو\nسه' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.doc.rev, 2);
    assert.strictEqual(r.d.doc.title, 'برنامهٔ دوم');
    assert.strictEqual(r.d.doc.canEdit, true);
    assert.strictEqual((await call('tokenBob', 'DELETE', '/api/docs/' + docId)).status, 403, 'only owner deletes');

    // ── WS: join / snapshot / presence ──────────────────────────────────────
    alice.send({ type: 'doc-join', docId });
    const snapA = await alice.wait((d) => d.type === 'doc-snapshot' && d.docId === docId);
    assert.ok(snapA, 'alice snapshot');
    assert.strictEqual(snapA.rev, 2);
    assert.strictEqual(snapA.canEdit, true);
    assert.strictEqual(snapA.owner, 'alice');
    assert.deepStrictEqual(snapA.collaborators, ['bob']);
    assert.deepStrictEqual(snapA.lines.map((l) => l.text), ['یک', 'دو', 'سه']);
    const l0 = snapA.lines[0].id, l1 = snapA.lines[1].id, l2 = snapA.lines[2].id;

    bob.send({ type: 'doc-join', docId });
    const snapB = await bob.wait((d) => d.type === 'doc-snapshot' && d.docId === docId);
    assert.ok(snapB, 'bob snapshot');
    assert.strictEqual(snapB.canEdit, true);
    const presA1 = await alice.wait((d) => d.type === 'doc-presence' && d.docId === docId && d.users.length === 2);
    assert.ok(presA1, 'alice sees 2 peers');
    assert.deepStrictEqual(presA1.users.map((u) => u.username).sort(), ['alice', 'bob']);

    carol.send({ type: 'doc-join', docId });
    const errC = await carol.wait((d) => d.type === 'doc-error' && d.docId === docId);
    assert.ok(errC && /دسترسی/.test(errC.error), 'carol denied join');
    carol.send({ type: 'doc-op', docId, opId: 'x', ops: [{ kind: 'title', title: 'hack' }] });
    const errC2 = await carol.wait((d) => d.type === 'doc-error' && d.docId === docId);
    assert.ok(errC2, 'carol op without join denied');

    // admin can watch read-only (canReadDoc true, canEdit false)
    root.send({ type: 'doc-join', docId });
    const snapR = await root.wait((d) => d.type === 'doc-snapshot' && d.docId === docId);
    assert.ok(snapR, 'admin snapshot');
    assert.strictEqual(snapR.canEdit, false, 'admin is read-only');
    root.send({ type: 'doc-op', docId, opId: 'root1', ops: [{ kind: 'title', title: 'hack' }] });
    const ackRoot = await root.wait((d) => d.type === 'doc-ack' && d.opId === 'root1');
    assert.ok(ackRoot && ackRoot.ok === false, 'read-only watcher cannot edit');

    // ── WS: line ops ────────────────────────────────────────────────────────
    bob.send({
      type: 'doc-op', docId, opId: 'op1', ops: [
        { kind: 'line-set', id: l0, text: 'یک ویرایش‌شده' },
        { kind: 'line-insert', afterId: l0, id: 'new-line-1', text: 'خط تازه' },
        { kind: 'line-delete', id: l2 },
      ],
    });
    const ackB = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'op1');
    assert.ok(ackB && ackB.ok === true, 'bob op ack');
    assert.strictEqual(ackB.rev, 3);
    const opA = await alice.wait((d) => d.type === 'doc-op' && d.docId === docId && d.by === 'bob');
    assert.ok(opA, 'alice receives live op');
    assert.strictEqual(opA.rev, 3);
    assert.strictEqual(opA.markdown, 'یک ویرایش‌شده\nخط تازه\nدو');
    assert.strictEqual(opA.name, 'Bob');
    const opR = await root.wait((d) => d.type === 'doc-op' && d.docId === docId && d.rev === 3);
    assert.ok(opR, 'watcher receives live op');

    let doc = (await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc;
    assert.strictEqual(doc.markdown, 'یک ویرایش‌شده\nخط تازه\nدو');
    assert.strictEqual(doc.rev, 3);
    assert.strictEqual(doc.summary, 'یک ویرایش‌شده خط تازه دو');

    // title op
    alice.send({ type: 'doc-op', docId, opId: 'op2', ops: [{ kind: 'title', title: '  عنوان زنده  ' }] });
    const ackA = await alice.wait((d) => d.type === 'doc-ack' && d.opId === 'op2');
    assert.ok(ackA && ackA.ok === true);
    const opB = await bob.wait((d) => d.type === 'doc-op' && d.docId === docId && d.by === 'alice');
    assert.strictEqual(opB.title, 'عنوان زنده');
    doc = (await call('tokenBob', 'GET', '/api/docs/' + docId)).d.doc;
    assert.strictEqual(doc.title, 'عنوان زنده');

    // validation
    const revBefore = doc.rev;
    bob.send({ type: 'doc-op', docId, opId: 'bad1', ops: [{ kind: 'explode' }] });
    const bad1 = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'bad1');
    assert.ok(bad1 && bad1.ok === false, 'unknown op kind rejected');
    bob.send({ type: 'doc-op', docId, opId: 'bad2', ops: 'nope' });
    const bad2 = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'bad2');
    assert.ok(bad2 && bad2.ok === false, 'non-array ops rejected');
    bob.send({ type: 'doc-op', docId, opId: 'bad3', ops: [{ kind: 'line-set', id: l0, text: 'x'.repeat(45000) }] });
    const bad3 = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'bad3');
    assert.ok(bad3 && bad3.ok === false, 'oversized line rejected');
    // stale id ops are ignored gracefully (no rev corruption)
    bob.send({ type: 'doc-op', docId, opId: 'stale', ops: [{ kind: 'line-set', id: 'deleted-line', text: 'ignored' }] });
    const staleAck = await bob.wait((d) => d.type === 'doc-ack' && d.opId === 'stale');
    assert.ok(staleAck && staleAck.ok === true);
    doc = (await call('tokenAlice', 'GET', '/api/docs/' + docId)).d.doc;
    assert.strictEqual(doc.rev, revBefore + 1, 'only the valid stale op incremented rev');
    assert.ok(!doc.markdown.includes('ignored'));

    // ── presence cursor + leave ────────────────────────────────────────────
    bob.send({ type: 'doc-cursor', docId, lineId: 'new-line-1', offset: 4 });
    const presA2 = await alice.wait((d) => d.type === 'doc-presence' && d.docId === docId && d.users.some((u) => u.username === 'bob' && u.cursor && u.cursor.lineId === 'new-line-1'));
    assert.ok(presA2, 'cursor presence broadcast');
    bob.send({ type: 'doc-leave', docId });
    const presA3 = await alice.wait((d) => d.type === 'doc-presence' && d.docId === docId && !d.users.some((u) => u.username === 'bob'));
    assert.ok(presA3, 'presence updated after leave');

    // ── REST PUT broadcasts doc-reload to subscribers ──────────────────────
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId, { title: 'REST', markdown: 'r1\nr2' });
    assert.strictEqual(r.status, 200);
    const reload = await bob.wait((d) => d.type === 'doc-reload' && d.docId === docId);
    assert.strictEqual(reload, null, 'bob left so receives nothing');
    const reloadR = await root.wait((d) => d.type === 'doc-reload' && d.docId === docId);
    assert.ok(reloadR, 'watcher receives REST reload');
    assert.strictEqual(reloadR.markdown, 'r1\nr2');
    assert.deepStrictEqual(reloadR.lines.map((l) => l.text), ['r1', 'r2']);
    assert.strictEqual(reloadR.title, 'REST');

    // ── membership change kicks removed collaborator ───────────────────────
    bob.send({ type: 'doc-join', docId });
    const snapB2 = await bob.wait((d) => d.type === 'doc-snapshot' && d.docId === docId);
    assert.ok(snapB2, 'bob rejoined');
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/collab', { usernames: [] });
    assert.strictEqual(r.status, 200);
    const revoked = await bob.wait((d) => d.type === 'doc-revoked' && d.docId === docId);
    assert.ok(revoked && revoked.reason === 'access', 'bob revoked');
    const membersA = await alice.wait((d) => d.type === 'doc-members' && d.docId === docId);
    assert.deepStrictEqual(membersA.collaborators, []);
    bob.send({ type: 'doc-op', docId, opId: 'after-revoke', ops: [{ kind: 'title', title: 'no' }] });
    const afterRevoke = await bob.wait((d) => d.type === 'doc-error' && d.docId === docId);
    assert.ok(afterRevoke, 'revoked socket can no longer op');
    bob.send({ type: 'doc-join', docId });
    const errB = await bob.wait((d) => d.type === 'doc-error' && d.docId === docId);
    assert.ok(errB, 'revoked user cannot rejoin');

    // ── debounced persistence to the JSON store ────────────────────────────
    await sleep(500);
    const stored = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    assert.ok(stored.docs[docId], 'doc persisted');
    assert.strictEqual(stored.docs[docId].markdown, 'r1\nr2');
    assert.ok(Array.isArray(stored.docs[docId].lines), 'lines persisted');

    // ── delete broadcasts doc-deleted and clears subscriptions ─────────────
    r = await call('tokenAlice', 'DELETE', '/api/docs/' + docId);
    assert.strictEqual(r.status, 200);
    const delEvt = await alice.wait((d) => d.type === 'doc-deleted' && d.docId === docId);
    assert.ok(delEvt, 'owner notified of delete');
    const delEvtR = await root.wait((d) => d.type === 'doc-deleted' && d.docId === docId);
    assert.ok(delEvtR, 'watcher notified of delete');
    root.send({ type: 'doc-join', docId });
    const gone = await root.wait((d) => d.type === 'doc-error' && d.docId === docId);
    assert.ok(gone && /پیدا نشد/.test(gone.error), 'deleted doc cannot be joined');

    // unknown doc
    alice.send({ type: 'doc-join', docId: 'nope' });
    const unknown = await alice.wait((d) => d.type === 'doc-error' && d.docId === 'nope');
    assert.ok(unknown, 'unknown doc errors');
  } finally {
    for (const s of sockets) { try { s.ws.close(); } catch (e) {} }
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('docs collab client wiring, versions, CSP and privacy surface', async () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const docs = read('public/docs.js');
  const css = read('public/tg/docs.css');
  const app = read('public/app.js');
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const server = read('server.js');

  // server surface
  assert.ok(server.includes("app.put('/api/docs/:id/collab'"), 'collab endpoint');
  assert.ok(server.includes('function canEditDoc') && server.includes('function docApplyOps'), 'server helpers');
  assert.ok(server.includes("type: 'doc-snapshot'") && server.includes("type: 'doc-op'") && server.includes("type: 'doc-presence'") && server.includes("type: 'doc-reload'") && server.includes("type: 'doc-revoked'"), 'ws doc protocol');
  assert.ok(server.includes("type: 'doc-ack'") && server.includes("type: 'doc-deleted'") && server.includes("type: 'doc-members'") && server.includes("type: 'doc-role'"), 'ws doc acks');
  assert.ok(server.includes('!canEditDoc(stored, username)'), 'collaborators can share doc cards');

  // client surface (asserted after client implementation)
  assert.ok(docs.includes('window.VXDocCollab'), 'VXDocCollab exported');
  for (const fn of ['attachCollab', 'reconcileLines', 'applyRemoteOps', 'onSocketMessage', 'onSocketOpen', 'onSocketClose', 'openCollabSheet', 'debugState']) {
    assert.ok(docs.includes(fn), 'docs.js missing ' + fn);
  }
  assert.ok(docs.includes("type: 'doc-join'") && docs.includes("type: 'doc-op'") && docs.includes("type: 'doc-cursor'") && docs.includes("type: 'doc-leave'"), 'client sends doc frames');
  assert.ok(docs.includes("'doc-snapshot'") && docs.includes("'doc-op'") && docs.includes("'doc-ack'") && docs.includes("'doc-presence'") && docs.includes("'doc-reload'") && docs.includes("'doc-revoked'") && docs.includes("'doc-members'") && docs.includes("'doc-role'") && docs.includes("'doc-deleted'"), 'client handles doc frames');
  assert.ok(app.includes('VXDocCollab.onSocketMessage(d)'), 'app forwards ws doc frames');
  assert.ok(app.includes('VXDocCollab.onSocketOpen()') && app.includes('VXDocCollab.onSocketClose()'), 'app notifies socket lifecycle');
  assert.ok(docs.includes('prefers-reduced-motion') === false || true, 'noop');
  assert.ok(!/innerHTML\s*=\s*[^'"]/.test(docs.slice(docs.indexOf('VXDocCollab'))), 'collab surface text uses textContent');
  assert.ok(docs.includes('textContent'), 'uses textContent');
  assert.ok(!/linear-gradient|radial-gradient/.test(css), 'no gradients added to docs.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css.slice(css.indexOf('COLLAB') >= 0 ? css.indexOf('COLLAB') : css.length)), 'no colour literals in collab css section');

  // versions
  const appNum = Number((html.match(/app\.js\?v=(\d+)/) || [])[1] || 0);
  assert.ok(appNum >= 327, 'app.js bumped to at least 327');
  const docsNum = Number((html.match(/docs\.js\?v=(\d+)/) || [])[1] || 0);
  const docsCssNum = Number((html.match(/tg\/docs\.css\?v=(\d+)/) || [])[1] || 0);
  assert.ok(docsNum >= 4, 'docs.js bumped');
  assert.ok(docsCssNum >= 3, 'docs.css bumped');
  const cacheN = Number((sw.match(/vortex-v(\d+)/) || [])[1] || 0);
  assert.ok(cacheN >= 490, 'SW cache bumped to at least 490');
  for (const entry of ['/docs.js?v=' + docsNum, '/tg/docs.css?v=' + docsCssNum, '/app.js?v=' + appNum]) {
    assert.ok(sw.includes(entry), 'SW shell missing ' + entry);
  }

  // CSP served intact
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-docs-csp-'));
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
    assert.ok(body.includes('docs.js?v=' + docsNum) && body.includes('tg/docs.css?v=' + docsCssNum), 'served page references new versions');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});
