'use strict';
// Stage 22 item 5 — durable private media storage (local + S3/R2-compatible):
// storage abstraction, direct presigned single/multipart uploads, resume/cancel/
// progress transport contracts, membership-checked private access with
// short-lived signed links, health verification, idempotent migration and
// orphan cleanup. Uses s3rver as a local S3-compatible stand-in (real Cloudflare
// R2 is NOT exercised here; see the honest report).

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S3rver = require('s3rver');
const { createMediaStorage } = require('../server/media-storage');
const { runMigration, collectReferencedFiles } = require('../scripts/migrate-uploads-to-r2');

const ROOT = path.join(__dirname, '..');
const SECRET = 'stage22-item5-media-sign-secret-0123456789abcdef';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64'
);

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function makeTemp(t, prefix) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {} });
  return tmp;
}

function writeSeedDb(dir) {
  const dbFile = path.join(dir, 'db.json');
  fs.writeFileSync(dbFile, JSON.stringify({
    users: [], groups: [], messages: {}, pinned: {}, scheduled: [],
    renameRequests: [], messageDeletions: [], sessions: {}, media: [],
  }));
  return dbFile;
}

function startServer(env) {
  return spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: '',
      NODE_ENV: 'development',
      GROQ_API_KEYS_STR: '',
      ALLOW_DEV_OTP: '1',
      VX_HIDE_CODE: '0',
      VX_DISABLE_PHONE_AUTH: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function waitForBanner(child, port, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server boot timeout on port ' + port)), timeoutMs);
    let acc = '';
    let errAcc = '';
    child.stdout.on('data', (d) => {
      acc += d.toString();
      if (acc.includes('vortexgram on http://localhost:' + port)) { clearTimeout(to); resolve(); }
    });
    child.stderr.on('data', (d) => { errAcc += d.toString(); });
    child.on('exit', (c) => { clearTimeout(to); reject(new Error('server exited early ' + c + ' ' + errAcc.slice(-300))); });
    child.on('error', (e) => { clearTimeout(to); reject(e); });
  });
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const to = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) {} resolve(); }, 2500);
    child.once('exit', () => { clearTimeout(to); resolve(); });
    try { child.kill(); } catch (e) { clearTimeout(to); resolve(); }
  });
}

