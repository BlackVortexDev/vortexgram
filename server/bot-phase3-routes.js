// VORTEXGRAM — bot platform Phase 3 (Stage 20): Telegram-compatible formatting
// side-data, media/albums/polls/location/contact, forward/copy/pin/getFile,
// inline mode answerInlineQuery + /api/inline-query, webhook management, and
// the universal Bot API facade `/bot<TOKEN>/METHOD`.
//
// Security model
// --------------
// * Every `/api/bot/*` route stays behind `botAuth` (Bearer vxk_…). Only the
//   Bot API facade and `/file/bot<TOKEN>/…` read the token from the path; the
//   token is verified with the same HMAC key check and is never logged.
// * Remote media is fetched only through server/link-fetch.js (DNS-pinned,
//   private destinations refused, redirects re-validated), sniffed by magic
//   bytes, size-capped and re-hosted under /uploads (never hotlinked).
// * Inline queries are bound to (user, bot, room) and expire; answerInlineQuery
//   can only answer queries owned by the calling bot, validates every result
//   (text via server/bot-format.js, reply_markup via bots.validateReplyMarkup),
//   and choosing a result re-checks room access + bot membership.
// * The facade normalizes requests to the existing native handlers via a
//   loopback call to 127.0.0.1, enforces Telegram-style rate limits (30/s per
//   bot globally + 1/s per chat for sends) and wraps responses in
//   `{ ok:true, result }` / `{ ok:false, error_code, description }`.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { TextDecoder } = require('util');
const botFormat = require('./bot-format');
const { fetchPublicUrl } = require('./link-fetch');

const INLINE_PENDING_TTL_MS = 15 * 1000;
const INLINE_RESULTS_TTL_MS = 5 * 60 * 1000;
const INLINE_MAX_RECORDS = 2000;
const INLINE_MAX_QUERY_LEN = 256;
const ANSWER_INLINE_MAX_RESULTS = 50;
const CAPTION_MAX = botFormat.MAX_CAPTION;
const TEXT_MAX = botFormat.MAX_TEXT;

const FACADE_GLOBAL_LIMIT = 30;
const FACADE_GLOBAL_WINDOW_MS = 1000;
const FACADE_CHAT_MIN_INTERVAL_MS = 1000;

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/* ------------------------------------------------------------------ */
/* Rate limiter (exported for unit tests)                             */
/* ------------------------------------------------------------------ */

function createBotRateLimiter({
  globalLimit = FACADE_GLOBAL_LIMIT,
  windowMs = FACADE_GLOBAL_WINDOW_MS,
  chatIntervalMs = FACADE_CHAT_MIN_INTERVAL_MS,
  now = () => Date.now(),
} = {}) {
  const globalHits = new Map(); // bot -> number[]
  const chatLast = new Map(); // bot + '|' + chat -> ms
  return {
    checkGlobal(bot, at) {
      const t = at === undefined ? now() : at;
      const arr = (globalHits.get(bot) || []).filter((x) => t - x < windowMs);
      if (arr.length >= globalLimit) {
        globalHits.set(bot, arr);
        const retryMs = Math.max(1, (arr[0] + windowMs) - t);
        return { ok: false, retryAfter: Math.max(1, Math.ceil(retryMs / 1000)) };
      }
      arr.push(t);
      globalHits.set(bot, arr);
      return { ok: true };
    },
    checkChat(bot, chatKey, at) {
      const t = at === undefined ? now() : at;
      const key = bot + '|' + String(chatKey || '_');
      const last = chatLast.get(key);
      if (last !== undefined && t - last < chatIntervalMs) {
        return { ok: false, retryAfter: Math.max(1, Math.ceil((chatIntervalMs - (t - last)) / 1000)) };
      }
      chatLast.set(key, t);
      return { ok: true };
    },
    reset() { globalHits.clear(); chatLast.clear(); },
  };
}

/* ------------------------------------------------------------------ */
/* Media helpers                                                       */
/* ------------------------------------------------------------------ */

const EXT_BY_MIME = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/ogg': '.ogv',
  'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/ogg': '.ogg', 'audio/webm': '.weba',
  'audio/mp4': '.m4a', 'audio/aac': '.aac',
  'application/pdf': '.pdf', 'application/zip': '.zip', 'text/plain': '.txt',
};

const MB = 1024 * 1024;
/* Stage 21 item 8: multipart/form-data uploads. Files parsed into memory by
   multer are handed to the native media handlers through short-lived,
   bot-bound tokens (never through a user-controlled path or filename). */
const UPLOAD_REF_PREFIX = 'vxupload:';
const PENDING_UPLOAD_TTL_MS = 60 * 1000;
const FACADE_UPLOAD_MAX_BYTES = 20 * MB; // largest media spec (video/document/animation)
const FACADE_UPLOAD_MAX_TOTAL_BYTES = 40 * MB;
const FACADE_UPLOAD_MAX_FILES = 12;
const facadeUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: FACADE_UPLOAD_MAX_BYTES,
    files: FACADE_UPLOAD_MAX_FILES,
    fields: 30,
    fieldSize: 256 * 1024,
    parts: 50,
  },
});
const PENDING_UPLOADS = new Map(); // token -> { bot, buffer, size, mimetype, originalname, at }

function purgePendingUploads() {
  const cutoff = Date.now() - PENDING_UPLOAD_TTL_MS;
  for (const [token, rec] of PENDING_UPLOADS) {
    if (!rec || rec.at < cutoff) PENDING_UPLOADS.delete(token);
  }
}

function registerPendingUpload(file, botUsername) {
  purgePendingUploads();
  const token = crypto.randomBytes(16).toString('hex');
  const rawName = String((file && file.originalname) || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 160);
  let originalname = rawName;
  try {
    const utf8 = Buffer.from(rawName, 'latin1').toString('utf8');
    if (utf8 && !utf8.includes('\uFFFD')) originalname = utf8;
  } catch (e) { /* keep raw */ }
  PENDING_UPLOADS.set(token, {
    bot: botUsername,
    buffer: file.buffer,
    size: file.size,
    mimetype: String((file && file.mimetype) || '').slice(0, 80),
    originalname,
    at: Date.now(),
  });
  return UPLOAD_REF_PREFIX + token;
}

function takePendingUpload(token, botUsername) {
  const rec = PENDING_UPLOADS.get(token);
  if (!rec) return null;
  if (rec.bot !== botUsername) return null;
  PENDING_UPLOADS.delete(token);
  if (rec.at < Date.now() - PENDING_UPLOAD_TTL_MS) return null;
  return rec;
}

function discardPendingUploads(tokens) {
  for (const t of tokens || []) {
    const token = String(t || '').startsWith(UPLOAD_REF_PREFIX) ? String(t).slice(UPLOAD_REF_PREFIX.length) : String(t || '');
    PENDING_UPLOADS.delete(token);
  }
}

const facadeUploadAny = facadeUpload.any();

function runMultipartParse(req, res) {
  return new Promise((resolve) => {
    facadeUploadAny(req, res, (err) => {
      if (err) {
        const tooBig = err && (err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FILE_COUNT'
          || err.code === 'LIMIT_PART_COUNT' || err.code === 'LIMIT_FIELD_VALUE');
        const status = tooBig ? 413 : 400;
        resolve({
          ok: false, status,
          body: {
            ok: false, error_code: status,
            description: tooBig
              ? 'Request Entity Too Large: uploaded file exceeds the allowed size'
              : 'Bad Request: invalid multipart form data',
          },
        });
        return;
      }
      let total = 0;
      for (const f of (Array.isArray(req.files) ? req.files : [])) total += Number(f.size) || 0;
      if (total > FACADE_UPLOAD_MAX_TOTAL_BYTES) {
        resolve({
          ok: false, status: 413,
          body: { ok: false, error_code: 413, description: 'Request Entity Too Large: total upload exceeds the allowed size' },
        });
        return;
      }
      resolve({ ok: true });
    });
  });
}

const facadeUrlencoded = require('express').urlencoded({ extended: true, limit: '1mb' });

function runUrlencodedParse(req, res) {
  return new Promise((resolve) => {
    facadeUrlencoded(req, res, (err) => {
      if (err) {
        resolve({
          ok: false, status: 400,
          body: { ok: false, error_code: 400, description: 'Bad Request: invalid form body' },
        });
        return;
      }
      resolve({ ok: true });
    });
  });
}

function applyMultipartUploads(method, payload, files, botUsername) {
  purgePendingUploads();
  const fileMap = new Map();
  for (const f of (Array.isArray(files) ? files : [])) {
    if (!f || !f.fieldname) continue;
    if (!fileMap.has(f.fieldname)) fileMap.set(f.fieldname, f);
  }
  const tokens = [];
  function useFile(f) {
    if (!f || !Buffer.isBuffer(f.buffer) || !f.size) return { error: 'فایل آپلودی خالی است' };
    if (f.size > FACADE_UPLOAD_MAX_BYTES) return { error: 'حجم فایل از حد مجاز بیشتر است' };
    const ref = registerPendingUpload(f, botUsername);
    tokens.push(ref);
    return { ref };
  }
  function resolveAttach(value, label) {
    const name = String(value || '').slice('attach://'.length).trim();
    const f = fileMap.get(name);
    if (!f) return { error: 'Bad Request: file not found for ' + label + ' (attach://' + name + ')' };
    return useFile(f);
  }
  if (MEDIA_FACADE_METHODS.has(method)) {
    const spec = MEDIA_SPECS[methodToMediaSpecKey(method)];
    if (!spec) return { ok: true, tokens };
    const param = spec.param;
    const current = payload[param];
    if (typeof current === 'string' && current.trim().startsWith('attach://')) {
      const r = resolveAttach(current.trim(), param);
      if (r.error) { discardPendingUploads(tokens); return { ok: false, error: r.error }; }
      payload[param] = r.ref;
      return { ok: true, tokens };
    }
    let chosen = fileMap.get(param) || null;
    if (!chosen) {
      const inlineSource = (typeof current === 'string' && current.trim())
        || (current && typeof current === 'object' && pickSource(current));
      if (!inlineSource && fileMap.size === 1) chosen = fileMap.values().next().value;
    }
    if (chosen) {
      const r = useFile(chosen);
      if (r.error) { discardPendingUploads(tokens); return { ok: false, error: r.error }; }
      payload[param] = r.ref;
    }
    return { ok: true, tokens };
  }
  if (method === 'sendMediaGroup') {
    const media = payload.media !== undefined ? payload.media : payload.album;
    if (!Array.isArray(media)) return { ok: true, tokens };
    const out = [];
    for (let i = 0; i < media.length; i++) {
      const item = media[i];
      if (item && typeof item === 'object') {
        const rawMedia = item.media;
        const mediaStr = typeof rawMedia === 'string' ? rawMedia.trim()
          : (rawMedia && typeof rawMedia === 'object' ? pickSource(rawMedia) : '');
        if (mediaStr.startsWith('attach://')) {
          const r = resolveAttach(mediaStr, 'media ' + (i + 1));
          if (r.error) { discardPendingUploads(tokens); return { ok: false, error: r.error }; }
          out.push({ ...item, media: r.ref });
          continue;
        }
      }
      out.push(item);
    }
    payload.media = out;
    return { ok: true, tokens };
  }
  return { ok: true, tokens };
}

