// Identity cards + Theme builder (stages 10–11) regression tests.
// Run: node --test tests/identity.test.js
// Covers GET/PUT /api/identity validation and persistence, private-by-default
// visibility, Unicode sanitization (headline/location/displayName), identical
// 404 for unknown vs private cards, GET rate limit (60/min per user+IP),
// public SSR card page (/id/:username) with OG/Twitter meta + security headers,
// client wiring, version sync, CSS token constraints and CSP.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 41984;

function seedDb(dir) {
  const now = Date.now();
  const users = [
    {
      username: 'alice', displayName: 'Alice', isPremium: true, isAdmin: false, banned: false,
      createdAt: now - 86400000 * 200, avatar: '/uploads/alice.png', bio: 'Alice bio here',
      contacts: ['carol'],
      settings: { privacy: { profilePhoto: 'contacts', bio: 'nobody' } },
    },
    { username: 'bob', displayName: 'Bob', isPremium: false, isAdmin: false, banned: false, createdAt: now - 86400000 * 30, avatar: '/uploads/bob.png', contacts: [], settings: {} },
    { username: 'carol', displayName: 'Carol', isPremium: false, isAdmin: false, banned: false, contacts: ['alice'], settings: {} },
    { username: 'dave', displayName: 'Dave', isPremium: false, isAdmin: true, banned: false, contacts: [], settings: {} },
  ];
  const db = {
    users,
    groups: [],
    messages: {},
    renameRequests: [],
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
      if (acc.includes('http://localhost:' + port)) { clearTimeout(to); resolve(); }
    });
    child.stderr.on('data', () => {});
    child.on('exit', (c) => reject(new Error('server exited early ' + c)));
    child.on('error', (e) => reject(e));
  });
}

