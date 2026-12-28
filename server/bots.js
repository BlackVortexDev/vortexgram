// VORTEXGRAM — bot accounts + the n8n posting API.
//
// Design notes
// ------------
// * A bot is a real row in `db.users` with `isBot: true`. That lets a bot own and
//   administer channels (group ownership is just a username reference) without
//   inventing a parallel identity system. `isBot` is enforced everywhere a human
//   could otherwise log in (password login, OTP, complete-register).
//
// * API keys are high-entropy random tokens, so they need no slow KDF — but they
//   DO need to be un-guessable and un-verifiable if the database leaks. We store
//   `HMAC-SHA256(pepper, keyId + '.' + secret)`: a keyed hash. The pepper lives in
//   the environment (BOT_KEY_PEPPER); a database-only breach therefore does not let
//   an attacker test candidate keys offline, and the plaintext key is never at rest.
//   The raw key is shown exactly once, at creation/rotation.
//
// * Idempotency is keyed per bot so two different bots may reuse the same key
//   string, and is cached for 24h so a retried n8n execution (or an n8n crash
//   after the HTTP 200 was lost in transit) never double-posts.
//
// * Everything user-supplied is length-capped and control-character stripped
//   before it is stored. Rendering escapes happen client-side (public/sanitize.js);
//   the same rules are applied here so a malicious n8n workflow cannot persist
//   control characters or bidi overrides into other users' clients.
//
// * External images are never hotlinked: they are pulled through the SSRF-safe
//   fetcher (server/link-fetch.js), size/sniff-checked and re-hosted under /uploads,
//   exactly like the existing GIF ingest path.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { fetchPublicUrl, isPrivateIp } = require('./link-fetch');

// ---------------------------------------------------------------------------
// Limits (mirrored by the client-facing docs)
// ---------------------------------------------------------------------------
const LIMITS = {
  keyPrefixLen: 12,          // visible in listings: "vxk_ab12cd34…"
  keySecretBytes: 32,        // 256 bits of entropy
  botUsernameMax: 20,
  botNameMax: 30,
  botBioMax: 200,
  textMax: 4000,
  titleMax: 200,
  sourceUrlMax: 2048,
  pollQuestionMax: 200,
  pollOptionMax: 80,
  pollOptionMaxCount: 10,
  imageBytes: 5 * 1024 * 1024,
  idempotencyMax: 128,
  // idempotency window (ms)
  idempotencyTtl: 24 * 60 * 60 * 1000,
  // per-bot posting budget
  rateMax: 30,
  rateWindowMs: 60 * 1000,
  // card messages (Stage 17 item 7)
  cardRateMax: 30,
  cardBytesMax: 16 * 1024,
  cardTitleMax: 120,
  cardTextMax: 2000,
  cardImageUrlMax: 2048,
  cardUrlMax: 1024,
  cardButtonsMax: 8,
  cardButtonLabelMax: 40,
  cardCallbackDataMax: 128,
  cardFormMax: 8,
  cardFormLabelMax: 80,
  cardFormValueMax: 1000,
  cardFormOptionsMax: 10,
  webhookUrlMax: 2048,
  commandsMax: 20,
  commandNameMax: 32,
  commandDescMax: 80,
  updateQueueMax: 100,
  // inline keyboards + bot messages (Stage 18 phase 1)
  botMessageTextMax: 4096,
  inlineMarkupBytesMax: 32 * 1024,
  inlineRowsMax: 100,
  inlineButtonsMax: 100,
  inlineButtonsPerRowMax: 8,
  inlineButtonTextMax: 64,
  inlineCallbackDataBytesMax: 64,
  inlineUrlMax: 1024,
  inlineCopyTextBytesMax: 256,
  inlineInlineQueryMax: 64,
  // reply keyboards, force reply, commands/menu (Stage 18 phase 2)
  replyRowsMax: 12,
  replyButtonsPerRowMax: 8,
  replyButtonsMax: 60,
  replyButtonTextMax: 64,
  replyPlaceholderMax: 64,
  shortDescriptionMax: 120,
  descriptionMax: 512,
  menuButtonTextMax: 64,
};

// Mini-apps bundled with the client. Webapp buttons may only reference these;
// arbitrary URLs are never loaded into the sandboxed iframe.
const MINI_APPS = new Set(['poll', 'expense', 'calendar']);
const CARD_BUTTON_TYPES = new Set(['callback', 'link', 'webapp']);
const CARD_FORM_TYPES = new Set(['text', 'textarea', 'number', 'select', 'email']);

const AI_LABEL = 'تولید شده با هوش مصنوعی';
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const EXT_BY_MIME = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
};
const POLL_KINDS = new Set(['text', 'image', 'poll']);

// ---------------------------------------------------------------------------
// Pepper
// ---------------------------------------------------------------------------
// Prefer BOT_KEY_PEPPER from the environment. If it is absent we persist a
// generated one to a file *outside* the database, so that leaking db.json alone
// still does not allow offline key verification. If neither is possible we fall
// back to a process-lifetime random pepper and warn loudly — existing keys will
// stop validating until BOT_KEY_PEPPER is configured (fail closed, not open).
let _pepper = null;
function resolvePepperPath() {
  const base = process.env.BOT_PEPPER_FILE
    || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), '.bot-pepper');
  return base;
}
function loadPepper({ warn } = {}) {
  if (_pepper) return _pepper;
  const fromEnv = String(process.env.BOT_KEY_PEPPER || '').trim();
  if (fromEnv.length >= 32) { _pepper = fromEnv; return _pepper; }

  const file = resolvePepperPath();
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) { _pepper = existing; return _pepper; }
  } catch (e) { /* not created yet */ }

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, generated + '\n', { mode: 0o600 });
    _pepper = generated;
  } catch (e) {
    // Could not persist → ephemeral pepper. Keys minted now break on restart.
    if (warn) warn('BOT_KEY_PEPPER is not set and ' + file + ' is not writable; using an ephemeral pepper. Set BOT_KEY_PEPPER in production.');
    _pepper = generated;
  }
  return _pepper;
}
// test hook: force a specific pepper
function _setPepper(p) { _pepper = p; }

// ---------------------------------------------------------------------------
// Text hygiene — the server-side half of sanitization
// ---------------------------------------------------------------------------
// Strips C0/C1 control chars, the private-use sentinels (U+E000/U+E001) that
// public/sanitize.js also treats as unsafe, and every bidi override/isolate
// (a classic spoofing vector in Persian/English mixed feeds). Keeps \n and \t.
const BIDI_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\u061C\uFEFF]/g;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uE000\uE001]/g;