const MEDIA_FACADE_METHODS = new Set([
  'sendPhoto', 'sendVideo', 'sendAudio', 'sendVoice', 'sendAnimation', 'sendDocument',
]);

function methodToMediaSpecKey(method) {
  const map = {
    sendPhoto: 'photo', sendVideo: 'video', sendAudio: 'audio',
    sendVoice: 'voice', sendAnimation: 'animation', sendDocument: 'document',
  };
  return map[method] || '';
}

const MEDIA_SPECS = {
  photo: { kind: 'image', param: 'photo', maxBytes: 5 * MB, families: ['png', 'jpeg', 'webp'] },
  video: { kind: 'video', param: 'video', maxBytes: 20 * MB, families: ['ftyp', 'webm', 'ogg'] },
  audio: { kind: 'audio', param: 'audio', maxBytes: 10 * MB, families: ['mp3', 'wav', 'ogg', 'ftyp'] },
  voice: { kind: 'voice', param: 'voice', maxBytes: 10 * MB, families: ['ogg', 'mp3', 'wav', 'ftyp'] },
  animation: { kind: 'gif', param: 'animation', maxBytes: 20 * MB, families: ['gif', 'ftyp', 'webm'] },
  document: { kind: 'file', param: 'document', maxBytes: 20 * MB, families: ['png', 'jpeg', 'webp', 'gif', 'ftyp', 'webm', 'ogg', 'mp3', 'wav', 'pdf', 'zip', 'txt'] },
};
const ALBUM_ITEM_SPECS = {
  photo: { families: ['png', 'jpeg', 'webp'], maxBytes: 8 * MB },
  video: { families: ['ftyp', 'webm', 'ogg'], maxBytes: 16 * MB },
};

function isPlainText(buf) {
  if (!buf || !buf.length) return false;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0) return false;
    if (b < 9 || (b > 13 && b < 32)) return false;
  }
  try { UTF8.decode(buf); return true; } catch (e) { return false; }
}

function sniffBytes(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return { family: 'png', mime: 'image/png', ext: '.png' };
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return { family: 'jpeg', mime: 'image/jpeg', ext: '.jpg' };
  const head6 = buf.slice(0, 6).toString('latin1');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return { family: 'gif', mime: 'image/gif', ext: '.gif' };
  if (buf.length >= 12) {
    const head4 = buf.slice(0, 4).toString('latin1');
    const tail4 = buf.slice(8, 12).toString('latin1');
    if (head4 === 'RIFF' && tail4 === 'WEBP') return { family: 'webp', mime: 'image/webp', ext: '.webp' };
    if (head4 === 'RIFF' && tail4 === 'WAVE') return { family: 'wav', mime: 'audio/wav', ext: '.wav' };
    if (buf.slice(4, 8).toString('latin1') === 'ftyp') return { family: 'ftyp', mime: 'video/mp4', ext: '.mp4' };
  }
  if (buf.length >= 4 && buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3) {
    return { family: 'webm', mime: 'video/webm', ext: '.webm' };
  }
  if (buf.slice(0, 4).toString('latin1') === 'OggS') return { family: 'ogg', mime: 'audio/ogg', ext: '.ogg' };
  if (buf.slice(0, 3).toString('latin1') === 'ID3' || (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0)) {
    return { family: 'mp3', mime: 'audio/mpeg', ext: '.mp3' };
  }
  if (buf.length >= 5 && buf.slice(0, 5).toString('latin1') === '%PDF-') return { family: 'pdf', mime: 'application/pdf', ext: '.pdf' };
  if (buf[0] === 0x50 && buf[1] === 0x4B && buf[2] === 0x03 && buf[3] === 0x04) return { family: 'zip', mime: 'application/zip', ext: '.zip' };
  if (isPlainText(buf)) return { family: 'txt', mime: 'text/plain', ext: '.txt' };
  return null;
}

function resolveSniffed(sniffed, kind) {
  if (!sniffed) return null;
  if (sniffed.family === 'ftyp') {
    if (kind === 'audio' || kind === 'voice') return { family: 'ftyp', mime: 'audio/mp4', ext: '.m4a' };
    return { family: 'ftyp', mime: 'video/mp4', ext: '.mp4' };
  }
  if (sniffed.family === 'ogg' && kind === 'video') return { family: 'ogg', mime: 'video/ogg', ext: '.ogv' };
  return sniffed;
}

function decodeDataUrl(src, maxBytes) {
  const m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;[a-z0-9=._-]+)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(src || ''));
  if (!m) return { error: 'data URL نامعتبر است (قالب data:<mime>;base64,...)' };
  let buf;
  try { buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64'); } catch (e) { buf = Buffer.alloc(0); }
  if (!buf || !buf.length) return { error: 'دادهٔ base64 خالی یا نامعتبر است' };
  if (buf.length > maxBytes) return { error: 'حجم فایل از حد مجاز بیشتر است' };
  return { buf };
}

function pickSource(raw) {
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw)) {
    for (let i = raw.length - 1; i >= 0; i--) {
      const s = pickSource(raw[i]);
      if (s) return s;
    }
    return '';
  }
  if (raw && typeof raw === 'object') {
    return pickSource(raw.url !== undefined ? raw.url : (raw.src !== undefined ? raw.src : (raw.media !== undefined ? raw.media : '')));
  }
  return '';
}

function parseJsonIfString(v) {
  if (typeof v !== 'string') return { ok: true, value: v };
  const s = v.trim();
  if (!s) return { ok: true, value: null };
  try { return { ok: true, value: JSON.parse(s) }; } catch (e) { return { ok: false, error: 'JSON نامعتبر است' }; }
}

function telegramMessageIdOf(str) {
  const s = String(str || '');
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Number(s);
  const h = crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);
  return parseInt(h, 16) % 2147483647 || 1;
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