async function withS3Server(t, opts) {
  const tmp = opts.tmp;
  const s3dir = path.join(tmp, 's3data');
  fs.mkdirSync(s3dir, { recursive: true });
  const s3 = new S3rver({
    address: '127.0.0.1', port: opts.s3Port, silent: true, directory: s3dir,
    configureBuckets: [{ name: opts.bucket }], vhostBuckets: false,
  });
  await new Promise((resolve, reject) => s3.run((e) => (e ? reject(e) : resolve())));
  t.after(async () => { await new Promise((resolve) => { try { s3.close(() => resolve()); } catch (e) { resolve(); } }); });
  const dbFile = writeSeedDb(tmp);
  const uploadDir = path.join(tmp, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const env = {
    DB_FILE: dbFile,
    SESSIONS_FILE: path.join(tmp, 'sessions.json'),
    UPLOAD_DIR: uploadDir,
    PORT: String(opts.port),
    R2_ACCOUNT_ID: 'test-account',
    R2_ACCESS_KEY_ID: 'S3RVER',
    R2_SECRET_ACCESS_KEY: 'S3RVER',
    R2_BUCKET: opts.bucket,
    R2_ENDPOINT: 'http://127.0.0.1:' + opts.s3Port,
    R2_FORCE_PATH_STYLE: '1',
    MEDIA_STORAGE_DRIVER: 's3',
    STORAGE_DRIVER: '',
    PUBLIC_MEDIA_BASE: 'https://public-cdn.invalid/never-used',
    R2_PUBLIC_BASE: '',
    VX_UPLOAD_CHUNK_MB: opts.chunkMB == null ? '' : String(opts.chunkMB),
    VX_SIGNED_URL_TTL_SEC: '90',
    VX_PRESIGN_TTL_SEC: '300',
    MEDIA_SIGN_SECRET: SECRET,
    ...(opts.env || {}),
  };
  const child = startServer(env);
  t.after(() => stopServer(child));
  await waitForBanner(child, opts.port);
  return { base: 'http://127.0.0.1:' + opts.port, dbFile, uploadDir, s3dir };
}

async function api(base, method, p, token, body, extraHeaders) {
  const headers = Object.assign({}, extraHeaders || {});
  if (token) headers.Authorization = 'Bearer ' + token;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (Buffer.isBuffer(body)) { payload = body; headers['Content-Type'] = headers['Content-Type'] || 'application/octet-stream'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const r = await fetch(base + p, { method, headers, body: payload });
  const ct = r.headers.get('content-type') || '';
  let d = null;
  if (ct.includes('application/json')) { try { d = await r.json(); } catch (e) { d = null; } }
  else { try { d = await r.text(); } catch (e) { d = null; } }
  return { status: r.status, headers: r.headers, d, raw: r };
}

async function registerUsers(base, prefix) {
  const tag = prefix + Date.now().toString().slice(-6);
  const out = {};
  for (const [key, suffix] of [['a', 'aa'], ['b', 'bb'], ['c', 'cc']]) {
    const username = (prefix + suffix + tag).slice(0, 20).toLowerCase();
    const r = await api(base, 'POST', '/api/register', null, {
      username, password: 'Test12345!', displayName: username.toUpperCase(),
    });
    assert.strictEqual(r.status, 200, 'register ' + key + ': ' + JSON.stringify(r.d));
    out[key] = { username, token: r.d.token };
  }
  return out;
}

function dmRoom(u1, u2) { return 'dm:' + [u1, u2].sort().join('|'); }

function signLocal(secret, filename, username, exp) {
  return crypto.createHmac('sha256', secret)
    .update('media\n' + filename + '\n' + username + '\n' + String(exp)).digest('base64url');
}

test('stage22 item 5: local driver keeps private media behind auth/membership and signed links', async (t) => {
  const tmp = makeTemp(t, 'vx-i5-local-');
  const dbFile = writeSeedDb(tmp);
  const uploadDir = path.join(tmp, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const PORT = 42317;
  const child = startServer({
    DB_FILE: dbFile, SESSIONS_FILE: path.join(tmp, 'sessions.json'), UPLOAD_DIR: uploadDir,
    PORT: String(PORT),
    R2_ACCOUNT_ID: '', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '', R2_BUCKET: '',
    R2_ENDPOINT: '', R2_FORCE_PATH_STYLE: '', MEDIA_STORAGE_DRIVER: '', STORAGE_DRIVER: '',
    PUBLIC_MEDIA_BASE: 'https://public-cdn.invalid/never-used', R2_PUBLIC_BASE: '',
    VX_UPLOAD_CHUNK_MB: '99', // must clamp to 8 MB
    VX_SIGNED_URL_TTL_SEC: '60', VX_PRESIGN_TTL_SEC: '300',
    MEDIA_SIGN_SECRET: SECRET,
  });
  t.after(() => stopServer(child));
  await waitForBanner(child, PORT);
  const base = 'http://127.0.0.1:' + PORT;

  const health = await api(base, 'GET', '/api/health');
  assert.strictEqual(health.status, 200);
  assert.strictEqual(health.d.status, 'ok');
  assert.strictEqual(health.d.mediaStorage, 'local-filesystem');
  assert.strictEqual(health.d.mediaStorageMode, 'local');
  assert.strictEqual(health.d.durableMedia, false);
  assert.strictEqual(health.d.privateMedia, true);

  const { a, b, c } = await registerUsers(base, 'l');
  const room = dmRoom(a.username, b.username);

  // Legacy authenticated upload still links membership + returns internal URL.
  const fd = new FormData();
  fd.append('file', new Blob([PNG], { type: 'image/png' }), 'tiny.png');
  fd.append('roomId', room);
  const up = await api(base, 'POST', '/api/upload', a.token, fd);
  assert.strictEqual(up.status, 200, JSON.stringify(up.d));
  assert.match(up.d.url, /^\/uploads\/[A-Za-z0-9._-]+\.png$/);
  assert.ok(!up.d.url.includes('public-cdn.invalid'), 'no public URL returned');
  const filename = path.basename(up.d.url);

  // Auth + membership on /uploads.
  assert.strictEqual((await api(base, 'GET', up.d.url)).status, 401, 'no auth rejected');
  const ownerGet = await api(base, 'GET', up.d.url, a.token);
  assert.strictEqual(ownerGet.status, 200, 'owner allowed');
  assert.strictEqual((await api(base, 'GET', up.d.url, b.token)).status, 200, 'DM member allowed');
  assert.strictEqual((await api(base, 'GET', up.d.url, c.token)).status, 403, 'stranger denied');

  // Magic-byte rejection on legacy upload (declared PNG, body text).
  const fdBad = new FormData();
  fdBad.append('file', new Blob([Buffer.from('this is definitely not a png file')], { type: 'image/png' }), 'bad.png');
  const badUp = await api(base, 'POST', '/api/upload', a.token, fdBad);
  assert.strictEqual(badUp.status, 400, 'legacy magic mismatch rejected');

  // Signed local links: auth required, membership enforced, tamper/expiry rejected.
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', null, { url: up.d.url })).status, 401, 'sign needs auth');
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', c.token, { url: up.d.url })).status, 403, 'sign stranger denied');
  const sign = await api(base, 'POST', '/api/media/sign', b.token, { url: up.d.url });
  assert.strictEqual(sign.status, 200, JSON.stringify(sign.d));
  assert.strictEqual(sign.d.mode, 'local-signed');
  assert.strictEqual(sign.d.private, true);
  assert.ok(sign.d.ttl > 0 && sign.d.ttl <= 600, 'short-lived TTL');
  assert.match(sign.d.url, /^\/api\/media\/download\//);
  const signedGet = await fetch(base + sign.d.url);
  assert.strictEqual(signedGet.status, 200, 'signed link fetch without session');
  assert.deepStrictEqual(Buffer.from(await signedGet.arrayBuffer()), PNG);
  const tampered = await fetch(base + sign.d.url.replace(/sig=[^&]+/, 'sig=invalid'));
  assert.strictEqual(tampered.status, 403, 'tampered signature rejected');
  const expPast = Math.floor(Date.now() / 1000) - 30;
  const expiredUrl = '/api/media/download/' + encodeURIComponent(filename) + '?u=' + encodeURIComponent(b.username) +
    '&exp=' + expPast + '&sig=' + encodeURIComponent(signLocal(SECRET, filename, b.username, expPast));
  assert.strictEqual((await fetch(base + expiredUrl)).status, 403, 'expired signed link rejected');
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', a.token, { url: '/uploads/missing-' + Date.now() + '.png' })).status, 404, 'missing media 404');

  // Direct-upload init validation in local mode (client falls back to /api/upload).
  const magic = PNG.subarray(0, 16).toString('base64');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', null, { mime: 'image/png', size: PNG.length, magic })).status, 401, 'init needs auth');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'application/x-msdownload', size: PNG.length, magic })).status, 400, 'bad mime rejected before signing');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: 0, magic })).status, 400, 'bad size rejected');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: 10 * 1024 * 1024 * 1024, magic })).status, 400, 'oversized rejected');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length, magic: Buffer.from('not png!').toString('base64') })).status, 400, 'bad magic rejected before signing');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length })).status, 400, 'missing magic rejected');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length, magic, roomId: 'group:not-a-member' })).status, 403, 'room membership checked before signing');
  const initLocal = await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length, magic, roomId: room });
  assert.strictEqual(initLocal.status, 200, JSON.stringify(initLocal.d));
  assert.strictEqual(initLocal.d.mode, 'local');
  assert.strictEqual(initLocal.d.fallback, true);
  assert.strictEqual(initLocal.d.chunkSize, 8 * 1024 * 1024, 'chunk size clamped to 8 MB max');

  // Unit check for chunk clamp bounds (5–8 MB).
  const clampLo = createMediaStorage({ uploadDir, env: { VX_UPLOAD_CHUNK_MB: '1' } });
  const clampHi = createMediaStorage({ uploadDir, env: { VX_UPLOAD_CHUNK_MB: '99' } });
  const defChunk = createMediaStorage({ uploadDir, env: {} });
  assert.strictEqual(clampLo.chunkSize, 5 * 1024 * 1024);
  assert.strictEqual(clampHi.chunkSize, 8 * 1024 * 1024);
  assert.strictEqual(defChunk.chunkSize, 6 * 1024 * 1024);
});

test('stage22 item 5: S3/R2 driver presigned single + multipart uploads, post-upload validation, private access and health', async (t) => {
  const tmp = makeTemp(t, 'vx-i5-s3-');
  const ctx = await withS3Server(t, { tmp, s3Port: 9237, port: 42318, bucket: 'vortexgram-item5' });
  const base = ctx.base;

  const health = await api(base, 'GET', '/api/health');
  assert.strictEqual(health.status, 200);
  assert.strictEqual(health.d.status, 'ok', 'health ok when S3/R2 configured and verified');
  assert.strictEqual(health.d.degraded, false);
  assert.strictEqual(health.d.mediaStorage, 'cloudflare-r2');
  assert.strictEqual(health.d.mediaStorageMode, 's3');
  assert.strictEqual(health.d.mediaStorageVerified, true);
  assert.strictEqual(health.d.durableMedia, true);
  assert.strictEqual(health.d.privateMedia, true);

  // CSP remains single-line, unchanged CDN policy, adds only the configured storage origin.
  const cspResp = await fetch(base + '/api/version');
  const csp = cspResp.headers.get('content-security-policy') || '';
  assert.ok(csp.length > 100, 'CSP present');
  assert.ok(!/[\r\n]/.test(csp), 'CSP stays on one line');
  assert.ok(csp.includes('http://127.0.0.1:9237'), 'storage endpoint origin allowed for direct upload');
  assert.ok(!/r2\.dev|public-cdn\.invalid|jsdelivr|cdnjs|unpkg/i.test(csp), 'no public CDN origin added');

  const { a, b, c } = await registerUsers(base, 's');
  const room = dmRoom(a.username, b.username);
  const magic = PNG.subarray(0, 16).toString('base64');

  // --- pre-sign validation ---
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', null, { mime: 'image/png', size: PNG.length, magic })).status, 401);
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'text/html', size: PNG.length, magic })).status, 400, 'disallowed mime');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length, magic: Buffer.from('nope').toString('base64') })).status, 400, 'magic mismatch before signing');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length, magic, roomId: 'group:stranger-room' })).status, 403, 'room membership checked before signing');

  // --- single upload happy path ---
  const init = await api(base, 'POST', '/api/media/upload/init', a.token, {
    mime: 'image/png', size: PNG.length, filename: 'tiny.png', roomId: room, magic,
  });
  assert.strictEqual(init.status, 200, JSON.stringify(init.d));
  assert.strictEqual(init.d.mode, 'single');
  assert.match(init.d.key, /^uploads\//);
  assert.ok(init.d.uploadUrl.startsWith('http://127.0.0.1:9237/vortexgram-item5/uploads/'), 'presigned URL targets bucket');
  assert.ok(init.d.expiresAt > Date.now() && init.d.expiresAt <= Date.now() + 300 * 1000 + 2000, 'short-lived presign');
  assert.strictEqual(init.d.headers['Content-Type'], 'image/png');
  const put = await fetch(init.d.uploadUrl, { method: 'PUT', headers: init.d.headers, body: PNG });
  assert.strictEqual(put.status, 200, 'presigned PUT accepted');
  assert.ok(put.headers.get('etag'), 'ETag returned by storage');

  const comp = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: init.d.mediaId, key: init.d.key, filename: init.d.filename, mime: 'image/png', size: PNG.length,
  });
  assert.strictEqual(comp.status, 200, JSON.stringify(comp.d));
  assert.strictEqual(comp.d.ok, true);
  assert.strictEqual(comp.d.storage, 's3');
  assert.strictEqual(comp.d.url, '/uploads/' + init.d.filename, 'internal URL returned, never public/CDN');
  assert.ok(!comp.d.url.includes('public-cdn.invalid') && !comp.d.url.includes('127.0.0.1:9237'), 'no bucket/public URL leaked');
  const fname = init.d.filename;

  // Idempotent complete replay.
  const replay = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: init.d.mediaId, key: init.d.key, filename: init.d.filename, mime: 'image/png', size: PNG.length,
  });
  assert.strictEqual(replay.status, 200, JSON.stringify(replay.d));
  assert.strictEqual(replay.d.url, comp.d.url, 'complete replay is idempotent');

  // Private access through /uploads: auth + membership; supports Range.
  assert.strictEqual((await api(base, 'GET', comp.d.url)).status, 401);
  assert.strictEqual((await api(base, 'GET', comp.d.url, a.token)).status, 200);
  assert.strictEqual((await api(base, 'GET', comp.d.url, b.token)).status, 200, 'DM member can read');
  assert.strictEqual((await api(base, 'GET', comp.d.url, c.token)).status, 403, 'non-member denied');
  const range = await fetch(base + comp.d.url, { headers: { Authorization: 'Bearer ' + b.token, Range: 'bytes=0-7' } });
  assert.strictEqual(range.status, 206, 'Range proxied from object storage');
  assert.strictEqual((await range.arrayBuffer()).byteLength, 8);
  assert.match(range.headers.get('content-range') || '', /^bytes 0-7\//);

  // Signed download for members: S3 presigned GET, short TTL, no public base.
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', null, { url: comp.d.url })).status, 401);
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', c.token, { url: comp.d.url })).status, 403, 'stranger cannot sign');
  const sign = await api(base, 'POST', '/api/media/sign', b.token, { url: comp.d.url });
  assert.strictEqual(sign.status, 200, JSON.stringify(sign.d));
  assert.strictEqual(sign.d.mode, 's3-presigned');
  assert.strictEqual(sign.d.private, true);
  assert.ok(!sign.d.url.includes('public-cdn.invalid'), 'never a public bucket URL');
  assert.match(sign.d.url, /X-Amz-Expires=90/, 'signed link uses configured short TTL');
  const presignedGet = await fetch(sign.d.url);
  assert.strictEqual(presignedGet.status, 200, 'presigned GET works without session');
  assert.deepStrictEqual(Buffer.from(await presignedGet.arrayBuffer()), PNG);
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', a.token, { url: '/uploads/nope-' + Date.now() + '.png' })).status, 404);

  // Unscoped private upload: owner only (stranger and non-contact denied).
  const initPrivate = await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length, filename: 'priv.png', magic });
  assert.strictEqual(initPrivate.status, 200);
  assert.strictEqual((await fetch(initPrivate.d.uploadUrl, { method: 'PUT', headers: initPrivate.d.headers, body: PNG })).status, 200);
  const compPriv = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initPrivate.d.mediaId, key: initPrivate.d.key, filename: initPrivate.d.filename, mime: 'image/png', size: PNG.length,
  });
  assert.strictEqual(compPriv.status, 200);
  assert.strictEqual((await api(base, 'GET', compPriv.d.url, a.token)).status, 200);
  assert.strictEqual((await api(base, 'GET', compPriv.d.url, b.token)).status, 403, 'unscoped media not readable by non-contact');
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', b.token, { url: compPriv.d.url })).status, 403);

  // --- post-upload magic mismatch: object is rejected and cleaned up ---
  const badBody = Buffer.from('this payload is not a png even though pre-sign magic was valid');
  const initBad = await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: badBody.length, filename: 'fake.png', roomId: room, magic });
  assert.strictEqual(initBad.status, 200);
  const putBad = await fetch(initBad.d.uploadUrl, { method: 'PUT', headers: initBad.d.headers, body: badBody });
  assert.strictEqual(putBad.status, 200);
  const compBad = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initBad.d.mediaId, key: initBad.d.key, filename: initBad.d.filename, mime: 'image/png', size: badBody.length,
  });
  assert.strictEqual(compBad.status, 400, 'post-upload magic mismatch rejected');
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', a.token, { url: '/uploads/' + initBad.d.filename })).status, 404, 'bad object deleted');

  // --- post-upload size mismatch ---
  const declaredSize = PNG.length + 10;
  const initSize = await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: declaredSize, filename: 'short.png', magic });
  assert.strictEqual(initSize.status, 200);
  assert.strictEqual((await fetch(initSize.d.uploadUrl, { method: 'PUT', headers: initSize.d.headers, body: PNG })).status, 200);
  const compSize = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initSize.d.mediaId, key: initSize.d.key, filename: initSize.d.filename, mime: 'image/png', size: declaredSize,
  });
  assert.strictEqual(compSize.status, 400, 'size mismatch rejected');
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', a.token, { url: '/uploads/' + initSize.d.filename })).status, 404, 'size-mismatch object deleted');

  // Bind/key/mime tampering in complete is rejected.
  const initTamper = await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length, filename: 'tamper.png', magic });
  assert.strictEqual(initTamper.status, 200);
  const wrongKey = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initTamper.d.mediaId, key: 'uploads/other.png', filename: initTamper.d.filename, mime: 'image/png', size: PNG.length,
  });
  assert.strictEqual(wrongKey.status, 400, 'key mismatch rejected');
  const wrongMime = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initTamper.d.mediaId, key: initTamper.d.key, filename: initTamper.d.filename, mime: 'image/jpeg', size: PNG.length,
  });
  assert.strictEqual(wrongMime.status, 400, 'mime mismatch rejected');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/complete', b.token, {
    mediaId: initTamper.d.mediaId, key: initTamper.d.key, filename: initTamper.d.filename, mime: 'image/png', size: PNG.length,
  })).status, 404, 'other user cannot complete someone else\'s upload');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/cancel', a.token, { mediaId: initTamper.d.mediaId })).status, 200, 'tamper session cleaned via cancel');

  // --- multipart upload (large file) with chunk-size 6 MB default -> 2 parts ---
  const CHUNK = 6 * 1024 * 1024;
  // Non-printable padding so the PNG trailing-text heuristic does not flag it.
  const big = Buffer.concat([PNG, Buffer.alloc(7 * 1024 * 1024 - PNG.length, 0x00)]);
  const initBig = await api(base, 'POST', '/api/media/upload/init', a.token, {
    mime: 'image/png', size: big.length, filename: 'big.png', roomId: room, magic,
  });
  assert.strictEqual(initBig.status, 200, JSON.stringify(initBig.d));
  assert.strictEqual(initBig.d.mode, 'multipart');
  assert.strictEqual(initBig.d.partSize, CHUNK, '6 MB default chunk size');
  assert.strictEqual(initBig.d.totalParts, 2);
  assert.ok(initBig.d.uploadId, 'multipart uploadId allocated');

  async function presignPart(session, partNumber, token) {
    const r = await api(base, 'POST', '/api/media/upload/part', token || a.token, {
      mediaId: session.mediaId, uploadId: session.uploadId, partNumber,
    });
    assert.strictEqual(r.status, 200, 'part presign ' + partNumber + ': ' + JSON.stringify(r.d));
    assert.ok(r.d.url && r.d.url.startsWith('http://127.0.0.1:9237/'), 'presigned part URL');
    return r.d.url;
  }
  async function putPart(session, partNumber) {
    const url = await presignPart(session, partNumber);
    const start = (partNumber - 1) * session.partSize;
    const end = Math.min(big.length, start + session.partSize);
    const chunk = big.subarray(start, end);
    const r = await fetch(url, { method: 'PUT', body: chunk });
    assert.strictEqual(r.status, 200, 'part PUT ' + partNumber);
    const etag = r.headers.get('etag');
    assert.ok(etag, 'part ETag');
    return { PartNumber: partNumber, ETag: etag, Size: chunk.length };
  }
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/part', b.token, {
    mediaId: initBig.d.mediaId, uploadId: initBig.d.uploadId, partNumber: 1,
  })).status, 404, 'other user cannot presign parts');

  // Interruption after part 1 -> status shows resumable session; then resume part 2.
  const p1 = await putPart(initBig.d, 1);
  const status1 = await api(base, 'GET', '/api/media/upload/status?mediaId=' + encodeURIComponent(initBig.d.mediaId), a.token);
  assert.strictEqual(status1.status, 200, JSON.stringify(status1.d));
  assert.strictEqual(status1.d.ok, true);
  assert.strictEqual(status1.d.mode, 'multipart');
  assert.strictEqual(status1.d.uploadId, initBig.d.uploadId);
  assert.strictEqual(status1.d.partSize, CHUNK);
  assert.strictEqual(status1.d.totalParts, 2);
  assert.strictEqual(status1.d.size, big.length);
  const p2 = await putPart(initBig.d, 2);

  const compBig = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initBig.d.mediaId, key: initBig.d.key, filename: initBig.d.filename, mime: 'image/png', size: big.length,
    parts: [{ PartNumber: p1.PartNumber, ETag: p1.ETag }, { PartNumber: p2.PartNumber, ETag: p2.ETag }],
  });
  assert.strictEqual(compBig.status, 200, JSON.stringify(compBig.d));
  assert.strictEqual(compBig.d.url, '/uploads/' + initBig.d.filename);
  assert.strictEqual(compBig.d.size, big.length);
  const bigGet = await api(base, 'GET', compBig.d.url, b.token);
  assert.strictEqual(bigGet.status, 200, 'multipart object served from R2');
  const bigRange = await fetch(base + compBig.d.url, { headers: { Authorization: 'Bearer ' + b.token, Range: 'bytes=0-7' } });
  assert.strictEqual(bigRange.status, 206);
  assert.deepStrictEqual(Buffer.from(await bigRange.arrayBuffer()), PNG.subarray(0, 8));

  // Multipart complete replay is idempotent.
  const replayBig = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initBig.d.mediaId, key: initBig.d.key, filename: initBig.d.filename, mime: 'image/png', size: big.length,
  });
  assert.strictEqual(replayBig.status, 200, JSON.stringify(replayBig.d));
  assert.strictEqual(replayBig.d.url, compBig.d.url);

  // Incomplete parts list rejected + session cleaned up.
  const initInc = await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: big.length, filename: 'inc.png', magic });
  assert.strictEqual(initInc.status, 200);
  const incP1 = await putPart(initInc.d, 1);
  const compInc = await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initInc.d.mediaId, key: initInc.d.key, filename: initInc.d.filename, mime: 'image/png', size: big.length,
    parts: [{ PartNumber: incP1.PartNumber, ETag: incP1.ETag }],
  });
  assert.strictEqual(compInc.status, 400, 'incomplete parts rejected');
  assert.strictEqual((await api(base, 'GET', '/api/media/upload/status?mediaId=' + encodeURIComponent(initInc.d.mediaId), a.token)).status, 404, 'failed upload session removed');
  assert.strictEqual((await api(base, 'POST', '/api/media/sign', a.token, { url: '/uploads/' + initInc.d.filename })).status, 404, 'aborted multipart not accessible');

  // --- cancel multipart (aborts partial upload) ---
  const initCancel = await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: big.length, filename: 'cancel.png', magic });
  assert.strictEqual(initCancel.status, 200);
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/cancel', b.token, { mediaId: initCancel.d.mediaId })).status, 404, 'other user cannot cancel');
  assert.strictEqual((await putPart(initCancel.d, 1)).Size, CHUNK);
  const cancelRes = await api(base, 'POST', '/api/media/upload/cancel', a.token, { mediaId: initCancel.d.mediaId, uploadId: initCancel.d.uploadId });
  assert.strictEqual(cancelRes.status, 200, JSON.stringify(cancelRes.d));
  assert.strictEqual(cancelRes.d.cancelled, true);
  assert.strictEqual((await api(base, 'GET', '/api/media/upload/status?mediaId=' + encodeURIComponent(initCancel.d.mediaId), a.token)).status, 404, 'cancelled session gone');
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/complete', a.token, {
    mediaId: initCancel.d.mediaId, key: initCancel.d.key, filename: initCancel.d.filename, mime: 'image/png', size: big.length, parts: [],
  })).status, 404, 'cancelled session cannot complete');

  // --- cancel single upload ---
  const initCancel1 = await api(base, 'POST', '/api/media/upload/init', a.token, { mime: 'image/png', size: PNG.length, filename: 'cancel1.png', magic });
  assert.strictEqual(initCancel1.status, 200);
  assert.strictEqual((await api(base, 'POST', '/api/media/upload/cancel', a.token, { mediaId: initCancel1.d.mediaId })).status, 200);
  assert.strictEqual((await api(base, 'GET', '/api/media/upload/status?mediaId=' + encodeURIComponent(initCancel1.d.mediaId), a.token)).status, 404);

  // --- legacy /api/upload still works and stores durably in S3, internal URL ---
  const fdLegacy = new FormData();
  fdLegacy.append('file', new Blob([PNG], { type: 'image/png' }), 'legacy.png');
  fdLegacy.append('roomId', room);
  const legacy = await api(base, 'POST', '/api/upload', a.token, fdLegacy);
  assert.strictEqual(legacy.status, 200, JSON.stringify(legacy.d));
  assert.match(legacy.d.url, /^\/uploads\/[A-Za-z0-9._-]+\.png$/);
  const legacyGet = await api(base, 'GET', legacy.d.url, b.token);
  assert.strictEqual(legacyGet.status, 200, 'legacy upload proxied from S3 to member');
  assert.strictEqual(fs.existsSync(path.join(ctx.uploadDir, path.basename(legacy.d.url))), false, 'local temp file removed once durable in S3');
});