function cleanText(v, max) {
  let s = v === undefined || v === null ? '' : String(v);
  s = s.replace(/\r\n?/g, '\n').replace(CONTROL_RE, '').replace(BIDI_RE, '');
  // collapse absurd runs of newlines (feed noise) but keep paragraphing
  s = s.replace(/\n{4,}/g, '\n\n\n');
  if (max && s.length > max) s = s.slice(0, max);
  return s.trim();
}
function cleanLine(v, max) {
  // single-line field (display names, titles, labels): newlines are not allowed
  return cleanText(v, max).replace(/\n+/g, ' ').trim();
}

// Card fields are plain text only: strip HTML tags and any leftover angle
// brackets *before* length-capping so a malicious bot cannot persist markup.
// The client also renders every field through textContent (defense in depth).
function stripMarkup(s) {
  return String(s == null ? '' : s).replace(/<[^>]*>/g, '').replace(/[<>]/g, '');
}
function cardText(v, max) {
  const src = stripMarkup(v);
  return cleanText(src, max * 2).slice(0, max).trim();
}
function cardLine(v, max) {
  const src = stripMarkup(v);
  return cleanLine(src, max * 2).slice(0, max).trim();
}

// ---------------------------------------------------------------------------
// URL validation — http/https only, no credentials, no weird hosts
// ---------------------------------------------------------------------------
function safePublicUrl(raw, { maxLen = LIMITS.sourceUrlMax } = {}) {
  if (raw === undefined || raw === null || raw === '') return null;
  let s = String(raw).trim();
  if (!s) return null;
  if (s.length > maxLen) return { error: 'لینک منبع بیش از حد طولانی است' };
  // Reject control chars / bidi before parsing (can hide "https" inside "ht\u200Etp")
  if (CONTROL_RE.test(s) || BIDI_RE.test(s)) return { error: 'لینک منبع نامعتبر است' };
  CONTROL_RE.lastIndex = 0; BIDI_RE.lastIndex = 0;
  let u;
  try { u = new URL(s); } catch (e) { return { error: 'لینک منبع نامعتبر است' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { error: 'فقط لینک http یا https مجاز است' };
  }
  if (u.username || u.password) return { error: 'لینک منبع نباید شامل نام کاربری یا رمز باشد' };
  if (!u.hostname) return { error: 'لینک منبع نامعتبر است' };
  // literal private IP in the host is never a valid public source
  const bare = u.hostname.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare) && isPrivateIp(bare)) {
    return { error: 'لینک منبع به آدرس داخلی اشاره می‌کند' };
  }
  if (bare === 'localhost' || bare.endsWith('.localhost') || bare.endsWith('.local') || bare.endsWith('.internal')) {
    return { error: 'لینک منبع به آدرس داخلی اشاره می‌کند' };
  }
  u.hash = '';
  return u;
}
function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, '').slice(0, 60); } catch (e) { return null; }
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------
// Raw key format:  vxk_<keyId 12 hex>_<secret 64 hex>
// `keyId` is the public lookup handle; the secret is compared via a constant-time
// HMAC. Verifying the HMAC (rather than the raw secret) means even an in-process
// timing oracle does not leak the secret directly.
function generateKey() {
  const keyId = crypto.randomBytes(6).toString('hex');       // 12 hex chars
  const secret = crypto.randomBytes(LIMITS.keySecretBytes).toString('hex'); // 64 hex chars
  const raw = 'vxk_' + keyId + '_' + secret;
  return { raw, keyId, secret };
}
function hashKey(secret, keyId) {
  const pepper = loadPepper();
  return crypto.createHmac('sha256', pepper).update(keyId + '.' + secret).digest('hex');
}
function parseKey(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^vxk_[0-9a-f]{12}_[0-9a-f]{64}$/.test(s)) return null;
  const keyId = s.slice(4, 16);
  const secret = s.slice(17);
  return { raw: s, keyId, secret };
}
// Timing-safe compare of two hex digests of equal length.
function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')); }
  catch (e) { return false; }
}

// Public shape of a key record — NEVER includes key_hash.
function publicKeyRecord(rec) {
  return {
    keyId: rec.keyId,
    prefix: rec.keyPrefix || ('vxk_' + String(rec.keyId || '').slice(0, 8)),
    status: rec.status || 'active',
    createdAt: rec.createdAt || null,
    rotatedAt: rec.rotatedAt || null,
    revokedAt: rec.revokedAt || null,
    lastUsedAt: rec.lastUsedAt || null,
    label: rec.label || null,
  };
}

// ---------------------------------------------------------------------------
// Image re-hosting (never hotlink)
// ---------------------------------------------------------------------------
function sniffImage(buf) {
  // minimal magic-byte sniffing; a declared content-type alone is not trusted
  if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 && buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A) return 'image/png';
  if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 6 && (buf.slice(0, 6).toString('ascii') === 'GIF87a' || buf.slice(0, 6).toString('ascii') === 'GIF89a')) return 'image/gif';
  return null;
}

/**
 * Fetch a remote image through the SSRF-safe fetcher and re-host it locally.
 * Returns { url, mime, size } or { error }.
 *
 * Mirrors /api/gif/ingest: DNS-pinned lookup, per-hop redirect revalidation,
 * hard byte cap enforced while streaming, and magic-byte verification.
 */
