// Stage 16 item 1: docs UX (simplified header overflow menu, read-only reader,
// inline paragraph comments, auto snapshots with author avatars/names).
// Run: node --test --test-concurrency=1 tests/stage16-docs-ux.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function seedDb(dir) {
  const now = Date.now();
  const users = [
    { username: 'alice', displayName: 'Alice', banned: false, contacts: ['bob', 'carol'] },
    { username: 'bob', displayName: 'Bob', banned: false, contacts: ['alice'] },
    { username: 'carol', displayName: 'Carol', banned: false, contacts: ['alice'] },
  ];
  const sessions = {
    tokenAlice: { username: 'alice', exp: now + 3600000 },
    tokenBob: { username: 'bob', exp: now + 3600000 },
    tokenCarol: { username: 'carol', exp: now + 3600000 },
  };
  const db = { users, groups: [], messages: {}, stories: [], feedPosts: [], docs: {}, sessions };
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

const PORT1 = 42141;
const PORT2 = 42142;

test('stage16 docs: auto snapshots (idle + 5min cooldown), editor name/avatar fields, viewer cannot snapshot', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s16-docs-'));
  const dbFile = seedDb(tmp);
  const child = startServer({
    DB_FILE: dbFile, PORT: String(PORT1),
    VX_DOC_SNAPSHOT_IDLE_MS: '300',
    VX_DOC_SNAPSHOT_MIN_MS: '60000',
  });
  const call = makeApi(PORT1);
  try {
    await waitForBanner(child, PORT1);
    let r = await call('tokenAlice', 'POST', '/api/docs', { title: 'Auto Snap', markdown: 'one' });
    assert.strictEqual(r.status, 200);
    const docId = r.d.doc.id;
    assert.ok(docId, 'doc id returned');

    // bob is a collaborator with edit permission
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId + '/collab', { usernames: ['bob'] });
    assert.strictEqual(r.status, 200);

    // viewer (not collaborator) cannot create a snapshot
    r = await call('tokenCarol', 'POST', '/api/docs/' + docId + '/snapshots', {});
    assert.strictEqual(r.status, 403, 'read-only viewer rejected');

    // first manual snapshot creates an auto version
    r = await call('tokenBob', 'POST', '/api/docs/' + docId + '/snapshots', {});
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.ok, true);
    const firstAuto = r.d.skipped ? null : r.d.version;
    assert.ok(firstAuto && firstAuto.source === 'auto' && firstAuto.by === 'bob', 'auto snapshot recorded with editor');
    assert.strictEqual(firstAuto.byName, 'Bob', 'auto snapshot exposes editor display name');
    assert.ok(r.d.lastAutoAt > 0, 'lastAutoAt returned');

    // second manual snapshot is throttled by the 5 minute cooldown
    r = await call('tokenBob', 'POST', '/api/docs/' + docId + '/snapshots', {});
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.skipped, true);
    assert.strictEqual(r.d.reason, 'cooldown');
    assert.ok(r.d.nextAt > Date.now(), 'next allowed snapshot time returned');

    // REST edit triggers the idle timer, but cooldown prevents a new auto version
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId, { title: 'Auto Snap', markdown: 'one\ntwo' });
    assert.strictEqual(r.status, 200);
    await sleep(800);
    r = await call('tokenAlice', 'GET', '/api/docs/' + docId + '/versions');
    assert.strictEqual(r.status, 200);
    const autos1 = r.d.versions.filter((v) => v.source === 'auto');
    assert.strictEqual(autos1.length, 1, 'cooldown blocks idle auto snapshot');
    assert.ok(r.d.versions.every((v) => typeof v.byName === 'string' && v.byName.length > 0), 'versions include byName');
    const autoEntry = r.d.versions.find((v) => v.source === 'auto');
    assert.strictEqual(autoEntry.byName, 'Bob');
    assert.strictEqual(autoEntry.by, 'bob');

    // comments still accept inline paragraph indices (no paragraph-number UI needed)
    r = await call('tokenBob', 'POST', '/api/docs/' + docId + '/comments', { paragraph: 1, quote: 'two', text: 'inline note' });
    assert.strictEqual(r.status, 200);
    assert.ok((r.d.comments || []).some((c) => c.paragraph === 1 && c.text === 'inline note'), 'paragraph comment stored');
    r = await call('tokenCarol', 'GET', '/api/docs/' + docId);
    assert.ok(r.status === 403 || (r.status === 200 && r.d.doc.canEdit === false), 'viewer stays read-only');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('stage16 docs: idle auto snapshot fires after edits once cooldown has elapsed', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-s16-docs-idle-'));
  const dbFile = seedDb(tmp);
  const child = startServer({
    DB_FILE: dbFile, PORT: String(PORT2),
    VX_DOC_SNAPSHOT_IDLE_MS: '250',
    VX_DOC_SNAPSHOT_MIN_MS: '0',
  });
  const call = makeApi(PORT2);
  try {
    await waitForBanner(child, PORT2);
    let r = await call('tokenAlice', 'POST', '/api/docs', { title: 'Idle Snap', markdown: 'alpha' });
    assert.strictEqual(r.status, 200);
    const docId = r.d.doc.id;
    r = await call('tokenAlice', 'PUT', '/api/docs/' + docId, { title: 'Idle Snap', markdown: 'alpha\nbeta' });
    assert.strictEqual(r.status, 200);
    let autos = [];
    const end = Date.now() + 2500;
    while (Date.now() < end) {
      r = await call('tokenAlice', 'GET', '/api/docs/' + docId + '/versions');
      autos = (r.d.versions || []).filter((v) => v.source === 'auto');
      if (autos.length) break;
      await sleep(100);
    }
    assert.ok(autos.length >= 1, 'idle timer created an auto snapshot');
    assert.strictEqual(autos[autos.length - 1].by, 'alice');
    assert.strictEqual(autos[autos.length - 1].byName, 'Alice');
    const full = await call('tokenAlice', 'GET', '/api/docs/' + docId + '/versions/' + autos[autos.length - 1].id);
    assert.strictEqual(full.status, 200);
    assert.ok(String(full.d.version.markdown || '').includes('beta'), 'auto snapshot has current content');
    assert.strictEqual(full.d.version.byName, 'Alice');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('stage16 docs: client wiring, CSS tokens and server symbols for UX upgrade', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const docs = read('public/docs.js');
  const css = read('public/tg/docs.css');
  const server = read('server.js');

  // simplified header: single more menu; history/comments/send are hidden overflow menuitems
  assert.ok(/data-act="more"[^>]*aria-haspopup="menu"/.test(docs), 'more menu button present');
  for (const act of ['history', 'comments', 'send']) {
    const re = new RegExp('data-act="' + act + '"[^>]*hidden');
    assert.ok(re.test(docs), act + ' moved into overflow menu');
  }
  assert.ok(docs.includes('openMoreMenu'), 'overflow menu builder present');
  for (const label of ['تاریخچهٔ نسخه‌ها', 'نظرات', 'خروجی Markdown', 'خروجی PDF / چاپ', 'کپی متن', 'ارسال به چت']) {
    assert.ok(docs.includes(label), 'menu item missing: ' + label);
  }
  assert.ok(docs.includes('aria-expanded'), 'menu trigger announces expanded state');

  // read-only role opens reader; write tab + toolbar hidden
  assert.ok(docs.includes('D.openReader(editingId)') && docs.includes('Read-only role: only the reader opens'), 'read-only opens reader');
  assert.ok(docs.includes('ui.modesEl.hidden = !canEdit') && docs.includes('ui.toolbarEl.hidden = !canEdit'), 'write tab and toolbar hidden for read-only');

  // inline paragraph comments: markers, selection chip, tap-to-comment, no paragraph-number input
  for (const sym of ['colCreateInlineComments', 'vx-docs-pmark', 'vx-docs-pmark-count', 'vx-docs-pblock', 'vx-docs-selchip']) {
    assert.ok(docs.includes(sym), 'docs.js missing inline comment symbol ' + sym);
  }
  assert.ok(docs.includes('onArticleClick') && docs.includes('checkSelection'), 'tap paragraph + selection trigger wired');
  assert.ok(!docs.includes('شمارهٔ پاراگراف') && !docs.includes('vx-docs-comment-pnum'), 'paragraph number input removed');
  assert.ok(docs.includes('colApplyComments') && docs.includes('inlineComments.decorate'), 'inline comments refresh on data changes');

  // auto snapshots + author avatars/names in history
  assert.ok(docs.includes("'/snapshots'") && docs.includes('SNAP_IDLE_MS = 30000') && docs.includes('5 * 60 * 1000'), 'client auto snapshot cadence');
  assert.ok(docs.includes('markSnapshotDirty') && docs.includes('scheduleAutoSnapshot'), 'client idle timer wired');
  assert.ok(docs.includes('colAvatarNode') && docs.includes('vx-docs-history-avatar'), 'history items render avatars');
  assert.ok(docs.includes("'auto'") && docs.includes('نسخهٔ خودکار'), 'auto source label present');
  assert.ok(docs.includes('doc-history-updated'), 'client refreshes history on server auto snapshot');

  // server: auto snapshot endpoint/helpers and editor display names
  for (const sym of ['DOC_SNAPSHOT_IDLE_MS', 'DOC_SNAPSHOT_MIN_MS', 'docTouchAutoSnapshot', 'docAutoSnapshotNow', 'docCancelAutoSnapshot']) {
    assert.ok(server.includes(sym), 'server missing ' + sym);
  }
  assert.ok(server.includes("app.post('/api/docs/:id/snapshots'"), 'snapshot endpoint present');
  assert.ok(server.includes('byName: v.by ? docUserDisplayName(v.by)'), 'versions expose editor name');
  assert.ok(!server.includes('data.paragraphInput'), 'no raw paragraph input protocol');

  // CSS: token-only after COLLAB marker, 44px targets, reduced motion
  const collabCss = css.slice(css.indexOf('COLLAB'));
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(collabCss), 'collab CSS uses tokens only');
  assert.ok(!/linear-gradient|radial-gradient/.test(css), 'no gradients in docs.css');
  for (const sel of ['.vx-docs-pmark', '.vx-docs-inline-comments', '.vx-docs-selchip', '.vx-docs-history-avatar', '.vx-docs-avatar-fallback']) {
    assert.ok(css.includes(sel), 'docs.css missing ' + sel);
  }
  const pmarkSlice = css.slice(css.indexOf('.vx-docs-pmark {'), css.indexOf('.vx-docs-pmark-dot'));
  assert.ok(/min-block-size:\s*44px/.test(pmarkSlice), 'paragraph comment marker is a 44px target');
  const inlineX = css.slice(css.indexOf('.vx-docs-inline-x {'), css.indexOf('.vx-docs-inline-list'));
  assert.ok(/min-block-size:\s*44px/.test(inlineX), 'inline close button is a 44px target');
  assert.ok(/prefers-reduced-motion:\s*reduce/.test(css), 'reduced motion kept');
});
