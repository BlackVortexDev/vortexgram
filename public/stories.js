/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — Stories (Stage 5): glass 24h stories / status

   - A horizontal glass rail at the top of the chat list (own "+" bubble and
     contacts' story rings), plus story rings on chat rows and the sidebar.
   - A full-screen glass viewer with auto-advancing progress bars, hold-to-pause,
     tap/swipe/keyboard navigation, dynamic accent from the current image,
     quick reactions, DM replies, view counts and two-step delete for own items.
   - A composer that turns a photo, a short video or a text card (rendered on
     a canvas with an original palette) into an uploaded story, with audience
     selection (everyone / contacts / specific people).
   - Live updates arrive through app.js -> VXStories.onWS(d).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var STORY_MS = 5000;
  var MAX_FILE = 12 * 1024 * 1024;
  var MAX_VIDEO_FILE = 30 * 1024 * 1024;
  var CAPTION_MAX = 300;
  var TEXT_MAX = 200;
  var REACTIONS = ['❤️', '🔥', '👏', '😂', '😮', '😢', '👍'];
  var PALETTES = [
    { id: 'ocean', label: 'اقیانوس', a: '#0ea5e9', b: '#1d4ed8', c: '#0f766e', ink: '#ffffff' },
    { id: 'dusk', label: 'غروب', a: '#fb7185', b: '#7c3aed', c: '#1e1b4b', ink: '#ffffff' },
    { id: 'amber', label: 'کهربا', a: '#f59e0b', b: '#b45309', c: '#3b1d0a', ink: '#ffffff' },
    { id: 'mint', label: 'نعناع', a: '#34d399', b: '#0f766e', c: '#083344', ink: '#ffffff' },
    { id: 'rose', label: 'ارغوان', a: '#f472b6', b: '#9d174d', c: '#3b0a2a', ink: '#ffffff' },
    { id: 'slate', label: 'شب', a: '#64748b', b: '#1e293b', c: '#020617', ink: '#ffffff' },
  ];

  var S = {
    inited: false, loaded: false, loading: false, error: null,
    groups: [], serverAt: 0, seq: 0, railHost: null, refreshTimer: 0,
    viewer: null, composer: null, accentCache: {}, lastOwnRefresh: 0,
  };

  /* ───────────────────────────── helpers ───────────────────────────── */
  function appState() {
    try { return (typeof state !== 'undefined') ? state : (window.state || null); } catch (e) { return null; }
  }
  function me() { var s = appState(); return s && s.me ? s.me : null; }
  function myName() { var u = me(); return u ? u.username : ''; }
  function token() {
    var s = appState();
    if (s && s.token) return s.token;
    try { return localStorage.getItem('ft_token') || ''; } catch (e) { return ''; }
  }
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
    try { if (navigator.vibrate) navigator.vibrate(ms || 8); } catch (e) {}
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function say(msg, type) {
    if (typeof window.toast === 'function') { try { window.toast(msg, type); return; } catch (e) {} }
    if (type === 'error') console.warn('[stories]', msg);
  }
  function icon(name) { return '<i data-lucide="' + name + '" class="icon" aria-hidden="true"></i>'; }
  function paint(scope) {
    try {
      if (typeof window.applyIcons === 'function') window.applyIcons(scope || document);
      else if (window.lucide && lucide.createIcons) lucide.createIcons();
    } catch (e) {}
  }
  function faDigits(v) { return String(v).replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[+d]; }); }
  function timeAgo(ts) {
    var d = Math.max(0, Date.now() - (Number(ts) || 0));
    if (d < 60000) return 'همین حالا';
    var m = Math.floor(d / 60000);
    if (m < 60) return faDigits(m) + ' دقیقه پیش';
    var h = Math.floor(m / 60);
    if (h < 24) return faDigits(h) + ' ساعت پیش';
    return faDigits(Math.floor(h / 24)) + ' روز پیش';
  }
  function shortName(u) {
    var n = String((u && (u.displayName || u.username)) || '').trim();
    var first = n.split(/\s+/)[0] || '?';
    return first.length > 11 ? first.slice(0, 10) + '…' : first;
  }
  function avatarNode(user, size) {
    try {
      if (typeof avatarEl === 'function') {
        return avatarEl({ username: user && user.username, displayName: (user && (user.displayName || user.username)) || '?', avatar: user && user.avatar }, size || 'md');
      }
    } catch (e) {}
    var n = el('span', 'av ' + (size || 'md'));
    n.textContent = String((user && (user.displayName || user.username)) || '?').trim().charAt(0) || '?';
    if (!user || !user.avatar) return n;
    var img = document.createElement('img');
    img.src = user.avatar; img.alt = ''; img.loading = 'lazy';
    img.onerror = function () { if (img.parentNode) img.parentNode.removeChild(img); if (!n.textContent) n.textContent = String((user.displayName || user.username) || '?').charAt(0); };
    n.appendChild(img);
    return n;
  }

  function apiCall(path, opts) {
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    var init = { method: opts.method || 'GET', headers: headers, cache: 'no-store' };
    if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    return fetch(path, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, data: d || {} }; });
    });
  }
  function uploadFile(file) {
    var fd = new FormData();
    fd.append('file', file, file.name || ('story-' + Date.now() + '.jpg'));
    var headers = {};
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch('/api/upload', { method: 'POST', headers: headers, body: fd, cache: 'no-store' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, data: d || {} }; });
    });
  }

  function railAllowed() {
    var s = appState();
    if (!s) return false;
    if (s.search) return false;
    if (s.chatFilter && s.chatFilter !== 'all') return false;
    return true;
  }
  function ownGroup() {
    var u = myName();
    for (var i = 0; i < S.groups.length; i++) if (S.groups[i].username === u) return S.groups[i];
    return null;
  }
  function groupByName(name) {
    for (var i = 0; i < S.groups.length; i++) if (S.groups[i].username === name) return S.groups[i];
    return null;
  }
  function recalcGroup(g) {
    if (!g) return;
    g.unviewed = g.username === myName() ? 0 : (g.stories || []).filter(function (x) { return !x.viewed; }).length;
  }
  function pruneEmptyGroups() {
    for (var i = S.groups.length - 1; i >= 0; i--) {
      var g = S.groups[i];
      if (!g || !Array.isArray(g.stories) || !g.stories.length) S.groups.splice(i, 1);
      else recalcGroup(g);
    }
  }
  function findStory(id) {
    for (var i = 0; i < S.groups.length; i++) {
      var g = S.groups[i];
      for (var j = 0; j < (g.stories || []).length; j++) if (g.stories[j].id === id) return { group: g, story: g.stories[j], gi: i, si: j };
    }
    return null;
  }

  /* ───────────────────────────── rail ───────────────────────────── */
  var ringSeq = 0;
  function gradientRingSvg() {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'vx-story-ring-grad');
    svg.setAttribute('viewBox', '0 0 62 62');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var gid = 'vxStRing' + (++ringSeq);
    var defs = document.createElementNS(NS, 'defs');
    var lg = document.createElementNS(NS, 'linearGradient');
    lg.setAttribute('id', gid);
    lg.setAttribute('x1', '0'); lg.setAttribute('y1', '0');
    lg.setAttribute('x2', '1'); lg.setAttribute('y2', '1');
    [['0%', 'var(--tg-accent)'], ['52%', 'var(--tg-destructive)'], ['100%', 'var(--tg-success)']].forEach(function (pair) {
      var st = document.createElementNS(NS, 'stop');
      st.setAttribute('offset', pair[0]);
      st.setAttribute('stop-color', pair[1]);
      lg.appendChild(st);
    });
    defs.appendChild(lg);
    svg.appendChild(defs);
    var circle = document.createElementNS(NS, 'circle');
    circle.setAttribute('cx', '31'); circle.setAttribute('cy', '31'); circle.setAttribute('r', '29');
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', 'url(#' + gid + ')');
    circle.setAttribute('stroke-width', '3');
    circle.setAttribute('stroke-linecap', 'round');
    svg.appendChild(circle);
    return svg;
  }
  function bubbleFor(user, opts) {
    opts = opts || {};
    var btn = el('button', 'vx-story-bubble' + (opts.ring ? (opts.isNew ? ' is-new' : ' is-seen') : ' is-add'));
    btn.type = 'button';
    if (opts.attr) btn.setAttribute(opts.attr, opts.attrVal || '');
    if (opts.label) btn.setAttribute('aria-label', opts.label);
    var ring = el('span', 'vx-story-ring');
    if (opts.ring && opts.isNew) ring.appendChild(gradientRingSvg());
    ring.appendChild(avatarNode(user || { displayName: '؟' }, 'md'));
    if (opts.count > 0) {
      var badge = el('span', 'vx-story-count', faDigits(opts.count));
      badge.setAttribute('aria-hidden', 'true');
      ring.appendChild(badge);
    }
    btn.appendChild(ring);
    var lb = el('span', 'vx-story-label', opts.short || '');
    btn.appendChild(lb);
    return btn;
  }

  function fillRail(rail) {
    var track = el('div', 'vx-stories-track');
    track.setAttribute('role', 'list');
    rail.appendChild(track);

    var u = me();
    if (!u) return;
    var own = ownGroup();
    var ownWrap = el('div', 'vx-story-slot vx-story-mine');
    ownWrap.setAttribute('role', 'listitem');
    var ownBtn = bubbleFor(u, {
      ring: !!own, isNew: !!own, short: 'استوری من',
      label: own ? 'استوری‌های من' : 'ساخت استوری',
      attr: 'data-st-action', attrVal: own ? 'own-open' : 'compose',
    });
    ownWrap.appendChild(ownBtn);
    var add = el('button', 'vx-story-add');
    add.type = 'button';
    add.setAttribute('data-st-action', 'compose');
    add.setAttribute('aria-label', 'افزودن استوری تازه');
    add.innerHTML = icon('plus');
    if (!own) add.classList.add('hidden');
    ownWrap.appendChild(add);
    track.appendChild(ownWrap);

    if (!S.loaded && S.loading) {
      for (var k = 0; k < 4; k++) {
        var sk = el('div', 'vx-story-slot vx-story-skel');
        sk.setAttribute('role', 'listitem');
        sk.setAttribute('aria-hidden', 'true');
        sk.innerHTML = '<span class="vx-story-skel-ring"></span><span class="vx-story-skel-label"></span>';
        track.appendChild(sk);
      }
      return;
    }

    var others = S.groups.filter(function (g) { return g.username !== u.username && g.stories && g.stories.length; });
    others.forEach(function (g) {
      var slot = el('div', 'vx-story-slot');
      slot.setAttribute('role', 'listitem');
      var btn = bubbleFor(g.user, {
        ring: true, isNew: (g.unviewed || 0) > 0, short: shortName(g.user), count: g.stories.length,
        attr: 'data-st-user', attrVal: g.username,
        label: 'استوری ' + (g.user.displayName || g.username) + ((g.unviewed || 0) > 0 ? '، ' + faDigits(g.unviewed) + ' استوری جدید' : ''),
      });
      slot.appendChild(btn);
      track.appendChild(slot);
    });

    if (!others.length) {
      if (S.error && !S.loaded) {
        var retry = el('button', 'vx-story-retry');
        retry.type = 'button';
        retry.setAttribute('data-st-action', 'retry');
        retry.innerHTML = icon('alert-circle') + '<span>استوری‌ها بارگذاری نشد — تلاش دوباره</span>';
        track.appendChild(retry);
      } else {
        var hint = el('div', 'vx-stories-empty');
        hint.innerHTML = icon('sparkles') + '<span>هنوز استوری فعالی از دوستانت نیست</span>';
        track.appendChild(hint);
      }
    }
  }

  function renderRailNow() {
    var rail = document.getElementById('vx-stories-rail');
    if (!rail) return;
    var track = rail.querySelector('.vx-stories-track');
    var sc = track ? track.scrollLeft : 0;
    rail.innerHTML = '';
    fillRail(rail);
    var nt = rail.querySelector('.vx-stories-track');
    if (nt && sc) { try { nt.scrollLeft = sc; } catch (e) {} }
    paint(rail);
  }

  function onRailClick(e) {
    var rail = e.currentTarget;
    var act = e.target.closest ? e.target.closest('[data-st-action]') : null;
    if (act && rail.contains(act)) {
      var a = act.getAttribute('data-st-action');
      if (a === 'compose') { e.preventDefault(); openComposer(); return; }
      if (a === 'own-open') { e.preventDefault(); openViewer(myName(), { originEl: act }); return; }
      if (a === 'retry') { e.preventDefault(); load(); return; }
    }
    var ub = e.target.closest ? e.target.closest('[data-st-user]') : null;
    if (ub && rail.contains(ub)) {
      e.preventDefault();
      openViewer(ub.getAttribute('data-st-user'), { originEl: ub });
    }
  }

  function renderRail(wrap) {
    if (!wrap) return;
    var old = wrap.querySelector('#vx-stories-rail');
    if (old) old.remove();
    S.railHost = null;
    if (!railAllowed() || !me()) return;
    var rail = el('section', 'vx-stories');
    rail.id = 'vx-stories-rail';
    rail.setAttribute('aria-label', 'استوری‌ها');
    rail.addEventListener('click', onRailClick);
    fillRail(rail);
    wrap.insertBefore(rail, wrap.firstChild);
    S.railHost = wrap;
    paint(rail);
  }

  function syncOwnRing() {
    var p = document.getElementById('nav-profile');
    if (p) p.classList.toggle('vx-has-story', !!ownGroup());
  }

  function applyChatListRings(scope) {
    var root = scope || document.getElementById('cl-items');
    if (!root || !root.querySelectorAll) return;
    var nodes = root.querySelectorAll('.chat-item[data-room-id^="dm:"]');
    for (var i = 0; i < nodes.length; i++) {
      var it = nodes[i];
      var rid = it.getAttribute('data-room-id') || '';
      var other = rid.slice(3).split('|').filter(function (p) { return p !== myName(); })[0];
      var g = other ? groupByName(other) : null;
      var has = !!(g && g.stories && g.stories.length);
      it.classList.toggle('vx-story-ring', has);
      it.classList.toggle('vx-story-new', !!(has && g.unviewed > 0));
    }
  }
  function decorateChatList(wrap) { applyChatListRings(wrap); }

  /* ───────────────────────────── data loading ───────────────────────────── */
  function load(opts) {
    opts = opts || {};
    if (!token()) return Promise.resolve();
    var seq = ++S.seq;
    S.loading = true;
    S.error = null;
    if (!S.loaded) renderRailNow();
    return apiCall('/api/stories').then(function (res) {
      if (seq !== S.seq) return;
      S.loading = false;
      if (!res.ok) throw new Error(res.data.error || 'بارگذاری استوری‌ها ناموفق بود');
      S.groups = Array.isArray(res.data.groups) ? res.data.groups : [];
      S.serverAt = res.data.serverAt || Date.now();
      S.loaded = true;
      S.error = null;
      pruneEmptyGroups();
      renderRailNow();
      syncOwnRing();
      applyChatListRings();
      syncViewerFromState();
      if (typeof opts.after === 'function') { try { opts.after(); } catch (e) {} }
    }).catch(function (err) {
      if (seq !== S.seq) return;
      S.loading = false;
      S.error = (err && err.message) || 'خطا در بارگذاری';
      renderRailNow();
    });
  }
  function scheduleRefresh(delay) {
    clearTimeout(S.refreshTimer);
    S.refreshTimer = setTimeout(function () { S.refreshTimer = 0; load({ silentError: true }); }, delay || 260);
  }

  /* Keep an open viewer pointed at the same story id after a background reload. */
  function syncViewerFromState() {
    var v = S.viewer;
    if (!v || !v.open || !v.currentId) return;
    var hit = findStory(v.currentId);
    v.groups = S.groups.filter(function (g) { return g.stories && g.stories.length; });
    if (!v.groups.length) { closeViewer(); return; }
    if (!hit) {
      // Story disappeared (deleted or expired): stay at the nearest position.
      if (v.gi >= v.groups.length) v.gi = v.groups.length - 1;
      v.si = Math.min(v.si, Math.max(0, v.groups[v.gi].stories.length - 1));
      renderViewerStory();
      return;
    }
    var gi = -1;
    for (var i = 0; i < v.groups.length; i++) if (v.groups[i].username === hit.group.username) { gi = i; break; }
    if (gi < 0) gi = 0;
    var g = v.groups[gi];
    var si = 0;
    for (var j = 0; j < g.stories.length; j++) if (g.stories[j].id === v.currentId) { si = j; break; }
    v.gi = gi; v.si = si;
    // Refresh counters/panel in place without restarting the progress timer or reloading the media.
    var cur = g.stories[si];
    if (cur) {
      if (cur.own || g.username === myName()) {
        updateViewsText(cur);
        if (v.panelOpen && v.panelStoryId === cur.id) buildViewersPanel(cur);
      } else {
        refreshReactionButtons(cur);
      }
    }
  }

  /* ───────────────────────────── accent from image ───────────────────────────── */
  function accentFor(url, cb) {
    if (!url) { cb(null); return; }
    if (S.accentCache[url] !== undefined) { cb(S.accentCache[url]); return; }
    var img = new Image();
    img.onload = function () {
      var out = null;
      try {
        var c = document.createElement('canvas');
        c.width = 24; c.height = 24;
        var x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(img, 0, 0, 24, 24);
        var d = x.getImageData(0, 0, 24, 24).data;
        var r = 0, g = 0, b = 0, n = 0;
        for (var i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 40) continue;
          var mx = Math.max(d[i], d[i + 1], d[i + 2]);
          var mn = Math.min(d[i], d[i + 1], d[i + 2]);
          var w = 1 + ((mx - mn) / 255) * 1.8;
          r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; n += w;
        }
        if (n > 0) {
          r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
          var lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          if (lum < 0.42) {
            var f = ((0.42 - lum) / 0.58) * 0.72;
            r = Math.round(r + (255 - r) * f); g = Math.round(g + (255 - g) * f); b = Math.round(b + (255 - b) * f);
            lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          }
          out = { rgb: 'rgb(' + r + ', ' + g + ', ' + b + ')', ink: lum > 0.6 ? '#111111' : '#ffffff' };
        }
      } catch (e) { out = null; }
      S.accentCache[url] = out;
      cb(out);
    };
    img.onerror = function () { S.accentCache[url] = null; cb(null); };
    img.src = url;
  }

  /* ───────────────────────────── viewer ───────────────────────────── */
  function ensureViewer() {
    if (S.viewer && S.viewer.root) return S.viewer.root;
    var root = el('div', 'vx-story-viewer hidden');
    root.id = 'vx-story-viewer';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'نمایش استوری');
    root.dir = 'rtl';
    root.innerHTML =
      '<div class="vx-story-stage" data-st="stage">' +
        '<div class="vx-story-media" data-st="media" aria-label="برای استوری بعدی یا قبلی بزن">' +
          '<img class="vx-story-bg" data-st="bg" alt="" aria-hidden="true">' +
          '<img class="vx-story-img" data-st="img" alt="">' +
          '<video class="vx-story-vid hidden" data-st="vid" playsinline preload="metadata"></video>' +
          '<div class="vx-story-broken hidden" data-st="broken"><span data-st="broken-txt">تصویر استوری بارگذاری نشد</span></div>' +
        '</div>' +
        '<div class="vx-story-top">' +
          '<div class="vx-story-bars" data-st="bars" aria-hidden="true"></div>' +
          '<div class="vx-story-who">' +
            '<span class="vx-story-who-av" data-st="av"></span>' +
            '<div class="vx-story-who-txt"><b data-st="name"></b><span class="vx-story-verified hidden" data-st="verified">' + icon('badge-check') + '</span><small data-st="time"></small></div>' +
          '</div>' +
          '<button type="button" class="vx-story-iconbtn" data-st="close" aria-label="بستن استوری">' + icon('x') + '</button>' +
        '</div>' +
        '<div class="vx-story-bottom">' +
          '<div class="vx-story-caption hidden" data-st="caption" dir="auto"></div>' +
          '<div class="vx-story-own hidden" data-st="own">' +
            '<button type="button" class="vx-story-glassbtn vx-sg" data-st="views-btn" aria-expanded="false">' + icon('eye') + '<span data-st="views-txt"></span></button>' +
            '<button type="button" class="vx-story-iconbtn vx-sg" data-st="add" aria-label="افزودن استوری تازه">' + icon('plus') + '</button>' +
            '<button type="button" class="vx-story-glassbtn vx-sg vx-story-del" data-st="del">' + icon('trash-2') + '<span data-st="del-txt">حذف</span></button>' +
          '</div>' +
          '<div class="vx-story-other hidden" data-st="other">' +
            '<div class="vx-story-reactions" data-st="reacts" role="toolbar" aria-label="واکنش سریع"></div>' +
            '<form class="vx-story-reply" data-st="reply-form" autocomplete="off">' +
              '<input data-st="reply-input" type="text" maxlength="' + CAPTION_MAX + '" placeholder="پاسخ به استوری…" aria-label="پاسخ به استوری" autocomplete="off">' +
              '<button type="submit" class="vx-story-send" data-st="reply-send" aria-label="ارسال پاسخ" disabled>' + icon('send') + '</button>' +
            '</form>' +
          '</div>' +
        '</div>' +
        '<div class="vx-story-viewers vx-sg hidden" data-st="viewers" role="dialog" aria-label="بازدیدکنندگان و واکنش‌ها"></div>' +
      '</div>';
    document.body.appendChild(root);

    function q(name) { return root.querySelector('[data-st="' + name + '"]'); }
    var V = {
      root: root, open: false, groups: [], gi: 0, si: 0, currentId: '',
      paused: false, hold: false, autoPaused: false, elapsed: 0, startedAt: 0, raf: 0,
      originEl: null, lastFocus: null, prevOverflow: '', sending: false,
      delArmed: false, delTimer: 0, panelOpen: false, panelStoryId: '',
      ptr: null, holdTimer: 0, downX: 0, downY: 0, downT: 0,
      mediaMs: STORY_MS,
      refs: {}, barFills: [],
    };
    ['stage', 'media', 'bg', 'img', 'vid', 'broken', 'broken-txt', 'bars', 'av', 'name', 'verified', 'time', 'close',
      'caption', 'own', 'views-btn', 'views-txt', 'add', 'del', 'del-txt', 'other', 'reacts',
      'reply-form', 'reply-input', 'reply-send', 'viewers', 'top'].forEach(function (k) { V.refs[k] = q(k); });
    S.viewer = V;
    bindViewer(V);
    paint(root);
    return root;
  }

  function bindViewer(V) {
    V.refs.close.onclick = closeViewer;
    V.refs.add.onclick = function () { closeViewer(); openComposer(); };

    var media = V.refs.media;
    media.addEventListener('pointerdown', function (e) {
      if (!V.open || (e.button !== undefined && e.button !== 0)) return;
      V.ptr = { id: e.pointerId };
      V.downX = e.clientX; V.downY = e.clientY; V.downT = Date.now();
      clearTimeout(V.holdTimer);
      V.holdTimer = setTimeout(function () {
        if (!V.open || !V.ptr) return;
        V.hold = true;
        pauseTimer();
      }, 170);
      try { media.setPointerCapture(e.pointerId); } catch (err) {}
    });
    media.addEventListener('pointerup', function (e) {
      if (!V.open || !V.ptr) return;
      clearTimeout(V.holdTimer);
      var dx = e.clientX - V.downX, dy = e.clientY - V.downY;
      var held = V.hold;
      V.ptr = null; V.hold = false;
      if (held) { resumeTimer(); return; }
      if (Math.abs(dy) > 70 && Math.abs(dy) > Math.abs(dx)) { closeViewer(); return; }
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) nextStory(); else prevStory();
        return;
      }
      var rect = media.getBoundingClientRect();
      if (!rect.width) return;
      var x = (e.clientX - rect.left) / rect.width;
      if (x < 0.36) nextStory();
      else if (x > 0.64) prevStory();
      else { if (V.paused) resumeTimer(); else pauseTimer(); }
    });
    media.addEventListener('pointercancel', function () {
      clearTimeout(V.holdTimer); V.ptr = null;
      if (V.hold) { V.hold = false; resumeTimer(); }
    });

    V.refs['views-btn'].onclick = function () {
      if (V.panelOpen) closeViewersPanel();
      else openViewersPanel();
    };
    V.refs.del.onclick = function () { armDelete(); };

    V.refs['reply-form'].addEventListener('submit', function (e) {
      e.preventDefault();
      sendReply();
    });
    V.refs['reply-input'].addEventListener('input', function () {
      V.refs['reply-send'].disabled = !V.refs['reply-input'].value.trim() || V.sending;
    });
    V.refs['reply-input'].addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeViewer(); }
    });

    document.addEventListener('keydown', onDocKeydown);
    document.addEventListener('visibilitychange', function () {
      if (!S.viewer || !S.viewer.open) return;
      if (document.hidden) {
        if (!S.viewer.paused) { S.viewer.autoPaused = true; pauseTimer(); }
      } else if (S.viewer.autoPaused) {
        S.viewer.autoPaused = false;
        resumeTimer();
      }
    });
  }

  function onDocKeydown(e) {
    var V = S.viewer;
    if (V && V.open) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (V.panelOpen) closeViewersPanel(); else closeViewer();
        return;
      }
      var ae = document.activeElement;
      var typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
      if (typing) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); nextStory(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); prevStory(); }
      else if (e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        if (V.paused) resumeTimer(); else pauseTimer();
      }
      return;
    }
    var C = S.composer;
    if (C && C.open && e.key === 'Escape') { e.preventDefault(); closeComposer(); }
  }

  function openViewer(username, opts) {
    opts = opts || {};
    if (!me()) return;
    if (!S.loaded) {
      load({ after: function () { openViewer(username, opts); } });
      return;
    }
    pruneEmptyGroups();
    var groups = S.groups.filter(function (g) { return g.stories && g.stories.length; });
    var gi = -1;
    for (var i = 0; i < groups.length; i++) if (groups[i].username === username) { gi = i; break; }
    if (gi < 0) {
      if (username === myName()) { openComposer(); return; }
      say('استوری فعالی پیدا نشد', 'info');
      return;
    }
    var si = 0;
    if (opts.storyId) {
      var g = groups[gi];
      for (var j = 0; j < g.stories.length; j++) if (g.stories[j].id === opts.storyId) { si = j; break; }
    }
    var V = S.viewer || (ensureViewer(), S.viewer);
    if (V.open) { V.groups = groups; V.gi = gi; V.si = si; renderViewerStory(); return; }
    V.groups = groups; V.gi = gi; V.si = si; V.currentId = '';
    V.open = true; V.paused = false; V.hold = false; V.autoPaused = false; V.panelOpen = false;
    V.elapsed = 0; V.startedAt = 0; V.sending = false; V.originEl = opts.originEl || null;
    V.lastFocus = document.activeElement; V.prevOverflow = document.body.style.overflow || '';
    resetDeleteArm();
    V.refs.viewers.classList.add('hidden');
    V.refs['views-btn'].setAttribute('aria-expanded', 'false');
    V.root.classList.remove('hidden');
    document.body.classList.add('vx-story-open');
    document.body.style.overflow = 'hidden';
    renderViewerStory();
    animateViewerIn(V, opts.originEl);
    // Own stories carry live counts (views / reactions): refresh them quietly right away.
    S.lastOwnRefresh = Date.now();
    scheduleRefresh(groups[gi].username === myName() ? 250 : 1200);
  }

  function animateViewerIn(V, originEl) {
    if (reduced() || !originEl) return;
    try {
      var stage = V.refs.stage, sr = stage.getBoundingClientRect(), or = originEl.getBoundingClientRect();
      if (!sr.width || !or.width) return;
      var dx = (or.left + or.width / 2) - (sr.left + sr.width / 2);
      var dy = (or.top + or.height / 2) - (sr.top + sr.height / 2);
      var sc = Math.max(0.14, Math.min(1, or.width / sr.width));
      stage.animate([
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sc + ')', opacity: 0.25 },
        { transform: 'translate(0,0) scale(1)', opacity: 1 },
      ], { duration: 300, easing: 'cubic-bezier(.2,.9,.3,1)' });
    } catch (e) {}
  }

  function closeViewer() {
    var V = S.viewer;
    if (!V || !V.open) return;
    V.open = false;
    stopRaf();
    clearTimeout(V.holdTimer);
    clearTimeout(V.delTimer);
    V.ptr = null; V.hold = false; V.paused = false; V.panelOpen = false;
    try { if (V.refs && V.refs.vid) { V.refs.vid.pause(); V.refs.vid.removeAttribute('src'); V.refs.vid.load(); } } catch (e) {}
    V.root.classList.add('hidden');
    document.body.classList.remove('vx-story-open');
    document.body.style.overflow = V.prevOverflow || '';
    pruneEmptyGroups();
    renderRailNow();
    syncOwnRing();
    applyChatListRings();
    try { if (V.lastFocus && V.lastFocus.focus && document.contains(V.lastFocus)) V.lastFocus.focus({ preventScroll: true }); } catch (e) {}
    // Pick up fresh view/reaction counts quietly.
    S.lastOwnRefresh = Date.now();
    scheduleRefresh(1400);
  }

  function currentPair() {
    var V = S.viewer;
    if (!V) return null;
    var g = V.groups[V.gi];
    if (!g || !g.stories || !g.stories.length) return null;
    if (V.si >= g.stories.length) V.si = g.stories.length - 1;
    return { g: g, st: g.stories[V.si] };
  }

  function nextPair() {
    var V = S.viewer;
    if (!V || !V.groups.length) return null;
    var g = V.groups[V.gi];
    if (g && V.si < g.stories.length - 1) return { gi: V.gi, si: V.si + 1 };
    var n = V.groups.length;
    for (var k = 1; k <= n; k++) {
      var gi = (V.gi + k) % n;
      if (V.groups[gi] && V.groups[gi].stories.length) return { gi: gi, si: 0 };
    }
    return null;
  }

  function renderViewerStory() {
    var V = S.viewer;
    if (!V || !V.open) return;
    var pair = currentPair();
    if (!pair) { closeViewer(); return; }
    var g = pair.g, st = pair.st;
    var own = st.own || g.username === myName();
    var r = V.refs;
    V.currentId = st.id;
    V.panelOpen = false;
    resetDeleteArm();

    // Header
    r.av.innerHTML = '';
    r.av.appendChild(avatarNode(g.user, 'sm'));
    r.name.textContent = (g.user && (g.user.displayName || g.username)) || g.username;
    r.verified.classList.toggle('hidden', !(g.user && g.user.verified));
    r.time.textContent = timeAgo(st.createdAt);

    // Progress bars
    r.bars.innerHTML = '';
    V.barFills = [];
    for (var i = 0; i < g.stories.length; i++) {
      var seg = el('span', 'vx-story-seg');
      var fill = el('span', 'vx-story-fill');
      seg.appendChild(fill);
      r.bars.appendChild(seg);
      V.barFills.push(fill);
    }

    // Media (image or short video story)
    var media = st.media || '';
    var isVideo = st.kind === 'video' || /\.(mp4|webm)(?:[?#]|$)/i.test(media);
    V.mediaMs = STORY_MS;
    r.broken.classList.add('hidden');
    r['broken-txt'].textContent = isVideo ? 'ویدئوی استوری بارگذاری نشد' : 'تصویر استوری بارگذاری نشد';
    r.img.classList.remove('is-loaded');
    try { r.vid.pause(); } catch (e) {}
    if (isVideo) {
      r.stage.style.removeProperty('--vx-story-accent');
      r.stage.style.removeProperty('--vx-story-accent-ink');
      r.img.classList.add('hidden');
      r.bg.classList.add('hidden');
      r.img.removeAttribute('src');
      r.bg.removeAttribute('src');
      r.img.onload = null; r.img.onerror = null;
      r.vid.classList.remove('hidden');
      r.vid.onloadedmetadata = function () {
        if (V.currentId !== st.id) return;
        var d = Number(r.vid.duration);
        if (isFinite(d) && d > 0.4) {
          V.mediaMs = Math.max(1000, Math.min(60000, d * 1000));
          if (V.paused) updateCurrentBar(Math.min(1, V.elapsed / V.mediaMs));
        }
      };
      r.vid.onerror = function () {
        if (V.currentId !== st.id) return;
        r.vid.classList.add('hidden');
        r.broken.classList.remove('hidden');
      };
      r.vid.onended = function () { if (V.open && V.currentId === st.id) nextStory(); };
      r.vid.muted = false;
      r.vid.src = media;
      var playP = null;
      try { playP = r.vid.play(); } catch (e) {}
      if (playP && playP.catch) {
        playP.catch(function () {
          try {
            r.vid.muted = true;
            var p2 = r.vid.play();
            if (p2 && p2.catch) p2.catch(function () {});
          } catch (e) {}
        });
      }
    } else {
      try { r.vid.removeAttribute('src'); r.vid.load(); } catch (e) {}
      r.vid.classList.add('hidden');
      r.vid.onloadedmetadata = null; r.vid.onerror = null; r.vid.onended = null;
      r.bg.classList.remove('hidden');
      r.img.classList.remove('hidden');
      r.img.onload = function () {
        r.img.classList.add('is-loaded');
        r.broken.classList.add('hidden');
        if (V.currentId === st.id) {
          accentFor(st.media, function (out) {
            if (!V.open || V.currentId !== st.id) return;
            if (out) { r.stage.style.setProperty('--vx-story-accent', out.rgb); r.stage.style.setProperty('--vx-story-accent-ink', out.ink); }
            else { r.stage.style.removeProperty('--vx-story-accent'); r.stage.style.removeProperty('--vx-story-accent-ink'); }
          });
        }
      };
      r.img.onerror = function () { r.img.classList.remove('is-loaded'); r.broken.classList.remove('hidden'); };
      r.bg.onerror = function () { r.bg.style.visibility = 'hidden'; };
      r.bg.onload = function () { r.bg.style.visibility = ''; };
      r.bg.style.visibility = '';
      r.img.alt = 'استوری ' + ((g.user && (g.user.displayName || g.username)) || g.username);
      r.img.src = media;
      r.bg.src = media;
    }

    // Caption
    r.caption.textContent = st.caption || '';
    r.caption.classList.toggle('hidden', !st.caption);

    // Own vs other controls
    r.own.classList.toggle('hidden', !own);
    r.other.classList.toggle('hidden', own);
    r.viewers.classList.add('hidden');
    r['views-btn'].setAttribute('aria-expanded', 'false');
    if (own) {
      updateViewsText(st);
      buildReactionButtons(st, true);
    } else {
      buildReactionButtons(st, false);
      r['reply-input'].value = '';
      r['reply-input'].placeholder = 'پاسخ به ' + ((g.user && (g.user.displayName || g.username)) || g.username) + '…';
      r['reply-send'].disabled = true;
    }

    // Mark viewed (fire-and-forget)
    if (!own && !st.viewed) markViewed(g, st);

    // Preload next image (video stories load on demand)
    try {
      var np = nextPair();
      var nextSt = np && V.groups[np.gi] && V.groups[np.gi].stories[np.si];
      if (nextSt && nextSt.kind !== 'video' && !/\.(mp4|webm)(?:[?#]|$)/i.test(nextSt.media || '')) {
        var nx = new Image();
        nx.src = nextSt.media;
      }
    } catch (e) {}

    startTimer();
  }

  function markViewed(g, st) {
    if (!st || st.viewed) return;
    st.viewed = true;
    recalcGroup(g);
    var id = st.id;
    apiCall('/api/stories/' + encodeURIComponent(id) + '/view', { method: 'POST' }).then(function (res) {
      if (!res.ok) return;
      var hit = findStory(id);
      if (hit && typeof res.data.views === 'number') hit.story.views = res.data.views;
    }).catch(function () {});
  }

  function updateViewsText(st) {
    var V = S.viewer;
    if (!V) return;
    var n = Number(st.views) || 0;
    V.refs['views-txt'].textContent = n > 0 ? faDigits(n) + ' بازدید' : 'هنوز بازدیدی نیست';
    V.refs['views-btn'].setAttribute('aria-label', n > 0 ? faDigits(n) + ' بازدید — نمایش فهرست' : 'هنوز بازدیدی نیست');
  }

  function buildReactionButtons(st, own) {
    var V = S.viewer;
    if (!V) return;
    var wrap = V.refs.reacts;
    wrap.innerHTML = '';
    if (own) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    var counts = st.reactCounts || {};
    REACTIONS.forEach(function (emoji) {
      var b = el('button', 'vx-story-react');
      b.type = 'button';
      b.setAttribute('data-st-react', emoji);
      b.setAttribute('aria-label', 'واکنش ' + emoji);
      var active = st.myReaction === emoji;
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      b.classList.toggle('is-on', active);
      b.innerHTML = '<span class="vx-story-react-em">' + emoji + '</span>';
      if (counts[emoji]) {
        var c = el('span', 'vx-story-react-n', faDigits(counts[emoji]));
        b.appendChild(c);
      }
      b.onclick = function () { reactToStory(st, emoji, b); };
      wrap.appendChild(b);
    });
  }

  function refreshReactionButtons(st) {
    var V = S.viewer;
    if (!V || !st) return;
    var counts = st.reactCounts || {};
    var nodes = V.refs.reacts.querySelectorAll('.vx-story-react');
    for (var i = 0; i < nodes.length; i++) {
      var b = nodes[i], emoji = b.getAttribute('data-st-react');
      var active = st.myReaction === emoji;
      b.classList.toggle('is-on', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      var old = b.querySelector('.vx-story-react-n');
      if (old) old.remove();
      if (counts[emoji]) b.appendChild(el('span', 'vx-story-react-n', faDigits(counts[emoji])));
    }
  }

  function reactToStory(st, emoji, btn) {
    if (!st || btn.disabled) return;
    btn.disabled = true;
    apiCall('/api/stories/' + encodeURIComponent(st.id) + '/react', { method: 'POST', body: { emoji: emoji } }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) { say(res.data.error || 'واکنش ثبت نشد', 'error'); return; }
      var hit = findStory(st.id);
      var target = hit ? hit.story : st;
      target.myReaction = res.data.myReaction || null;
      target.reactCounts = res.data.reactCounts || {};
      if (S.viewer && S.viewer.open && S.viewer.currentId === st.id) {
        refreshReactionButtons(target);
        if (target.myReaction) {
          haptic(10);
          btn.classList.remove('pop');
          void btn.offsetWidth;
          btn.classList.add('pop');
        }
      }
    }).catch(function () { btn.disabled = false; say('اتصال برقرار نشد — دوباره تلاش کن', 'error'); });
  }

  function sendReply() {
    var V = S.viewer;
    if (!V || !V.open || V.sending) return;
    var pair = currentPair();
    if (!pair) return;
    var st = pair.st;
    var input = V.refs['reply-input'];
    var text = String(input.value || '').trim();
    if (!text) return;
    if (text.length > CAPTION_MAX) { say('پاسخ بیش از حد طولانی است', 'error'); return; }
    V.sending = true;
    V.refs['reply-send'].disabled = true;
    apiCall('/api/stories/' + encodeURIComponent(st.id) + '/reply', { method: 'POST', body: { text: text } }).then(function (res) {
      V.sending = false;
      if (!res.ok) {
        say(res.data.error || 'ارسال پاسخ ناموفق بود', 'error');
        V.refs['reply-send'].disabled = !input.value.trim();
        return;
      }
      input.value = '';
      V.refs['reply-send'].disabled = true;
      say('پاسخ به استوری ارسال شد', 'success');
      haptic(12);
    }).catch(function () {
      V.sending = false;
      V.refs['reply-send'].disabled = !input.value.trim();
      say('اتصال برقرار نشد — دوباره تلاش کن', 'error');
    });
  }

  /* viewers + reactions sheet for own stories */
  function openViewersPanel() {
    var V = S.viewer;
    if (!V || !V.open) return;
    var pair = currentPair();
    if (!pair) return;
    V.panelOpen = true;
    V.panelStoryId = pair.st.id;
    V.refs['views-btn'].setAttribute('aria-expanded', 'true');
    pauseTimer();
    buildViewersPanel(pair.st);
    V.refs.viewers.classList.remove('hidden');
  }
  function closeViewersPanel() {
    var V = S.viewer;
    if (!V || !V.panelOpen) return;
    V.panelOpen = false;
    V.refs['views-btn'].setAttribute('aria-expanded', 'false');
    V.refs.viewers.classList.add('hidden');
    if (V.autoPaused) { V.autoPaused = false; }
    resumeTimer();
  }
  function buildViewersPanel(st) {
    var V = S.viewer;
    if (!V) return;
    var panel = V.refs.viewers;
    panel.innerHTML = '';
    var head = el('div', 'vx-story-viewers-head');
    var title = el('b', '', 'بازدیدکنندگان');
    var n = Number(st.views) || 0;
    title.textContent = n > 0 ? faDigits(n) + ' بازدید' : 'هنوز بازدیدی نیست';
    var x = el('button', 'vx-story-iconbtn');
    x.type = 'button'; x.setAttribute('aria-label', 'بستن فهرست بازدیدکنندگان'); x.innerHTML = icon('x');
    x.onclick = closeViewersPanel;
    head.appendChild(title); head.appendChild(x);
    panel.appendChild(head);

    var counts = st.reactCounts || {};
    var reactKeys = Object.keys(counts).filter(function (k) { return counts[k] > 0; });
    if (reactKeys.length) {
      var rrow = el('div', 'vx-story-viewers-reacts');
      reactKeys.forEach(function (k) {
        var chip = el('span', 'vx-story-rechip', k + ' ' + faDigits(counts[k]));
        rrow.appendChild(chip);
      });
      panel.appendChild(rrow);
    }

    var list = Array.isArray(st.viewers) ? st.viewers : [];
    var reacts = Array.isArray(st.reacts) ? st.reacts : [];
    /* One row per person: a viewer who also reacted gets a single row with an
       emoji badge instead of appearing again under a separate reactions list. */
    var byUser = {};
    var order = [];
    var reactByUser = {};
    reacts.forEach(function (row) {
      var ru = row.user || {};
      var rk = ru.username || ru.displayName || '';
      if (rk && row.emoji) reactByUser[rk] = row.emoji;
    });
    list.forEach(function (row) {
      var u = row.user || {};
      var key = u.username || u.displayName || '';
      if (!key) return;
      if (!byUser[key]) { byUser[key] = { user: u, at: Number(row.at) || 0 }; order.push(key); }
      else { byUser[key].at = Math.max(byUser[key].at, Number(row.at) || 0); }
    });
    reacts.forEach(function (row) {
      var u = row.user || {};
      var key = u.username || u.displayName || '';
      if (!key || byUser[key]) return;
      byUser[key] = { user: u, at: 0 };
      order.push(key);
    });
    if (!order.length) {
      var empty = el('div', 'vx-story-viewers-empty');
      empty.innerHTML = icon('eye') + '<span>به‌محض دیدن استوری، بازدیدکنندگان اینجا نمایش داده می‌شوند.</span>';
      panel.appendChild(empty);
    } else {
      var ul = el('div', 'vx-story-viewers-list');
      panel.appendChild(ul);
      order.forEach(function (key) {
        var row = byUser[key];
        var u = row.user || {};
        var emoji = reactByUser[key] || '';
        var item = el('div', 'vx-story-viewer-row');
        item.appendChild(avatarNode(u, 'sm'));
        var meta = el('div', 'vx-story-viewer-meta');
        meta.appendChild(el('b', '', u.displayName || u.username || 'کاربر'));
        meta.appendChild(el('small', '', row.at > 0 ? timeAgo(row.at) : 'به استوری واکنش داد'));
        item.appendChild(meta);
        if (emoji) {
          var badge = el('span', 'vx-story-react-badge', emoji);
          badge.setAttribute('aria-label', 'واکنش ' + emoji);
          item.appendChild(badge);
        }
        ul.appendChild(item);
      });
    }
    paint(panel);
  }

  /* delete (two-step) */
  function resetDeleteArm() {
    var V = S.viewer;
    if (!V) return;
    V.delArmed = false;
    clearTimeout(V.delTimer); V.delTimer = 0;
    V.refs.del.classList.remove('is-armed');
    V.refs['del-txt'].textContent = 'حذف';
  }
  function armDelete() {
    var V = S.viewer;
    if (!V || !V.open) return;
    if (V.delArmed) { deleteCurrentStory(); return; }
    V.delArmed = true;
    V.refs.del.classList.add('is-armed');
    V.refs['del-txt'].textContent = 'تأیید حذف';
    clearTimeout(V.delTimer);
    V.delTimer = setTimeout(resetDeleteArm, 2600);
  }
  function deleteCurrentStory() {
    var V = S.viewer;
    if (!V) return;
    var pair = currentPair();
    if (!pair || !pair.st.own) return;
    var st = pair.st, gi = V.gi, si = V.si, uname = pair.g.username;
    V.refs.del.disabled = true;
    apiCall('/api/stories/' + encodeURIComponent(st.id), { method: 'DELETE' }).then(function (res) {
      V.refs.del.disabled = false;
      resetDeleteArm();
      if (!res.ok) { say(res.data.error || 'حذف استوری ناموفق بود', 'error'); return; }
      var hit = findStory(st.id);
      if (hit) hit.group.stories.splice(hit.si, 1);
      pruneEmptyGroups();
      renderRailNow();
      syncOwnRing();
      applyChatListRings();
      say('استوری حذف شد', 'success');
      haptic(12);
      var groups = S.groups.filter(function (x) { return x.stories && x.stories.length; });
      V.groups = groups;
      if (!groups.length) { closeViewer(); return; }
      var ngi = -1;
      for (var i = 0; i < groups.length; i++) if (groups[i].username === uname) { ngi = i; break; }
      if (ngi < 0) ngi = Math.min(gi, groups.length - 1);
      var ng = groups[ngi];
      V.gi = ngi;
      V.si = Math.min(si, Math.max(0, ng.stories.length - 1));
      renderViewerStory();
    }).catch(function () {
      V.refs.del.disabled = false;
      resetDeleteArm();
      say('اتصال برقرار نشد — دوباره تلاش کن', 'error');
    });
  }

  /* timer + progress */
  function stopRaf() {
    var V = S.viewer;
    if (V && V.raf) { cancelAnimationFrame(V.raf); V.raf = 0; }
  }
  function startTimer() {
    var V = S.viewer;
    if (!V) return;
    stopRaf();
    V.elapsed = 0;
    V.paused = false;
    V.startedAt = performance.now();
    updateCurrentBar(0);
    V.raf = requestAnimationFrame(tick);
  }
  function tick(now) {
    var V = S.viewer;
    if (!V || !V.open) return;
    var dur = Math.max(500, Number(V.mediaMs) || STORY_MS);
    var total = V.paused ? V.elapsed : V.elapsed + (now - V.startedAt);
    var p = Math.max(0, Math.min(1, total / dur));
    updateCurrentBar(p);
    if (total >= dur) { V.elapsed = 0; nextStory(); return; }
    V.raf = requestAnimationFrame(tick);
  }
  function pauseTimer() {
    var V = S.viewer;
    if (!V || V.paused) return;
    V.elapsed += Math.max(0, performance.now() - V.startedAt);
    V.paused = true;
    stopRaf();
    try { if (V.refs && V.refs.vid && !V.refs.vid.classList.contains('hidden')) V.refs.vid.pause(); } catch (e) {}
    updateCurrentBar(Math.min(1, V.elapsed / Math.max(500, Number(V.mediaMs) || STORY_MS)));
  }
  function resumeTimer() {
    var V = S.viewer;
    if (!V || !V.paused) return;
    V.paused = false;
    V.startedAt = performance.now();
    stopRaf();
    try {
      if (V.refs && V.refs.vid && !V.refs.vid.classList.contains('hidden')) {
        var pp = V.refs.vid.play();
        if (pp && pp.catch) pp.catch(function () {});
      }
    } catch (e) {}
    V.raf = requestAnimationFrame(tick);
  }
  function updateCurrentBar(p) {
    var V = S.viewer;
    if (!V) return;
    for (var i = 0; i < V.barFills.length; i++) {
      var v = i < V.si ? 1 : i === V.si ? p : 0;
      V.barFills[i].style.transform = 'scaleX(' + v + ')';
    }
  }
  function nextStory() {
    var V = S.viewer;
    if (!V || !V.open) return;
    var np = nextPair();
    if (!np) { closeViewer(); return; }
    // nextPair only wraps back to our own start when there is a single group;
    // at that point a story session is over, so close instead of looping.
    if (np.gi === V.gi && np.si === 0 && V.si === V.groups[V.gi].stories.length - 1) { closeViewer(); return; }
    if (np.gi === 0 && np.si === 0 && V.groups.length === 1) { closeViewer(); return; }
    V.gi = np.gi; V.si = np.si;
    haptic(5);
    renderViewerStory();
  }
  function prevStory() {
    var V = S.viewer;
    if (!V || !V.open) return;
    var g = V.groups[V.gi];
    if (g && V.si > 0) { V.si--; renderViewerStory(); return; }
    var n = V.groups.length;
    for (var k = 1; k <= n; k++) {
      var gi = (V.gi - k + n) % n;
      var pg = V.groups[gi];
      if (pg && pg.stories.length) {
        if (gi === V.gi && pg.stories.length === 1) { renderViewerStory(); return; }
        V.gi = gi; V.si = pg.stories.length - 1; renderViewerStory(); return;
      }
    }
  }

  /* ───────────────────────────── composer ───────────────────────────── */
  function ensureComposer() {
    if (S.composer && S.composer.root) return S.composer.root;
    var root = el('div', 'vx-story-modal hidden');
    root.id = 'vx-story-composer';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'ساخت استوری');
    root.dir = 'rtl';
    var swatches = '';
    PALETTES.forEach(function (p, i) {
      swatches += '<button type="button" class="vx-story-swatch" data-st-pal="' + i + '" aria-label="' + p.label + '" title="' + p.label + '" style="--sw-a:' + p.a + ';--sw-b:' + p.b + ';--sw-c:' + p.c + '"></button>';
    });
    root.innerHTML =
      '<div class="vx-story-modal-scrim" data-st="scrim"></div>' +
      '<div class="vx-story-sheet vx-sg" role="document">' +
        '<div class="vx-story-sheet-head">' +
          '<div><b>استوری جدید</b><small>۲۴ ساعته برای مخاطبانت می‌ماند</small></div>' +
          '<button type="button" class="vx-story-iconbtn" data-st="close" aria-label="بستن سازندهٔ استوری">' + icon('x') + '</button>' +
        '</div>' +
        '<div class="vx-story-modes" role="tablist" aria-label="نوع استوری">' +
          '<button type="button" role="tab" data-st-mode="text" aria-selected="true">' + icon('type') + '<span>متن</span></button>' +
          '<button type="button" role="tab" data-st-mode="photo" aria-selected="false">' + icon('image') + '<span>عکس</span></button>' +
          '<button type="button" role="tab" data-st-mode="video" aria-selected="false">' + icon('film') + '<span>ویدئو</span></button>' +
        '</div>' +
        '<div class="vx-story-preview" data-st="preview">' +
          '<canvas data-st="canvas" width="540" height="960" aria-label="پیش‌نمایش کارت متنی"></canvas>' +
          '<div class="vx-story-photo-empty" data-st="photo-empty">' +
            '<span class="vx-story-photo-ic">' + icon('image') + '</span>' +
            '<b>یک عکس انتخاب کن</b>' +
            '<small>JPG، PNG یا WebP تا ۱۲ مگابایت</small>' +
            '<button type="button" class="vx-story-primary sm" data-st="pick">' + icon('camera') + '<span>انتخاب عکس</span></button>' +
          '</div>' +
          '<div class="vx-story-photo-wrap hidden" data-st="photo-wrap">' +
            '<img data-st="photo-img" alt="پیش‌نمایش عکس استوری">' +
            '<button type="button" class="vx-story-glassbtn vx-sg" data-st="pick-again">' + icon('camera') + '<span>تغییر عکس</span></button>' +
          '</div>' +
          '<div class="vx-story-photo-empty hidden" data-st="video-empty">' +
            '<span class="vx-story-photo-ic">' + icon('film') + '</span>' +
            '<b>یک ویدئوی کوتاه انتخاب کن</b>' +
            '<small>MP4 یا WebM تا ۳۰ مگابایت</small>' +
            '<button type="button" class="vx-story-primary sm" data-st="pick-video">' + icon('video') + '<span>انتخاب ویدئو</span></button>' +
          '</div>' +
          '<div class="vx-story-photo-wrap hidden" data-st="video-wrap">' +
            '<video data-st="video-prev" controls playsinline muted preload="metadata" aria-label="پیش‌نمایش ویدئوی استوری"></video>' +
            '<button type="button" class="vx-story-glassbtn vx-sg" data-st="pick-video-again">' + icon('video') + '<span>تغییر ویدئو</span></button>' +
          '</div>' +
        '</div>' +
        '<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" data-st="file" class="vx-story-file" tabindex="-1" aria-hidden="true">' +
        '<div class="vx-story-field" data-st="text-field">' +
          '<textarea data-st="text" rows="2" maxlength="' + TEXT_MAX + '" placeholder="چه چیزی در ذهن داری؟" aria-label="متن استوری"></textarea>' +
          '<div class="vx-story-field-foot">' +
            '<div class="vx-story-swatches" data-st="swatches" role="group" aria-label="رنگ کارت">' + swatches + '</div>' +
            '<span class="vx-story-counter" data-st="text-count">۰/۲۰۰</span>' +
          '</div>' +
        '</div>' +
        '<div class="vx-story-field hidden" data-st="caption-field">' +
          '<input type="text" data-st="caption" maxlength="' + CAPTION_MAX + '" placeholder="توضیح کوتاه (اختیاری)" aria-label="توضیح استوری" dir="auto">' +
        '</div>' +
        '<div class="vx-story-privacy">' +
          '<span class="vx-story-priv-label">' + icon('lock') + '<span>نمایش برای</span></span>' +
          '<div class="vx-story-privseg" data-st="privacy" role="group" aria-label="محدودهٔ نمایش استوری">' +
            '<button type="button" data-st-priv="contacts" aria-pressed="true">' + icon('users') + '<span>مخاطبین</span></button>' +
            '<button type="button" data-st-priv="everyone" aria-pressed="false">' + icon('globe') + '<span>همه</span></button>' +
            '<button type="button" data-st-priv="selected" aria-pressed="false">' + icon('user-check') + '<span>افراد</span></button>' +
          '</div>' +
        '</div>' +
        '<div class="vx-story-audience hidden" data-st="audience-box">' +
          '<div class="vx-story-audience-head">' +
            '<b>چه کسانی این استوری را ببینند؟</b>' +
            '<span data-st="audience-count">۰ نفر انتخاب شده</span>' +
          '</div>' +
          '<div class="vx-story-audience-list" data-st="audience-list"></div>' +
        '</div>' +
        '<div class="vx-story-sheet-foot">' +
          '<span class="vx-story-hint">' + icon('sparkles') + '<span>با کیفیت اصلی منتشر می‌شود</span></span>' +
          '<button type="button" class="vx-story-primary" data-st="publish">' + icon('send') + '<span>انتشار استوری</span></button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(root);

    function q(name) { return root.querySelector('[data-st="' + name + '"]'); }
    var C = {
      root: root, open: false, mode: 'text', palette: 0, file: null, fileKind: '', previewUrl: '',
      privacy: 'contacts', audience: [], contacts: null, contactsLoading: false, contactsError: false,
      submitting: false, lastFocus: null, drawRaf: 0, initialCaption: '',
      refs: {},
    };
    ['scrim', 'close', 'canvas', 'photo-empty', 'photo-wrap', 'photo-img', 'pick', 'pick-again', 'file',
      'video-empty', 'video-wrap', 'video-prev', 'pick-video', 'pick-video-again',
      'text-field', 'text', 'swatches', 'text-count', 'caption-field', 'caption', 'privacy',
      'audience-box', 'audience-count', 'audience-list', 'publish'].forEach(function (k) { C.refs[k] = q(k); });
    C.refs.modeBtns = root.querySelectorAll('[data-st-mode]');
    C.refs.privBtns = root.querySelectorAll('[data-st-priv]');
    C.refs.palBtns = root.querySelectorAll('[data-st-pal]');
    S.composer = C;
    bindComposer(C);
    paint(root);
    return root;
  }

  function bindComposer(C) {
    C.refs.scrim.onclick = closeComposer;
    C.refs.close.onclick = closeComposer;
    Array.prototype.forEach.call(C.refs.modeBtns, function (b) {
      b.onclick = function () { setComposerMode(C, b.getAttribute('data-st-mode')); };
    });
    C.refs.pick.onclick = function () { try { C.refs.file.click(); } catch (e) {} };
    C.refs['pick-again'].onclick = function () { try { C.refs.file.click(); } catch (e) {} };
    C.refs['pick-video'].onclick = function () { try { C.refs.file.click(); } catch (e) {} };
    C.refs['pick-video-again'].onclick = function () { try { C.refs.file.click(); } catch (e) {} };
    C.refs.file.onchange = function () {
      var f = C.refs.file.files && C.refs.file.files[0];
      C.refs.file.value = '';
      if (f) handleComposerFile(C, f);
    };
    C.refs.text.oninput = function () {
      C.text = C.refs.text.value;
      C.refs['text-count'].textContent = faDigits(Math.min(TEXT_MAX, C.text.length)) + '/' + faDigits(TEXT_MAX);
      scheduleCardDraw(C);
    };
    C.refs.caption.oninput = function () { C.caption = C.refs.caption.value; };
    Array.prototype.forEach.call(C.refs.palBtns, function (b) {
      b.onclick = function () {
        C.palette = Number(b.getAttribute('data-st-pal')) || 0;
        updateSwatchState(C);
        drawTextCard(C);
      };
    });
    Array.prototype.forEach.call(C.refs.privBtns, function (b) {
      b.onclick = function () {
        var p = b.getAttribute('data-st-priv');
        C.privacy = p === 'everyone' || p === 'selected' ? p : 'contacts';
        updatePrivacyState(C);
        updatePublishButton(C);
        if (C.privacy === 'selected') loadAudienceContacts(C);
      };
    });
    C.refs.publish.onclick = publishComposer;
    // Basic focus trap while the modal is open.
    C.root.addEventListener('keydown', function (e) {
      if (!C.open || e.key !== 'Tab') return;
      var focusables = C.root.querySelectorAll('button:not([disabled]):not(.hidden), textarea:not(.hidden), input:not([type="file"]):not(.hidden), [tabindex="0"]');
      var list = Array.prototype.filter.call(focusables, function (n) { return n.offsetParent !== null || n === document.activeElement; });
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }

  function loadAudienceContacts(C) {
    if (!C || C.contactsLoading) return;
    if (Array.isArray(C.contacts)) { renderAudience(C); return; }
    var uname = myName();
    if (!uname) return;
    C.contactsLoading = true;
    C.contactsError = false;
    renderAudience(C);
    apiCall('/api/user/' + encodeURIComponent(uname) + '/contacts').then(function (res) {
      C.contactsLoading = false;
      if (!res.ok) throw new Error('contacts failed');
      C.contacts = Array.isArray(res.data) ? res.data.filter(function (x) { return x && x.username; }) : [];
      if (C.open) renderAudience(C);
    }).catch(function () {
      C.contactsLoading = false;
      C.contactsError = true;
      if (C.open) renderAudience(C);
    });
  }
  function updateAudienceCount(C) {
    if (!C || !C.refs['audience-count']) return;
    C.refs['audience-count'].textContent = C.audience.length ? faDigits(C.audience.length) + ' نفر انتخاب شده' : 'کسی انتخاب نشده';
  }
  function renderAudience(C) {
    if (!C || !C.refs['audience-list']) return;
    var list = C.refs['audience-list'];
    list.innerHTML = '';
    updateAudienceCount(C);
    if (C.contactsLoading) {
      var ld = el('div', 'vx-story-audience-empty', 'در حال بارگذاری مخاطبین…');
      list.appendChild(ld);
      return;
    }
    if (C.contactsError) {
      var er = el('div', 'vx-story-audience-empty', 'فهرست مخاطبین بارگذاری نشد.');
      var rt = el('button', 'vx-story-primary sm', 'تلاش دوباره');
      rt.type = 'button';
      rt.onclick = function () { C.contacts = null; C.contactsError = false; loadAudienceContacts(C); };
      list.appendChild(er); list.appendChild(rt);
      return;
    }
    var contacts = Array.isArray(C.contacts) ? C.contacts : [];
    if (!contacts.length) {
      list.appendChild(el('div', 'vx-story-audience-empty', 'هنوز مخاطبی نداری — از بخش مخاطبین اضافه کن یا «مخاطبین» یا «همه» را انتخاب کن.'));
      return;
    }
    contacts.forEach(function (u) {
      var on = C.audience.indexOf(u.username) >= 0;
      var b = el('button', 'vx-story-audience-item' + (on ? ' is-on' : ''));
      b.type = 'button';
      b.setAttribute('data-st-aud', u.username);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.appendChild(avatarNode(u, 'sm'));
      var meta = el('span', 'vx-story-audience-meta');
      meta.appendChild(el('b', '', u.displayName || u.username));
      meta.appendChild(el('small', '', '@' + u.username));
      b.appendChild(meta);
      var check = el('span', 'vx-story-audience-check');
      check.innerHTML = icon('check');
      b.appendChild(check);
      b.onclick = function () {
        var i = C.audience.indexOf(u.username);
        if (i >= 0) C.audience.splice(i, 1); else C.audience.push(u.username);
        var nowOn = C.audience.indexOf(u.username) >= 0;
        b.classList.toggle('is-on', nowOn);
        b.setAttribute('aria-pressed', nowOn ? 'true' : 'false');
        updateAudienceCount(C);
        updatePublishButton(C);
        haptic(5);
      };
      list.appendChild(b);
    });
    paint(list);
  }

  function openComposer(opts) {
    opts = opts || {};
    var u = me();
    if (!u) return;
    if (S.viewer && S.viewer.open) closeViewer();
    var C = S.composer || (ensureComposer(), S.composer);
    if (C.open) return;
    clearTimeout(C.drawRaf); C.drawRaf = 0;
    C.open = true; C.mode = opts.mode === 'photo' || opts.mode === 'video' ? opts.mode : 'text';
    C.palette = 0; C.file = null; C.fileKind = ''; C.privacy = 'contacts'; C.audience = []; C.submitting = false;
    C.text = String(opts.text || '').slice(0, TEXT_MAX);
    C.caption = String(opts.caption || '').slice(0, CAPTION_MAX);
    C.initialCaption = C.caption;
    C.lastFocus = document.activeElement;
    if (C.previewUrl) { try { URL.revokeObjectURL(C.previewUrl); } catch (e) {} C.previewUrl = ''; }
    C.refs.text.value = C.text;
    C.refs.caption.value = C.caption;
    C.refs.file.value = '';
    C.refs['photo-img'].removeAttribute('src');
    try { C.refs['video-prev'].pause(); C.refs['video-prev'].removeAttribute('src'); } catch (e) {}
    C.refs['text-count'].textContent = faDigits(C.text.length) + '/' + faDigits(TEXT_MAX);
    setComposerMode(C, C.mode);
    updateSwatchState(C);
    updatePrivacyState(C);
    updateAudienceCount(C);
    renderAudience(C);
    updatePublishButton(C);
    C.root.classList.remove('hidden');
    document.body.classList.add('vx-story-composer-open');
    if (C.mode === 'text') {
      try { document.fonts && document.fonts.ready && document.fonts.ready.then(function () { if (C.open) drawTextCard(C); }); } catch (e) {}
      requestAnimationFrame(function () { try { C.refs.text.focus(); } catch (e) {} });
    }
    if (opts.file) handleComposerFile(C, opts.file);
  }

  function closeComposer() {
    var C = S.composer;
    if (!C || !C.open) return;
    C.open = false;
    clearTimeout(C.drawRaf); C.drawRaf = 0;
    if (C.previewUrl) { try { URL.revokeObjectURL(C.previewUrl); } catch (e) {} C.previewUrl = ''; }
    try { C.refs['video-prev'].pause(); C.refs['video-prev'].removeAttribute('src'); } catch (e) {}
    C.file = null; C.fileKind = ''; C.submitting = false;
    C.root.classList.add('hidden');
    document.body.classList.remove('vx-story-composer-open');
    try { if (C.lastFocus && C.lastFocus.focus && document.contains(C.lastFocus)) C.lastFocus.focus({ preventScroll: true }); } catch (e) {}
  }

  function setComposerMode(C, mode) {
    C.mode = mode === 'photo' || mode === 'video' ? mode : 'text';
    Array.prototype.forEach.call(C.refs.modeBtns, function (b) {
      var on = b.getAttribute('data-st-mode') === C.mode;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.classList.toggle('is-on', on);
    });
    var isText = C.mode === 'text';
    var isPhoto = C.mode === 'photo';
    var isVideo = C.mode === 'video';
    C.refs.canvas.classList.toggle('hidden', !isText);
    C.refs['text-field'].classList.toggle('hidden', !isText);
    C.refs['caption-field'].classList.toggle('hidden', isText);
    var hasPhoto = isPhoto && C.fileKind === 'image' && !!C.file;
    var hasVideo = isVideo && C.fileKind === 'video' && !!C.file;
    C.refs['photo-empty'].classList.toggle('hidden', !isPhoto || hasPhoto);
    C.refs['photo-wrap'].classList.toggle('hidden', !hasPhoto);
    C.refs['video-empty'].classList.toggle('hidden', !isVideo || hasVideo);
    C.refs['video-wrap'].classList.toggle('hidden', !hasVideo);
    try { C.refs.file.setAttribute('accept', isVideo ? 'video/mp4,video/webm' : 'image/jpeg,image/png,image/webp,image/gif'); } catch (e) {}
    if (!hasVideo) { try { C.refs['video-prev'].pause(); } catch (e) {} }
    if (isText) drawTextCard(C);
    updatePublishButton(C);
  }

  function updateSwatchState(C) {
    Array.prototype.forEach.call(C.refs.palBtns, function (b) {
      var on = Number(b.getAttribute('data-st-pal')) === C.palette;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function updatePrivacyState(C) {
    Array.prototype.forEach.call(C.refs.privBtns, function (b) {
      var raw = b.getAttribute('data-st-priv');
      var val = raw === 'everyone' || raw === 'selected' ? raw : 'contacts';
      var on = val === C.privacy;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (C.refs['audience-box']) C.refs['audience-box'].classList.toggle('hidden', C.privacy !== 'selected');
    updateAudienceCount(C);
  }
  function updatePublishButton(C) {
    var b = C.refs.publish;
    if (!b) return;
    if (C.submitting) {
      b.disabled = true;
      b.innerHTML = icon('loader') + '<span>در حال انتشار…</span>';
      b.classList.add('is-busy');
    } else {
      var needAudience = C.privacy === 'selected' && !(C.audience && C.audience.length);
      b.disabled = needAudience;
      b.innerHTML = icon('send') + '<span>انتشار استوری</span>';
      b.classList.remove('is-busy');
    }
  }

  function handleComposerFile(C, file) {
    var allowedImage = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    var allowedVideo = ['video/mp4', 'video/webm'];
    if (!file) return;
    var isVideo = allowedVideo.indexOf(file.type) >= 0;
    if (!isVideo && allowedImage.indexOf(file.type) < 0) {
      say(C.mode === 'video' ? 'فقط ویدئوی MP4 یا WebM مجاز است' : 'فقط عکس JPG، PNG یا WebP مجاز است', 'error');
      return;
    }
    if (isVideo && file.size > MAX_VIDEO_FILE) { say('حجم ویدئو بیشتر از ۳۰ مگابایت است', 'error'); return; }
    if (!isVideo && file.size > MAX_FILE) { say('حجم عکس بیشتر از ۱۲ مگابایت است', 'error'); return; }
    if (C.previewUrl) { try { URL.revokeObjectURL(C.previewUrl); } catch (e) {} }
    C.file = file;
    C.fileKind = isVideo ? 'video' : 'image';
    try { C.previewUrl = URL.createObjectURL(file); } catch (e) { C.previewUrl = ''; }
    if (isVideo) {
      if (C.previewUrl) C.refs['video-prev'].src = C.previewUrl;
      setComposerMode(C, 'video');
    } else {
      if (C.previewUrl) C.refs['photo-img'].src = C.previewUrl;
      setComposerMode(C, 'photo');
    }
    try { C.refs.caption.focus(); } catch (e) {}
  }

  function scheduleCardDraw(C) {
    if (C.drawRaf) return;
    C.drawRaf = requestAnimationFrame(function () { C.drawRaf = 0; if (C && C.open) drawTextCard(C); });
  }

  function wrapCanvasLines(ctx, text, maxW) {
    var out = [];
    var paras = String(text || '').split(/\r?\n/);
    for (var p = 0; p < paras.length; p++) {
      var words = paras[p].trim().split(/\s+/).filter(Boolean);
      if (!words.length) { out.push(''); continue; }
      var line = '';
      for (var i = 0; i < words.length; i++) {
        var w = words[i];
        var test = line ? line + ' ' + w : w;
        if (ctx.measureText(test).width <= maxW) { line = test; continue; }
        if (line) out.push(line);
        // Very long single token: hard-break it.
        if (ctx.measureText(w).width > maxW) {
          var chunk = '';
          for (var c = 0; c < w.length; c++) {
            var t2 = chunk + w[c];
            if (ctx.measureText(t2).width > maxW && chunk) { out.push(chunk); chunk = w[c]; }
            else chunk = t2;
          }
          line = chunk;
        } else line = w;
      }
      if (line) out.push(line);
    }
    return out;
  }

  function drawTextCard(C) {
    var cv = C.refs.canvas;
    if (!cv || !cv.getContext) return;
    var ctx = cv.getContext('2d');
    var w = cv.width, h = cv.height;
    var pal = PALETTES[C.palette] || PALETTES[0];
    ctx.clearRect(0, 0, w, h);
    // Painted story card background (CSS gradients are intentionally not used;
    // the story itself is exported as an image).
    var g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, pal.a); g.addColorStop(0.55, pal.b); g.addColorStop(1, pal.c);
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.globalAlpha = 0.2; ctx.fillStyle = pal.ink;
    ctx.beginPath(); ctx.arc(w * 0.88, h * 0.12, w * 0.34, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.11;
    ctx.beginPath(); ctx.arc(w * 0.08, h * 0.84, w * 0.46, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.08;
    ctx.beginPath(); ctx.arc(w * 0.72, h * 0.72, w * 0.22, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 2;
    ctx.strokeRect(20, 20, w - 40, h - 40);
    ctx.restore();

    var raw = String(C.text || '').trim();
    var placeholder = !raw;
    var text = raw || 'چه چیزی در ذهن داری؟';
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.ink;
    var maxW = w - 104;
    var size = raw.length <= 34 ? 66 : raw.length <= 70 ? 54 : raw.length <= 120 ? 44 : 36;
    var lines = [];
    var lineH = 0;
    for (var guard = 0; guard < 12; guard++) {
      ctx.font = (placeholder ? '500 ' : '700 ') + size + 'px Vazirmatn, Tahoma, sans-serif';
      lines = wrapCanvasLines(ctx, text, maxW);
      lineH = size * 1.55;
      if (lines.length * lineH <= h * 0.62 || size <= 24) break;
      size -= 4;
    }
    ctx.globalAlpha = placeholder ? 0.62 : 1;
    var total = lines.length * lineH;
    var startY = h * 0.46 - total / 2 + lineH / 2;
    for (var i = 0; i < lines.length; i++) ctx.fillText(lines[i], w / 2, startY + i * lineH);
    ctx.globalAlpha = 1;

    // Author name + small wordmark at the bottom of the card.
    var u = me() || {};
    ctx.font = '600 26px Vazirmatn, Tahoma, sans-serif';
    ctx.globalAlpha = 0.86;
    ctx.fillStyle = pal.ink;
    var nm = String(u.displayName || u.username || '').trim();
    if (nm) ctx.fillText(nm, w / 2, h - 84);
    ctx.font = '500 20px Vazirmatn, Tahoma, sans-serif';
    ctx.globalAlpha = 0.55;
    ctx.fillText('VortexGram Stories', w / 2, h - 48);
    ctx.globalAlpha = 1;
  }

  function canvasFile(C) {
    drawTextCard(C);
    return new Promise(function (resolve, reject) {
      try {
        // PNG keeps the flat card gradients lossless and avoids JPEG scan-data
        // runs that the upload safety scanner can mistake for hidden text.
        C.refs.canvas.toBlob(function (blob) {
          if (!blob) { reject(new Error('ساخت تصویر استوری ناموفق بود')); return; }
          var name = 'story-' + Date.now() + '.png';
          try { resolve(new File([blob], name, { type: 'image/png' })); }
          catch (e) { blob.name = name; resolve(blob); }
        }, 'image/png');
      } catch (e) { reject(e); }
    });
  }

  function publishComposer() {
    var C = S.composer;
    if (!C || !C.open || C.submitting) return;
    var text = String(C.text || '').trim();
    var caption = String(C.caption || '').trim();
    if (C.mode === 'text' && !text) { say('متن استوری را بنویس', 'error'); try { C.refs.text.focus(); } catch (e) {} return; }
    if (C.mode === 'photo' && !(C.file && C.fileKind === 'image')) { say('اول یک عکس انتخاب کن', 'error'); return; }
    if (C.mode === 'video' && !(C.file && C.fileKind === 'video')) { say('اول یک ویدئوی کوتاه انتخاب کن', 'error'); return; }
    if ((C.mode === 'photo' || C.mode === 'video') && caption.length > CAPTION_MAX) { say('توضیح استوری بیش از حد طولانی است', 'error'); return; }
    if (C.privacy === 'selected' && !(C.audience && C.audience.length)) {
      say('حداقل یک مخاطب برای استوری انتخاب کن', 'error');
      try { C.refs['audience-box'].scrollIntoView({ block: 'nearest' }); } catch (e) {}
      return;
    }
    C.submitting = true;
    updatePublishButton(C);
    var fileP = C.mode === 'text' ? canvasFile(C) : Promise.resolve(C.file);
    var modeSnapshot = C.mode;
    var privacySnapshot = C.privacy;
    var audienceSnapshot = C.audience.slice();
    fileP.then(function (file) {
      return uploadFile(file);
    }).then(function (res) {
      if (!res.ok) throw new Error((res.data && res.data.error) || 'آپلود فایل ناموفق بود');
      var url = res.data && res.data.url;
      if (!url) throw new Error('نشانی فایل دریافت نشد');
      var body = {
        media: url,
        kind: modeSnapshot === 'video' ? 'video' : 'image',
        caption: modeSnapshot === 'text' ? '' : caption,
        privacy: privacySnapshot,
      };
      if (privacySnapshot === 'selected') body.audience = audienceSnapshot;
      return apiCall('/api/stories', { method: 'POST', body: body });
    }).then(function (res) {
      if (!res.ok) throw new Error((res.data && res.data.error) || 'انتشار استوری ناموفق بود');
      var sid = res.data && res.data.story && res.data.story.id;
      C.submitting = false;
      closeComposer();
      say('استوری منتشر شد', 'success');
      haptic(14);
      load({ after: function () { if (sid) openViewer(myName(), { storyId: sid }); } });
    }).catch(function (err) {
      C.submitting = false;
      updatePublishButton(C);
      say((err && err.message) || 'انتشار استوری ناموفق بود', 'error');
    });
  }

  /* Share a feed post into the story composer: images become the story photo,
     text-only posts prefill a text card. */
  function sharePost(post) {
    if (!post || !me()) return;
    var text = String(post.text || '').trim();
    var img = String(post.image || '');
    if (img) {
      openComposer({ mode: 'photo', caption: text.slice(0, CAPTION_MAX) });
      fetch(img, { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('دریافت تصویر پست ناموفق بود');
        return r.blob();
      }).then(function (blob) {
        if (!S.composer || !S.composer.open) return;
        var type = blob.type || 'image/jpeg';
        if (type.indexOf('image/') !== 0) throw new Error('تصویر پست نامعتبر است');
        var file;
        try { file = new File([blob], 'feed-story-' + Date.now() + '.jpg', { type: type }); }
        catch (e) { blob.name = 'feed-story.jpg'; file = blob; }
        handleComposerFile(S.composer, file);
      }).catch(function (err) {
        say((err && err.message) || 'تصویر پست دریافت نشد', 'error');
      });
      return;
    }
    openComposer({ mode: 'text', text: text.slice(0, TEXT_MAX) });
  }

  /* ───────────────────────────── live updates ───────────────────────────── */
  function onWS(d) {
    if (!d || !d.type) return;
    if (d.type === 'stories-changed') {
      if (!S.inited) return;
      scheduleRefresh(180);
      return;
    }
    if (d.type === 'story:view') {
      var hit = findStory(d.storyId);
      if (hit) hit.story.views = Math.max(Number(hit.story.views) || 0, Number(d.count) || 0);
      var V = S.viewer;
      if (V && V.open && V.currentId === d.storyId) {
        var pair = currentPair();
        if (pair) updateViewsText(pair.st);
        if (V.panelOpen) S.lastOwnRefresh = 0;
      }
      if (S.viewer && S.viewer.open && V.currentId === d.storyId) {
        var ownPair = currentPair();
        if (ownPair) updateViewsText(ownPair.st);
        if (V.panelOpen) buildViewersPanel(ownPair ? ownPair.st : {});
      }
      S.lastOwnRefresh = Date.now();
      scheduleRefresh(600);
      return;
    }
    if (d.type === 'story:react') {
      var h2 = findStory(d.storyId);
      if (h2) {
        h2.story.reactCounts = d.reactCounts || h2.story.reactCounts || {};
        var fromKey = (d.from && d.from.username) || '';
        var rows = Array.isArray(h2.story.reacts) ? h2.story.reacts : [];
        rows = rows.filter(function (r) { return !(fromKey && r && r.user && r.user.username === fromKey); });
        if (d.active && fromKey) rows.push({ user: d.from, emoji: d.emoji });
        h2.story.reacts = rows;
        if (d.active) {
          var fromName = (d.from && (d.from.displayName || d.from.username)) || 'کاربر';
          say(fromName + ' به استوری‌ات ' + d.emoji + ' واکنش داد', 'success');
          haptic(10);
        }
      }
      if (S.viewer && S.viewer.open && S.viewer.currentId === d.storyId) {
        var V2 = S.viewer;
        var p2 = currentPair();
        if (p2) {
          p2.st.reactCounts = d.reactCounts || p2.st.reactCounts || {};
          if (V2.panelOpen) buildViewersPanel(p2.st);
        }
      }
      return;
    }
  }

  /* ───────────────────────────── boot / public API ───────────────────────────── */
  function init() {
    if (!S.inited) {
      S.inited = true;
      S.viewer = null;
    }
    if (!me()) return;
    // On reconnect ("ready" repeats), keep showing cached groups and refresh in the background.
    load({ silentError: true });
  }

  function openFirst() {
    if (!me()) return;
    if (!S.loaded) { load({ after: openFirst }); return; }
    pruneEmptyGroups();
    var groups = S.groups.filter(function (g) { return g.stories && g.stories.length; });
    if (!groups.length) { say('هنوز استوری فعالی نیست — اولین نفر باش!', 'info'); openComposer(); return; }
    var pick = groups.filter(function (g) { return g.username !== myName() && (g.unviewed || 0) > 0; })[0]
      || groups.filter(function (g) { return g.username !== myName(); })[0]
      || groups[0];
    openViewer(pick.username);
  }

  function destroy() {
    try { if (S.viewer && S.viewer.open) closeViewer(); } catch (e) {}
    try { if (S.composer && S.composer.open) closeComposer(); } catch (e) {}
    clearTimeout(S.refreshTimer); S.refreshTimer = 0;
  }

  window.VXStories = {
    init: init,
    refresh: function () { return load({ silentError: true }); },
    renderRail: renderRail,
    decorateChatList: decorateChatList,
    openComposer: openComposer,
    sharePost: sharePost,
    openViewer: openViewer,
    openFirst: openFirst,
    close: function () { if (S.composer && S.composer.open) closeComposer(); if (S.viewer && S.viewer.open) closeViewer(); },
    onWS: onWS,
    destroy: destroy,
    debugState: function () {
      return {
        loaded: S.loaded, loading: S.loading, error: S.error,
        groups: S.groups.map(function (g) { return { username: g.username, count: g.stories.length, unviewed: g.unviewed || 0 }; }),
        viewer: S.viewer && S.viewer.open ? { gi: S.viewer.gi, si: S.viewer.si, id: S.viewer.currentId, paused: S.viewer.paused, panel: S.viewer.panelOpen } : null,
        composer: S.composer && S.composer.open ? { mode: S.composer.mode, privacy: S.composer.privacy, hasFile: !!S.composer.file, fileKind: S.composer.fileKind, audience: (S.composer.audience || []).slice() } : null,
      };
    },
  };
})();