async function ingestRemoteImage(imageUrl, { uploadDir, durableUpload, log } = {}) {
  const parsed = safePublicUrl(imageUrl);
  if (!parsed || parsed.error) return { error: (parsed && parsed.error) || 'لینک تصویر نامعتبر است' };

  let res;
  try {
    res = await fetchPublicUrl(parsed.toString(), { maxRedirects: 2, timeoutMs: 8000 });
  } catch (e) {
    return { error: 'دریافت تصویر ناموفق بود: ' + String(e && e.message || e).slice(0, 80) };
  }
  if (!res || res.status < 200 || res.status >= 300) {
    return { error: 'دریافت تصویر ناموفق بود (کد ' + ((res && res.status) || '؟') + ')' };
  }
  // Re-validate the *final* URL: a redirect must not land on a private address.
  const finalParsed = safePublicUrl(res.finalUrl || parsed.toString());
  if (!finalParsed || finalParsed.error) return { error: finalParsed && finalParsed.error ? finalParsed.error : 'مقصد تصویر نامعتبر است' };

  const declared = String((res.headers && (res.headers['content-type'] || '')) || '').split(';')[0].trim().toLowerCase();
  if (declared && !declared.startsWith('image/')) {
    return { error: 'فقط تصویر قابل انتشار است (دریافت شد: ' + declared.slice(0, 40) + ')' };
  }
  if (declared && !IMAGE_MIMES.has(declared)) {
    return { error: 'قالب تصویر پشتیبانی نمی‌شود' };
  }

  let buf;
  try {
    buf = await readCapped(res, LIMITS.imageBytes);
  } catch (e) {
    return { error: String(e && e.message || e) };
  }
  if (!buf || !buf.length) return { error: 'تصویر خالی بود' };
  if (buf.length > LIMITS.imageBytes) return { error: 'حجم تصویر بیش از ۵ مگابایت است' };

  const mime = sniffImage(buf);
  if (!mime || !IMAGE_MIMES.has(mime)) return { error: 'فایل دریافتی تصویر معتبری نیست' };
  if (declared && declared !== mime) return { error: 'محتوای فایل با نوع اعلامی هم‌خوانی ندارد' };

  const filename = Date.now() + '-' + crypto.randomBytes(5).toString('hex') + EXT_BY_MIME[mime];
  // durableUpload() در سرور یک مسیر فایل می‌گیرد (createReadStream)، پس ابتدا روی دیسک
  // می‌نویسیم و سپس در صورت فعال بودن R2 همان فایل را آپلود می‌کنیم.
  let filePath = null;
  try {
    fs.mkdirSync(uploadDir, { recursive: true });
    filePath = path.join(uploadDir, filename);
    fs.writeFileSync(filePath, buf);
  } catch (e) {
    return { error: 'ذخیرهٔ تصویر ناموفق بود' };
  }
  try {
    if (typeof durableUpload === 'function') {
      const hosted = await durableUpload(filePath, filename, mime);
      if (hosted) return { url: hosted, mime, size: buf.length };
    }
  } catch (e) {
    if (log) log('bot image durableUpload failed: ' + String(e && e.message || e));
  }
  return { url: '/uploads/' + filename, mime, size: buf.length };
}

function readCapped(res, cap) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (fn, arg) => { if (done) return; done = true; try { res.destroy(); } catch (e) {} fn(arg); };
    res.on('data', (c) => {
      size += c.length;
      if (size > cap) { finish(reject, new Error('حجم تصویر بیش از حد مجاز است')); return; }
      chunks.push(c);
    });
    res.on('end', () => finish(resolve, Buffer.concat(chunks)));
    res.on('error', (e) => finish(reject, new Error('دریافت ناقص بود: ' + String(e && e.message || e).slice(0, 60))));
    res.on('aborted', () => finish(reject, new Error('دریافت ناقص بود')));
  });
}

// ---------------------------------------------------------------------------
// Post payload validation
// ---------------------------------------------------------------------------
/**
 * Validate + normalize the POST /api/bot/post body.
 * Returns { ok:true, post } or { ok:false, status, error } with a Persian message.
 */
function validatePost(body) {
  const b = body && typeof body === 'object' ? body : {};

  const channelId = cleanLine(b.channelId, 64);
  if (!channelId) return { ok: false, status: 400, error: 'channelId الزامی است' };

  const kind = cleanLine(b.kind, 12) || 'text';
  if (!POLL_KINDS.has(kind)) {
    return { ok: false, status: 400, error: 'نوع پیام معتبر نیست (مجاز: text، image، poll)' };
  }

  const content = cleanText(b.content, LIMITS.textMax);
  const sourceUrlRaw = b.sourceUrl;
  const idempotencyKey = cleanLine(b.idempotencyKey, LIMITS.idempotencyMax) || null;

  let source = null;
  if (sourceUrlRaw !== undefined && sourceUrlRaw !== null && String(sourceUrlRaw).trim() !== '') {
    const u = safePublicUrl(sourceUrlRaw);
    if (!u || u.error) return { ok: false, status: 400, error: (u && u.error) || 'لینک منبع نامعتبر است' };
    source = {
      url: u.toString(),
      site: hostOf(u),
      title: cleanLine(b.sourceTitle, LIMITS.titleMax) || null,
      provider: cleanLine(b.sourceProvider, 40) || null,
    };
  }

  // AI label: explicit flag, or inferred from a source + the caller's own signal.
  const aiGenerated = b.aiGenerated === true || b.aiGenerated === 'true';
  const post = {
    channelId,
    kind,
    content,
    source,
    aiGenerated,
    idempotencyKey,
    imageUrl: null,
    poll: null,
  };

  if (kind === 'poll') {
    const question = cleanText(b.question !== undefined ? b.question : b.content, LIMITS.pollQuestionMax);
    if (!question) return { ok: false, status: 400, error: 'پرسش نظرسنجی الزامی است' };
    const rawOptions = Array.isArray(b.options) ? b.options : [];
    const options = [];
    for (const o of rawOptions) {
      const v = cleanLine(o, LIMITS.pollOptionMax);
      if (v) options.push(v);
      if (options.length >= LIMITS.pollOptionMaxCount) break;
    }
    if (options.length < 2) return { ok: false, status: 400, error: 'نظرسنجی حداقل به دو گزینه نیاز دارد' };
    post.poll = { question, options, votes: {}, multi: false };
    // A poll's question is its content, exactly like the WS poll path.
    post.content = '';
  } else {
    if (!content) return { ok: false, status: 400, error: 'متن پیام خالی است' };
  }

  if (kind === 'image') {
    const raw = b.imageUrl;
    if (!raw || !String(raw).trim()) return { ok: false, status: 400, error: 'برای پیام تصویری imageUrl الزامی است' };
    const u = safePublicUrl(raw);
    if (!u || u.error) return { ok: false, status: 400, error: (u && u.error) || 'لینک تصویر نامعتبر است' };
    post.imageUrl = u.toString();
    // An image post may carry a caption; both are allowed.
    if (!post.content) post.content = '';
  }

  return { ok: true, post };
}

