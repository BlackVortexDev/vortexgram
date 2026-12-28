/* VortexGram — Stage 19 (Phase 2): reply keyboards, ForceReply, bot menu
   button, slash-command palette data and bot identity helpers.

   Loaded after app.js. Everything is DOM-built (no innerHTML with data) and
   reads the same top-level bindings (state, $, doSend, setReply, VXMenu,
   VXBotCards) as the rest of the classic scripts. */
(function () {
  'use strict';

  var S = {
    fetching: {},
    loadingUsers: {},
    lastSentAt: {},
    forceReplyId: null,
    lastKbMsgId: {},
    autoOpenedForceId: null
  };

  function appState() {
    try { if (typeof state !== 'undefined' && state) return state; } catch (e) {}
    return (window.state || {});
  }
  function $(id) { return document.getElementById(id); }
  function toastMsg(m) {
    try { if (typeof toast === 'function') { toast(String(m)); return; } } catch (e) {}
    try { if (window.toastMsg) { window.toastMsg(String(m)); return; } } catch (e) {}
  }
  function botNameConst() {
    try { if (typeof BOT_NAME !== 'undefined') return BOT_NAME; } catch (e) {}
    return 'ربات';
  }
  function botUserConst() {
    try { if (typeof BOT_USERNAME !== 'undefined') return BOT_USERNAME; } catch (e) {}
    return 'vortex_bot';
  }
  function token() {
    var s = appState();
    if (s && s.token) return s.token;
    try { return localStorage.getItem('ft_token') || ''; } catch (e) { return ''; }
  }
  function roomMessages(roomId) {
    var s = appState();
    var r = s && s.rooms && s.rooms[roomId];
    return r && Array.isArray(r.messages) ? r.messages : [];
  }
  function otherOfDm(roomId) {
    if (!roomId || roomId.indexOf('dm:') !== 0) return '';
    var s = appState();
    var me = (s.me && s.me.username) || '';
    var parts = roomId.slice(3).split('|');
    for (var i = 0; i < parts.length; i++) if (parts[i] && parts[i] !== me) return parts[i];
    return '';
  }

  /* ── Bot identity cache (non-admins do not receive state.users) ───────── */
  function botCache() {
    var s = appState();
    if (!s.botUsers || typeof s.botUsers !== 'object') s.botUsers = {};
    return s.botUsers;
  }
  function rememberBot(u) {
    if (!u || !u.username) return;
    var s = appState();
    var cache = botCache();
    cache[u.username] = Object.assign({}, cache[u.username] || {}, u);
    if (u.isBot) {
      s.users = s.users || [];
      var idx = -1;
      for (var i = 0; i < s.users.length; i++) if (s.users[i] && s.users[i].username === u.username) { idx = i; break; }
      if (idx === -1) s.users.push(cache[u.username]);
      else s.users[idx] = Object.assign({}, s.users[idx], cache[u.username]);
      try { if (typeof window.renderRoomHeader === 'function') window.renderRoomHeader(); } catch (e) {}
      try { if (typeof window.buildChatList === 'function') window.buildChatList(); } catch (e) {}
    }
  }
  function cachedUser(username) {
    if (!username) return null;
    var s = appState();
    var cache = botCache();
    if (cache[username]) return cache[username];
    var users = s.users || [];
    for (var i = 0; i < users.length; i++) {
      if (users[i] && users[i].username === username) {
        if (users[i].isBot) return users[i];
        return null;
      }
    }
    if (username === botUserConst()) return { username: username, displayName: botNameConst(), isBot: true };
    return null;
  }
  function isBotName(username) {
    if (!username) return false;
    if (username === botUserConst()) return true;
    var u = cachedUser(username);
    return !!(u && u.isBot);
  }
  function ensureBotUser(username, done) {
    if (!username || username === botUserConst()) return;
    var s = appState();
    var cache = botCache();
    if (cache[username]) { if (typeof done === 'function') done(cache[username]); return; }
    var users = s.users || [];
    for (var i = 0; i < users.length; i++) {
      if (users[i] && users[i].username === username) {
        if (users[i].isBot) { cache[username] = users[i]; if (typeof done === 'function') done(users[i]); }
        return;
      }
    }
    if (S.loadingUsers[username]) return;
    S.loadingUsers[username] = true;
    fetch('/api/user/' + encodeURIComponent(username), { headers: { Authorization: 'Bearer ' + token() } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        S.loadingUsers[username] = false;
        if (!d || !d.u) return;
        cache[username] = d.u;
        if (d.u.isBot) {
          rememberBot(d.u);
          if (typeof done === 'function') done(d.u);
        }
      })
      .catch(function () { S.loadingUsers[username] = false; });
  }
  /* Detect bot senders in a room (fromBot flag or any bot markup) and warm
     the identity cache so headers and the chat list show the real name/photo. */
  function ensureForRoom(roomId) {
    if (!roomId) return;
    var others = {};
    if (roomId.indexOf('dm:') === 0) {
      var o = otherOfDm(roomId);
      var contacts = {};
      try { if (typeof getContacts === 'function') contacts = getContacts() || {}; } catch (e) {}
      /* A bot DM never becomes a contact (see app.js onNewMessage/openDM), so
         only non-contact DM partners need the one-time identity probe. */
      if (o && o !== botUserConst() && !contacts[o]) others[o] = true;
    }
    var msgs = roomMessages(roomId);
    for (var i = msgs.length - 1; i >= 0 && i >= msgs.length - 60; i--) {
      var m = msgs[i];
      if (!m) continue;
      if (m.fromBot || m.replyMarkup || m.botMsgId) { if (m.from) others[m.from] = true; }
    }
    Object.keys(others).forEach(function (u) { ensureBotUser(u); });
  }

  /* ── Commands / menu button cache ─────────────────────────────────────── */
  function roomBots(roomId) {
    var s = appState();
    var store = s.botCommands || (s.botCommands = {});
    var rec = store[roomId];
    return rec && Array.isArray(rec.bots) ? rec.bots : [];
  }
  function commandsFor(roomId) {
    if (!roomId) return [];
    ensureCommands(roomId);
    return roomBots(roomId);
  }
  function botForRoom(roomId) {
    if (!roomId || roomId.indexOf('dm:') !== 0) return null;
    var other = otherOfDm(roomId);
    if (!other) return null;
    var bots = roomBots(roomId);
    for (var i = 0; i < bots.length; i++) if (bots[i] && bots[i].username === other) return bots[i];
    return null;
  }
  function ensureCommands(roomId, force) {
    if (!roomId || roomId.indexOf('dm:') !== 0 && roomId.indexOf('group:') !== 0) return;
    var s = appState();
    var store = s.botCommands || (s.botCommands = {});
    var rec = store[roomId];
    var fresh = rec && (Date.now() - (rec.at || 0) < 15000);
    if (!force && fresh) return;
    if (S.fetching[roomId] && !force) return;
    S.fetching[roomId] = true;
    fetch('/api/bot-commands?roomId=' + encodeURIComponent(roomId), { headers: { Authorization: 'Bearer ' + token() } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        S.fetching[roomId] = false;
        if (d && Array.isArray(d.bots)) {
          store[roomId] = { at: Date.now(), bots: d.bots };
          if (s.room === roomId) refresh(roomId);
          else syncComposerButtons(roomId);
        }
      })
      .catch(function () { S.fetching[roomId] = false; });
  }

  /* ── Derive active reply markup from room history ─────────────────────── */
  function dismissedMap() {
    var s = appState();
    if (!s.botKbDismissed || typeof s.botKbDismissed !== 'object') s.botKbDismissed = {};
    return s.botKbDismissed;
  }
  function hiddenMap() {
    var s = appState();
    if (!s.botKbHidden || typeof s.botKbHidden !== 'object') s.botKbHidden = {};
    return s.botKbHidden;
  }
  function derive(roomId) {
    var msgs = roomMessages(roomId);
    var me = (appState().me && appState().me.username) || '';
    var lastUserTime = S.lastSentAt[roomId] || 0;
    for (var i = msgs.length - 1; i >= 0; i--) {
      var m0 = msgs[i];
      if (m0 && m0.from === me && (m0.time || 0) > lastUserTime) lastUserTime = m0.time || 0;
    }
    var keyboardMsg = null, forceMsg = null, cleared = false;
    var dismissed = dismissedMap();
    for (var j = msgs.length - 1; j >= 0; j--) {
      var m = msgs[j];
      if (!m || !m.replyMarkup || typeof m.replyMarkup !== 'object') continue;
      var rm = m.replyMarkup;
      if (rm.remove_keyboard === true) { cleared = true; break; }
      if (Array.isArray(rm.keyboard)) {
        keyboardMsg = m;
        break;
      }
      if (rm.force_reply === true) {
        if (!forceMsg) forceMsg = m;
      }
      /* inline keyboards and other markups do not affect the reply keyboard */
    }
    if (cleared) keyboardMsg = null;
    if (keyboardMsg) {
      var kr = keyboardMsg.replyMarkup;
      if (kr.one_time_keyboard === true) {
        if (dismissed[roomId] === keyboardMsg.id || (lastUserTime && lastUserTime > (keyboardMsg.time || 0))) {
          keyboardMsg = null;
        }
      }
    }
    if (forceMsg) {
      var ft = forceMsg.time || 0;
      if (S.answeredForce && S.answeredForce[roomId] === forceMsg.id) forceMsg = null;
      else if (lastUserTime && lastUserTime >= ft) forceMsg = null;
    }
    return { keyboardMsg: keyboardMsg, forceMsg: forceMsg };
  }

  /* ── DOM: dock + composer buttons ─────────────────────────────────────── */
  function ensureDock() {
    var el = $('reply-kb');
    if (el) return el;
    var comp = $('composer');
    if (!comp || !comp.parentNode) return null;
    el = document.createElement('div');
    el.id = 'reply-kb';
    el.className = 'vx-rkb hidden';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'صفحه‌کلید ربات');
    comp.parentNode.insertBefore(el, comp);
    return el;
  }
  /* The Telegram-parity layout floats #composer with position:absolute at the
     bottom of #conv-main. Keep the in-flow dock's bottom margin in sync with
     the real composer height (textarea growth included) so they never overlap. */
  var _dockRO = null;
  function positionDock() {
    var dock = $('reply-kb');
    if (!dock || dock.classList.contains('hidden')) return;
    var comp = $('composer');
    var host = dock.parentElement;
    if (!comp || !host) return;
    var hr = host.getBoundingClientRect();
    var cr = comp.getBoundingClientRect();
    if (!cr.height) return;
    var gap = Math.max(6, Math.round(hr.bottom - cr.top + 6));
    try { dock.style.setProperty('--vx-rkb-mb', gap + 'px'); } catch (e) {}
  }
  function observeComposer() {
    var comp = $('composer');
    if (!comp || _dockRO || typeof ResizeObserver !== 'function') return;
    try {
      _dockRO = new ResizeObserver(function () { positionDock(); });
      _dockRO.observe(comp);
    } catch (e) { _dockRO = null; }
  }
  function buttonKind(b) {
    if (b.request_contact === true) return 'contact';
    if (b.request_location === true) return 'location';
    if (b.request_poll && typeof b.request_poll === 'object') return 'poll';
    if (b.web_app && typeof b.web_app === 'object' && b.web_app.app) return 'web_app';
    return 'text';
  }
  function renderDock(roomId, keyboardMsg) {
    var dock = ensureDock();
    if (!dock) return;
    var toggle = $('composer-kb-toggle');
    var rm = keyboardMsg ? (keyboardMsg.replyMarkup || {}) : null;
    var persistent = !!(rm && rm.is_persistent === true);
    if (keyboardMsg) {
      if (S.lastKbMsgId[roomId] !== keyboardMsg.id) {
        S.lastKbMsgId[roomId] = keyboardMsg.id;
        delete hiddenMap()[roomId];
      }
    } else {
      delete S.lastKbMsgId[roomId];
    }
    var hidden = keyboardMsg && !persistent && !!hiddenMap()[roomId];
    if (toggle) {
      var hasToggle = !!keyboardMsg && !persistent;
      toggle.classList.toggle('hidden', !hasToggle);
      if (hasToggle) {
        toggle.setAttribute('aria-expanded', hidden ? 'false' : 'true');
        toggle.setAttribute('aria-label', hidden ? 'نمایش صفحه‌کلید ربات' : 'پنهان کردن صفحه‌کلید ربات');
        toggle.title = hidden ? 'نمایش صفحه‌کلید ربات' : 'پنهان کردن صفحه‌کلید ربات';
        toggle.dataset.room = roomId;
      }
    }
    if (!keyboardMsg || hidden) {
      dock.classList.add('hidden');
      dock.replaceChildren();
      return;
    }
    var rows = Array.isArray(rm.keyboard) ? rm.keyboard : [];
    var frag = document.createDocumentFragment();
    rows.forEach(function (row) {
      if (!Array.isArray(row) || !row.length) return;
      var rowEl = document.createElement('div');
      rowEl.className = 'vx-rkb-row';
      rowEl.style.setProperty('--vx-rkb-cols', String(Math.max(1, row.length)));
      row.forEach(function (b) {
        if (!b || typeof b !== 'object') return;
        var kind = buttonKind(b);
        var label = String(b.text === undefined || b.text === null ? '' : b.text);
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vx-rkb-btn';
        btn.dataset.act = kind;
        btn.title = label;
        btn.setAttribute('aria-label', label);
        var span = document.createElement('span');
        span.className = 'vx-rkb-txt';
        span.textContent = label || '…';
        btn.appendChild(span);
        btn.addEventListener('click', function () { onKeyboardButton(roomId, b, keyboardMsg); });
        rowEl.appendChild(btn);
      });
      if (rowEl.childNodes.length) frag.appendChild(rowEl);
    });
    dock.replaceChildren(frag);
    dock.classList.toggle('hidden', !dock.childNodes.length);
    if (!dock.classList.contains('hidden')) {
      observeComposer();
      positionDock();
      try { requestAnimationFrame(positionDock); } catch (e) {}
    }
  }
  function setPlaceholder(text) {
    var inp = $('composer-input');
    if (!inp) return;
    inp.placeholder = text || 'پیام بنویس...';
  }
  function syncComposerButtons(roomId) {
    var menuBtn = $('composer-bot-menu');
    if (!menuBtn) return;
    var cur = appState().room || roomId || '';
    var bot = botForRoom(cur);
    var show = !!bot;
    menuBtn.classList.toggle('hidden', !show);
    if (show) {
      var label = (bot.menuButton && bot.menuButton.text) || 'منو';
      menuBtn.setAttribute('aria-label', 'منوی ' + (bot.displayName || bot.username) + ' — ' + label);
      menuBtn.title = label;
      menuBtn.dataset.bot = bot.username;
    } else {
      delete menuBtn.dataset.bot;
    }
  }

  /* ── Public refresh entry point ───────────────────────────────────────── */
  function refresh(roomId, opts) {
    opts = opts || {};
    if (!roomId) return;
    if (!opts.noFetch) ensureForRoom(roomId);
    if (!opts.noFetch) ensureCommands(roomId);
    var d = derive(roomId);
    var ph = '';
    if (d.keyboardMsg && d.keyboardMsg.replyMarkup && d.keyboardMsg.replyMarkup.input_field_placeholder) ph = d.keyboardMsg.replyMarkup.input_field_placeholder;
    else if (d.forceMsg && d.forceMsg.replyMarkup && d.forceMsg.replyMarkup.input_field_placeholder) ph = d.forceMsg.replyMarkup.input_field_placeholder;
    setPlaceholder(ph);

    /* ForceReply: point the reply bar at the bot's message until answered. */
    if (d.forceMsg) {
      var curReply = appState().replyTo;
      if (!curReply || curReply.id !== d.forceMsg.id) {
        try { if (typeof setReply === 'function') setReply(d.forceMsg); } catch (e) {}
      }
      S.forceReplyId = d.forceMsg.id;
    } else if (S.forceReplyId) {
      var curReply2 = appState().replyTo;
      if (curReply2 && curReply2.id === S.forceReplyId) {
        try { if (typeof setReply === 'function') setReply(null); } catch (e) {}
      }
      S.forceReplyId = null;
    }

    renderDock(roomId, d.keyboardMsg);
    syncComposerButtons(roomId);
  }

  /* ── Reply keyboard button actions ────────────────────────────────────── */
  function askConsent(title, lines, confirmLabel, onConfirm) {
    var BC = window.VXBotCards;
    if (BC && typeof BC.showDialog === 'function') {
      BC.showDialog({ title: title, lines: lines || [], confirmLabel: confirmLabel || 'تأیید', cancelLabel: 'لغو', onConfirm: onConfirm });
    } else if (window.confirm(title)) {
      try { onConfirm(); } catch (e) {}
    }
  }
  function replyRefForSend() {
    var rt = appState().replyTo;
    if (!rt) return null;
    var snippet = '';
    try { if (typeof replySummaryText === 'function') snippet = replySummaryText(rt) || ''; } catch (e) {}
    var kind = undefined;
    try { if (typeof replyMediaLabel === 'function') kind = replyMediaLabel(rt) || undefined; } catch (e) {}
    return { id: rt.id, name: rt.from || '', snippet: snippet, kind: kind };
  }
  function sendTextNow(text) {
    var s = appState();
    if (!s.room) return;
    var content = String(text || '');
    if (!content.trim()) return;
    var m = { kind: 'text', content: content };
    var rt = replyRefForSend();
    if (rt) m.replyTo = rt;
    try {
      if (typeof doSend === 'function') doSend(m, { skipThrottle: true });
      else if (s.ws && s.ws.readyState === 1) s.ws.send(JSON.stringify(Object.assign({ type: 'message', roomId: s.room }, m)));
    } catch (e) {}
    try { if (typeof setReply === 'function') setReply(null); } catch (e) {}
  }
  function sendOwnContact() {
    var s = appState();
    var me = s.me || {};
    var name = me.displayName || me.username || 'من';
    var contact = { username: me.username || '', name: name };
    var m = { kind: 'contact', contact: contact, content: String(name) };
    var rt = replyRefForSend();
    if (rt) m.replyTo = rt;
    try {
      if (typeof doSend === 'function') doSend(m, { skipThrottle: true });
      else if (s.ws && s.ws.readyState === 1) s.ws.send(JSON.stringify(Object.assign({ type: 'message', roomId: s.room }, m)));
    } catch (e) {}
    try { if (typeof setReply === 'function') setReply(null); } catch (e) {}
  }
  function sendLocationNow() {
    if (typeof handleLocationShare === 'function') {
      try { handleLocationShare(); return; } catch (e) {}
    }
    if (window.VXMapOpenPicker) {
      try {
        window.VXMapOpenPicker({ onPick: function (p) {
          try { if (typeof doSend === 'function') doSend({ kind: 'location', lat: p.lat, lng: p.lon, label: p.label || '' }, { skipThrottle: true }); } catch (e) {}
        } });
      } catch (e) {}
    }
  }
  function markOneTime(roomId, kbMsg) {
    if (!kbMsg || !kbMsg.replyMarkup || kbMsg.replyMarkup.one_time_keyboard !== true) return;
    dismissedMap()[roomId] = kbMsg.id;
  }
  function onKeyboardButton(roomId, b, kbMsg) {
    var kind = buttonKind(b);
    markOneTime(roomId, kbMsg);
    var bot = botForRoom(roomId);
    var botUsername = bot ? bot.username : otherOfDm(roomId);
    if (kind === 'contact') {
      askConsent('اشتراک مخاطب', ['مخاطب حساب خودت (نام و نام کاربری) برای ربات ارسال شود؟'], 'اشتراک', sendOwnContact);
    } else if (kind === 'location') {
      askConsent('اشتراک موقعیت مکانی', ['موقعیت مکانی انتخاب‌شده برای ربات ارسال شود؟'], 'اشتراک', sendLocationNow);
    } else if (kind === 'poll') {
      askConsent('ساخت نظرسنجی', ['یک نظرسنجی بساز و برای ربات بفرست.'], 'ادامه', function () {
        try { if (typeof createPollComposer === 'function') createPollComposer(); } catch (e) {}
      });
    } else if (kind === 'web_app') {
      var appId = String(b.web_app && b.web_app.app || '').toLowerCase();
      askConsent('باز کردن مینی‌اپ', ['مینی‌اپ ایزوله باز شود؟ داده فقط با تأیید تو برای ربات فرستاده می‌شود.'], 'باز کردن', function () {
        try {
          if (window.VXBotCards && window.VXBotCards.openMiniApp) {
            window.VXBotCards.openMiniApp(appId, { botUsername: botUsername, roomId: roomId, context: 'reply_keyboard' });
          }
        } catch (e) {}
      });
    } else {
      sendTextNow(b.text || '');
    }
    refresh(roomId, { noFetch: true });
  }

  /* Called by app.js doSend right after a user message is handed to the socket. */
  function onUserMessageSent(roomId) {
    if (!roomId) return;
    S.lastSentAt[roomId] = Date.now();
    var d = derive(roomId);
    if (d.keyboardMsg && d.keyboardMsg.replyMarkup && d.keyboardMsg.replyMarkup.one_time_keyboard === true) {
      dismissedMap()[roomId] = d.keyboardMsg.id;
    }
    if (S.forceReplyId) {
      if (!S.answeredForce) S.answeredForce = {};
      S.answeredForce[roomId] = S.forceReplyId;
      var reply = appState().replyTo;
      if (reply && reply.id === S.forceReplyId) {
        try { if (typeof setReply === 'function') setReply(null); } catch (e) {}
      }
      S.forceReplyId = null;
    }
    refresh(roomId, { noFetch: true });
  }

  /* ── Toggle + bot menu button wiring ──────────────────────────────────── */
  function toggleDock() {
    var s = appState();
    var rid = s.room;
    if (!rid) return;
    var hidden = hiddenMap();
    hidden[rid] = !hidden[rid];
    refresh(rid, { noFetch: true });
  }
  function insertIntoComposer(text) {
    var inp = $('composer-input');
    if (!inp) return;
    inp.value = String(text || '');
    try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
    try { inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
  }
  function openBotMenu(roomId, anchor) {
    var bots = roomBots(roomId);
    var bot = bots[0] || null;
    if (!bot) { toastMsg('ربات در این گفتگو نیست'); return; }
    var mb = bot.menuButton && typeof bot.menuButton === 'object' ? bot.menuButton : null;
    if (mb && mb.type === 'web_app' && mb.web_app && mb.web_app.app) {
      var appId = String(mb.web_app.app).toLowerCase();
      askConsent('باز کردن مینی‌اپ', ['مینی‌اپ ایزوله «' + appId + '» باز شود؟ داده فقط با تأیید تو برای ربات فرستاده می‌شود.'], 'باز کردن', function () {
        try {
          if (window.VXBotCards && window.VXBotCards.openMiniApp) {
            window.VXBotCards.openMiniApp(appId, { botUsername: bot.username, roomId: roomId, context: 'menu_button' });
          }
        } catch (e) {}
      });
      return;
    }
    var cmds = Array.isArray(bot.commands) ? bot.commands : [];
    if (!cmds.length) { toastMsg('این ربات هنوز دستوری ثبت نکرده است'); return; }
    if (!window.VXMenu || typeof window.VXMenu.open !== 'function') return;
    var isGroup = roomId.indexOf('group:') === 0;
    function menuSafe(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
      });
    }
    var items = cmds.map(function (c) {
      var name = String(c && c.name || '').toLowerCase();
      var desc = String(c && c.description || '');
      return {
        id: 'bot_cmd_' + name,
        label: menuSafe('/' + name + (desc ? ' — ' + desc : '')),
        onSelect: function () { insertIntoComposer((isGroup ? '/' + name + '@' + bot.username : '/' + name) + ' '); }
      };
    });
    window.VXMenu.open({
      id: 'bot-menu',
      anchor: anchor || $('composer-bot-menu'),
      ariaLabel: (mb && mb.type === 'commands' && mb.text) || 'منوی ربات',
      items: items
    });
  }
  function init() {
    var toggle = $('composer-kb-toggle');
    if (toggle) toggle.addEventListener('click', toggleDock);
    var menu = $('composer-bot-menu');
    if (menu) menu.addEventListener('click', function () { openBotMenu(appState().room, menu); });
    window.addEventListener('resize', positionDock);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();

  window.VXBotReply = {
    refresh: refresh,
    onUserMessageSent: onUserMessageSent,
    commandsFor: commandsFor,
    ensureCommands: ensureCommands,
    botForRoom: botForRoom,
    openBotMenu: openBotMenu,
    cachedUser: cachedUser,
    rememberBot: rememberBot,
    ensureBotUser: ensureBotUser,
    ensureForRoom: ensureForRoom,
    isBotName: isBotName,
    toggleDock: toggleDock,
    _derive: derive,
    _state: S
  };
})();
