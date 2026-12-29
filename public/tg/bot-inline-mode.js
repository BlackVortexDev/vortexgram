/* VORTEXGRAM — inline mode popup for bots (Stage 20, phase 3).
 *
 * When the composer starts with "@botusername <query>" for a bot that is in
 * the current chat, this opens a Liquid-Glass popup above the composer:
 *   1. POST /api/inline-query          -> creates a short-lived query
 *   2. GET  /api/inline-query/:id       -> polls until the bot answers
 *      (or the WS event inline-query-answer arrives earlier)
 *   3. POST /api/inline-query/:id/choose -> sends the picked result
 *
 * DOM only (no markup-string evaluation), full keyboard support
 * (Up/Down/Enter/Tab/Escape), 40px+ rows, aria listbox/option roles.
 */
(function () {
  'use strict';

  var POP_ID = 'inline-pop';
  var DEBOUNCE_MS = 180;
  var POLL_MS = 450;

  var S = {
    open: false,
    activeKey: '',
    dismissedKey: '',
    bot: '',
    query: '',
    room: '',
    queryId: '',
    status: 'closed',
    results: [],
    sel: -1,
    seq: 0,
    timer: 0,
    pollTimer: 0,
    expiresAt: 0,
    choosing: false,
    mounted: false
  };
  var popEl = null;
  var listEl = null;

  function appState() {
    try { if (typeof state !== 'undefined' && state) return state; } catch (e) {}
    return null;
  }

  function authToken() {
    var s = appState();
    return (s && s.token) || '';
  }

  function authHeaders(extra) {
    var h = { 'Content-Type': 'application/json' };
    var t = authToken();
    if (t) h['Authorization'] = 'Bearer ' + t;
    if (extra) for (var k in extra) h[k] = extra[k];
    return h;
  }

  function notifyToast(msg) {
    try {
      if (typeof toast === 'function') { toast(msg); return; }
      if (typeof window.toast === 'function') { window.toast(msg); return; }
    } catch (e) {}
  }

  function hideMentionIfAny() {
    try { if (typeof hideMentionPop === 'function') hideMentionPop(); } catch (e) {}
  }

  function isBotInRoom(name, room) {
    if (!room) return false;
    var s = appState();
    /* Authoritative: bots returned by /api/bot-commands for this room. */
    try {
      if (window.VXBotReply && typeof window.VXBotReply.commandsFor === 'function') {
        window.VXBotReply.commandsFor(room);
      }
    } catch (e) {}
    var rec = s && s.botCommands && s.botCommands[room];
    if (rec && Array.isArray(rec.bots)) {
      for (var i = 0; i < rec.bots.length; i++) {
        if (rec.bots[i] && String(rec.bots[i].username || '').toLowerCase() === name) return true;
      }
      return false;
    }
    /* Before the room's bot list arrives, a DM partner bot is still known
       from the user cache; group chats wait for the authoritative list. */
    if (room.indexOf('dm:') === 0) {
      var parts = room.slice(3).split('|');
      if (parts.indexOf(name) === -1) return false;
      try {
        if (window.VXBotReply && typeof window.VXBotReply.cachedUser === 'function') {
          var cu = window.VXBotReply.cachedUser(name);
          if (cu && cu.isBot) return true;
        }
      } catch (e) {}
      if (s && Array.isArray(s.users)) {
        for (var j = 0; j < s.users.length; j++) {
          var u = s.users[j];
          if (u && String(u.username || '').toLowerCase() === name && u.isBot) return true;
        }
      }
    }
    return false;
  }

  function mount() {
    if (S.mounted && popEl && document.body.contains(popEl)) return true;
    var field = document.querySelector('.composer-field');
    if (!field) return false;
    var existing = document.getElementById(POP_ID);
    if (existing) existing.remove();
    popEl = document.createElement('div');
    popEl.id = POP_ID;
    popEl.className = 'inline-pop hidden';
    popEl.setAttribute('role', 'dialog');
    popEl.setAttribute('aria-label', 'حالت inline ربات');
    var head = document.createElement('div');
    head.className = 'inline-head';
    var title = document.createElement('span');
    title.className = 'inline-head-title';
    title.setAttribute('dir', 'ltr');
    title.id = 'inline-pop-title';
    var stateEl = document.createElement('span');
    stateEl.className = 'inline-head-state';
    stateEl.id = 'inline-pop-state';
    stateEl.setAttribute('role', 'status');
    stateEl.setAttribute('aria-live', 'polite');
    head.appendChild(title);
    head.appendChild(stateEl);
    listEl = document.createElement('div');
    listEl.className = 'inline-list';
    listEl.id = 'inline-pop-list';
    listEl.setAttribute('role', 'listbox');
    listEl.setAttribute('aria-label', 'نتایج inline');
    popEl.appendChild(head);
    popEl.appendChild(listEl);
    field.appendChild(popEl);
    S.mounted = true;
    return true;
  }

  function headTitle() {
    var t = document.getElementById('inline-pop-title');
    if (t) t.textContent = S.bot ? '@' + S.bot + ' · inline' : 'inline';
  }

  function setState(text) {
    var el = document.getElementById('inline-pop-state');
    if (el) el.textContent = text || '';
  }

  function clearNode(el) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  /* Stage 21 item 4: isolate LTR tokens inside RTL titles/descriptions. */
  function appendBidiText(parent, text) {
    var str = String(text == null ? '' : text);
    if (!str) return;
    var re = /(^|[\s([{"'\u00ab])(https?:\/\/[^\s<>"']+|\/(?:[A-Za-z][A-Za-z0-9_]{0,31})(?:@[A-Za-z0-9_]{3,32})?(?=$|[\s.,!?;:)\]}\u00bb"'])|@[A-Za-z][A-Za-z0-9_]{2,31})/g;
    var last = 0;
    var m;
    while ((m = re.exec(str))) {
      var tok = m[2];
      var tokStart = m.index + m[1].length;
      var tokEnd = m.index + m[0].length;
      if (tok.charAt(0) === 'h') {
        var trimmed = tok.replace(/[.,!?;:]+$/, '');
        tokEnd -= tok.length - trimmed.length;
        tok = trimmed;
      }
      if (!tok) continue;
      if (tokStart > last) parent.appendChild(document.createTextNode(str.slice(last, tokStart)));
      var bdi = document.createElement('bdi');
      bdi.className = 'vxf-bidi';
      bdi.setAttribute('dir', 'ltr');
      bdi.textContent = tok;
      parent.appendChild(bdi);
      last = tokEnd;
    }
    if (last < str.length) parent.appendChild(document.createTextNode(str.slice(last)));
  }

  function syncToastState() {
    try { if (typeof window.syncBotPopupToastState === 'function') window.syncBotPopupToastState(); } catch (e) {}
  }

  function showPop() {
    if (!mount() || !popEl) return;
    headTitle();
    popEl.classList.remove('hidden');
    S.open = true;
    var comp = document.getElementById('composer');
    if (comp) comp.classList.add('vx-inline-open');
    syncToastState();
    var inp = document.getElementById('composer-input');
    if (inp) {
      if (S.sel >= 0) inp.setAttribute('aria-activedescendant', 'inline-opt-' + S.sel);
      else inp.removeAttribute('aria-activedescendant');
      inp.setAttribute('aria-expanded', 'true');
    }
  }

  function hidePop() {
    if (popEl) popEl.classList.add('hidden');
    S.open = false;
    var comp = document.getElementById('composer');
    if (comp) comp.classList.remove('vx-inline-open');
    var inp = document.getElementById('composer-input');
    if (inp) {
      inp.removeAttribute('aria-activedescendant');
      inp.setAttribute('aria-expanded', 'false');
    }
    syncToastState();
  }

  function clearTimers() {
    if (S.timer) { clearTimeout(S.timer); S.timer = 0; }
    if (S.pollTimer) { clearTimeout(S.pollTimer); S.pollTimer = 0; }
  }

  function close() {
    clearTimers();
    S.seq++;
    S.status = 'closed';
    S.results = [];
    S.sel = -1;
    S.queryId = '';
    S.expiresAt = 0;
    S.choosing = false;
    S.activeKey = '';
    hidePop();
  }

  function dismiss() {
    S.dismissedKey = S.activeKey;
    close();
  }

  function renderRows() {
    if (!listEl) return;
    clearNode(listEl);
    if (S.status !== 'results') {
      var st = document.createElement('div');
      st.className = 'inline-empty';
      st.textContent = S.status === 'error' ? (S.errorText || 'خطا در حالت inline')
        : S.status === 'pending' ? 'در انتظار پاسخ ربات…'
          : S.status === 'loading' ? 'در حال جست‌وجو…'
            : S.status === 'empty' ? 'نتیجه‌ای پیدا نشد'
              : '';
      if (st.textContent) listEl.appendChild(st);
      return;
    }
    S.results.forEach(function (r, i) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'inline-item' + (i === S.sel ? ' sel' : '');
      row.id = 'inline-opt-' + i;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === S.sel ? 'true' : 'false');
      row.dataset.idx = String(i);
      row.tabIndex = -1;

      var thumb = document.createElement('span');
      thumb.className = 'inline-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      var thumbSrc = r.thumbnailUrl || r.thumbUrl || r.thumbnail_url || '';
      if (thumbSrc && /^https?:\/\//i.test(thumbSrc)) {
        var img = document.createElement('img');
        img.src = thumbSrc;
        img.alt = '';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        thumb.appendChild(img);
      } else {
        thumb.textContent = '@';
      }
      var info = document.createElement('span');
      info.className = 'inline-info';
      var t = document.createElement('span');
      t.className = 'inline-title';
      t.setAttribute('dir', 'auto');
      appendBidiText(t, r.title || '');
      info.appendChild(t);
      if (r.description) {
        var d = document.createElement('span');
        d.className = 'inline-desc';
        d.setAttribute('dir', 'auto');
        appendBidiText(d, r.description);
        info.appendChild(d);
      }
      row.appendChild(thumb);
      row.appendChild(info);
      row.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
      row.addEventListener('mouseenter', function () { setSel(i, false); });
      row.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); choose(i); });
      listEl.appendChild(row);
    });
  }

  function setSel(idx, scroll) {
    if (!S.results.length) return;
    S.sel = Math.max(0, Math.min(S.results.length - 1, idx));
    if (!listEl) return;
    var rows = listEl.querySelectorAll('.inline-item');
    for (var i = 0; i < rows.length; i++) {
      var on = i === S.sel;
      rows[i].classList.toggle('sel', on);
      rows[i].setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && scroll && typeof rows[i].scrollIntoView === 'function') {
        try { rows[i].scrollIntoView({ block: 'nearest' }); } catch (e) {}
      }
    }
    var inp = document.getElementById('composer-input');
    if (inp && S.sel >= 0) inp.setAttribute('aria-activedescendant', 'inline-opt-' + S.sel);
  }

  function schedulePoll(seq) {
    if (S.pollTimer) { clearTimeout(S.pollTimer); S.pollTimer = 0; }
    S.pollTimer = setTimeout(function () { S.pollTimer = 0; pollOnce(seq); }, POLL_MS);
  }

  function pollOnce(seq) {
    if (seq !== S.seq || !S.queryId || S.status !== 'pending') return;
    var st = appState();
    if (!st || st.room !== S.room) { close(); return; }
    if (Date.now() > S.expiresAt) {
      S.status = 'error';
      S.errorText = 'ربات به این جست‌وجو پاسخ نداد';
      setState('بدون پاسخ');
      renderRows();
      return;
    }
    fetch('/api/inline-query/' + encodeURIComponent(S.queryId), { headers: authHeaders(), cache: 'no-store' })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (seq !== S.seq || S.status !== 'pending') return;
        if (!res.ok || !res.d) { schedulePoll(seq); return; }
        if (res.d.status === 'answered') {
          applyResults(res.d);
          return;
        }
        if (res.d.status === 'expired') {
          S.status = 'error';
          S.errorText = 'مهلت جست‌وجو تمام شد';
          setState('منقضی شد');
          renderRows();
          return;
        }
        schedulePoll(seq);
      })
      .catch(function () { if (seq === S.seq && S.status === 'pending') schedulePoll(seq); });
  }

  function applyResults(d) {
    var list = Array.isArray(d.results) ? d.results : [];
    S.results = list;
    if (!list.length) {
      S.status = 'empty';
      S.sel = -1;
      setState('نتیجه‌ای نیست');
      renderRows();
      return;
    }
    S.status = 'results';
    S.sel = 0;
    setState(list.length + ' نتیجه');
    renderRows();
    var inp = document.getElementById('composer-input');
    if (inp) inp.setAttribute('aria-activedescendant', 'inline-opt-0');
  }

  function requestQuery(bot, query, room, key) {
    var seq = S.seq;
    S.bot = bot;
    S.query = query;
    S.room = room;
    S.status = 'loading';
    S.results = [];
    S.sel = -1;
    S.queryId = '';
    S.errorText = '';
    setState('در حال جست‌وجو…');
    renderRows();
    fetch('/api/inline-query', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ roomId: room, bot: bot, query: query })
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (seq !== S.seq) return;
        if (!res.ok || !res.d || !res.d.ok) {
          S.status = 'error';
          S.errorText = (res.d && res.d.error) || 'خطا در حالت inline';
          setState('خطا');
          renderRows();
          return;
        }
        S.queryId = res.d.queryId;
        S.status = 'pending';
        S.expiresAt = Date.now() + (Number(res.d.expiresIn) || 15000);
        setState('در انتظار پاسخ ربات…');
        renderRows();
        schedulePoll(seq);
      })
      .catch(function () {
        if (seq !== S.seq) return;
        S.status = 'error';
        S.errorText = 'ارتباط با سرور برقرار نشد';
        setState('خطا');
        renderRows();
      });
  }

  function onInput() {
    var inp = document.getElementById('composer-input');
    var st = appState();
    var room = st && st.room;
    if (!inp || !room) { if (S.open) close(); return; }
    var val = String(inp.value || '');
    var m = /^@([A-Za-z0-9_]{3,20})[ \t]+([^\r\n]*)$/.exec(val);
    if (!m) {
      S.dismissedKey = '';
      if (S.open) close();
      return;
    }
    var bot = m[1].toLowerCase();
    var query = m[2].replace(/\s+/g, ' ').trim().slice(0, 256);
    if (!isBotInRoom(bot, room)) {
      S.dismissedKey = '';
      if (S.open) close();
      return;
    }
    var key = room + '\u0000' + bot + '\u0000' + query;
    if (key === S.dismissedKey) { if (S.open) close(); return; }
    if (S.open && S.activeKey === key) return;
    clearTimers();
    hideMentionIfAny();
    S.seq++;
    S.activeKey = key;
    S.dismissedKey = '';
    S.bot = bot;
    S.query = query;
    S.room = room;
    S.status = 'loading';
    S.results = [];
    S.sel = -1;
    S.queryId = '';
    S.errorText = '';
    S.bot = bot;
    showPop();
    setState('در حال جست‌وجو…');
    renderRows();
    var seq = S.seq;
    S.timer = setTimeout(function () {
      S.timer = 0;
      if (seq !== S.seq) return;
      if (!S.open) return;
      requestQuery(bot, query, room, key);
    }, DEBOUNCE_MS);
  }

  function choose(idx) {
    if (S.status !== 'results' || S.choosing) return;
    var r = S.results[idx];
    if (!r || !S.queryId) return;
    S.choosing = true;
    var seq = S.seq;
    var qid = S.queryId;
    fetch('/api/inline-query/' + encodeURIComponent(qid) + '/choose', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ resultId: r.id })
    }).then(function (resp) { return resp.json().then(function (d) { return { ok: resp.ok, d: d }; }); })
      .then(function (res) {
        if (seq !== S.seq) return;
        S.choosing = false;
        if (!res.ok || !res.d || !res.d.ok) {
          S.status = 'error';
          S.errorText = (res.d && res.d.error) || 'ارسال نتیجه ناموفق بود';
          setState('خطا');
          renderRows();
          return;
        }
        close();
        S.dismissedKey = '';
        var inp = document.getElementById('composer-input');
        if (inp) {
          inp.value = '';
          try { inp.focus(); } catch (e) {}
          try { inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
        }
      })
      .catch(function () {
        if (seq !== S.seq) return;
        S.choosing = false;
        S.status = 'error';
        S.errorText = 'ارتباط با سرور برقرار نشد';
        setState('خطا');
        renderRows();
      });
  }

  function onAnswer(queryId) {
    if (!queryId || !S.queryId || String(queryId) !== S.queryId) return;
    if (S.status !== 'pending') return;
    if (S.pollTimer) { clearTimeout(S.pollTimer); S.pollTimer = 0; }
    pollOnce(S.seq);
  }

  function onKeydown(e) {
    if (!S.open) return;
    if (e.isComposing) return;
    var key = e.key;
    if (key === 'Escape' || key === 'Esc') {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
      return;
    }
    if (S.status !== 'results' || !S.results.length) return;
    if (key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      setSel(S.sel + 1, true);
      return;
    }
    if (key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      setSel(S.sel - 1, true);
      return;
    }
    if (key === 'Enter' || key === 'Tab') {
      if (S.sel < 0) return;
      e.preventDefault();
      e.stopPropagation();
      choose(S.sel);
      return;
    }
  }

  function init() {
    mount();
    try { document.addEventListener('keydown', onKeydown, true); } catch (e) {}
    var inp = document.getElementById('composer-input');
    if (inp) {
      inp.setAttribute('aria-expanded', 'false');
      inp.setAttribute('aria-controls', POP_ID);
      inp.setAttribute('aria-autocomplete', 'list');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();

  window.VXBotInlineMode = {
    onInput: onInput,
    onAnswer: onAnswer,
    choose: choose,
    close: close,
    isOpen: function () { return !!S.open; },
    _state: S
  };
})();