// ---------------------------------------------------------------------------
// Card message validation (Stage 17 item 7)
// ---------------------------------------------------------------------------
/**
 * Validate + normalize a bot card payload.
 * Returns { ok:true, card } or { ok:false, status, error }.
 *
 * The output is a plain object with only allow-listed keys. Every string is
 * control/bidi-stripped and markup-stripped; URLs are http(s) only and reject
 * private literal hosts; webapp buttons are limited to bundled mini-app ids.
 */
function validateCard(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  if (!raw) return { ok: false, status: 400, error: 'card الزامی است (شیء JSON)' };

  const card = {};

  const title = cardLine(raw.title, LIMITS.cardTitleMax);
  if (title) card.title = title;
  let text = cardText(raw.text !== undefined ? raw.text : raw.description, LIMITS.cardTextMax);
  if (text) card.text = text;

  if (raw.imageUrl !== undefined && raw.imageUrl !== null && String(raw.imageUrl).trim() !== '') {
    const u = safePublicUrl(raw.imageUrl, { maxLen: LIMITS.cardImageUrlMax });
    if (!u || u.error) return { ok: false, status: 400, error: 'تصویر کارت نامعتبر است: ' + ((u && u.error) || '') };
    if (/\.svg$/i.test(u.pathname || '')) return { ok: false, status: 400, error: 'تصویر SVG برای کارت مجاز نیست' };
    card.imageUrl = u.toString();
  }

  if (raw.poll !== undefined && raw.poll !== null) {
    const p = raw.poll && typeof raw.poll === 'object' && !Array.isArray(raw.poll) ? raw.poll : {};
    const question = cardLine(p.question, LIMITS.pollQuestionMax);
    if (!question) return { ok: false, status: 400, error: 'پرسش نظرسنجی الزامی است' };
    const options = [];
    for (const o of (Array.isArray(p.options) ? p.options : [])) {
      const v = cardLine(o, LIMITS.pollOptionMax);
      if (v) options.push(v);
      if (options.length >= LIMITS.pollOptionMaxCount) break;
    }
    if (options.length < 2) return { ok: false, status: 400, error: 'نظرسنجی حداقل به دو گزینه نیاز دارد' };
    card.poll = { question, options, votes: {} };
  }

  if (raw.form !== undefined && raw.form !== null) {
    const f = raw.form && typeof raw.form === 'object' && !Array.isArray(raw.form) ? raw.form : {};
    const formTitle = cardLine(f.title, LIMITS.cardTitleMax) || 'فرم';
    const fields = [];
    const seen = new Set();
    for (const rf of (Array.isArray(f.fields) ? f.fields : [])) {
      if (!rf || typeof rf !== 'object') continue;
      const label = cardLine(rf.label, LIMITS.cardFormLabelMax);
      if (!label) continue;
      let type = cleanLine(rf.type, 16).toLowerCase() || 'text';
      if (!CARD_FORM_TYPES.has(type)) type = 'text';
      let name = cleanLine(rf.name || rf.id, 24).toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (!name || !/^[a-z]/.test(name)) name = 'f' + (fields.length + 1);
      while (seen.has(name)) name = name.slice(0, 20) + '_' + (fields.length + 1);
      seen.add(name);
      const field = { name, label, type, required: !!rf.required };
      if (type === 'select') {
        const opts = [];
        for (const o of (Array.isArray(rf.options) ? rf.options : [])) {
          const v = cardLine(o, LIMITS.pollOptionMax);
          if (v) opts.push(v);
          if (opts.length >= LIMITS.cardFormOptionsMax) break;
        }
        if (opts.length < 2) return { ok: false, status: 400, error: 'فیلد انتخابی حداقل به دو گزینه نیاز دارد' };
        field.options = opts;
      }
      fields.push(field);
      if (fields.length >= LIMITS.cardFormMax) break;
    }
    if (!fields.length) return { ok: false, status: 400, error: 'فرم حداقل به یک فیلد نیاز دارد' };
    card.form = { title: formTitle, fields };
  }

  if (raw.buttons !== undefined && raw.buttons !== null) {
    if (!Array.isArray(raw.buttons)) return { ok: false, status: 400, error: 'buttons باید آرایه باشد' };
    if (raw.buttons.length > LIMITS.cardButtonsMax) return { ok: false, status: 400, error: 'حداکثر ' + LIMITS.cardButtonsMax + ' دکمه مجاز است' };
    const buttons = [];
    for (const rb of raw.buttons) {
      if (!rb || typeof rb !== 'object') continue;
      const label = cardLine(rb.label || rb.text, LIMITS.cardButtonLabelMax);
      if (!label) return { ok: false, status: 400, error: 'برچسب دکمه الزامی است' };
      let type = cleanLine(rb.type, 16).toLowerCase();
      if (!type) type = rb.url ? 'link' : ((rb.app || rb.miniApp) ? 'webapp' : 'callback');
      if (!CARD_BUTTON_TYPES.has(type)) return { ok: false, status: 400, error: 'نوع دکمه نامعتبر است' };
      if (type === 'callback') {
        const data = cardLine(rb.data !== undefined ? rb.data : (rb.callbackData !== undefined ? rb.callbackData : rb.value), LIMITS.cardCallbackDataMax);
        if (!data) return { ok: false, status: 400, error: 'دکمهٔ callback به data نیاز دارد' };
        buttons.push({ type, label, data });
      } else if (type === 'link') {
        const u = safePublicUrl(rb.url, { maxLen: LIMITS.cardUrlMax });
        if (!u || u.error) return { ok: false, status: 400, error: 'لینک دکمه نامعتبر است' };
        buttons.push({ type, label, url: u.toString() });
      } else {
        const app = cleanLine(rb.app || rb.miniApp || rb.webApp, 24).toLowerCase();
        if (!MINI_APPS.has(app)) return { ok: false, status: 400, error: 'مینی‌اپ درخواستی در فهرست مجاز نیست' };
        buttons.push({ type, label, app });
      }
      if (buttons.length >= LIMITS.cardButtonsMax) break;
    }
    if (buttons.length) card.buttons = buttons;
  }

  // Reject unknown/extra top-level keys? We simply never copy them: output is
  // built from allow-listed fields only. Require at least one visible field.
  if (!card.title && !card.text && !card.imageUrl && !card.poll && !card.form && !card.buttons) {
    return { ok: false, status: 400, error: 'کارت خالی است' };
  }

  if (Buffer.byteLength(JSON.stringify(card), 'utf8') > LIMITS.cardBytesMax) {
    return { ok: false, status: 400, error: 'حجم کارت از حد مجاز بیشتر است' };
  }
  return { ok: true, card };
}

