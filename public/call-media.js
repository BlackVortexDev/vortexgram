/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — Call Media (Stage 4): VIP music / synced video player inside
   the active voice-call overlay (#call-active).

   · Glass player with local playlist from /api/call-media (only the user's own
     uploads with a confirmed ownership/licence declaration).
   · Play / pause / previous / next / seek and a media volume slider routed
     through a dedicated GainNode — completely independent of the call audio.
   · Audience: همه (whole call) / افراد خاص (selected people) / فقط خودم (local).
   · Video sync "live style": the file owner broadcasts load/play/pause/seek
     over the call WebSocket (call:media), listeners follow with drift
     correction. Server-side VIP gate + ownership checks (PREMIUM_FOR_ALL or
     isPremium); non-VIP users see the lock notice.
   · User text is inserted with textContent only; media sources are server
     approved URLs. Cleaned up on close() / endCall().
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var API = '/api/call-media';
  var VOL_KEY = 'vx_call_media_volume';
  var KNOWN_LICENSES = { own: 'مالکیت خودم', licensed: 'دارای مجوز پخش' };

  var M = null; // active mount / player state

  /* ── tiny helpers ─────────────────────────────────────────────────────── */
  function $(id) { return document.getElementById(id); }
  function token() {
    try {
      var t = localStorage.getItem('ft_token');
      if (t) return t;
    } catch (e) {}
    try { if (typeof state !== 'undefined' && state && state.token) return state.token; } catch (e2) {}
    return '';
  }
  function ic(name) {
    return '<i data-lucide="' + String(name).replace(/[^a-z0-9-]/gi, '') + '" class="icon" aria-hidden="true"></i>';
  }
  function paintIcons(root) {
    try {
      if (typeof applyIcons === 'function' && root) { applyIcons(root); return; }
      if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();
    } catch (e) {}
  }
  function toastSafe(msg) {
    try { if (typeof toast === 'function') { toast(msg); return; } } catch (e) {}
    try { console.warn('[call-media]', msg); } catch (e2) {}
  }
  function apiJson(path, opts) {
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    var init = { method: opts.method || 'GET', headers: headers, cache: 'no-store' };
    if (opts.body instanceof FormData) {
      init.body = opts.body;
    } else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(path, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        return { ok: r.ok, status: r.status, data: d || {} };
      });
    });
  }
  function faNum(n) {
    var s = String(n == null ? 0 : n);
    var map = '۰۱۲۳۴۵۶۷۸۹';
    return s.replace(/[0-9]/g, function (d) { return map[Number(d)]; });
  }
  function fmtTime(sec) {
    sec = Math.max(0, Number(sec) || 0);
    var total = Math.floor(sec);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return faNum(m) + ':' + (s < 10 ? '۰' : '') + faNum(s);
  }
  function kindLabel(k) { return k === 'video' ? 'ویدیو' : 'صوتی'; }
  function licenseLabel(id) { return KNOWN_LICENSES[id] || 'دارای مجوز پخش'; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, Number(v) || 0)); }

  function ws() {
    try { if (typeof state !== 'undefined' && state && state.ws) return state.ws; } catch (e) {}
    return null;
  }
  function wsSend(payload) {
    var s = ws();
    if (!s || s.readyState !== 1) return false;
    try { s.send(JSON.stringify(payload)); return true; } catch (e) { return false; }
  }

  /* ── DOM scaffold ─────────────────────────────────────────────────────── */
  function template() {
    return '' +
      '<div class="vx-cm-head">' +
        '<div class="vx-cm-title-wrap">' +
          '<span class="vx-cm-title-icon" aria-hidden="true">' + ic('list-music') + '</span>' +
          '<span class="vx-cm-title">پلیر تماس</span>' +
          '<span class="vx-cm-vip" data-cm="vip-badge">VIP</span>' +
        '</div>' +
        '<div class="vx-cm-head-actions">' +
          '<button type="button" class="vx-cm-iconbtn" data-cm="toggle" aria-label="جمع کردن پلیر" aria-expanded="true">' + ic('chevron-down') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="vx-cm-body" data-cm="body">' +
        '<div class="vx-cm-state" data-cm="lib-status" role="status" aria-live="polite"></div>' +
        '<div class="vx-cm-locked hidden" data-cm="locked">' +
          '<span class="vx-cm-locked-ic" aria-hidden="true">' + ic('lock') + '</span>' +
          '<div>' +
            '<div class="vx-cm-locked-title">پخش رسانه در تماس ویژهٔ VIP است</div>' +
            '<div class="vx-cm-locked-sub">پخش موسیقی و ویدیوی همگام با تماس برای اعضای VIP فعال است.</div>' +
          '</div>' +
        '</div>' +
        '<div class="vx-cm-vip-body hidden" data-cm="vip-body">' +
          '<div class="vx-cm-stage" data-cm="stage">' +
            '<video class="vx-cm-media" data-cm="media" playsinline preload="metadata" aria-label="پخش‌کنندهٔ رسانه"></video>' +
            '<div class="vx-cm-cover" data-cm="cover" aria-hidden="true">' +
              '<span class="vx-cm-cover-ic" data-cm="cover-ic">' + ic('music') + '</span>' +
              '<span class="vx-cm-cover-title" data-cm="cover-title">فایلی انتخاب نشده</span>' +
            '</div>' +
            '<span class="vx-cm-live hidden" data-cm="live"><i class="vx-cm-live-dot" aria-hidden="true"></i>همگام</span>' +
          '</div>' +
          '<div class="vx-cm-now">' +
            '<div class="vx-cm-now-title" data-cm="now-title">فایلی انتخاب نشده</div>' +
            '<div class="vx-cm-now-sub" data-cm="now-sub">از پلی‌لیست یک فایل انتخاب کن</div>' +
          '</div>' +
          '<div class="vx-cm-seek-wrap">' +
            '<input type="range" class="vx-cm-range" data-cm="seek" min="0" max="100" step="0.1" value="0" aria-label="جای پخش" />' +
            '<div class="vx-cm-times" data-cm="times" data-cur="0" data-dur="0">' +
              '<span data-cm="cur">۰:۰۰</span><span data-cm="dur">۰:۰۰</span>' +
            '</div>' +
          '</div>' +
          '<div class="vx-cm-controls">' +
            '<button type="button" class="vx-cm-ctrl" data-cm="prev" aria-label="فایل قبلی">' + ic('skip-back') + '</button>' +
            '<button type="button" class="vx-cm-ctrl vx-cm-play" data-cm="play" aria-label="پخش" aria-pressed="false">' + ic('play') + '</button>' +
            '<button type="button" class="vx-cm-ctrl" data-cm="next" aria-label="فایل بعدی">' + ic('skip-forward') + '</button>' +
          '</div>' +
          '<div class="vx-cm-volume">' +
            '<span class="vx-cm-volume-ic" aria-hidden="true">' + ic('volume-2') + '</span>' +
            '<input type="range" class="vx-cm-range" data-cm="vol" min="0" max="100" step="1" value="80" aria-label="صدای رسانه (مستقل از صدای گفتگو)" />' +
            '<span class="vx-cm-vol-pct" data-cm="volpct">۸۰٪</span>' +
          '</div>' +
          '<div class="vx-cm-section vx-cm-aud-wrap">' +
            '<div class="vx-cm-label">مخاطب پخش</div>' +
            '<div class="vx-cm-seg" role="group" aria-label="مخاطب پخش">' +
              '<button type="button" class="vx-cm-seg-btn" data-cm-aud="all" aria-pressed="true">همه</button>' +
              '<button type="button" class="vx-cm-seg-btn" data-cm-aud="selected" aria-pressed="false">افراد خاص</button>' +
              '<button type="button" class="vx-cm-seg-btn" data-cm-aud="self" aria-pressed="false">فقط خودم</button>' +
            '</div>' +
            '<div class="vx-cm-people hidden" data-cm="people">' +
              '<div class="vx-cm-people-label">انتخاب افراد برای شنیدن:</div>' +
              '<div class="vx-cm-people-list" data-cm="people-list"></div>' +
            '</div>' +
          '</div>' +
          '<div class="vx-cm-section vx-cm-pl-section">' +
            '<div class="vx-cm-pl-head">' +
              '<div class="vx-cm-label">پلی‌لیست من <span class="vx-cm-count" data-cm="count">۰</span></div>' +
              '<button type="button" class="vx-cm-chip" data-cm="upload-open" aria-expanded="false">' + ic('upload') + '<span>افزودن فایل</span></button>' +
            '</div>' +
            '<div class="vx-cm-upload hidden" data-cm="upload-form-wrap">' +
              '<form class="vx-cm-upload-form" data-cm="upload-form" novalidate>' +
                '<div class="vx-cm-upload-title">' + ic('upload') + '<span>افزودن فایل به پلی‌لیست</span></div>' +
                '<div class="vx-cm-warning" data-cm="copyright-warning">' + ic('alert-triangle') +
                  '<span>هشدار کپی‌رایت و مالکیت: فقط فایل‌هایی را آپلود کن که خودت ساخته‌ای یا مجوز قانونی پخش آن‌ها را داری. مسئولیت هرگونه نقض کپی‌رایت بر عهدهٔ بارگذارنده است.</span>' +
                '</div>' +
                '<input type="file" class="vx-cm-file" data-cm="file" accept="audio/*,video/*" aria-label="انتخاب فایل صوتی یا ویدیویی" />' +
                '<input type="text" class="vx-cm-input" data-cm="title" maxlength="80" placeholder="عنوان (اختیاری)" aria-label="عنوان فایل" autocomplete="off" />' +
                '<select class="vx-cm-select" data-cm="license" aria-label="مبنای مجوز پخش">' +
                  '<option value="own">مالکیت خودم</option>' +
                  '<option value="licensed">دارای مجوز پخش</option>' +
                '</select>' +
                '<label class="vx-cm-confirm">' +
                  '<input type="checkbox" data-cm="license-confirm" />' +
                  '<span>تأیید می‌کنم مالکیت فایل یا مجوز پخش آن را دارم.</span>' +
                '</label>' +
                '<div class="vx-cm-upload-row">' +
                  '<button type="submit" class="vx-cm-upload-submit" data-cm="upload-submit" disabled>' + ic('check') + '<span>آپلود و افزودن</span></button>' +
                  '<span class="vx-cm-upload-status" data-cm="upload-status" role="status" aria-live="polite"></span>' +
                '</div>' +
              '</form>' +
            '</div>' +
            '<div class="vx-cm-playlist" data-cm="playlist" role="list" aria-label="پلی‌لیست"></div>' +
            '<div class="vx-cm-empty hidden" data-cm="empty">' + ic('headphones') + '<span>هنوز فایلی نداری. یک فایل صوتی یا ویدیویی اضافه کن.</span></div>' +
          '</div>' +
          '<div class="vx-cm-note">' + ic('alert-triangle') + '<span>فقط فایل‌های آپلودی خودت یا محتوای دارای مجوز پخش قابل پخش است.</span></div>' +
        '</div>' +
      '</div>';
  }

  function mount() {
    var card = document.querySelector('#call-active .call-card');
    if (!card) return false;
    var el = document.createElement('section');
    el.id = 'vx-call-media';
    el.className = 'vx-cm';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'پلیر موسیقی و ویدیوی تماس');
    el.dataset.vip = 'pending';
    el.innerHTML = template();
    card.appendChild(el);
    M.root = el;
    M.refs = collectRefs(el);
    bindEvents(el);
    paintIcons(el);
    return true;
  }

  function collectRefs(root) {
    var r = {};
    root.querySelectorAll('[data-cm]').forEach(function (n) { r[n.getAttribute('data-cm')] = n; });
    root.querySelectorAll('[data-cm-aud]').forEach(function (n) { r['aud_' + n.getAttribute('data-cm-aud')] = n; });
    return r;
  }

  /* ── state helpers ────────────────────────────────────────────────────── */
  function rememberVolume() {
    try { localStorage.setItem(VOL_KEY, String(M.volume)); } catch (e) {}
  }
  function savedVolume() {
    try {
      var raw = localStorage.getItem(VOL_KEY);
      if (raw !== null && raw !== '') {
        var v = Number(raw);
        if (Number.isFinite(v) && v >= 0 && v <= 100) return v;
      }
    } catch (e) {}
    return 80;
  }
  function audiencePayload() {
    if (!M) return null;
    if (M.audience === 'selected') {
      var picked = selectedPeople();
      if (!picked.length) return null;
      return { audience: 'selected', audienceUsers: picked };
    }
    return { audience: M.audience === 'self' ? 'self' : 'all', audienceUsers: [] };
  }
  function selectedPeople() {
    if (!M) return [];
    var out = [];
    var boxes = M.root ? M.root.querySelectorAll('[data-cm-person]') : [];
    boxes.forEach(function (b) {
      if (b.checked) out.push(b.getAttribute('data-cm-person'));
    });
    if (!boxes.length && M.selected && M.selected.length) return M.selected.slice();
    return out;
  }
  function logState(extra) {
    try { window.VXLog && window.VXLog('debug', 'call-media', extra || 'state'); } catch (e) {}
  }

  /* ── library load + initial state ─────────────────────────────────────── */
  function loadLibrary(initial) {
    if (!M) return Promise.resolve();
    var mine = M;
    setLibStatus('در حال بارگذاری کتابخانه…');
    return Promise.all([
      apiJson(API),
      apiJson(API + '/state?room=' + encodeURIComponent(M.room) + '&_=' + Date.now())
    ]).then(function (res) {
      if (!M || M !== mine) return;
      var lib = res[0], stRes = res[1];
      if (!lib.ok) {
        setLibStatus((lib.data && lib.data.error) || 'کتابخانه در دسترس نیست');
        if (lib.status === 403) applyVip(false);
        return;
      }
      M.vip = !!lib.data.vip;
      M.items = Array.isArray(lib.data.items) ? lib.data.items : [];
      M.maxMB = Number(lib.data.maxMB) || 30;
      M.maxItems = Number(lib.data.maxItems) || 60;
      if (stRes.ok && stRes.data) {
        if (Array.isArray(stRes.data.participants)) M.participants = stRes.data.participants.slice();
        if (stRes.data.vip === false) M.vip = false;
      }
      if (M.vip && M.participants.length === 0 && M.peer && M.peer !== M.me) {
        M.participants = [{ username: M.peer, displayName: M.peer }];
      }
      applyVip(M.vip);
      var srvState = stRes.ok && stRes.data && stRes.data.state ? stRes.data.state : null;
      if (srvState && srvState.item) {
        if (srvState.by !== M.me) applyRemoteState(srvState, true);
        else restoreOwnState(srvState);
      }
      setLibStatus('');
      renderAll();
      if (initial) logState('opened');
    }).catch(function () {
      if (M !== mine) return;
      setLibStatus('آفلاین یا خطای شبکه — اتصال را بررسی کن');
    });
  }

  function setLibStatus(text) {
    if (!M || !M.refs || !M.refs['lib-status']) return;
    var n = M.refs['lib-status'];
    n.textContent = text || '';
    n.classList.toggle('hidden', !text);
  }

  function applyVip(vip) {
    if (!M) return;
    M.vip = !!vip;
    M.root.dataset.vip = vip ? 'true' : 'false';
    M.refs['vip-body'].classList.toggle('hidden', !vip);
    M.refs['locked'].classList.toggle('hidden', !!vip);
    if (M.refs['vip-badge']) M.refs['vip-badge'].textContent = vip ? 'VIP' : 'VIP 🔒';
  }

  /* ── remote state / own restored state ────────────────────────────────── */
  function effPosition(st, now) {
    if (!st) return 0;
    var t = now || Date.now();
    var base = Number(st.position) || 0;
    if (!st.playing) return Math.max(0, base);
    var at = Number(st.at) || Number(st.updatedAt) || t;
    return Math.max(0, base + Math.max(0, (t - at) / 1000));
  }

  function restoreOwnState(st) {
    if (!M || !st || !st.item) return;
    M.current = { item: st.item, remote: false, by: M.me };
    M.remote = null;
    M.shared = true;
    M.sharedItemId = st.itemId;
    M.logicalPlaying = !!st.playing;
    M.audience = st.audience || 'all';
    M.selected = Array.isArray(st.audienceUsers) ? st.audienceUsers.slice() : [];
    loadMediaForCurrent(false, effPosition(st));
    updateUI();
  }

  function applyRemoteState(st, initial) {
    if (!M || !st || !st.item) return;
    var same = M.current && M.current.item && M.current.item.id === st.item.id && M.current.remote && M.current.by === st.by;
    M.remote = st;
    M.current = { item: st.item, remote: true, by: st.by };
    M.logicalPlaying = !!st.playing;
    M.autoplayBlocked = false;
    if (st.playing) M.localPausedRemote = false;
    var pos = effPosition(st);
    if (!same) {
      loadMediaForCurrent(false, pos);
    } else {
      syncMediaToState(st, true);
    }
    updateUI();
    if (st.playing) {
      // Apply after metadata may have loaded; safe even while loading.
      syncMediaToState(st, false);
    }
    if (initial) logState('remote-state');
  }

  function syncMediaToState(st, forceSeek) {
    if (!M || !M.refs || !M.refs.media) return;
    var media = M.refs.media;
    var target = effPosition(st);
    var s = M.remote || st;
    if (!s.playing) {
      try { media.pause(); } catch (e) {}
      if (media.readyState >= 1) {
        var cur = Number(media.currentTime) || 0;
        if (forceSeek || Math.abs(cur - target) > 0.8) { try { media.currentTime = target; } catch (e2) {} }
      } else {
        M.pendingSeek = target;
      }
      updateUI();
      return;
    }
    ensureAudioGraph();
    function start() {
      if (!M || !M.remote) return;
      var target2 = effPosition(s);
      if (media.readyState >= 1) {
        var cur = Number(media.currentTime) || 0;
        if (forceSeek || Math.abs(cur - target2) > 1.2) {
          try { media.currentTime = target2; } catch (e) {}
        }
      } else {
        M.pendingSeek = target2;
      }
      var p = media.play();
      if (p && typeof p.catch === 'function') {
        p.catch(function () {
          if (!M) return;
          M.autoplayBlocked = true;
          updateHint();
        });
      }
    }
    if (media.readyState >= 2) start();
    else {
      M.pendingSeek = target;
      var onReady = function () {
        media.removeEventListener('canplay', onReady);
        media.removeEventListener('loadedmetadata', onReady);
        if (M && M.remote === s) start();
      };
      media.addEventListener('canplay', onReady);
      media.addEventListener('loadedmetadata', onReady);
      // If metadata is already there but canplay lags, start once metadata arrives.
      if (media.readyState >= 1) start();
    }
  }

  function stopRemote() {
    if (!M) return;
    M.remote = null;
    M.logicalPlaying = false;
    M.current = null;
    M.autoplayBlocked = false;
    pauseAndResetMedia();
    updateUI();
    renderPlaylist();
  }

  function pauseAndResetMedia() {
    if (!M || !M.refs || !M.refs.media) return;
    var media = M.refs.media;
    try { media.pause(); } catch (e) {}
    try { media.removeAttribute('src'); media.dataset.src = ''; media.load(); } catch (e2) {}
    M.pendingSeek = 0;
    M.mediaReady = false;
  }

  /* ── media loading / audio graph ──────────────────────────────────────── */
  function loadMediaForCurrent(autoplay, position) {
    if (!M || !M.current || !M.current.item) return;
    var media = M.refs.media;
    var item = M.current.item;
    var src = String(item.url || '');
    M.currentKind = item.kind;
    if (media.dataset.src !== src) {
      media.dataset.src = src;
      media.pause();
      media.src = src;
      M.mediaReady = false;
      M.pendingSeek = Math.max(0, Number(position) || 0);
      try { media.load(); } catch (e) {}
    } else if (position !== undefined && position !== null) {
      M.pendingSeek = Math.max(0, Number(position) || 0);
    }
    if (media.readyState >= 1) applyPendingSeek();
    updateUI();
    if (autoplay) {
      ensureAudioGraph();
      var tpos = (position !== undefined && position !== null) ? Number(position) : media.currentTime;
      if (media.readyState >= 1) { try { media.currentTime = Math.max(0, tpos || 0); } catch (e3) {} }
      var p = media.play();
      if (p && typeof p.catch === 'function') {
        p.catch(function () {
          if (!M) return;
          M.autoplayBlocked = true;
          updateHint();
        });
      }
    }
  }

  function applyPendingSeek() {
    if (!M || !M.refs || !M.refs.media) return;
    var media = M.refs.media;
    if (media.readyState < 1) return;
    var pos = Math.max(0, Number(M.pendingSeek) || 0);
    var dur = Number(media.duration);
    if (Number.isFinite(dur) && dur > 0) pos = Math.min(pos, Math.max(0, dur - 0.05));
    try { media.currentTime = pos; } catch (e) {}
    M.pendingSeek = 0;
  }

  function ensureAudioGraph() {
    if (!M || !M.refs || !M.refs.media) return;
    var media = M.refs.media;
    try {
      if (!M.audioCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) throw new Error('no AudioContext');
        var ctx = new AC();
        var gain = ctx.createGain();
        var source = ctx.createMediaElementSource(media);
        source.connect(gain);
        gain.connect(ctx.destination);
        M.audioCtx = ctx;
        M.gain = gain;
        M.source = source;
        M.hasGraph = true;
      }
      if (M.audioCtx.state === 'suspended') {
        var p = M.audioCtx.resume();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) {
      M.hasGraph = false;
    }
    applyVolume();
  }

  function applyVolume() {
    if (!M) return;
    var v = clamp(M.volume, 0, 100);
    var media = M.refs && M.refs.media;
    try {
      if (M.gain && M.hasGraph) {
        M.gain.gain.value = v / 100;
        if (media) media.volume = 1;
      } else if (media) {
        media.volume = v / 100;
      }
    } catch (e) {}
    M.root.dataset.volume = String(Math.round(v));
  }

  /* ── broadcasts ───────────────────────────────────────────────────────── */
  function sendAction(action, extra) {
    if (!M || !M.current || M.current.remote) return false;
    if (action !== 'stop' && action !== 'audience' && M.audience === 'self') return false;
    var aud = audiencePayload();
    if (!aud) {
      if (M.audience === 'selected') toastSafe('برای پخش به افراد خاص، حداقل یک نفر را انتخاب کن');
      return false;
    }
    var payload = Object.assign({ type: 'call:media', room: M.room, action: action }, aud, extra || {});
    var ok = wsSend(payload);
    if (!ok && action !== 'stop') {
      M.pendingWs = true;
      updateHint();
    }
    return ok;
  }

  function broadcastAudience() {
    if (!M || !M.current || M.current.remote) return;
    var aud = audiencePayload();
    if (!aud) return;
    wsSend({ type: 'call:media', room: M.room, action: 'audience', audience: aud.audience, audienceUsers: aud.audienceUsers });
  }

  /* Push the current audience choice to the server. When the server has no
     live state for this item (e.g. after playing locally in "self" mode) a
     full load frame is sent with the real position/playing flag so listeners
     join in sync. */
  function pushAudienceChange(forceLoad) {
    if (!M || !M.current || M.current.remote) return;
    var item = M.current.item;
    var aud = audiencePayload();
    if (!aud) { updateHint(); return; }
    if (M.audience === 'self') {
      if (M.shared) wsSend({ type: 'call:media', room: M.room, action: 'audience', audience: 'self', audienceUsers: [] });
      updateHint();
      return;
    }
    var needLoad = !!forceLoad || !M.shared || M.sharedItemId !== item.id;
    if (needLoad) {
      var media = M.refs.media;
      var pos = (media && media.readyState >= 1) ? Math.max(0, Number(media.currentTime) || 0) : 0;
      var ok = sendAction('load', { itemId: item.id, playing: !!M.logicalPlaying, position: pos });
      if (ok) { M.shared = true; M.sharedItemId = item.id; }
    } else {
      broadcastAudience();
    }
    updateHint();
  }

  /* ── user actions ─────────────────────────────────────────────────────── */
  function pickItem(id) {
    if (!M) return;
    var it = M.items.find(function (x) { return x && x.id === id; });
    if (!it) return;
    var wasPlaying = M.logicalPlaying;
    // Leaving remote mode or switching own file.
    if (M.current && M.current.remote) M.remote = null;
    M.current = { item: it, remote: false, by: M.me };
    M.shared = false;
    M.sharedItemId = null;
    M.logicalPlaying = false;
    M.autoplayBlocked = false;
    loadMediaForCurrent(false, 0);
    updateUI();
    renderPlaylist();
    return { item: it, wasPlaying: wasPlaying };
  }

  function playOwnCurrent(position) {
    if (!M || !M.current || M.current.remote) return;
    var item = M.current.item;
    var aud = audiencePayload();
    if (!aud) {
      toastSafe('برای پخش به افراد خاص، حداقل یک نفر را انتخاب کن');
      return;
    }
    var pos = position !== undefined && position !== null ? Math.max(0, Number(position) || 0) : 0;
    ensureAudioGraph();
    M.logicalPlaying = true;
    M.autoplayBlocked = false;
    loadMediaForCurrent(true, pos);
    // First play or item change: send load with playing=true.
    if (M.audience !== 'self') {
      if (!M.shared || M.sharedItemId !== item.id) {
        var ok = sendAction('load', { itemId: item.id, playing: true, position: pos });
        if (ok) { M.shared = true; M.sharedItemId = item.id; }
      } else {
        sendAction('play', { position: pos });
      }
    } else if (M.shared) {
      // previously shared, now local-only
      wsSend({ type: 'call:media', room: M.room, action: 'stop' });
      M.shared = false; M.sharedItemId = null;
    }
    updateUI();
  }

  function pauseOwnCurrent() {
    if (!M || !M.current || M.current.remote) return;
    var media = M.refs.media;
    M.logicalPlaying = false;
    var pos = Number(media.currentTime) || 0;
    try { media.pause(); } catch (e) {}
    if (M.shared && M.audience !== 'self') sendAction('pause', { position: pos });
    updateUI();
  }

  function togglePlay() {
    if (!M || !M.vip) return;
    if (M.current && M.current.remote) {
      // Listener toggles only local playback; next user gesture unlocks autoplay.
      var media = M.refs.media;
      var st = M.remote;
      if (!st) return;
      if (media.paused) {
        var target = effPosition(st);
        ensureAudioGraph();
        if (media.readyState >= 1) { try { media.currentTime = target; } catch (e) {} }
        M.autoplayBlocked = false;
        M.localPausedRemote = false;
        if (st.playing) M.logicalPlaying = true;
        var p = media.play();
        if (p && p.catch) p.catch(function () { if (M) { M.autoplayBlocked = true; updateHint(); } });
      } else {
        try { media.pause(); } catch (e2) {}
        M.localPausedRemote = true;
      }
      updateUI();
      return;
    }
    if (!M.current || !M.current.item) {
      if (!M.items.length) { toastSafe('اول یک فایل صوتی یا ویدیویی اضافه کن'); return; }
      pickItem(M.items[0].id);
    }
    if (M.logicalPlaying) pauseOwnCurrent();
    else playOwnCurrent(M.refs.media.readyState >= 1 ? M.refs.media.currentTime : 0);
  }

  function step(dir) {
    if (!M || !M.vip) return;
    if (!M.items.length) { toastSafe('پلی‌لیست خالی است'); return; }
    var curId = M.current && !M.current.remote && M.current.item ? M.current.item.id : null;
    var idx = M.items.findIndex(function (x) { return x.id === curId; });
    if (idx < 0) idx = dir > 0 ? -1 : 0;
    var nextIdx = (idx + dir + M.items.length) % M.items.length;
    var wasPlaying = M.logicalPlaying || (M.current && M.current.remote);
    if (M.current && M.current.remote) {
      // Take over with own playlist item; remote listener state stops locally.
      M.remote = null;
      if (M.shared) { /* nothing */ }
    }
    pickItem(M.items[nextIdx].id);
    if (wasPlaying) playOwnCurrent(0);
  }

  function onSeekCommit(val) {
    if (!M) return;
    var media = M.refs.media;
    var pos = clamp(val, 0, Number(media.duration) || 100);
    if (M.current && M.current.remote) {
      // Listener seek is local only.
      try { media.currentTime = pos; } catch (e) {}
      if (M.remote && M.remote.playing) { M.autoplayBlocked = false; var p = media.play(); if (p && p.catch) p.catch(function () {}); }
      return;
    }
    try { media.currentTime = pos; } catch (e2) {}
    if (M.current && M.current.item && M.shared && M.audience !== 'self') {
      sendAction('seek', { position: pos });
    }
    updateProgress();
  }

  function setVolume(v) {
    if (!M) return;
    M.volume = clamp(v, 0, 100);
    applyVolume();
    rememberVolume();
    if (M.refs.vol) M.refs.vol.value = String(Math.round(M.volume));
    if (M.refs.volpct) M.refs.volpct.textContent = faNum(Math.round(M.volume)) + '٪';
    if (M.refs.vol) M.refs.vol.setAttribute('aria-valuetext', faNum(Math.round(M.volume)) + ' درصد');
  }

  function setAudience(aud) {
    if (!M) return;
    if (aud !== 'all' && aud !== 'selected' && aud !== 'self') return;
    var prev = M.audience;
    M.audience = aud;
    renderAudience();
    updateDataset();
    if (M.current && !M.current.remote) {
      if (aud === 'selected' && selectedPeople().length === 0) {
        updateHint();
        return;
      }
      pushAudienceChange(prev === 'self' && aud !== 'self');
    } else {
      updateHint();
    }
  }

  function deleteItem(id) {
    if (!M) return;
    apiJson(API + '/' + encodeURIComponent(id), { method: 'DELETE' }).then(function (r) {
      if (!M) return;
      if (!r.ok) { toastSafe((r.data && r.data.error) || 'حذف فایل ناموفق بود'); return; }
      M.items = M.items.filter(function (x) { return x.id !== id; });
      if (M.current && M.current.item && M.current.item.id === id) {
        if (M.current.remote) M.remote = null;
        M.current = null;
        M.logicalPlaying = false;
        M.shared = false;
        M.sharedItemId = null;
        pauseAndResetMedia();
      }
      renderAll();
      toastSafe('فایل حذف شد');
    }).catch(function () { toastSafe('خطای شبکه در حذف فایل'); });
  }

  /* ── upload form ──────────────────────────────────────────────────────── */
  function toggleUploadForm(force) {
    if (!M || !M.refs['upload-form-wrap']) return;
    var w = M.refs['upload-form-wrap'];
    var show = force !== undefined ? !!force : w.classList.contains('hidden');
    w.classList.toggle('hidden', !show);
    if (M.refs['upload-open']) M.refs['upload-open'].setAttribute('aria-expanded', show ? 'true' : 'false');
  }
  function updateUploadButton() {
    if (!M) return;
    var file = M.refs.file && M.refs.file.files && M.refs.file.files[0];
    var confirm = M.refs['license-confirm'] && M.refs['license-confirm'].checked;
    if (M.refs['upload-submit']) M.refs['upload-submit'].disabled = !(file && confirm && !M.uploadBusy);
  }
  function setUploadStatus(text, isError) {
    if (!M || !M.refs['upload-status']) return;
    M.refs['upload-status'].textContent = text || '';
    M.refs['upload-status'].classList.toggle('is-error', !!isError);
  }
  function submitUpload(ev) {
    if (ev) ev.preventDefault();
    if (!M || M.uploadBusy) return;
    var file = M.refs.file && M.refs.file.files && M.refs.file.files[0];
    var confirm = M.refs['license-confirm'] && M.refs['license-confirm'].checked;
    if (!file) { setUploadStatus('اول یک فایل انتخاب کن', true); return; }
    if (!confirm) { setUploadStatus('تأیید مالکیت/مجوز پخش الزامی است', true); return; }
    var t = String(file.type || '');
    if (!/^(audio|video)\//.test(t)) { setUploadStatus('فقط فایل صوتی یا ویدیویی مجاز است', true); return; }
    var maxBytes = (Number(M.maxMB) || 30) * 1024 * 1024;
    if (file.size > maxBytes) { setUploadStatus('حجم فایل بیشتر از حد مجاز است (حداکثر ' + faNum(M.maxMB || 30) + ' مگابایت)', true); return; }
    var fd = new FormData();
    fd.append('file', file, file.name || 'media');
    fd.append('title', String((M.refs.title && M.refs.title.value) || '').trim());
    fd.append('license', String((M.refs.license && M.refs.license.value) || 'own'));
    fd.append('licenseConfirm', '1');
    M.uploadBusy = true;
    updateUploadButton();
    setUploadStatus('در حال آپلود…');
    apiJson(API, { method: 'POST', body: fd }).then(function (r) {
      if (!M) return;
      M.uploadBusy = false;
      if (!r.ok) {
        setUploadStatus((r.data && r.data.error) || 'آپلود ناموفق بود', true);
        updateUploadButton();
        return;
      }
      var item = r.data && r.data.item;
      if (item) M.items.unshift(item);
      setUploadStatus('');
      try {
        M.refs['upload-form'].reset();
      } catch (e) {}
      updateUploadButton();
      toggleUploadForm(false);
      renderAll();
      toastSafe('فایل به پلی‌لیست اضافه شد');
    }).catch(function () {
      if (!M) return;
      M.uploadBusy = false;
      setUploadStatus('خطای شبکه در آپلود', true);
      updateUploadButton();
    });
  }

  /* ── rendering ────────────────────────────────────────────────────────── */
  function updateDataset() {
    if (!M || !M.root) return;
    var r = M.root;
    r.dataset.audience = M.audience || 'all';
    r.dataset.playing = M.logicalPlaying ? 'true' : 'false';
    r.dataset.remote = (M.current && M.current.remote) ? 'true' : 'false';
    if (M.current && M.current.item) {
      r.dataset.currentId = M.current.item.id;
      r.dataset.currentTitle = M.current.item.title || 'رسانه';
      r.dataset.kind = M.current.item.kind || 'audio';
      r.dataset.by = M.current.by || '';
    } else {
      delete r.dataset.currentId;
      delete r.dataset.currentTitle;
      r.dataset.kind = '';
      delete r.dataset.by;
    }
    r.dataset.volume = String(Math.round(M.volume));
    if (M.refs.media) r.dataset.mediaPaused = M.refs.media.paused ? 'true' : 'false';
  }

  function renderAll() {
    if (!M || !M.root) return;
    renderNow();
    renderAudience();
    renderPlaylist();
    renderControls();
    updateDataset();
    if (M.refs.media) updateProgress();
    paintIcons(M.root);
  }

  function renderNow() {
    if (!M) return;
    var cur = M.current && M.current.item ? M.current.item : null;
    var r = M.refs;
    var kind = cur ? cur.kind : '';
    M.root.dataset.kind = kind || '';
    M.root.classList.toggle('is-video', kind === 'video');
    M.root.classList.toggle('is-audio', !cur || kind !== 'video');
    if (r['cover-title']) r['cover-title'].textContent = cur ? (cur.title || 'رسانه') : 'فایلی انتخاب نشده';
    if (r['cover-ic']) {
      var iconName = kind === 'video' ? 'film' : 'music';
      var holder = document.createElement('span');
      holder.innerHTML = ic(iconName);
      r['cover-ic'].innerHTML = '';
      if (holder.firstChild) r['cover-ic'].appendChild(holder.firstChild);
      paintIcons(r['cover-ic']);
    }
    if (r['now-title']) r['now-title'].textContent = cur ? (cur.title || 'رسانه') : 'فایلی انتخاب نشده';
    if (r['live']) {
      var showLive = !!(M.current && M.current.remote && kind === 'video');
      r['live'].classList.toggle('hidden', !showLive);
    }
    updateHint();
  }

  function updateHint() {
    if (!M || !M.refs || !M.refs['now-sub']) return;
    var cur = M.current;
    var sub = '';
    if (!cur || !cur.item) {
      sub = 'از پلی‌لیست یک فایل انتخاب کن';
    } else if (cur.remote) {
      sub = 'پخش همگام از طرف ' + (cur.by || 'مخاطب');
      if (M.current.item.kind === 'video') sub += ' · ویدیوی همگام';
      if (M.autoplayBlocked) sub += ' · برای پخش ضربه بزنید';
    } else {
      sub = kindLabel(cur.item.kind) + ' · ' + licenseLabel(cur.item.license);
      if (M.audience === 'self') sub += ' · فقط خودت';
      else if (M.audience === 'selected') {
        var n = selectedPeople().length;
        sub += n ? (' · ' + faNum(n) + ' نفر') : ' · فردی انتخاب نشده';
      }
      if (M.autoplayBlocked) sub += ' · برای پخش ضربه بزنید';
    }
    if (M.pendingWs) sub += ' · اتصال برقرار نیست';
    M.refs['now-sub'].textContent = sub;
  }

  function renderControls() {
    if (!M) return;
    var btn = M.refs.play;
    if (!btn) return;
    var playing = !!M.logicalPlaying;
    btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    btn.setAttribute('aria-label', playing ? 'توقف' : 'پخش');
    btn.classList.toggle('is-playing', playing);
    var icon = playing ? 'pause' : 'play';
    var holder = document.createElement('span');
    holder.innerHTML = ic(icon);
    btn.innerHTML = '';
    if (holder.firstChild) btn.appendChild(holder.firstChild);
    paintIcons(btn);
    if (M.refs.prev) M.refs.prev.disabled = !M.vip || !M.items.length;
    if (M.refs.next) M.refs.next.disabled = !M.vip || !M.items.length;
  }

  function renderAudience() {
    if (!M) return;
    ['all', 'selected', 'self'].forEach(function (k) {
      var b = M.refs['aud_' + k];
      if (b) {
        var on = M.audience === k;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.classList.toggle('is-active', on);
      }
    });
    if (M.refs.people) M.refs.people.classList.toggle('hidden', M.audience !== 'selected');
    renderPeople();
  }

  function renderPeople() {
    if (!M || !M.refs['people-list']) return;
    var host = M.refs['people-list'];
    host.innerHTML = '';
    var list = M.participants && M.participants.length ? M.participants : [];
    if (!list.length && M.peer && M.peer !== M.me) list = [{ username: M.peer, displayName: M.peer }];
    if (!list.length) {
      var none = document.createElement('div');
      none.className = 'vx-cm-people-empty';
      none.textContent = 'مخاطب دیگری در این تماس نیست.';
      host.appendChild(none);
      return;
    }
    list.forEach(function (p) {
      var uname = String(p.username || '');
      if (!uname || uname === M.me) return;
      var lab = document.createElement('label');
      lab.className = 'vx-cm-person';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-cm-person', uname);
      cb.checked = (M.selected || []).indexOf(uname) >= 0;
      cb.addEventListener('change', function () {
        if (!M) return;
        var picked = selectedPeople();
        M.selected = picked;
        updateHint();
        if (M.audience === 'selected' && M.current && !M.current.remote) {
          if (picked.length) pushAudienceChange(false);
        }
      });
      var av = document.createElement('span');
      av.className = 'vx-cm-person-av';
      av.textContent = String(p.displayName || uname).slice(0, 1).toUpperCase();
      var nm = document.createElement('span');
      nm.className = 'vx-cm-person-name';
      nm.textContent = p.displayName || uname;
      lab.appendChild(cb);
      lab.appendChild(av);
      lab.appendChild(nm);
      host.appendChild(lab);
    });
  }

  function renderPlaylist() {
    if (!M || !M.refs || !M.refs.playlist) return;
    var host = M.refs.playlist;
    host.innerHTML = '';
    var items = M.items || [];
    if (M.refs.count) M.refs.count.textContent = faNum(items.length);
    if (M.refs.empty) M.refs.empty.classList.toggle('hidden', items.length > 0);
    host.classList.toggle('hidden', items.length === 0);
    var curId = M.current && M.current.item ? M.current.item.id : null;
    items.forEach(function (it) {
      var row = document.createElement('div');
      row.className = 'vx-cm-row' + (it.id === curId ? ' is-current' : '');
      row.setAttribute('role', 'listitem');
      row.setAttribute('data-cm-item', it.id);

      var pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'vx-cm-row-main';
      pick.setAttribute('data-cm-pick', it.id);
      pick.setAttribute('aria-label', 'پخش ' + (it.title || 'رسانه'));
      var ico = document.createElement('span');
      ico.className = 'vx-cm-row-ic';
      ico.innerHTML = ic(it.kind === 'video' ? 'film' : 'music');
      var txt = document.createElement('span');
      txt.className = 'vx-cm-row-txt';
      var tt = document.createElement('span');
      tt.className = 'vx-cm-row-title';
      tt.textContent = it.title || 'رسانه';
      var meta = document.createElement('span');
      meta.className = 'vx-cm-row-meta';
      meta.textContent = kindLabel(it.kind) + ' · ' + licenseLabel(it.license);
      txt.appendChild(tt);
      txt.appendChild(meta);
      pick.appendChild(ico);
      pick.appendChild(txt);
      pick.addEventListener('click', function () {
        if (!M || !M.vip) return;
        pickItem(it.id);
        playOwnCurrent(0);
      });

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'vx-cm-row-del';
      del.setAttribute('data-cm-del', it.id);
      del.setAttribute('aria-label', 'حذف ' + (it.title || 'رسانه'));
      del.innerHTML = ic('trash-2');
      del.addEventListener('click', function (ev) {
        ev.stopPropagation();
        deleteItem(it.id);
      });

      row.appendChild(pick);
      row.appendChild(del);
      host.appendChild(row);
    });
    paintIcons(host);
  }

  function updateProgress() {
    if (!M || !M.refs) return;
    var media = M.refs.media;
    if (!media) return;
    var dur = Number(media.duration);
    var cur = Number(media.currentTime) || 0;
    if (!Number.isFinite(dur) || dur <= 0) dur = 0;
    if (M.refs.seek && !M.seeking) {
      M.refs.seek.max = String(dur > 0 ? dur : 100);
      M.refs.seek.value = String(Math.min(cur, dur > 0 ? dur : 100));
    }
    if (M.refs.cur) M.refs.cur.textContent = fmtTime(cur);
    if (M.refs.dur) M.refs.dur.textContent = fmtTime(dur);
    if (M.refs.times) {
      M.refs.times.setAttribute('data-cur', String(Math.round(cur * 10) / 10));
      M.refs.times.setAttribute('data-dur', String(Math.round(dur * 10) / 10));
    }
    if (M.root) M.root.dataset.mediaPaused = media.paused ? 'true' : 'false';
  }

  function updateUI() {
    if (!M || !M.root) return;
    renderNow();
    renderControls();
    updateDataset();
    if (M.refs && M.refs.media) updateProgress();
  }

  /* ── tick loop ────────────────────────────────────────────────────────── */
  function tick() {
    if (!M || !M.refs) return;
    var media = M.refs.media;
    if (M.current && M.current.remote && M.remote) {
      var st = M.remote;
      if (st.playing && !M.localPausedRemote && !M.autoplayBlocked && media.readyState >= 2) {
        var want = effPosition(st);
        var cur = Number(media.currentTime) || 0;
        if (Math.abs(cur - want) > 2.2) { try { media.currentTime = want; } catch (e) {} }
      }
    }
    updateProgress();
  }

  /* ── events ───────────────────────────────────────────────────────────── */
  function bindEvents(root) {
    root.addEventListener('click', function (ev) {
      if (!M) return;
      var t = ev.target && ev.target.closest ? ev.target.closest('button, [data-cm-pick], [data-cm-aud]') : null;
      if (!t) return;
      var cm = t.getAttribute('data-cm');
      if (cm === 'toggle') {
        var body = M.refs.body;
        var collapsed = !body.classList.contains('hidden');
        body.classList.toggle('hidden', collapsed);
        t.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        t.setAttribute('aria-label', collapsed ? 'باز کردن پلیر' : 'جمع کردن پلیر');
        root.classList.toggle('is-collapsed', collapsed);
        return;
      }
      if (cm === 'upload-open') {
        toggleUploadForm();
        return;
      }
      if (cm === 'play') { togglePlay(); return; }
      if (cm === 'next') { step(1); return; }
      if (cm === 'prev') { step(-1); return; }
      var aud = t.getAttribute('data-cm-aud');
      if (aud) { setAudience(aud); return; }
      var del = t.getAttribute('data-cm-del');
      if (del) { ev.stopPropagation(); deleteItem(del); return; }
      var pickId = t.getAttribute('data-cm-pick');
      if (pickId) {
        if (!M.vip) return;
        pickItem(pickId);
        playOwnCurrent(0);
      }
    });

    if (M.refs['upload-form']) {
      M.refs['upload-form'].addEventListener('submit', submitUpload);
    }
    if (M.refs.file) {
      M.refs.file.addEventListener('change', function () {
        if (!M) return;
        var f = M.refs.file.files && M.refs.file.files[0];
        setUploadStatus(f ? ('فایل انتخاب‌شده: ' + f.name) : '', false);
        updateUploadButton();
      });
    }
    if (M.refs['license-confirm']) {
      M.refs['license-confirm'].addEventListener('change', updateUploadButton);
    }
    if (M.refs.vol) {
      M.refs.vol.value = String(Math.round(M.volume));
      M.refs.vol.addEventListener('input', function () {
        if (!M) return;
        setVolume(Number(M.refs.vol.value));
      });
      setVolume(M.volume);
    }
    if (M.refs.seek) {
      M.refs.seek.addEventListener('input', function () {
        if (!M) return;
        M.seeking = true;
        var v = Number(M.refs.seek.value) || 0;
        if (M.refs.cur) M.refs.cur.textContent = fmtTime(v);
      });
      M.refs.seek.addEventListener('change', function () {
        if (!M) return;
        M.seeking = false;
        onSeekCommit(Number(M.refs.seek.value) || 0);
      });
    }

    var media = M.refs.media;
    if (media) {
      media.addEventListener('loadedmetadata', function () {
        if (!M) return;
        M.mediaReady = true;
        applyPendingSeek();
        updateProgress();
        updateUI();
      });
      media.addEventListener('durationchange', function () { if (M) updateProgress(); });
      media.addEventListener('timeupdate', function () { if (M) updateProgress(); });
      media.addEventListener('play', function () { if (M) { M.root.dataset.mediaPaused = 'false'; updateControlsOnly(); } });
      media.addEventListener('pause', function () { if (M) { M.root.dataset.mediaPaused = 'true'; updateControlsOnly(); } });
      media.addEventListener('ended', function () {
        if (!M) return;
        if (M.current && M.current.remote) { M.logicalPlaying = false; updateUI(); return; }
        if (!M.logicalPlaying) return;
        if (M.items.length > 1) { step(1); }
        else { M.logicalPlaying = false; updateUI(); }
      });
      media.addEventListener('error', function () {
        if (!M) return;
        M.logicalPlaying = false;
        updateUI();
        toastSafe('این فایل قابل پخش نیست');
      });
    }
  }

  function updateControlsOnly() {
    if (!M) return;
    updateDataset();
  }

  /* ── public API ───────────────────────────────────────────────────────── */
  function open(opts) {
    opts = opts || {};
    var room = String(opts.room || '');
    if (!room) { close(); return; }
    if (M && M.room === room && M.root && M.root.isConnected) {
      if (opts.peer) M.peer = String(opts.peer);
      return;
    }
    close();
    M = {
      room: room,
      peer: opts.peer ? String(opts.peer) : '',
      me: (function () {
        try { if (typeof state !== 'undefined' && state.me && state.me.username) return state.me.username; } catch (e) {}
        try { return localStorage.getItem('vx_me_username') || ''; } catch (e2) { return ''; }
      })(),
      vip: null,
      items: [],
      participants: [],
      current: null,
      remote: null,
      logicalPlaying: false,
      localPausedRemote: false,
      autoplayBlocked: false,
      volume: savedVolume(),
      audience: 'all',
      selected: [],
      shared: false,
      sharedItemId: null,
      pendingSeek: 0,
      mediaReady: false,
      seeking: false,
      uploadBusy: false,
      pendingWs: false,
      root: null,
      refs: {},
      tickTimer: null,
      audioCtx: null,
      gain: null,
      source: null,
      hasGraph: false,
    };
    if (!M.me) {
      // Fall back to /api/me-like info if app state has not populated yet.
      try {
        var cached = localStorage.getItem('ft_me');
        if (cached) { var j = JSON.parse(cached); if (j && j.username) M.me = j.username; }
      } catch (e) {}
    }
    if (!mount()) { M = null; return; }
    // Prime the AUDIO graph lazily; just keep the ref to media.
    M.tickTimer = setInterval(tick, 450);
    renderAll();
    loadLibrary(true);
  }

  function close() {
    if (!M) return;
    var cur = M;
    try {
      if (cur.current && !cur.current.remote && cur.shared && cur.audience !== 'self') {
        var s = ws();
        if (s && s.readyState === 1) s.send(JSON.stringify({ type: 'call:media', room: cur.room, action: 'stop' }));
      }
    } catch (e) {}
    try { if (cur.tickTimer) clearInterval(cur.tickTimer); } catch (e2) {}
    try {
      if (cur.refs && cur.refs.media) {
        cur.refs.media.pause();
        cur.refs.media.removeAttribute('src');
        try { cur.refs.media.load(); } catch (e3) {}
      }
    } catch (e4) {}
    try { if (cur.source) cur.source.disconnect(); } catch (e5) {}
    try { if (cur.gain) cur.gain.disconnect(); } catch (e6) {}
    try { if (cur.audioCtx && cur.audioCtx.state !== 'closed') { var p = cur.audioCtx.close(); if (p && p.catch) p.catch(function () {}); } } catch (e7) {}
    try { if (cur.root && cur.root.parentNode) cur.root.parentNode.removeChild(cur.root); } catch (e8) {}
    M = null;
  }

  function onSignal(d) {
    if (!M || !d) return;
    if (d.type === 'call:media-error') {
      if (d.room && d.room !== M.room) return;
      if (d.error) toastSafe(d.error);
      return;
    }
    if (d.type !== 'call:media') return;
    if (d.room && d.room !== M.room) return;
    if (d.from && d.from === M.me) return;
    if (d.action === 'stop' || !d.state) {
      if (M.current && M.current.remote) stopRemote();
      return;
    }
    var st = d.state;
    if (!st || !st.item) return;
    if (st.by === M.me) return;
    M.pendingWs = false;
    applyRemoteState(st, false);
  }

  function debugState() {
    if (!M) return { open: false };
    var media = M.refs && M.refs.media;
    return {
      open: true,
      room: M.room,
      me: M.me,
      peer: M.peer,
      vip: M.vip,
      mounted: !!(M.root && M.root.isConnected),
      itemCount: M.items.length,
      currentId: M.current && M.current.item ? M.current.item.id : null,
      currentTitle: M.current && M.current.item ? M.current.item.title : null,
      kind: M.current && M.current.item ? M.current.item.kind : null,
      remote: !!(M.current && M.current.remote),
      remoteBy: M.current && M.current.remote ? M.current.by : null,
      shared: !!M.shared,
      playing: !!M.logicalPlaying,
      mediaPaused: media ? !!media.paused : null,
      currentTime: media ? Number(media.currentTime) || 0 : 0,
      volume: M.volume,
      hasAudioGraph: !!M.hasGraph,
      audience: M.audience,
      selected: selectedPeople(),
      uploadBusy: !!M.uploadBusy,
      autoplayBlocked: !!M.autoplayBlocked,
      pendingWs: !!M.pendingWs,
      wsState: (function () { var s = ws(); return s ? s.readyState : -1; })(),
    };
  }

  window.VXCallMedia = {
    open: open,
    close: close,
    onSignal: onSignal,
    debugState: debugState,
  };
})();
