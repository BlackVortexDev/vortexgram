// VORTEXGRAM — inline keyboards, bot callbacks and live message editing
// (Stage 18 phase 1).
//
// Security model
// --------------
// * callback_data is stored ONLY on the server inside message.replyMarkup. The
//   per-viewer projection (bots.publicInlineMarkup) replaces it with
//   `{ callback: true }` before any message leaves the server.
// * A tap carries only (roomId, msgId, row, col). The server re-reads
//   callback_data from the stored message, requires the message to have been
//   sent by a real bot that still has access to the room, requires the tapping
//   user to be a member of that room (canAccess), and rate-limits taps per user.
// * A callback query is bound to the tapping user + bot + message with a 60s
//   TTL. answerCallbackQuery can only answer queries owned by the calling bot.
// * edit/delete only touch messages whose `from` is the authenticated bot and
//   that live in a room the bot may target.
// * All text/labels/URLs go through bots.validateReplyMarkup / cleanText /
//   safePublicUrl (http/https only, no credentials, no private/local hosts).
'use strict';

const crypto = require('crypto');

const CALLBACK_TTL_MS = 60 * 1000;
const CALLBACK_KEEP_MS = 4 * CALLBACK_TTL_MS;
const CALLBACK_MAX = 4000;

function registerBotInlineRoutes(app, deps) {
  const {
    bots, getDb, saveDB, broadcast, notifyUser, auth, botAuth, authRateOk,
    canAccess, findMsg, findGroup, memberOf, isGroupAdmin,
    enqueueBotUpdate, botIdempotency, historyLimit,
  } = deps;

  const L = bots.LIMITS;

  /* -------------------- in-memory callback query store -------------------- */

  const queries = new Map(); // queryId -> record

  function pruneQueries(now) {
    for (const [id, q] of queries) {
      if (now - q.at > CALLBACK_KEEP_MS) queries.delete(id);
      else if (q.status === 'pending' && now > q.expiresAt) q.status = 'expired';
    }
    while (queries.size > CALLBACK_MAX) {
      const first = queries.keys().next().value;
      if (first === undefined) break;
      queries.delete(first);
    }
  }

  /* -------------------- helpers -------------------- */

  function resolveRoomTarget(rawRoomId, rawChatId, botUsername) {
    const db = getDb();
    const pick = String((rawRoomId || rawChatId || '')).trim().slice(0, 100);
    if (!pick) return { ok: false, status: 400, error: 'roomId یا chatId الزامی است' };
    let roomId = pick;
    if (!roomId.startsWith('dm:') && !roomId.startsWith('group:')) {
      // chatId convenience: "username" → the DM room with that user.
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

  function readText(raw, max, label) {
    if (typeof raw !== 'string') return { error: label + ' باید رشته باشد' };
    const normalized = raw.replace(/\r\n?/g, '\n');
    if (normalized.length > max) return { error: label + ' حداکثر ' + max + ' کاراکتر است' };
    const text = bots.cleanText(normalized, max);
    if (!text) return { error: label + ' نمی‌تواند خالی باشد' };
    return { text };
  }

  function nextBotMsgId() {
    const db = getDb();
    db.botMsgSeq = (Number(db.botMsgSeq) || 0) + 1;
    return db.botMsgSeq;
  }

  /** Locate a message the authenticated bot may edit/delete. */
  function findOwnedMessage(roomId, rawId, botUsername) {
    const id = String(rawId === undefined || rawId === null ? '' : rawId).trim().slice(0, 80);
    if (!id) return { error: 'messageId یا message_id الزامی است', status: 400 };
    const arr = getDb().messages[roomId] || [];
    const m = arr.find((x) => x && (x.id === id || (x.botMsgId !== undefined && x.botMsgId !== null && String(x.botMsgId) === id)));
    if (!m) return { error: 'پیام یافت نشد', status: 404 };
    if (m.from !== botUsername) return { error: 'این پیام متعلق به این ربات نیست', status: 403 };
    return { msg: m };
  }

  function validateMarkupInput(raw, { allowEmpty = false } = {}) {
    if (raw === null) return allowEmpty ? { ok: true, markup: null } : { ok: false, status: 400, error: 'reply_markup نامعتبر است' };
    const v = bots.validateReplyMarkup(raw, { allowEmpty });
    if (!v.ok) return v;
    if (!v.markup.inline_keyboard.length) return { ok: true, markup: allowEmpty ? null : v.markup };
    return { ok: true, markup: v.markup };
  }

  /* -------------------- bot API: send / edit / delete -------------------- */

  app.post('/api/bot/sendMessage', botAuth, (req, res) => {
    const db = getDb();
    const bot = req.bot;
    if (!authRateOk('bot-msg:' + bot.username, 120, 60 * 1000)) {
      return res.status(429).json({ error: 'سقف ارسال پیام این ربات تکمیل شد — کمی بعد دوباره تلاش کنید' });
    }
    const body = req.body || {};
    const rawText = body.text !== undefined ? body.text : body.message;
    const tv = readText(rawText, L.botMessageTextMax, 'متن پیام');
    if (tv.error) return res.status(400).json({ error: tv.error });

    let replyMarkup = null;
    const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
    if (rawMarkup !== undefined && rawMarkup !== null) {
      const mv = validateMarkupInput(rawMarkup, { allowEmpty: false });
      if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
      if (mv.markup && mv.markup.inline_keyboard.length) replyMarkup = mv.markup;
    }

    const target = resolveRoomTarget(body.roomId, body.chatId, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const roomId = target.roomId;

    const idempotencyKey = bots.cleanLine(body.idempotencyKey, L.idempotencyMax) || null;
    if (idempotencyKey && botIdempotency) {
      const prior = botIdempotency.get(bot.username, idempotencyKey);
      if (prior) return res.status(200).json({ ok: true, duplicate: true, ...prior });
    }

    const now = Date.now();
    const msg = {
      id: crypto.randomUUID(),
      roomId,
      from: bot.username,
      fromName: bot.displayName,
      fromAvatar: bot.avatar || null,
      fromPremium: false,
      fromBot: true,
      kind: 'text',
      content: tv.text,
      reactions: {},
      silent: !!body.disable_notification || !!body.disableNotification,
      time: now,
      botMsgId: nextBotMsgId(),
    };
    if (replyMarkup) msg.replyMarkup = replyMarkup;
    if (!db.messages[roomId]) db.messages[roomId] = [];
    db.messages[roomId].push(msg);
    const cap = historyLimit || 500;
    if (db.messages[roomId].length > cap) db.messages[roomId].splice(0, db.messages[roomId].length - cap);
    saveDB();
    broadcast({ type: 'message', message: msg });

    const result = { messageId: msg.id, botMessageId: msg.botMsgId, roomId, time: now };
    if (idempotencyKey && botIdempotency) botIdempotency.set(bot.username, idempotencyKey, result);
    res.status(201).json({ ok: true, ...result });
  });

  app.post('/api/bot/editMessageText', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-edit:' + bot.username, 120, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const target = resolveRoomTarget(body.roomId, body.chatId, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const roomId = target.roomId;
    const found = findOwnedMessage(roomId, body.messageId !== undefined ? body.messageId : body.message_id, bot.username);
    if (found.error) return res.status(found.status).json({ error: found.error });
    const m = found.msg;
    if (m.kind !== 'text') return res.status(400).json({ error: 'فقط پیام‌های متنی ربات قابل ویرایش هستند' });

    const tv = readText(body.text, L.botMessageTextMax, 'متن پیام');
    if (tv.error) return res.status(400).json({ error: tv.error });

    const hasMarkupKey = body.reply_markup !== undefined || body.replyMarkup !== undefined;
    const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
    let nextMarkup = m.replyMarkup || null;
    if (hasMarkupKey) {
      const mv = validateMarkupInput(rawMarkup, { allowEmpty: true });
      if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
      nextMarkup = mv.markup;
    }
    const contentChanged = tv.text !== m.content;
    const markupChanged = JSON.stringify(nextMarkup || null) !== JSON.stringify(m.replyMarkup || null);
    if (!contentChanged && !markupChanged) return res.status(400).json({ error: 'پیام تغییری نکرده است' });

    const now = Date.now();
    if (contentChanged) {
      m.content = tv.text;
      m.edited = true;
      m.editedAt = now;
    }
    if (hasMarkupKey) {
      if (nextMarkup) m.replyMarkup = nextMarkup;
      else delete m.replyMarkup;
    }
    saveDB();
    const botEdit = {
      content: m.content,
      edited: !!m.edited,
      editedAt: m.editedAt || null,
      replyMarkup: m.replyMarkup ? bots.publicInlineMarkup(m.replyMarkup) : null,
    };
    broadcast({ type: 'message-updated', roomId, id: m.id, botEdit });
    res.json({ ok: true, messageId: m.id, botMessageId: m.botMsgId || null });
  });

  app.post('/api/bot/editMessageReplyMarkup', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-edit-markup:' + bot.username, 120, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const target = resolveRoomTarget(body.roomId, body.chatId, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const roomId = target.roomId;
    const found = findOwnedMessage(roomId, body.messageId !== undefined ? body.messageId : body.message_id, bot.username);
    if (found.error) return res.status(found.status).json({ error: found.error });
    const m = found.msg;
    if (m.kind !== 'text') return res.status(400).json({ error: 'فقط پیام‌های متنی ربات قابل ویرایش هستند' });

    const hasMarkupKey = body.reply_markup !== undefined || body.replyMarkup !== undefined;
    if (!hasMarkupKey) return res.status(400).json({ error: 'reply_markup الزامی است' });
    const rawMarkup = body.reply_markup !== undefined ? body.reply_markup : body.replyMarkup;
    const mv = validateMarkupInput(rawMarkup, { allowEmpty: true });
    if (!mv.ok) return res.status(mv.status || 400).json({ error: mv.error });
    const next = mv.markup;
    if (JSON.stringify(next || null) === JSON.stringify(m.replyMarkup || null)) {
      return res.json({ ok: true, messageId: m.id, unchanged: true });
    }
    if (next) m.replyMarkup = next;
    else delete m.replyMarkup;
    saveDB();
    const publicMarkup = m.replyMarkup ? bots.publicInlineMarkup(m.replyMarkup) : null;
    broadcast({ type: 'message-updated', roomId, id: m.id, botEdit: { replyMarkup: publicMarkup } });
    res.json({ ok: true, messageId: m.id, botMessageId: m.botMsgId || null });
  });

  app.post('/api/bot/deleteMessage', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-delete:' + bot.username, 120, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const target = resolveRoomTarget(body.roomId, body.chatId, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const roomId = target.roomId;
    const found = findOwnedMessage(roomId, body.messageId !== undefined ? body.messageId : body.message_id, bot.username);
    if (found.error) return res.status(found.status).json({ error: found.error });
    const db = getDb();
    const arr = db.messages[roomId] || [];
    const idx = arr.indexOf(found.msg);
    if (idx === -1) return res.status(404).json({ error: 'پیام یافت نشد' });
    db.messageDeletions = db.messageDeletions || [];
    db.messageDeletions.push({ id: 'del-' + crypto.randomUUID(), roomId, msg: arr[idx], deletedBy: bot.username, at: Date.now() });
    if (db.messageDeletions.length > 2000) db.messageDeletions.splice(0, db.messageDeletions.length - 2000);
    const removed = arr[idx];
    arr.splice(idx, 1);
    if (Array.isArray(db.pinned[roomId]) && db.pinned[roomId].includes(removed.id)) {
      db.pinned[roomId] = db.pinned[roomId].filter((x) => x !== removed.id);
      broadcast({ type: 'pinned-updated', roomId, ids: db.pinned[roomId] });
    }
    saveDB();
    broadcast({ type: 'message-deleted', roomId, id: removed.id });
    res.json({ ok: true, messageId: removed.id });
  });

  /* -------------------- human tap → callback query -------------------- */

  app.post('/api/bot-callback/tap', auth, (req, res) => {
    const uname = req.user.username;
    if (!authRateOk('tg-cb-tap:' + uname, 20, 10 * 1000)) {
      return res.status(429).json({ error: 'تعداد کلیک‌ها زیاد است — کمی صبر کن و دوباره تلاش کن' });
    }
    const body = req.body || {};
    const roomId = String(body.roomId || '').slice(0, 100);
    const msgId = String(body.msgId || '').slice(0, 80);
    if (!roomId || !msgId) return res.status(400).json({ error: 'roomId و msgId الزامی است' });
    if (!canAccess(roomId, uname)) return res.status(403).json({ error: 'به این گفتگو دسترسی نداری' });
    const m = findMsg(roomId, msgId);
    if (!m || !m.replyMarkup || typeof m.replyMarkup !== 'object') {
      return res.status(404).json({ error: 'این دکمه دیگر فعال نیست' });
    }
    const db = getDb();
    const bot = db.users.find((u) => u.username === m.from && u.isBot);
    if (!bot) return res.status(404).json({ error: 'فرستندهٔ این پیام ربات نیست' });
    if (!botInRoom(roomId, bot.username)) {
      return res.status(403).json({ error: 'ربات دیگر به این گفتگو دسترسی ندارد' });
    }
    if ((uname === bot.username) || !db.users.some((u) => u.username === uname)) {
      return res.status(403).json({ error: 'دسترسی نداری' });
    }
    const rows = Array.isArray(m.replyMarkup.inline_keyboard) ? m.replyMarkup.inline_keyboard : [];
    const r = Number(body.row), c = Number(body.col);
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || !Array.isArray(rows[r]) || !rows[r][c]) {
      return res.status(404).json({ error: 'دکمه یافت نشد' });
    }
    const btn = rows[r][c];
    if (typeof btn.callback_data !== 'string' || !btn.callback_data) {
      return res.status(400).json({ error: 'این دکمه کال‌بک ندارد' });
    }
    const now = Date.now();
    pruneQueries(now);
    const queryId = 'cbq_' + crypto.randomBytes(12).toString('hex');
    const rec = {
      queryId, bot: bot.username, roomId, msgId: m.id,
      row: r, col: c, data: btn.callback_data,
      from: uname, at: now, expiresAt: now + CALLBACK_TTL_MS,
      status: 'pending', answer: null,
    };
    queries.set(queryId, rec);
    enqueueBotUpdate(bot.username, {
      type: 'callback_query', callback_query_id: queryId, id: queryId,
      from: uname, roomId, messageId: m.id, botMessageId: m.botMsgId || null,
      data: btn.callback_data, row: r, col: c, time: now,
    });
    res.json({ ok: true, queryId, expiresIn: CALLBACK_TTL_MS });
  });

  app.get('/api/bot-callback/answer/:queryId', auth, (req, res) => {
    const uname = req.user.username;
    if (!authRateOk('tg-cb-poll:' + uname, 600, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const id = String(req.params.queryId || '').slice(0, 80);
    const now = Date.now();
    pruneQueries(now);
    const q = queries.get(id);
    if (!q) return res.json({ status: 'expired' });
    if (q.from !== uname) return res.status(403).json({ error: 'این کال‌بک متعلق به تو نیست' });
    if (q.status === 'answered' && q.answer) {
      return res.json({ status: 'answered', text: q.answer.text || '', show_alert: !!q.answer.show_alert, url: q.answer.url || null });
    }
    if (q.status === 'expired' || now > q.expiresAt) {
      q.status = 'expired';
      return res.json({ status: 'expired' });
    }
    return res.json({ status: 'pending', expiresIn: Math.max(0, q.expiresAt - now) });
  });

  /* -------------------- bot answers a callback query -------------------- */

  app.post('/api/bot/answerCallbackQuery', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-answer-cb:' + bot.username, 240, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const rawId = body.callback_query_id !== undefined ? body.callback_query_id : (body.callbackQueryId !== undefined ? body.callbackQueryId : body.queryId);
    const id = String(rawId || '').slice(0, 80);
    if (!id) return res.status(400).json({ error: 'callback_query_id الزامی است' });
    const now = Date.now();
    pruneQueries(now);
    const q = queries.get(id);
    if (!q) return res.status(400).json({ error: 'این کال‌بک یافت نشد یا منقضی شده است' });
    if (q.bot !== bot.username) return res.status(403).json({ error: 'این کال‌بک متعلق به این ربات نیست' });
    if (q.status === 'answered') return res.status(400).json({ error: 'قبلاً به این کال‌بک پاسخ داده شده است' });
    if (q.status === 'expired' || now > q.expiresAt) {
      q.status = 'expired';
      return res.status(400).json({ error: 'مهلت پاسخ به این کال‌بک تمام شده است' });
    }

    let text = '';
    if (body.text !== undefined && body.text !== null && body.text !== '') {
      const tv = readText(body.text, 200, 'متن پاسخ');
      if (tv.error) return res.status(400).json({ error: tv.error });
      text = tv.text;
    }
    const showAlert = body.show_alert === true || body.showAlert === true;
    if (showAlert && !text) return res.status(400).json({ error: 'برای نمایش هشدار، متن پاسخ (text) الزامی است' });

    let url = null;
    if (body.url !== undefined && body.url !== null && body.url !== '') {
      const u = bots.safePublicUrl(String(body.url), { maxLen: L.inlineUrlMax });
      if (!u || u.error) return res.status(400).json({ error: 'آدرس لینک پاسخ نامعتبر است: ' + ((u && u.error) || '') });
      url = u.toString();
    }

    q.status = 'answered';
    q.answeredAt = now;
    q.answer = { text, show_alert: showAlert, url };
    try {
      notifyUser(q.from, { type: 'callback-answer', queryId: id, text, show_alert: showAlert, url });
    } catch (e) { /* best-effort push; the client also polls */ }
    res.json({ ok: true });
  });

  /* Exposed for tests / diagnostics only. */
  registerBotInlineRoutes._queries = queries;
}

module.exports = { registerBotInlineRoutes };