test('identity REST: private default, validation, unicode sanitization, unified 404 and public SSR page', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-identity-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  try {
    await waitForBanner(child, PORT);
    const base = 'http://127.0.0.1:' + PORT;
    const call = async (token, method, p, body, opts) => {
      const headers = {};
      if (token) headers.Authorization = 'Bearer ' + token;
      let payload;
      if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      if (opts && opts.headers) Object.assign(headers, opts.headers);
      const r = await fetch(base + p, { method, headers, body: payload, redirect: opts && opts.redirect ? opts.redirect : 'follow' });
      const text = await r.text();
      let d = {};
      try { d = JSON.parse(text); } catch (e) {}
      return { status: r.status, d, text, headers: r.headers };
    };

    // 1) auth required
    assert.strictEqual((await call(null, 'GET', '/api/identity')).status, 401, 'GET own identity requires auth');
    assert.strictEqual((await call(null, 'PUT', '/api/identity', { headline: 'x' })).status, 401, 'PUT identity requires auth');
    assert.strictEqual((await call(null, 'GET', '/api/identity/alice')).status, 401, 'public card requires auth');

    // 2) private-by-default: new users and legacy users without identity stay private
    let r = await call('tokenBob', 'GET', '/api/identity');
    assert.strictEqual(r.status, 200);
    assert.ok(r.d.ok && r.d.identity);
    assert.strictEqual(r.d.identity.enabled, false, 'identity card is private by default');
    assert.strictEqual(r.d.identity.headline, '');
    assert.strictEqual(r.d.identity.location, '');
    assert.strictEqual(r.d.identity.website, '');
    assert.strictEqual(r.d.identity.accent, 'blue');
    assert.strictEqual(r.d.identity.style, 'glass');
    assert.strictEqual(r.d.identity.showSince, true);

    // legacy user alice has no identity object at all → also private
    r = await call('tokenAlice', 'GET', '/api/identity');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.identity.enabled, false, 'legacy user without identity field is private');

    // 3) validation errors
    const bad = [
      [{ headline: 42 }, 'headline type'],
      [{ headline: 'x'.repeat(81) }, 'headline too long'],
      [{ location: 'y'.repeat(61) }, 'location too long'],
      [{ website: 'example.com' }, 'website needs scheme'],
      [{ website: 'javascript:alert(1)' }, 'website scheme rejected'],
      [{ website: 'https://' }, 'website host required'],
      [{ accent: 'magenta' }, 'unknown accent'],
      [{ accent: 'custom' }, 'custom without hex'],
      [{ accent: 'custom', accentCustom: '#12' }, 'bad hex'],
      [{ accent: 'custom', accentCustom: 'red' }, 'named color rejected'],
      [{ style: 'neon' }, 'unknown style'],
      [{ enabled: 'yes' }, 'enabled boolean'],
      [{ showSince: 1 }, 'showSince boolean'],
    ];
    for (const [body, label] of bad) {
      const res = await call('tokenBob', 'PUT', '/api/identity', body);
      assert.strictEqual(res.status, 400, label + ' should reject');
      assert.ok(res.d.error, label + ' has error message');
    }

    // 4) valid update + normalization
    r = await call('tokenBob', 'PUT', '/api/identity', {
      enabled: true,
      headline: '  Designer\u0000  &   builder  ',
      location: ' تهران، ایران ',
      website: 'https://example.com/me',
      accent: 'purple',
      style: 'aurora',
      showSince: false,
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.identity.enabled, true, 'explicit opt-in turns card public');
    assert.strictEqual(r.d.identity.headline, 'Designer & builder');
    assert.strictEqual(r.d.identity.location, 'تهران، ایران');
    assert.strictEqual(r.d.identity.website, 'https://example.com/me');
    assert.strictEqual(r.d.identity.accent, 'violet', 'purple alias mapped to violet');
    assert.strictEqual(r.d.identity.style, 'aurora');
    assert.strictEqual(r.d.identity.showSince, false);
    assert.ok(r.d.identity.updatedAt > 0);

    // persistence
    r = await call('tokenBob', 'GET', '/api/identity');
    assert.strictEqual(r.d.identity.headline, 'Designer & builder');
    assert.strictEqual(r.d.identity.accent, 'violet');

    // custom accent stored
    r = await call('tokenBob', 'PUT', '/api/identity', { accent: 'custom', accentCustom: '#4f7cff' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.identity.accent, 'custom');
    assert.strictEqual(r.d.identity.accentCustom, '#4f7cff');
    // switching away clears custom hex
    r = await call('tokenBob', 'PUT', '/api/identity', { accent: 'teal', accentCustom: '#4f7cff' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.identity.accent, 'teal');
    assert.strictEqual(r.d.identity.accentCustom, '');

    // 5) Unicode sanitization on headline + location (every required range)
    const unicodeRuns = [
      ['U+200B–U+200F', 'A\u200BB\u200CC\u200DD\u200EE\u200FF', 'ABCDEF'],
      ['U+202A–U+202E', 'A\u202AB\u202BC\u202CD\u202DE\u202EF', 'ABCDEF'],
      ['U+2066–U+2069', 'A\u2066B\u2067C\u2068D\u2069E', 'ABCDE'],
      ['U+FEFF', 'A\uFEFFB', 'AB'],
      ['C0 controls', 'A\u0000B\u0009C\u001fD', 'ABCD'],
      ['DEL/C1 controls', 'A\u007fB\u0085C\u009fD', 'ABCD'],
    ];
    for (const [label, input, expected] of unicodeRuns) {
      r = await call('tokenCarol', 'PUT', '/api/identity', { headline: 'H' + input + 'Z', location: input });
      assert.strictEqual(r.status, 200, label + ' status');
      assert.strictEqual(r.d.identity.headline, 'H' + expected + 'Z', label + ' headline stripped');
      assert.strictEqual(r.d.identity.location, expected, label + ' location stripped');
    }
    r = await call('tokenCarol', 'PUT', '/api/identity', { website: 'https://exa\u200Bmple.com/\u202Eme' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.identity.website, 'https://example.com/me', 'website format chars stripped');

    // 6) displayName Unicode sanitization across write endpoints
    r = await call('tokenDave', 'POST', '/api/rename', { displayName: 'Da\u200Bve\u202E\u2066\uFEFF\u0000X' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.me.displayName, 'DaveX', 'admin /api/rename sanitizes displayName');
    r = await call('tokenDave', 'POST', '/api/rename', { displayName: 'Dave' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.me.displayName, 'Dave');

    r = await call('tokenCarol', 'POST', '/api/rename', { displayName: 'C\u200Bar\u202Eol\u2066\uFEFF\u0009Test' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.applied, false);
    r = await call('tokenDave', 'GET', '/api/admin/requests');
    assert.strictEqual(r.status, 200);
    const carolReq = r.d.requests.find((x) => x.username === 'carol');
    assert.ok(carolReq, 'rename request recorded');
    assert.strictEqual(carolReq.newName, 'CarolTest', 'pending rename request sanitized');
    r = await call('tokenDave', 'POST', '/api/admin/requests/' + carolReq.id, { approve: true });
    assert.strictEqual(r.status, 200);
    r = await call('tokenCarol', 'GET', '/api/me');
    assert.strictEqual(r.d.me.displayName, 'CarolTest', 'approved rename sanitized and applied');

    r = await call('tokenDave', 'PATCH', '/api/user/me', { displayName: 'D\u200Bave2\u2067' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.me.displayName, 'Dave2', 'PATCH /api/user/me sanitizes displayName');
    r = await call('tokenDave', 'PATCH', '/api/user/me', { displayName: 'Dave' });
    assert.strictEqual(r.status, 200);

    r = await call('tokenDave', 'POST', '/api/admin/displayname', { username: 'carol', displayName: 'Car\u202Eol2\uFEFF' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.user.displayName, 'Carol2', 'admin displayname endpoint sanitizes');

    r = await call(null, 'POST', '/api/register', { username: 'uniuser', password: 'Test12345!', displayName: 'U\u200Bn\u202Ei\u2066\uFEFF\u0000X' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    assert.strictEqual(r.d.me.displayName, 'UniX', 'register sanitizes displayName');

    // 7) public card for bob (self + others), memberSince hidden when showSince false
    r = await call('tokenBob', 'GET', '/api/identity/bob');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.card.isSelf, true);
    assert.strictEqual(r.d.card.headline, 'Designer & builder');
    assert.strictEqual(r.d.card.showSince, false);
    assert.strictEqual(r.d.card.memberSince, null, 'memberSince null when showSince off');
    r = await call('tokenAlice', 'GET', '/api/identity/bob');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.card.isSelf, false);
    assert.strictEqual(r.d.card.headline, 'Designer & builder');
    assert.ok(!('phone' in r.d.card) && !('birthday' in r.d.card), 'no sensitive fields exposed');

    // showSince true gives memberSince
    r = await call('tokenBob', 'PUT', '/api/identity', { showSince: true });
    assert.strictEqual(r.status, 200);
    r = await call('tokenAlice', 'GET', '/api/identity/bob');
    assert.ok(r.d.card.memberSince > 0, 'memberSince present when showSince on');

    // 8) privacy tiers on alice after explicit opt-in: profilePhoto=contacts, bio=nobody
    r = await call('tokenAlice', 'PUT', '/api/identity', { enabled: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.identity.enabled, true);
    r = await call('tokenAlice', 'GET', '/api/identity/alice');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.card.avatar, '/uploads/alice.png', 'self sees avatar');
    assert.strictEqual(r.d.card.bio, 'Alice bio here', 'self sees bio');
    assert.strictEqual(r.d.card.isSelf, true);

    r = await call('tokenBob', 'GET', '/api/identity/alice');
    assert.strictEqual(r.status, 200, 'stranger still sees public card');
    assert.strictEqual(r.d.card.avatar, null, 'stranger cannot see contacts-only avatar');
    assert.strictEqual(r.d.card.bio, '', 'stranger cannot see nobody bio');
    assert.strictEqual(r.d.card.displayName, 'Alice');

    r = await call('tokenCarol', 'GET', '/api/identity/alice');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.card.avatar, '/uploads/alice.png', 'contact sees contacts-tier avatar');
    assert.strictEqual(r.d.card.bio, '', 'contact still cannot see nobody bio');

    r = await call('tokenDave', 'GET', '/api/identity/alice');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.d.card.avatar, '/uploads/alice.png', 'admin sees avatar');
    assert.strictEqual(r.d.card.bio, 'Alice bio here', 'admin sees bio');

    // 9) opt-out + unified 404 for unknown and private (non-self/non-admin)
    r = await call('tokenBob', 'PUT', '/api/identity', { enabled: false });
    assert.strictEqual(r.status, 200);
    const privateRes = await call('tokenAlice', 'GET', '/api/identity/bob');
    const missingRes = await call('tokenAlice', 'GET', '/api/identity/nosuchuser');
    assert.strictEqual(privateRes.status, 404, 'disabled card hidden from others with 404');
    assert.strictEqual(missingRes.status, 404, 'unknown user 404');
    assert.strictEqual(privateRes.text, missingRes.text, 'private and unknown responses are identical');
    assert.strictEqual(privateRes.d.error, missingRes.d.error);
    assert.ok(!('hidden' in privateRes.d), 'no hidden flag leaks card existence');
    r = await call('tokenBob', 'GET', '/api/identity/bob');
    assert.strictEqual(r.status, 200, 'owner can still load disabled card');
    assert.strictEqual(r.d.card.enabled, false);
    r = await call('tokenDave', 'GET', '/api/identity/bob');
    assert.strictEqual(r.status, 200, 'admin can view disabled card');

    // 10) public SSR card page /id/:username without login
    r = await call('tokenBob', 'PUT', '/api/identity', {
      enabled: true, headline: 'عنوان کارت عمومی', location: 'SECRET_LOC_MARKER',
      website: 'https://secret-site.example/', accent: 'pink', showSince: true,
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.d));
    r = await call('tokenBob', 'PATCH', '/api/user/me', { bio: 'BIO_SECRET_MARKER' });
    assert.strictEqual(r.status, 200);

    let rr = await call(null, 'GET', '/id/bob', undefined, { redirect: 'manual' });
    assert.strictEqual(rr.status, 200, 'public card SSR page is served without login');
    assert.ok((rr.headers.get('content-type') || '').includes('text/html'), 'SSR page is HTML');
    assert.strictEqual(rr.headers.get('cache-control'), 'no-store');
    assert.strictEqual(rr.headers.get('x-content-type-options'), 'nosniff');
    assert.strictEqual(rr.headers.get('x-frame-options'), 'DENY');
    assert.strictEqual(rr.headers.get('referrer-policy'), 'no-referrer');
    const csp = rr.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("script-src 'self'"), 'CSP kept on /id page');
    assert.ok(csp.includes("worker-src 'self' blob:"), 'worker-src kept on /id page');
    assert.ok(rr.text.includes('Bob'), 'name rendered');
    assert.ok(rr.text.includes('عنوان کارت عمومی'), 'headline rendered');
    assert.ok(rr.text.includes('--vx-pub-accent:#EC4899'), 'accent rendered');
    assert.ok(rr.text.includes('vx-pub-qr-svg') && rr.text.includes('<svg'), 'server-side QR rendered');
    assert.ok(rr.text.includes('باز کردن در Vortexgram'), 'open-in-app button rendered');
    assert.ok(rr.text.includes('/app?identity=bob'), 'button links to app card deep link');
    assert.ok(rr.text.includes('og:title') && rr.text.includes('og:description') && rr.text.includes('og:type') && rr.text.includes('og:url'), 'OpenGraph meta tags');
    assert.ok(rr.text.includes('og:image') && rr.text.includes('twitter:card') && rr.text.includes('twitter:title') && rr.text.includes('twitter:description') && rr.text.includes('twitter:image'), 'Twitter meta tags');
    assert.ok(rr.text.includes('/id/bob'), 'canonical card URL present');
    assert.ok(rr.text.includes('vx-pub-username') && rr.text.includes('@bob'), '@username is always shown under the name');
    assert.ok(rr.text.includes('/id/bob/og.png'), 'og:image points to the server-generated PNG');
    assert.ok(rr.text.includes('og:image:width') && rr.text.includes('content="1200"') && rr.text.includes('og:image:height') && rr.text.includes('content="630"'), 'OG image dimensions present');
    assert.ok(rr.text.includes('class="vx-pub-stage"') && rr.text.includes('class="vx-pub-card"') && rr.text.includes('vx-pub-sheen') && rr.text.includes('vx-pub-avatar'), 'glass card markup layers present');

    // Only public fields: no private fields / avatar / bio / location / website / script
    for (const secret of ['SECRET_LOC_MARKER', 'secret-site.example', 'BIO_SECRET_MARKER', '/uploads/', 'Alice bio here', '0912']) {
      assert.ok(!rr.text.includes(secret), 'SSR page must not leak ' + secret);
    }
    assert.ok(!/<script/i.test(rr.text), 'SSR page emits no scripts');
    assert.ok(!/\bphone\b|\bbirthday\b/i.test(rr.text), 'no sensitive field names in SSR page');

    // private or missing user → identical 404 response
    r = await call('tokenAlice', 'PUT', '/api/identity', { enabled: false });
    assert.strictEqual(r.status, 200);
    const idPrivate = await call(null, 'GET', '/id/alice', undefined, { redirect: 'manual' });
    const idMissing = await call(null, 'GET', '/id/nosuchuser', undefined, { redirect: 'manual' });
    const idBad = await call(null, 'GET', '/id/bad-name', undefined, { redirect: 'manual' });
    assert.strictEqual(idPrivate.status, 404, 'private card SSR page is 404');
    assert.strictEqual(idMissing.status, 404, 'missing user SSR page is 404');
    assert.strictEqual(idBad.status, 404, 'invalid username SSR page is 404');
    assert.strictEqual(idPrivate.text, idMissing.text, 'private and missing SSR responses are identical');
    assert.strictEqual(idBad.text, idMissing.text, 'invalid and missing SSR responses are identical');
    assert.ok(idMissing.text.includes('کارت هویت پیدا نشد'), '404 page carries generic message');
    assert.ok(!idPrivate.text.includes('Alice'), '404 page does not leak private user name');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('GET /id/:username/og.png: 1200x630 PNG, ETag/cache, generic cover for private + missing', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-identity-og-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT + 4) });
  try {
    await waitForBanner(child, PORT + 4);
    const base = 'http://127.0.0.1:' + (PORT + 4);
    const put = await fetch(base + '/api/identity', {
      method: 'PUT',
      headers: { Authorization: 'Bearer tokenBob', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, headline: 'عنوان کارت عمومی', accent: 'pink' }),
    });
    assert.strictEqual(put.status, 200);
    await put.text();
    // Public card: personalised PNG + caching headers + ETag revalidation
    const ogRes = await fetch(base + '/id/bob/og.png');
    assert.strictEqual(ogRes.status, 200, 'OG PNG served for a public card');
    assert.strictEqual(ogRes.headers.get('content-type'), 'image/png');
    assert.strictEqual(ogRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((ogRes.headers.get('cache-control') || '').includes('public'), 'OG PNG is publicly cacheable');
    assert.ok((ogRes.headers.get('cache-control') || '').includes('max-age=300'), 'OG PNG cache TTL');
    const ogEtag = ogRes.headers.get('etag');
    assert.ok(ogEtag, 'OG PNG carries an ETag');
    const ogBuf = Buffer.from(await ogRes.arrayBuffer());
    assert.ok(ogBuf.length > 2000, 'OG PNG has real image data');
    assert.deepStrictEqual([...ogBuf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'valid PNG magic');
    assert.strictEqual(ogBuf.readUInt32BE(16), 1200, 'OG PNG width is 1200');
    assert.strictEqual(ogBuf.readUInt32BE(20), 630, 'OG PNG height is 630');
    const og304 = await fetch(base + '/id/bob/og.png', { headers: { 'If-None-Match': ogEtag } });
    assert.strictEqual(og304.status, 304, 'OG PNG revalidates with ETag');
    assert.strictEqual(await og304.text(), '', '304 has no body');
    // Cached second request returns the exact same bytes
    const ogRes2 = await fetch(base + '/id/bob/og.png');
    const ogBuf2 = Buffer.from(await ogRes2.arrayBuffer());
    assert.ok(ogBuf2.equals(ogBuf), 'cached OG PNG is stable');
    // Private (alice has no enabled card) + missing get one identical generic cover
    const ogPriv = await fetch(base + '/id/alice/og.png');
    assert.strictEqual(ogPriv.status, 200, 'private card gets the generic OG cover');
    assert.ok((ogPriv.headers.get('cache-control') || '').includes('max-age=60'), 'generic cover has a short cache TTL');
    const privBuf = Buffer.from(await ogPriv.arrayBuffer());
    const ogMissing = await fetch(base + '/id/nosuchuser/og.png');
    assert.strictEqual(ogMissing.status, 200, 'missing card gets the generic OG cover');
    assert.strictEqual(ogMissing.headers.get('content-type'), 'image/png');
    const missBuf = Buffer.from(await ogMissing.arrayBuffer());
    assert.deepStrictEqual(privBuf, missBuf, 'generic OG cover is identical for private and missing users');
    assert.ok(!privBuf.equals(ogBuf), 'generic cover differs from the personalised card');
    assert.deepStrictEqual([...privBuf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'generic cover is a PNG');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('GET /api/identity/:username is rate limited to 60/min per user and IP', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-identity-rl-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT + 2), TRUST_PROXY: '1' });
  try {
    await waitForBanner(child, PORT + 2);
    const base = 'http://127.0.0.1:' + (PORT + 2);
    const hit = (token, user, ip) => fetch(base + '/api/identity/' + user, {
      headers: { Authorization: 'Bearer ' + token, 'CF-Connecting-IP': ip },
    });
    const ipA = '203.0.113.10';
    for (let i = 0; i < 60; i++) {
      const res = await hit('tokenBob', 'bob', ipA);
      assert.strictEqual(res.status, 200, 'request ' + (i + 1) + ' allowed');
      await res.text();
    }
    let res = await hit('tokenBob', 'bob', ipA);
    assert.strictEqual(res.status, 429, '61st request in a minute is rate limited');
    assert.ok((await res.json()).error, '429 carries an error message');
    // same user from another IP has a separate bucket
    res = await hit('tokenBob', 'bob', '203.0.113.11');
    assert.strictEqual(res.status, 200, 'same user on a different IP still allowed');
    await res.text();
    // another user from the first IP has a separate bucket
    res = await hit('tokenCarol', 'carol', ipA);
    assert.strictEqual(res.status, 200, 'another user on the same IP still allowed');
    await res.text();
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('GET /id/:username/og.png is rate limited to 120/min per IP', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-identity-og-rl-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT + 3), TRUST_PROXY: '1' });
  try {
    await waitForBanner(child, PORT + 3);
    const base = 'http://127.0.0.1:' + (PORT + 3);
    const ip = '203.0.113.55';
    let last = 0;
    for (let i = 0; i < 121; i++) {
      const res = await fetch(base + '/id/nosuchuser/og.png', { headers: { 'CF-Connecting-IP': ip } });
      last = res.status;
      if (i < 120) assert.strictEqual(res.status, 200, 'OG request ' + (i + 1) + ' allowed');
      await res.arrayBuffer();
      if (last === 429 && i < 120) break;
    }
    assert.strictEqual(last, 429, '121st OG request in a minute is rate limited');
    const other = await fetch(base + '/id/nosuchuser/og.png', { headers: { 'CF-Connecting-IP': '203.0.113.56' } });
    assert.strictEqual(other.status, 200, 'another IP has a separate OG bucket');
    await other.arrayBuffer();
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('identity + theme builder client wiring, version sync, CSS constraints and CSP', async () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const id = read('public/identity.js');
  const app = read('public/app.js');
  const css = read('public/tg/identity.css');
  const pubCss = read('public/tg/identity-public.css');
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const server = read('server.js');
  const qrMod = require('../public/qr.js');

  // client module surface + privacy default
  assert.ok(id.includes('window.VXIdentity'), 'VXIdentity exported');
  for (const fn of ['function openCard', 'function closeCard', 'function renderBuilder', 'function saveIdentity', 'function downloadCard', 'function buildQR', 'function renderCardNode']) {
    assert.ok(id.includes(fn), 'missing ' + fn);
  }
  assert.ok(id.includes('/api/identity'), 'uses identity REST API');
  assert.ok(id.includes('VXQR') && id.includes('encode'), 'local QR encoder');
  assert.ok(id.includes('createElement(\'canvas\')'), 'on-device canvas export');
  assert.ok(id.includes('toBlob') && id.includes('download'), 'PNG download');
  assert.ok(id.includes('navigator.vibrate'), 'haptic feedback');
  assert.ok(id.includes('textContent'), 'uses textContent for user text');
  assert.ok(!/innerHTML\s*=/.test(id), 'no innerHTML writes in identity.js');
  assert.ok(id.includes('vx-id-overlay') && id.includes('VX_FULL_OVERLAYS'), 'overlay registered');
  assert.ok(id.includes("'vx_theme_presets'"), 'saved presets key');
  assert.ok(id.includes('VXDesign') && id.includes('applySnapshot') && id.includes('snapshot') && id.includes('D.reset'), 'theme builder uses VXDesign');
  assert.ok(id.includes('نمایش عمومی کارت'), 'public visibility toggle label');
  assert.ok(id.includes('پیش‌فرض خصوصی'), 'toggle explains private default');
  assert.ok(id.includes('c.enabled === true') && id.includes('d.enabled === true'), 'client treats enabled as explicit opt-in');
  assert.ok(!id.includes('c.enabled !== false'), 'no public-by-default client fallback');
  assert.ok(!id.includes('کارت خصوصی است'), 'client no longer reveals private-card reason');

  // app wiring
  assert.ok(app.includes("'theme-builder'"), 'settings category theme-builder');
  assert.ok(app.includes('VXIdentity.renderBuilder(body)'), 'builder render hook');
  assert.ok(app.includes('data-act="identity"'), 'profile card actions');
  assert.ok(app.includes('VXIdentity.openCard(username)'), 'other profile card opens card');
  assert.ok(app.includes('VXIdentity.openCard(u.username, { edit: true })'), 'own profile opens editable card');
  assert.ok(app.includes('_deepIdentity'), 'deep link state');
  assert.ok(app.includes("sel: '.vx-id-overlay'"), 'back-button overlay registration');
  const userInfo = read('public/tg/user-info.js');
  assert.ok(userInfo.includes("act:'identity'") && userInfo.includes("act === 'identity'"), 'user info panel card action');
  assert.ok(userInfo.includes('VXIdentity.openCard(username'), 'user info panel opens card');
  assert.ok(html.includes('tg/user-info.js?v=83') && sw.includes('/tg/user-info.js?v=83'), 'user-info.js version bumped');

  // server surface
  assert.ok(server.includes("app.get('/api/identity', auth"), 'GET own identity endpoint');
  assert.ok(server.includes("app.put('/api/identity', auth"), 'PUT identity endpoint');
  assert.ok(server.includes("app.get('/api/identity/:username', auth"), 'public card endpoint');
  assert.ok(server.includes("app.get('/id/:username'"), 'SSR public card route');
  assert.ok(server.includes("function identityValidatePatch") && server.includes("function identityCardFor"), 'helpers present');
  assert.ok(server.includes("settingsRateOk('identity:'"), 'write rate limit');
  assert.ok(server.includes("canSeeField(viewer, target, 'profilePhoto')") && server.includes("canSeeField(viewer, target, 'bio')"), 'privacy gates');
  assert.ok(server.includes('enabled: src.enabled === true'), 'server defaults identity cards to private');
  assert.ok(server.includes('function sanitizeUserLine') && server.includes('USER_TEXT_FORMAT_RE') && server.includes('USER_TEXT_CONTROL_RE'), 'Unicode sanitizer present');
  assert.ok(server.includes("sanitizeUserLine((req.body || {}).displayName)"), 'displayName sanitized on register/rename paths');
  assert.ok(server.includes('identity-get:') && server.includes('IDENTITY_GET_MAX = 60'), 'GET identity rate limit 60/min');
  assert.ok(server.includes("return res.status(404).json({ error: 'کارت هویت پیدا نشد' })"), 'unified 404 payload');
  assert.ok(server.includes('function identityPublicPage') && server.includes('function identityMissingPage'), 'SSR page renderers');
  assert.ok(server.includes('og:title') && server.includes('twitter:card') && server.includes('og:url'), 'OG/Twitter meta tags');
  assert.ok(server.includes('identityQrMarkup') && server.includes('vxQr.encode'), 'server-side QR generation');
  assert.ok(typeof qrMod.encode === 'function' && typeof qrMod.svg === 'function', 'qr.js exports CommonJS API for SSR');
  // stage 12: OG PNG, production card links, editor pills/bottom bar, SSR username
  assert.ok(server.includes("app.get('/id/:username/og.png'") && server.includes('@napi-rs/canvas') && server.includes('identityOgCache') && server.includes('IDENTITY_OG_MAX'), 'OG PNG route with cache and rate limit');
  assert.ok(server.includes('function identityGenericOgPng') && server.includes('function identityOgPngFor'), 'personalised + generic OG generators');
  assert.ok(server.includes('vx-public-base') && server.includes('PUBLIC_BASE_URL'), 'production public base meta injection');
  assert.ok(id.includes('function publicBase') && id.includes('function cardLink') && id.includes('https://vortexgram.onrender.com'), 'client card link uses production base');
  assert.ok(/localhost/.test(id) && /127\.0\.0\.1/.test(id), 'client base rejects localhost origins');
  assert.ok(!id.includes("location.origin + '/id/'"), 'card links never built directly from location.origin');
  assert.ok(id.includes('vx-id-pill') && id.includes('id-bottombar') && id.includes('id-cancel') && id.includes('vx-id-save-primary'), 'editor has 3-pill header and sticky bottom bar');
  assert.ok(id.includes("'ذخیره شد ✓'") && !/setStatus\(o,\s*'کارت هویت ذخیره شد/.test(id), 'save status is not duplicated with the toast text');

  // css constraints (overlay/builder + SSR page)
  assert.ok(css.includes('.vx-id-overlay') && css.includes('.vx-id-card') && css.includes('.tb-page') && css.includes('.tb-preview'), 'styles present');
  assert.ok(css.includes('44px'), '44px targets');
  assert.ok(css.includes('prefers-reduced-motion: reduce'), 'reduced motion in CSS');
  assert.ok(css.includes('inset-inline-start') || css.includes('inset-inline'), 'RTL logical properties');
  assert.ok(css.includes('.vx-id-pill') && css.includes('.vx-id-bottombar') && css.includes('--keyboard-h'), 'editor glass pills + keyboard-aware bottom bar styles');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'no gradients in identity.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in identity.css');
  for (const m of css.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    const val = m[1].trim();
    assert.ok(/^(var\(--tg-(glass|shadow)-|0\b|none\b|inset\b)/i.test(val), 'box-shadow token-only: ' + val);
  }
  assert.ok(pubCss.includes('.vx-pub-card') && pubCss.includes('.vx-pub-btn') && pubCss.includes('.vx-pub-qr'), 'SSR page styles present');
  assert.ok(pubCss.includes('.vx-pub-username') && pubCss.includes('.vx-pub-sheen') && pubCss.includes('.vx-pub-stage') && pubCss.includes('.vx-pub-avatar'), 'SSR glass card layers + avatar + @username');
  assert.ok(pubCss.includes('@keyframes') && pubCss.includes('animation:'), 'SSR card has an entrance animation');
  assert.ok(pubCss.includes(':root') || pubCss.includes('prefers-color-scheme') || pubCss.includes('@media'), 'SSR card adapts to dark/light and breakpoints');
  assert.ok(pubCss.includes('44px') && pubCss.includes('prefers-reduced-motion: reduce'), 'SSR page touch/motion rules');
  assert.ok(pubCss.includes('inset-inline') && pubCss.includes('min-block-size'), 'SSR page RTL logical properties');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(pubCss), 'no gradients in identity-public.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(pubCss), 'no colour literals in identity-public.css');
  for (const m of pubCss.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    const val = m[1].trim();
    assert.ok(/^(var\(--tg-(glass|shadow)-|0\b|none\b|inset\b)/i.test(val), 'SSR box-shadow token-only: ' + val);
  }

  // version sync
  assert.ok(html.includes('identity.js?v=3'), 'index loads identity.js v3');
  assert.ok(html.includes('qr.js?v=7'), 'index loads qr.js v7');
  assert.ok(html.includes('tg/identity.css?v=2'), 'index links identity.css v2');
  const appNum = Number((html.match(/app\.js\?v=(\d+)/) || [])[1] || 0);
  assert.ok(appNum >= 331, 'app.js bumped to at least 331');
  const cacheN = Number((sw.match(/vortex-v(\d+)/) || [])[1] || 0);
  assert.ok(cacheN >= 494, 'SW cache bumped to at least 494');
  for (const entry of ['/tg/identity.css?v=2', '/tg/identity-public.css?v=2', '/identity.js?v=3', '/qr.js?v=7', '/app.js?v=' + appNum]) {
    assert.ok(sw.includes(entry), 'SHELL includes ' + entry);
  }

  // served page CSP untouched + new assets served + /id headers/CSP
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-identity-csp-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT + 1), PUBLIC_BASE_URL: 'https://vortexgram.onrender.com' });
  try {
    await waitForBanner(child, PORT + 1);
    const base = 'http://127.0.0.1:' + (PORT + 1);
    const r = await fetch(base + '/app');
    const csp = r.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("script-src 'self'"), 'script-src self kept');
    assert.ok(!csp.includes("script-src 'self' 'unsafe-inline'"), 'no unsafe-inline added');
    assert.ok(csp.includes("worker-src 'self' blob:"), 'worker-src kept');
    const body = await r.text();
    assert.ok(body.includes('identity.js?v=3') && body.includes('tg/identity.css?v=2') && body.includes('qr.js?v=7'), 'served app references bumped assets');
    assert.ok(body.includes('name="vx-public-base" content="https://vortexgram.onrender.com"'), 'app exposes production public base');
    const js = await fetch(base + '/identity.js?v=3', { headers: { 'Sec-Fetch-Dest': 'script' } });
    assert.strictEqual(js.status, 200);
    assert.ok((js.headers.get('content-type') || '').includes('javascript'), 'identity.js served as JS');
    const cssRes = await fetch(base + '/tg/identity.css?v=2');
    assert.strictEqual(cssRes.status, 200);
    assert.ok((cssRes.headers.get('content-type') || '').includes('text/css'), 'identity.css served as CSS');
    const pubCssRes = await fetch(base + '/tg/identity-public.css?v=2');
    assert.strictEqual(pubCssRes.status, 200);
    assert.ok((pubCssRes.headers.get('content-type') || '').includes('text/css'), 'identity-public.css served as CSS');

    // enable bob's card and verify /id CSP is the existing strict policy
    const put = await fetch(base + '/api/identity', {
      method: 'PUT',
      headers: { Authorization: 'Bearer tokenBob', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, headline: 'CSP test' }),
    });
    assert.strictEqual(put.status, 200);
    const idRes = await fetch(base + '/id/bob');
    assert.strictEqual(idRes.status, 200);
    const idCsp = idRes.headers.get('content-security-policy') || '';
    assert.ok(idCsp.includes("script-src 'self'"), 'id page keeps script-src self');
    assert.ok(idCsp.includes("worker-src 'self' blob:"), 'id page keeps worker-src');
    assert.ok(idCsp.includes("connect-src 'self' blob:"), 'id page keeps connect-src self/blob');
    assert.strictEqual(idRes.headers.get('x-frame-options'), 'DENY');
    assert.strictEqual(idRes.headers.get('x-content-type-options'), 'nosniff');
    const idBody = await idRes.text();
    assert.ok(idBody.includes('https://vortexgram.onrender.com/id/bob/og.png'), 'SSR OG PNG uses the production base URL');
    assert.ok(idBody.includes('https://vortexgram.onrender.com/id/bob'), 'SSR canonical URL uses the production base URL');
    const prodOg = await fetch(base + '/id/bob/og.png');
    assert.strictEqual(prodOg.status, 200);
    assert.strictEqual(prodOg.headers.get('content-type'), 'image/png');
    await prodOg.arrayBuffer();
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});