test('stage22 item 5: health reports degraded when S3/R2 is configured but unreachable', async (t) => {
  const tmp = makeTemp(t, 'vx-i5-degraded-');
  const dbFile = writeSeedDb(tmp);
  const uploadDir = path.join(tmp, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const PORT = 42319;
  const child = startServer({
    DB_FILE: dbFile, SESSIONS_FILE: path.join(tmp, 'sessions.json'), UPLOAD_DIR: uploadDir,
    PORT: String(PORT),
    R2_ACCOUNT_ID: 'test-account', R2_ACCESS_KEY_ID: 'S3RVER', R2_SECRET_ACCESS_KEY: 'S3RVER',
    R2_BUCKET: 'missing-bucket', R2_ENDPOINT: 'http://127.0.0.1:9239', R2_FORCE_PATH_STYLE: '1',
    MEDIA_STORAGE_DRIVER: 's3', PUBLIC_MEDIA_BASE: '', R2_PUBLIC_BASE: '',
    MEDIA_SIGN_SECRET: SECRET,
  });
  t.after(() => stopServer(child));
  await waitForBanner(child, PORT);
  const base = 'http://127.0.0.1:' + PORT;
  const health = await api(base, 'GET', '/api/health');
  assert.strictEqual(health.status, 200);
  assert.strictEqual(health.d.status, 'degraded', 'R2 configured but unreachable -> degraded');
  assert.strictEqual(health.d.degraded, true);
  assert.strictEqual(health.d.mediaStorage, 'cloudflare-r2');
  assert.strictEqual(health.d.durableMedia, false);
  assert.strictEqual(health.d.mediaStorageVerified, false);
  assert.ok(health.d.mediaStorageError, 'verification error surfaced');
});

test('stage22 item 5: migration is dry-run by default, idempotent, non-destructive and cleans orphans', async (t) => {
  const tmp = makeTemp(t, 'vx-i5-mig-');
  const uploadsDir = path.join(tmp, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const keep = path.join(uploadsDir, 'keep.png');
  const orphan = path.join(uploadsDir, 'orphan.png');
  fs.writeFileSync(keep, PNG);
  fs.writeFileSync(orphan, Buffer.concat([PNG, Buffer.from('orphan')]));
  const old = new Date(Date.now() - 48 * 3600 * 1000);
  try { fs.utimesSync(keep, old, old); fs.utimesSync(orphan, old, old); } catch (e) {}
  const dbFile = path.join(tmp, 'db.json');
  fs.writeFileSync(dbFile, JSON.stringify({
    users: [{ username: 'alice', avatar: '/uploads/keep.png' }],
    groups: [],
    messages: { 'dm:alice|bob': [{ id: 'm1', from: 'alice', kind: 'image', url: '/uploads/keep.png' }] },
  }));
  assert.ok(collectReferencedFiles(JSON.parse(fs.readFileSync(dbFile, 'utf8'))).has('keep.png'));
  assert.ok(!collectReferencedFiles(JSON.parse(fs.readFileSync(dbFile, 'utf8'))).has('orphan.png'));

  // Dry-run: no network, no writes, orphan scan.
  const dry = await runMigration({ uploadsDir, dbFile, graceHours: 24 });
  assert.strictEqual(dry.dryRun, true);
  assert.strictEqual(dry.scanned, 2);
  assert.strictEqual(dry.plannedUploads, 2);
  assert.deepStrictEqual(dry.orphans, ['orphan.png']);
  assert.ok(fs.existsSync(keep) && fs.existsSync(orphan), 'dry-run leaves files');

  const s3dir = path.join(tmp, 's3data');
  fs.mkdirSync(s3dir, { recursive: true });
  const s3 = new S3rver({
    address: '127.0.0.1', port: 9238, silent: true, directory: s3dir,
    configureBuckets: [{ name: 'vortexgram-mig' }], vhostBuckets: false,
  });
  await new Promise((resolve, reject) => s3.run((e) => (e ? reject(e) : resolve())));
  t.after(async () => { await new Promise((resolve) => { try { s3.close(() => resolve()); } catch (e) { resolve(); } }); });
  // Use the running S3 server via process.env for the migration script.
  const savedEnv = {};
  const setEnv = {
    R2_ACCOUNT_ID: 'test-account', R2_ACCESS_KEY_ID: 'S3RVER', R2_SECRET_ACCESS_KEY: 'S3RVER',
    R2_BUCKET: 'vortexgram-mig', R2_ENDPOINT: 'http://127.0.0.1:9238', R2_FORCE_PATH_STYLE: '1',
    MEDIA_STORAGE_DRIVER: 's3',
  };
  for (const [k, v] of Object.entries(setEnv)) { savedEnv[k] = process.env[k]; process.env[k] = v; }
  t.after(() => {
    for (const k of Object.keys(setEnv)) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
  });

  const reportFile = path.join(tmp, 'report.json');
  const apply1 = await runMigration({ uploadsDir, dbFile, apply: true, reportJson: reportFile });
  assert.strictEqual(apply1.dryRun, false);
  assert.strictEqual(apply1.uploaded, 2, JSON.stringify(apply1.errors));
  assert.strictEqual(apply1.skipped, 0);
  assert.deepStrictEqual(apply1.errors, []);
  assert.strictEqual(apply1.sourceUntouched, true, 'local files kept by default');
  assert.ok(fs.existsSync(keep) && fs.existsSync(orphan), 'source files untouched after apply');
  const storage = createMediaStorage({ uploadDir: uploadsDir, env: process.env });
  assert.strictEqual(storage.mode, 's3');
  assert.strictEqual((await storage.head('uploads/keep.png')).exists, true, 'keep uploaded to S3');
  assert.strictEqual((await storage.head('uploads/orphan.png')).exists, true, 'orphan uploaded to S3');

  // Second apply is idempotent (HeadObject skip).
  const apply2 = await runMigration({ uploadsDir, dbFile, apply: true });
  assert.strictEqual(apply2.uploaded, 0);
  assert.strictEqual(apply2.skipped, 2);
  assert.deepStrictEqual(apply2.errors, []);

  // Orphan cleanup removes unreferenced local + remote objects older than grace, keeps referenced.
  const cleanup = await runMigration({ uploadsDir, dbFile, apply: true, cleanupOrphans: true, graceHours: 0 });
  assert.strictEqual(cleanup.uploaded, 0);
  assert.strictEqual(cleanup.skipped, 2);
  assert.deepStrictEqual(cleanup.errors, []);
  assert.ok(cleanup.deletedOrphans.includes('local:orphan.png'), JSON.stringify(cleanup.deletedOrphans));
  assert.strictEqual(fs.existsSync(orphan), false, 'local orphan removed');
  assert.strictEqual(fs.existsSync(keep), true, 'referenced local file kept');
  assert.strictEqual((await storage.head('uploads/keep.png')).exists, true, 'referenced remote kept');
  const remoteHead = await storage.head('uploads/orphan.png');
  assert.strictEqual(remoteHead.exists, false, 'remote orphan removed');
});

test('stage22 item 5: client transport + server static contracts (presigned, multipart, resume, cancel, progress, fallback)', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const storageSrc = fs.readFileSync(path.join(ROOT, 'server', 'media-storage.js'), 'utf8');
  const clientSrc = fs.readFileSync(path.join(ROOT, 'public', 'media-upload.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');

  // Storage abstraction: local + S3/R2 drivers from env, local fallback, TTL/chunk clamp.
  assert.match(storageSrc, /function createMediaStorage/);
  assert.match(storageSrc, /R2_ACCOUNT_ID/);
  assert.match(storageSrc, /R2_ACCESS_KEY_ID/);
  assert.match(storageSrc, /R2_SECRET_ACCESS_KEY/);
  assert.match(storageSrc, /R2_BUCKET/);
  assert.match(storageSrc, /PUBLIC_MEDIA_BASE/);
  assert.match(storageSrc, /R2_ENDPOINT/);
  assert.match(storageSrc, /HeadBucketCommand/);
  assert.match(storageSrc, /CreateMultipartUploadCommand/);
  assert.match(storageSrc, /ListPartsCommand/);
  assert.match(storageSrc, /AbortMultipartUploadCommand/);
  assert.match(storageSrc, /ListObjectsV2Command/);
  assert.match(storageSrc, /clamp\(Number\(env\.VX_UPLOAD_CHUNK_MB\) \|\| 6, 5, 8\)/);
  assert.match(storageSrc, /signedUrlTTL/);
  assert.match(storageSrc, /presignTTL/);
  assert.match(storageSrc, /mode, s3Enabled/);

  // Server: endpoints, signed private links, membership authorization, health fields, no public URL acceptance.
  for (const ep of [
    '/api/media/sign', '/api/media/download/:filename', '/api/media/upload/init',
    '/api/media/upload/status', '/api/media/upload/part', '/api/media/upload/complete', '/api/media/upload/cancel',
  ]) assert.ok(serverSrc.includes(ep), 'endpoint ' + ep);
  assert.match(serverSrc, /function canAccessMediaFile/);
  assert.match(serverSrc, /function signLocalMedia/);
  assert.match(serverSrc, /function verifyMediaStorageCached/);
  assert.match(serverSrc, /mediaStorageVerified/);
  assert.match(serverSrc, /durableMedia/);
  assert.match(serverSrc, /privateMedia: true/);
  assert.match(serverSrc, /if \(R2_ENABLED && mediaStorage\.endpoint\)/);
  const feedFn = serverSrc.slice(serverSrc.indexOf('function feedAllowedImage'), serverSrc.indexOf('function feedAllowedImage') + 500);
  assert.ok(!feedFn.includes('R2_PUBLIC_BASE') && !feedFn.includes('PUBLIC_MEDIA_BASE'), 'feed/story media rejects public URLs');
  const durableFn = serverSrc.slice(serverSrc.indexOf('async function durableUpload'), serverSrc.indexOf('async function r2Proxy'));
  assert.ok(durableFn.includes("return '/uploads/' + filename"), 'durableUpload always returns internal URL');
  assert.match(serverSrc, /canAccessMediaFile\(filename, _cu\.username\)/, '/uploads enforces membership');

  // Client transport: magic bytes, single/multipart, 5–8 MB chunk clamp, retries, resume, progress, cancel, fallback.
  assert.match(clientSrc, /var CHUNK_MIN = 5 \* 1024 \* 1024/);
  assert.match(clientSrc, /var CHUNK_MAX = 8 \* 1024 \* 1024/);
  assert.match(clientSrc, /\/api\/media\/upload\/init/);
  assert.match(clientSrc, /\/api\/media\/upload\/part/);
  assert.match(clientSrc, /\/api\/media\/upload\/complete/);
  assert.match(clientSrc, /\/api\/media\/upload\/cancel/);
  assert.match(clientSrc, /\/api\/media\/upload\/status/);
  assert.match(clientSrc, /readMagic/);
  assert.match(clientSrc, /localStorage/);
  assert.match(clientSrc, /attempts >= 3/);
  assert.match(clientSrc, /xhr\.upload\.onprogress/);
  assert.match(clientSrc, /async cancel\(\)/);
  assert.match(clientSrc, /legacyUpload/);
  assert.match(clientSrc, /\/api\/upload/);
  assert.match(clientSrc, /mergedParts/);
  assert.ok(html.includes('media-upload.js?v='), 'index loads media-upload.js');
  assert.ok(html.indexOf('media-upload.js') < html.indexOf('app.js'), 'media-upload loads before app.js');
  assert.match(appSrc, /function vxMediaUpload/);
  assert.match(appSrc, /VXMediaUpload\.upload/);
  assert.ok((appSrc.match(/vxMediaUpload\(/g) || []).length >= 5, 'app upload call sites use the transport');
  assert.match(appSrc, /task\.cancel\(\)/);

  // Env example documents the new keys.
  for (const k of ['PUBLIC_MEDIA_BASE', 'VX_UPLOAD_CHUNK_MB', 'VX_SIGNED_URL_TTL_SEC', 'VX_PRESIGN_TTL_SEC', 'MEDIA_SIGN_SECRET', 'R2_ENDPOINT', 'R2_FORCE_PATH_STYLE']) {
    assert.ok(envExample.includes(k), '.env.example documents ' + k);
  }
});