// ---------------------------------------------------------------------------
// Inline keyboard markup (Stage 18 phase 1)
// ---------------------------------------------------------------------------
const INLINE_ACTION_KEYS = [
  'callback_data', 'url', 'web_app', 'switch_inline_query',
  'switch_inline_query_current_chat', 'copy_text', 'login_url',
];

/**
 * Validate + normalize a Telegram-style InlineKeyboardMarkup.
 * Returns { ok:true, markup } or { ok:false, status, error }.
 *
 * Hard limits: 8 buttons per row, 100 buttons per message, 64-byte
 * callback_data, http(s)-only URLs, bundled mini-apps only, 32 KiB markup cap.
 * Output contains allow-listed fields only; callback_data stays server-side and
 * is stripped by publicInlineMarkup() before any message is sent to clients.
 */
function validateInlineReplyMarkup(input, { allowEmpty = false } = {}) {
  const rawRows = input.inline_keyboard;
  if (!Array.isArray(rawRows)) {
    return { ok: false, status: 400, error: 'inline_keyboard باید آرایه باشد' };
  }
  if (allowEmpty && rawRows.length === 0) return { ok: true, markup: { inline_keyboard: [] } };
  if (rawRows.length > LIMITS.inlineRowsMax) {
    return { ok: false, status: 400, error: 'تعداد ردیف‌های صفحه‌کلید بیش از حد مجاز است' };
  }
  const rows = [];
  let total = 0;
  for (const rawRow of rawRows) {
    if (!Array.isArray(rawRow)) return { ok: false, status: 400, error: 'هر ردیف صفحه‌کلید باید آرایه باشد' };
    if (!rawRow.length) continue;
    if (rawRow.length > LIMITS.inlineButtonsPerRowMax) {
      return { ok: false, status: 400, error: 'حداکثر ' + LIMITS.inlineButtonsPerRowMax + ' دکمه در هر ردیف مجاز است' };
    }
    const row = [];
    for (const rb of rawRow) {
      if (!rb || typeof rb !== 'object' || Array.isArray(rb)) {
        return { ok: false, status: 400, error: 'دکمهٔ صفحه‌کلید نامعتبر است' };
      }
      const text = cleanLine(stripMarkup(rb.text), 0);
      if (!text) return { ok: false, status: 400, error: 'متن دکمه الزامی است' };
      if (text.length > LIMITS.inlineButtonTextMax) {
        return { ok: false, status: 400, error: 'متن دکمه حداکثر ' + LIMITS.inlineButtonTextMax + ' کاراکتر است' };
      }
      const present = INLINE_ACTION_KEYS.filter((k) => rb[k] !== undefined && rb[k] !== null);
      if (present.length !== 1) {
        return { ok: false, status: 400, error: 'هر دکمه باید دقیقاً یک نوع عمل داشته باشد' };
      }
      const kind = present[0];
      const out = { text };
      if (kind === 'callback_data') {
        if (typeof rb.callback_data !== 'string') return { ok: false, status: 400, error: 'callback_data باید رشته باشد' };
        // Opaque token: strip control/bidi characters, keep payload as-is.
        const data = String(rb.callback_data).replace(CONTROL_RE, '').replace(BIDI_RE, '');
        if (!data) return { ok: false, status: 400, error: 'callback_data نمی‌تواند خالی باشد' };
        if (Buffer.byteLength(data, 'utf8') > LIMITS.inlineCallbackDataBytesMax) {
          return { ok: false, status: 400, error: 'callback_data حداکثر ' + LIMITS.inlineCallbackDataBytesMax + ' بایت است' };
        }
        out.callback_data = data;
      } else if (kind === 'url' || kind === 'login_url') {
        const rawUrl = kind === 'url'
          ? rb.url
          : (rb.login_url && typeof rb.login_url === 'object' && !Array.isArray(rb.login_url) ? rb.login_url.url : null);
        const u = safePublicUrl(rawUrl, { maxLen: LIMITS.inlineUrlMax });
        if (!u || u.error) return { ok: false, status: 400, error: 'لینک دکمه نامعتبر است: ' + ((u && u.error) || '') };
        if (kind === 'url') out.url = u.toString();
        else out.login_url = { url: u.toString() };
      } else if (kind === 'web_app') {
        const w = rb.web_app && typeof rb.web_app === 'object' && !Array.isArray(rb.web_app) ? rb.web_app : {};
        let app = cleanLine(w.app, 24).toLowerCase();
        if (!app && typeof w.url === 'string') {
          const m = /^\/mini-apps\/([a-z0-9_-]+)\.html(?:[?#].*)?$/i.exec(w.url.trim());
          if (m) app = m[1].toLowerCase();
        }
        if (!MINI_APPS.has(app)) {
          return { ok: false, status: 400, error: 'فقط مینی‌اپ‌های داخلی مجازند (poll، expense، calendar)' };
        }
        out.web_app = { app, url: '/mini-apps/' + app + '.html' };
      } else if (kind === 'copy_text') {
        const ct = rb.copy_text && typeof rb.copy_text === 'object' && !Array.isArray(rb.copy_text) ? rb.copy_text : {};
        const raw = ct.text === undefined || ct.text === null ? '' : String(ct.text);
        const val = cleanText(raw, 0);
        if (!val) return { ok: false, status: 400, error: 'متن کپی نمی‌تواند خالی باشد' };
        if (Buffer.byteLength(val, 'utf8') > LIMITS.inlineCopyTextBytesMax) {
          return { ok: false, status: 400, error: 'متن کپی حداکثر ' + LIMITS.inlineCopyTextBytesMax + ' بایت است' };
        }
        out.copy_text = { text: val };
      } else {
        if (typeof rb[kind] !== 'string') return { ok: false, status: 400, error: kind + ' باید رشته باشد' };
        const q = cleanLine(rb[kind], LIMITS.inlineInlineQueryMax * 2);
        if (q.length > LIMITS.inlineInlineQueryMax) {
          return { ok: false, status: 400, error: 'متن جست‌وجوی اینلاین حداکثر ' + LIMITS.inlineInlineQueryMax + ' کاراکتر است' };
        }
        out[kind] = q;
      }
      row.push(out);
      total++;
    }
    rows.push(row);
  }
  if (allowEmpty && !rows.length) return { ok: true, markup: { inline_keyboard: [] } };
  if (!rows.length || !total) return { ok: false, status: 400, error: 'صفحه‌کلید خالی است' };
  if (total > LIMITS.inlineButtonsMax) {
    return { ok: false, status: 400, error: 'حداکثر ' + LIMITS.inlineButtonsMax + ' دکمه در هر پیام مجاز است' };
  }
  const markup = { inline_keyboard: rows };
  if (Buffer.byteLength(JSON.stringify(markup), 'utf8') > LIMITS.inlineMarkupBytesMax) {
    return { ok: false, status: 400, error: 'حجم صفحه‌کلید از حد مجاز بیشتر است' };
  }
  return { ok: true, markup };
}

function validateMiniAppButton(rb) {
  const w = rb && typeof rb === 'object' && !Array.isArray(rb) ? rb : {};
  let app = cleanLine(w.app, 24).toLowerCase();
  if (!app && typeof w.url === 'string') {
    const m = /^\/mini-apps\/([a-z0-9_-]+)\.html(?:[?#].*)?$/i.exec(w.url.trim());
    if (m) app = m[1].toLowerCase();
  }
  if (!MINI_APPS.has(app)) return null;
  return { app, url: '/mini-apps/' + app + '.html' };
}

/**
 * Validate any Telegram-style reply markup supported by VortexGram:
 *   - InlineKeyboardMarkup  { inline_keyboard: [...] }
 *   - ReplyKeyboardMarkup   { keyboard: [...], resize_keyboard?, one_time_keyboard?,
 *                             is_persistent?, input_field_placeholder?, selective? }
 *   - ReplyKeyboardRemove   { remove_keyboard: true, selective? }
 *   - ForceReply            { force_reply: true, input_field_placeholder?, selective? }
 */
function validateReplyMarkup(input, { allowEmpty = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, status: 400, error: 'reply_markup نامعتبر است' };
  }
  if (Object.prototype.hasOwnProperty.call(input, 'inline_keyboard')) {
    const hasOther = ['keyboard', 'remove_keyboard', 'force_reply'].some((k) => input[k] !== undefined && input[k] !== null && input[k] !== false);
    if (hasOther) return { ok: false, status: 400, error: 'reply_markup نمی‌تواند چند نوع صفحه‌کلید را هم‌زمان داشته باشد' };
    return validateInlineReplyMarkup(input, { allowEmpty });
  }
  if (input.remove_keyboard === true) {
    const hasOther = input.keyboard !== undefined || input.force_reply !== undefined;
    if (hasOther) return { ok: false, status: 400, error: 'reply_markup نمی‌تواند چند نوع صفحه‌کلید را هم‌زمان داشته باشد' };
    const m = { remove_keyboard: true };
    if (input.selective === true) m.selective = true;
    return { ok: true, markup: m };
  }
  if (input.force_reply === true) {
    const hasOther = input.keyboard !== undefined || input.remove_keyboard !== undefined;
    if (hasOther) return { ok: false, status: 400, error: 'reply_markup نمی‌تواند چند نوع صفحه‌کلید را هم‌زمان داشته باشد' };
    const m = { force_reply: true };
    if (input.input_field_placeholder !== undefined && input.input_field_placeholder !== null) {
      const ph = cleanLine(stripMarkup(input.input_field_placeholder), 0);
      if (ph.length > LIMITS.replyPlaceholderMax) {
        return { ok: false, status: 400, error: 'متن راهنمای ورودی حداکثر ' + LIMITS.replyPlaceholderMax + ' کاراکتر است' };
      }
      if (ph) m.input_field_placeholder = ph;
    }
    if (input.selective === true) m.selective = true;
    return { ok: true, markup: m };
  }
  if (Array.isArray(input.keyboard)) {
    const rawRows = input.keyboard;
    if (!rawRows.length) return { ok: false, status: 400, error: 'صفحه‌کلید خالی است' };
    if (rawRows.length > LIMITS.replyRowsMax) {
      return { ok: false, status: 400, error: 'حداکثر ' + LIMITS.replyRowsMax + ' ردیف صفحه‌کلید مجاز است' };
    }
    const rows = [];
    let total = 0;
    for (const rawRow of rawRows) {
      if (!Array.isArray(rawRow)) return { ok: false, status: 400, error: 'هر ردیف صفحه‌کلید باید آرایه باشد' };
      if (!rawRow.length) continue;
      if (rawRow.length > LIMITS.replyButtonsPerRowMax) {
        return { ok: false, status: 400, error: 'حداکثر ' + LIMITS.replyButtonsPerRowMax + ' دکمه در هر ردیف مجاز است' };
      }
      const row = [];
      for (const rb of rawRow) {
        if (!rb || typeof rb !== 'object' || Array.isArray(rb)) {
          return { ok: false, status: 400, error: 'دکمهٔ صفحه‌کلید نامعتبر است' };
        }
        const text = cleanLine(stripMarkup(rb.text), 0);
        if (!text) return { ok: false, status: 400, error: 'متن دکمه الزامی است' };
        if (text.length > LIMITS.replyButtonTextMax) {
          return { ok: false, status: 400, error: 'متن دکمه حداکثر ' + LIMITS.replyButtonTextMax + ' کاراکتر است' };
        }
        const out = { text };
        const actions = [];
        if (rb.request_contact === true) actions.push('contact');
        if (rb.request_location === true) actions.push('location');
        if (rb.request_poll !== undefined && rb.request_poll !== null && rb.request_poll !== false) actions.push('poll');
        if (rb.web_app !== undefined && rb.web_app !== null) actions.push('web_app');
        if (actions.length > 1) {
          return { ok: false, status: 400, error: 'هر دکمه فقط یک نوع درخواست می‌تواند داشته باشد' };
        }
        if (actions.length === 1) {
          const kind = actions[0];
          if (kind === 'contact') out.request_contact = true;
          else if (kind === 'location') out.request_location = true;
          else if (kind === 'poll') {
            const rp = rb.request_poll;
            if (typeof rp !== 'object' || Array.isArray(rp)) return { ok: false, status: 400, error: 'request_poll باید شیء باشد' };
            const type = cleanLine(rp.type, 16).toLowerCase();
            if (type && type !== 'quiz' && type !== 'regular') {
              return { ok: false, status: 400, error: 'نوع request_poll باید quiz یا regular باشد' };
            }
            out.request_poll = { type: type || 'regular' };
          } else if (kind === 'web_app') {
            const app = validateMiniAppButton(rb.web_app);
            if (!app) return { ok: false, status: 400, error: 'فقط مینی‌اپ‌های داخلی مجازند (poll، expense، calendar)' };
            out.web_app = app;
          }
        }
        row.push(out);
        total++;
      }
      rows.push(row);
    }
    if (!rows.length || !total) return { ok: false, status: 400, error: 'صفحه‌کلید خالی است' };
    if (total > LIMITS.replyButtonsMax) {
      return { ok: false, status: 400, error: 'حداکثر ' + LIMITS.replyButtonsMax + ' دکمه در هر پیام مجاز است' };
    }
    const markup = { keyboard: rows };
    if (input.resize_keyboard === true) markup.resize_keyboard = true;
    if (input.one_time_keyboard === true) markup.one_time_keyboard = true;
    if (input.is_persistent === true) markup.is_persistent = true;
    if (input.selective === true) markup.selective = true;
    if (input.input_field_placeholder !== undefined && input.input_field_placeholder !== null) {
      const ph = cleanLine(stripMarkup(input.input_field_placeholder), 0);
      if (ph.length > LIMITS.replyPlaceholderMax) {
        return { ok: false, status: 400, error: 'متن راهنمای ورودی حداکثر ' + LIMITS.replyPlaceholderMax + ' کاراکتر است' };
      }
      if (ph) markup.input_field_placeholder = ph;
    }
    if (Buffer.byteLength(JSON.stringify(markup), 'utf8') > LIMITS.inlineMarkupBytesMax) {
      return { ok: false, status: 400, error: 'حجم صفحه‌کلید از حد مجاز بیشتر است' };
    }
    return { ok: true, markup };
  }
  return { ok: false, status: 400, error: 'نوع reply_markup پشتیبانی نمی‌شود (inline_keyboard، keyboard، remove_keyboard یا force_reply)' };
}

/**
 * Per-viewer projection of an inline keyboard: removes raw callback_data (the
 * client only knows "this is a callback button"; the server binds the payload
 * to message + bot when tapped) and keeps the other action payloads.
 */
function publicInlineMarkup(markup) {
  if (!markup || typeof markup !== 'object' || !Array.isArray(markup.inline_keyboard)) return null;
  const rows = [];
  for (const row of markup.inline_keyboard) {
    if (!Array.isArray(row)) continue;
    const outRow = [];
    for (const b of row) {
      if (!b || typeof b !== 'object') continue;
      const o = { text: String(b.text || '') };
      if (b.callback_data !== undefined) o.callback = true;
      else if (b.url !== undefined) o.url = b.url;
      else if (b.web_app && b.web_app.app) o.web_app = { app: b.web_app.app };
      else if (b.switch_inline_query !== undefined) o.switch_inline_query = b.switch_inline_query;
      else if (b.switch_inline_query_current_chat !== undefined) o.switch_inline_query_current_chat = b.switch_inline_query_current_chat;
      else if (b.copy_text && typeof b.copy_text.text === 'string') o.copy_text = { text: b.copy_text.text };
      else if (b.login_url && b.login_url.url) o.login_url = { url: b.login_url.url };
      else continue;
      outRow.push(o);
    }
    if (outRow.length) rows.push(outRow);
  }
  if (!rows.length) return null;
  return { inline_keyboard: rows };
}

/** Per-viewer projection for any supported reply markup. */
function publicReplyMarkup(markup) {
  if (!markup || typeof markup !== 'object' || Array.isArray(markup)) return null;
  if (Array.isArray(markup.inline_keyboard)) return publicInlineMarkup(markup);
  if (markup.remove_keyboard === true) return { remove_keyboard: true };
  if (markup.force_reply === true) {
    const out = { force_reply: true };
    if (markup.input_field_placeholder) out.input_field_placeholder = String(markup.input_field_placeholder);
    return out;
  }
  if (!Array.isArray(markup.keyboard)) return null;
  const rows = [];
  for (const row of markup.keyboard) {
    if (!Array.isArray(row)) continue;
    const outRow = [];
    for (const b of row) {
      if (!b || typeof b !== 'object') continue;
      const o = { text: String(b.text || '') };
      if (b.request_contact === true) o.request_contact = true;
      else if (b.request_location === true) o.request_location = true;
      else if (b.request_poll && typeof b.request_poll === 'object') o.request_poll = { type: b.request_poll.type === 'quiz' ? 'quiz' : 'regular' };
      else if (b.web_app && b.web_app.app && MINI_APPS.has(b.web_app.app)) o.web_app = { app: b.web_app.app };
      outRow.push(o);
    }
    if (outRow.length) rows.push(outRow);
  }
  if (!rows.length) return null;
  const out = { keyboard: rows };
  if (markup.resize_keyboard === true) out.resize_keyboard = true;
  if (markup.one_time_keyboard === true) out.one_time_keyboard = true;
  if (markup.is_persistent === true) out.is_persistent = true;
  if (markup.selective === true) out.selective = true;
  if (markup.input_field_placeholder) out.input_field_placeholder = String(markup.input_field_placeholder);
  return out;
}

/** Validate a setChatMenuButton payload; only bundled mini-apps are accepted. */
function validateMenuButton(input) {
  if (input === null || input === undefined) return { ok: true, menuButton: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, status: 400, error: 'menu_button نامعتبر است' };
  const type = cleanLine(input.type, 16).toLowerCase() || 'default';
  if (type === 'default') return { ok: true, menuButton: { type: 'default' } };
  if (type === 'commands') {
    const text = cleanLine(stripMarkup(input.text), LIMITS.menuButtonTextMax) || 'منو';
    return { ok: true, menuButton: { type: 'commands', text } };
  }
  if (type === 'web_app') {
    const text = cleanLine(stripMarkup(input.text), LIMITS.menuButtonTextMax) || 'باز کردن';
    const app = validateMiniAppButton(input.web_app);
    if (!app) return { ok: false, status: 400, error: 'فقط مینی‌اپ‌های داخلی مجازند (poll، expense، calendar)' };
    return { ok: true, menuButton: { type: 'web_app', text, web_app: { app: app.app, url: app.url } } };
  }
  return { ok: false, status: 400, error: 'نوع menu_button باید default، commands یا web_app باشد' };
}

/** Validate command settings for the creator page. Returns cleaned list. */
function validateCommands(list) {
  const out = [];
  const seen = new Set();
  for (const item of (Array.isArray(list) ? list : [])) {
    const rawName = (item && typeof item === 'object') ? (item.name || item.command) : item;
    const name = cleanLine(rawName, LIMITS.commandNameMax * 2).replace(/^\//, '').toLowerCase().slice(0, LIMITS.commandNameMax);
    if (!/^[a-z0-9_]{1,32}$/.test(name) || seen.has(name)) continue;
    seen.add(name);
    const desc = cardLine(item && item.description, LIMITS.commandDescMax);
    out.push({ name, description: desc || '' });
    if (out.length >= LIMITS.commandsMax) break;
  }
  return out;
}

/** Validate + sanitize user-submitted card form values against the card schema. */
function validateFormValues(form, input) {
  if (!form || !Array.isArray(form.fields)) return { ok: false, status: 404, error: 'فرم یافت نشد' };
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const out = {};
  for (const field of form.fields) {
    if (!field || !field.name) continue;
    const raw = src[field.name];
    const empty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
    if (empty) {
      if (field.required) return { ok: false, status: 400, error: 'فیلد «' + field.label + '» الزامی است' };
      continue;
    }
    if (field.type === 'number') {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) return { ok: false, status: 400, error: 'مقدار «' + field.label + '» باید عدد باشد' };
      out[field.name] = n;
    } else if (field.type === 'select') {
      const v = cardLine(raw, LIMITS.cardFormValueMax);
      if (!Array.isArray(field.options) || !field.options.includes(v)) {
        return { ok: false, status: 400, error: 'انتخاب «' + field.label + '» نامعتبر است' };
      }
      out[field.name] = v;
    } else if (field.type === 'email') {
      const v = cardLine(raw, 254);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return { ok: false, status: 400, error: 'ایمیل «' + field.label + '» نامعتبر است' };
      out[field.name] = v;
    } else {
      const v = cardText(raw, LIMITS.cardFormValueMax);
      if (field.required && !v) return { ok: false, status: 400, error: 'فیلد «' + field.label + '» الزامی است' };
      if (v) out[field.name] = v;
    }
  }
  return { ok: true, values: out };
}

/** Sanitize structured data posted by a sandboxed mini-app. */
function sanitizeWebappData(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'داده نامعتبر است' };
  const out = {};
  let count = 0;
  const cleanValue = (v, depth) => {
    if (v === null) return null;
    if (typeof v === 'string') return cardText(v, LIMITS.cardFormValueMax);
    if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
    if (typeof v === 'boolean') return v;
    if (depth <= 0) return undefined;
    if (Array.isArray(v)) {
      const arr = [];
      for (const item of v.slice(0, 50)) {
        const c = cleanValue(item, depth - 1);
        if (c !== undefined) arr.push(c);
      }
      return arr;
    }
    if (typeof v === 'object') {
      const obj = {};
      for (const rawKey of Object.keys(v).slice(0, 20)) {
        const key = String(rawKey).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40);
        if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        const c = cleanValue(v[rawKey], depth - 1);
        if (c !== undefined) obj[key] = c;
      }
      return obj;
    }
    return undefined;
  };
  for (const rawKey of Object.keys(input).slice(0, 40)) {
    const key = String(rawKey).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40);
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const c = cleanValue(input[rawKey], 2);
    if (c !== undefined) { out[key] = c; count++; }
  }
  if (!count) return { ok: false, error: 'داده خالی است' };
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > LIMITS.cardBytesMax) return { ok: false, error: 'حجم داده از حد مجاز بیشتر است' };
  return { ok: true, data: out };
}