function registerBotPhase3Routes(app, deps) {
  const {
    bots, getDb, saveDB, broadcast, notifyUser, auth, botAuth, authRateOk,
    canAccess, findGroup, memberOf, isGroupAdmin,
    enqueueBotUpdate, botUpdateQueue, historyLimit,
    botProfileOf, botApiKeys,
    uploadDir, durableUpload,
  } = deps;

  const L = bots.LIMITS;

  /* -------------------- shared helpers -------------------- */

  function nextBotMsgId() {
    const db = getDb();
    db.botMsgSeq = (Number(db.botMsgSeq) || 0) + 1;
    return db.botMsgSeq;
  }

  function resolveTarget(rawRoomId, rawChatId, botUsername) {
    const db = getDb();
    let pick = String((rawRoomId !== undefined && rawRoomId !== null && rawRoomId !== ''
      ? rawRoomId : (rawChatId !== undefined && rawChatId !== null ? rawChatId : ''))).trim().slice(0, 100);
    if (!pick) return { ok: false, status: 400, error: 'roomId یا chatId الزامی است' };
    if (/^-?\d+$/.test(pick)) {
      const u = db.users.find((x) => Number(x.uid) === Number(pick));
      if (!u || u.isBot) return { ok: false, status: 400, error: 'شناسهٔ گفتگو نامعتبر است' };
      pick = u.username;
    }
    if (pick.startsWith('@')) pick = pick.slice(1);
    let roomId = pick;
    if (!roomId.startsWith('dm:') && !roomId.startsWith('group:')) {
      const other = db.users.find((u) => u.username === pick);
      if (!other || other.isBot) return { ok: false, status: 400, error: 'شناسهٔ گفتگو نامعتبر است' };
      roomId = 'dm:' + [botUsername, other.username].sort().join('|');
    }
    if (roomId.startsWith('dm:')) {
      const parts = roomId.slice(3).split('|');
      if (parts.length !== 2 || !parts.includes(botUsername)) {
        return { ok: false, status: 403, error: 'این گفتگوی خصوصی متعلق به این ربات نیست' };
      }
      const otherName = parts.find((p) => p !== botUsername);
      const other = db.users.find((u) => u.username === otherName);
      const bot = db.users.find((u) => u.username === botUsername);
      if (!other || other.isBot) return { ok: false, status: 404, error: 'کاربر یافت نشد' };
      if (other.banned || (other.blocked || []).includes(botUsername) || (bot && (bot.blocked || []).includes(otherName))) {
        return { ok: false, status: 403, error: 'ارسال به این کاربر مجاز نیست' };
      }
      if (typeof canAccess === 'function' && !canAccess(roomId, botUsername)) {
        return { ok: false, status: 403, error: 'ارسال به این کاربر مجاز نیست' };
      }
      return { ok: true, roomId };
    }
    const g = findGroup(roomId.slice(6));
    if (!g) return { ok: false, status: 404, error: 'گروه یا کانال یافت نشد' };
    if (!memberOf(g, botUsername) && g.owner !== botUsername) {
      return { ok: false, status: 403, error: 'ربات عضو این گفتگو نیست' };
    }
    if ((g.type || 'group') === 'channel' && g.owner !== botUsername && !isGroupAdmin(g, botUsername)) {
      return { ok: false, status: 403, error: 'ربات مدیر این کانال نیست' };
    }
    return { ok: true, roomId };
  }

  function botInRoom(roomId, botUsername) {
    const db = getDb();
    const bot = db.users.find((u) => u.username === botUsername);
    if (!bot || !bot.isBot || bot.banned) return false;
    if (roomId.startsWith('dm:')) {
      const parts = roomId.slice(3).split('|');
      return parts.length === 2 && parts.includes(botUsername);
    }
    if (roomId.startsWith('group:')) {
      const g = findGroup(roomId.slice(6));
      if (!g) return false;
      if (!memberOf(g, botUsername) && g.owner !== botUsername) return false;
      if ((g.type || 'group') === 'channel' && g.owner !== botUsername && !isGroupAdmin(g, botUsername)) return false;
      return true;
    }
    return false;
  }

  function readPlain(raw, max, label, { allowEmpty = false, multiline = true } = {}) {
    if (typeof raw !== 'string') return { error: label + ' باید رشته باشد' };
    const normalized = raw.replace(/\r\n?/g, '\n');
    if (normalized.length > max) return { error: label + ' حداکثر ' + max + ' کاراکتر است' };
    const text = multiline ? bots.cleanText(normalized, max) : bots.cleanLine(normalized, max);
    if (!text && !allowEmpty) return { error: label + ' نمی‌تواند خالی باشد' };
    return { text };
  }

  /** Parse formatted text/caption (`parse_mode` HTML | MarkdownV2 | Markdown). */
  function readFormatted(raw, max, label, rawMode, { allowEmpty = false } = {}) {
    if (raw === undefined || raw === null) {
      if (allowEmpty) return { text: '', entities: [] };
      return { error: label + ' الزامی است' };
    }
    if (typeof raw !== 'string') return { error: label + ' باید رشته باشد' };
    const mode = botFormat.normalizeParseMode(rawMode);
    if (mode === null) return { error: 'parse_mode باید HTML، MarkdownV2 یا Markdown باشد' };
    if (!mode) {
      const tv = readPlain(raw, max, label, { allowEmpty });
      if (tv.error) return tv;
      return { text: tv.text, entities: [] };
    }
    const parsed = botFormat.parseFormatting(raw, mode, max);
    if (!parsed.ok) return { error: parsed.error };
    if (!parsed.text.trim()) {
      if (allowEmpty) return { text: '', entities: [] };
      return { error: label + ' نمی‌تواند خالی باشد' };
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(parsed.text)) {
      return { error: label + ' شامل نویسه‌های کنترلی غیرمجاز است' };
    }
    return { text: parsed.text, entities: parsed.entities };
  }

  function parseMarkupInput(raw, { allowEmpty = false, inlineOnly = false } = {}) {
    let value = raw;
    if (typeof value === 'string') {
      const pj = parseJsonIfString(value);
      if (!pj.ok) return { ok: false, status: 400, error: 'reply_markup باید JSON معتبر باشد' };
      value = pj.value;
    }
    if (value === null || value === undefined) {
      if (allowEmpty) return { ok: true, markup: null };
      return { ok: false, status: 400, error: 'reply_markup نامعتبر است' };
    }
    const v = bots.validateReplyMarkup(value, { allowEmpty });
    if (!v.ok) return { ok: false, status: v.status || 400, error: v.error || 'reply_markup نامعتبر است' };
    let mk = v.markup || null;
    if (inlineOnly && mk && !Array.isArray(mk.inline_keyboard)) {
      return { ok: false, status: 400, error: 'برای نتایج inline فقط inline_keyboard مجاز است' };
    }
    if (mk && Array.isArray(mk.inline_keyboard) && mk.inline_keyboard.length === 0) mk = null;
    return { ok: true, markup: mk };
  }

  function pushBotMessage(roomId, bot, fields) {
    const db = getDb();
    const now = fields && fields.time ? fields.time : Date.now();
    const msg = {
      id: crypto.randomUUID(),
      roomId,
      from: bot.username,
      fromName: bot.displayName,
      fromAvatar: bot.avatar || null,
      fromPremium: false,
      fromBot: true,
      kind: fields.kind || 'text',
      content: fields.content || '',
      reactions: {},
      silent: !!fields.silent,
      time: now,
      botMsgId: nextBotMsgId(),
    };
    const keys = ['url', 'src', 'mime', 'name', 'size', 'duration', 'wave', 'album', 'sizes', 'poll', 'geo', 'contact', 'entities', 'replyMarkup', 'fwdFrom', 'captionAbove', 'spoiler', 'card'];
    for (const k of keys) if (fields[k] !== undefined && fields[k] !== null) msg[k] = fields[k];
    if (!db.messages[roomId]) db.messages[roomId] = [];
    db.messages[roomId].push(msg);
    const cap = historyLimit || 500;
    if (db.messages[roomId].length > cap) db.messages[roomId].splice(0, db.messages[roomId].length - cap);
    return msg;
  }

  function commitMessage(roomId, bot, fields) {
    const msg = pushBotMessage(roomId, bot, fields);
    saveDB();
    broadcast({ type: 'message', message: msg });
    return msg;
  }

  /* -------------------- bot file registry (getFile) -------------------- */

  function botFiles() {
    const db = getDb();
    if (!db.botFiles || typeof db.botFiles !== 'object' || Array.isArray(db.botFiles)) db.botFiles = {};
    return db.botFiles;
  }

  function registerBotFile(botUsername, { url, filename, name, size, mime }) {
    if (!url) return null;
    let fileId;
    do { fileId = 'f_' + crypto.randomBytes(10).toString('hex'); } while (botFiles()[fileId]);
    let fname = filename || '';
    if (!fname) {
      const m = /\/uploads\/([A-Za-z0-9._-]+)$/.exec(String(url));
      fname = m ? m[1] : '';
    }
    const rec = {
      bot: botUsername, url, filename: fname || null, name: name || null,
      size: size || 0, mime: mime || 'application/octet-stream', at: Date.now(),
    };
    const all = botFiles();
    all[fileId] = rec;
    const keys = Object.keys(all);
    if (keys.length > 4000) {
      keys.sort((a, b) => (all[a].at || 0) - (all[b].at || 0));
      for (const k of keys.slice(0, keys.length - 4000)) delete all[k];
    }
    return fileId;
  }

  /* -------------------- media ingest -------------------- */

  async function fetchRemoteBuffer(rawUrl, maxBytes) {
    const parsed = bots.safePublicUrl(String(rawUrl), { maxLen: bots.LIMITS.sourceUrlMax });
    if (!parsed || parsed.error) return { error: 'نشانی رسانه نامعتبر است: ' + ((parsed && parsed.error) || '') };
    let res;
    try {
      res = await fetchPublicUrl(parsed.toString(), { maxRedirects: 2, timeoutMs: 8000 });
    } catch (e) {
      return { error: 'دریافت رسانه ناموفق بود: ' + String((e && e.message) || e).slice(0, 80) };
    }
    if (!res || res.statusCode < 200 || res.statusCode >= 300) {
      try { if (res && res.resume) res.resume(); } catch (e) {}
      return { error: 'دریافت رسانه ناموفق بود (کد ' + ((res && res.statusCode) || '؟') + ')' };
    }
    const finalParsed = bots.safePublicUrl(res.finalUrl || parsed.toString(), { maxLen: bots.LIMITS.sourceUrlMax });
    if (!finalParsed || finalParsed.error) {
      try { res.destroy(); } catch (e) {}
      return { error: 'مقصد رسانه نامعتبر است' };
    }
    const chunks = [];
    let total = 0;
    try {
      for await (const chunk of res) {
        total += chunk.length;
        if (total > maxBytes) {
          try { res.destroy(); } catch (e) {}
          return { error: 'حجم رسانه از حد مجاز بیشتر است' };
        }
        chunks.push(chunk);
      }
    } catch (e) {
      return { error: 'دریافت رسانه ناتمام ماند' };
    }
    if (!chunks.length) return { error: 'رسانه خالی است' };
    return { buf: Buffer.concat(chunks) };
  }

  async function ingestMediaSource(src, kind, spec, botUsername) {
    const raw = String(src || '').trim();
    if (!raw) return { error: 'نشانی رسانه الزامی است' };
    let buf;
    if (raw.startsWith(UPLOAD_REF_PREFIX)) {
      const rec = takePendingUpload(raw.slice(UPLOAD_REF_PREFIX.length), botUsername || '');
      if (!rec) return { error: 'فایل آپلودی یافت نشد یا منقضی شده است' };
      if (!rec.buffer || !rec.buffer.length) return { error: 'رسانه خالی است' };
      if (rec.buffer.length > spec.maxBytes) return { error: 'حجم فایل از حد مجاز بیشتر است' };
      buf = rec.buffer;
    } else {
      if (raw.length > L.sourceUrlMax * 8) return { error: 'نشانی رسانه بیش از حد طولانی است' };
      if (/^data:/i.test(raw)) {
        const d = decodeDataUrl(raw, spec.maxBytes);
        if (d.error) return d;
        buf = d.buf;
      } else if (/^https?:\/\//i.test(raw)) {
        const r = await fetchRemoteBuffer(raw, spec.maxBytes);
        if (r.error) return r;
        buf = r.buf;
      } else {
        return { error: 'نشانی رسانه باید http(s)، data: یا آپلود multipart باشد' };
      }
    }
    const sniffed = sniffBytes(buf);
    if (!sniffed) return { error: 'نوع فایل رسانه قابل تشخیص نیست یا مجاز نیست' };
    const resolved = resolveSniffed(sniffed, kind);
    if (!resolved || !spec.families.includes(resolved.family)) {
      return { error: 'فرمت رسانه برای این نوع مجاز نیست' };
    }
    const mime = resolved.mime;
    const ext = EXT_BY_MIME[mime] || resolved.ext;
    const filename = 'bot-' + Date.now() + '-' + crypto.randomBytes(12).toString('hex') + ext;
    const filePath = path.join(uploadDir, filename);
    fs.writeFileSync(filePath, buf);
    let url = '/uploads/' + filename;
    if (typeof durableUpload === 'function') {
      try {
        const du = await durableUpload(filePath, filename, mime);
        if (du) url = du;
      } catch (e) { /* keep local url */ }
    }
    return { url, filename, size: buf.length, mime, ext };
  }

  function parseCaption(body) {
    const raw = body.caption;
    if (raw === undefined || raw === null || raw === '') return { text: '', entities: [] };
    const mode = body.parse_mode !== undefined ? body.parse_mode : body.parseMode;
    return readFormatted(raw, CAPTION_MAX, 'کپشن', mode, { allowEmpty: true });
  }

  function captionFields(parsed) {
    const out = { content: parsed.text || '' };
    if (parsed.entities && parsed.entities.length) out.entities = parsed.entities;
    return out;
  }

  function mediaResponse(res, msg, extra) {
    res.status(201).json({
      ok: true,
      messageId: msg.id,
      botMessageId: msg.botMsgId,
      roomId: msg.roomId,
      time: msg.time,
      entities: Array.isArray(msg.entities) ? msg.entities : [],
      ...(extra || {}),
    });
  }

  function durationOf(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return Math.min(3600, Math.max(0, n));
  }

  /* -------------------- media send routes -------------------- */

  function makeMediaHandler(specKey) {
    const spec = MEDIA_SPECS[specKey];
    const route = '/api/bot/send' + specKey.charAt(0).toUpperCase() + specKey.slice(1);
    return async (req, res) => {
      const bot = req.bot;
      if (!authRateOk('bot-media:' + bot.username, 60, 60 * 1000)) {
        return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
      }
      const body = req.body || {};
      const rawSource = body[spec.param] !== undefined ? body[spec.param]
        : (body.url !== undefined ? body.url : (body.src !== undefined ? body.src : body.media));
      const source = pickSource(rawSource);
      if (!source) return res.status(400).json({ error: spec.param + ' الزامی است (نشانی http(s) یا data URL)' });
      const cap = parseCaption(body);
      if (cap.error) return res.status(400).json({ error: cap.error });
      let replyMarkup = null;
      const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
      if (rawMarkup !== undefined && rawMarkup !== null) {
        const mv = parseMarkupInput(rawMarkup, { allowEmpty: true });
        if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
        replyMarkup = mv.markup;
      }
      const target = resolveTarget(body.roomId, body.chatId !== undefined ? body.chatId : body.chat_id, bot.username);
      if (!target.ok) return res.status(target.status).json({ error: target.error });
      const ing = await ingestMediaSource(source, spec.kind, spec, bot.username);
      if (ing.error) return res.status(400).json({ error: ing.error });
      let kind = spec.kind;
      if (specKey === 'animation' && ing.mime === 'image/gif') kind = 'gif';
      const isFileLike = specKey === 'document' || specKey === 'audio' || specKey === 'voice';
      const defaultName = specKey === 'photo' ? null : ((specKey === 'document' ? 'document' : specKey) + ing.ext);
      const cleanName = body.name !== undefined ? bots.cleanLine(body.name, 80)
        : (body.file_name !== undefined ? bots.cleanLine(body.file_name, 80)
          : (body.title !== undefined ? bots.cleanLine(body.title, 80) : defaultName));
      const fields = {
        kind,
        url: ing.url,
        src: ing.url,
        mime: ing.mime,
        size: ing.size,
        ...captionFields(cap),
        replyMarkup: replyMarkup || undefined,
        silent: !!(body.disable_notification || body.disableNotification),
      };
      if (isFileLike || cleanName) fields.name = cleanName || (specKey === 'document' ? 'document' + ing.ext : specKey);
      const dur = durationOf(body.duration);
      if (dur !== undefined) fields.duration = dur;
      const msg = commitMessage(target.roomId, bot, fields);
      const fileId = registerBotFile(bot.username, { url: ing.url, filename: ing.filename, name: fields.name || null, size: ing.size, mime: ing.mime });
      saveDB();
      mediaResponse(res, msg, fileId ? { fileId } : null);
    };
  }

  for (const key of Object.keys(MEDIA_SPECS)) {
    const route = '/api/bot/send' + key.charAt(0).toUpperCase() + key.slice(1);
    app.post(route, botAuth, makeMediaHandler(key));
  }

  app.post('/api/bot/sendMediaGroup', botAuth, async (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-media:' + bot.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const media = body.media !== undefined ? body.media : body.album;
    if (!Array.isArray(media) || media.length < 2 || media.length > 10) {
      return res.status(400).json({ error: 'media باید آرایه‌ای از ۲ تا ۱۰ رسانه باشد' });
    }
    const cap = parseCaption(body);
    if (cap.error) return res.status(400).json({ error: cap.error });
    let replyMarkup = null;
    const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
    if (rawMarkup !== undefined && rawMarkup !== null) {
      const mv = parseMarkupInput(rawMarkup, { allowEmpty: true });
      if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
      replyMarkup = mv.markup;
    }
    const target = resolveTarget(body.roomId, body.chatId !== undefined ? body.chatId : body.chat_id, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });

    const stored = [];
    const cleanup = () => {
      for (const s of stored) { try { fs.unlink(path.join(uploadDir, s.filename), () => {}); } catch (e) {} }
    };
    for (let i = 0; i < media.length; i++) {
      const item = media[i];
      const source = pickSource(item);
      if (!source) { cleanup(); return res.status(400).json({ error: 'رسانهٔ ' + (i + 1) + ' نشانی ندارد' }); }
      const wantedType = item && typeof item === 'object' && item.type ? String(item.type).toLowerCase() : '';
      const kindHint = wantedType === 'video' ? 'video' : 'photo';
      const spec = ALBUM_ITEM_SPECS[kindHint === 'video' ? 'video' : 'photo'];
      const ing = await ingestMediaSource(source, kindHint === 'video' ? 'video' : 'photo', spec, bot.username);
      if (ing.error) { cleanup(); return res.status(400).json({ error: ing.error + ' (رسانهٔ ' + (i + 1) + ')' }); }
      const isVideo = ing.mime.startsWith('video/');
      if (wantedType === 'photo' && isVideo) { cleanup(); return res.status(400).json({ error: 'رسانهٔ ' + (i + 1) + ' باید عکس باشد' }); }
      if (wantedType === 'video' && !isVideo) { cleanup(); return res.status(400).json({ error: 'رسانهٔ ' + (i + 1) + ' باید ویدیو باشد' }); }
      stored.push(ing);
    }
    const msg = commitMessage(target.roomId, bot, {
      kind: 'album',
      album: stored.map((s) => s.url),
      sizes: stored.map((s) => s.size),
      ...captionFields(cap),
      replyMarkup: replyMarkup || undefined,
      silent: !!(body.disable_notification || body.disableNotification),
    });
    const fileIds = stored.map((s) => registerBotFile(bot.username, { url: s.url, filename: s.filename, size: s.size, mime: s.mime })).filter(Boolean);
    saveDB();
    mediaResponse(res, msg, { fileIds });
  });

  /* -------------------- poll / location / contact -------------------- */

  app.post('/api/bot/sendPoll', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-poll:' + bot.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const qv = readPlain(body.question, L.pollQuestionMax, 'پرسش نظرسنجی', { multiline: false });
    if (qv.error) return res.status(400).json({ error: qv.error });
    const rawOptions = body.options;
    if (!Array.isArray(rawOptions)) return res.status(400).json({ error: 'options باید آرایه باشد' });
    if (rawOptions.length < 2 || rawOptions.length > L.pollOptionMaxCount) {
      return res.status(400).json({ error: 'تعداد گزینه‌ها باید بین ۲ تا ' + L.pollOptionMaxCount + ' باشد' });
    }
    const options = [];
    for (let i = 0; i < rawOptions.length; i++) {
      const o = rawOptions[i];
      const rawText = o && typeof o === 'object' ? o.text : o;
      const ov = readPlain(rawText, L.pollOptionMax, 'گزینهٔ ' + (i + 1), { multiline: false });
      if (ov.error) return res.status(400).json({ error: ov.error });
      options.push(ov.text);
    }
    const isQuiz = body.type === 'quiz' || body.quiz === true;
    let correct = null;
    if (isQuiz) {
      const rawCorrect = body.correct_option_id !== undefined ? body.correct_option_id
        : (body.correctOptionId !== undefined ? body.correctOptionId : body.correct);
      const c = Number(rawCorrect);
      if (!Number.isInteger(c) || c < 0 || c >= options.length) {
        return res.status(400).json({ error: 'برای نظرسنجی آزمونی، correct_option_id معتبر (از ۰) الزامی است' });
      }
      correct = c;
    }
    let replyMarkup = null;
    const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
    if (rawMarkup !== undefined && rawMarkup !== null) {
      const mv = parseMarkupInput(rawMarkup, { allowEmpty: true });
      if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
      replyMarkup = mv.markup;
    }
    const target = resolveTarget(body.roomId, body.chatId !== undefined ? body.chatId : body.chat_id, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const msg = commitMessage(target.roomId, bot, {
      kind: 'poll',
      content: qv.text,
      poll: { question: qv.text, options, quiz: isQuiz, correct, votes: {} },
      replyMarkup: replyMarkup || undefined,
      silent: !!(body.disable_notification || body.disableNotification),
    });
    mediaResponse(res, msg);
  });

  app.post('/api/bot/sendLocation', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-loc:' + bot.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const rawLat = body.latitude !== undefined ? body.latitude : body.lat;
    const rawLng = body.longitude !== undefined ? body.longitude : body.lng;
    const numOk = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));
    if (!numOk(rawLat) || !numOk(rawLng)) return res.status(400).json({ error: 'latitude و longitude عددی الزامی است' });
    const lat = Number(rawLat), lng = Number(rawLng);
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return res.status(400).json({ error: 'مختصات خارج از بازهٔ مجاز است' });
    let label = null;
    if (body.label !== undefined && body.label !== null && String(body.label).trim() !== '') {
      const lv = readPlain(String(body.label), 160, 'برچسب مکان', { multiline: false });
      if (lv.error) return res.status(400).json({ error: lv.error });
      label = lv.text || null;
    }
    let replyMarkup = null;
    const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
    if (rawMarkup !== undefined && rawMarkup !== null) {
      const mv = parseMarkupInput(rawMarkup, { allowEmpty: true });
      if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
      replyMarkup = mv.markup;
    }
    const target = resolveTarget(body.roomId, body.chatId !== undefined ? body.chatId : body.chat_id, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const geo = {
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
      label,
    };
    const msg = commitMessage(target.roomId, bot, {
      kind: 'location',
      geo,
      content: label || ('📍 ' + geo.lat + ', ' + geo.lng),
      replyMarkup: replyMarkup || undefined,
      silent: !!(body.disable_notification || body.disableNotification),
    });
    mediaResponse(res, msg);
  });

  app.post('/api/bot/sendContact', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-contact:' + bot.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const phoneRaw = body.phone_number !== undefined ? body.phone_number : body.phone;
    const pv = readPlain(String(phoneRaw === undefined || phoneRaw === null ? '' : phoneRaw), 30, 'شماره تلفن', { multiline: false });
    if (pv.error || !/[0-9\u0600-\u06FF]{3,}/.test(pv.text || '')) {
      return res.status(400).json({ error: pv.error || 'شماره تلفن معتبر نیست' });
    }
    const first = body.first_name !== undefined ? body.first_name : (body.firstName !== undefined ? body.firstName : body.name);
    const last = body.last_name !== undefined ? body.last_name : body.lastName;
    const fnv = readPlain(String(first === undefined || first === null ? '' : first), 60, 'نام مخاطب', { multiline: false });
    if (fnv.error) return res.status(400).json({ error: fnv.error });
    let lastName = '';
    if (last !== undefined && last !== null && String(last).trim() !== '') {
      const lv = readPlain(String(last), 60, 'نام خانوادگی مخاطب', { multiline: false });
      if (lv.error) return res.status(400).json({ error: lv.error });
      lastName = lv.text;
    }
    const name = (fnv.text + (lastName ? ' ' + lastName : '')).trim().slice(0, 80);
    let username = '';
    if (body.username !== undefined && body.username !== null && String(body.username).trim() !== '') {
      const uv = readPlain(String(body.username).replace(/^@/, ''), 40, 'نام کاربری مخاطب', { multiline: false });
      if (uv.error) return res.status(400).json({ error: uv.error });
      username = uv.text;
    }
    let replyMarkup = null;
    const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
    if (rawMarkup !== undefined && rawMarkup !== null) {
      const mv = parseMarkupInput(rawMarkup, { allowEmpty: true });
      if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
      replyMarkup = mv.markup;
    }
    const target = resolveTarget(body.roomId, body.chatId !== undefined ? body.chatId : body.chat_id, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const contact = { username, name, phone: pv.text };
    const msg = commitMessage(target.roomId, bot, {
      kind: 'contact',
      contact,
      content: name || username || pv.text,
      replyMarkup: replyMarkup || undefined,
      silent: !!(body.disable_notification || body.disableNotification),
    });
    mediaResponse(res, msg);
  });

  /* -------------------- forward / copy / pin -------------------- */

  function findMessageForBot(roomId, rawId) {
    const id = String(rawId === undefined || rawId === null ? '' : rawId).trim().slice(0, 100);
    if (!id) return null;
    const arr = getDb().messages[roomId] || [];
    return arr.find((x) => x && (x.id === id || (x.botMsgId !== undefined && x.botMsgId !== null && String(x.botMsgId) === id))) || null;
  }

  function cloneMessageFields(srcMsg, { keepMarkup } = {}) {
    const fields = {
      kind: srcMsg.kind || 'text',
      content: srcMsg.content || '',
      time: Date.now(),
    };
    const copy = ['url', 'src', 'mime', 'name', 'size', 'duration', 'wave', 'album', 'sizes', 'entities', 'geo', 'contact', 'card', 'captionAbove', 'spoiler'];
    for (const k of copy) {
      if (srcMsg[k] === undefined || srcMsg[k] === null) continue;
      if (k === 'album' && Array.isArray(srcMsg[k])) fields[k] = srcMsg[k].slice(0, 10);
      else if (k === 'geo' || k === 'contact' || k === 'card') fields[k] = JSON.parse(JSON.stringify(srcMsg[k]));
      else if (k === 'entities' && Array.isArray(srcMsg[k])) fields[k] = srcMsg[k].map((e) => ({ ...e }));
      else fields[k] = srcMsg[k];
    }
    if (srcMsg.poll && typeof srcMsg.poll === 'object') {
      fields.kind = 'poll';
      const p = srcMsg.poll;
      fields.poll = {
        question: p.question || '',
        options: Array.isArray(p.options) ? p.options.slice(0, 10) : [],
        quiz: !!p.quiz,
        correct: typeof p.correct === 'number' ? p.correct : null,
        votes: {},
      };
      fields.content = p.question || fields.content || '';
    }
    if (keepMarkup && srcMsg.replyMarkup) fields.replyMarkup = JSON.parse(JSON.stringify(srcMsg.replyMarkup));
    return fields;
  }

  function doForwardOrCopy(req, res, { copy }) {
    const bot = req.bot;
    if (!authRateOk('bot-fwd:' + bot.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const target = resolveTarget(body.roomId, body.chatId !== undefined ? body.chatId : body.chat_id, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const fromRaw = body.from_chat_id !== undefined ? body.from_chat_id
      : (body.fromChatId !== undefined ? body.fromChatId
        : (body.fromRoomId !== undefined ? body.fromRoomId : body.fromRoom));
    const srcResolved = resolveTarget(body.fromRoomId, fromRaw, bot.username);
    if (!srcResolved.ok) return res.status(srcResolved.status).json({ error: srcResolved.error });
    const srcMsg = findMessageForBot(srcResolved.roomId, body.message_id !== undefined ? body.message_id : (body.messageId !== undefined ? body.messageId : body.msgId));
    if (!srcMsg) return res.status(404).json({ error: 'پیام مبدأ یافت نشد' });
    const fields = cloneMessageFields(srcMsg, { keepMarkup: false });
    if (!copy) {
      fields.fwdFrom = srcMsg.from || '';
      if (srcMsg.fromName) fields.fwdFromName = srcMsg.fromName;
    } else {
      const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
      if (rawMarkup !== undefined && rawMarkup !== null) {
        const mv = parseMarkupInput(rawMarkup, { allowEmpty: true });
        if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
        fields.replyMarkup = mv.markup || undefined;
      }
    }
    fields.silent = !!(body.disable_notification || body.disableNotification);
    const msg = commitMessage(target.roomId, bot, fields);
    const fileId = msg.url ? registerBotFile(bot.username, { url: msg.url, filename: null, name: msg.name || null, size: msg.size || 0, mime: msg.mime || 'application/octet-stream' }) : null;
    saveDB();
    mediaResponse(res, msg, fileId ? { fileId } : null);
  }

  app.post('/api/bot/forwardMessage', botAuth, (req, res) => doForwardOrCopy(req, res, { copy: false }));
  app.post('/api/bot/copyMessage', botAuth, (req, res) => doForwardOrCopy(req, res, { copy: true }));

  app.post('/api/bot/pinChatMessage', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-pin:' + bot.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const target = resolveTarget(body.roomId, body.chatId !== undefined ? body.chatId : body.chat_id, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const msg = findMessageForBot(target.roomId, body.message_id !== undefined ? body.message_id : body.messageId);
    if (!msg) return res.status(404).json({ error: 'پیام یافت نشد' });
    const db = getDb();
    db.pinned = db.pinned || {};
    if (!Array.isArray(db.pinned[target.roomId])) db.pinned[target.roomId] = [];
    const ids = db.pinned[target.roomId];
    if (!ids.includes(msg.id)) {
      ids.unshift(msg.id);
      db.pinned[target.roomId] = ids.slice(0, 100);
    }
    saveDB();
    broadcast({ type: 'pinned-updated', roomId: target.roomId, ids: db.pinned[target.roomId] });
    res.json({ ok: true, messageId: msg.id, roomId: target.roomId, pinned: true });
  });

  app.post('/api/bot/unpinChatMessage', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-pin:' + bot.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const target = resolveTarget(body.roomId, body.chatId !== undefined ? body.chatId : body.chat_id, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const db = getDb();
    db.pinned = db.pinned || {};
    const ids = Array.isArray(db.pinned[target.roomId]) ? db.pinned[target.roomId] : [];
    const rawId = body.message_id !== undefined ? body.message_id : body.messageId;
    let removed = null;
    if (rawId !== undefined && rawId !== null && String(rawId).trim() !== '') {
      const msg = findMessageForBot(target.roomId, rawId);
      const matchId = msg ? msg.id : String(rawId);
      if (ids.includes(matchId)) removed = matchId;
    } else if (ids.length) {
      removed = ids[0];
    }
    db.pinned[target.roomId] = removed ? ids.filter((x) => x !== removed) : ids.slice();
    if (!db.pinned[target.roomId].length && removed) {
      // keep an empty array so "unpin all" style state persists
    }
    saveDB();
    broadcast({ type: 'pinned-updated', roomId: target.roomId, ids: db.pinned[target.roomId] || [] });
    res.json({ ok: true, removed: removed || null, roomId: target.roomId });
  });

  /* -------------------- getFile + file download -------------------- */

  app.post('/api/bot/getFile', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-getfile:' + bot.username, 120, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const rawId = body.file_id !== undefined ? body.file_id : body.fileId;
    const id = String(rawId === undefined || rawId === null ? '' : rawId).trim().slice(0, 128);
    if (!id) return res.status(400).json({ error: 'file_id الزامی است' });
    const all = botFiles();
    let rec = all[id] && all[id].bot === bot.username ? all[id] : null;
    let fid = rec ? id : null;
    if (!rec) {
      for (const [k, v] of Object.entries(all)) {
        if (v && v.bot === bot.username && (v.filename === id || v.filename === path.basename(id))) { rec = v; fid = k; break; }
      }
    }
    if (!rec) return res.status(404).json({ error: 'فایل یافت نشد' });
    res.json({
      ok: true,
      file_id: fid,
      file_unique_id: 'u_' + fid.slice(2, 14),
      file_size: rec.size || 0,
      file_path: rec.filename || null,
      mime: rec.mime || 'application/octet-stream',
      name: rec.name || null,
    });
  });

  function authRawToken(raw) {
    if (typeof raw !== 'string' || !raw.startsWith('vxk_')) return { ok: false, status: 401, error: 'Unauthorized' };
    const parsed = bots.parseKey(raw);
    if (!parsed) return { ok: false, status: 401, error: 'Unauthorized' };
    const rec = botApiKeys().find((k) => k.keyId === parsed.keyId);
    if (!rec || rec.status !== 'active') return { ok: false, status: 401, error: 'Unauthorized' };
    if (!bots.safeEqualHex(rec.keyHash, bots.hashKey(parsed.secret, parsed.keyId))) {
      return { ok: false, status: 401, error: 'Unauthorized' };
    }
    const bot = getDb().users.find((u) => u.username === rec.botUsername);
    if (!bot || !bot.isBot) return { ok: false, status: 401, error: 'Unauthorized' };
    if (bot.banned) return { ok: false, status: 403, error: 'Forbidden: bot is banned' };
    rec.lastUsedAt = Date.now();
    return { ok: true, bot, rec };
  }

  app.get(/^\/file\/bot([^/]+)\/([A-Za-z0-9._-]+)$/, (req, res) => {
    const token = req.params[0];
    const filename = req.params[1];
    const authRes = authRawToken(token);
    if (!authRes.ok) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(authRes.status).json({ error: authRes.error });
    }
    const bot = authRes.bot;
    if (!authRateOk('bot-file:' + bot.username, 600, 60 * 1000)) return res.status(429).json({ error: 'Too Many Requests' });
    const all = botFiles();
    let found = null;
    for (const v of Object.values(all)) {
      if (v && v.bot === bot.username && v.filename === filename) { found = v; break; }
    }
    if (!found) return res.status(404).json({ error: 'فایل یافت نشد' });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', found.mime || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const fp = path.join(uploadDir, path.basename(filename));
    if (fp && fs.existsSync(fp)) return res.sendFile(fp);
    if (found.url && /^https:\/\//i.test(found.url)) return res.redirect(302, found.url);
    return res.status(404).json({ error: 'فایل در دسترس نیست' });
  });

  /* -------------------- webhook management -------------------- */

  function handleDeleteWebhook(req, res) {
    const bot = req.bot;
    if (!authRateOk('bot-webhook:' + bot.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const prof = botProfileOf(bot.username, { create: true });
    prof.webhookUrl = null;
    prof.webhookSecret = null;
    prof.webhookSecretToken = null;
    prof.updatedAt = Date.now();
    const body = req.body || {};
    if (body.drop_pending_updates === true || body.dropPendingUpdates === true) {
      const q = botUpdateQueue(bot.username);
      if (Array.isArray(q)) q.splice(0, q.length);
    }
    saveDB();
    res.json({ ok: true, deleted: true, webhookConfigured: false, webhookUrl: null });
  }
  app.post('/api/bot/deleteWebhook', botAuth, handleDeleteWebhook);
  app.get('/api/bot/deleteWebhook', botAuth, handleDeleteWebhook);

  function handleGetWebhookInfo(req, res) {
    const bot = req.bot;
    const prof = botProfileOf(bot.username) || {};
    const q = botUpdateQueue(bot.username);
    res.json({
      ok: true,
      url: prof.webhookUrl || '',
      hasCustomCertificate: false,
      pendingUpdateCount: Array.isArray(q) ? q.length : 0,
      maxConnections: 40,
      secretTokenSet: !!prof.webhookSecretToken,
    });
  }
  app.post('/api/bot/getWebhookInfo', botAuth, handleGetWebhookInfo);
  app.get('/api/bot/getWebhookInfo', botAuth, handleGetWebhookInfo);

  /* -------------------- inline mode -------------------- */

  const inlineQueries = new Map();

  function pruneInline(now) {
    for (const [id, rec] of inlineQueries) {
      if (rec.status === 'pending') {
        if (now - rec.at > INLINE_RESULTS_TTL_MS) inlineQueries.delete(id);
        else if (now > rec.expiresAt) rec.status = 'expired';
      } else if (now - rec.at > INLINE_RESULTS_TTL_MS + 60000) {
        inlineQueries.delete(id);
      }
    }
    while (inlineQueries.size > INLINE_MAX_RECORDS) {
      const first = inlineQueries.keys().next().value;
      if (first === undefined) break;
      inlineQueries.delete(first);
    }
  }

  function inlineResultView(r) {
    return {
      id: r.id,
      type: 'article',
      title: r.title,
      description: r.description || '',
      thumbnailUrl: r.thumbnailUrl || null,
    };
  }

  app.post('/api/inline-query', auth, (req, res) => {
    const uname = req.user.username;
    if (!authRateOk('inline-q:' + uname, 30, 10 * 1000)) {
      return res.status(429).json({ error: 'جست‌وجوی inline زیاد است — کمی صبر کن' });
    }
    const body = req.body || {};
    const roomId = String(body.roomId || '').slice(0, 100);
    if (!roomId || !/^(dm|group):/.test(roomId)) return res.status(400).json({ error: 'roomId نامعتبر است' });
    if (!canAccess(roomId, uname)) return res.status(403).json({ error: 'به این گفتگو دسترسی نداری' });
    const botName = String(body.bot || body.username || '').replace(/^@/, '').toLowerCase().slice(0, 40);
    if (!/^[a-z0-9_]{3,20}$/.test(botName)) return res.status(400).json({ error: 'نام ربات نامعتبر است' });
    const bot = getDb().users.find((u) => u.username === botName && u.isBot);
    if (!bot) return res.status(404).json({ error: 'ربات یافت نشد' });
    if (bot.banned) return res.status(403).json({ error: 'این ربات مسدود شده است' });
    if (!botInRoom(roomId, botName)) return res.status(403).json({ error: 'ربات عضو این گفتگو نیست' });
    const qv = readPlain(String(body.query === undefined || body.query === null ? '' : body.query), INLINE_MAX_QUERY_LEN, 'عبارت جست‌وجو', { multiline: false, allowEmpty: true });
    if (qv.error) return res.status(400).json({ error: qv.error });
    const now = Date.now();
    pruneInline(now);
    const id = 'iq_' + crypto.randomBytes(12).toString('hex');
    const rec = {
      id, bot: botName, from: uname, roomId, query: qv.text || '',
      at: now, expiresAt: now + INLINE_PENDING_TTL_MS,
      status: 'pending', results: [], nextOffset: '',
    };
    inlineQueries.set(id, rec);
    enqueueBotUpdate(botName, {
      type: 'inline_query', inline_query_id: id, id, from: uname,
      query: rec.query, offset: '', roomId, time: now,
    });
    res.json({ ok: true, queryId: id, expiresIn: INLINE_PENDING_TTL_MS });
  });

  app.get('/api/inline-query/:id', auth, (req, res) => {
    const uname = req.user.username;
    if (!authRateOk('inline-qp:' + uname, 600, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const id = String(req.params.id || '').slice(0, 80);
    const now = Date.now();
    pruneInline(now);
    const rec = inlineQueries.get(id);
    if (!rec) return res.json({ status: 'expired' });
    if (rec.from !== uname) return res.status(403).json({ error: 'این جست‌وجو متعلق به تو نیست' });
    if (rec.status === 'answered') {
      if (now - rec.at > INLINE_RESULTS_TTL_MS) return res.json({ status: 'expired' });
      return res.json({
        status: 'answered',
        queryId: id,
        results: rec.results.map(inlineResultView),
        cacheTime: rec.cacheTime || 0,
      });
    }
    if (rec.status === 'expired' || now > rec.expiresAt) {
      rec.status = 'expired';
      return res.json({ status: 'expired' });
    }
    return res.json({ status: 'pending', expiresIn: Math.max(0, rec.expiresAt - now) });
  });

  app.post('/api/inline-query/:id/choose', auth, (req, res) => {
    const uname = req.user.username;
    if (!authRateOk('inline-choose:' + uname, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const id = String(req.params.id || '').slice(0, 80);
    const body = req.body || {};
    const resultId = String(body.resultId !== undefined ? body.resultId : (body.result_id !== undefined ? body.result_id : '')).slice(0, 80);
    const now = Date.now();
    pruneInline(now);
    const rec = inlineQueries.get(id);
    if (!rec) return res.status(404).json({ error: 'این جست‌وجو منقضی شده است' });
    if (rec.from !== uname) return res.status(403).json({ error: 'این جست‌وجو متعلق به تو نیست' });
    if (rec.status !== 'answered' || now - rec.at > INLINE_RESULTS_TTL_MS) {
      return res.status(400).json({ error: 'هنوز پاسخی از ربات نرسیده یا منقضی شده است' });
    }
    if (!canAccess(rec.roomId, uname)) return res.status(403).json({ error: 'به این گفتگو دسترسی نداری' });
    const bot = getDb().users.find((u) => u.username === rec.bot && u.isBot);
    if (!bot || bot.banned) return res.status(403).json({ error: 'ربات در دسترس نیست' });
    if (!botInRoom(rec.roomId, rec.bot)) return res.status(403).json({ error: 'ربات عضو این گفتگو نیست' });
    const chosen = rec.results.find((r) => r.id === resultId);
    if (!chosen) return res.status(404).json({ error: 'نتیجهٔ انتخابی یافت نشد' });
    const fields = { kind: 'text', content: chosen.text };
    if (chosen.entities && chosen.entities.length) fields.entities = chosen.entities;
    if (chosen.replyMarkup) fields.replyMarkup = chosen.replyMarkup;
    const msg = commitMessage(rec.roomId, bot, fields);
    mediaResponse(res, msg, { chosenId: resultId });
  });

  app.post('/api/bot/answerInlineQuery', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-answer-inline:' + bot.username, 120, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const rawId = body.inline_query_id !== undefined ? body.inline_query_id
      : (body.inlineQueryId !== undefined ? body.inlineQueryId : body.queryId);
    const id = String(rawId === undefined || rawId === null ? '' : rawId).slice(0, 80);
    if (!id) return res.status(400).json({ error: 'inline_query_id الزامی است' });
    const now = Date.now();
    pruneInline(now);
    const rec = inlineQueries.get(id);
    if (!rec) return res.status(400).json({ error: 'این جست‌وجوی inline یافت نشد یا منقضی شده است' });
    if (rec.bot !== bot.username) return res.status(403).json({ error: 'این جست‌وجو متعلق به این ربات نیست' });
    if (rec.status === 'answered') return res.status(400).json({ error: 'قبلاً به این جست‌وجو پاسخ داده شده است' });
    if (rec.status === 'expired' || now > rec.expiresAt) {
      rec.status = 'expired';
      return res.status(400).json({ error: 'مهلت پاسخ به این جست‌وجو تمام شده است' });
    }
    const rawResults = body.results;
    if (!Array.isArray(rawResults)) return res.status(400).json({ error: 'results باید آرایه باشد' });
    if (rawResults.length > ANSWER_INLINE_MAX_RESULTS) {
      return res.status(400).json({ error: 'حداکثر ' + ANSWER_INLINE_MAX_RESULTS + ' نتیجه مجاز است' });
    }
    const clean = [];
    const seenIds = new Set();
    for (let i = 0; i < rawResults.length; i++) {
      const r = rawResults[i];
      if (!r || typeof r !== 'object' || Array.isArray(r)) return res.status(400).json({ error: 'نتیجهٔ ' + (i + 1) + ' نامعتبر است' });
      const type = String(r.type || 'article').toLowerCase();
      if (type !== 'article') return res.status(400).json({ error: 'نوع نتیجهٔ ' + (i + 1) + ' پشتیبانی نمی‌شود (فقط article)' });
      if (r.id === undefined || r.id === null || String(r.id).trim() === '') return res.status(400).json({ error: 'id نتیجهٔ ' + (i + 1) + ' الزامی است' });
      const rid = bots.cleanLine(r.id, 64);
      if (!rid || seenIds.has(rid)) return res.status(400).json({ error: 'id نتیجهٔ ' + (i + 1) + ' نامعتبر یا تکراری است' });
      seenIds.add(rid);
      const tv = readPlain(r.title === undefined || r.title === null ? '' : String(r.title), 80, 'عنوان نتیجهٔ ' + (i + 1), { multiline: false });
      if (tv.error) return res.status(400).json({ error: tv.error });
      let description = '';
      if (r.description !== undefined && r.description !== null && String(r.description).trim() !== '') {
        const dv = readPlain(String(r.description), 160, 'توضیح نتیجهٔ ' + (i + 1), { multiline: false, allowEmpty: true });
        if (dv.error) return res.status(400).json({ error: dv.error });
        description = dv.text || '';
      }
      const imc = r.input_message_content && typeof r.input_message_content === 'object' && !Array.isArray(r.input_message_content)
        ? r.input_message_content : null;
      if (!imc) return res.status(400).json({ error: 'input_message_content برای نتیجهٔ ' + (i + 1) + ' الزامی است' });
      const rawText = imc.message_text !== undefined ? imc.message_text : imc.text;
      const mode = imc.parse_mode !== undefined ? imc.parse_mode : (r.parse_mode !== undefined ? r.parse_mode : undefined);
      const mv = readFormatted(rawText, TEXT_MAX, 'متن نتیجهٔ ' + (i + 1), mode);
      if (mv.error) return res.status(400).json({ error: mv.error });
      let replyMarkup = null;
      const rawMarkup = r.reply_markup !== undefined && r.reply_markup !== null ? r.reply_markup
        : (imc.reply_markup !== undefined ? imc.reply_markup : undefined);
      if (rawMarkup !== undefined && rawMarkup !== null) {
        const mk = parseMarkupInput(rawMarkup, { allowEmpty: true, inlineOnly: true });
        if (!mk.ok) return res.status(400).json({ error: mk.error + ' (نتیجهٔ ' + (i + 1) + ')' });
        replyMarkup = mk.markup;
      }
      let thumbnailUrl = null;
      const rawThumb = r.thumbnail_url !== undefined ? r.thumbnail_url
        : (r.thumb_url !== undefined ? r.thumb_url : r.thumbnailUrl);
      if (rawThumb !== undefined && rawThumb !== null && String(rawThumb).trim() !== '') {
        const tu = bots.safePublicUrl(String(rawThumb), { maxLen: L.inlineUrlMax });
        if (!tu || tu.error) return res.status(400).json({ error: 'thumbnail_url نامعتبر است (نتیجهٔ ' + (i + 1) + ')' });
        thumbnailUrl = tu.toString();
      }
      clean.push({
        type: 'article', id: rid, title: tv.text, description,
        text: mv.text, entities: mv.entities, replyMarkup, thumbnailUrl,
      });
    }
    let cacheTime = 300;
    if (body.cache_time !== undefined && body.cache_time !== null) {
      const ct = Number(body.cache_time);
      if (!Number.isFinite(ct) || ct < 0) return res.status(400).json({ error: 'cache_time نامعتبر است' });
      cacheTime = Math.min(3600, Math.floor(ct));
    }
    rec.results = clean;
    rec.cacheTime = cacheTime;
    rec.nextOffset = typeof body.next_offset === 'string' ? body.next_offset.slice(0, 64) : '';
    rec.status = 'answered';
    rec.answeredAt = now;
    try {
      notifyUser(rec.from, { type: 'inline-query-answer', queryId: rec.id });
    } catch (e) { /* best-effort push; the client also polls */ }
    res.json({ ok: true, results: clean.length });
  });

  /* -------------------- Telegram-compatible Bot API facade -------------------- */

  const FACADE_METHODS = new Set([
    'getMe', 'getUpdates', 'setWebhook', 'deleteWebhook', 'getWebhookInfo',
    'sendMessage', 'editMessageText', 'editMessageReplyMarkup', 'deleteMessage',
    'answerCallbackQuery', 'sendChatAction',
    'setMyCommands', 'getMyCommands', 'deleteMyCommands', 'setChatMenuButton',
    'sendPhoto', 'sendVideo', 'sendAudio', 'sendVoice', 'sendAnimation', 'sendDocument',
    'sendMediaGroup', 'sendPoll', 'sendLocation', 'sendContact',
    'forwardMessage', 'copyMessage', 'pinChatMessage', 'unpinChatMessage',
    'getFile', 'answerInlineQuery',
  ]);

  const FACADE_SEND_METHODS = new Set([
    'sendMessage', 'sendPhoto', 'sendVideo', 'sendAudio', 'sendVoice', 'sendAnimation',
    'sendDocument', 'sendMediaGroup', 'sendPoll', 'sendLocation', 'sendContact',
    'forwardMessage', 'copyMessage',
  ]);

  function normalizeFacadeBody(rawBody) {
    const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? { ...rawBody } : {};
    for (const key of ['reply_markup', 'menu_button', 'commands', 'media', 'results']) {
      if (typeof body[key] === 'string') {
        const pj = parseJsonIfString(body[key]);
        if (!pj.ok) return { error: 'Bad Request: can\'t parse ' + key + ' JSON' };
        body[key] = pj.value;
      }
    }
    if (body.chat_id !== undefined && body.chatId === undefined && body.roomId === undefined) {
      body.chatId = body.chat_id;
    }
    if (body.chatId !== undefined && body.chatId !== null) {
      let chat = typeof body.chatId === 'string' ? body.chatId.trim() : body.chatId;
      if (typeof chat === 'string' && chat.startsWith('@')) chat = chat.slice(1);
      if (/^-?\d+$/.test(String(chat))) {
        if (Number(chat) < 0) return { error: 'Bad Request: chat not found' };
        const u = getDb().users.find((x) => Number(x.uid) === Number(chat));
        if (!u) return { error: 'Bad Request: chat not found' };
        body.chatId = u.username;
      } else {
        body.chatId = chat;
      }
    }
    if (body.from_chat_id !== undefined && body.fromChatId === undefined) body.fromChatId = body.from_chat_id;
    if (body.fromChatId !== undefined && body.fromChatId !== null) {
      let chat = typeof body.fromChatId === 'string' ? body.fromChatId.trim() : body.fromChatId;
      if (typeof chat === 'string' && chat.startsWith('@')) chat = chat.slice(1);
      if (/^-?\d+$/.test(String(chat))) {
        const u = Number(chat) > 0 ? getDb().users.find((x) => Number(x.uid) === Number(chat)) : null;
        if (!u) return { error: 'Bad Request: chat not found' };
        body.fromChatId = u.username;
      } else {
        body.fromChatId = chat;
      }
    }
    return { body };
  }

  function facadeMessage(bot, method, body, native) {
    const roomId = native.roomId || body.chatId || body.roomId || '';
    const chatType = roomId.startsWith('group:') ? 'supergroup' : 'private';
    const msg = {
      message_id: Number(native.botMessageId) || 0,
      date: Math.floor((Number(native.time) || Date.now()) / 1000),
      chat: { id: roomId, type: chatType },
      from: { id: Number(bot.uid) || 0, is_bot: true, first_name: bot.displayName || bot.username, username: bot.username },
    };
    if (method === 'sendMessage' || method === 'editMessageText') {
      if (typeof body.text === 'string') msg.text = body.text;
    } else if (MEDIA_FACADE_METHODS.has(method) || method === 'forwardMessage' || method === 'copyMessage') {
      if (typeof body.caption === 'string') msg.caption = body.caption;
    } else if (method === 'sendPoll') {
      if (typeof body.question === 'string') msg.text = body.question;
    }
    if (native.fileId) msg.file_id = native.fileId;
    if (Array.isArray(native.fileIds) && native.fileIds.length) msg.file_ids = native.fileIds;
    return msg;
  }

  function toTelegramUpdate(db, rec) {
    const base = { update_id: rec.update_id };
    const userObj = (uname) => {
      const u = db.users.find((x) => x.username === uname);
      return {
        id: Number((u && u.uid) || 0) || 0,
        is_bot: !!(u && u.isBot),
        first_name: (u && (u.displayName || u.username)) || String(uname || ''),
        ...(u && u.username ? { username: u.username } : {}),
      };
    };
    if (rec.type === 'message') {
      const chatId = rec.roomId || rec.chat && rec.chat.id || '';
      const chatType = rec.chat && rec.chat.type ? rec.chat.type : (String(chatId).startsWith('group:') ? 'supergroup' : 'private');
      const msg = {
        message_id: rec.botMessageId ? Number(rec.botMessageId) : telegramMessageIdOf(rec.messageId || (rec.update_id + '')),
        date: Math.floor((Number(rec.time) || Number(rec.at) || Date.now()) / 1000),
        chat: { id: chatId, type: chatType },
        from: userObj(rec.from),
      };
      if (rec.kind === 'text' || rec.text !== undefined) {
        if (typeof rec.text === 'string') msg.text = rec.text;
      } else if (typeof rec.content === 'string') {
        msg.caption = rec.content;
      }
      if (rec.replyTo && rec.replyTo.id) {
        msg.reply_to_message = {
          message_id: telegramMessageIdOf(rec.replyTo.id),
          chat: msg.chat,
          date: msg.date,
          text: rec.replyTo.snippet || '',
        };
      }
      if (rec.contact) msg.contact = { phone_number: (rec.contact && rec.contact.phone) || '', first_name: (rec.contact && rec.contact.name) || '', username: (rec.contact && rec.contact.username) || undefined };
      if (rec.location) msg.location = { latitude: rec.location.lat, longitude: rec.location.lng };
      if (rec.poll) msg.poll = { id: String(rec.poll.question || ''), question: rec.poll.question || '', options: (rec.poll.options || []).map((text) => ({ text, voter_count: 0 })), is_closed: false };
      if (rec.command) msg.entities = [{ type: 'bot_command', offset: 0, length: String(rec.text || '').split(/\s/)[0].length }];
      return { ...base, message: msg };
    }
    if (rec.type === 'callback_query') {
      const chatId = rec.roomId || '';
      const mid = rec.botMessageId ? Number(rec.botMessageId) : telegramMessageIdOf(rec.messageId || rec.id);
      return {
        ...base,
        callback_query: {
          id: rec.callback_query_id || rec.id,
          from: userObj(rec.from),
          chat_instance: String(chatId),
          data: rec.data,
          message: {
            message_id: mid,
            date: Math.floor((Number(rec.time) || Date.now()) / 1000),
            chat: { id: chatId, type: String(chatId).startsWith('group:') ? 'supergroup' : 'private' },
          },
        },
      };
    }
    if (rec.type === 'inline_query') {
      return {
        ...base,
        inline_query: {
          id: rec.inline_query_id || rec.id,
          from: userObj(rec.from),
          query: rec.query || '',
          offset: rec.offset || '',
        },
      };
    }
    return { ...base, vortex: rec };
  }

  app.all(/^\/bot([^/]+)\/([A-Za-z0-9_]+)$/, async (req, res) => {
    const rawToken = req.params[0];
    const method = req.params[1];
    const authRes = authRawToken(rawToken);
    if (!authRes.ok) {
      return res.status(authRes.status).json({ ok: false, error_code: authRes.status, description: authRes.error });
    }
    const bot = authRes.bot;
    const db = getDb();
    if (!FACADE_METHODS.has(method)) {
      return res.status(404).json({ ok: false, error_code: 404, description: 'Not Found: method ' + method + ' is not supported' });
    }
    const limiterRes = facadeLimiter.checkGlobal(bot.username);
    if (!limiterRes.ok) {
      res.setHeader('Retry-After', String(limiterRes.retryAfter));
      return res.status(429).json({
        ok: false, error_code: 429,
        description: 'Too Many Requests: retry after ' + limiterRes.retryAfter,
        parameters: { retry_after: limiterRes.retryAfter },
      });
    }
    if (req.method !== 'GET') {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (ct.startsWith('multipart/form-data')) {
        const parsed = await runMultipartParse(req, res);
        if (!parsed.ok) return res.status(parsed.status).json(parsed.body);
      } else if (ct.startsWith('application/x-www-form-urlencoded')) {
        const parsed = await runUrlencodedParse(req, res);
        if (!parsed.ok) return res.status(parsed.status).json(parsed.body);
      }
    }
    let rawBody = {};
    if (req.method === 'GET') rawBody = { ...(req.query || {}) };
    else {
      const hasBody = req.body && typeof req.body === 'object' && !Array.isArray(req.body) && Object.keys(req.body).length > 0;
      rawBody = hasBody ? req.body : { ...(req.query || {}) };
    }
    const norm = normalizeFacadeBody(rawBody);
    if (norm.error) {
      return res.status(400).json({ ok: false, error_code: 400, description: norm.error });
    }
    const payload = norm.body;
    const uploadPrep = applyMultipartUploads(method, payload, req.files, bot.username);
    if (!uploadPrep.ok) {
      return res.status(400).json({ ok: false, error_code: 400, description: uploadPrep.error });
    }
    const pendingTokens = uploadPrep.tokens || [];
    if (FACADE_SEND_METHODS.has(method)) {
      const chatKey = payload.chatId !== undefined ? payload.chatId : (payload.roomId !== undefined ? payload.roomId : (payload.fromChatId !== undefined ? payload.fromChatId : '_'));
      const chatRes = facadeLimiter.checkChat(bot.username, chatKey);
      if (!chatRes.ok) {
        discardPendingUploads(pendingTokens);
        res.setHeader('Retry-After', String(chatRes.retryAfter));
        return res.status(429).json({
          ok: false, error_code: 429,
          description: 'Too Many Requests: retry after ' + chatRes.retryAfter,
          parameters: { retry_after: chatRes.retryAfter },
        });
      }
    }
    const port = (req.socket && req.socket.localPort) || Number(process.env.PORT) || 3000;
    /* Map Telegram method names to existing native routes. getMe is GET-only
       and the owner-facing webhook endpoint is /api/bot/set-webhook. */
    const nativePath = method === 'setWebhook' ? '/api/bot/set-webhook' : ('/api/bot/' + method);
    const loopUrl = 'http://127.0.0.1:' + port + nativePath;
    const useGet = method === 'getMe';
    let resp;
    let data;
    try {
      const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
      resp = await fetch(loopUrl, {
        method: useGet ? 'GET' : 'POST',
        headers: useGet
          ? { Authorization: 'Bearer ' + rawToken }
          : { 'Content-Type': 'application/json', Authorization: 'Bearer ' + rawToken },
        ...(useGet ? {} : { body: JSON.stringify(payload) }),
        ...(signal ? { signal } : {}),
      });
      data = await resp.json().catch(() => null);
    } catch (e) {
      discardPendingUploads(pendingTokens);
      return res.status(502).json({ ok: false, error_code: 502, description: 'Bad Gateway: internal loopback failed' });
    }
    discardPendingUploads(pendingTokens);
    const status = resp.status;
    if (!data || typeof data !== 'object') {
      return res.status(502).json({ ok: false, error_code: 502, description: 'Bad Gateway: invalid native response' });
    }
    if (status >= 400 || data.ok === false || data.error) {
      const errStatus = status >= 400 ? status : 400;
      const out = { ok: false, error_code: errStatus, description: String(data.error || 'Bad Request').slice(0, 300) };
      if (errStatus === 429) {
        const ra = Number(resp.headers.get('retry-after')) || 1;
        out.parameters = { retry_after: ra };
        res.setHeader('Retry-After', String(ra));
      }
      return res.status(errStatus).json(out);
    }

    let result;
    if (method === 'setWebhook' && (payload.drop_pending_updates === true || payload.dropPendingUpdates === true)) {
      const q = botUpdateQueue(bot.username);
      if (Array.isArray(q)) { q.splice(0, q.length); saveDB(); }
    }
    if (method === 'getMe') {
      result = {
        id: Number(data.id) || Number(bot.uid) || telegramMessageIdOf(bot.username),
        is_bot: true,
        first_name: data.first_name || bot.displayName || bot.username,
        username: data.username || bot.username,
        can_join_groups: data.can_join_groups !== false,
        can_read_all_group_messages: data.can_read_all_group_messages === true,
        supports_inline_queries: data.supports_inline_queries === true,
      };
    } else if (method === 'getUpdates') {
      const list = Array.isArray(data.updates) ? data.updates : [];
      result = list.map((u) => toTelegramUpdate(db, u));
    } else if (method === 'getWebhookInfo') {
      result = {
        url: data.url || '',
        has_custom_certificate: !!data.hasCustomCertificate,
        pending_update_count: Number(data.pendingUpdateCount) || 0,
        max_connections: Number(data.maxConnections) || 40,
      };
    } else if (method === 'getMyCommands') {
      result = (Array.isArray(data.commands) ? data.commands : []).map((c) => ({
        command: String((c && c.name) || '').replace(/^\//, ''),
        description: String((c && c.description) || ''),
      }));
    } else if (method === 'getFile') {
      result = {
        file_id: data.file_id,
        file_unique_id: data.file_unique_id,
        file_size: Number(data.file_size) || 0,
        file_path: data.file_path || undefined,
      };
    } else if (method === 'sendMediaGroup') {
      result = [facadeMessage(bot, method, payload, data)];
    } else if (FACADE_SEND_METHODS.has(method)) {
      const msg = facadeMessage(bot, method, payload, data);
      if (method === 'sendMessage') msg.text = String(data.text !== undefined ? data.text : (data.content !== undefined ? data.content : (payload.text || '')));
      result = msg;
    } else if (method === 'editMessageText') {
      const nativeMsg = facadeMessage(bot, method, payload, data);
      if (typeof data.text === 'string') nativeMsg.text = data.text;
      result = nativeMsg.message_id ? nativeMsg : true;
    } else {
      result = true;
    }
    res.json({ ok: true, result });
  });

  const facadeLimiter = createBotRateLimiter();

  /* Exposed for tests / diagnostics only. */
  registerBotPhase3Routes._inlineQueries = inlineQueries;
  registerBotPhase3Routes._facadeLimiter = facadeLimiter;
  registerBotPhase3Routes._sniffBytes = sniffBytes;
  registerBotPhase3Routes._resolveTarget = resolveTarget;
}

module.exports = {
  registerBotPhase3Routes,
  createBotRateLimiter,
  sniffBytes,
  EXT_BY_MIME,
};
