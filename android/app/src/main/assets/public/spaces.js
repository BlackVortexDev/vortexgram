/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — Live audio Spaces (Stage 9)
   · Lobby list (inside #view-host for nav 'spaces') + full-screen room overlay
     registered in VX_FULL_OVERLAYS so the back gesture closes the room.
   · Roles: host / speakers / listeners, hand raise + host approve/reject,
     step down, per-mic + mute-all, reactions, kick, room edit/end.
   · Voice: WebRTC mesh with two channels per pair (pub offers / sub answers)
     relayed over the app WebSocket (`space-rtc`); analyser-driven speaking rings.
   · Host VIP music: reuses the app's call:media relay with room `space:<id>`,
     audience forced 'all' server-side; local compact player with own volume.
   All user text is written with textContent / DOM API (never innerHTML).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var V = {};
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  var REACTIONS = ['❤️', '🔥', '👏', '😂', '🎉', '🙌', '💜', '✨'];

  var toFa = function (n) { return String(n == null ? '' : n).replace(/[0-9]/g, function (d) { return FA[+d]; }); };
  var icn = function (n) { return (typeof ic === 'function' ? ic(n) : ''); };
  function iconNode(n) {
    try {
      var tpl = document.createElement('template');
      tpl.innerHTML = icn(n);
      return tpl.content.firstElementChild || document.createElement('span');
    } catch (e) { return document.createElement('span'); }
  }
  function paint(scope) { try { if (typeof applyIcons === 'function') applyIcons(scope || document); else if (typeof luc === 'function') luc(); } catch (e) {} }
  function say(msg, type) { try { if (typeof toast === 'function') toast(msg, type); } catch (e) {} }
  function buzz(ms) { try { if (navigator && typeof navigator.vibrate === 'function') navigator.vibrate(ms || 12); } catch (e) {} }
  function appState() { try { return (typeof state !== 'undefined' && state) ? state : (window.state || null); } catch (e) { return window.state || null; } }
  function myName() { var s = appState(); return (s && s.me && s.me.username) || ''; }
  function avatarOf(member, size, opts) {
    var safe = { username: member && member.username, displayName: (member && (member.displayName || member.username)) || '?', avatar: member && member.avatar };
    try { if (typeof avatarEl === 'function') return avatarEl(safe, size || 'sm', Object.assign({ noFlags: true }, opts || {})); } catch (e) {}
    var d = document.createElement('div'); d.className = 'av ' + (size || 'sm'); d.textContent = String(safe.displayName || '?').trim().slice(0, 1) || '?'; return d;
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function wsSend(obj) {
    try {
      var s = appState();
      var ws = s && s.ws;
      if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; }
    } catch (e) {}
    return false;
  }
  function apiJson(path, opts) {
    return api(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, d: d || {} }; });
    });
  }
  function fmtTime(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var m = Math.floor(s / 60), r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  function fmtDuration(ms) {
    var s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    var out = h > 0 ? (h + ':' + (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r) : (m + ':' + (r < 10 ? '0' : '') + r);
    return toFa(out);
  }
  function memberOf(space, username) {
    if (!space || !Array.isArray(space.members)) return null;
    for (var i = 0; i < space.members.length; i++) if (space.members[i] && space.members[i].username === username) return space.members[i];
    return null;
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function readVolume() {
    var raw = lsGet('vx_space_media_volume');
    var v = raw == null ? 80 : Number(raw);
    if (!isFinite(v)) v = 80;
    return Math.max(0, Math.min(100, Math.round(v)));
  }
  function wsOpen() { var s = appState(); return !!(s && s.ws && s.ws.readyState === 1); }

  /* ── shared state ─────────────────────────────────────────────────────── */
  var S = {
    list: null,
    listData: { spaces: [], vip: false, maxSpeakers: 4, maxMembers: 200, maxListeners: 8, waveBars: 24, transport: 'mesh' },
    listLoading: false,
    listError: '',
    listLoaded: false,
    sheet: null,
    sheetKeyHandler: null,
    room: null,
  };
  var R = null;

  function vibrate(ms) { buzz(ms); }

  /* ═══════════════════════════════════════════════════════════════════════
     LOBBY LIST
     ═══════════════════════════════════════════════════════════════════════ */
  function renderList(wrap) {
    if (!wrap) return;
    S.list = wrap;
    S.listLoading = true;
    S.listError = '';
    renderListShell();
    loadList();
  }

  function loadList() {
    var mine = S.list;
    return apiJson('/api/spaces').then(function (res) {
      if (!res.ok) {
        S.listLoading = false;
        S.listError = (res.d && res.d.error) || 'بارگذاری اتاق‌ها ممکن نشد';
        S.listLoaded = true;
        if (S.list === mine) renderListShell();
        return;
      }
      var d = res.d || {};
      S.listData = {
        spaces: Array.isArray(d.spaces) ? d.spaces : [],
        vip: !!d.vip,
        maxSpeakers: Number(d.maxSpeakers) || 4,
        maxMembers: Number(d.maxMembers) || 200,
        maxListeners: Number(d.maxListeners) || 8,
        waveBars: Math.max(8, Math.min(32, Number(d.waveBars) || 24)),
        transport: d.transport === 'sfu' ? 'sfu' : 'mesh',
      };
      S.listLoading = false;
      S.listError = '';
      S.listLoaded = true;
      if (S.list === mine && S.list && S.list.isConnected) renderListShell();
    }).catch(function () {
      if (S.list !== mine) return;
      S.listLoading = false;
      S.listError = 'خطای شبکه — اتصال را بررسی کن';
      if (S.list && S.list.isConnected) renderListShell();
    });
  }

  function renderListShell() {
    var wrap = S.list;
    if (!wrap || !wrap.isConnected) return;
    var scrollTop = wrap.scrollTop || 0;
    wrap.textContent = '';
    var page = el('div', 'spaces-page');
    page.dir = 'rtl';

    var head = el('div', 'spaces-head');
    var titleBox = el('div', 'spaces-head-txt');
    var h1 = el('h1', 'spaces-title', 'اتاق‌های صوتی زنده');
    var sub = el('p', 'spaces-sub', 'گفت‌وگوی صوتی گروهی با استیج سخنرانان و موسیقی پس‌زمینهٔ VIP');
    titleBox.append(h1, sub);
    var newBtn = el('button', 'spaces-new-btn');
    newBtn.type = 'button';
    newBtn.dataset.a = 'new-space';
    newBtn.appendChild(iconNode('plus'));
    newBtn.appendChild(el('span', '', 'ساخت اتاق'));
    newBtn.addEventListener('click', function (e) { e.preventDefault(); openCreateSheet(); });
    head.append(titleBox, newBtn);
    page.appendChild(head);

    var body = el('div', 'spaces-body');
    if (S.listLoading && !S.listLoaded) {
      var sk = el('div', 'spaces-skel-list');
      sk.dataset.state = 'loading';
      for (var i = 0; i < 3; i++) {
        var card = el('div', 'spaces-skel');
        card.append(el('div', 'spaces-skel-av'), el('div', 'spaces-skel-col'));
        var col = card.querySelector('.spaces-skel-col');
        col.append(el('div', 'spaces-skel-line w60'), el('div', 'spaces-skel-line w40'), el('div', 'spaces-skel-line w80'));
        sk.appendChild(card);
      }
      body.appendChild(sk);
    } else if (S.listError) {
      var err = el('div', 'spaces-empty');
      err.dataset.state = 'error';
      var eic = el('div', 'spaces-empty-ic'); eic.appendChild(iconNode('alert-triangle'));
      var et = el('div', 'spaces-empty-t', 'اتاق‌ها بارگذاری نشد');
      var es = el('div', 'spaces-empty-s', S.listError);
      var retry = el('button', 'spaces-retry-btn');
      retry.type = 'button'; retry.dataset.a = 'retry';
      retry.appendChild(iconNode('refresh-cw'));
      retry.appendChild(el('span', '', 'تلاش دوباره'));
      retry.addEventListener('click', function () { S.listLoading = true; S.listError = ''; renderListShell(); loadList(); });
      err.append(eic, et, es, retry);
      body.appendChild(err);
    } else if (!S.listData.spaces.length) {
      var empty = el('div', 'spaces-empty');
      empty.dataset.state = 'empty';
      var icWrap = el('div', 'spaces-empty-ic'); icWrap.appendChild(iconNode('headphones'));
      var t = el('div', 'spaces-empty-t', 'هنوز اتاق زنده‌ای نیست');
      var s = el('div', 'spaces-empty-s', 'اولین اتاق صوتی را بساز و دوستانت را دور هم جمع کن.');
      var cta = el('button', 'spaces-new-btn spaces-empty-cta');
      cta.type = 'button'; cta.dataset.a = 'empty-create';
      cta.appendChild(iconNode('plus'));
      cta.appendChild(el('span', '', 'ساخت اولین اتاق'));
      cta.addEventListener('click', function () { openCreateSheet(); });
      empty.append(icWrap, t, s, cta);
      body.appendChild(empty);
    } else {
      var list = el('div', 'spaces-list');
      list.dataset.state = 'ready';
      S.listData.spaces.forEach(function (sp) { list.appendChild(buildSpaceCard(sp)); });
      body.appendChild(list);
    }
    page.appendChild(body);
    wrap.appendChild(page);
    paint(page);
    try { wrap.scrollTop = scrollTop; } catch (e) {}
  }

  function buildSpaceCard(sp) {
    var card = el('button', 'space-card');
    card.type = 'button';
    card.dataset.id = sp.id;
    if (sp.vipMusic) card.classList.add('has-vip');
    var top = el('div', 'space-card-top');
    var av = avatarOf({ username: sp.host, displayName: sp.hostName || sp.host, avatar: sp.hostAvatar }, 'md');
    av.classList.add('space-card-av');
    var main = el('div', 'space-card-main');
    var title = el('div', 'space-card-title', sp.title || 'اتاق صوتی');
    var host = el('div', 'space-card-host');
    host.textContent = 'میزبان: ' + (sp.hostName || sp.host || '');
    main.append(title, host);
    var live = el('span', 'space-live-pill');
    live.appendChild(el('span', 'space-live-dot'));
    live.appendChild(document.createTextNode('زنده'));
    top.append(av, main, live);
    card.appendChild(top);

    if (sp.topic) card.appendChild(el('div', 'space-card-topic', sp.topic));

    var meta = el('div', 'space-card-meta');
    var stack = el('div', 'space-card-avs');
    var cards = Array.isArray(sp.speakerCards) ? sp.speakerCards : [];
    cards.slice(0, 4).forEach(function (m) {
      var a = avatarOf(m, 'sm');
      a.classList.add('space-card-mini-av');
      stack.appendChild(a);
    });
    if (cards.length) meta.appendChild(stack);
    var chips = el('div', 'space-card-chips');
    if (sp.scopeName) {
      var scopeChip = el('span', 'space-chip space-chip-scope');
      scopeChip.appendChild(iconNode(sp.scopeType === 'channel' ? 'megaphone' : 'users'));
      scopeChip.appendChild(el('span', '', sp.scopeName));
      chips.appendChild(scopeChip);
    }
    var listeners = el('span', 'space-chip');
    listeners.appendChild(iconNode('users'));
    var lcap = Number(sp.maxListeners) || S.listData.maxListeners || 0;
    var ltxt = toFa(sp.listenersCount || 0) + ' شنونده' + (lcap ? ' از ' + toFa(lcap) : '');
    listeners.appendChild(el('span', '', ltxt));
    var speakers = el('span', 'space-chip');
    speakers.appendChild(iconNode('mic'));
    speakers.appendChild(el('span', '', toFa(sp.speakersCount || 0) + ' سخنران'));
    chips.append(listeners, speakers);
    if (sp.vipMusic) {
      var vip = el('span', 'space-chip space-chip-vip');
      vip.appendChild(iconNode('music'));
      vip.appendChild(el('span', '', 'موسیقی VIP'));
      chips.appendChild(vip);
    }
    meta.appendChild(chips);
    card.appendChild(meta);
    card.addEventListener('click', function () { openRoom(sp.id); });
    return card;
  }

  /* ── sheets (create room / edit room) ─────────────────────────────────── */
  function closeSheet() {
    var sh = S.sheet;
    if (!sh) return;
    S.sheet = null;
    if (S.sheetKeyHandler) { try { document.removeEventListener('keydown', S.sheetKeyHandler, true); } catch (e) {} S.sheetKeyHandler = null; }
    try { if (sh.wrap && sh.wrap.parentNode) sh.wrap.parentNode.removeChild(sh.wrap); } catch (e) {}
    try { if (sh.restore && sh.restore.focus) sh.restore.focus(); } catch (e) {}
  }

  function buildSheet(opts) {
    closeSheet();
    opts = opts || {};
    var wrap = el('div', 'vx-spaces-sheet-wrap');
    wrap.dir = 'rtl';
    var scrim = el('div', 'vx-spaces-sheet-scrim');
    var sheet = el('div', 'vx-spaces-sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    var head = el('div', 'vx-spaces-sheet-head');
    var h = el('h2', 'vx-spaces-sheet-title', opts.title || '');
    var x = el('button', 'vx-space-circle');
    x.type = 'button'; x.dataset.a = 'sheet-close';
    x.setAttribute('aria-label', 'بستن');
    x.appendChild(iconNode('x'));
    head.append(h, x);
    sheet.appendChild(head);

    if (opts.scopeId) {
      var scopeBox = el('div', 'vx-spaces-scope');
      var scopeIc = el('span', 'vx-spaces-scope-ic');
      scopeIc.appendChild(iconNode(opts.scopeType === 'channel' ? 'megaphone' : 'headphones'));
      var scopeTxt = el('div', 'vx-spaces-scope-txt');
      var scLabel = 'اتاق صوتی زنده در ' + (opts.scopeType === 'channel' ? 'کانال' : 'گروه') + ' «' + (opts.scopeName || '') + '»';
      scopeTxt.appendChild(el('strong', '', scLabel));
      scopeTxt.appendChild(el('small', '', opts.scopeType === 'channel'
        ? 'فقط مدیران کانال می‌توانند اتاق بسازند و اعضای کانال می‌توانند بشنوند'
        : 'فقط اعضای همین گروه می‌توانند اتاق را ببینند و وارد شوند'));
      scopeBox.append(scopeIc, scopeTxt);
      sheet.appendChild(scopeBox);
    }

    var form = el('form', 'vx-spaces-form');
    form.noValidate = true;
    var fields = {};

    var l1 = el('label', 'vx-spaces-field');
    l1.appendChild(el('span', 'vx-spaces-label', 'عنوان اتاق'));
    var i1 = el('input', 'vx-spaces-input');
    i1.type = 'text'; i1.maxLength = 80; i1.dir = 'auto'; i1.required = true;
    i1.placeholder = 'مثلاً شب موسیقی و گفتگو';
    i1.dataset.f = 'title';
    l1.appendChild(i1);
    form.appendChild(l1);
    fields.title = i1;

    var l2 = el('label', 'vx-spaces-field');
    l2.appendChild(el('span', 'vx-spaces-label', 'موضوع (اختیاری)'));
    var i2 = el('input', 'vx-spaces-input');
    i2.type = 'text'; i2.maxLength = 200; i2.dir = 'auto';
    i2.placeholder = 'دربارهٔ چه چیزی صحبت می‌کنید؟';
    i2.dataset.f = 'topic';
    l2.appendChild(i2);
    form.appendChild(l2);
    fields.topic = i2;

    var vipRow = el('label', 'vx-spaces-toggle-row');
    var isVip = !!opts.vip;
    if (isVip) {
      var chk = el('input', 'vx-spaces-toggle-in');
      chk.type = 'checkbox'; chk.dataset.f = 'vipMusic';
      if (opts.vipMusic) chk.checked = true;
      var track = el('span', 'vx-spaces-toggle-track');
      track.appendChild(el('span', 'vx-spaces-toggle-knob'));
      var txt = el('span', 'vx-spaces-toggle-txt');
      txt.appendChild(el('strong', '', 'پخش موسیقی VIP برای حاضرین'));
      txt.appendChild(el('small', '', 'آهنگ‌های صوتی کتابخانهٔ VIP به‌صورت همگام پخش می‌شود'));
      var vipState = el('span', 'vx-spaces-toggle-state', chk.checked ? 'روشن' : 'خاموش');
      vipState.dataset.state = chk.checked ? 'on' : 'off';
      chk.addEventListener('change', function () {
        vipState.textContent = chk.checked ? 'روشن' : 'خاموش';
        vipState.dataset.state = chk.checked ? 'on' : 'off';
      });
      vipRow.append(chk, track, txt, vipState);
      fields.vipMusic = chk;
    } else {
      vipRow.classList.add('is-locked');
      var lockIc = el('span', 'vx-spaces-toggle-lock'); lockIc.appendChild(iconNode('lock'));
      var ltxt = el('span', 'vx-spaces-toggle-txt');
      ltxt.appendChild(el('strong', '', 'پخش موسیقی VIP برای حاضرین'));
      ltxt.appendChild(el('small', '', 'موسیقی پس‌زمینه ویژهٔ VIP'));
      vipRow.append(lockIc, ltxt);
    }
    form.appendChild(vipRow);

    var errBox = el('div', 'vx-spaces-form-err');
    errBox.hidden = true;
    form.appendChild(errBox);

    var actions = el('div', 'vx-spaces-sheet-actions');
    var cancel = el('button', 'vx-space-btn ghost');
    cancel.type = 'button'; cancel.dataset.a = 'sheet-cancel';
    cancel.textContent = opts.cancelLabel || 'انصراف';
    var submit = el('button', 'vx-space-btn primary');
    submit.type = 'submit'; submit.dataset.a = opts.submitAction || 'sheet-submit';
    submit.textContent = opts.submitLabel || 'ذخیره';
    actions.append(cancel, submit);
    form.appendChild(actions);
    sheet.appendChild(form);
    wrap.append(scrim, sheet);
    document.body.appendChild(wrap);
    paint(wrap);

    var sh = { wrap: wrap, sheet: sheet, fields: fields };
    S.sheet = sh;
    sh.keyHandler = function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSheet(); }
    };
    S.sheetKeyHandler = sh.keyHandler;
    try { document.addEventListener('keydown', sh.keyHandler, true); } catch (e) {}
    scrim.addEventListener('click', function () { closeSheet(); });
    x.addEventListener('click', function () { closeSheet(); });
    cancel.addEventListener('click', function () { closeSheet(); });
    if (i1.value === '' && opts.titleValue) i1.value = opts.titleValue;
    if (opts.topicValue) i2.value = opts.topicValue;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var errEl = sheet.querySelector('.vx-spaces-form-err');
      var title = String(i1.value || '').trim();
      if (!title) {
        if (errEl) { errEl.textContent = 'عنوان اتاق را وارد کنید'; errEl.hidden = false; }
        try { i1.focus(); } catch (e2) {}
        return;
      }
      var payload = {
        title: title,
        topic: String(i2.value || '').trim(),
        vipMusic: !!(fields.vipMusic && fields.vipMusic.checked),
      };
      if (opts.scopeId) { payload.scopeId = opts.scopeId; payload.scopeType = opts.scopeType || 'group'; }
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
      if (opts.onSubmit) {
        submit.disabled = true;
        Promise.resolve(opts.onSubmit(payload, function err(msg) {
          submit.disabled = false;
          if (errEl) { errEl.textContent = msg || 'خطا'; errEl.hidden = !msg; }
        })).then(function () { submit.disabled = false; }).catch(function () { submit.disabled = false; });
      }
    });
    var focusEl = opts.focusEl || i1;
    setTimeout(function () { try { if (focusEl && focusEl.focus) focusEl.focus(); } catch (e) {} }, 40);
    return sh;
  }

  function openCreateSheet(opts) {
    opts = opts || {};
    var scoped = !!opts.scopeId;
    buildSheet({
      title: scoped ? 'اتاق صوتی زنده در ' + (opts.scopeType === 'channel' ? 'کانال' : 'گروه') : 'ساخت اتاق صوتی زنده',
      submitLabel: 'ساخت و ورود',
      submitAction: 'create-submit',
      vip: !!S.listData.vip,
      vipMusic: false,
      scopeId: opts.scopeId || '',
      scopeType: opts.scopeType || '',
      scopeName: opts.scopeName || '',
      titleValue: opts.titleValue || '',
      topicValue: opts.topicValue || '',
      onSubmit: function (payload, showErr) {
        return apiJson('/api/spaces', { method: 'POST', body: JSON.stringify(payload) }).then(function (res) {
          if (!res.ok) {
            if (res.status === 409 && res.d && res.d.spaceId) {
              closeSheet();
              openRoom(res.d.spaceId);
              return;
            }
            showErr((res.d && res.d.error) || 'ساخت اتاق ممکن نشد');
            return;
          }
          var sp = res.d && res.d.space;
          closeSheet();
          if (sp) {
            S.listLoaded = false;
            say('اتاق ساخته شد', 'success');
            openRoom(sp.id);
            if (S.list && S.list.isConnected) loadList();
          }
        }).catch(function () { showErr('خطای شبکه — دوباره تلاش کن'); });
      },
    });
  }

  /* Stage 14 — entry point from group / channel info. Opens the live room
     already scoped to this chat, or opens the create sheet bound to it. */
  function createForRoom(rid, meta) {
    var gid = String(rid || '').replace(/^group:/, '');
    if (!gid) return Promise.resolve(false);
    closeSheet();
    var s = appState();
    var g = (s && Array.isArray(s.groups)) ? s.groups.filter(function (x) { return x && x.id === gid; })[0] : null;
    var name = (meta && meta.name) || (g && g.name) || '';
    var isCh = (meta && meta.isChannel !== undefined) ? !!meta.isChannel : !!(g && (g.type || 'group') === 'channel');
    var canCreate = !isCh || !meta || meta.canCreate !== false;
    var scopeType = isCh ? 'channel' : 'group';
    return apiJson('/api/spaces').then(function (res) {
      if (!res.ok) {
        say((res.d && res.d.error) || 'بارگذاری اتاق‌ها ممکن نشد', 'error');
        return false;
      }
      var d = res.d || {};
      var spaces = Array.isArray(d.spaces) ? d.spaces : [];
      S.listData = {
        spaces: spaces,
        vip: !!d.vip,
        maxSpeakers: Number(d.maxSpeakers) || S.listData.maxSpeakers || 4,
        maxMembers: Number(d.maxMembers) || 200,
        maxListeners: Number(d.maxListeners) || S.listData.maxListeners || 8,
        waveBars: Math.max(8, Math.min(32, Number(d.waveBars) || S.listData.waveBars || 24)),
        transport: d.transport === 'sfu' ? 'sfu' : 'mesh',
      };
      var existing = null;
      for (var i = 0; i < spaces.length; i++) {
        var sp = spaces[i];
        if (sp && sp.scopeId === gid) { existing = sp; break; }
      }
      if (existing) {
        say('اتاق زندهٔ این ' + (isCh ? 'کانال' : 'گروه') + ' باز است', 'success');
        openRoom(existing.id);
        return true;
      }
      if (!canCreate) {
        say('فقط مدیران کانال می‌توانند اتاق صوتی بسازند', 'error');
        return false;
      }
      openCreateSheet({ scopeId: gid, scopeType: scopeType, scopeName: name });
      return true;
    }).catch(function () {
      say('خطای شبکه — دوباره تلاش کن', 'error');
      return false;
    });
  }

  function openEditSheet() {
    if (!R || !R.space) return;
    if (R.space.host !== R.me) return;
    var sp = R.space;
    var restore = document.activeElement;
    var sh = buildSheet({
      title: 'ویرایش اتاق',
      submitLabel: 'ذخیرهٔ تغییرات',
      submitAction: 'edit-save',
      cancelLabel: 'انصراف',
      vip: !!R.vip,
      vipMusic: !!sp.vipMusic,
      titleValue: sp.title || '',
      topicValue: sp.topic || '',
      onSubmit: function (payload, showErr) {
        if (!wsSend({ type: 'space-update', spaceId: R.id, title: payload.title, topic: payload.topic, vipMusic: payload.vipMusic })) {
          showErr('اتصال به سرور برقرار نیست');
          return;
        }
        closeSheet();
        say('تغییرات ذخیره شد', 'success');
      },
    });
    S.sheet = sh;
    sh.restore = restore;
  }

  /* ═══════════════════════════════════════════════════════════════════════
     ROOM OVERLAY
     ═══════════════════════════════════════════════════════════════════════ */
  function newRoomState(id) {
    return {
      id: id,
      space: null,
      joined: false,
      vip: false,
      me: myName(),
      wsReady: false,
      closed: false,
      ending: false,
      connReady: false,
      connState: 'connecting',
      net: {
        offline: false,
        rtcWeak: false,
        sfuWeak: false,
      },
      sfu: {
        room: null,
        connecting: false,
        connected: false,
        syncing: false,
        pendingSync: false,
        published: false,
        stage: null,
        tokenSeq: 0,
        connectTimer: null,
        errorShown: false,
      },
      root: null,
      refs: {},
      timers: {},
      netOnline: null,
      netOffline: null,
      media: {
        items: [],
        libraryLoaded: false,
        libraryLoading: false,
        libraryError: '',
        current: null,
        remote: null,
        playing: false,
        volume: readVolume(),
        autoplayBlocked: false,
        pickerOpen: false,
        pendingSeek: null,
        prevVipMusic: false,
        errorNotified: false,
      },
      rtc: {
        localStream: null,
        pubPeers: new Map(),
        subPeers: new Map(),
        audioEls: new Map(),
        audioNodes: new Map(),
        analysers: new Map(),
        speaking: {},
        levels: {},
        waveEls: {},
        waveBars: {},
        audioCtx: null,
        speakTimer: null,
        speakRaf: null,
        captureError: '',
        offeredTo: new Map(),
        pendingCand: new Map(),
        removing: false,
        sfuAudios: new Map(),
        sfuSources: new Map(),
      },
      keyHandler: null,
      restoreFocus: null,
    };
  }

  /* Stage 15 — glass connection badge driven by socket, browser online state,
     ICE/RTC peer failure and LiveKit SFU reconnect events. */
  function connView() {
    if (!R) return { state: 'offline', label: 'آفلاین' };
    var net = R.net || {};
    if (!R.wsReady || net.offline) return { state: 'offline', label: 'آفلاین' };
    if (net.rtcWeak || net.sfuWeak) return { state: 'weak', label: 'اتصال ضعیف' };
    if (R.connReady) return { state: 'connected', label: 'متصل' };
    return { state: 'connecting', label: 'در حال اتصال…' };
  }
  function refreshConnBadge() {
    if (!R || !R.refs || !R.refs.conn) return;
    var v = connView();
    R.connState = v.state;
    var badge = R.refs.conn;
    badge.dataset.state = v.state;
    badge.setAttribute('aria-label', 'وضعیت اتصال: ' + v.label);
    if (R.refs.connTxt) R.refs.connTxt.textContent = v.label;
  }

  function openRoom(idOrObj) {
    var id = typeof idOrObj === 'object' && idOrObj ? String(idOrObj.id || '') : String(idOrObj || '');
    if (!id) return;
    if (R && R.id === id && R.root && R.root.isConnected) return;
    if (R) closeRoom('switch');
    closeSheet();
    var overlay = el('div', 'vx-spaces-overlay');
    overlay.dir = 'rtl';
    overlay.hidden = true;
    overlay._vxClose = function () { closeRoom('leave'); };
    document.body.appendChild(overlay);
    try { if (typeof VX_FULL_OVERLAYS !== 'undefined' && !VX_FULL_OVERLAYS.some(function (k) { return k.sel === '.vx-spaces-overlay'; })) VX_FULL_OVERLAYS.push({ sel: '.vx-spaces-overlay', close: '_vxClose' }); } catch (e) {}
    try { if (typeof vxOverlayOpen === 'function') vxOverlayOpen(); } catch (e) {}

    var rr = newRoomState(id);
    rr.root = overlay;
    rr.restoreFocus = document.activeElement;
    rr.wsReady = wsOpen();
    try { rr.net.offline = (typeof navigator !== 'undefined' && navigator.onLine === false); } catch (eOn) {}
    R = rr;
    rr.netOnline = function () {
      if (R !== rr || rr.closed) return;
      rr.net.offline = false;
      refreshConnBadge();
    };
    rr.netOffline = function () {
      if (R !== rr || rr.closed) return;
      rr.net.offline = true;
      refreshConnBadge();
    };
    try { window.addEventListener('online', rr.netOnline); window.addEventListener('offline', rr.netOffline); } catch (eNet) {}

    buildRoomShell(overlay);
    overlay.hidden = false;
    overlay.appendChild(buildRoomLoading());

    rr.keyHandler = function (e) {
      if (!R || R !== rr) return;
      if (e.key === 'Escape') {
        if (S.sheet) return;
        if (R.media.pickerOpen) { R.media.pickerOpen = false; renderMusic(); return; }
        e.preventDefault(); e.stopPropagation();
        closeRoom('leave');
      }
    };
    try { document.addEventListener('keydown', rr.keyHandler); } catch (e) {}

    apiJson('/api/spaces/' + encodeURIComponent(id)).then(function (res) {
      if (R !== rr || rr.closed) return;
      if (!res.ok) {
        say((res.d && res.d.error) || 'اتاق پیدا نشد', 'error');
        closeRoom('ended');
        return;
      }
      rr.space = res.d.space || null;
      rr.joined = !!res.d.joined;
      rr.vip = !!res.d.vip;
      rr.media.prevVipMusic = !!(rr.space && rr.space.vipMusic);
      rr.me = myName();
      removeLoading();
      buildRoomContent();
      renderAll();
      rr.joined = true;
      sendJoin();
      if (rr.vip) loadMediaLibrary();
      fetchIceConfig();
      startTicker();
    }).catch(function () {
      if (R !== rr || rr.closed) return;
      say('خطای شبکه — اتاق بارگذاری نشد', 'error');
      closeRoom('ended');
    });
  }

  function buildRoomLoading() {
    var box = el('div', 'vx-spaces-loading');
    var sk = el('div', 'spaces-skel-list');
    for (var i = 0; i < 2; i++) {
      var c = el('div', 'spaces-skel');
      c.append(el('div', 'spaces-skel-av'), el('div', 'spaces-skel-col'));
      c.querySelector('.spaces-skel-col').append(el('div', 'spaces-skel-line w60'), el('div', 'spaces-skel-line w40'));
      sk.appendChild(c);
    }
    var txt = el('div', 'vx-spaces-loading-txt', 'در حال اتصال به اتاق…');
    box.append(sk, txt);
    return box;
  }
  function removeLoading() {
    if (!R || !R.root) return;
    try { R.root.querySelectorAll('.vx-spaces-loading').forEach(function (n) { n.remove(); }); } catch (e) {}
  }

  function sendJoin() {
    if (!R || R.closed) return;
    var ok = wsSend({ type: 'space-join', spaceId: R.id });
    if (ok) { R.wsReady = true; setOffline(false); }
    else { R.wsReady = false; setOffline(true); }
    refreshConnBadge();
  }

  function setOffline(off) {
    if (!R) return;
    if (R.net) R.net.offline = !!off;
    if (!R.refs || !R.refs.offline) { refreshConnBadge(); return; }
    R.refs.offline.hidden = !off;
    refreshConnBadge();
  }

  function buildRoomShell(overlay) {
    overlay.textContent = '';
  }

  function buildRoomContent() {
    if (!R || !R.root) return;
    var rr = R;
    var overlay = rr.root;
    overlay.textContent = '';
    var room = el('div', 'vx-space-room');
    room.dataset.id = rr.id;
    rr.refs.room = room;

    var top = el('header', 'vx-space-top');
    var closeBtn = el('button', 'vx-space-circle');
    closeBtn.type = 'button'; closeBtn.dataset.a = 'close';
    closeBtn.setAttribute('aria-label', 'بستن اتاق');
    closeBtn.appendChild(iconNode('chevron-right'));
    var heading = el('div', 'vx-space-heading');
    var title = el('h2', 'vx-space-title');
    var sub = el('div', 'vx-space-sub');
    var live = el('span', 'vx-space-live');
    live.appendChild(el('span', 'space-live-dot'));
    live.appendChild(document.createTextNode('زنده'));
    var timer = el('span', 'vx-space-timer');
    var count = el('span', 'vx-space-count');
    sub.append(live, timer, count);
    heading.append(title, sub);
    var connBadge = el('span', 'vx-space-conn');
    connBadge.dataset.state = 'connecting';
    connBadge.setAttribute('role', 'status');
    connBadge.setAttribute('aria-live', 'polite');
    connBadge.appendChild(el('span', 'vx-space-conn-dot'));
    var connTxt = el('span', 'vx-space-conn-txt', 'در حال اتصال…');
    connBadge.appendChild(connTxt);
    var editBtn = el('button', 'vx-space-circle');
    editBtn.type = 'button'; editBtn.dataset.a = 'edit';
    editBtn.setAttribute('aria-label', 'ویرایش اتاق');
    editBtn.appendChild(iconNode('pencil'));
    /* The single «پایان اتاق» action lives in the bottom dock; the header no
       longer repeats it (on narrow phones the two buttons collided). */
    top.append(closeBtn, heading, connBadge, editBtn);
    room.appendChild(top);

    var scopeBadge = el('div', 'vx-space-scope-badge');
    scopeBadge.hidden = true;
    scopeBadge.appendChild(iconNode('headphones'));
    var scopeBadgeTxt = el('span');
    scopeBadge.appendChild(scopeBadgeTxt);
    room.appendChild(scopeBadge);

    var topic = el('p', 'vx-space-topic');
    room.appendChild(topic);

    var scroll = el('div', 'vx-space-scroll');
    var stage = el('section', 'vx-space-stage');
    stage.setAttribute('aria-label', 'استیج سخنرانان');
    var queue = el('section', 'vx-space-queue');
    queue.hidden = true;
    var listenerSec = el('section', 'vx-space-listeners-sec');
    var lHead = el('h3', 'vx-space-sec-title', 'شنوندگان');
    var listeners = el('div', 'vx-space-listeners');
    listenerSec.append(lHead, listeners);
    scroll.append(stage, queue, listenerSec);
    room.appendChild(scroll);

    var music = el('section', 'vx-space-music');
    music.setAttribute('aria-label', 'موسیقی پس‌زمینه');
    room.appendChild(music);

    var fxLayer = el('div', 'vx-space-fx-layer');
    fxLayer.setAttribute('aria-hidden', 'true');
    room.appendChild(fxLayer);

    var reactbar = el('div', 'vx-space-reactbar');
    reactbar.hidden = true;
    REACTIONS.forEach(function (em) {
      var b = el('button', 'vx-space-emoji', em);
      b.type = 'button'; b.dataset.a = 'react'; b.dataset.emoji = em;
      b.setAttribute('aria-label', 'ری‌اکشن ' + em);
      reactbar.appendChild(b);
    });
    room.appendChild(reactbar);

    var dock = el('footer', 'vx-space-dock');
    room.appendChild(dock);

    var audio = el('audio', 'vx-space-audio');
    audio.preload = 'metadata';
    audio.setAttribute('playsinline', '');
    room.appendChild(audio);

    var offline = el('div', 'vx-space-offline');
    offline.hidden = true;
    offline.appendChild(iconNode('wifi-off'));
    offline.appendChild(el('span', '', 'اتصال قطع شد — در حال تلاش برای اتصال مجدد…'));
    room.appendChild(offline);

    var editWrap = el('div', 'vx-space-editwrap');
    editWrap.hidden = true;
    room.appendChild(editWrap);

    overlay.appendChild(room);

    rr.refs.top = top; rr.refs.closeBtn = closeBtn;
    rr.refs.title = title; rr.refs.topic = topic; rr.refs.timer = timer; rr.refs.count = count;
    rr.refs.scopeBadge = scopeBadge; rr.refs.scopeBadgeTxt = scopeBadgeTxt;
    rr.refs.conn = connBadge; rr.refs.connTxt = connTxt;
    rr.refs.editBtn = editBtn;
    rr.refs.scroll = scroll; rr.refs.stage = stage; rr.refs.queue = queue;
    rr.refs.listenersSec = listenerSec; rr.refs.lHead = lHead; rr.refs.listeners = listeners;
    rr.refs.music = music; rr.refs.fx = fxLayer; rr.refs.reactbar = reactbar; rr.refs.dock = dock;
    rr.refs.audio = audio; rr.refs.offline = offline; rr.refs.editWrap = editWrap;

    room.addEventListener('click', onRoomClick);
    room.addEventListener('input', onRoomInput);
    audio.addEventListener('loadedmetadata', onAudioMeta);
    audio.addEventListener('canplay', onAudioCanPlay);
    audio.addEventListener('timeupdate', function () { if (R === rr) updateMusicProgress(); });
    audio.addEventListener('ended', onAudioEnded);
    audio.addEventListener('error', function () {
      if (R !== rr) return;
      if (!rr.media.current) return;
      if (!rr.media.errorNotified) {
        rr.media.errorNotified = true;
        say('این فایل قابل پخش نیست', 'error');
      }
    });
    try { audio.volume = Math.max(0, Math.min(1, rr.media.volume / 100)); } catch (e) {}
    paint(room);
  }

  /* ── room event delegation ────────────────────────────────────────────── */
  function onRoomClick(e) {
    if (!R) return;
    var t = e.target && e.target.closest ? e.target.closest('[data-a]') : null;
    if (!t || !R.root || !R.root.contains(t)) {
      // click on progress bar seeks for the host
      var pr = e.target && e.target.closest ? e.target.closest('.vx-space-progress') : null;
      if (pr && R.space && R.space.host === R.me && R.media.current && !R.media.remote) {
        var rect = pr.getBoundingClientRect();
        if (rect.width > 0) {
          var frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          hostSeekFraction(frac);
        }
      }
      return;
    }
    var a = t.dataset.a;
    var sp = R.space;
    if (!sp) return;
    var me = memberOf(sp, R.me) || { role: 'listener' };
    var isHost = sp.host === R.me;
    if (a === 'close' || a === 'leave') { closeRoom('leave'); return; }
    if (a === 'edit') { openEditSheet(); return; }
    if (a === 'end') { endRoom(); return; }
    if (a === 'hand') {
      wsSend({ type: 'space-hand', spaceId: R.id, up: !me.handRaised });
      vibrate(10);
      return;
    }
    if (a === 'mic') {
      var on = !!me.muted;
      wsSend({ type: 'space-mic', spaceId: R.id, on: on });
      vibrate(10);
      if (on) { try { resumeAudioCtx(); } catch (e2) {} }
      return;
    }
    if (a === 'stepdown') { wsSend({ type: 'space-stepdown', spaceId: R.id }); return; }
    if (a === 'mute-all') { wsSend({ type: 'space-mute-all', spaceId: R.id, muted: !sp.mutedAll }); vibrate(14); return; }
    if (a === 'demote') { wsSend({ type: 'space-invite-speaker', spaceId: R.id, username: t.dataset.user, on: false }); return; }
    if (a === 'approve') { wsSend({ type: 'space-invite-speaker', spaceId: R.id, username: t.dataset.user, on: true }); vibrate(12); return; }
    if (a === 'reject') { wsSend({ type: 'space-hand', spaceId: R.id, username: t.dataset.user, up: false }); return; }
    if (a === 'host-mute') {
      if (!isHost) return;
      var hmUser = t.dataset.user;
      var hmTarget = memberOf(sp, hmUser);
      if (!hmTarget || hmTarget.role === 'listener') return;
      wsSend({ type: 'space-mute', spaceId: R.id, username: hmUser, muted: !hmTarget.hostMuted });
      vibrate(12);
      return;
    }
    if (a === 'kick') { wsSend({ type: 'space-kick', spaceId: R.id, username: t.dataset.user }); vibrate(16); return; }
    if (a === 'react-toggle') {
      var bar = R.refs.reactbar;
      if (bar) { bar.hidden = !bar.hidden; }
      return;
    }
    if (a === 'react') {
      var emoji = t.dataset.emoji || '';
      if (REACTIONS.indexOf(emoji) === -1) return;
      wsSend({ type: 'space-react', spaceId: R.id, emoji: emoji });
      var myCard = memberOf(sp, R.me);
      spawnFx(emoji, (myCard && (myCard.displayName || myCard.username)) || R.me, true);
      vibrate(10);
      if (R.refs.reactbar) R.refs.reactbar.hidden = true;
      return;
    }
    if (a === 'music-enable') {
      wsSend({ type: 'space-update', spaceId: R.id, vipMusic: true });
      return;
    }
    if (a === 'music-toggle') { hostTogglePlay(); return; }
    if (a === 'music-prev') { hostStep(-1); return; }
    if (a === 'music-next') { hostStep(1); return; }
    if (a === 'music-picker') { R.media.pickerOpen = !R.media.pickerOpen; renderMusic(); return; }
    if (a === 'music-pick') {
      var it = R.media.items.filter(function (x) { return x && x.id === t.dataset.item; })[0];
      if (it) { R.media.pickerOpen = false; hostPickItem(it); }
      return;
    }
    if (a === 'music-unlock') { unlockAudio(); return; }
    if (a === 'music-stop') { hostStop(true); return; }
    if (!isHost && (a === 'demote' || a === 'approve' || a === 'reject' || a === 'kick' || a === 'host-mute' || a === 'end' || a === 'mute-all')) return;
  }

  function onRoomInput(e) {
    if (!R) return;
    var t = e.target;
    if (!t || !t.dataset) return;
    if (t.dataset.a === 'volume') {
      var v = Math.max(0, Math.min(100, Number(t.value) || 0));
      R.media.volume = Math.round(v);
      lsSet('vx_space_media_volume', String(R.media.volume));
      try { if (R.refs.audio) R.refs.audio.volume = R.media.volume / 100; } catch (e2) {}
    }
  }

  function endRoom() {
    if (!R || R.ending) return;
    var sp = R.space;
    if (!sp || sp.host !== R.me) return;
    R.ending = true;
    var btn = R.refs && R.refs.dock ? R.refs.dock.querySelector('[data-a="end"]') : null;
    if (btn) btn.disabled = true;
    var ask = null;
    try {
      if (window.VXShared && typeof window.VXShared.confirmDialog === 'function') {
        ask = window.VXShared.confirmDialog({
          title: 'پایان اتاق؟',
          text: 'اتاق برای همهٔ حاضرین بسته می‌شود و دیگر نمی‌توانند وارد شوند.',
          ok: 'پایان اتاق',
          cancel: 'انصراف',
          danger: true,
        });
      } else if (typeof window.uConfirm === 'function') {
        ask = window.uConfirm('اتاق برای همه بسته شود؟');
      } else {
        ask = Promise.resolve(window.confirm('اتاق برای همه بسته شود؟'));
      }
    } catch (e) { ask = Promise.resolve(false); }
    Promise.resolve(ask).then(function (ok) {
      if (!R) return;
      if (!ok) {
        R.ending = false;
        var b2 = R.refs && R.refs.dock ? R.refs.dock.querySelector('[data-a="end"]') : null;
        if (b2) b2.disabled = false;
        return;
      }
      var sent = wsSend({ type: 'space-end', spaceId: R.id });
      if (!sent) {
        R.ending = false;
        var b3 = R.refs && R.refs.dock ? R.refs.dock.querySelector('[data-a="end"]') : null;
        if (b3) b3.disabled = false;
        say('اتصال برقرار نیست — دوباره تلاش کن', 'error');
      }
    });
  }

  /* ═══════════════════════════════════════════════════════════════════════
     RENDERING (state driven)
     ═══════════════════════════════════════════════════════════════════════ */
  function renderAll() {
    if (!R || !R.space) return;
    renderHeader();
    renderStage();
    renderQueue();
    renderListeners();
    renderDock();
    renderMusic();
    updateTimer();
    var room = R.refs.room;
    if (room) {
      var sp = R.space;
      var me = memberOf(sp, R.me);
      room.dataset.role = me ? me.role : 'none';
      room.dataset.mutedAll = sp.mutedAll ? 'true' : 'false';
      room.dataset.vipMusic = sp.vipMusic ? 'true' : 'false';
      room.dataset.joined = R.joined ? 'true' : 'false';
      room.dataset.scopeType = sp.scopeType || 'public';
      room.dataset.transport = sp.transport || 'mesh';
      room.dataset.listeners = String(sp.listenersCount || 0);
      room.dataset.maxListeners = String(sp.maxListeners || S.listData.maxListeners || 8);
    }
    refreshConnBadge();
    paint(R.root);
  }

  function renderHeader() {
    var sp = R.space, refs = R.refs;
    if (!sp || !refs.title) return;
    refs.title.textContent = sp.title || 'اتاق صوتی';
    if (refs.scopeBadge && refs.scopeBadgeTxt) {
      var hasScope = !!(sp.scopeName && (sp.scopeType === 'group' || sp.scopeType === 'channel'));
      refs.scopeBadge.hidden = !hasScope;
      if (hasScope) refs.scopeBadgeTxt.textContent = (sp.scopeType === 'channel' ? 'کانال' : 'گروه') + ' · ' + sp.scopeName;
    }
    refs.topic.textContent = sp.topic || '';
    refs.topic.hidden = !sp.topic;
    var lcap = Number(sp.maxListeners) || S.listData.maxListeners || 0;
    refs.count.textContent = toFa(sp.memberCount || 0) + ' نفر' + (lcap ? ' · ظرفیت شنونده ' + toFa(lcap) : '');
    var isHost = sp.host === R.me;
    refs.editBtn.hidden = !isHost;
  }

  function renderStage() {
    var sp = R.space, stage = R.refs.stage;
    if (!stage) return;
    stage.textContent = '';
    R.rtc.waveEls = {};
    R.rtc.waveBars = {};
    var cards = {};
    var barCount = Math.max(8, Math.min(32, Number(sp.waveBars) || S.listData.waveBars || 24));
    var list = (sp.members || []).filter(function (m) { return m && (m.role === 'host' || m.role === 'speaker'); });
    list.sort(function (a, b) {
      if (a.role !== b.role) return a.role === 'host' ? -1 : 1;
      return (a.joinedAt || 0) - (b.joinedAt || 0);
    });
    var isHostViewer = sp.host === R.me;
    var reduce = prefReduce();
    list.forEach(function (m) {
      var card = el('div', 'vx-space-card');
      card.dataset.user = m.username;
      card.dataset.role = m.role;
      if (m.role === 'host') card.classList.add('is-host');
      if (m.username === R.me) card.classList.add('is-me');
      if (m.muted) card.classList.add('is-muted');
      if (m.hostMuted) card.classList.add('is-hostmuted');
      if (R.rtc.speaking && R.rtc.speaking[m.username]) card.classList.add('is-speaking');
      var avWrap = el('div', 'vx-space-avwrap');
      var av = avatarOf(m, 'lg');
      av.classList.add('vx-space-av');
      avWrap.appendChild(av);
      avWrap.appendChild(el('span', 'vx-space-speaking-ring'));
      /* Stage 14 — real analyser-driven waveform ring around the avatar.
         Each bar sits on a fixed angle; JS updates only its radial scale. */
      var wave = el('div', 'vx-space-wave');
      wave.setAttribute('aria-hidden', 'true');
      wave.dataset.user = m.username;
      var bars = [];
      for (var bi = 0; bi < barCount; bi++) {
        var bar = el('i', 'vx-space-wave-bar');
        var ang = (bi / barCount) * 360;
        bar.style.transform = 'translate(-50%, -50%) rotate(' + ang.toFixed(1) + 'deg) translateY(-50px) scaleY(' + (reduce ? '0.35' : '0.35') + ')';
        wave.appendChild(bar);
        bars.push(bar);
      }
      avWrap.appendChild(wave);
      R.rtc.waveEls[m.username] = wave;
      R.rtc.waveBars[m.username] = bars;
      if (m.muted) {
        var badge = el('span', 'vx-space-micbadge');
        badge.appendChild(iconNode('mic-off'));
        badge.setAttribute('aria-label', 'میکروفون خاموش');
        avWrap.appendChild(badge);
      }
      card.appendChild(avWrap);
      var name = el('div', 'vx-space-name', m.displayName || m.username);
      card.appendChild(name);
      var role = el('div', 'vx-space-role');
      role.appendChild(iconNode(m.role === 'host' ? 'crown' : 'mic'));
      role.appendChild(el('span', '', m.role === 'host' ? 'میزبان' : 'سخنران'));
      if (m.username === R.me) {
        var meSpan = el('span', 'vx-space-me-tag', 'شما');
        role.appendChild(meSpan);
      }
      card.appendChild(role);
      if (isHostViewer && m.username !== sp.host) {
        var acts = el('div', 'vx-space-card-acts');
        var hm = el('button', 'vx-space-mini' + (m.hostMuted ? ' is-active' : ''));
        hm.type = 'button'; hm.dataset.a = 'host-mute'; hm.dataset.user = m.username;
        hm.setAttribute('aria-label', (m.hostMuted ? 'رفع بی‌صدایی ' : 'بی‌صدا کردن ') + (m.displayName || m.username));
        hm.title = m.hostMuted ? 'رفع بی‌صدایی' : 'بی‌صدا کردن توسط میزبان';
        hm.appendChild(iconNode(m.hostMuted ? 'mic' : 'mic-off'));
        var dem = el('button', 'vx-space-mini');
        dem.type = 'button'; dem.dataset.a = 'demote'; dem.dataset.user = m.username;
        dem.setAttribute('aria-label', 'حذف ' + (m.displayName || m.username) + ' از سخنرانان');
        dem.title = 'حذف از سخنرانان';
        dem.appendChild(iconNode('arrow-down'));
        var kick = el('button', 'vx-space-mini danger');
        kick.type = 'button'; kick.dataset.a = 'kick'; kick.dataset.user = m.username;
        kick.setAttribute('aria-label', 'اخراج ' + (m.displayName || m.username) + ' از اتاق');
        kick.title = 'اخراج از اتاق';
        kick.appendChild(iconNode('ban'));
        acts.append(hm, dem, kick);
        card.appendChild(acts);
      }
      stage.appendChild(card);
      cards[m.username] = card;
    });
    R.cardEls = cards;
  }

  function renderQueue() {
    var sp = R.space, q = R.refs.queue;
    if (!q) return;
    q.textContent = '';
    var isHost = sp.host === R.me;
    if (!isHost) { q.hidden = true; return; }
    var waiting = (sp.members || []).filter(function (m) { return m && m.role === 'listener' && m.handRaised; });
    if (!waiting.length) { q.hidden = true; return; }
    q.hidden = false;
    var head = el('div', 'vx-space-sec-head');
    head.appendChild(el('h3', 'vx-space-sec-title', 'درخواست‌های صحبت'));
    var cnt = el('span', 'vx-space-queue-count', toFa(waiting.length));
    head.appendChild(cnt);
    q.appendChild(head);
    var rows = el('div', 'vx-space-qrows');
    waiting.forEach(function (m) {
      var row = el('div', 'vx-space-qrow');
      row.dataset.user = m.username;
      var av = avatarOf(m, 'sm'); av.classList.add('vx-space-qav');
      row.appendChild(av);
      row.appendChild(el('span', 'vx-space-qname', m.displayName || m.username));
      var btns = el('div', 'vx-space-qbtns');
      var ok = el('button', 'vx-space-qbtn approve');
      ok.type = 'button'; ok.dataset.a = 'approve'; ok.dataset.user = m.username;
      ok.setAttribute('aria-label', 'تأیید صحبت ' + (m.displayName || m.username));
      ok.appendChild(iconNode('check'));
      ok.appendChild(el('span', '', 'تأیید'));
      var no = el('button', 'vx-space-qbtn reject');
      no.type = 'button'; no.dataset.a = 'reject'; no.dataset.user = m.username;
      no.setAttribute('aria-label', 'رد درخواست ' + (m.displayName || m.username));
      no.appendChild(iconNode('x'));
      no.appendChild(el('span', '', 'رد'));
      btns.append(ok, no);
      row.appendChild(btns);
      rows.appendChild(row);
    });
    q.appendChild(rows);
  }

  function renderListeners() {
    var sp = R.space, box = R.refs.listeners;
    if (!box) return;
    box.textContent = '';
    var ls = (sp.members || []).filter(function (m) { return m && m.role === 'listener'; });
    var lcap = Number(sp.maxListeners) || S.listData.maxListeners || 0;
    R.refs.lHead.textContent = 'شنوندگان (' + toFa(ls.length) + (lcap ? ' از ' + toFa(lcap) : '') + ')';
    var isHost = sp.host === R.me;
    if (!ls.length) {
      box.appendChild(el('div', 'vx-space-listeners-empty', 'هنوز شنونده‌ای نیست — دوستانت را به اتاق دعوت کن.'));
      return;
    }
    ls.sort(function (a, b) { return (a.joinedAt || 0) - (b.joinedAt || 0); });
    ls.forEach(function (m) {
      var chip = el('div', 'vx-space-listener');
      chip.dataset.user = m.username;
      if (m.username === R.me) chip.classList.add('is-me');
      if (m.handRaised) chip.classList.add('has-hand');
      var av = avatarOf(m, 'sm');
      av.classList.add('vx-space-listener-av');
      chip.appendChild(av);
      var nm = el('span', 'vx-space-listener-name', m.displayName || m.username);
      chip.appendChild(nm);
      if (m.handRaised) {
        var hb = el('span', 'vx-space-handbadge');
        hb.appendChild(iconNode('chevrons-up'));
        hb.setAttribute('aria-label', 'دست بلند کرده');
        chip.appendChild(hb);
      }
      if (isHost && m.username !== sp.host) {
        var k = el('button', 'vx-space-mini danger');
        k.type = 'button'; k.dataset.a = 'kick'; k.dataset.user = m.username;
        k.setAttribute('aria-label', 'اخراج ' + (m.displayName || m.username) + ' از اتاق');
        k.appendChild(iconNode('ban'));
        chip.appendChild(k);
      }
      box.appendChild(chip);
    });
  }

  function dockBtn(a, icon, label, cls) {
    var b = el('button', 'vx-space-dbtn' + (cls ? ' ' + cls : ''));
    b.type = 'button'; b.dataset.a = a;
    b.appendChild(iconNode(icon));
    b.appendChild(el('span', 'vx-space-dlabel', label));
    return b;
  }
  /* Stage 15 — rail toggle buttons carry an explicit on/off visual state
     (is-on/is-off + text chip) so the state is readable in both themes. */
  function toggleDockBtn(a, icon, label, on, cls) {
    var stateText = on ? 'روشن' : 'خاموش';
    var b = el('button', 'vx-space-dbtn vx-space-togglebtn ' + (on ? 'is-on' : 'is-off') + (cls ? ' ' + cls : ''));
    b.type = 'button'; b.dataset.a = a;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.setAttribute('aria-label', label + ' — ' + stateText);
    b.title = label + ': ' + stateText;
    b.appendChild(iconNode(icon));
    b.appendChild(el('span', 'vx-space-dlabel', label));
    b.appendChild(el('span', 'vx-space-dstate', stateText));
    return b;
  }

  function renderDock() {
    var sp = R.space, dock = R.refs.dock;
    if (!dock) return;
    dock.textContent = '';
    var me = memberOf(sp, R.me) || { role: 'listener', muted: false, handRaised: false };
    var isHost = sp.host === R.me;
    if (me.role === 'listener') {
      var hand = toggleDockBtn('hand', 'chevrons-up', 'درخواست صحبت', !!me.handRaised);
      dock.appendChild(hand);
    } else {
      var hostMuted = !isHost && !!me.hostMuted;
      var micOn = !me.muted && !hostMuted;
      var mbtn = toggleDockBtn('mic', micOn ? 'mic' : 'mic-off', hostMuted ? 'بی‌صدا توسط میزبان' : 'میکروفون', micOn, (me.muted || hostMuted) ? 'is-muted' : '');
      if (hostMuted) { mbtn.classList.add('is-locked'); mbtn.disabled = true; mbtn.title = 'میزبان میکروفون شما را بی‌صدا کرده است'; }
      dock.appendChild(mbtn);
      if (!isHost) {
        dock.appendChild(dockBtn('stepdown', 'arrow-down', 'خروج از استیج'));
      }
    }
    var react = dockBtn('react-toggle', 'smile', 'ری‌اکشن', '');
    react.setAttribute('aria-haspopup', 'true');
    dock.appendChild(react);
    if (isHost) {
      var ma = toggleDockBtn('mute-all', sp.mutedAll ? 'mic' : 'mic-off', 'بی‌صدا کردن همه', !!sp.mutedAll);
      dock.appendChild(ma);
      var endBtn = dockBtn('end', 'x', 'پایان اتاق', 'danger');
      if (R.ending) endBtn.disabled = true;
      dock.appendChild(endBtn);
    }
    dock.appendChild(dockBtn('leave', 'log-out', 'خروج', 'ghost'));
  }

  /* ── VIP music panel ──────────────────────────────────────────────────── */
  function currentMediaItem() {
    if (!R) return null;
    var m = R.media;
    return (m.current && m.current.item) || (m.remote && m.remote.item) || null;
  }

  function renderMusic() {
    var sp = R.space, box = R.refs.music;
    if (!sp || !box) return;
    box.textContent = '';
    var m = R.media;
    var isHost = sp.host === R.me;
    var cur = currentMediaItem();
    var remoteBy = m.remote && m.remote.by ? m.remote.by : null;
    box.dataset.vipMusic = sp.vipMusic ? 'true' : 'false';
    box.dataset.vip = R.vip ? 'true' : 'false';

    if (!sp.vipMusic) {
      var rowOff = el('div', 'vx-space-mrow');
      if (R.vip && isHost) {
        var ic1 = el('span', 'vx-space-mic-ic'); ic1.appendChild(iconNode('music'));
        rowOff.appendChild(ic1);
        rowOff.appendChild(el('span', 'vx-space-mtxt', 'موسیقی پس‌زمینهٔ VIP خاموش است'));
        var en = el('button', 'vx-space-btn primary small');
        en.type = 'button'; en.dataset.a = 'music-enable';
        en.appendChild(iconNode('sparkles'));
        en.appendChild(el('span', '', 'فعال‌سازی موسیقی VIP'));
        rowOff.appendChild(en);
      } else {
        var lk = el('span', 'vx-space-mic-ic'); lk.appendChild(iconNode('lock'));
        rowOff.appendChild(lk);
        rowOff.appendChild(el('span', 'vx-space-mtxt', 'موسیقی پس‌زمینه ویژهٔ VIP'));
        var chip = el('span', 'vx-space-lock'); chip.appendChild(iconNode('lock')); chip.appendChild(el('span', '', 'VIP'));
        rowOff.appendChild(chip);
      }
      box.appendChild(rowOff);
      return;
    }

    var row = el('div', 'vx-space-mrow');
    var lead = el('span', 'vx-space-mic-ic');
    lead.appendChild(iconNode('music'));
    row.appendChild(lead);
    var info = el('div', 'vx-space-minfo');
    var titleLine = el('div', 'vx-space-mtitle');
    titleLine.textContent = cur ? (cur.title || 'آهنگ') : 'موسیقی پس‌زمینه';
    var statusLine = el('div', 'vx-space-mstatus');
    var stTxt = '';
    if (cur) {
      stTxt = m.playing ? 'در حال پخش' : 'متوقف';
      if (remoteBy && remoteBy !== R.me) {
        var byM = memberOf(sp, remoteBy);
        stTxt += ' · پخش توسط ' + ((byM && (byM.displayName || byM.username)) || remoteBy);
      }
    } else {
      stTxt = 'آهنگی انتخاب نشده';
    }
    statusLine.textContent = stTxt;
    info.append(titleLine, statusLine);
    row.appendChild(info);

    if (R.vip) {
      var ctrls = el('div', 'vx-space-mctrls');
      var prev = el('button', 'vx-space-mbtn');
      prev.type = 'button'; prev.dataset.a = 'music-prev';
      prev.setAttribute('aria-label', 'آهنگ قبلی');
      prev.appendChild(iconNode('skip-forward'));
      var tog = el('button', 'vx-space-mbtn play');
      tog.type = 'button'; tog.dataset.a = 'music-toggle';
      tog.setAttribute('aria-label', m.playing ? 'توقف پخش' : 'پخش موسیقی');
      tog.appendChild(iconNode(m.playing ? 'pause' : 'play'));
      var next = el('button', 'vx-space-mbtn');
      next.type = 'button'; next.dataset.a = 'music-next';
      next.setAttribute('aria-label', 'آهنگ بعدی');
      next.appendChild(iconNode('skip-back'));
      var pick = el('button', 'vx-space-mbtn');
      pick.type = 'button'; pick.dataset.a = 'music-picker';
      pick.setAttribute('aria-label', 'انتخاب آهنگ');
      pick.appendChild(iconNode('list-music'));
      ctrls.append(prev, tog, next, pick);
      row.appendChild(ctrls);
    } else {
      var locked = el('span', 'vx-space-lock');
      locked.appendChild(iconNode('lock'));
      locked.appendChild(el('span', '', 'موسیقی پس‌زمینه ویژهٔ VIP'));
      row.appendChild(locked);
    }
    box.appendChild(row);

    if (cur) {
      var progWrap = el('div', 'vx-space-mprogwrap');
      var prog = el('div', 'vx-space-progress');
      prog.dir = 'ltr';
      var fill = el('i', 'vx-space-progress-fill');
      fill.style.width = '0%';
      prog.appendChild(fill);
      var tCur = el('span', 'vx-space-mtime cur', '0:00');
      var tDur = el('span', 'vx-space-mtime dur', '0:00');
      progWrap.append(prog, tCur, tDur);
      box.appendChild(progWrap);
    }

    if (!R.vip && m.autoplayBlocked && cur) {
      var unlock = el('button', 'vx-space-btn primary small vx-space-unlock');
      unlock.type = 'button'; unlock.dataset.a = 'music-unlock';
      unlock.appendChild(iconNode('volume-2'));
      unlock.appendChild(el('span', '', 'شنیدن موسیقی'));
      box.appendChild(unlock);
    }

    if (cur || (R.vip && sp.vipMusic)) {
      var volRow = el('div', 'vx-space-volrow');
      var vic = el('span', 'vx-space-mic-ic'); vic.appendChild(iconNode(m.volume === 0 ? 'volume-x' : 'volume-2'));
      volRow.appendChild(vic);
      var range = el('input', 'vx-space-vol');
      range.type = 'range'; range.min = '0'; range.max = '100'; range.step = '1';
      range.value = String(m.volume);
      range.dataset.a = 'volume';
      range.setAttribute('aria-label', 'بلندی صدای موسیقی');
      volRow.appendChild(range);
      volRow.appendChild(el('span', 'vx-space-volpct', toFa(m.volume) + '٪'));
      box.appendChild(volRow);
    }

    if (R.vip && m.pickerOpen) {
      var picker = el('div', 'vx-space-picker');
      if (m.libraryLoading && !m.libraryLoaded) {
        picker.appendChild(el('div', 'vx-space-picker-empty', 'در حال بارگذاری کتابخانه…'));
      } else if (m.libraryError) {
        picker.appendChild(el('div', 'vx-space-picker-empty', m.libraryError));
      } else if (!m.items.length) {
        picker.appendChild(el('div', 'vx-space-picker-empty', 'هنوز آهنگ صوتی در کتابخانهٔ VIP نداری.'));
      } else {
        m.items.forEach(function (it) {
          var b = el('button', 'vx-space-pick' + (cur && cur.id === it.id ? ' is-current' : ''));
          b.type = 'button'; b.dataset.a = 'music-pick'; b.dataset.item = it.id;
          var ic2 = el('span', 'vx-space-pick-ic'); ic2.appendChild(iconNode('music'));
          b.appendChild(ic2);
          b.appendChild(el('span', 'vx-space-pick-t', it.title || 'آهنگ'));
          if (cur && cur.id === it.id) {
            var dot = el('span', 'vx-space-pick-cur'); dot.appendChild(iconNode('volume-2')); b.appendChild(dot);
          }
          picker.appendChild(b);
        });
      }
      box.appendChild(picker);
    }
    updateMusicProgress();
    paint(box);
  }

  function updateMusicProgress() {
    if (!R || !R.space || !R.refs.music) return;
    var audio = R.refs.audio;
    var box = R.refs.music;
    var cur = currentMediaItem();
    if (!cur || !audio) return;
    var dur = Number(audio.duration);
    if (!isFinite(dur) || dur <= 0) dur = 0;
    var pos = Number(audio.currentTime) || 0;
    var fill = box.querySelector('.vx-space-progress-fill');
    if (fill) fill.style.width = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)).toFixed(1) + '%' : '0%';
    var tc = box.querySelector('.vx-space-mtime.cur');
    var td = box.querySelector('.vx-space-mtime.dur');
    if (tc) tc.textContent = fmtTime(pos);
    if (td) td.textContent = dur > 0 ? fmtTime(dur) : '—';
  }

  function updateTimer() {
    if (!R || !R.space || !R.refs.timer) return;
    var started = Number(R.space.startedAt || R.space.createdAt) || Date.now();
    R.refs.timer.textContent = fmtDuration(Date.now() - started);
  }

  function startTicker() {
    if (!R) return;
    if (R.timers.tick) clearInterval(R.timers.tick);
    R.timers.tick = setInterval(function () {
      if (!R) return;
      updateTimer();
      updateMusicProgress();
    }, 700);
  }

  /* ═══════════════════════════════════════════════════════════════════════
     VIP MEDIA PLAYBACK (host controls, everyone listens in sync)
     ═══════════════════════════════════════════════════════════════════════ */
  function mediaRoom() { return 'space:' + (R ? R.id : ''); }

  function loadMediaLibrary() {
    if (!R || R.closed) return;
    var rr = R;
    var m = rr.media;
    if (m.libraryLoading) return;
    m.libraryLoading = true;
    apiJson('/api/call-media').then(function (res) {
      if (R !== rr || rr.closed) return;
      m.libraryLoading = false;
      if (!res.ok) {
        m.libraryError = (res.d && res.d.error) || 'کتابخانهٔ VIP در دسترس نیست';
        m.libraryLoaded = true;
        renderMusic();
        return;
      }
      var items = Array.isArray(res.d && res.d.items) ? res.d.items : [];
      m.items = items.filter(function (x) { return x && x.kind === 'audio'; });
      m.libraryLoaded = true;
      m.libraryError = '';
      if (res.d && res.d.vip === false) rr.vip = false;
      renderMusic();
    }).catch(function () {
      if (R !== rr || rr.closed) return;
      m.libraryLoading = false;
      m.libraryError = 'خطای شبکه در بارگذاری کتابخانه';
      m.libraryLoaded = true;
      renderMusic();
    });
  }

  function audioEl() { return R && R.refs ? R.refs.audio : null; }

  function hostPickItem(item) {
    if (!R || !R.space || R.space.host !== R.me || !item) return;
    var rr = R, m = rr.media, audio = audioEl();
    if (!audio) return;
    m.remote = null;
    m.current = { item: item, remote: false, by: rr.me };
    m.playing = true;
    m.autoplayBlocked = false;
    m.pendingSeek = 0;
    m.errorNotified = false;
    try {
      if (audio.dataset.itemId !== item.id || audio.dataset.src !== item.url) {
        audio.pause();
        audio.dataset.itemId = item.id;
        audio.dataset.src = item.url;
        audio.src = item.url;
        try { audio.load(); } catch (e) {}
      }
      audio.currentTime = 0;
      audio.volume = m.volume / 100;
      var p = audio.play();
      if (p && p.catch) p.catch(function () { if (R === rr) { m.autoplayBlocked = true; renderMusic(); } });
    } catch (e2) {}
    wsSend({ type: 'call:media', room: mediaRoom(), action: 'load', itemId: item.id, playing: true, position: 0, audience: 'all' });
    renderMusic();
  }

  function hostTogglePlay() {
    if (!R || !R.space) return;
    var isHost = R.space.host === R.me;
    var m = R.media, audio = audioEl();
    if (!audio) return;
    if (!isHost) {
      // listeners cannot broadcast controls; tapping is a local unlock only
      unlockAudio();
      return;
    }
    if (!m.current) {
      if (m.items.length) hostPickItem(m.items[0]);
      else if (!m.libraryLoaded && !m.libraryLoading) { loadMediaLibrary(); say('کتابخانه در حال بارگذاری است'); }
      else say('ابتدا یک آهنگ از کتابخانه انتخاب کن');
      return;
    }
    if (m.playing) {
      m.playing = false;
      var pos = Number(audio.currentTime) || 0;
      try { audio.pause(); } catch (e) {}
      wsSend({ type: 'call:media', room: mediaRoom(), action: 'pause', position: pos });
      renderMusic();
    } else {
      m.playing = true;
      m.autoplayBlocked = false;
      try {
        var p = audio.play();
        if (p && p.catch) p.catch(function () { if (R) { R.media.autoplayBlocked = true; renderMusic(); } });
      } catch (e2) {}
      wsSend({ type: 'call:media', room: mediaRoom(), action: 'play', position: Number(audio.currentTime) || 0 });
      renderMusic();
    }
  }

  function hostStep(dir) {
    if (!R || !R.space || R.space.host !== R.me) return;
    var m = R.media;
    if (!m.items.length) { if (!m.libraryLoaded) loadMediaLibrary(); return; }
    var idx = -1;
    if (m.current && m.current.item) {
      for (var i = 0; i < m.items.length; i++) if (m.items[i].id === m.current.item.id) { idx = i; break; }
    }
    var next = idx < 0 ? 0 : (idx + dir + m.items.length) % m.items.length;
    hostPickItem(m.items[next]);
  }

  function hostSeekFraction(frac) {
    if (!R || !R.space || R.space.host !== R.me) return;
    var audio = audioEl();
    if (!audio) return;
    var dur = Number(audio.duration);
    if (!isFinite(dur) || dur <= 0) return;
    var pos = Math.max(0, Math.min(dur - 0.05, frac * dur));
    try { audio.currentTime = pos; } catch (e) {}
    wsSend({ type: 'call:media', room: mediaRoom(), action: 'seek', position: pos });
    updateMusicProgress();
  }

  function hostStop(sendRemote) {
    if (!R) return;
    var m = R.media, audio = audioEl();
    m.current = null;
    m.remote = null;
    m.playing = false;
    m.autoplayBlocked = false;
    m.pendingSeek = null;
    if (audio) {
      try { audio.pause(); } catch (e) {}
      try { audio.removeAttribute('src'); audio.dataset.src = ''; audio.dataset.itemId = ''; audio.load(); } catch (e2) {}
    }
    if (sendRemote && R.space && R.space.host === R.me) {
      wsSend({ type: 'call:media', room: mediaRoom(), action: 'stop' });
    }
    renderMusic();
  }

  function stopLocalOnly() {
    if (!R) return;
    var m = R.media, audio = audioEl();
    if (m.current && !m.current.remote) {
      m.current = null;
      m.playing = false;
      if (audio) {
        try { audio.pause(); } catch (e) {}
        try { audio.removeAttribute('src'); audio.dataset.src = ''; audio.dataset.itemId = ''; audio.load(); } catch (e2) {}
      }
    }
  }

  function remotePosition(st, serverAt) {
    var now = Date.now();
    var base = Math.max(0, Number(st && st.position) || 0);
    if (!st || !st.playing) return base;
    var at = Number(st.at) || 0;
    var srv = Number(serverAt) || at || now;
    var elapsed = Math.max(0, (srv - at) / 1000) + Math.max(0, (now - srv) / 1000);
    return base + elapsed;
  }

  function applyRemoteMedia(st, serverAt) {
    if (!R || !st || !st.item) return;
    if (st.item.kind && st.item.kind !== 'audio') return;
    var rr = R, m = rr.media, audio = audioEl();
    if (!audio) return;
    var same = m.remote && m.remote.item && m.remote.item.id === st.item.id && m.remote.by === st.by;
    var pos = remotePosition(st, serverAt);
    m.current = { item: st.item, remote: true, by: st.by };
    m.remote = { by: st.by, item: st.item, playing: !!st.playing };
    m.playing = !!st.playing;
    m.autoplayBlocked = false;
    m.errorNotified = false;
    if (!same || audio.dataset.src !== st.item.url) {
      audio.pause();
      audio.dataset.itemId = st.item.id;
      audio.dataset.src = st.item.url;
      audio.src = st.item.url;
      m.pendingSeek = pos;
      try { audio.load(); } catch (e) {}
    } else {
      if (audio.readyState >= 1 && Math.abs((Number(audio.currentTime) || 0) - pos) > 1.4) {
        try { audio.currentTime = pos; } catch (e2) {}
      } else if (audio.readyState < 1) {
        m.pendingSeek = pos;
      }
    }
    try { audio.volume = m.volume / 100; } catch (e3) {}
    if (st.playing) {
      try {
        var p = audio.play();
        if (p && p.catch) {
          p.catch(function () {
            if (R !== rr) return;
            rr.media.autoplayBlocked = true;
            renderMusic();
          });
        }
      } catch (e4) {}
    } else {
      try { audio.pause(); } catch (e5) {}
      if (audio.readyState >= 1) { try { audio.currentTime = pos; } catch (e6) {} }
    }
    renderMusic();
  }

  function restoreOwnMedia(st, serverAt) {
    if (!R || !st || !st.item) return;
    if (st.item.kind && st.item.kind !== 'audio') return;
    if (!R.space || R.space.host !== R.me) return;
    var rr = R, m = rr.media, audio = audioEl();
    if (!audio) return;
    var pos = remotePosition(st, serverAt);
    m.remote = null;
    m.current = { item: st.item, remote: false, by: rr.me };
    m.playing = !!st.playing;
    m.errorNotified = false;
    if (audio.dataset.itemId !== st.item.id || audio.dataset.src !== st.item.url) {
      audio.dataset.itemId = st.item.id;
      audio.dataset.src = st.item.url;
      audio.src = st.item.url;
      m.pendingSeek = pos;
      try { audio.load(); } catch (e) {}
    } else if (audio.readyState >= 1) {
      try { audio.currentTime = pos; } catch (e2) {}
    } else {
      m.pendingSeek = pos;
    }
    try { audio.volume = m.volume / 100; } catch (e3) {}
    if (st.playing) {
      try {
        var p = audio.play();
        if (p && p.catch) p.catch(function () { if (R === rr) { rr.media.autoplayBlocked = true; renderMusic(); } });
      } catch (e4) {}
    }
    renderMusic();
  }

  function unlockAudio() {
    if (!R) return;
    var m = R.media, audio = audioEl();
    if (!audio) return;
    m.autoplayBlocked = false;
    try { resumeAudioCtx(); } catch (e) {}
    if (m.current) {
      try {
        audio.volume = m.volume / 100;
        if (!audio.dataset.src) audio.src = m.current.item.url;
        var p = audio.play();
        if (p && p.catch) p.catch(function () {});
      } catch (e2) {}
    }
    renderMusic();
  }

  function onAudioMeta() {
    if (!R) return;
    var audio = audioEl();
    if (!audio) return;
    if (R.media.pendingSeek !== null && R.media.pendingSeek !== undefined) {
      try { audio.currentTime = Math.max(0, Number(R.media.pendingSeek) || 0); } catch (e) {}
      R.media.pendingSeek = null;
    }
    updateMusicProgress();
    if (R.media.playing && !R.media.remote) {
      // noop: host already called play()
    }
  }

  function onAudioCanPlay() {
    if (!R) return;
    var audio = audioEl();
    if (!audio) return;
    if (R.media.pendingSeek !== null && R.media.pendingSeek !== undefined) {
      try { audio.currentTime = Math.max(0, Number(R.media.pendingSeek) || 0); } catch (e) {}
      R.media.pendingSeek = null;
    }
    if (R.media.remote && R.media.playing) {
      try {
        var p = audio.play();
        if (p && p.catch) p.catch(function () { if (R) { R.media.autoplayBlocked = true; renderMusic(); } });
      } catch (e2) {}
    }
  }

  function onAudioEnded() {
    if (!R) return;
    var m = R.media;
    if (m.current && !m.current.remote) {
      if (!m.playing) return;
      if (m.items.length > 1) { hostStep(1); }
      else { hostStop(true); }
      return;
    }
    if (m.current && m.current.remote) {
      m.playing = false;
      renderMusic();
    }
  }

  /* ═══════════════════════════════════════════════════════════════════════
     WEBRTC MESH (pub offers from speakers, sub answers from receivers)
     ═══════════════════════════════════════════════════════════════════════ */
  function iceConfig() {
    var cfg = { iceServers: [] };
    try {
      if (typeof CALL !== 'undefined' && CALL) {
        if (Array.isArray(CALL.iceServers) && CALL.iceServers.length) cfg.iceServers = CALL.iceServers.slice();
        if (CALL.forceRelay) cfg.iceTransportPolicy = 'relay';
      }
    } catch (e) {}
    return cfg;
  }

  function fetchIceConfig() {
    try {
      if (typeof CALL !== 'undefined' && CALL && Array.isArray(CALL.iceServers) && CALL.iceServers.length) return Promise.resolve(iceConfig());
    } catch (e) {}
    return fetch('/api/calls/config').then(function (r) { return r.json(); }).then(function (d) {
      try {
        if (typeof CALL !== 'undefined' && CALL && d && Array.isArray(d.iceServers)) {
          CALL.iceServers = d.iceServers;
          CALL.forceRelay = !!d.forceRelay;
        }
      } catch (e) {}
      return iceConfig();
    }).catch(function () { return iceConfig(); });
  }

  /* ═══════════════════════════════════════════════════════════════════════
     SFU TRANSPORT (LiveKit, Stage 15)
     When the server advertises transport:'sfu' the mesh peers above stay idle
     and audio flows through LiveKit. Listeners get subscribe-only tokens;
     stage members publish their microphone. If LiveKit is unreachable the
     badge turns 'weak' and an honest error is shown (no silent mesh fallback,
     because SFU rooms may exceed the mesh caps). */
  function closeSfu() {
    if (!R || !R.sfu) return;
    var rr = R, sfu = rr.sfu, rtc = rr.rtc;
    sfu.tokenSeq = (sfu.tokenSeq || 0) + 1;
    if (sfu.connectTimer) { try { clearTimeout(sfu.connectTimer); } catch (eT) {} sfu.connectTimer = null; }
    var room = sfu.room;
    sfu.room = null; sfu.connecting = false; sfu.connected = false;
    sfu.syncing = false; sfu.pendingSync = false; sfu.published = false; sfu.stage = null;
    if (room) { try { room.disconnect(); } catch (eR) {} }
    if (rtc) {
      rtc.sfuAudios.forEach(function (entry) {
        try {
          if (entry && entry.track && typeof entry.track.detach === 'function') entry.track.detach().forEach(function (el) { try { el.remove(); } catch (e1) {} });
          else if (entry && entry.el && entry.el.remove) entry.el.remove();
        } catch (e2) {}
      });
      rtc.sfuAudios.clear();
      rtc.sfuSources.forEach(function (src) { try { src.disconnect(); } catch (e3) {} });
      rtc.sfuSources.clear();
      Array.from(rtc.analysers.keys()).forEach(function (k) { if (k !== '__self__') removeAnalyser(k); });
      removeAnalyser('__self__');
    }
    if (rr.net) { rr.net.sfuWeak = false; refreshConnBadge(); }
  }

  function attachSfuTrack(identity, track) {
    if (!R || !track || track.kind !== 'audio' || !identity) return;
    var rtc = R.rtc;
    try {
      var el = track.attach();
      if (el) {
        el.autoplay = true;
        el.setAttribute('playsinline', '');
        el.className = 'vx-space-remote-audio vx-space-sfu-audio';
        el.dataset.user = identity;
        if (R.refs.room) R.refs.room.appendChild(el);
      }
      var key = track.sid || (identity + '-' + Date.now());
      rtc.sfuAudios.set(key, { el: el, track: track, identity: identity });
      var mt = track.mediaStreamTrack;
      if (mt) {
        var oldSrc = rtc.sfuSources.get(identity);
        if (oldSrc) { try { oldSrc.disconnect(); } catch (eOld) {} rtc.sfuSources.delete(identity); }
        removeAnalyser(identity);
        var ctx = ensureAudioCtx();
        if (ctx) {
          var src = ctx.createMediaStreamSource(new MediaStream([mt]));
          rtc.sfuSources.set(identity, src);
          setupAnalyser(identity, src, false);
          startSpeakLoop();
        }
      }
    } catch (e) {}
  }

  function detachSfuTrack(track, identity) {
    if (!R || !R.rtc) return;
    var rtc = R.rtc;
    rtc.sfuAudios.forEach(function (entry, key) {
      if (track && entry.track && entry.track !== track) return;
      try {
        if (entry.track && typeof entry.track.detach === 'function') entry.track.detach().forEach(function (el) { try { el.remove(); } catch (e1) {} });
        else if (entry.el && entry.el.remove) entry.el.remove();
      } catch (e2) {}
      rtc.sfuAudios.delete(key);
      var who = identity || (entry && entry.identity);
      if (who) {
        var src = rtc.sfuSources.get(who);
        if (src) { try { src.disconnect(); } catch (e3) {} rtc.sfuSources.delete(who); }
        removeAnalyser(who);
      }
    });
  }

  function setupSfuLocalAnalyser() {
    if (!R || !R.sfu || !R.sfu.room) return;
    try {
      var lp = R.sfu.room.localParticipant;
      var pubs = lp && lp.audioTrackPublications;
      if (!pubs || typeof pubs.forEach !== 'function') return;
      var track = null;
      pubs.forEach(function (pub) { var t = pub && pub.track; if (t && t.mediaStreamTrack) track = t; });
      if (!track || R.rtc.analysers.has('__self__')) return;
      var ctx = ensureAudioCtx();
      if (!ctx) return;
      var src = ctx.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
      R.rtc.sfuSources.set('__self__', src);
      setupAnalyser('__self__', src, true);
    } catch (e) {}
  }

  function syncSfuAudio() {
    if (!R || !R.space) return;
    var rr = R, sfu = rr.sfu, room = sfu.room;
    if (!room || !sfu.connected) return;
    if (sfu.syncing) { sfu.pendingSync = true; return; }
    sfu.syncing = true;
    var lp = room.localParticipant;
    var onStage = amOnStage();
    var promise = null;
    try {
      if (lp && typeof lp.setMicrophoneEnabled === 'function') {
        promise = lp.setMicrophoneEnabled(onStage ? !effectiveMuted() : false);
      }
    } catch (e) {}
    Promise.resolve(promise).catch(function () {}).then(function () {
      if (R !== rr || rr.closed) return;
      if (onStage) {
        sfu.published = true;
        if (!effectiveMuted()) setupSfuLocalAnalyser();
        else removeAnalyser('__self__');
        startSpeakLoop();
      } else {
        sfu.published = false;
        removeAnalyser('__self__');
      }
      sfu.syncing = false;
      if (sfu.pendingSync) { sfu.pendingSync = false; syncSfuAudio(); }
    });
  }

  function connectSfu() {
    if (!R || !R.space || R.closed || (R.space.transport || 'mesh') !== 'sfu') return;
    var rr = R, sfu = rr.sfu;
    if (sfu.connecting || sfu.room) return;
    if (sfu.lastFailAt && Date.now() - sfu.lastFailAt < 4000) return;
    var LK = window.LivekitClient || window.LiveKit;
    if (!LK || typeof LK.Room !== 'function') {
      sfu.lastFailAt = Date.now();
      rr.net.sfuWeak = true;
      refreshConnBadge();
      if (!sfu.errorShown) { sfu.errorShown = true; say('کتابخانهٔ LiveKit بارگذاری نشد', 'error'); }
      return;
    }
    sfu.connecting = true;
    sfu.stage = amOnStage();
    var seq = ++sfu.tokenSeq;
    refreshConnBadge();
    var fail = function (msg, weak) {
      if (R !== rr || seq !== sfu.tokenSeq) return;
      sfu.connecting = false; sfu.connected = false; sfu.lastFailAt = Date.now();
      if (sfu.connectTimer) { try { clearTimeout(sfu.connectTimer); } catch (eT) {} sfu.connectTimer = null; }
      var room = sfu.room;
      sfu.room = null; sfu.published = false;
      if (room) { try { room.disconnect(); } catch (eD) {} }
      if (weak !== false && rr.net) rr.net.sfuWeak = true;
      refreshConnBadge();
      if (!sfu.errorShown && msg) { sfu.errorShown = true; say(msg, 'error'); }
    };
    fetchIceConfig().then(function (cfg) {
      if (R !== rr || seq !== sfu.tokenSeq || rr.closed) return null;
      return apiJson('/api/spaces/' + encodeURIComponent(rr.id) + '/livekit-token', { method: 'POST' }).then(function (res) {
        if (R !== rr || seq !== sfu.tokenSeq || rr.closed) return null;
        if (!res.ok || !res.d || !res.d.token) { fail((res.d && res.d.error) || 'توکن LiveKit دریافت نشد', true); return null; }
        var wsUrl = res.d.wsUrl || res.d.livekitUrl || '';
        if (!wsUrl) { fail('آدرس سرور LiveKit تنظیم نشده است', true); return null; }
        var rtcConfig = {};
        if (cfg && cfg.iceServers && cfg.iceServers.length) rtcConfig.iceServers = cfg.iceServers;
        if (cfg && cfg.iceTransportPolicy) rtcConfig.iceTransportPolicy = cfg.iceTransportPolicy;
        var roomOptions = { adaptiveStream: true, dynacast: true };
        if (Object.keys(rtcConfig).length) roomOptions.rtcConfig = rtcConfig;
        var lkRoom = new LK.Room(roomOptions);
        sfu.room = lkRoom;
        var RE = LK.RoomEvent || {};
        var on = function (name, fn) {
          try { lkRoom.on(RE[name] || name, function () { if (R !== rr || rr.closed) return; fn.apply(null, arguments); }); } catch (e) {}
        };
        on('Connected', function () {
          if (sfu.room !== lkRoom) return;
          sfu.connected = true; sfu.connecting = false; sfu.lastFailAt = 0;
          rr.net.sfuWeak = false;
          if (sfu.connectTimer) { try { clearTimeout(sfu.connectTimer); } catch (eT) {} sfu.connectTimer = null; }
          refreshConnBadge();
          try { if (typeof lkRoom.startAudio === 'function') { var p = lkRoom.startAudio(); if (p && p.catch) p.catch(function () {}); } } catch (eA) {}
          syncSfuAudio();
        });
        on('Reconnecting', function () { rr.net.sfuWeak = true; refreshConnBadge(); });
        on('SignalReconnecting', function () { rr.net.sfuWeak = true; refreshConnBadge(); });
        on('Reconnected', function () { rr.net.sfuWeak = false; refreshConnBadge(); });
        on('Disconnected', function () { if (sfu.room !== lkRoom) return; fail('', true); });
        on('TrackSubscribed', function (track, pub, participant) {
          if (sfu.room !== lkRoom) return;
          attachSfuTrack(participant && participant.identity, track);
        });
        on('TrackUnsubscribed', function (track, pub, participant) {
          detachSfuTrack(track, participant && participant.identity);
        });
        sfu.connectTimer = setTimeout(function () {
          if (R !== rr || seq !== sfu.tokenSeq || sfu.room !== lkRoom || sfu.connected) return;
          fail('اتصال به LiveKit در ۱۵ ثانیه برقرار نشد', true);
        }, 15000);
        return lkRoom.connect(wsUrl, res.d.token, { websocketTimeout: 15000, peerConnectionTimeout: 30000, maxRetries: 1 }).then(function () {
          if (R !== rr || seq !== sfu.tokenSeq || rr.closed || sfu.room !== lkRoom) {
            try { lkRoom.disconnect(); } catch (eDis) {}
            return;
          }
          sfu.connected = true; sfu.connecting = false; sfu.lastFailAt = 0;
          rr.net.sfuWeak = false;
          if (sfu.connectTimer) { try { clearTimeout(sfu.connectTimer); } catch (eT2) {} sfu.connectTimer = null; }
          refreshConnBadge();
          try { if (typeof lkRoom.startAudio === 'function') { var p = lkRoom.startAudio(); if (p && p.catch) p.catch(function () {}); } } catch (eA2) {}
          syncSfuAudio();
        }).catch(function () { fail('اتصال صوتی LiveKit برقرار نشد', true); });
      });
    }).catch(function () { fail('خطای شبکه در اتصال LiveKit', true); });
  }

  function syncSfu() {
    if (!R || !R.space || R.closed) return;
    var trans = R.space.transport || 'mesh';
    if (trans !== 'sfu') {
      if (R.sfu && (R.sfu.room || R.sfu.connecting)) closeSfu();
      return;
    }
    if (!R.wsReady || !R.joined) return;
    var stage = amOnStage();
    if (R.sfu.stage !== null && R.sfu.stage !== stage && (R.sfu.room || R.sfu.connecting)) closeSfu();
    if (!R.sfu.room && !R.sfu.connecting) { connectSfu(); return; }
    if (R.sfu.connected) syncSfuAudio();
  }

  function ensureAudioCtx() {
    if (!R) return null;
    var rtc = R.rtc;
    try {
      if (!rtc.audioCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        rtc.audioCtx = new AC();
      }
      if (rtc.audioCtx.state === 'suspended') {
        var p = rtc.audioCtx.resume();
        if (p && p.catch) p.catch(function () {});
      }
      return rtc.audioCtx;
    } catch (e) { return null; }
  }
  function resumeAudioCtx() {
    if (!R || !R.rtc.audioCtx) return;
    try { if (R.rtc.audioCtx.state === 'suspended') R.rtc.audioCtx.resume(); } catch (e) {}
  }

  function setupAnalyser(key, source, isLocal) {
    if (!R) return;
    var ctx = ensureAudioCtx();
    if (!ctx) return;
    try {
      var analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);
      R.rtc.analysers.set(key, {
        analyser: analyser,
        data: new Uint8Array(analyser.fftSize),
        freq: new Uint8Array(analyser.frequencyBinCount),
      });
    } catch (e) {}
  }

  function speakUser(key) {
    if (key === '__self__') return (R && R.me) || myName();
    return key;
  }
  function prefReduce() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function removeAnalyser(key) {
    if (!R) return;
    var un = speakUser(key);
    try {
      var a = R.rtc.analysers.get(key);
      if (a && a.analyser) { try { a.analyser.disconnect(); } catch (e) {} }
      R.rtc.analysers.delete(key);
    } catch (e2) {}
    if (R.rtc.speaking) delete R.rtc.speaking[un];
    if (R.rtc.levels) delete R.rtc.levels[un];
    if (R.cardEls && R.cardEls[un]) R.cardEls[un].classList.remove('is-speaking');
    applyWave(un, false);
  }

  function startSpeakLoop() {
    if (!R) return;
    var rtc = R.rtc;
    if (rtc.speakTimer) { try { clearInterval(rtc.speakTimer); } catch (e) {} rtc.speakTimer = null; }
    if (rtc.speakRaf) { try { cancelAnimationFrame(rtc.speakRaf); } catch (e2) {} rtc.speakRaf = null; }
    var raf = window.requestAnimationFrame;
    if (typeof raf === 'function') {
      var rr = R, last = 0;
      var step = function (ts) {
        if (!R || R !== rr || R.rtc !== rtc) return;
        if (ts - last >= 60) { last = ts; tickSpeaking(); }
        rtc.speakRaf = raf(step);
      };
      rtc.speakRaf = raf(step);
    } else {
      rtc.speakTimer = setInterval(function () { tickSpeaking(); }, 120);
    }
  }

  /* Radial bars are driven by real analyser data: RMS decides who is speaking
     (time domain) and per-bar heights come from the frequency bins
     (getByteFrequencyData), smoothed between ticks. */
  function applyWave(user, active) {
    if (!R || !R.rtc || !R.rtc.waveBars) return;
    var bars = R.rtc.waveBars[user];
    var wave = R.rtc.waveEls && R.rtc.waveEls[user];
    if (!bars || !bars.length) return;
    if (wave) {
      var wasActive = wave.classList.contains('is-active');
      if (!active && !wasActive) return;
      wave.classList.toggle('is-active', !!active);
    }
    var lv = (R.rtc.levels && R.rtc.levels[user]) || null;
    var reduce = prefReduce();
    for (var i = 0; i < bars.length; i++) {
      var l = active && lv && lv[i] != null ? lv[i] : 0;
      if (l < 0) l = 0; else if (l > 1) l = 1;
      var sc = reduce ? (l > 0.2 ? 0.95 : 0.35) : (0.35 + l * 1.25);
      var ang = ((i / bars.length) * 360).toFixed(1);
      bars[i].style.transform = 'translate(-50%, -50%) rotate(' + ang + 'deg) translateY(-50px) scaleY(' + sc.toFixed(2) + ')';
      bars[i].style.opacity = active ? (0.5 + l * 0.5).toFixed(2) : '';
    }
  }

  function tickSpeaking() {
    if (!R) return;
    var rtc = R.rtc;
    var activeUsers = {};
    rtc.analysers.forEach(function (entry, key) {
      try {
        var un = speakUser(key);
        activeUsers[un] = true;
        entry.analyser.getByteTimeDomainData(entry.data);
        var sum = 0;
        for (var i = 0; i < entry.data.length; i++) {
          var v = (entry.data[i] - 128) / 128;
          sum += v * v;
        }
        var rms = Math.sqrt(sum / entry.data.length);
        var active = rms > 0.028;
        rtc.speaking[un] = active;
        var bars = (rtc.waveBars && rtc.waveBars[un]) || [];
        var n = bars.length || 24;
        var prev = rtc.levels[un] || [];
        var next = new Array(n);
        if (active) {
          try { entry.analyser.getByteFrequencyData(entry.freq); } catch (eF) {}
          var freq = entry.freq;
          var usable = Math.max(8, Math.floor(freq.length * 0.62));
          var per = Math.max(1, Math.floor(usable / n));
          for (var b = 0; b < n; b++) {
            var start = 1 + b * per;
            var end = Math.min(usable, start + per);
            var acc = 0, cnt = 0;
            for (var k = start; k < end; k++) { acc += freq[k]; cnt++; }
            var raw = cnt ? (acc / cnt) / 190 : 0;
            if (raw < 0) raw = 0; else if (raw > 1) raw = 1;
            var pv = Number(prev[b]) || 0;
            next[b] = Math.max(raw, pv * 0.55);
          }
        } else {
          for (var z = 0; z < n; z++) {
            var pvSilent = Number(prev[z]) || 0;
            next[z] = pvSilent > 0.02 ? pvSilent * 0.45 : 0;
          }
        }
        rtc.levels[un] = next;
      } catch (e) {}
    });
    // drop speaking flags / levels for users with no analyser
    Object.keys(rtc.speaking).forEach(function (u) { if (!activeUsers[u]) { delete rtc.speaking[u]; delete rtc.levels[u]; } });
    Object.keys(rtc.levels || {}).forEach(function (u) { if (!activeUsers[u]) delete rtc.levels[u]; });
    if (R.cardEls) {
      Object.keys(R.cardEls).forEach(function (u) {
        var c = R.cardEls[u];
        if (!c) return;
        var on = !!rtc.speaking[u];
        c.classList.toggle('is-speaking', on);
        applyWave(u, on);
      });
    }
  }

  function sendRtc(to, data) {
    if (!R || !to) return;
    wsSend({ type: 'space-rtc', spaceId: R.id, to: to, data: data });
  }

  /* Stage 15 — track ICE/RTC trouble so the glass badge can show 'weak'. */
  function refreshRtcWeak() {
    if (!R || !R.rtc) return;
    var weak = false;
    var scan = function (map) {
      if (!map || typeof map.forEach !== 'function') return;
      map.forEach(function (pc) {
        if (!pc) return;
        var cs = pc.connectionState || '';
        var is = pc.iceConnectionState || '';
        if (cs === 'failed' || cs === 'disconnected' || is === 'failed' || is === 'disconnected') weak = true;
      });
    };
    scan(R.rtc.pubPeers);
    scan(R.rtc.subPeers);
    if (R.net) { R.net.rtcWeak = weak; refreshConnBadge(); }
  }
  function wirePeerConn(pc) {
    if (!pc) return;
    try {
      pc.addEventListener('connectionstatechange', refreshRtcWeak);
      pc.addEventListener('iceconnectionstatechange', refreshRtcWeak);
    } catch (e) {}
  }

  function attachRemoteAudio(from, stream) {
    if (!R || !from || !stream) return;
    var rtc = R.rtc;
    var audio = rtc.audioEls.get(from);
    if (!audio) {
      audio = document.createElement('audio');
      audio.className = 'vx-space-remote-audio';
      audio.autoplay = true;
      audio.setAttribute('playsinline', '');
      audio.dataset.user = from;
      audio.style.display = 'none';
      if (R.refs.room) R.refs.room.appendChild(audio);
      rtc.audioEls.set(from, audio);
      try {
        var p = audio.play();
        if (p && p.catch) p.catch(function () {});
      } catch (e) {}
    }
    try { audio.srcObject = stream; } catch (e2) {}
    try { audio.muted = false; audio.volume = 1; var pp = audio.play(); if (pp && pp.catch) pp.catch(function () {}); } catch (e3) {}
    if (!rtc.audioNodes.has(from)) {
      try {
        var ctx = ensureAudioCtx();
        if (ctx) {
          var src = ctx.createMediaStreamSource(stream);
          rtc.audioNodes.set(from, src);
          setupAnalyser(from, src, false);
        }
      } catch (e4) {}
    }
  }

  function cleanupSubPeer(username) {
    if (!R || !username) return;
    var rtc = R.rtc;
    var sub = rtc.subPeers.get(username);
    if (sub) { try { sub.onicecandidate = null; sub.ontrack = null; sub.close(); } catch (e) {} rtc.subPeers.delete(username); }
    var audio = rtc.audioEls.get(username);
    if (audio) {
      try { audio.pause(); audio.srcObject = null; audio.remove(); } catch (e2) {}
      rtc.audioEls.delete(username);
    }
    var node = rtc.audioNodes.get(username);
    if (node) { try { node.disconnect(); } catch (e3) {} rtc.audioNodes.delete(username); }
    removeAnalyser(username);
    rtc.pendingCand.delete('pub:' + username);
  }

  function cleanupPeerMaps(username) {
    if (!R || !username) return;
    var rtc = R.rtc;
    var pub = rtc.pubPeers.get(username);
    if (pub) { try { pub.onicecandidate = null; pub.ontrack = null; pub.close(); } catch (e) {} rtc.pubPeers.delete(username); }
    rtc.offeredTo.delete(username);
    cleanupSubPeer(username);
    rtc.pendingCand.delete('sub:' + username);
  }

  function stopLocalCapture() {
    if (!R) return;
    var rtc = R.rtc;
    if (rtc.localStream) {
      try { rtc.localStream.getTracks().forEach(function (tr) { try { tr.stop(); } catch (e) {} }); } catch (e2) {}
      rtc.localStream = null;
    }
    removeAnalyser('__self__');
    Array.from(rtc.pubPeers.keys()).forEach(function (un) {
      var pc = rtc.pubPeers.get(un);
      if (pc) { try { pc.onicecandidate = null; pc.close(); } catch (e3) {} }
      rtc.pubPeers.delete(un);
    });
    rtc.offeredTo.clear();
    rtc.captureError = '';
  }

  function closeAllRtc() {
    if (!R) return;
    try { closeSfu(); } catch (eSfu) {}
    var rtc = R.rtc;
    if (rtc.speakTimer) { try { clearInterval(rtc.speakTimer); } catch (e) {} rtc.speakTimer = null; }
    if (rtc.speakRaf) { try { cancelAnimationFrame(rtc.speakRaf); } catch (eR) {} rtc.speakRaf = null; }
    var names = new Set();
    rtc.pubPeers.forEach(function (pc, k) { names.add(k); });
    rtc.subPeers.forEach(function (pc, k) { names.add(k); });
    rtc.audioEls.forEach(function (el2, k) { names.add(k); });
    names.forEach(function (un) { cleanupPeerMaps(un); });
    if (rtc.localStream) {
      try { rtc.localStream.getTracks().forEach(function (tr) { try { tr.stop(); } catch (e) {} }); } catch (e2) {}
      rtc.localStream = null;
    }
    rtc.analysers.forEach(function (a) { try { a.analyser.disconnect(); } catch (e) {} });
    rtc.analysers.clear();
    rtc.speaking = {};
    rtc.levels = {};
    rtc.waveEls = {};
    rtc.waveBars = {};
    rtc.audioNodes.forEach(function (n) { try { n.disconnect(); } catch (e) {} });
    rtc.audioNodes.clear();
    if (rtc.audioCtx) {
      try { var p = rtc.audioCtx.close(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
      rtc.audioCtx = null;
    }
  }

  function myRole() {
    if (!R || !R.space) return 'listener';
    var me = memberOf(R.space, R.me);
    return me ? me.role : 'listener';
  }
  function amOnStage() {
    var role = myRole();
    return role === 'host' || role === 'speaker';
  }
  function effectiveMuted() {
    if (!R || !R.space) return true;
    var me = memberOf(R.space, R.me);
    if (!me) return true;
    if (me.role !== 'host' && R.space.mutedAll) return true;
    if (me.role !== 'host' && me.hostMuted) return true;
    return !!me.muted;
  }

  function syncCapture(forceRetry) {
    if (!R || !R.space || R.closed) return;
    var rr = R;
    var rtc = rr.rtc;
    /* Stage 15 — SFU rooms use LiveKit instead of the mesh capture/pub peers. */
    if ((rr.space.transport || 'mesh') === 'sfu') {
      if (rtc.localStream) stopLocalCapture();
      syncSfu();
      return;
    }
    if (rr.sfu && (rr.sfu.room || rr.sfu.connecting)) closeSfu();
    if (!rr.joined || !amOnStage()) {
      stopLocalCapture();
      syncPubPeers();
      return;
    }
    var wantMic = !effectiveMuted() || rtc.localStream;
    if (!rtc.localStream) {
      if (rtc.capturing) return;
      if (rtc.captureError && !forceRetry) { syncPubPeers(); return; }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        rtc.captureError = 'مرورگر از میکروفون پشتیبانی نمی‌کند';
        return;
      }
      rtc.capturing = true;
      navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      }).then(function (stream) {
        if (R !== rr || rr.closed) {
          try { stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
          return;
        }
        rtc.capturing = false;
        rtc.localStream = stream;
        rtc.captureError = '';
        try {
          var ctx = ensureAudioCtx();
          if (ctx) {
            var src = ctx.createMediaStreamSource(stream);
            setupAnalyser('__self__', src, true);
          }
        } catch (e2) {}
        applyMuteToTracks();
        syncPubPeers(true);
        startSpeakLoop();
      }).catch(function (err) {
        if (R !== rr) return;
        rtc.capturing = false;
        rtc.captureError = (err && err.name === 'NotAllowedError') ? 'دسترسی میکروفون داده نشد' : 'میکروفون در دسترس نیست';
        say(rtc.captureError, 'error');
      });
      return;
    }
    applyMuteToTracks();
    syncPubPeers();
    startSpeakLoop();
  }

  function applyMuteToTracks() {
    if (!R || !R.rtc.localStream) return;
    var muted = effectiveMuted();
    try {
      R.rtc.localStream.getAudioTracks().forEach(function (tr) { tr.enabled = !muted; });
    } catch (e) {}
  }

  function attachLocalTracks(pc) {
    if (!R || !R.rtc.localStream) return;
    var added = false;
    try {
      R.rtc.localStream.getAudioTracks().forEach(function (tr) {
        try { pc.addTrack(tr, R.rtc.localStream); added = true; } catch (e) {}
      });
    } catch (e2) {}
    return added;
  }

  function syncPubPeers(forceOffer) {
    if (!R || !R.space) return;
    var rr = R, rtc = rr.rtc;
    var sp = rr.space;
    if ((sp.transport || 'mesh') === 'sfu') return;
    var onStage = amOnStage();
    var members = (sp.members || []).filter(function (m) { return m && m.username !== rr.me; });
    var memberNames = new Set(members.map(function (m) { return m.username; }));

    // close stale pub peers
    Array.from(rtc.pubPeers.keys()).forEach(function (un) {
      if (!onStage || !rtc.localStream || !memberNames.has(un)) {
        var pc = rtc.pubPeers.get(un);
        if (pc) { try { pc.close(); } catch (e) {} rtc.pubPeers.delete(un); }
        rtc.offeredTo.delete(un);
      }
    });
    // close stale sub peers / received audio for members who left or stepped off stage
    Array.from(rtc.subPeers.keys()).forEach(function (un) {
      var m = members.filter(function (x) { return x.username === un; })[0];
      if (!m || (m.role !== 'host' && m.role !== 'speaker')) {
        cleanupSubPeer(un);
      }
    });

    if (!onStage || !rtc.localStream) return;
    members.forEach(function (m) {
      var un = m.username;
      var existing = rtc.pubPeers.get(un);
      if (existing && !forceOffer && rtc.offeredTo.get(un)) return;
      if (existing) { try { existing.close(); } catch (e) {} rtc.pubPeers.delete(un); rtc.offeredTo.delete(un); }
      createPubOffer(un);
    });
    refreshRtcWeak();
  }

  function createPubOffer(un) {
    if (!R) return;
    var rr = R, rtc = rr.rtc;
    if (!rtc.localStream) return;
    var PC = window.RTCPeerConnection;
    if (!PC) return;
    var pc;
    try { pc = new PC(iceConfig()); } catch (e) { return; }
    rtc.pubPeers.set(un, pc);
    rtc.offeredTo.set(un, true);
    wirePeerConn(pc);
    pc.onicecandidate = function (ev) {
      if (!ev || !ev.candidate) return;
      var c = ev.candidate && ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
      sendRtc(un, { chan: 'pub', type: 'candidate', candidate: c });
    };
    try { attachLocalTracks(pc); } catch (e2) {}
    pc.createOffer().then(function (offer) {
      return pc.setLocalDescription(offer).then(function () { return offer; });
    }).then(function (offer) {
      if (R !== rr || rtc.pubPeers.get(un) !== pc) return;
      sendRtc(un, { chan: 'pub', type: 'offer', sdp: (offer && offer.sdp) || (pc.localDescription && pc.localDescription.sdp) || '' });
    }).catch(function () {});
  }

  function wireSubPeer(pc, from) {
    pc.onicecandidate = function (ev) {
      if (!ev || !ev.candidate) return;
      var c = ev.candidate && ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
      sendRtc(from, { chan: 'sub', type: 'candidate', candidate: c });
    };
    pc.ontrack = function (ev) {
      try {
        var stream = (ev && ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
        attachRemoteAudio(from, stream);
      } catch (e) {}
    };
  }

  function queueCandidate(key, cand) {
    if (!R || !cand) return;
    var arr = R.rtc.pendingCand.get(key) || [];
    arr.push(cand);
    if (arr.length > 40) arr.shift();
    R.rtc.pendingCand.set(key, arr);
  }

  function flushCandidates(key, pc) {
    if (!R || !pc) return;
    var arr = R.rtc.pendingCand.get(key);
    if (!arr || !arr.length) return;
    R.rtc.pendingCand.delete(key);
    arr.forEach(function (c) { try { pc.addIceCandidate(c).catch(function () {}); } catch (e) {} });
  }

  function handleRtc(from, data) {
    if (!R || !from || from === R.me || !data) return;
    var rr = R, rtc = rr.rtc;
    if (!rr.space || !memberOf(rr.space, from)) return;
    if ((rr.space.transport || 'mesh') === 'sfu') return;
    var PC = window.RTCPeerConnection;
    if (!PC) return;
    var chan = data.chan === 'sub' ? 'sub' : 'pub';
    if (data.type === 'offer') {
      if (!data.sdp) return;
      var pc = rtc.subPeers.get(from);
      if (!pc) {
        try { pc = new PC(iceConfig()); } catch (e) { return; }
        rtc.subPeers.set(from, pc);
        wirePeerConn(pc);
        wireSubPeer(pc, from);
      }
      pc.setRemoteDescription({ type: 'offer', sdp: String(data.sdp) }).then(function () {
        return pc.createAnswer();
      }).then(function (ans) {
        return pc.setLocalDescription(ans).then(function () {
          if (R !== rr || rtc.subPeers.get(from) !== pc) return;
          sendRtc(from, { chan: 'sub', type: 'answer', sdp: (ans && ans.sdp) || (pc.localDescription && pc.localDescription.sdp) || '' });
          flushCandidates('pub:' + from, pc);
        });
      }).catch(function () {});
      return;
    }
    if (data.type === 'answer') {
      var pp = rtc.pubPeers.get(from);
      if (!pp || !data.sdp) return;
      if (pp.signalingState === 'have-local-offer' || pp.signalingState === 'stable') {
        pp.setRemoteDescription({ type: 'answer', sdp: String(data.sdp) }).then(function () {
          flushCandidates('sub:' + from, pp);
        }).catch(function () {});
      }
      return;
    }
    if (data.type === 'candidate' && data.candidate) {
      var target = chan === 'pub' ? rtc.subPeers.get(from) : rtc.pubPeers.get(from);
      if (target) {
        try { target.addIceCandidate(data.candidate).catch(function () {}); } catch (e) {}
      } else {
        queueCandidate(chan + ':' + from, data.candidate);
      }
    }
  }

  /* ═══════════════════════════════════════════════════════════════════════
     REACTIONS FX
     ═══════════════════════════════════════════════════════════════════════ */
  function spawnFx(emoji, name, mine) {
    if (!R || !R.refs.fx) return;
    if (REACTIONS.indexOf(emoji) === -1) return;
    var wrap = R.refs.fx;
    var node = el('div', 'vx-space-fx' + (mine ? ' is-mine' : ''));
    if (mine) node.classList.add('is-mine');
    var e = el('span', 'vx-space-fx-emoji', emoji);
    node.appendChild(e);
    if (name) node.appendChild(el('span', 'vx-space-fx-name', name));
    var left = 12 + Math.round(Math.random() * 66);
    node.style.left = left + '%';
    wrap.appendChild(node);
    var reduce = false;
    try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e2) {}
    var ttl = reduce ? 900 : 2000;
    setTimeout(function () { try { node.remove(); } catch (err) {} }, ttl);
    while (wrap.children.length > 20) { try { wrap.firstChild.remove(); } catch (e3) { break; } }
  }

  /* ═══════════════════════════════════════════════════════════════════════
     STATE MESSAGES
     ═══════════════════════════════════════════════════════════════════════ */
  function applySpaceState(sp) {
    if (!R || !sp || sp.id !== R.id) return;
    var prev = R.space;
    R.space = sp;
    R.me = myName();
    if (prev && prev.vipMusic && !sp.vipMusic) stopLocalOnly();
    // if I am no longer a member (kicked/removed via REST), close gracefully
    if (R.joined && !memberOf(sp, R.me)) {
      // the dedicated space-kicked frame handles messaging; stay closed-safe
    }
    renderAll();
    syncCapture();
    syncPubPeers();
  }

  function onSocketMessage(d) {
    if (!d || typeof d.type !== 'string') return;
    if (d.type === 'spaces-updated') {
      S.listData.spaces = Array.isArray(d.spaces) ? d.spaces : [];
      if (S.list && S.list.isConnected && !S.listLoading) renderListShell();
      return;
    }
    if (!R) return;
    if (d.type === 'space-state') {
      if (d.space && d.space.id === R.id) {
        R.connReady = true;
        applySpaceState(d.space);
        refreshConnBadge();
      }
      return;
    }
    if (d.type === 'space-error') {
      if (d.spaceId && d.spaceId !== R.id) { if (d.error) say(d.error, 'error'); return; }
      if (d.error) say(d.error, 'error');
      if (d.error && /پیدا نشد|پایان یافته|بسته شده|مخصوص اعضای/.test(d.error)) closeRoom('ended');
      return;
    }
    if (d.type === 'space-force-mute' && d.spaceId === R.id) {
      say('میزبان میکروفون شما را بی‌صدا کرد', 'error');
      buzz(18);
      return;
    }
    if (d.type === 'space-ended' && d.spaceId === R.id) {
      var msg = d.reason === 'host-left' ? 'میزبان اتاق را ترک کرد' : 'اتاق پایان یافت';
      say(msg, 'success');
      closeRoom('ended');
      return;
    }
    if (d.type === 'space-promoted' && d.spaceId === R.id) {
      say('به‌عنوان سخنران به استیج دعوت شدید', 'success');
      buzz(18);
      return;
    }
    if (d.type === 'space-demoted' && d.spaceId === R.id) {
      say('از استیج به شنوندگان منتقل شدید');
      buzz(14);
      return;
    }
    if (d.type === 'space-kicked' && d.spaceId === R.id) {
      say('از اتاق اخراج شدید', 'error');
      buzz(24);
      closeRoom('kicked');
      return;
    }
    if (d.type === 'space-react' && d.spaceId === R.id) {
      if (d.from && d.from === R.me) return;
      spawnFx(d.emoji, d.name || d.from || '');
      return;
    }
    if (d.type === 'space-rtc' && d.spaceId === R.id) {
      handleRtc(d.from, d.data);
      return;
    }
  }

  function onSignal(d) {
    if (!R || !d) return;
    var roomKey = mediaRoom();
    if (d.type === 'call:media-error') {
      if (d.room && d.room !== roomKey) return;
      if (d.error) say(d.error, 'error');
      return;
    }
    if (d.type !== 'call:media') return;
    if (d.room && d.room !== roomKey) return;
    if (d.action === 'stop' || !d.state) {
      if (!R.space || R.space.host !== R.me) {
        R.media.current = null;
        R.media.remote = null;
        R.media.playing = false;
        R.media.autoplayBlocked = false;
        var audio = audioEl();
        if (audio) {
          try { audio.pause(); } catch (e) {}
          try { audio.removeAttribute('src'); audio.dataset.src = ''; audio.dataset.itemId = ''; audio.load(); } catch (e2) {}
        }
        renderMusic();
      }
      return;
    }
    var st = d.state;
    if (!st || !st.item) return;
    if (st.by === R.me) { restoreOwnMedia(st, d.serverAt); return; }
    applyRemoteMedia(st, d.serverAt);
  }

  function onSocketOpen() {
    if (!R) return;
    R.wsReady = true;
    R.connReady = false;
    if (R.net) { R.net.offline = false; R.net.rtcWeak = false; R.net.sfuWeak = false; }
    setOffline(false);
    sendJoin();
    refreshConnBadge();
  }

  function onSocketClose() {
    if (!R) return;
    R.wsReady = false;
    R.connReady = false;
    if (R.sfu && (R.sfu.room || R.sfu.connecting)) closeSfu();
    setOffline(true);
    refreshConnBadge();
  }

  /* ═══════════════════════════════════════════════════════════════════════
     CLOSE / CLEANUP
     ═══════════════════════════════════════════════════════════════════════ */
  function closeRoom(reason) {
    if (!R) {
      if (reason === 'leave' || reason === 'switch') closeSheet();
      return;
    }
    var rr = R;
    rr.closed = true;
    closeSheet();
    if (reason !== 'ended' && reason !== 'kicked') {
      try { wsSend({ type: 'space-leave', spaceId: rr.id }); } catch (e) {}
    }
    try { if (rr.timers.tick) clearInterval(rr.timers.tick); } catch (e2) {}
    try { if (rr.keyHandler) document.removeEventListener('keydown', rr.keyHandler); } catch (e3) {}
    try { if (rr.netOnline) window.removeEventListener('online', rr.netOnline); } catch (eN1) {}
    try { if (rr.netOffline) window.removeEventListener('offline', rr.netOffline); } catch (eN2) {}
    try {
      var audio = rr.refs && rr.refs.audio;
      if (audio) { audio.pause(); audio.removeAttribute('src'); audio.srcObject = null; try { audio.load(); } catch (e4) {} }
    } catch (e5) {}
    try { closeAllRtc(); } catch (e6) {}
    R = null;
    try { if (rr.root && rr.root.parentNode) rr.root.parentNode.removeChild(rr.root); } catch (e7) {}
    try { if (typeof vxOverlayClose === 'function') vxOverlayClose(reason === 'ended' || reason === 'kicked'); } catch (e8) {}
    try { if (rr.restoreFocus && rr.restoreFocus.focus && document.contains(rr.restoreFocus)) rr.restoreFocus.focus(); } catch (e9) {}
    if (S.list && S.list.isConnected) loadList();
  }

  function close() {
    if (S.sheet) { closeSheet(); return; }
    closeRoom('leave');
  }

  function debugState() {
    if (!R) return { open: false };
    var sp = R.space || {};
    var me = memberOf(sp, R.me);
    var members = Array.isArray(sp.members) ? sp.members : [];
    var stage = members.filter(function (m) { return m.role === 'host' || m.role === 'speaker'; });
    var listeners = members.filter(function (m) { return m.role === 'listener'; });
    var audio = R.refs && R.refs.audio;
    var speaking = {};
    Object.keys(R.rtc.speaking || {}).forEach(function (k) { if (R.rtc.speaking[k]) speaking[k] = true; });
    return {
      open: true,
      mounted: !!(R.root && R.root.isConnected),
      id: R.id,
      wsReady: !!R.wsReady,
      joined: !!R.joined,
      vip: !!R.vip,
      me: R.me,
      role: me ? me.role : null,
      muted: me ? !!me.muted : null,
      hostMuted: me ? !!me.hostMuted : null,
      handRaised: me ? !!me.handRaised : null,
      mutedAll: !!sp.mutedAll,
      vipMusic: !!sp.vipMusic,
      title: sp.title || '',
      topic: sp.topic || '',
      host: sp.host || '',
      scopeType: sp.scopeType || 'public',
      scopeId: sp.scopeId || null,
      scopeName: sp.scopeName || null,
      transport: sp.transport || 'mesh',
      connState: R.connState || 'connecting',
      sfuConnected: !!(R.sfu && R.sfu.connected),
      sfuPublished: !!(R.sfu && R.sfu.published),
      maxListeners: Number(sp.maxListeners) || S.listData.maxListeners || 0,
      maxSpeakers: Number(sp.maxSpeakers) || S.listData.maxSpeakers || 0,
      waveBars: (R.rtc.waveBars && R.rtc.waveBars[R.me] ? R.rtc.waveBars[R.me].length : 0) || Number(sp.waveBars) || 0,
      waveUsers: Object.keys(R.rtc.waveBars || {}),
      speakingBars: Object.keys(R.rtc.levels || {}).filter(function (u) { return R.rtc.speaking[u] && (R.rtc.levels[u] || []).some(function (v) { return v > 0.05; }); }),
      hostMutedUsers: members.filter(function (m) { return !!m.hostMuted; }).map(function (m) { return m.username; }),
      memberCount: sp.memberCount || members.length,
      speakersCount: stage.length,
      listenersCount: listeners.length,
      stageUsers: stage.map(function (m) { return m.username; }),
      listenerUsers: listeners.map(function (m) { return m.username; }),
      waitingHands: listeners.filter(function (m) { return m.handRaised; }).map(function (m) { return m.username; }),
      hasLocalStream: !!R.rtc.localStream,
      localTracks: R.rtc.localStream ? R.rtc.localStream.getAudioTracks().length : 0,
      captureError: R.rtc.captureError || '',
      pubPeers: R.rtc.pubPeers.size,
      subPeers: R.rtc.subPeers.size,
      remoteAudios: R.rtc.audioEls.size,
      speaking: speaking,
      media: {
        loaded: !!R.media.libraryLoaded,
        items: R.media.items.length,
        currentId: currentMediaItem() ? currentMediaItem().id : null,
        currentTitle: currentMediaItem() ? (currentMediaItem().title || '') : '',
        remote: !!(R.media.remote && R.media.remote.by !== R.me),
        remoteBy: R.media.remote ? R.media.remote.by : null,
        playing: !!R.media.playing,
        audioPaused: audio ? !!audio.paused : null,
        currentTime: audio ? (Number(audio.currentTime) || 0) : 0,
        autoplayBlocked: !!R.media.autoplayBlocked,
        volume: R.media.volume,
        pickerOpen: !!R.media.pickerOpen,
        vipMusic: !!sp.vipMusic,
      },
      sheetOpen: !!S.sheet,
    };
  }

  /* ── exported API ─────────────────────────────────────────────────────── */
  function isOpen() { return !!R; }
  V.renderList = renderList;
  V.openRoom = openRoom;
  V.createForRoom = createForRoom;
  V.openCreateSheet = openCreateSheet;
  V.close = close;
  V.isOpen = isOpen;
  V.onSocketMessage = onSocketMessage;
  V.onSocketOpen = onSocketOpen;
  V.onSocketClose = onSocketClose;
  V.onSignal = onSignal;
  V.debugState = debugState;

  try {
    if (typeof VX_FULL_OVERLAYS !== 'undefined' && !VX_FULL_OVERLAYS.some(function (k) { return k.sel === '.vx-spaces-overlay'; })) {
      VX_FULL_OVERLAYS.push({ sel: '.vx-spaces-overlay', close: '_vxClose' });
    }
  } catch (e) {}

  window.VXSpaces = V;
})();
