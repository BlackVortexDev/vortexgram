/* Stage 24 — chat list & conversation polish layer.
   Loaded after app.js. It keeps the existing data/WS layer untouched and
   enhances the rendered DOM: virtualised long chat lists, long-press/swipe
   extras, group sender colours, group typing counters, unread jump, rich
   link previews, pull-to-search and the invite empty state. */
(function () {
  'use strict';
  if (window.__vxStage24) return;
  window.__vxStage24 = true;

  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { try { if (typeof window.esc === 'function') return window.esc(s); } catch (e) {} return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function ic(name) { try { if (typeof window.ic === 'function') return window.ic(name); } catch (e) {} return ''; }
  function call(fn, args) { try { if (typeof window[fn] === 'function') return window[fn].apply(window, args || []); } catch (e) {} return undefined; }

  /* ───────────────────────── 2. chat list: virtualisation ───────────────── */
  var VROW = 74;
  var virt = { active: false, rows: [], statics: [], host: null, start: 0, end: 0, top: null, bot: null, raf: 0, scroller: null };

  /* Splits built children into chat rows and leading fixed chrome (stories rail,
     archive head). Returns null when the list is not a plain long chat list. */
  function splitVirtualKids(kids) {
    if (!kids.length) return null;
    var rows = [], statics = [], seenRow = false;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (k.classList && k.classList.contains('chat-item')) { seenRow = true; rows.push(k); }
      else if (seenRow) return null;
      else statics.push(k);
    }
    if (rows.length < 140) return null;
    if (state && (state.search || state.archivedOpen)) return null;
    return { rows: rows, statics: statics };
  }

  function hostBase(sc) {
    if (!virt.host) return 0;
    var hr = virt.host.getBoundingClientRect(), sr = sc.getBoundingClientRect();
    return Math.max(0, (hr.top - sr.top) + (sc.scrollTop || 0));
  }

  function renderVirtualWindow(force) {
    if (!virt.active || !virt.host) return;
    var sc = virt.scroller || $('cl-items');
    if (!sc) return;
    virt.scroller = sc;
    var n = virt.rows.length;
    var st = sc.scrollTop || 0;
    var h = sc.clientHeight || 640;
    var base = hostBase(sc);
    var rel = Math.max(0, st - base);
    var start = Math.max(0, Math.floor(rel / VROW) - 3);
    var end = Math.min(n, Math.ceil((rel + h) / VROW) + 3);
    if (!force && start === virt.start && end === virt.end) return;
    virt.start = start; virt.end = end;
    var frag = document.createDocumentFragment();
    virt.top = document.createElement('div'); virt.top.className = 's24-vspacer'; virt.top.setAttribute('aria-hidden', 'true');
    virt.top.style.height = (start * VROW) + 'px';
    virt.bot = document.createElement('div'); virt.bot.className = 's24-vspacer'; virt.bot.setAttribute('aria-hidden', 'true');
    virt.bot.style.height = Math.max(0, (n - end) * VROW) + 'px';
    frag.appendChild(virt.top);
    var activeRid = state && state.room;
    for (var i = start; i < end; i++) {
      var r = virt.rows[i];
      if (r && r.classList) r.classList.toggle('active', !!activeRid && r.dataset.roomId === activeRid);
      if (r) frag.appendChild(r);
    }
    frag.appendChild(virt.bot);
    virt.host.replaceChildren(frag);
    // Icons in moved rows were already rendered; re-apply for nodes never shown yet.
    try { if (typeof window.applyIcons === 'function') window.applyIcons(virt.host); } catch (e) {}
    // Rows entering the window for the first time get swipe extras / long-press wiring.
    try { decorateChatList(); } catch (e) {}
  }

  function scheduleVirtual() {
    if (virt.raf || !virt.active) return;
    virt.raf = requestAnimationFrame(function () { virt.raf = 0; renderVirtualWindow(false); });
  }

  function installListEnhancements() {
    var origBuild = window.buildChatList;
    if (typeof origBuild !== 'function' || origBuild.__s24wrapped) return;
    var wrapped = function () {
      var real = $('cl-items');
      if (!real) return origBuild.apply(this, arguments);
      var buf = document.createElement('div');
      buf.id = 'cl-items'; buf.className = real.className;
      buf.style.cssText = 'position:absolute;left:-99999px;top:0;width:320px;visibility:hidden;pointer-events:none;height:auto;overflow:visible;';
      real.id = 's24-cl-real';
      document.body.appendChild(buf);
      var failed = null;
      try { origBuild.apply(this, arguments); } catch (e) { failed = e; }
      try { buf.removeAttribute('id'); document.body.removeChild(buf); real.id = 'cl-items'; } catch (e) {}
      if (failed) { try { console.error('buildChatList', failed); } catch (e) {} }
      var kids = Array.prototype.slice.call(buf.children);
      var parts = splitVirtualKids(kids);
      if (parts) {
        virt.active = true; virt.rows = parts.rows; virt.statics = parts.statics; virt.start = -1; virt.end = -1; virt.scroller = real;
        real.replaceChildren();
        parts.statics.forEach(function (s) { real.appendChild(s); });
        virt.host = document.createElement('div');
        virt.host.className = 's24-vhost';
        real.appendChild(virt.host);
        renderVirtualWindow(true);
        real.scrollTop = 0;
      } else {
        virt.active = false; virt.rows = []; virt.statics = []; virt.host = null;
        var frag = document.createDocumentFragment();
        kids.forEach(function (k) { frag.appendChild(k); });
        real.replaceChildren(frag);
      }
      decorateChatList();
    };
    wrapped.__s24wrapped = true;
    window.buildChatList = wrapped;
    var real = $('cl-items');
    if (real) real.addEventListener('scroll', scheduleVirtual, { passive: true });
  }

  /* ───────────────────────── 2. chat list: row extras ───────────────────── */
  function addSwipeAction(host, cls, iconName, label, handler) {
    if (!host) return;
    if (host.querySelector('.' + cls)) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'ci-act s24-act ' + cls;
    b.setAttribute('aria-label', label);
    b.innerHTML = ic(iconName) + '<span>' + label + '</span>';
    b.addEventListener('click', function (e) { e.stopPropagation(); handler(); });
    host.appendChild(b);
  }

  function decorateChatList() {
    var wrap = $('cl-items');
    if (!wrap) return;
    var rows = wrap.querySelectorAll('.chat-item');
    for (var i = 0; i < rows.length; i++) {
      var it = rows[i];
      var rid = it.dataset.roomId || '';
      if (!rid) continue;
      var surf = it.querySelector('.ci-surface');
      if (surf) {
        var nameEl = surf.querySelector('.ci-name');
        var nm = nameEl ? nameEl.textContent.trim() : '';
        var badge = surf.querySelector('.ci-badge');
        var cnt = badge ? badge.textContent.trim() : '';
        var want = nm + (cnt ? '، ' + cnt + ' پیام خوانده‌نشده' : '');
        if (surf.getAttribute('aria-label') !== want) surf.setAttribute('aria-label', want);
        if (!surf.hasAttribute('aria-current')) surf.setAttribute('aria-current', 'false');
      }
      var end = it.querySelector('.ci-actions.end');
      if (end) {
        addSwipeAction(end, 's24-pin', 'pin', 'سنجاق', function () {
          var flags = call('chatFlags', [rid]) || {};
          call('setFlag', [rid, 'pinned', !flags.pinned]);
          try { call('toast', [flags.pinned ? 'از سنجاق خارج شد' : 'سنجاق شد']); } catch (e) {}
        });
        addSwipeAction(end, 's24-del', 'trash-2', 'حذف', function () {
          if (typeof window.deleteChat === 'function') window.deleteChat(rid);
        });
      }
      if (it.dataset.s24lp) continue;
      it.dataset.s24lp = '1';
      bindRowLongPress(it, rid);
    }
    decorateEmpty();
    try { if (window.VXStories && window.VXStories.renderRail) {} } catch (e) {}
  }

  var lpTimer = null, lpStart = null;
  function bindRowLongPress(it, rid) {
    it.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (document.body.classList.contains('cl-edit')) return;
      if (e.target.closest && e.target.closest('button')) return;
      lpStart = { x: e.clientX, y: e.clientY, id: e.pointerId };
      clearTimeout(lpTimer);
      lpTimer = setTimeout(function () {
        lpStart = null;
        try { closeChatSwipe(); } catch (e2) {}
        try { if (navigator.vibrate) navigator.vibrate(10); } catch (e2) {}
        var r = it.getBoundingClientRect();
        var ev = { clientX: Math.min(window.innerWidth - 16, r.left + 32), clientY: r.top + 28, preventDefault: function () {}, stopPropagation: function () {} };
        try { if (typeof window.openChatMenu === 'function') window.openChatMenu(ev, rid); } catch (e2) {}
      }, 520);
    });
    it.addEventListener('pointermove', function (e) {
      if (!lpStart) return;
      if (Math.abs(e.clientX - lpStart.x) > 8 || Math.abs(e.clientY - lpStart.y) > 8) { clearTimeout(lpTimer); lpStart = null; }
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      it.addEventListener(ev, function () { clearTimeout(lpTimer); lpStart = null; });
    });
    it.addEventListener('contextmenu', function () { clearTimeout(lpTimer); lpStart = null; });
  }

  /* ───────────────────────── 2. invite empty state ──────────────────────── */
  function decorateEmpty() {
    var wrap = $('cl-items');
    if (!wrap) return;
    var es = wrap.querySelector('.empty-state');
    if (!es || es.dataset.s24) return;
    var st = state || {};
    if (st.search || (st.chatFilter && st.chatFilter !== 'all')) return;
    if (es.querySelector('.es-title') && /یافت نشد/.test(es.querySelector('.es-title').textContent || '')) {
      es.dataset.s24 = '1';
      es.classList.add('s24-empty');
      var icEl = es.querySelector('.es-ic');
      if (icEl) {
        icEl.innerHTML = '<svg viewBox="0 0 160 120" width="160" height="120" fill="none" aria-hidden="true">'
          + '<rect x="18" y="20" width="82" height="58" rx="20" fill="var(--tg-accent-soft)" stroke="var(--tg-accent)" stroke-opacity=".35" stroke-width="1.5"/>'
          + '<path d="M32 44h34M32 55h22" stroke="var(--tg-accent)" stroke-width="4" stroke-linecap="round" opacity=".55"/>'
          + '<rect x="62" y="48" width="82" height="56" rx="20" fill="var(--tg-surface)" stroke="var(--tg-accent)" stroke-opacity=".5" stroke-width="1.5"/>'
          + '<path d="M76 70h40M76 81h26" stroke="var(--tg-text-2)" stroke-width="4" stroke-linecap="round" opacity=".55"/>'
          + '<circle cx="128" cy="30" r="17" fill="var(--tg-accent)"/>'
          + '<path d="M120 30h16M128 22v16" stroke="var(--tg-accent-text)" stroke-width="3.2" stroke-linecap="round"/>'
          + '</svg>';
      }
      var sub = es.querySelector('.es-sub');
      if (sub) sub.textContent = 'اولین گفتگو را شروع کن؛ پیام‌ها، تماس‌ها و گروه‌هایت همین‌جا جمع می‌شوند.';
      if (!es.querySelector('.s24-empty-cta')) {
        var btn = document.createElement('button');
        btn.type = 'button'; btn.className = 's24-empty-cta';
        btn.innerHTML = ic('square-pen') + '<span>شروع چت</span>';
        btn.addEventListener('click', function () { var b = $('cl-new'); if (b) b.click(); });
        es.appendChild(btn);
      }
      try { if (typeof window.applyIcons === 'function') window.applyIcons(es); } catch (e) {}
    }
  }

  /* ───────────────────────── 2. pull down for search ────────────────────── */
  function initPullSearch() {
    var list = $('cl-items');
    if (!list) return;
    var sy = 0, pulling = false, dist = 0;
    list.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      if ((list.scrollTop || 0) > 0) { pulling = false; return; }
      sy = e.clientY; pulling = true; dist = 0;
    }, { passive: true });
    list.addEventListener('pointermove', function (e) {
      if (!pulling) return;
      dist = e.clientY - sy;
      if (dist > 52) {
        pulling = false;
        var inp = $('cl-search-input');
        if (inp) { try { inp.focus(); inp.select(); } catch (err) {} }
        var top = document.querySelector('#chat-list-column .cl-top');
        if (top) { top.classList.remove('s24-pull'); void top.offsetWidth; top.classList.add('s24-pull'); setTimeout(function () { top.classList.remove('s24-pull'); }, 600); }
      }
    }, { passive: true });
    list.addEventListener('pointerup', function () { pulling = false; }, { passive: true });
    list.addEventListener('pointercancel', function () { pulling = false; }, { passive: true });
  }

  /* ───────────────────────── 3. typing counter (DM + groups) ────────────── */
  var typers = {}; // roomId -> { username: {name, t} }
  function typingText(roomId) {
    var m = typers[roomId]; if (!m) return '';
    var now = Date.now();
    var arr = Object.keys(m).filter(function (u) { return now - m[u].t < 4500; });
    if (!arr.length) return '';
    if (roomId.indexOf('group:') === 0) {
      if (arr.length === 1) return m[arr[0]].name + ' در حال نوشتن…';
      if (arr.length === 2) return m[arr[0]].name + ' و ' + m[arr[1]].name + ' در حال نوشتن…';
      var fa = String(arr.length - 1).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[d]; });
      return m[arr[0]].name + ' و ' + fa + ' نفر دیگر در حال نوشتن…';
    }
    return m[arr[0]].name + ' در حال نوشتن…';
  }
  function applyTypingHeader(roomId) {
    if (!roomId || !state || state.room !== roomId) return;
    var sub = $('conv-sub'); if (!sub) return;
    var txt = typingText(roomId);
    if (txt) { sub.textContent = txt; sub.classList.add('s24-typing'); }
    else {
      sub.classList.remove('s24-typing');
      var cur = sub.textContent || '';
      var shouldFill = !cur || cur === 'آفلاین' || /در حال نوشتن/.test(cur);
      if (shouldFill) {
        var base = ''; try { base = window.roomOnline(roomId) || ''; } catch (e) {}
        if (base === 'آفلاین' || !base) base = lastSeenText(roomId) || base;
        if (base && sub.textContent !== base) sub.textContent = base;
      }
    }
  }
  function lastSeenText(roomId) {
    if (!roomId || roomId.indexOf('dm:') !== 0 || !state) return '';
    var other = roomId.slice(3).split('|').filter(function (p) { return p !== state.me.username; })[0];
    var u = (state.users || []).filter(function (x) { return x.username === other; })[0];
    if (!u) return '';
    if (u.online) return 'آنلاین';
    try { if (u.lastSeen) return 'آخرین بازدید ' + window.fmt(u.lastSeen); } catch (e) {}
    return 'آخرین بازدید اخیراً';
  }
  function installTypingWrap() {
    var orig = window.showTyping;
    if (typeof orig !== 'function' || orig.__s24wrapped) return;
    var wrapped = function (d) {
      try { orig.apply(this, arguments); } catch (e) {}
      if (!d || !d.roomId) return;
      typers[d.roomId] = typers[d.roomId] || {};
      if (d.on) {
        if (d.username && state && d.username === state.me.username) return;
        var nm = d.name || (state && state.users || []).filter(function (x) { return x.username === d.username; }).map(function (x) { return x.displayName; })[0] || d.username || 'کاربر';
        typers[d.roomId][d.username || 'anon'] = { name: nm, t: Date.now() };
        setTimeout(function () { applyTypingHeader(d.roomId); }, 4600);
      } else {
        delete typers[d.roomId][d.username || 'anon'];
      }
      applyTypingHeader(d.roomId);
      try { if (typeof window.scheduleChatListRefresh === 'function') window.scheduleChatListRefresh(80); } catch (e) {}
    };
    wrapped.__s24wrapped = true;
    window.showTyping = wrapped;
  }
  function installHeaderWrap() {
    var orig = window.renderRoomHeader;
    if (typeof orig !== 'function' || orig.__s24wrapped) return;
    var wrapped = function () {
      orig.apply(this, arguments);
      var rid = state && state.room; if (!rid) return;
      var sub = $('conv-sub');
      if (sub) {
        var txt = typingText(rid);
        if (txt) { sub.textContent = txt; sub.classList.add('s24-typing'); }
        else {
          sub.classList.remove('s24-typing');
          if (rid.indexOf('dm:') === 0 && (!sub.textContent || /آفلاین/.test(sub.textContent))) {
            var ls = lastSeenText(rid); if (ls) sub.textContent = ls;
          }
        }
      }
      /* DM header photo: if the initial header rendered before the user list
         arrived, upgrade the letter avatar to the contact photo in place. */
      try {
        if (rid.indexOf('dm:') === 0) {
          var avEl = $('conv-av');
          if (avEl && !avEl.querySelector('img')) {
            var other = rid.slice(3).split('|').filter(function (p) { return p !== ((state.me || {}).username); })[0];
            var su = other ? (state.users || []).filter(function (x) { return x.username === other; })[0] : null;
            if (!su && other && window.VXBotReply && window.VXBotReply.cachedUser) su = window.VXBotReply.cachedUser(other);
            if (su && su.avatar) {
              avEl.textContent = '';
              avEl.className = 'av sm';
              var im = document.createElement('img'); im.src = su.avatar; im.alt = '';
              avEl.appendChild(im);
            }
          }
        }
      } catch (e) {}
    };
    wrapped.__s24wrapped = true;
    window.renderRoomHeader = wrapped;
  }

  /* ───────────────────────── 3. conversation decorations ────────────────── */
  function groupSenderName(m, fallbackFrom) {
    if (m && m.fromName) return m.fromName;
    var from = (m && m.from) || fallbackFrom || '';
    if (!from) return '';
    if (state && state.me && from === state.me.username) return 'شما';
    var u = (state && state.users || []).filter(function (x) { return x.username === from; })[0];
    if (u && u.displayName) return u.displayName;
    try { var c = window.getContacts && window.getContacts()[from]; if (c) return c; } catch (e) {}
    return from;
  }
  function senderColorClass(username) {
    var h = 0, s = String(username || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return 's24-c' + (h % 6);
  }

  /* Stage 25: a standalone emoji at the end of a message must not fall onto
     its own line. Bind it to the previous word with a no-break space by
     editing the last text node in place (never touches markup/links). */
  var EMOJI_TAIL_RE = /^(.*?)([\S]+)([ \t\u00A0]+)((?:[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{20E3}]+))$/su;
  function keepTrailingEmoji(bubble) {
    if (!bubble || bubble.dataset.s24em) return;
    var body = bubble.querySelector('.msg-body'); if (!body) return;
    if (body.querySelector('img, video, audio, canvas, .sys-msg, .vx-bcard')) return;
    var nodes = body.childNodes, last = null;
    for (var i = nodes.length - 1; i >= 0; i--) {
      if (nodes[i].nodeType === 3 && /\S/.test(nodes[i].nodeValue || '')) { last = nodes[i]; break; }
    }
    bubble.dataset.s24em = '1';
    if (!last) return;
    var txt = last.nodeValue || '';
    var m = EMOJI_TAIL_RE.exec(txt);
    if (!m || !m[2] || !/[A-Za-z\u0600-\u06FF]/.test(m[2])) return;
    var word = m[2], emo = m[4], pre = m[1];
    if (word.length > 40) return;
    var keep = document.createElement('span');
    keep.className = 's24-emoji-tail';
    keep.textContent = word + '\u00A0' + emo;
    last.nodeValue = pre;
    last.parentNode.insertBefore(keep, last.nextSibling);
  }

  function decorateMessages() {
    var box = $('messages'); if (!box) return;
    var rid = state && state.room; if (!rid) return;
    var isGroup = rid.indexOf('group:') === 0;
    var r = (state.rooms || {})[rid] || {};
    var msgs = r.messages || [];
    var byId = {};
    for (var j = 0; j < msgs.length; j++) if (msgs[j] && msgs[j].id) byId[msgs[j].id] = msgs[j];
    var nodes = box.querySelectorAll('.msg');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var m = byId[n.dataset.id];
      var mine = n.classList.contains('mine');
      var bubble = n.querySelector('.bubble'); if (!bubble) continue;
      if (isGroup && !mine && (n.classList.contains('grp-first') || n.classList.contains('grp-only'))) {
        var nm = groupSenderName(m, n.dataset.from);
        if (nm) {
          var lab = n.querySelector('.s24-sender');
          if (!lab) { lab = document.createElement('div'); lab.className = 's24-sender'; bubble.insertBefore(lab, bubble.firstChild); }
          lab.textContent = nm;
          lab.className = 's24-sender ' + senderColorClass(m && m.from);
          lab.setAttribute('dir', 'auto');
        }
      } else if (!isGroup) {
        var old = n.querySelector('.s24-sender'); if (old) old.remove();
      } else if (n.classList.contains('grp-mid') || n.classList.contains('grp-last') || mine) {
        var old2 = n.querySelector('.s24-sender'); if (old2) old2.remove();
      }
      if (n.dataset.s24done) continue;
      n.dataset.s24done = '1';
      keepTrailingEmoji(bubble);
      // Composer draft/edit bar does not affect this; nothing else eagerly needed.
    }
    decorateLinkPreviews(box);
    decorateUnreadDivider(box);
    applyTypingHeader(rid);
  }

  /* Rich link preview for text messages. Server fetches metadata through its
     SSRF-safe /api/link-preview; failures degrade to a small domain chip. */
  var linkCache = {};
  function linkCacheGet(url) { try { var v = sessionStorage.getItem('vx_lp_' + url); return v ? JSON.parse(v) : null; } catch (e) { return linkCache[url] || null; } }
  function linkCacheSet(url, data) { linkCache[url] = data; try { sessionStorage.setItem('vx_lp_' + url, JSON.stringify(data)); } catch (e) {} }

  function decorateLinkPreviews(box) {
    var bodies = box.querySelectorAll('.bubble .msg-body');
    for (var i = 0; i < bodies.length; i++) {
      var body = bodies[i];
      var bubble = body.closest ? body.closest('.bubble') : null;
      if (!bubble || bubble.querySelector('.s24-link-card') || bubble.dataset.s24lp) continue;
      if (body.querySelector('img, video, audio, canvas, .voice-cap, .sticker, .vx-bcard, .poll-card')) continue;
      if (bubble.querySelector('.voice-cap, .msg-body img, .msg-body video')) continue;
      var text = (body.textContent || '').trim();
      var m = text.match(/https?:\/\/[^\s<>"']+/i);
      if (!m) continue;
      var url = m[0].replace(/[.,،؛;:!?)\]]+$/, '');
      bubble.dataset.s24lp = '1';
      buildLinkPreview(bubble, url);
    }
  }
  function buildLinkPreview(bubble, url) {
    var host = ''; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return; }
    function norm(s) { return String(s || '').trim().toLowerCase().replace(/^www\./, '').replace(/\/+$/, ''); }
    function paint(data) {
      if (!bubble.isConnected) return;
      var old = bubble.querySelector('.s24-link-card'); if (old) old.remove();
      var card = document.createElement('a');
      card.className = 's24-link-card'; card.href = url; card.target = '_blank'; card.rel = 'noopener noreferrer nofollow';
      card.setAttribute('dir', 'auto');
      var shownHost = String((data && data.domain) || host || '').trim().replace(/^www\./, '');
      var rawTitle = String((data && data.title) || '').trim();
      var rawDesc = String((data && data.description) || '').trim();
      var title = rawTitle || rawDesc || shownHost || host;
      var desc = (rawTitle && rawDesc && norm(rawDesc) !== norm(rawTitle)) ? rawDesc : '';
      /* Stage 25: never show the site name twice. When the page title is just
         the domain, render one line; only keep the small domain chip when it
         adds information beyond the title. */
      var sameAsHost = !norm(title) || norm(title) === norm(shownHost) || norm(title) === norm(host);
      if (data && data.image) {
        var im = document.createElement('img'); im.className = 's24-link-img'; im.loading = 'lazy'; im.alt = ''; im.decoding = 'async';
        /* Only show the cover once it really decoded: a pending/blocked remote
           image must never leave an empty grey 148px block inside the bubble. */
        im.onload = function () { if (!card.querySelector('.s24-link-img')) card.insertBefore(im, card.firstChild); };
        im.onerror = function () { im.remove(); };
        im.src = data.image;
      }
      var meta = document.createElement('div'); meta.className = 's24-link-body';
      if (shownHost && !sameAsHost) {
        var dom = document.createElement('div'); dom.className = 's24-link-domain'; dom.textContent = shownHost;
        meta.appendChild(dom);
      }
      var tt = document.createElement('div'); tt.className = 's24-link-title' + (sameAsHost ? ' is-domain' : ''); tt.textContent = title;
      meta.appendChild(tt);
      if (desc) { var dd = document.createElement('div'); dd.className = 's24-link-desc'; dd.textContent = desc; meta.appendChild(dd); }
      card.appendChild(meta);
      var metaRow = bubble.querySelector('.msg-meta');
      if (metaRow) bubble.insertBefore(card, metaRow); else bubble.appendChild(card);
    }
    var cached = linkCacheGet(url);
    if (cached) { paint(cached); return; }
    // Paint domain fallback immediately so the bubble doesn't jump later.
    paint({ domain: host, title: host });
    var p = (typeof window.api === 'function') ? window.api('/api/link-preview?url=' + encodeURIComponent(url)) : fetch('/api/link-preview?url=' + encodeURIComponent(url));
    Promise.resolve(p).then(function (r) { return r && typeof r.json === 'function' ? r.json() : r; }).then(function (d) {
      if (!d || d.error) return;
      var data = { title: d.title || '', description: d.description || '', image: d.image || '', domain: d.domain || host };
      if (!data.title && !data.description && !data.image) return;
      linkCacheSet(url, data); paint(data);
    }).catch(function () {});
  }

  function decorateUnreadDivider(box) {
    var sep = box.querySelector('.unread-sep');
    if (!sep) return;
    sep.classList.add('s24-unread');
    var target = sep.nextElementSibling;
    while (target && !target.classList.contains('msg')) target = target.nextElementSibling;
    sep.setAttribute('role', 'button');
    sep.tabIndex = 0;
    if (!sep.querySelector('.s24-jump')) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 's24-jump';
      b.setAttribute('aria-label', 'رفتن به اولین پیام نخوانده');
      b.title = 'رفتن به اولین پیام نخوانده';
      b.innerHTML = ic('arrow-down');
      var go = function (e) { e.stopPropagation(); if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); target.classList.add('s24-unread-target'); setTimeout(function () { target.classList.remove('s24-unread-target'); }, 1600); } };
      b.addEventListener('click', go);
      sep.addEventListener('click', go);
      sep.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } });
      sep.appendChild(b);
      try { if (typeof window.applyIcons === 'function') window.applyIcons(sep); } catch (e) {}
    }
  }

  function installOpenRoomWrap() {
    var orig = window.openRoom;
    if (typeof orig !== 'function' || orig.__s24wrapped) return;
    var wrapped = function (rid) {
      var res = orig.apply(this, arguments);
      // Open at the first unread message when there is one, like Telegram does.
      setTimeout(function () {
        try {
          var box = $('messages'); if (!box || !state || state.room !== rid) return;
          var sep = box.querySelector('.unread-sep');
          if (sep && sep.classList.contains('s24-unread')) {
            var cr = box.getBoundingClientRect(), sr = sep.getBoundingClientRect();
            var off = sr.top - cr.top - (box.clientHeight * 0.18);
            if (Math.abs(off) > 4) box.scrollTo({ top: Math.max(0, box.scrollTop + off), behavior: 'auto' });
            try { window.updateScrollFab && window.updateScrollFab(); } catch (e) {}
          }
        } catch (e) {}
      }, 120);
      return res;
    };
    wrapped.__s24wrapped = true;
    window.openRoom = wrapped;
  }

  /* ───────────────────────── 3. composer send/mic morph ─────────────────── */
  function initComposer() {
    var comp = $('composer'), input = $('composer-input');
    if (!comp || !input) return;
    function sync() {
      var has = !!input.value.trim();
      comp.classList.toggle('s24-has-text', has);
    }
    input.addEventListener('input', sync);
    $('composer-send') && $('composer-send').setAttribute('aria-label', 'ارسال پیام');
    sync();
    var send = $('composer-send');
    if (send) {
      send.addEventListener('click', function () {
        send.classList.remove('s24-pop'); void send.offsetWidth; send.classList.add('s24-pop');
        setTimeout(function () { send.classList.remove('s24-pop'); sync(); }, 360);
      });
    }
  }

  /* ───────────────────────── observers ──────────────────────────────────── */
  function initObservers() {
    var list = $('cl-items');
    if (list) {
      var pendingList = false;
      new MutationObserver(function () {
        if (pendingList && !virt.active) return;
        pendingList = true;
        setTimeout(function () { pendingList = false; if (!virt.active) decorateChatList(); else decorateChatList(); }, 30);
      }).observe(list, { childList: true });
    }
    var msgs = $('messages');
    if (msgs) {
      var pendingMsg = false;
      new MutationObserver(function () {
        if (pendingMsg) return; pendingMsg = true;
        requestAnimationFrame(function () { pendingMsg = false; decorateMessages(); });
      }).observe(msgs, { childList: true, subtree: false });
      var pendingGroup = false;
      new MutationObserver(function () {
        if (pendingGroup) return; pendingGroup = true;
        requestAnimationFrame(function () { pendingGroup = false; decorateMessages(); });
      }).observe(msgs, { attributes: true, attributeFilter: ['class'], subtree: true });
    }
  }

  /* ───────────────────────── 2. long-press menu preview ─────────────────── */
  function installChatMenuPreview() {
    var orig = window.openChatMenu;
    if (typeof orig !== 'function' || orig.__s24wrapped) return;
    var wrapped = function (e, rid) {
      var res = orig.apply(this, arguments);
      try {
        var menus = document.querySelectorAll('.vx-menu');
        var menu = menus[menus.length - 1];
        if (!menu || menu.querySelector('.s24-menu-preview')) return res;
        var st = state || {};
        var title = '';
        try { title = window.roomTitle ? window.roomTitle(rid) : ''; } catch (e1) {}
        var r = (st.rooms || {})[rid] || {};
        var last = r.last || (Array.isArray(r.messages) && r.messages.length ? r.messages[r.messages.length - 1] : null);
        var prev = 'چت را شروع کنید';
        if (last) {
          var who = last.from === (st.me || {}).username ? 'شما: ' : '';
          var txt = ''; try { txt = window.previewText ? window.previewText(last) : (last.content || ''); } catch (e2) {}
          prev = who + txt;
        }
        var avsrc = '';
        if (rid.indexOf('group:') === 0) {
          var g = (st.groups || []).filter(function (x) { return 'group:' + x.id === rid; })[0];
          if (g && g.avatar) avsrc = g.avatar;
        } else if (rid.indexOf('dm:') === 0) {
          var other = rid.slice(3).split('|').filter(function (p) { return p !== (st.me || {}).username; })[0];
          var u = (st.users || []).filter(function (x) { return x.username === other; })[0];
          if (u && u.avatar) avsrc = u.avatar;
        }
        var card = document.createElement('div'); card.className = 's24-menu-preview';
        var first = (title || '؟').trim().charAt(0) || '؟';
        card.innerHTML = '<div class="s24-mp-av">' + (avsrc ? '<img alt="" src="' + esc(avsrc) + '">' : '<span>' + esc(first) + '</span>') + '</div>'
          + '<div class="s24-mp-body"><div class="s24-mp-title">' + esc(title) + '</div><div class="s24-mp-last">' + esc(String(prev).slice(0, 90)) + '</div></div>';
        var head = menu.querySelector('.vx-menu-head');
        if (head && head.nextSibling) menu.insertBefore(card, head.nextSibling); else menu.insertBefore(card, menu.firstChild);
      } catch (err) {}
      return res;
    };
    wrapped.__s24wrapped = true;
    window.openChatMenu = wrapped;
  }

  function init() {
    installListEnhancements();
    installTypingWrap();
    installHeaderWrap();
    installOpenRoomWrap();
    installChatMenuPreview();
    initComposer();
    initPullSearch();
    initObservers();
    // If the list was already built before this layer loaded, enhance it now.
    decorateChatList();
    try { window.buildChatList && window.buildChatList(); } catch (e) {}
    try { decorateMessages(); } catch (e) {}
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  setTimeout(function () { try { decorateChatList(); decorateMessages(); } catch (e) {} }, 900);
  setTimeout(function () { try { decorateChatList(); decorateMessages(); } catch (e) {} }, 2200);

  // Small debugging/verification surface used by the audit harness.
  window.VXStage24 = {
    isVirtual: function () { return virt.active; },
    virtualInfo: function () { return { active: virt.active, rows: virt.rows.length, statics: virt.statics.length, start: virt.start, end: virt.end, domRows: document.querySelectorAll('#cl-items .chat-item').length }; },
    refresh: function () { decorateChatList(); decorateMessages(); }
  };
})();
