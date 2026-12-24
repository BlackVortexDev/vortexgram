// Feed (stage 3) API regression tests — file backend + spawned server.
// Run: node --test tests/feed.test.js
// Covers auth, pagination, 500-char limit, image/doc validation, doc sharing,
// like/bookmark/repost toggles, threads, follow/block/mute, profiles, reports,
// admin removal, delete cascade, restricted users and write rate limits.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 41993;

function seedDb(dir) {
  const users = [
    { username: 'alice', displayName: 'Alice', bio: 'alice bio', avatar: '/uploads/alice.png' },
    { username: 'bob', displayName: 'Bob', bio: 'bob bio' },
    { username: 'carol', displayName: 'Carol' },
    { username: 'admin', displayName: 'Admin', isAdmin: true },
    { username: 'dave', displayName: 'Dave' },
    { username: 'eve', displayName: 'Eve' },
  ];
  const posts = [];
  for (let i = 0; i < 32; i++) {
    posts.push({
      id: 'seed' + String(i).padStart(2, '0'),
      author: i % 2 === 0 ? 'bob' : 'carol',
      text: 'seed post ' + i,
      image: null, doc: null, replyTo: null, rootId: null,
      createdAt: 1000 + i,
    });
  }
  const db = {
    users,
    userFlags: { eve: { restricted: true } },
    groups: [],
    messages: {},
    docs: {
      doc1: { id: 'doc1', owner: 'alice', title: 'Travel guide', markdown: '## hi\n\n**bold**', summary: 'hi bold', createdAt: 10, updatedAt: 11 },
    },
    feedPosts: posts,
    reports: [],
    sessions: {
      tokenAlice: { username: 'alice', exp: Date.now() + 3600000 },
      tokenBob: { username: 'bob', exp: Date.now() + 3600000 },
      tokenCarol: { username: 'carol', exp: Date.now() + 3600000 },
      tokenAdmin: { username: 'admin', exp: Date.now() + 3600000 },
      tokenDave: { username: 'dave', exp: Date.now() + 3600000 },
      tokenEve: { username: 'eve', exp: Date.now() + 3600000 },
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
      if (acc.includes('vortexgram on http://localhost:' + port)) { clearTimeout(to); resolve(); }
    });
    child.stderr.on('data', () => {});
    child.on('exit', (c) => reject(new Error('server exited early ' + c)));
    child.on('error', (e) => reject(e));
  });
}

