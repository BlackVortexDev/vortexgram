// Stage 15 item 4 — shareable invite links use PUBLIC_BASE_URL, never localhost.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 42015;
const PUBLIC_BASE = 'https://vortex.example.com';

function seedDb(dir) {
  const now = Date.now();
  const db = {
    users: [
      { username: 'alice', displayName: 'Alice', banned: false },
      { username: 'bob', displayName: 'Bob', banned: false },
    ],
    groups: [{
      id: 'grp1', type: 'group', name: 'Test Group', owner: 'alice',
      members: [{ username: 'alice', role: 'owner' }, { username: 'bob', role: 'member' }],
      createdAt: now,
      inviteToken: 'perm1',
      settings: {
        inviteLinks: [
          { token: 'lnk1', name: 'active', uses: 0, maxUses: 0, approve: false, revoked: false, expiresAt: null, createdAt: now },
        ],
      },
    }],
    messages: {}, sessions: {
      tokenAlice: { username: 'alice', exp: now + 3600000 },
      tokenBob: { username: 'bob', exp: now + 3600000 },
    },
  };
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, JSON.stringify(db));
  return file;
}

function startServer(env) {
  return spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, DATABASE_URL: '', NODE_ENV: 'development', GROQ_API_KEYS_STR: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function waitForBanner(child, port) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server boot timeout')), 12000);
    let acc = '';
    child.stdout.on('data', (d) => { acc += d.toString(); if (acc.includes('vortexgram on http://localhost:' + port)) { clearTimeout(to); resolve(); } });
    child.on('exit', (c) => reject(new Error('server exited early ' + c)));
    child.on('error', reject);
  });
}
async function api(base, method, pathname, token, body) {
  const h = {};
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(base + pathname, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d };
}

test('group/channel invite links are built from PUBLIC_BASE_URL instead of localhost', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-invbase-'));
  const dbFile = seedDb(tmp);
  const child = startServer({
    DB_FILE: dbFile,
    SESSIONS_FILE: path.join(tmp, 'sessions.json'),
    PORT: String(PORT),
    PUBLIC_BASE_URL: PUBLIC_BASE + '/',
  });
  try {
    await waitForBanner(child, PORT);
    const base = 'http://127.0.0.1:' + PORT;

    const settings = await api(base, 'GET', '/api/groups/grp1/settings', 'tokenAlice');
    assert.strictEqual(settings.status, 200);
    assert.strictEqual(settings.d.info.inviteLink, PUBLIC_BASE + '/join/perm1');

    const links = await api(base, 'GET', '/api/groups/grp1/invite-links', 'tokenAlice');
    assert.strictEqual(links.d.primary.link, PUBLIC_BASE + '/join/perm1');
    assert.strictEqual(links.d.links[0].link, PUBLIC_BASE + '/join/lnk1');
    assert.strictEqual(links.d.links[0].invite, PUBLIC_BASE + '/invite/lnk1');

    const created = await api(base, 'POST', '/api/groups/grp1/invite-links', 'tokenAlice', { name: 'x' });
    assert.strictEqual(created.status, 200);
    assert.ok(created.d.link.link.startsWith(PUBLIC_BASE + '/join/'), 'created link uses PUBLIC_BASE_URL');
    assert.ok(!created.d.link.link.includes('127.0.0.1') && !created.d.link.link.includes('localhost'));

    const invites = await api(base, 'GET', '/api/groups/grp1/invite', 'tokenAlice');
    assert.strictEqual(invites.d.link, '/join/perm1', 'relative route kept for client public-base prefixing');
    assert.strictEqual(invites.d.url, undefined);

    const page = await fetch(base + '/app');
    const html = await page.text();
    assert.ok(html.includes('<meta name="vx-public-base" content="' + PUBLIC_BASE + '">'), 'public base meta injected');
  } finally {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
});

test('client invite/share helpers use the shared public base and never location.origin', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const app = read('public/app.js');
  const identity = read('public/identity.js');
  const gi = read('public/tg/group-info.js');
  const ilm = read('public/components/InviteLinkManager.js');
  const env = read('.env.example');
  assert.ok(app.includes('function vxPublicBase()') && app.includes('function vxPublicUrl('), 'shared public URL helpers exported');
  assert.ok(app.includes('window.vxPublicBase = vxPublicBase') && app.includes('window.vxPublicUrl = vxPublicUrl'));
  assert.ok(app.includes("const base = vxPublicBase();"), 'personal invite uses public base');
  assert.ok(app.includes('const link = vxPublicUrl(d.link);'), 'room info invite prefixes public base');
  assert.ok(!app.includes('location.origin + d.link'), 'room info invite no longer uses location.origin');
  assert.ok(!app.includes("const base = location.origin;\n  const code"), 'personal invite no longer uses location.origin');
  assert.ok(identity.includes('V.publicBase = publicBase'), 'identity exposes publicBase');
  assert.ok(gi.includes('function publicUrl(') && gi.includes("publicUrl('/@'"), 'group/channel username links use public base');
  assert.ok(gi.includes('publicUrl(link)'), 'relative invite links prefixed with public base');
  assert.ok(!gi.includes("location.origin + '/@'") && !gi.includes('location.origin + link'), 'no localhost-derived invite links');
  assert.ok(!ilm.includes("location.origin)+'/join/'"), 'invite manager fallback not location.origin');
  assert.ok(env.includes('PUBLIC_BASE_URL=https://your-site.com'), '.env.example documents PUBLIC_BASE_URL');
});
