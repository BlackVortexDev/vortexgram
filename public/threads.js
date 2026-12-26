/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — threaded replies + live reaction activity (Stage 7).

   - Thread panel: glass side sheet (≥768px) / bottom sheet on phones, opened
     from the reply-count chip, the message action rail or the context menu.
     Replies live in the same room history (`replyTo` + server-derived
     `threadRootId`) so they stay compatible with the existing chat stream,
     delete/edit/reactions and history sync.
   - Live: incoming reactions from other users trigger a lightweight activity
     pill + bubble ripple (the reaction itself still animates through the
     existing bubble burst); thread replies, edits and typing update the open
     panel in real time over the existing WebSocket.
   - All dynamic text is written with textContent; only static icon markup
     from public/icons.js goes through innerHTML.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var S = {
    inited: false, open: false, rid: '', rootId: '', root: null, rootDeleted: false,
    replies: [], loading: false, error: '', focusBefore: null, typing: {},
    typingTimers: {}, seq: 0, lastUpdate: 0, sending: false, lockPrev: '', fetchSeq: 0,
  };
  var E = {};

  /* ───────────────────────────── helpers ───────────────────────────── */

  function reduced() {
    try {
      if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
      if (document.documentElement.classList.contains('vx-liq-off')) return true;
      if (window.VXDesign && window.VXDesign.animations === false) return true;
    } catch (e) {}
    return false;
  }
  function haptic(ms) {
    if (reduced()) return;
    try { if (navigator.vibrate) navigator.vibrate(ms || 6); } catch (e) {}
  }
  function appState() { try { return state; } catch (e) { return null; } }
  function token() {
    var s = appState();
    if (s && s.token) return s.token;
    try { return localStorage.getItem('ft_token') || ''; } catch (e) { return ''; }
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function icn(name) {
    try { if (typeof ic === 'function') return ic(name); } catch (e) {}
    return '';
  }
  function iconSpan(name, cls) {
    var s = el('span', cls || 'vx-th-ico');
    var html = icn(name);
    if (html) s.innerHTML = html;
    return s;
  }
  function runIcons(scope) {
    try {
      if (typeof applyIcons === 'function') applyIcons(scope);
      else if (window.lucide) window.lucide.createIcons();
    } catch (e) {}
  }
  function faNum(n) { try { return Number(n || 0).toLocaleString('fa-IR'); } catch (e) { return String(n || 0); } }
  function fmtTime(t) {
    try { if (typeof fmt === 'function') return fmt(t); } catch (e) {}
    try {
      var d = new Date(t);
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    } catch (e) { return ''; }
  }
  function safePreview(m) {
    if (!m) return '';
    try {
      if (typeof previewText === 'function') {
        var p = previewText(m);
        if (p) return p;
      }
    } catch (e) {}
    if (m.kind === 'image') return '📷 تصویر';
    if (m.kind === 'gif') return '🎞 GIF';
    if (m.kind === 'video') return '🎬 ویدیو';
    if (m.kind === 'voice') return '🎤 پیام صوتی';
    if (m.kind === 'file') return '📎 فایل' + (m.name ? ': ' + m.name : '');
    if (m.kind === 'sticker') return 'استیکر';
    return String(m.content || m.title || m.name || '');
  }
  function displayNameOf(username) {
    var s = appState();
    var u = s && Array.isArray(s.users) ? s.users.find(function (x) { return x.username === username; }) : null;
    return (u && (u.displayName || u.username)) || username || 'کاربر';
  }
  function senderName(m, mineLabel) {
    if (!m) return '';
    var s = appState();
    if (s && s.me && m.from && m.from === s.me.username) return mineLabel || 'شما';
    var u = s && Array.isArray(s.users) ? s.users.find(function (x) { return x.username === m.from; }) : null;
    return (u && (u.displayName || u.username)) || m.fromName || m.from || 'کاربر';
  }
  function makeAvatar(m) {
    var wrap = el('div', 'vx-th-avwrap');
    try {
      if (typeof avatarEl === 'function') {
        var u = { username: m && m.from, displayName: (m && m.fromName) || displayNameOf(m && m.from), avatar: m && m.fromAvatar };
        wrap.appendChild(avatarEl(u, 'sm'));
        return wrap;
      }
    } catch (e) {}
    wrap.appendChild(el('span', 'vx-th-av', (senderName(m) || '?').charAt(0)));
    return wrap;
  }
  function apiCall(path, opts) {
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(path, { method: opts.method || 'GET', headers: headers, cache: 'no-store' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, data: d || {} }; });
    });
  }
  function say(msg) {
    try { if (typeof window.toast === 'function') { window.toast(msg); return; } } catch (e) {}
  }

  /* ───────────────────────────── data helpers ───────────────────────────── */

  function roomMessages(rid) {
    var s = appState();
    var r = s && s.rooms ? s.rooms[rid] : null;
    return r && Array.isArray(r.messages) ? r.messages : [];
  }
  function threadKeyOf(m) {
    if (!m) return '';
    return m.threadRootId || (m.replyTo && m.replyTo.id) || m.replyToId || '';
  }
  function localRoot(rid, rootId) {
    return roomMessages(rid).find(function (x) { return x && x.id === rootId; }) || null;
  }
  function localReplies(rid, rootId) {
    return roomMessages(rid).filter(function (x) {
      return x && x.id !== rootId && threadKeyOf(x) === rootId;
    });
  }
  function findReply(id) {
    for (var i = 0; i < S.replies.length; i++) if (S.replies[i] && S.replies[i].id === id) return S.replies[i];
    return null;
  }
  function resyncMessage(id) {
    if (!S.open) return;
    var live = roomMessages(S.rid).find(function (x) { return x && x.id === id; });
    if (!live) return;
    if (id === S.rootId) {
      S.root = Object.assign({}, S.root || {}, live);
      S.rootDeleted = false;
      renderRoot();
    } else {
      var r = findReply(id);
      if (r) { Object.assign(r, live); renderReplies({ keepScroll: true }); }
    }
    S.lastUpdate = Date.now();
  }

  /* ───────────────────────────── DOM construction ───────────────────────────── */

  function build() {
    var scrim = el('div', 'vx-thread-scrim hidden');
    scrim.setAttribute('aria-hidden', 'true');

    var panel = el('aside', 'vx-thread-panel hidden');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'رشتهٔ پاسخ‌ها');
    panel.setAttribute('aria-hidden', 'true');
    panel.tabIndex = -1;

    var head = el('header', 'vx-thread-head');
    var titleWrap = el('div', 'vx-thread-title-wrap');
    titleWrap.appendChild(iconSpan('message-square', 'vx-thread-headico'));
    var titles = el('div', 'vx-thread-titles');
    titles.appendChild(el('div', 'vx-thread-title', 'رشتهٔ پاسخ‌ها'));
    var sub = el('div', 'vx-thread-sub', '');
    sub.setAttribute('aria-live', 'polite');
    titles.appendChild(sub);
    titleWrap.appendChild(titles);
    head.appendChild(titleWrap);

    var closeBtn = el('button', 'vx-thread-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'بستن رشته');
    closeBtn.appendChild(iconSpan('x', 'vx-th-ico'));
    head.appendChild(closeBtn);
    panel.appendChild(head);

    var body = el('div', 'vx-thread-body');
    var root = el('section', 'vx-thread-root');
    root.setAttribute('aria-label', 'پیام اصلی');
    body.appendChild(root);
    var sep = el('div', 'vx-thread-sep');
    sep.appendChild(el('span', 'vx-thread-sep-txt', 'پاسخ‌ها'));
    body.appendChild(sep);
    var list = el('div', 'vx-thread-list');
    list.setAttribute('role', 'log');
    list.setAttribute('aria-live', 'polite');
    list.setAttribute('aria-relevant', 'additions text');
    body.appendChild(list);
    var typing = el('div', 'vx-thread-typing');
    typing.hidden = true;
    body.appendChild(typing);
    panel.appendChild(body);

    var form = el('form', 'vx-thread-composer');
    form.setAttribute('novalidate', 'novalidate');
    var input = el('textarea', 'vx-thread-input');
    input.rows = 1;
    input.placeholder = 'پاسخ در رشته…';
    input.setAttribute('aria-label', 'پاسخ در رشته');
    input.setAttribute('enterkeyhint', 'send');
    input.setAttribute('maxlength', '4000');
    form.appendChild(input);
    var send = el('button', 'vx-thread-send');
    send.type = 'submit';
    send.setAttribute('aria-label', 'ارسال پاسخ');
    send.disabled = true;
    send.appendChild(iconSpan('send', 'vx-th-ico'));
    form.appendChild(send);
    panel.appendChild(form);

    var note = el('div', 'vx-thread-note');
    note.setAttribute('role', 'status');
    note.setAttribute('aria-live', 'polite');
    panel.appendChild(note);

    document.body.appendChild(scrim);
    document.body.appendChild(panel);

    E = { scrim: scrim, panel: panel, head: head, sub: sub, closeBtn: closeBtn, body: body, root: root, sep: sep, list: list, typing: typing, form: form, input: input, send: send, note: note, liveLayer: null };

    closeBtn.addEventListener('click', function () { closeThread(true); });
    scrim.addEventListener('click', function () { closeThread(true); });
    panel.addEventListener('click', function (e) { e.stopPropagation(); });
    form.addEventListener('submit', function (e) { e.preventDefault(); sendReply(); });
    input.addEventListener('input', function () {
      autoResize();
      syncSendBtn();
      sendThreadTyping(true);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendReply();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeThread(true);
      }
    });
    panel._vxClose = function () { closeThread(true); };
    runIcons(panel);
  }

  function autoResize() {
    if (!E.input) return;
    try {
      E.input.style.height = 'auto';
      E.input.style.height = Math.min(E.input.scrollHeight, 118) + 'px';
    } catch (e) {}
  }
  function syncSendBtn() {
    if (!E.send || !E.input) return;
    E.send.disabled = S.sending || !String(E.input.value || '').trim();
  }
  function setNote(text) {
    if (E.note) E.note.textContent = text || '';
  }

  /* ───────────────────────────── rendering ───────────────────────────── */

  function buildReactions(m) {
    var rs = m && m.reactions && typeof m.reactions === 'object' && !Array.isArray(m.reactions) ? m.reactions : null;
    if (!rs) return null;
    var keys = Object.keys(rs).filter(function (k) { return Array.isArray(rs[k]) ? rs[k].length > 0 : !!rs[k]; });
    if (!keys.length) return null;
    var s = appState();
    var me = s && s.me ? s.me.username : '';
    var row = el('div', 'vx-th-reacts');
    keys.forEach(function (emoji) {
      var users = Array.isArray(rs[emoji]) ? rs[emoji] : [rs[emoji]];
      if (!users.length) return;
      var mine = users.indexOf(me) >= 0;
      var b = el('button', 'vx-th-reac' + (mine ? ' mine' : ''));
      b.type = 'button';
      b.dataset.em = emoji;
      b.setAttribute('aria-label', (mine ? 'برداشتن واکنش ' : 'واکنش ') + emoji + ' (' + users.length + ')');
      b.appendChild(el('span', 'vx-th-reac-em', emoji));
      b.appendChild(el('span', 'vx-th-reac-count', faNum(users.length)));
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var s2 = appState();
        var rid = S.rid || (s2 && s2.room) || '';
        var live = rid ? roomMessages(rid).find(function (x) { return x && x.id === m.id; }) : null;
        try {
          if (typeof toggleReaction === 'function') {
            var p = toggleReaction(m.id, emoji, rid, live || m);
            if (p && typeof p.then === 'function') p.then(function () { resyncMessage(m.id); }).catch(function () {});
          }
        } catch (e) {}
        setTimeout(function () { if (S.open) resyncMessage(m.id); }, 180);
        haptic(5);
      });
      var whoPress = null;
      var openWho = function (ev) {
        if (ev) { ev.preventDefault(); ev.stopPropagation(); }
        try { if (window.VXReactions && window.VXReactions.showWho) window.VXReactions.showWho(m, emoji); } catch (e) {}
      };
      b.addEventListener('contextmenu', openWho);
      b.addEventListener('touchstart', function () { whoPress = setTimeout(function () { whoPress = null; openWho(); haptic(8); }, 450); }, { passive: true });
      b.addEventListener('touchend', function () { if (whoPress) { clearTimeout(whoPress); whoPress = null; } }, { passive: true });
      b.addEventListener('touchmove', function () { if (whoPress) { clearTimeout(whoPress); whoPress = null; } }, { passive: true });
      row.appendChild(b);
    });
    return row;
  }

  function buildMessage(m, isRoot) {
    var s = appState();
    var mine = !!(s && s.me && m && m.from === s.me.username);
    var row = el('article', 'vx-th-msg' + (mine ? ' mine' : '') + (isRoot ? ' is-root' : ''));
    if (m && m.id) row.dataset.id = m.id;
    if (m && m.from) row.dataset.from = m.from;
    row.appendChild(makeAvatar(m || {}));
    var col = el('div', 'vx-th-col');
    var head = el('div', 'vx-th-head');
    head.appendChild(el('span', 'vx-th-name', senderName(m, 'شما')));
    var time = el('time', 'vx-th-time', fmtTime(m && m.time));
    if (m && m.time) time.dateTime = new Date(m.time).toISOString();
    head.appendChild(time);
    if (m && (m.edited || m.editedAt)) head.appendChild(el('span', 'vx-th-ed', 'ویرایش‌شده'));
    col.appendChild(head);

    if (!isRoot && m && m.replyTo && m.replyTo.id && m.replyTo.id !== S.rootId) {
      var ir = el('div', 'vx-th-inreply');
      var rn = senderName({ from: m.replyTo.name, fromName: m.replyTo.name });
      ir.textContent = (rn || 'پیام') + ': ' + String(m.replyTo.snippet || '');
      col.appendChild(ir);
    }

    var text = el('div', 'vx-th-text');
    if (m && m.deleted) {
      text.classList.add('is-deleted');
      text.textContent = 'پیام حذف شده';
    } else {
      text.textContent = safePreview(m) || 'پیام';
    }
    col.appendChild(text);

    var rx = buildReactions(m);
    if (rx) col.appendChild(rx);
    row.appendChild(col);
    return row;
  }

  function renderSub() {
    if (!E.sub) return;
    var n = S.replies.length;
    if (S.loading && !n) { E.sub.textContent = 'در حال بارگذاری…'; return; }
    if (!n) { E.sub.textContent = 'بدون پاسخ'; return; }
    var uniq = {};
    S.replies.forEach(function (r) { if (r && r.from) uniq[r.from] = 1; });
    var names = Object.keys(uniq).length;
    E.sub.textContent = faNum(n) + ' پاسخ' + (names > 1 ? ' · ' + faNum(names) + ' نفر' : '');
  }

  function renderRoot() {
    if (!E.root) return;
    E.root.textContent = '';
    var root = S.root;
    if (!root || S.rootDeleted) {
      var gone = el('div', 'vx-th-root-gone');
      gone.appendChild(iconSpan('trash-2', 'vx-th-th-ico'));
      gone.appendChild(el('span', '', 'پیام اصلی حذف شده — پاسخ‌ها هنوز در دسترس‌اند.'));
      E.root.appendChild(gone);
    } else {
      E.root.appendChild(buildMessage(root, true));
      var acts = el('div', 'vx-th-root-actions');
      var jump = el('button', 'vx-th-actbtn');
      jump.type = 'button';
      jump.appendChild(iconSpan('chevron-left', 'vx-th-actico'));
      jump.appendChild(el('span', '', 'پرش به گفتگو'));
      jump.addEventListener('click', function () {
        var rid = S.rid, id = S.rootId;
        closeThread(false);
        try { if (typeof jumpToMsg === 'function') jumpToMsg(id); } catch (e) {}
      });
      acts.appendChild(jump);
      var reply = el('button', 'vx-th-actbtn primary');
      reply.type = 'button';
      reply.appendChild(iconSpan('reply', 'vx-th-actico'));
      reply.appendChild(el('span', '', 'پاسخ'));
      reply.addEventListener('click', function () { focusInput(); });
      acts.appendChild(reply);
      E.root.appendChild(acts);
    }
    runIcons(E.root);
    renderSub();
  }

  function renderTyping() {
    if (!E.typing) return;
    var names = Object.keys(S.typing || {}).map(function (k) { return S.typing[k]; }).filter(Boolean);
    if (!names.length) { E.typing.hidden = true; E.typing.textContent = ''; return; }
    E.typing.hidden = false;
    E.typing.textContent = names[0] + ' در حال نوشتن…';
  }

  function isNearBottom() {
    if (!E.body) return true;
    return (E.body.scrollHeight - E.body.scrollTop - E.body.clientHeight) < 90;
  }
  function scrollToBottom() {
    if (!E.body) return;
    try { E.body.scrollTop = E.body.scrollHeight; } catch (e) {}
  }

  function renderReplies(opts) {
    if (!E.list) return;
    opts = opts || {};
    var prevTop = E.body ? E.body.scrollTop : 0;
    E.list.textContent = '';
    if (S.loading && !S.replies.length) {
      var sk = el('div', 'vx-th-skel-wrap');
      sk.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < 3; i++) sk.appendChild(el('div', 'vx-th-skel'));
      E.list.appendChild(sk);
    } else if (S.error && !S.replies.length) {
      var err = el('div', 'vx-th-error');
      err.appendChild(iconSpan('alert-circle', 'vx-th-th-ico'));
      err.appendChild(el('div', 'vx-th-error-txt', S.error));
      var retry = el('button', 'vx-th-actbtn primary');
      retry.type = 'button';
      retry.textContent = 'تلاش دوباره';
      retry.addEventListener('click', function () { fetchThread(true); });
      err.appendChild(retry);
      E.list.appendChild(err);
    } else if (!S.replies.length) {
      var empty = el('div', 'vx-th-empty');
      empty.appendChild(iconSpan('message-square', 'vx-th-empty-ico'));
      empty.appendChild(el('div', 'vx-th-empty-title', 'هنوز پاسخی نیست'));
      empty.appendChild(el('div', 'vx-th-empty-sub', 'اولین پاسخ را بنویسید تا این رشته شکل بگیرد.'));
      E.list.appendChild(empty);
    } else {
      S.replies.forEach(function (m) {
        var node = buildMessage(m, false);
        E.list.appendChild(node);
      });
    }
    runIcons(E.list);
    renderSub();
    renderTyping();
    if (E.body) {
      if (opts.scrollBottom || (!opts.keepScroll && isNearBottom())) requestAnimationFrame(scrollToBottom);
      else if (opts.keepScroll) E.body.scrollTop = prevTop;
    }
  }

  function renderAll(opts) {
    renderRoot();
    renderReplies(opts || { keepScroll: true });
  }

  /* ───────────────────────────── open / close / fetch ───────────────────────────── */

  function focusEl(node) {
    if (!node || !node.focus) return;
    try { node.focus({ preventScroll: true }); } catch (e) { try { node.focus(); } catch (e2) {} }
  }
  function focusInput() {
    focusEl(E.input);
    try { E.input.focus(); } catch (e) {}
  }

  function clearTypingTimers() {
    Object.keys(S.typingTimers || {}).forEach(function (k) { clearTimeout(S.typingTimers[k]); });
    S.typingTimers = {};
    S.typing = {};
  }

  function setOpenUI(open) {
    if (!E.panel) return;
    if (open) {
      E.scrim.classList.remove('hidden');
      E.panel.classList.remove('hidden');
      E.panel.setAttribute('aria-hidden', 'false');
      try {
        S.lockPrev = document.body.style.overflow || '';
        document.body.style.overflow = 'hidden';
      } catch (e) {}
      requestAnimationFrame(function () {
        if (!S.open) return;
        E.panel.classList.add('is-open');
        E.scrim.classList.add('is-open');
      });
    } else {
      E.panel.classList.remove('is-open');
      E.scrim.classList.remove('is-open');
      E.panel.classList.add('hidden');
      E.scrim.classList.add('hidden');
      E.panel.setAttribute('aria-hidden', 'true');
      try { document.body.style.overflow = S.lockPrev || ''; } catch (e) {}
    }
  }

  function loadThread(rootId, rid, opts) {
    opts = opts || {};
    var seq = ++S.fetchSeq;
    if (opts.showLoading) {
      S.loading = true; S.error = '';
      renderAll({ keepScroll: false });
    }
    return apiCall('/api/thread/' + encodeURIComponent(rootId) + '?roomId=' + encodeURIComponent(rid)).then(function (r) {
      if (seq !== S.fetchSeq || !S.open || S.rid !== rid) return;
      S.loading = false;
      if (!r.ok) {
        S.error = (r.data && r.data.error) || 'رشته بارگذاری نشد';
        renderAll({ keepScroll: true });
        return;
      }
      var d = r.data || {};
      if (d.rootId && d.rootId !== S.rootId && S.open) {
        // resolved to the top-level root (legacy reply chain)
        S.rootId = d.rootId;
      }
      var keep = E.body ? E.body.scrollTop : 0;
      S.rootDeleted = !d.root;
      if (d.root) S.root = d.root;
      S.replies = Array.isArray(d.replies) ? d.replies : [];
      S.error = '';
      S.lastUpdate = Date.now();
      renderAll({ keepScroll: !opts.scrollBottom, scrollBottom: !!opts.scrollBottom });
      if (opts.scrollBottom) scrollToBottom();
      else if (E.body && !opts.showLoading) E.body.scrollTop = keep;
    }).catch(function () {
      if (seq !== S.fetchSeq || !S.open) return;
      S.loading = false;
      S.error = 'اتصال برقرار نیست';
      renderAll({ keepScroll: true });
    });
  }
  function fetchThread(showLoading) {
    if (!S.open || !S.rootId) return;
    loadThread(S.rootId, S.rid, { showLoading: !!showLoading, scrollBottom: S.replies.length < 4 });
  }

  function openThread(rid, rootId, opener) {
    if (!S.inited) init();
    if (!rid || !rootId) return;
    if (S.open && S.rid === rid && S.rootId === rootId) { focusInput(); return; }
    S.focusBefore = (opener && opener.isConnected) ? opener : document.activeElement;
    S.fetchSeq++;
    clearTypingTimers();
    S.rid = rid; S.rootId = rootId; S.open = true; S.seq++;
    S.root = localRoot(rid, rootId) || null;
    S.rootDeleted = false;
    S.replies = localReplies(rid, rootId);
    S.loading = true; S.error = ''; S.sending = false;
    if (E.input) E.input.value = '';
    setNote('');
    autoResize();
    syncSendBtn();
    setOpenUI(true);
    renderAll({ scrollBottom: true });
    focusEl(E.closeBtn);
    haptic(6);
    loadThread(rootId, rid, { showLoading: false, scrollBottom: true });
  }

  function isFocusableVisible(n) {
    if (!n || !n.isConnected || typeof n.focus !== 'function' || n.disabled) return false;
    try {
      var r = n.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      var cs = window.getComputedStyle ? getComputedStyle(n) : null;
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
    } catch (e) {}
    return true;
  }
  function restoreFocus(fb, rootId) {
    if (fb && isFocusableVisible(fb)) { focusEl(fb); return; }
    if (!rootId) return;
    var row = null;
    try {
      var sel = '#messages .msg[data-id="' + (window.CSS && CSS.escape ? CSS.escape(String(rootId)) : String(rootId)) + '"]';
      row = document.querySelector(sel);
    } catch (e) {}
    if (row) {
      if (!row.hasAttribute('tabindex')) row.setAttribute('tabindex', '-1');
      focusEl(row);
    }
  }
  function closeThread(restoreFocusFlag) {
    if (!S.open) return;
    var fb = S.focusBefore;
    var rid0 = S.rid, rootId0 = S.rootId;
    S.open = false;
    S.fetchSeq++;
    clearTypingTimers();
    sendThreadTyping(false);
    setOpenUI(false);
    setNote('');
    S.focusBefore = null;
    S.rid = ''; S.rootId = ''; S.root = null; S.rootDeleted = false; S.replies = [];
    S.loading = false; S.error = ''; S.lastUpdate = Date.now();
    if (restoreFocusFlag !== false) restoreFocus(fb, rootId0);
  }

  /* ───────────────────────────── composer ───────────────────────────── */

  var lastTypingAt = 0;
  function typingEnabled() {
    try { if (window.VXSettings && VXSettings.get && VXSettings.get('chat.showTyping') === false) return false; } catch (e) {}
    return true;
  }
  function sendThreadTyping(on) {
    var s = appState();
    if (!s || !s.ws || s.ws.readyState !== 1 || !S.open || !S.rid || !S.rootId) return;
    if (on) {
      if (!typingEnabled()) return;
      var now = Date.now();
      if (now - lastTypingAt < 1800) return;
      lastTypingAt = now;
    }
    try {
      s.ws.send(JSON.stringify({ type: 'typing', roomId: S.rid, threadRootId: S.rootId, on: !!on }));
    } catch (e) {}
  }

  function sendReply() {
    if (S.sending || !S.open) return;
    var ta = E.input;
    var text = String((ta && ta.value) || '').trim();
    if (!text) return;
    var s = appState();
    if (!s || !s.ws || s.ws.readyState !== 1) {
      setNote('اتصال برقرار نیست — بعداً دوباره تلاش کن.');
      return;
    }
    var root = S.root || localRoot(S.rid, S.rootId) || { id: S.rootId };
    var payload = {
      type: 'message', roomId: S.rid, kind: 'text', content: text,
      replyTo: { id: S.rootId, name: root.from || '', snippet: (safePreview(root) || '').slice(0, 120) },
    };
    try {
      s.ws.send(JSON.stringify(payload));
    } catch (e) {
      setNote('ارسال نشد — دوباره تلاش کن.');
      return;
    }
    S.sending = true;
    ta.value = '';
    autoResize();
    syncSendBtn();
    setNote('در حال ارسال…');
    sendThreadTyping(false);
    haptic(8);
    setTimeout(function () {
      S.sending = false;
      syncSendBtn();
      if (E.note && E.note.textContent === 'در حال ارسال…') setNote('');
    }, 900);
    setTimeout(function () { if (E.note && E.note.textContent === 'در حال ارسال…') setNote(''); }, 3000);
    focusInput();
  }

  /* ───────────────────────────── live reactions ───────────────────────────── */

  function ensureLiveLayer() {
    if (E.liveLayer && E.liveLayer.isConnected) return E.liveLayer;
    var layer = el('div', 'vx-live-layer');
    layer.setAttribute('aria-live', 'polite');
    layer.setAttribute('aria-atomic', 'false');
    document.body.appendChild(layer);
    E.liveLayer = layer;
    return layer;
  }

  function onReactionsChanged(msgId, rid, prev, next) {
    try {
      var s = appState();
      if (!s || rid !== s.room || !next || typeof next !== 'object') return;
      var me = s.me && s.me.username;
      var prevMap = prev && typeof prev === 'object' ? prev : {};
      var added = [];
      Object.keys(next).forEach(function (emoji) {
        var list = Array.isArray(next[emoji]) ? next[emoji] : [];
        var old = Array.isArray(prevMap[emoji]) ? prevMap[emoji] : [];
        list.forEach(function (u) {
          if (u && u !== me && old.indexOf(u) < 0) added.push({ emoji: emoji, user: u });
        });
      });
      if (!added.length) return;
      try {
        if (window.VXReactions && window.VXReactions.playFx) {
          added.slice(0, 2).forEach(function (item) { window.VXReactions.playFx(item.emoji, { small: true }); });
        }
      } catch (e) {}
      var layer = ensureLiveLayer();
      added.slice(0, 3).forEach(function (item, idx) {
        var pill = el('div', 'vx-live-pill');
        pill.appendChild(el('span', 'vx-live-emoji', item.emoji));
        pill.appendChild(el('span', 'vx-live-txt', displayNameOf(item.user) + ' واکنش داد'));
        pill.style.setProperty('--vx-live-i', String(idx));
        layer.appendChild(pill);
        setTimeout(function () {
          pill.classList.add('out');
          setTimeout(function () { try { pill.remove(); } catch (e) {} }, 260);
        }, 2200);
      });
      haptic(6);
      var msgEl = null;
      try {
        var sel = '#messages .msg[data-id="' + (window.CSS && CSS.escape ? CSS.escape(String(msgId)) : String(msgId)) + '"]';
        msgEl = document.querySelector(sel);
      } catch (e) {}
      if (msgEl) {
        var bub = msgEl.querySelector('.bubble');
        if (bub) {
          bub.classList.remove('vx-live-reacting');
          void bub.offsetWidth;
          bub.classList.add('vx-live-reacting');
          setTimeout(function () { try { bub.classList.remove('vx-live-reacting'); } catch (e) {} }, 950);
        }
      }
      S.lastUpdate = Date.now();
    } catch (e) {}
  }

  /* ───────────────────────────── hooks from app.js ───────────────────────────── */

  function onRoomChange(rid) {
    if (S.open && rid !== S.rid) closeThread(false);
  }
  function onMessage(m) {
    if (!m || !S.open || m.roomId !== S.rid) return;
    if (m.id === S.rootId) {
      S.root = m; S.rootDeleted = false; renderRoot();
      return;
    }
    var key = threadKeyOf(m);
    if (key !== S.rootId) return;
    var near = isNearBottom();
    var idx = -1;
    for (var i = 0; i < S.replies.length; i++) if (S.replies[i] && S.replies[i].id === m.id) { idx = i; break; }
    if (idx >= 0) S.replies[idx] = Object.assign({}, S.replies[idx], m);
    else S.replies.push(m);
    S.loading = false; S.error = ''; S.lastUpdate = Date.now();
    if (S.typing[m.from]) { delete S.typing[m.from]; }
    if (S.typingTimers[m.from]) { clearTimeout(S.typingTimers[m.from]); delete S.typingTimers[m.from]; }
    var mine = !!(appState() && appState().me && m.from === appState().me.username);
    renderReplies({ keepScroll: !(near || mine), scrollBottom: near || mine });
    if (mine) setNote('');
  }
  function onMessageUpdated(d) {
    if (!d || !S.open || d.roomId !== S.rid) return;
    if (d.id === S.rootId) {
      if (S.root && d.message) Object.assign(S.root, d.message);
      renderRoot();
    } else {
      var m = findReply(d.id);
      if (m && d.message) Object.assign(m, d.message);
      if (m) renderReplies({ keepScroll: true });
    }
    S.lastUpdate = Date.now();
  }
  function onMessageEdited(d) {
    if (!d || !S.open || d.roomId !== S.rid) return;
    var target = d.id === S.rootId ? S.root : findReply(d.id);
    if (target) {
      target.content = d.content;
      target.edited = true;
      if (Array.isArray(d.edits)) target.edits = d.edits;
    }
    if (d.id === S.rootId) renderRoot(); else renderReplies({ keepScroll: true });
    S.lastUpdate = Date.now();
  }
  function onMessageDeleted(d) {
    if (!d || !S.open || d.roomId !== S.rid) return;
    if (d.id === S.rootId) {
      S.rootDeleted = true; S.root = null;
      renderRoot();
    } else {
      var before = S.replies.length;
      S.replies = S.replies.filter(function (x) { return x && x.id !== d.id; });
      if (S.replies.length !== before) renderReplies({ keepScroll: true });
    }
    S.lastUpdate = Date.now();
  }
  function onThreadUpdated(d) {
    if (!d || !S.open || d.roomId !== S.rid || d.rootId !== S.rootId) return;
    S.lastUpdate = Date.now();
    if (typeof d.count === 'number' && d.count !== S.replies.length && !S.loading) {
      loadThread(S.rootId, S.rid, { showLoading: false, scrollBottom: isNearBottom() });
    }
  }
  function onTyping(d) {
    if (!d || !S.open || d.roomId !== S.rid || d.threadRootId !== S.rootId) return;
    var s = appState();
    if (s && s.me && d.username === s.me.username) return;
    if (d.on) {
      S.typing[d.username] = d.name || displayNameOf(d.username);
      if (S.typingTimers[d.username]) clearTimeout(S.typingTimers[d.username]);
      S.typingTimers[d.username] = setTimeout(function () {
        delete S.typing[d.username];
        delete S.typingTimers[d.username];
        renderTyping();
      }, 4200);
    } else {
      delete S.typing[d.username];
      if (S.typingTimers[d.username]) { clearTimeout(S.typingTimers[d.username]); delete S.typingTimers[d.username]; }
    }
    renderTyping();
  }

  /* ───────────────────────────── keyboard + focus trap ───────────────────────────── */

  function panelFocusables() {
    if (!E.panel) return [];
    var nodes = Array.prototype.slice.call(E.panel.querySelectorAll('button:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'));
    return nodes.filter(function (n) { return n.offsetParent !== null; });
  }
  function onKeyDown(e) {
    if (!S.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeThread(true);
      return;
    }
    if (e.key === 'Tab') {
      var f = panelFocusables();
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !E.panel.contains(document.activeElement))) {
        e.preventDefault(); focusEl(last);
      } else if (!e.shiftKey && (document.activeElement === last || !E.panel.contains(document.activeElement))) {
        e.preventDefault(); focusEl(first);
      }
    }
  }

  function init() {
    if (S.inited) return;
    S.inited = true;
    if (!document.body) { setTimeout(init, 50); return; }
    build();
    try {
      if (typeof VX_FULL_OVERLAYS !== 'undefined' && !VX_FULL_OVERLAYS.some(function (k) { return k.sel === '.vx-thread-panel'; })) {
        VX_FULL_OVERLAYS.push({ sel: '.vx-thread-panel', close: '_vxClose' });
      }
    } catch (e) {}
    document.addEventListener('keydown', onKeyDown, true);
  }

  function debugState() {
    var rect = null;
    try { if (E.panel && S.open) rect = E.panel.getBoundingClientRect(); } catch (e) {}
    return {
      inited: S.inited, open: S.open, rid: S.rid, rootId: S.rootId,
      count: S.replies.length, loading: S.loading, error: S.error,
      typing: Object.keys(S.typing || {}),
      rootDeleted: S.rootDeleted,
      lastUpdate: S.lastUpdate,
      panelW: rect ? Math.round(rect.width) : 0,
      panelH: rect ? Math.round(rect.height) : 0,
      input: E.input ? String(E.input.value || '') : '',
      livePills: document.querySelectorAll('.vx-live-pill').length,
    };
  }

  window.VXThreads = {
    init: init, open: openThread, close: function () { closeThread(true); },
    isOpen: function () { return !!S.open; },
    onRoomChange: onRoomChange,
    onMessage: onMessage, onMessageUpdated: onMessageUpdated,
    onMessageEdited: onMessageEdited, onMessageDeleted: onMessageDeleted,
    onThreadUpdated: onThreadUpdated, onTyping: onTyping,
    onReactionsChanged: onReactionsChanged,
    refresh: function () { fetchThread(false); },
    debugState: debugState,
  };
})();
