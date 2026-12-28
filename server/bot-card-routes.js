// VORTEXGRAM — creator-managed bots + card message API (Stage 17 item 7).
//
// Kept in its own module so server.js stays navigable. Every route receives
// its collaborators (auth middlewares, db getter, access checks, broadcast…)
// through `deps`; nothing here reaches into globals.
//
// Security model
// --------------
// * Bot keys are shown exactly once (create / rotate) and only the HMAC hash is
//   stored. Only the creator (or an admin) may rotate/revoke/update a bot.
// * Card payloads are validated by bots.validateCard(): allow-listed keys only,
//   markup stripped, http(s) URLs only, webapp ids allow-listed. External card
//   images are re-hosted through the SSRF-safe image ingest.
// * Card interactions (callback / poll / form / mini-app result) require room
//   access, verify the interaction exists on that specific card, and are
//   projected per viewer before broadcast (never leak other users' answers).
// * Mini-app results only accept data for a webapp button already present on
//   the card, sanitized and bounded by bots.sanitizeWebappData().
'use strict';

const crypto = require('crypto');

function registerBotCardRoutes(app, deps) {
  const {
    bots, getDb, saveDB, broadcast, pushUsers, auth, botAuth, authRateOk,
    canAccess, findMsg, findGroup, memberOf, isGroupAdmin,
    botProfileOf, isBotManager, publicOwnedBot, publicCardView, mintBotKey, botApiKeys,
    botIdempotency, enqueueBotUpdate, botUpdateQueue, ingestImage,
    nextUid, reservedUsernames, historyLimit,
  } = deps;

  const MAX_BOTS_PER_OWNER = 10;

  function findBot(username) {
    const db = getDb();
    const name = String(username || '').toLowerCase();
    return db.users.find((u) => u.username === name && u.isBot) || null;
  }

  function ownerBots(username) {
    const db = getDb();
    return db.users.filter((u) => {
      if (!u.isBot) return false;
      const p = botProfileOf(u.username);
      return !!(p && p.owner === username);
    });
  }

  /* Apply Phase 2 profile fields shared by create + PATCH. */
  function applyProfileFields(prof, body) {
    const L = bots.LIMITS;
    const bounded = (raw, max, multiline) => {
      const stripped = bots.stripMarkup(String(raw === undefined || raw === null ? '' : raw));
      const clean = multiline ? bots.cleanText(stripped, max * 2) : bots.cleanLine(stripped, max * 2);
      if (clean.length > max) return { error: (multiline ? 'توضیحات' : 'توضیح کوتاه') + ' حداکثر ' + max + ' کاراکتر است' };
      return { value: clean };
    };
    if (body.shortDescription !== undefined) {
      const r = bounded(body.shortDescription, L.shortDescriptionMax, false);
      if (r.error) return r;
      prof.shortDescription = r.value;
    }
    if (body.description !== undefined) {
      const r = bounded(body.description, L.descriptionMax, true);
      if (r.error) return r;
      prof.description = r.value;
    }
    if (body.groupPrivacy !== undefined) prof.groupPrivacy = body.groupPrivacy !== false;
    if (body.allowGroups !== undefined) prof.allowGroups = body.allowGroups !== false;
    if (body.menuButton !== undefined) {
      const v = bots.validateMenuButton(body.menuButton);
      if (!v.ok) return { error: v.error };
      prof.menuButton = v.menuButton;
    }
    return null;
  }

  /* -------------------- creator: manage own bots -------------------- */

  app.get('/api/bots/mine', auth, (req, res) => {
    res.json({ bots: ownerBots(req.user.username).map(publicOwnedBot) });
  });

  app.post('/api/bots', auth, async (req, res) => {
    if (!authRateOk('owner-bot-create:' + req.user.username, 8, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const db = getDb();
    const body = req.body || {};
    const username = bots.cleanLine(body.username, bots.LIMITS.botUsernameMax).toLowerCase();
    const displayName = bots.cleanLine(body.displayName, bots.LIMITS.botNameMax);
    const bio = bots.cleanLine(body.bio, bots.LIMITS.botBioMax);
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      return res.status(400).json({ error: 'نام کاربری ربات: ۳ تا ۲۰ حرف انگلیسی کوچک/عدد/_' });
    }
    if (reservedUsernames && reservedUsernames.has(username)) {
      return res.status(409).json({ error: 'این نام کاربری رزرو شده است' });
    }
    if (!displayName || displayName.length < 2) return res.status(400).json({ error: 'نام نمایشی حداقل ۲ حرف' });
    if (db.users.some((u) => u.username.toLowerCase() === username)) {
      return res.status(409).json({ error: 'این نام کاربری قبلا ثبت شده' });
    }
    if (ownerBots(req.user.username).length >= MAX_BOTS_PER_OWNER) {
      return res.status(403).json({ error: `حداکثر ${MAX_BOTS_PER_OWNER} ربات برای هر سازنده مجاز است` });
    }
    const bot = {
      username,
      uid: nextUid(),
      displayName,
      isAdmin: false,
      isBot: true,
      banned: false,
      createdAt: Date.now(),
      avatar: null,
      bio: bio || 'ربات VortexGram',
      activeSkin: 'default',
      profileEffect: 'off',
      profileEffectColor: null,
      profileBg: null,
    };
    db.users.push(bot);
    const prof = botProfileOf(username, { create: true });
    prof.owner = req.user.username;
    prof.commands = bots.validateCommands(body.commands || []);
    prof.commandScopes = { default: prof.commands };
    const pfErr = applyProfileFields(prof, body);
    if (pfErr) {
      db.users = db.users.filter((u) => u.username !== username);
      delete getDb().botProfiles[username];
      return res.status(400).json({ error: pfErr.error });
    }
    prof.webhookUrl = null;
    prof.webhookSecret = null;
    prof.updatedAt = Date.now();
    if (body.avatarUrl !== undefined && body.avatarUrl !== null && String(body.avatarUrl).trim() !== '') {
      const au = bots.safePublicUrl(String(body.avatarUrl), { maxLen: bots.LIMITS.inlineUrlMax });
      if (!au || au.error) {
        db.users = db.users.filter((u) => u.username !== username);
        delete getDb().botProfiles[username];
        return res.status(400).json({ error: 'آدرس عکس ربات نامعتبر است: ' + ((au && au.error) || '') });
      }
      const ing = await ingestImage(au.toString());
      if (ing && ing.error) {
        db.users = db.users.filter((u) => u.username !== username);
        delete getDb().botProfiles[username];
        return res.status(400).json({ error: ing.error });
      }
      if (ing && ing.url) bot.avatar = ing.url;
    }
    const { raw, rec } = mintBotKey(username, body.keyLabel);
    saveDB();
    pushUsers();
    res.status(201).json({
      ok: true,
      bot: publicOwnedBot(bot),
      // Only time the raw key is ever returned; only its HMAC hash is stored.
      apiKey: raw,
      keyPrefix: rec.keyPrefix,
      warning: 'این کلید فقط همین یک‌بار نمایش داده می‌شود. آن را ذخیره کنید.',
    });
  });

  app.patch('/api/bots/:username', auth, async (req, res) => {
    if (!authRateOk('owner-bot-update:' + req.user.username, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const bot = findBot(req.params.username);
    if (!bot) return res.status(404).json({ error: 'ربات یافت نشد' });
    if (!isBotManager(bot.username, req.user)) return res.status(403).json({ error: 'اجازهٔ مدیریت این ربات را نداری' });
    const body = req.body || {};
    const prof = botProfileOf(bot.username, { create: true });
    const updatedAt = Date.now();

    if (body.displayName !== undefined) {
      const dn = bots.cleanLine(bots.stripMarkup(body.displayName), bots.LIMITS.botNameMax);
      if (!dn || dn.length < 2) return res.status(400).json({ error: 'نام نمایشی حداقل ۲ حرف' });
      bot.displayName = dn;
    }
    if (body.bio !== undefined) {
      bot.bio = bots.cleanLine(bots.stripMarkup(body.bio), bots.LIMITS.botBioMax);
    }
    const pfErr = applyProfileFields(prof, body);
    if (pfErr) return res.status(400).json({ error: pfErr.error });
    if (body.avatarUrl !== undefined) {
      if (body.avatarUrl === null || String(body.avatarUrl).trim() === '') {
        bot.avatar = null;
      } else {
        const au = bots.safePublicUrl(String(body.avatarUrl), { maxLen: bots.LIMITS.inlineUrlMax });
        if (!au || au.error) return res.status(400).json({ error: 'آدرس عکس ربات نامعتبر است: ' + ((au && au.error) || '') });
        const ing = await ingestImage(au.toString());
        if (ing && ing.error) return res.status(400).json({ error: ing.error });
        if (ing && ing.url) bot.avatar = ing.url;
      }
    }
    if (body.commands !== undefined) {
      prof.commands = bots.validateCommands(body.commands);
      if (!prof.commandScopes || typeof prof.commandScopes !== 'object' || Array.isArray(prof.commandScopes)) prof.commandScopes = {};
      prof.commandScopes.default = prof.commands;
    }
    if (body.webhookUrl !== undefined) {
      const raw = body.webhookUrl;
      if (raw === null || String(raw).trim() === '') {
        prof.webhookUrl = null;
        prof.webhookSecret = null;
        prof.webhookSecretToken = null;
      } else {
        const u = bots.safePublicUrl(String(raw), { maxLen: bots.LIMITS.webhookUrlMax });
        if (!u || u.error) return res.status(400).json({ error: 'آدرس وب‌هوک نامعتبر است: ' + ((u && u.error) || '') });
        if (u.protocol !== 'https:') return res.status(400).json({ error: 'آدرس وب‌هوک باید با https:// شروع شود' });
        prof.webhookUrl = u.toString();
        if (!prof.webhookSecret) prof.webhookSecret = crypto.randomBytes(24).toString('hex');
      }
    }
    if (body.rotateWebhookSecret === true && prof.webhookUrl) {
      prof.webhookSecret = crypto.randomBytes(24).toString('hex');
    }
    prof.updatedAt = updatedAt;
    saveDB();
    pushUsers();
    res.json({ ok: true, bot: publicOwnedBot(bot) });
  });

  app.post('/api/bots/:username/rotate-key', auth, (req, res) => {
    if (!authRateOk('owner-bot-rotate:' + req.user.username, 20, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const bot = findBot(req.params.username);
    if (!bot) return res.status(404).json({ error: 'ربات یافت نشد' });
    if (!isBotManager(bot.username, req.user)) return res.status(403).json({ error: 'اجازهٔ مدیریت این ربات را نداری' });
    const now = Date.now();
    for (const k of botApiKeys()) {
      if (k.botUsername === bot.username && k.status === 'active') { k.status = 'revoked'; k.revokedAt = now; }
    }
    const { raw, rec } = mintBotKey(bot.username, (req.body || {}).keyLabel);
    saveDB();
    res.json({
      ok: true,
      apiKey: raw,
      keyPrefix: rec.keyPrefix,
      warning: 'کلید قبلی باطل شد. کلید جدید فقط همین یک‌بار نمایش داده می‌شود.',
    });
  });

  app.post('/api/bots/:username/revoke-keys', auth, (req, res) => {
    if (!authRateOk('owner-bot-revoke:' + req.user.username, 20, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const bot = findBot(req.params.username);
    if (!bot) return res.status(404).json({ error: 'ربات یافت نشد' });
    if (!isBotManager(bot.username, req.user)) return res.status(403).json({ error: 'اجازهٔ مدیریت این ربات را نداری' });
    const now = Date.now();
    let n = 0;
    for (const k of botApiKeys()) {
      if (k.botUsername === bot.username && k.status === 'active') { k.status = 'revoked'; k.revokedAt = now; n++; }
    }
    saveDB();
    res.json({ ok: true, revoked: n });
  });

  /* -------------------- bot API (Bearer vxk_…) -------------------- */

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

  app.post('/api/bot/send-card', botAuth, async (req, res) => {
    const db = getDb();
    const bot = req.bot;
    if (!authRateOk('bot-card:' + bot.username, bots.LIMITS.cardRateMax, bots.LIMITS.rateWindowMs)) {
      return res.status(429).json({ error: 'سقف ارسال کارت این ربات تکمیل شد — کمی بعد دوباره تلاش کنید' });
    }
    const body = req.body || {};
    const rawCard = body.card && typeof body.card === 'object' && !Array.isArray(body.card) ? body.card : null;
    if (!rawCard) return res.status(400).json({ error: 'card الزامی است (شیء JSON)' });
    const v = bots.validateCard(rawCard);
    if (!v.ok) return res.status(v.status).json({ error: v.error });
    const card = v.card;
    const idempotencyKey = bots.cleanLine(body.idempotencyKey, bots.LIMITS.idempotencyMax) || null;
    if (idempotencyKey) {
      const prior = botIdempotency.get(bot.username, idempotencyKey);
      if (prior) return res.status(200).json({ ok: true, duplicate: true, ...prior });
    }
    const target = resolveRoomTarget(body.roomId, body.chatId, bot.username);
    if (!target.ok) return res.status(target.status).json({ error: target.error });
    const roomId = target.roomId;

    // Never hotlink: pull the card image through the SSRF-safe ingest and
    // serve it from /uploads (or R2), exactly like bot posts.
    if (card.imageUrl) {
      const ing = await ingestImage(card.imageUrl);
      if (ing && ing.error) return res.status(400).json({ error: ing.error });
      card.imageUrl = ing.url;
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
      kind: 'card',
      card,
      content: card.title || card.text || (card.poll && card.poll.question) || (card.form && card.form.title) || 'کارت',
      reactions: {},
      silent: false,
      time: now,
    };
    if (!db.messages[roomId]) db.messages[roomId] = [];
    db.messages[roomId].push(msg);
    if (db.messages[roomId].length > (historyLimit || 500)) {
      db.messages[roomId].splice(0, db.messages[roomId].length - (historyLimit || 500));
    }
    saveDB();
    broadcast({ type: 'message', message: msg });
    enqueueBotUpdate(bot.username, { type: 'card_sent', roomId, messageId: msg.id, time: now });

    const result = { messageId: msg.id, roomId, time: now };
    if (idempotencyKey) botIdempotency.set(bot.username, idempotencyKey, result);
    res.status(201).json({ ok: true, ...result });
  });

  app.post('/api/bot/set-webhook', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-webhook:' + bot.username, 30, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const prof = botProfileOf(bot.username, { create: true });
    const raw = body.url !== undefined ? body.url : body.webhookUrl;
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      prof.webhookUrl = null;
      prof.webhookSecret = null;
      prof.webhookSecretToken = null;
      prof.updatedAt = Date.now();
      saveDB();
      return res.json({ ok: true, webhookConfigured: false, webhookUrl: null });
    }
    const u = bots.safePublicUrl(String(raw), { maxLen: bots.LIMITS.webhookUrlMax });
    if (!u || u.error) return res.status(400).json({ error: 'آدرس وب‌هوک نامعتبر است: ' + ((u && u.error) || '') });
    if (u.protocol !== 'https:') return res.status(400).json({ error: 'آدرس وب‌هوک باید با https:// شروع شود' });
    let secret = null;
    if (body.secret !== undefined && body.secret !== null && String(body.secret).trim() !== '') {
      secret = bots.cleanLine(body.secret, 128);
      if (secret.length < 8) return res.status(400).json({ error: 'کلید امضای وب‌هوک حداقل ۸ کاراکتر' });
    }
    const rawSecretToken = body.secret_token !== undefined ? body.secret_token : body.secretToken;
    if (rawSecretToken !== undefined && rawSecretToken !== null && String(rawSecretToken) !== '') {
      const st = String(rawSecretToken);
      if (!/^[A-Za-z0-9_-]{1,256}$/.test(st)) {
        return res.status(400).json({ error: 'secret_token فقط شامل A-Z a-z 0-9 _ - و حداکثر ۲۵۶ کاراکتر' });
      }
      prof.webhookSecretToken = st;
    }
    prof.webhookUrl = u.toString();
    prof.webhookSecret = secret || prof.webhookSecret || crypto.randomBytes(24).toString('hex');
    prof.updatedAt = Date.now();
    saveDB();
    res.json({ ok: true, webhookConfigured: true, webhookUrl: prof.webhookUrl, webhookSecret: prof.webhookSecret, secretTokenSet: !!prof.webhookSecretToken });
  });

  app.post('/api/bot/getUpdates', botAuth, (req, res) => {
    const bot = req.bot;
    if (!authRateOk('bot-updates:' + bot.username, 120, 60 * 1000)) {
      return res.status(429).json({ error: 'درخواست زیاد — کمی صبر کن' });
    }
    const body = req.body || {};
    const q = botUpdateQueue(bot.username);
    const offset = Number(body.offset);
    let removed = 0;
    if (Number.isFinite(offset)) {
      while (q.length && Number(q[0].update_id) < offset) { q.shift(); removed++; }
    }
    const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 100);
    if (removed) saveDB();
    res.json({ ok: true, updates: q.slice(0, limit) });
  });

  /* -------------------- card interactions (human user) -------------------- */

  function loadCardForUser(req, res, { allowInlineMsg = false } = {}) {
    const body = req.body || {};
    const rid = String(body.roomId || '');
    const mid = String(body.msgId || '');
    if (!rid || !mid) { res.status(400).json({ error: 'roomId و msgId الزامی است' }); return null; }
    if (!canAccess(rid, req.user.username)) { res.status(403).json({ error: 'دسترسی' }); return null; }
    const m = findMsg(rid, mid);
    const isCard = m && m.kind === 'card' && m.card && typeof m.card === 'object';
    const isInline = allowInlineMsg && m && m.replyMarkup && typeof m.replyMarkup === 'object';
    if (!isCard && !isInline) {
      res.status(404).json({ error: isInline ? 'پیام یافت نشد' : 'کارت یافت نشد' });
      return null;
    }
    return { rid, m, body };
  }

  function broadcastCard(rid, m) {
    broadcast({ type: 'message-updated', roomId: rid, id: m.id, card: m.card });
  }

  app.post('/api/card/callback', auth, (req, res) => {
    if (!authRateOk('card-act:' + req.user.username, 90, 60 * 1000)) return res.status(429).json({ error: 'تلاش زیاد — کمی صبر کن' });
    const ctx = loadCardForUser(req, res);
    if (!ctx) return;
    const { rid, m, body } = ctx;
    const buttons = Array.isArray(m.card.buttons) ? m.card.buttons : [];
    let idx = Number(body.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= buttons.length || !buttons[idx] || buttons[idx].type !== 'callback') {
      idx = buttons.findIndex((b) => b && b.type === 'callback' && String(b.data) === String(body.data == null ? '' : body.data));
    }
    if (idx < 0 || idx >= buttons.length || !buttons[idx] || buttons[idx].type !== 'callback') {
      return res.status(404).json({ error: 'دکمه یافت نشد' });
    }
    if (body.data !== undefined && body.data !== null && String(body.data) !== buttons[idx].data) {
      return res.status(400).json({ error: 'دادهٔ دکمه نامعتبر است' });
    }
    const now = Date.now();
    if (!m.card.callbacks || typeof m.card.callbacks !== 'object' || Array.isArray(m.card.callbacks)) m.card.callbacks = {};
    m.card.callbacks[req.user.username] = { index: idx, data: buttons[idx].data, at: now };
    saveDB();
    broadcastCard(rid, m);
    enqueueBotUpdate(m.from, {
      type: 'callback', from: req.user.username, roomId: rid, msgId: m.id,
      data: buttons[idx].data, buttonIndex: idx, time: now,
    });
    res.json({ ok: true, card: publicCardView(m.card, req.user.username, m.id) });
  });

  app.post('/api/card/vote', auth, (req, res) => {
    if (!authRateOk('card-vote:' + req.user.username, 60, 60 * 1000)) return res.status(429).json({ error: 'تلاش زیاد — کمی صبر کن' });
    const ctx = loadCardForUser(req, res);
    if (!ctx) return;
    const { rid, m, body } = ctx;
    if (!m.card.poll || !Array.isArray(m.card.poll.options)) return res.status(404).json({ error: 'نظرسنجی یافت نشد' });
    const opt = Number(body.option);
    if (!Number.isInteger(opt) || opt < 0 || opt >= m.card.poll.options.length) {
      return res.status(400).json({ error: 'گزینه نامعتبر' });
    }
    if (!m.card.poll.votes || typeof m.card.poll.votes !== 'object' || Array.isArray(m.card.poll.votes)) m.card.poll.votes = {};
    m.card.poll.votes[req.user.username] = opt;
    saveDB();
    broadcastCard(rid, m);
    res.json({ ok: true, poll: m.card.poll, card: publicCardView(m.card, req.user.username, m.id) });
  });

  app.post('/api/card/form', auth, (req, res) => {
    if (!authRateOk('card-form:' + req.user.username, 30, 60 * 1000)) return res.status(429).json({ error: 'تلاش زیاد — کمی صبر کن' });
    const ctx = loadCardForUser(req, res);
    if (!ctx) return;
    const { rid, m, body } = ctx;
    if (!m.card.form || !Array.isArray(m.card.form.fields)) return res.status(404).json({ error: 'فرم یافت نشد' });
    const db = getDb();
    if (!db.cardSubmissions || typeof db.cardSubmissions !== 'object' || Array.isArray(db.cardSubmissions)) db.cardSubmissions = {};
    const subs = db.cardSubmissions[m.id];
    if (subs && subs[req.user.username]) return res.status(409).json({ error: 'شما قبلاً این فرم را ارسال کرده‌اید' });
    const v = bots.validateFormValues(m.card.form, body.values);
    if (!v.ok) return res.status(v.status).json({ error: v.error });
    const now = Date.now();
    db.cardSubmissions[m.id] = db.cardSubmissions[m.id] || {};
    db.cardSubmissions[m.id][req.user.username] = { from: req.user.username, values: v.values, at: now };
    saveDB();
    broadcastCard(rid, m);
    enqueueBotUpdate(m.from, {
      type: 'form_submit', from: req.user.username, roomId: rid, msgId: m.id,
      values: v.values, time: now,
    });
    res.json({ ok: true, card: publicCardView(m.card, req.user.username, m.id) });
  });

  app.post('/api/card/miniapp', auth, (req, res) => {
    if (!authRateOk('card-miniapp:' + req.user.username, 45, 60 * 1000)) return res.status(429).json({ error: 'تلاش زیاد — کمی صبر کن' });
    const ctx = loadCardForUser(req, res, { allowInlineMsg: true });
    if (!ctx) return;
    const { rid, m, body } = ctx;
    const appId = bots.cleanLine(body.app, 24).toLowerCase();
    if (!bots.MINI_APPS.has(appId)) return res.status(400).json({ error: 'مینی‌اپ مجاز نیست' });
    const buttons = Array.isArray(m.card && m.card.buttons) ? m.card.buttons : [];
    const inlineRows = Array.isArray(m.replyMarkup && m.replyMarkup.inline_keyboard) ? m.replyMarkup.inline_keyboard : [];
    const hasInlineApp = inlineRows.some((row) => Array.isArray(row) && row.some((b) => b && b.web_app && b.web_app.app === appId));
    if (!buttons.some((b) => b && b.type === 'webapp' && b.app === appId) && !hasInlineApp) {
      return res.status(403).json({ error: 'این مینی‌اپ روی این کارت فعال نیست' });
    }
    const s = bots.sanitizeWebappData(body.data);
    if (!s.ok) return res.status(400).json({ error: s.error });
    const db = getDb();
    if (!db.miniAppResults || typeof db.miniAppResults !== 'object' || Array.isArray(db.miniAppResults)) db.miniAppResults = {};
    const now = Date.now();
    db.miniAppResults[m.id] = db.miniAppResults[m.id] || {};
    db.miniAppResults[m.id][req.user.username] = { app: appId, data: s.data, at: now };
    saveDB();
    if (m.kind === 'card' && m.card) broadcastCard(rid, m);
    enqueueBotUpdate(m.from, {
      type: 'miniapp_result', from: req.user.username, roomId: rid, msgId: m.id,
      app: appId, data: s.data, time: now,
    });
    res.json({
      ok: true,
      result: { app: appId, data: s.data, at: now },
      ...(m.kind === 'card' && m.card ? { card: publicCardView(m.card, req.user.username, m.id) } : {}),
    });
  });
}

module.exports = { registerBotCardRoutes };
