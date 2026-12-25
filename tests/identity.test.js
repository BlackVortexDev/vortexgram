// Identity cards + Theme builder (stage 10) regression tests.
// Run: node --test tests/identity.test.js
// Covers GET/PUT /api/identity validation and persistence, public card
// visibility + opt-out 403, bio/avatar privacy tiers, /id/:username deep
// link, client wiring, version sync, CSS token constraints and CSP.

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
    { username: 'bob', displayName: 'Bob', isPremium: false, isAdmin: false, banned: false, createdAt: now - 86400000 * 30, contacts: [], settings: {} },
    { username: 'carol', displayName: 'Carol', isPremium: false, isAdmin: false, banned: false, contacts: ['alice'], settings: {} },
    { username: 'dave', displayName: 'Dave', isPremium: false, isAdmin: true, banned: false, contacts: [], settings: {} },
  ];
  const db = {
    users,
    groups: [],
    messages: {},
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

test('identity REST: validation, custom accent, persistence, privacy tiers, opt-out and deep link', async () => {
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

    // 2) defaults
    let r = await call('tokenBob', 'GET', '/api/identity');
    assert.strictEqual(r.status, 200);
    assert.ok(r.d.ok && r.d.identity);
    assert.strictEqual(r.d.identity.enabled, true);
    assert.strictEqual(r.d.identity.headline, '');
    assert.strictEqual(r.d.identity.location, '');
    assert.strictEqual(r.d.identity.website, '');
    assert.strictEqual(r.d.identity.accent, 'blue');
    assert.strictEqual(r.d.identity.style, 'glass');
    assert.strictEqual(r.d.identity.showSince, true);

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

    // 5) public card for bob (self + others), memberSince hidden when showSince false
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

    // 6) privacy tiers on alice: profilePhoto=contacts, bio=nobody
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

    // 7) opt-out: disabled card is 403 hidden for others but visible to self/admin
    r = await call('tokenBob', 'PUT', '/api/identity', { enabled: false });
    assert.strictEqual(r.status, 200);
    r = await call('tokenAlice', 'GET', '/api/identity/bob');
    assert.strictEqual(r.status, 403, 'disabled card hidden from others');
    assert.strictEqual(r.d.hidden, true);
    r = await call('tokenBob', 'GET', '/api/identity/bob');
    assert.strictEqual(r.status, 200, 'owner can still load disabled card');
    assert.strictEqual(r.d.card.enabled, false);
    r = await call('tokenDave', 'GET', '/api/identity/bob');
    assert.strictEqual(r.status, 200, 'admin can view disabled card');
    // unknown user
    r = await call('tokenAlice', 'GET', '/api/identity/nosuchuser');
    assert.strictEqual(r.status, 404);

    // 8) deep link /id/:username -> /app?identity=
    let rr = await call(null, 'GET', '/id/bob', undefined, { redirect: 'manual' });
    assert.strictEqual(rr.status, 302);
    assert.strictEqual(rr.headers.get('location'), '/app?identity=bob');
    assert.strictEqual(rr.headers.get('cache-control'), 'no-store');
    rr = await call(null, 'GET', '/id/bad-name', undefined, { redirect: 'manual' });
    assert.strictEqual(rr.status, 302);
    assert.strictEqual(rr.headers.get('location'), '/app', 'invalid username falls back to /app');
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
  const html = read('public/index.html');
  const sw = read('public/sw.js');
  const server = read('server.js');

  // client module surface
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
  assert.ok(server.includes("app.get('/id/:username'"), 'deep link route');
  assert.ok(server.includes("function identityValidatePatch") && server.includes("function identityCardFor"), 'helpers present');
  assert.ok(server.includes("settingsRateOk('identity:'"), 'write rate limit');
  assert.ok(server.includes("canSeeField(viewer, target, 'profilePhoto')") && server.includes("canSeeField(viewer, target, 'bio')"), 'privacy gates');

  // css constraints
  assert.ok(css.includes('.vx-id-overlay') && css.includes('.vx-id-card') && css.includes('.tb-page') && css.includes('.tb-preview'), 'styles present');
  assert.ok(css.includes('44px'), '44px targets');
  assert.ok(css.includes('prefers-reduced-motion: reduce'), 'reduced motion in CSS');
  assert.ok(css.includes('inset-inline-start') || css.includes('inset-inline'), 'RTL logical properties');
  assert.ok(!/linear-gradient|radial-gradient|conic-gradient/.test(css), 'no gradients in identity.css');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/i.test(css), 'no colour literals in identity.css');
  for (const m of css.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
    const val = m[1].trim();
    assert.ok(/^(var\(--tg-(glass|shadow)-|0\b|none\b|inset\b)/i.test(val), 'box-shadow token-only: ' + val);
  }

  // version sync
  assert.ok(html.includes('tg/identity.css?v=1'), 'index links identity.css');
  assert.ok(html.includes('identity.js?v=1'), 'index loads identity.js');
  const appNum = Number((html.match(/app\.js\?v=(\d+)/) || [])[1] || 0);
  assert.ok(appNum >= 329, 'app.js bumped to at least 329');
  const cacheN = Number((sw.match(/vortex-v(\d+)/) || [])[1] || 0);
  assert.ok(cacheN >= 492, 'SW cache bumped to at least 492');
  for (const entry of ['/tg/identity.css?v=1', '/identity.js?v=1', '/app.js?v=' + appNum]) {
    assert.ok(sw.includes(entry), 'SHELL includes ' + entry);
  }

  // served page CSP untouched + new assets served
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-identity-csp-'));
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
    assert.ok(body.includes('identity.js?v=1') && body.includes('tg/identity.css?v=1'), 'served app references identity assets');
    const js = await fetch('http://127.0.0.1:' + (PORT + 1) + '/identity.js?v=1', { headers: { 'Sec-Fetch-Dest': 'script' } });
    assert.strictEqual(js.status, 200);
    assert.ok((js.headers.get('content-type') || '').includes('javascript'), 'identity.js served as JS');
    const cssRes = await fetch('http://127.0.0.1:' + (PORT + 1) + '/tg/identity.css?v=1');
    assert.strictEqual(cssRes.status, 200);
    assert.ok((cssRes.headers.get('content-type') || '').includes('text/css'), 'identity.css served as CSS');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});