// ---------------------------------------------------------------------------
// Idempotency store
// ---------------------------------------------------------------------------
/**
 * In-memory, bounded, 24h TTL. Keyed per bot so identical keys from different
 * bots never collide. A Map with insertion-order eviction is enough here: the
 * ceiling is (bots × outstanding keys) and n8n retries a handful of times.
 */
function createIdempotencyStore({ ttl = LIMITS.idempotencyTtl, max = 5000 } = {}) {
  const map = new Map();
  function prune(now) {
    for (const [k, v] of map) if (v.expiresAt <= now) map.delete(k);
    if (map.size > max) {
      const excess = map.size - max;
      let i = 0;
      for (const k of map.keys()) { if (i++ >= excess) break; map.delete(k); }
    }
  }
  return {
    get(bot, key) {
      if (!key) return null;
      const now = Date.now();
      prune(now);
      const rec = map.get(bot + ' ' + key);
      if (!rec) return null;
      return rec.result; // { messageId, ... }
    },
    set(bot, key, result) {
      if (!key) return;
      const now = Date.now();
      prune(now);
      map.set(bot + ' ' + key, { result, expiresAt: now + ttl });
    },
    size() { return map.size; },
  };
}

// ---------------------------------------------------------------------------
// Structured source + AI label attachment (applied to a message object)
// ---------------------------------------------------------------------------
// Both live as STRUCTURED FIELDS on the message, never interpolated into
// `content`, so the client can render a link/label distinctly and so a moderator
// can tell machine-generated text from a human's.
function attachProvenance(msg, post) {
  if (!msg) return msg;
  if (post.source) {
    msg.source = {
      url: post.source.url,
      site: post.source.site || null,
      title: post.source.title || null,
      provider: post.source.provider || null,
    };
  }
  if (post.aiGenerated) {
    msg.ai = { generated: true, label: AI_LABEL };
  }
  // Channel posts carry an aggregate, identity-free view counter.
  if (post.countViews) msg.views = 0;
  return msg;
}

module.exports = {
  LIMITS,
  AI_LABEL,
  POLL_KINDS,
  MINI_APPS,
  CARD_BUTTON_TYPES,
  CARD_FORM_TYPES,
  validateCard,
  validateReplyMarkup,
  publicInlineMarkup,
  publicReplyMarkup,
  validateMenuButton,
  validateCommands,
  validateFormValues,
  sanitizeWebappData,
  stripMarkup,
  cardText,
  cardLine,
  generateKey,
  hashKey,
  parseKey,
  safeEqualHex,
  publicKeyRecord,
  cleanText,
  cleanLine,
  safePublicUrl,
  hostOf,
  ingestRemoteImage,
  validatePost,
  createIdempotencyStore,
  attachProvenance,
  loadPepper,
  _setPepper,
  resolvePepperPath,
  sniffImage,
};