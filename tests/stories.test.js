// Stories (stage 5) API + WS regression tests — spawned server.
// Run: node --test tests/stories.test.js
// Covers auth, media validation, 24h expiry pruning, contacts/everyone/selected
// privacy, video stories, blocks, owner-only views/viewers, reactions, DM
// replies, delete ownership, rate limit and WS events (stories-changed /
// story:view / story:react / message).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 41995;
const UPLOAD_DIR = path.join(ROOT, 'public', 'uploads');

function seedDb(dir) {
  const users = [
    { username: 'alice', displayName: 'Alice', banned: false, contacts: ['bob'] },
    { username: 'bob', displayName: 'Bob', banned: false, contacts: [] },
    { username: 'carol', displayName: 'Carol', banned: false, contacts: [] },
    { username: 'dave', displayName: 'Dave', banned: false, contacts: [] },
  ];
  const now = Date.now();
  const db = {
    users,
    groups: [],
    messages: {},
    stories: [
      // Expired story seeded before boot: must be pruned and never listed.
      { id: 'expired-1', author: 'alice', media: '/uploads/missing.png', caption: 'old', privacy: 'everyone', createdAt: now - 90000000, expiresAt: now - 1000, viewers: {}, reactions: {} },
    ],
    feedBlocks: [{ user: 'carol', target: 'alice' }],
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
      if (acc.includes('vx-or-test') || acc.includes('vortexgram on http://localhost:' + port) || acc.includes('http://localhost:' + port)) { clearTimeout(to); resolve(); }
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
      if (d.type === 'ready') { clearTimeout(to); resolve({ ws, inbox, wait: (pred, ms) => waitFor(inbox, waiters, pred, ms || 4000), send: (o) => ws.send(JSON.stringify(o)), ready: d }); return; }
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

test('stories client: gradient ring, video, audience picker, owner-only counters, version sync', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const js = read('public/stories.js');
  const css = read('public/tg/stories.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const server = read('server.js');

  // backend enforcement
  assert.ok(server.includes("new Set(['everyone', 'contacts', 'selected'])"), 'selected privacy accepted');
  assert.ok(server.includes("st.privacy === 'selected'") && server.includes('st.audience.includes(viewer)'), 'audience enforced server-side');
  assert.ok(server.includes("STORY_KINDS = new Set(['image', 'video'])") && server.includes('storyMediaMatchesKind'), 'video story kind validated');
  assert.ok(server.includes('out.views = names.length') && !/out\.views:\s*names\.length/.test(server), 'viewer counters only in the owner branch');

  // client features
  assert.ok(js.includes('function gradientRingSvg') && js.includes('vx-story-ring-grad') && js.includes('linearGradient'), 'gradient ring for new stories');
  assert.ok(js.includes('data-st-mode="video"') && js.includes('vx-story-vid') && js.includes("kind: modeSnapshot === 'video' ? 'video' : 'image'"), 'video story composer + viewer');
  assert.ok(js.includes('data-st-priv="selected"') && js.includes('vx-story-audience-list') && js.includes("if (privacySnapshot === 'selected') body.audience"), 'audience selection UI wired to API');
  assert.ok(js.includes('loadAudienceContacts') && js.includes("'/contacts'"), 'audience picker loads contacts');
  assert.ok(js.includes('if (own) {') && js.includes("updateViewsText"), 'viewer count UI is covered by own-story branch');

  // css constraints (token-only + touch + reduced motion)
  assert.ok(css.includes('.vx-story-ring-grad') && css.includes('.vx-story-vid') && css.includes('.vx-story-audience'), 'new story styles present');
  // Stage 13: story reply previews, list scrolling and ring scoping
  const appJs = read('public/app.js');
  assert.ok(appJs.includes('m.storyReply') && appJs.includes('پاسخ به استوری'), 'story reply preview uses the reply text');
  assert.ok(server.includes('...(last.storyReply ? { storyReply: true } : {})'), 'server previews preserve storyReply');
  const shellCss = read('public/tg/screenshell.css');
  const phase5Css = read('public/tg/phase5.css');
  assert.ok(css.includes('.vx-story-bubble .vx-story-ring {'), 'rail ring styles scoped away from chat rows');
  assert.ok(/flex-direction:\s*column/.test(phase5Css) && shellCss.includes('flex: 1 1 auto !important'), 'chat list column fills the viewport on wide screens');
  assert.ok(css.includes('44px') && css.includes('prefers-reduced-motion: reduce') && css.includes('inset-inline'), 'touch/motion/RTL rules kept');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'no CSS gradients in stories.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in stories.css');
  for (const m of css.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    const val = m[1].trim();
    assert.ok(/^(var\(--tg-(glass|shadow)-|0\b|none\b|inset\b)/i.test(val), 'stories box-shadow token-only: ' + val);
  }

  // version sync
  assert.ok(html.includes('stories.js?v=3'), 'index loads stories.js v3');
  assert.ok(html.includes('tg/stories.css?v=3'), 'index links stories.css v3');
  const cacheN = Number((sw.match(/vortex-v(\d+)/) || [])[1] || 0);
  assert.ok(cacheN >= 494, 'SW cache bumped to at least 494');
  assert.ok(sw.includes('/stories.js?v=3') && sw.includes('/tg/stories.css?v=3'), 'SHELL includes bumped story assets');
});

test('stories API + WS: privacy, views, reactions, replies, delete, rate limit', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-stories-'));
  const dbFile = seedDb(tmp);
  const uploadName = 'story-test-' + Date.now() + '.png';
  const uploadUrl = '/uploads/' + uploadName;
  const videoName = 'story-test-' + Date.now() + '.mp4';
  const videoUrl = '/uploads/' + videoName;
  fs.writeFileSync(path.join(UPLOAD_DIR, uploadName), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
  fs.writeFileSync(path.join(UPLOAD_DIR, videoName), Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]));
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
    assert.strictEqual((await call(null, 'GET', '/api/stories')).status, 401, 'GET requires auth');
    assert.strictEqual((await call(null, 'POST', '/api/stories', {})).status, 401, 'POST requires auth');
    assert.strictEqual((await call(null, 'POST', '/api/stories/x/view')).status, 401, 'view requires auth');
    assert.strictEqual((await call(null, 'POST', '/api/stories/x/react', { emoji: '❤️' })).status, 401, 'react requires auth');
    assert.strictEqual((await call(null, 'POST', '/api/stories/x/reply', { text: 'hi' })).status, 401, 'reply requires auth');
    assert.strictEqual((await call(null, 'DELETE', '/api/stories/x')).status, 401, 'delete requires auth');

    // 2) expired story pruned; empty lists
    let r = await call('tokenAlice', 'GET', '/api/stories');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.total, 0, 'expired story must not be listed');
    assert.deepStrictEqual(r.d.groups, []);
    await new Promise((resolve) => setTimeout(resolve, 400)); // saveDB debounces 250ms
    const dbNow = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    assert.strictEqual(dbNow.stories.some((s) => s.id === 'expired-1'), false, 'expired story pruned from db');

    // 3) media / caption / privacy validation
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/stories', { media: 'https://evil.example/x.png' })).status, 400, 'external url rejected');
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/stories', { media: '/uploads/nope-' + Date.now() + '.png' })).status, 400, 'missing upload rejected');
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/stories', { media: uploadUrl, privacy: 'friends' })).status, 400, 'bad privacy rejected');
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/stories', { media: uploadUrl, caption: 'x'.repeat(301) })).status, 413, 'long caption rejected');
    // selected privacy requires a non-empty audience (use dave's bucket; alice is
    // kept below the 10/min post limit for the happy-path stories)
    assert.strictEqual((await call('tokenDave', 'POST', '/api/stories', { media: uploadUrl, privacy: 'selected' })).status, 400, 'selected without audience rejected');
    assert.strictEqual((await call('tokenDave', 'POST', '/api/stories', { media: uploadUrl, privacy: 'selected', audience: [] })).status, 400, 'selected with empty audience rejected');
    assert.strictEqual((await call('tokenDave', 'POST', '/api/stories', { media: uploadUrl, privacy: 'selected', audience: ['nobody'] })).status, 400, 'selected with only unknown user rejected');
    // kind/extension mismatch is rejected
    assert.strictEqual((await call('tokenDave', 'POST', '/api/stories', { media: uploadUrl, kind: 'video' })).status, 400, 'image url cannot be a video story');
    assert.strictEqual((await call('tokenDave', 'POST', '/api/stories', { media: videoUrl, kind: 'image' })).status, 400, 'video url cannot be an image story');
    assert.strictEqual((await call('tokenDave', 'POST', '/api/stories', { media: videoUrl, kind: 'gif' })).status, 400, 'bad kind rejected');

    // 4) WS listeners
    const aliceWs = await wsConnect(PORT, 'tokenAlice'); sockets.push(aliceWs);
    const bobWs = await wsConnect(PORT, 'tokenBob'); sockets.push(bobWs);

    // 5) alice posts a "contacts" story (bob is her contact; carol is blocked)
    r = await call('tokenAlice', 'POST', '/api/stories', { media: uploadUrl, caption: 'سلام دنیا', privacy: 'contacts' });
    assert.strictEqual(r.status, 201);
    const contactsStory = r.d.story;
    assert.strictEqual(contactsStory.own, true);
    assert.strictEqual(contactsStory.privacy, undefined, 'privacy is not leaked in view');
    assert.strictEqual(contactsStory.caption, 'سلام دنیا');
    assert.ok(contactsStory.expiresAt - contactsStory.createdAt === 24 * 60 * 60 * 1000, 'TTL is 24h');

    const changed = await bobWs.wait((d) => d.type === 'stories-changed' && d.reason === 'new');
    assert.ok(changed, 'bob receives stories-changed for new story');

    // bob (contact) sees it; carol (not contact) does not; alice sees own
    r = await call('tokenBob', 'GET', '/api/stories');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.groups.length, 1);
    assert.strictEqual(r.d.groups[0].username, 'alice');
    assert.strictEqual(r.d.groups[0].unviewed, 1);
    assert.strictEqual(r.d.groups[0].stories[0].viewed, false);
    r = await call('tokenCarol', 'GET', '/api/stories');
    assert.strictEqual(r.d.groups.length, 0, 'non-contact cannot see contacts story');
    r = await call('tokenAlice', 'GET', '/api/stories');
    assert.strictEqual(r.d.groups[0].username, 'alice');
    assert.strictEqual(r.d.groups[0].unviewed, 0, 'own group never unviewed');

    // 6) everyone story: bob sees, carol blocked cannot; unknown id 404
    r = await call('tokenAlice', 'POST', '/api/stories', { media: uploadUrl, caption: 'برای همه', privacy: 'everyone' });
    assert.strictEqual(r.status, 201);
    const pubStory = r.d.story;
    r = await call('tokenCarol', 'GET', '/api/stories');
    assert.strictEqual(r.d.groups.length, 0, 'blocked user cannot see everyone story');
    r = await call('tokenBob', 'GET', '/api/stories');
    assert.strictEqual(r.d.groups[0].stories.length, 2);
    assert.strictEqual((await call('tokenBob', 'POST', '/api/stories/nope/view')).status, 404);
    assert.strictEqual((await call('tokenCarol', 'POST', '/api/stories/' + pubStory.id + '/view')).status, 404, 'blocked viewer gets 404');

    // 7) views: bob views, dedup, alice notified, counters shown to owner only
    r = await call('tokenBob', 'POST', '/api/stories/' + contactsStory.id + '/view');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.added, true);
    assert.strictEqual(r.d.views, undefined, 'viewer response must not expose the view counter');
    const viewEvt = await aliceWs.wait((d) => d.type === 'story:view' && d.storyId === contactsStory.id);
    assert.ok(viewEvt, 'owner receives story:view');
    assert.strictEqual(viewEvt.count, 1);
    r = await call('tokenBob', 'POST', '/api/stories/' + contactsStory.id + '/view');
    assert.strictEqual(r.d.added, false, 'repeat view is deduplicated');
    assert.strictEqual(r.d.views, undefined, 'dedup response hides views too');
    r = await call('tokenBob', 'GET', '/api/stories');
    const bobSeen = r.d.groups[0].stories.find((s) => s.id === contactsStory.id);
    assert.strictEqual(bobSeen.viewed, true);
    assert.strictEqual(bobSeen.views, undefined, 'view count hidden from non-owners');
    assert.strictEqual(bobSeen.viewers, undefined, 'viewers list hidden from viewers');
    r = await call('tokenAlice', 'GET', '/api/stories');
    const ownSeen = r.d.groups[0].stories.find((s) => s.id === contactsStory.id);
    assert.strictEqual(ownSeen.views, 1);
    assert.strictEqual(ownSeen.viewers.length, 1);
    assert.strictEqual(ownSeen.viewers[0].user.username, 'bob');
    // self view keeps owner counters
    r = await call('tokenAlice', 'POST', '/api/stories/' + contactsStory.id + '/view');
    assert.strictEqual(r.d.self, true);
    assert.strictEqual(r.d.views, 1);

    // 7b) selected audience: only dave sees it (not bob, not blocked carol)
    r = await call('tokenAlice', 'POST', '/api/stories', { media: uploadUrl, caption: 'فقط برای دیو', privacy: 'selected', audience: ['dave', 'nobody'] });
    assert.strictEqual(r.status, 201);
    const selectedStory = r.d.story;
    assert.deepStrictEqual(selectedStory.audience, ['dave'], 'audience is sanitized');
    r = await call('tokenDave', 'GET', '/api/stories');
    assert.ok(r.d.groups.some((g) => g.username === 'alice' && g.stories.some((s) => s.id === selectedStory.id)), 'selected viewer sees story');
    const daveSelected = r.d.groups.find((g) => g.username === 'alice').stories.find((s) => s.id === selectedStory.id);
    assert.strictEqual(daveSelected.views, undefined);
    assert.strictEqual(daveSelected.audience, undefined, 'audience list hidden from non-owners');
    r = await call('tokenBob', 'GET', '/api/stories');
    assert.ok(!r.d.groups.some((g) => g.username === 'alice' && g.stories.some((s) => s.id === selectedStory.id)), 'non-selected contact cannot see selected story');
    assert.strictEqual((await call('tokenBob', 'POST', '/api/stories/' + selectedStory.id + '/view')).status, 404, 'non-selected view rejected');
    assert.strictEqual((await call('tokenCarol', 'POST', '/api/stories/' + selectedStory.id + '/view')).status, 404, 'blocked user still cannot see selected story');

    // 7c) short video story: stored with kind=video
    assert.strictEqual((await call('tokenBob', 'POST', '/api/stories', { media: videoUrl, privacy: 'everyone' })).status, 201, 'video story accepted');
    r = await call('tokenBob', 'GET', '/api/stories');
    const videoStory = r.d.groups.find((g) => g.username === 'bob').stories[0];
    assert.strictEqual(videoStory.kind, 'video');
    assert.strictEqual(videoStory.media, videoUrl);
    assert.strictEqual((await call('tokenBob', 'DELETE', '/api/stories/' + videoStory.id)).status, 200);

    // 8) reactions
    assert.strictEqual((await call('tokenBob', 'POST', '/api/stories/' + pubStory.id + '/react', { emoji: '💩' })).status, 400, 'unknown emoji rejected');
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/stories/' + pubStory.id + '/react', { emoji: '❤️' })).status, 400, 'self reaction rejected');
    r = await call('tokenBob', 'POST', '/api/stories/' + pubStory.id + '/react', { emoji: '❤️' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.active, true);
    assert.strictEqual(r.d.myReaction, '❤️');
    assert.strictEqual(r.d.reactCounts['❤️'], 1);
    const reactEvt = await aliceWs.wait((d) => d.type === 'story:react' && d.storyId === pubStory.id && d.active === true);
    assert.ok(reactEvt, 'owner receives story:react');
    assert.strictEqual(reactEvt.emoji, '❤️');
    // toggle off
    r = await call('tokenBob', 'POST', '/api/stories/' + pubStory.id + '/react', { emoji: '❤️' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.active, false);
    assert.strictEqual(r.d.myReaction, null);
    assert.deepStrictEqual(r.d.reactCounts, {});
    await aliceWs.wait((d) => d.type === 'story:react' && d.storyId === pubStory.id && d.active === false);
    // switch reaction
    r = await call('tokenBob', 'POST', '/api/stories/' + pubStory.id + '/react', { emoji: '🔥' });
    assert.strictEqual(r.d.active, true);
    assert.strictEqual(r.d.myReaction, '🔥');

    // 9) replies -> DM message, WS broadcast
    assert.strictEqual((await call('tokenAlice', 'POST', '/api/stories/' + pubStory.id + '/reply', { text: 'x' })).status, 400, 'self reply rejected');
    assert.strictEqual((await call('tokenBob', 'POST', '/api/stories/' + pubStory.id + '/reply', { text: '   ' })).status, 400, 'empty reply rejected');
    assert.strictEqual((await call('tokenBob', 'POST', '/api/stories/' + pubStory.id + '/reply', { text: 'x'.repeat(301) })).status, 413, 'long reply rejected');
    assert.strictEqual((await call('tokenCarol', 'POST', '/api/stories/' + pubStory.id + '/reply', { text: 'hi' })).status, 404, 'blocked reply rejected');
    r = await call('tokenBob', 'POST', '/api/stories/' + pubStory.id + '/reply', { text: 'چه عکس قشنگی' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.roomId, 'dm:alice|bob');
    assert.strictEqual(r.d.message.kind, 'text');
    assert.ok(r.d.message.content.includes('چه عکس قشنگی'));
    assert.ok(r.d.message.content.includes('برای همه'));
    const dmEvt = await aliceWs.wait((d) => d.type === 'message' && d.message && d.message.roomId === 'dm:alice|bob' && d.message.content.includes('چه عکس قشنگی'));
    assert.ok(dmEvt, 'reply delivered to owner as a normal DM message');
    assert.strictEqual(r.d.message.storyReply, true, 'reply message carries storyReply flag');
    // Chat-list previews must carry the flag too, otherwise the client renders
    // the raw «پاسخ به استوری …» prefix and hides the actual reply text.
    const aliceReload = await wsConnect(PORT, 'tokenAlice'); sockets.push(aliceReload);
    assert.strictEqual(aliceReload.ready.previews['dm:alice|bob'].storyReply, true, 'preview keeps storyReply flag');
    assert.ok(aliceReload.ready.previews['dm:alice|bob'].content.includes('چه عکس قشنگی'), 'preview content contains reply');

    // 10) delete ownership
    assert.strictEqual((await call('tokenBob', 'DELETE', '/api/stories/' + pubStory.id)).status, 403, 'non-owner cannot delete');
    r = await call('tokenAlice', 'DELETE', '/api/stories/' + pubStory.id);
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await call('tokenAlice', 'DELETE', '/api/stories/' + pubStory.id)).status, 404, 'second delete 404');
    r = await call('tokenBob', 'GET', '/api/stories');
    assert.strictEqual(r.d.groups[0].stories.length, 1, 'deleted story gone');

    // 11) per-user rate limit on posting (10/min)
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      r = await call('tokenDave', 'POST', '/api/stories', { media: uploadUrl, privacy: 'everyone' });
      lastStatus = r.status;
      if (lastStatus === 429) break;
    }
    assert.strictEqual(lastStatus, 429, 'story posting rate limited');
  } finally {
    for (const s of sockets) { try { s.ws.close(); } catch (e) {} }
    try { child.kill(); } catch (e) {}
    try { fs.unlinkSync(path.join(UPLOAD_DIR, uploadName)); } catch (e) {}
    try { fs.unlinkSync(path.join(UPLOAD_DIR, videoName)); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});