test('feed API: posts, threads, reactions, social edges, reports, limits', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-feed-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  try {
    await waitForBanner(child, PORT);
    const base = 'http://127.0.0.1:' + PORT;
    const call = async (token, method, p, body) => {
      const headers = {};
      if (token) headers.Authorization = 'Bearer ' + token;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      return { status: r.status, d };
    };
    const A = 'tokenAlice', B = 'tokenBob', C = 'tokenCarol', ADM = 'tokenAdmin', D = 'tokenDave', E = 'tokenEve';

    // 1) auth required
    assert.strictEqual((await call(null, 'GET', '/api/feed')).status, 401, 'GET feed requires auth');
    assert.strictEqual((await call(null, 'POST', '/api/feed/posts', { text: 'x' })).status, 401, 'POST post requires auth');

    // 2) pagination, ordering, cursor validation
    let r = await call(A, 'GET', '/api/feed?tab=foryou&limit=30');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.posts.length, 30, 'page 1 limited to 30');
    assert.strictEqual(r.d.hasMore, true);
    assert.ok(r.d.nextCursor, 'next cursor present');
    for (let i = 1; i < r.d.posts.length; i++) {
      assert.ok(r.d.posts[i - 1].createdAt >= r.d.posts[i].createdAt, 'sorted newest first');
    }
    const p1 = await call(A, 'GET', '/api/feed?tab=foryou&limit=30&cursor=' + encodeURIComponent(r.d.nextCursor));
    assert.strictEqual(p1.status, 200);
    assert.strictEqual(p1.d.posts.length, 2, 'page 2 has remaining 2');
    assert.strictEqual(p1.d.hasMore, false);
    assert.strictEqual(p1.d.nextCursor, null);
    const ids = new Set([...r.d.posts, ...p1.d.posts].map((x) => x.id));
    assert.strictEqual(ids.size, 32, 'no duplicate posts across pages');
    assert.strictEqual((await call(A, 'GET', '/api/feed?cursor=bogus')).status, 400, 'invalid cursor rejected');

    // 3) validation + creation
    assert.strictEqual((await call(A, 'POST', '/api/feed/posts', { text: '   ' })).status, 400, 'empty post rejected');
    assert.strictEqual((await call(A, 'POST', '/api/feed/posts', { text: 'x'.repeat(501) })).status, 400, '501 chars rejected');
    assert.strictEqual((await call(A, 'POST', '/api/feed/posts', { text: 'x', image: 'https://evil.example/a.png' })).status, 400, 'external image rejected');
    assert.strictEqual((await call(A, 'POST', '/api/feed/posts', { text: 'x', image: 'javascript:alert(1)' })).status, 400, 'javascript image rejected');
    assert.strictEqual((await call(A, 'POST', '/api/feed/posts', { text: 'x', image: '/uploads/../secret' })).status, 400, 'path traversal image rejected');
    assert.strictEqual((await call(E, 'POST', '/api/feed/posts', { text: 'restricted' })).status, 403, 'restricted user cannot post');

    r = await call(A, 'POST', '/api/feed/posts', { text: 'a'.repeat(500) });
    assert.strictEqual(r.status, 200, '500 chars accepted');
    const maxPost = r.d.post;
    assert.strictEqual(maxPost.text.length, 500);
    assert.strictEqual(maxPost.author.username, 'alice');
    assert.strictEqual(maxPost.author.verified, false);
    assert.strictEqual(maxPost.canDelete, true);

    r = await call(A, 'POST', '/api/feed/posts', { text: 'hello feed', image: '/uploads/alice-pic.png' });
    assert.strictEqual(r.status, 200);
    const alicePost = r.d.post;
    assert.strictEqual(alicePost.image, '/uploads/alice-pic.png');

    // 4) attached markdown doc: access control + shared read + private doc snapshot
    r = await call(B, 'POST', '/api/feed/posts', { text: 'steal doc', docId: 'doc1' });
    assert.strictEqual(r.status, 403, 'bob cannot attach alice private doc before sharing');
    r = await call(B, 'GET', '/api/docs/doc1');
    assert.strictEqual(r.status, 403, 'bob cannot read private doc before sharing');
    r = await call(A, 'POST', '/api/feed/posts', { text: 'with doc', docId: 'doc1' });
    assert.strictEqual(r.status, 200, 'alice attaches own doc');
    const docPost = r.d.post;
    assert.strictEqual(docPost.doc.id, 'doc1');
    assert.strictEqual(docPost.doc.title, 'Travel guide');
    assert.ok(!('markdown' in docPost.doc), 'feed snapshot has no markdown body');
    r = await call(B, 'GET', '/api/docs/doc1');
    assert.strictEqual(r.status, 200, 'doc becomes readable once attached to a public feed post');
    assert.strictEqual(r.d.doc.markdown, '## hi\n\n**bold**');

    // 5) reactions toggle + counts + per-user state
    r = await call(B, 'POST', '/api/feed/posts/' + alicePost.id + '/like');
    assert.deepStrictEqual([r.status, r.d.liked, r.d.active, r.d.count], [200, true, true, 1]);
    r = await call(A, 'POST', '/api/feed/posts/' + alicePost.id + '/like');
    assert.strictEqual(r.d.count, 2, 'two likes');
    r = await call(B, 'GET', '/api/feed?tab=foryou&limit=30');
    let seen = r.d.posts.find((p) => p.id === alicePost.id);
    assert.strictEqual(seen.liked, true, 'viewer liked flag true for bob');
    assert.strictEqual(seen.likes, 2);
    r = await call(B, 'POST', '/api/feed/posts/' + alicePost.id + '/like');
    assert.deepStrictEqual([r.d.liked, r.d.count], [false, 1], 'unlike decrements');
    r = await call(A, 'POST', '/api/feed/posts/' + alicePost.id + '/bookmark');
    assert.deepStrictEqual([r.d.bookmarked, r.d.count], [true, 1]);
    r = await call(A, 'POST', '/api/feed/posts/' + alicePost.id + '/repost');
    assert.deepStrictEqual([r.d.reposted, r.d.count], [true, 1]);
    r = await call(A, 'GET', '/api/feed?tab=foryou&limit=30');
    seen = r.d.posts.find((p) => p.id === alicePost.id);
    assert.strictEqual(seen.bookmarked, true);
    assert.strictEqual(seen.reposted, true);
    assert.strictEqual((await call(B, 'POST', '/api/feed/posts/nope/like')).status, 404, 'like missing post 404');

    // 6) replies, thread view, cascade delete
    r = await call(B, 'POST', '/api/feed/posts', { text: 'reply one', replyTo: alicePost.id });
    assert.strictEqual(r.status, 200);
    const reply = r.d.post;
    assert.strictEqual(reply.replyTo, alicePost.id);
    assert.strictEqual(reply.rootId, alicePost.id);
    r = await call(A, 'GET', '/api/feed?tab=foryou&limit=30');
    assert.ok(!r.d.posts.some((p) => p.id === reply.id), 'replies excluded from main feed');
    assert.strictEqual(r.d.posts.find((p) => p.id === alicePost.id).replies, 1, 'reply count on root');
    r = await call(A, 'GET', '/api/feed/posts/' + alicePost.id);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.root.id, alicePost.id);
    assert.strictEqual(r.d.replies.length, 1);
    assert.strictEqual(r.d.replies[0].id, reply.id);
    assert.strictEqual(r.d.focus, null);
    r = await call(C, 'POST', '/api/feed/posts', { text: 'nested reply', replyTo: reply.id });
    assert.strictEqual(r.status, 200);
    const nested = r.d.post;
    assert.strictEqual(nested.rootId, alicePost.id, 'nested reply keeps root');
    r = await call(A, 'GET', '/api/feed/posts/' + nested.id);
    assert.strictEqual(r.d.root.id, alicePost.id);
    assert.strictEqual(r.d.focus, nested.id);
    assert.strictEqual(r.d.parent && r.d.parent.id, reply.id, 'focus parent present');
    assert.strictEqual((await call(B, 'POST', '/api/feed/posts', { text: 'x', replyTo: 'missing' })).status, 404);
    assert.strictEqual((await call(B, 'DELETE', '/api/feed/posts/' + alicePost.id)).status, 403, 'non-author cannot delete');
    r = await call(A, 'DELETE', '/api/feed/posts/' + alicePost.id);
    assert.strictEqual(r.status, 200);
    assert.ok(r.d.removed >= 3, 'root + reply + nested removed');
    assert.strictEqual((await call(A, 'GET', '/api/feed/posts/' + alicePost.id)).status, 404, 'thread gone after delete');
    assert.strictEqual((await call(A, 'GET', '/api/feed/posts/' + reply.id)).status, 404, 'reply gone after cascade');

    // 7) follow + following tab + profile shape
    r = await call(C, 'POST', '/api/feed/users/bob/follow');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.following, true);
    assert.strictEqual(r.d.followers, 1);
    r = await call(C, 'GET', '/api/feed?tab=following&limit=30');
    assert.strictEqual(r.status, 200);
    assert.ok(r.d.posts.length > 0 && r.d.posts.length <= 30, 'following tab has bob posts');
    assert.ok(r.d.posts.every((p) => p.author.username === 'bob' || p.author.username === 'carol'), 'following tab only followed + self');
    r = await call(C, 'GET', '/api/feed/users/bob');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.user.username, 'bob');
    assert.strictEqual(r.d.isFollowing, true);
    assert.strictEqual(r.d.isSelf, false);
    assert.strictEqual(r.d.counts.followers, 1);
    assert.ok(r.d.counts.posts >= 16 && Array.isArray(r.d.posts), 'profile has posts');
    r = await call(C, 'POST', '/api/feed/users/bob/follow');
    assert.deepStrictEqual([r.d.following, r.d.followers], [false, 0], 'unfollow toggles back');
    assert.strictEqual((await call(C, 'POST', '/api/feed/users/carol/follow')).status, 400, 'cannot follow self');
    assert.strictEqual((await call(C, 'POST', '/api/feed/users/ghost/follow')).status, 404, 'follow unknown 404');

    // 8) mute hides from feed but keeps profile
    r = await call(C, 'POST', '/api/feed/users/bob/mute');
    assert.strictEqual(r.d.muted, true);
    r = await call(C, 'GET', '/api/feed?tab=foryou&limit=30');
    assert.ok(!r.d.posts.some((p) => p.author.username === 'bob'), 'muted author hidden from feed');
    r = await call(C, 'GET', '/api/feed/users/bob');
    assert.strictEqual(r.d.isMuted, true);
    assert.ok(r.d.posts.length > 0, 'muted profile still lists posts');
    r = await call(C, 'POST', '/api/feed/users/bob/mute');
    assert.strictEqual(r.d.muted, false);
    r = await call(C, 'GET', '/api/feed?tab=foryou&limit=30');
    assert.ok(r.d.posts.some((p) => p.author.username === 'bob'), 'unmute restores feed');

    // 9) block hides both ways, cuts follows, blocks interactions
    await call(C, 'POST', '/api/feed/users/bob/follow');
    r = await call(C, 'POST', '/api/feed/users/bob/block');
    assert.strictEqual(r.d.blocked, true);
    r = await call(C, 'GET', '/api/feed?tab=foryou&limit=30');
    assert.ok(!r.d.posts.some((p) => p.author.username === 'bob'), 'blocked author hidden from feed');
    r = await call(C, 'GET', '/api/feed/users/bob');
    assert.strictEqual(r.d.isBlocked, true);
    assert.strictEqual(r.d.posts.length, 0, 'blocked profile hides posts');
    assert.strictEqual(r.d.isFollowing, false, 'block removes follow edge');
    r = await call(B, 'GET', '/api/feed?tab=foryou&limit=30');
    assert.ok(!r.d.posts.some((p) => p.author.username === 'carol'), 'block is symmetric in feed');
    const carolSeed = r.d.posts.length ? null : null;
    r = await call(B, 'POST', '/api/feed/users/carol/follow');
    assert.strictEqual(r.status, 403, 'blocked user cannot follow');
    r = await call(B, 'GET', '/api/feed/users/carol');
    assert.strictEqual(r.d.isBlocked, true);
    r = await call(C, 'POST', '/api/feed/users/bob/block');
    assert.strictEqual(r.d.blocked, false, 'unblock toggles off');
    r = await call(C, 'GET', '/api/feed/users/bob');
    assert.strictEqual(r.d.isBlocked, false);
    assert.ok(r.d.posts.length > 0, 'unblock restores profile posts');
    void carolSeed;

    // 10) reports + admin removal cascade
    r = await call(B, 'POST', '/api/feed/posts/' + docPost.id + '/report', { reason: 'spam' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await call(A, 'POST', '/api/feed/posts/' + maxPost.id + '/report', { reason: 'x' })).status, 400, 'cannot report own post');
    assert.strictEqual((await call(B, 'POST', '/api/feed/posts/nope/report', { reason: 'x' })).status, 404);
    r = await call(ADM, 'GET', '/api/admin/reports');
    assert.strictEqual(r.status, 200);
    const rep = (r.d.reports || []).find((x) => x.type === 'feed' && x.postId === docPost.id);
    assert.ok(rep, 'feed report listed for admin');
    assert.strictEqual((await call(B, 'POST', '/api/admin/reports/' + rep.id + '/delete-message')).status, 403, 'non-admin cannot remove');
    r = await call(ADM, 'POST', '/api/admin/reports/' + rep.id + '/delete-message');
    assert.strictEqual(r.status, 200);
    assert.ok(r.d.removed >= 1);
    assert.strictEqual((await call(A, 'GET', '/api/feed/posts/' + docPost.id)).status, 404, 'reported post removed');
    r = await call(ADM, 'GET', '/api/admin/reports');
    assert.ok(!(r.d.reports || []).some((x) => x.id === rep.id), 'report cleared after removal');

    // 11) own profile
    r = await call(A, 'GET', '/api/feed/users/alice');
    assert.strictEqual(r.d.isSelf, true);
    assert.ok(r.d.posts.some((p) => p.id === maxPost.id));
    assert.strictEqual(r.d.counts.posts, r.d.posts.length, 'profile post count matches list');

    // 12) write rate limit (12 posts/min per user)
    let okCount = 0, limited = 0;
    for (let i = 0; i < 13; i++) {
      const rr = await call(D, 'POST', '/api/feed/posts', { text: 'rate ' + i });
      if (rr.status === 200) okCount++;
      else if (rr.status === 429) limited++;
    }
    assert.strictEqual(okCount, 12, '12 posts allowed per minute');
    assert.strictEqual(limited, 1, '13th post rate-limited');
  } finally {
    child.kill();
  }
});
