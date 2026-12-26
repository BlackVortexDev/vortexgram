/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — Feed (Stage 3)

   A short-post feed (500 chars, image, attached Markdown doc, like/reply/
   repost/bookmark, thread, profiles, follow/block/mute, report/delete) mounted
   inside #view-host through VXFeed.render(wrap). User-authored strings are
   always inserted with textContent, images are lazy-loaded from /uploads, and
   the list is windowed (virtualised) with infinite scroll + pull-to-refresh.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var MAX_LEN = 500;
  var PAGE_LIMIT = 20;
  var OVERSCAN = 560;
  var PULL_THRESHOLD = 58;
  var FEED_TABS = [
    { id: 'foryou', label: 'برای شما' },
    { id: 'following', label: 'دنبال‌شده‌ها' }
  ];
  var REPORT_REASONS = [
    { id: 'spam', label: 'هرزنگاری یا تبلیغات مزاحم' },
    { id: 'harass', label: 'آزار، توهین یا تهدید' },
    { id: 'misinfo', label: 'اطلاعات نادرست یا گمراه‌کننده' },
    { id: 'other', label: 'دلیل دیگر' }
  ];

  var S = null;
  var pendingPost = null;

  function freshState() {
    return {
      wrap: null, page: null, host: null, listEl: null, topPad: null, botPad: null,
      win: null, sentinel: null, tabsEl: null, banner: null, fab: null,
      tab: 'foryou',
      tabs: {
        foryou: { posts: [], cursor: null, hasMore: false, loading: false, loaded: false, error: null, scrollTop: 0 },
        following: { posts: [], cursor: null, hasMore: false, loading: false, loaded: false, error: null, scrollTop: 0 }
      },
      view: 'list',
      thread: null,
      profile: null,
      prevScroll: 0,
      heights: new Map(),
      rangeKey: '',
      rendered: [],
      raf: 0,
      measuring: false,
      pull: { active: false, startY: 0, delta: 0 },
      refreshing: false,
      online: (typeof navigator === 'undefined') ? true : navigator.onLine !== false,
      cleanup: [],
      scrollHandler: null,
      touchStart: null,
      touchMove: null,
      touchEnd: null
    };
  }

  /* ───────────────────────────── helpers ───────────────────────────── */
  function appState() {
    try { return (typeof state !== 'undefined') ? state : (window.state || null); } catch (e) { return null; }
  }
  function token() {
    var st = appState();
    if (st && st.token) return st.token;
    try { return localStorage.getItem('ft_token') || ''; } catch (e) { return ''; }
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function icon(name) { return '<i data-lucide="' + name + '" class="icon" aria-hidden="true"></i>'; }
  function paint(scope) {
    try {
      if (typeof window.applyIcons === 'function') window.applyIcons(scope || document);
      else if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
    } catch (e) {}
  }
  function say(msg, type) {
    if (typeof window.toast === 'function') { try { window.toast(msg, type); return; } catch (e) {} }
    if (type === 'error') console.warn('[feed]', msg);
  }
  function apiCall(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    var init = { method: opts.method || 'GET', headers: headers, cache: 'no-store' };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
    return fetch(path, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        return { ok: r.ok, status: r.status, data: d || {} };
      });
    });
  }
  function fmtNum(n) {
    var v = Number(n) || 0;
    try { return v.toLocaleString('fa-IR'); } catch (e) { return String(v); }
  }
  function relTime(ts) {
    var diff = Date.now() - (Number(ts) || 0);
    if (diff < 0) diff = 0;
    var s = Math.floor(diff / 1000);
    if (s < 45) return 'هم‌اکنون';
    var m = Math.floor(s / 60);
    if (m < 60) return fmtNum(m) + ' دقیقه پیش';
    var h = Math.floor(m / 60);
    if (h < 24) return fmtNum(h) + ' ساعت پیش';
    var d = Math.floor(h / 24);
    if (d < 7) return fmtNum(d) + ' روز پیش';
    try {
      return new Date(Number(ts)).toLocaleDateString('fa-IR', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) { return String(ts || ''); }
  }
  function isSelf(username) {
    var st = appState();
    var me = st && st.me ? st.me.username : '';
    return !!me && me === username;
  }
  function avNode(user, size) {
    var u = user || {};
    if (typeof window.avatarEl === 'function') {
      try { return window.avatarEl(u, size || 'md', { noFlags: true }); } catch (e) {}
    }
    var a = el('div', 'av ' + (size || 'md'));
    a.textContent = String(u.displayName || u.username || '?').trim().slice(0, 1) || '?';
    return a;
  }
  function verifiedNode() {
    var v = el('span', 'feed-verified');
    v.title = 'تأییدشده';
    v.setAttribute('aria-label', 'تأییدشده');
    v.innerHTML = icon('badge-check');
    return v;
  }
  function clearNode(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }

  /* ───────────────────────────── post card ───────────────────────────── */
  function syncActions(card, p) {
    if (!card || !p) return;
    var map = [
      ['like', 'liked', 'likes'], ['repost', 'reposted', 'reposts'],
      ['bookmark', 'bookmarked', 'bookmarks'], ['reply', null, 'replies']
    ];
    map.forEach(function (m) {
      var btn = card.querySelector('.feed-act[data-act="' + m[0] + '"]');
      if (!btn) return;
      var cnt = btn.querySelector('.feed-cnt');
      if (cnt) cnt.textContent = fmtNum(p[m[2]] || 0);
      if (m[1]) {
        var on = !!p[m[1]];
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    });
  }

  function openLightbox(src) {
    if (!src) return;
    var ov = el('div', 'feed-lightbox');
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'نمایش تصویر');
    var img = document.createElement('img');
    img.src = src; img.alt = 'تصویر پست'; img.decoding = 'async';
    var close = el('button', 'feed-lb-close');
    close.type = 'button'; close.setAttribute('aria-label', 'بستن تصویر'); close.innerHTML = icon('x');
    ov.append(img, close);
    function onKey(e) { if (e.key === 'Escape') done(); }
    function done() { document.removeEventListener('keydown', onKey); ov.remove(); }
    close.onclick = done;
    ov.onclick = function (e) { if (e.target === ov) done(); };
    document.addEventListener('keydown', onKey);
    document.body.appendChild(ov);
    paint(ov);
  }

  function openReport(p) {
    if (!p) return;
    var ov = el('div', 'feed-modal');
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'گزارش پست');
    var card = el('div', 'feed-sheet feed-report-sheet');
    var head = el('div', 'feed-sheet-head');
    var title = el('h3', 'feed-sheet-title', 'گزارش این پست');
    var x = el('button', 'feed-icon-btn');
    x.type = 'button'; x.setAttribute('aria-label', 'بستن'); x.innerHTML = icon('x');
    head.append(title, x);
    var sub = el('p', 'feed-sheet-sub', 'دلیل گزارش را انتخاب کنید. گزارش شما برای بررسی به مدیران ارسال می‌شود.');
    var list = el('div', 'feed-report-list');
    var extra = el('textarea', 'feed-report-extra');
    extra.rows = 2; extra.maxLength = 200; extra.placeholder = 'توضیح بیشتر (اختیاری)'; extra.setAttribute('aria-label', 'توضیح بیشتر');
    extra.dir = 'auto';
    REPORT_REASONS.forEach(function (r) {
      var b = el('button', 'feed-report-reason');
      b.type = 'button';
      b.innerHTML = icon('alert-triangle');
      b.appendChild(el('span', '', r.label));
      b.onclick = function () {
        b.disabled = true;
        var reason = r.id === 'other' && extra.value.trim() ? extra.value.trim() : r.label;
        apiCall('/api/feed/posts/' + encodeURIComponent(p.id) + '/report', { method: 'POST', body: { reason: reason } })
          .then(function (res) {
            if (!res.ok) { b.disabled = false; say(res.data.error || 'ثبت گزارش ناموفق بود', 'error'); return; }
            say('گزارش شما ثبت شد', 'success');
            done();
          })
          .catch(function () { b.disabled = false; say('اتصال برقرار نشد — دوباره تلاش کنید', 'error'); });
      };
      list.appendChild(b);
    });
    card.append(head, sub, list, extra);
    ov.appendChild(card);
    function onKey(e) { if (e.key === 'Escape') done(); }
    function done() { document.removeEventListener('keydown', onKey); ov.remove(); }
    x.onclick = done;
    ov.onclick = function (e) { if (e.target === ov) done(); };
    document.addEventListener('keydown', onKey);
    document.body.appendChild(ov);
    paint(ov);
    try { list.querySelector('button').focus(); } catch (e) {}
  }

  function openMoreMenu(p, anchor) {
    if (!p) return;
    var author = p.author || {};
    var items = [
      { id: 'profile', icon: 'user', label: 'مشاهده پروفایل', onSelect: function () { openProfile(author.username); } },
      { id: 'story', icon: 'camera', label: 'اشتراک در استوری', onSelect: function () {
        if (window.VXStories && window.VXStories.sharePost) window.VXStories.sharePost(p);
        else say('استوری آماده نیست — کمی بعد دوباره سر بزن', 'error');
      } },
      { id: 'copy', icon: 'copy', label: 'کپی پیوند پست', onSelect: function () {
        var url = location.origin + '/?view=feed&post=' + encodeURIComponent(p.id);
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(function () { say('پیوند کپی شد', 'success'); }).catch(function () { say('کپی ناموفق بود', 'error'); });
        else say('کپی در این مرورگر پشتیبانی نمی‌شود', 'error');
      } }
    ];
    if (!isSelf(author.username)) {
      items.push({ id: 'mute', icon: author.muted ? 'volume-2' : 'volume-x', label: author.muted ? 'لغو بی‌صدا کردن' : 'بی‌صدا کردن', onSelect: function () { toggleMute(p); } });
      items.push({ id: 'block', icon: 'ban', label: author.blocked ? 'رفع مسدودیت' : 'مسدود کردن', danger: !author.blocked, onSelect: function () { toggleBlock(p); } });
      items.push({ id: 'report', icon: 'alert-triangle', label: 'گزارش پست', danger: true, onSelect: function () { openReport(p); } });
    }
    if (p.canDelete) {
      items.push({ id: 'delete', icon: 'trash-2', label: 'حذف پست', danger: true, separatorBefore: true, onSelect: function () { deletePost(p); } });
    }
    if (window.VXMenu && window.VXMenu.open) {
      window.VXMenu.open({ id: 'feed-post-menu', anchor: anchor, ariaLabel: 'گزینه‌های پست', items: items });
      return;
    }
    var menu = el('div', 'feed-fallback-menu');
    items.forEach(function (it) {
      var b = el('button', 'feed-fallback-item' + (it.danger ? ' is-danger' : ''));
      b.type = 'button'; b.textContent = it.label;
      b.onclick = function () { menu.remove(); if (it.onSelect) it.onSelect(); };
      menu.appendChild(b);
    });
    document.body.appendChild(menu);
    var r = anchor.getBoundingClientRect();
    menu.style.top = (r.bottom + 6) + 'px';
    menu.style.left = Math.max(8, r.left - 140) + 'px';
    setTimeout(function () { document.addEventListener('click', function h() { menu.remove(); document.removeEventListener('click', h); }); }, 0);
  }

  function postCard(p, opts) {
    opts = opts || {};
    var author = p.author || {};
    var card = el('article', 'feed-card' + (opts.variant ? ' ' + opts.variant : ''));
    card.dataset.postId = p.id;

    var head = el('div', 'feed-card-head');
    var avBtn = el('button', 'feed-avatar-btn');
    avBtn.type = 'button';
    avBtn.setAttribute('aria-label', 'پروفایل ' + (author.displayName || author.username || ''));
    avBtn.appendChild(avNode(author, opts.variant === 'thread-root' ? 'lg' : 'md'));
    avBtn.onclick = function () { openProfile(author.username); };
    head.appendChild(avBtn);

    var meta = el('div', 'feed-meta');
    var line1 = el('div', 'feed-meta-line');
    var nameBtn = el('button', 'feed-name-btn');
    nameBtn.type = 'button';
    nameBtn.appendChild(el('span', 'feed-name', author.displayName || author.username || 'کاربر'));
    if (author.verified) nameBtn.appendChild(verifiedNode());
    nameBtn.onclick = function () { openProfile(author.username); };
    line1.appendChild(nameBtn);
    var line2 = el('div', 'feed-meta-sub');
    line2.appendChild(el('span', 'feed-handle', '@' + (author.username || '')));
    line2.appendChild(el('span', 'feed-dot', '·'));
    var timeBtn = el('button', 'feed-time-btn', relTime(p.createdAt));
    timeBtn.type = 'button'; timeBtn.title = 'مشاهده گفت‌وگو';
    timeBtn.setAttribute('aria-label', 'مشاهده گفت‌وگوی پست');
    timeBtn.onclick = function () { openThread(p.id); };
    line2.appendChild(timeBtn);
    meta.append(line1, line2);
    head.appendChild(meta);

    var more = el('button', 'feed-icon-btn feed-more-btn');
    more.type = 'button'; more.setAttribute('aria-label', 'گزینه‌های بیشتر پست'); more.innerHTML = icon('more-horizontal');
    more.onclick = function (e) { e.stopPropagation(); openMoreMenu(p, more); };
    head.appendChild(more);
    card.appendChild(head);

    if (p.text) {
      var txt = el('div', 'feed-text', p.text);
      txt.dir = 'auto';
      txt.onclick = function () { openThread(p.id); };
      card.appendChild(txt);
    }
    if (p.image) {
      var imgWrap = el('div', 'feed-media');
      var img = document.createElement('img');
      img.src = p.image; img.alt = 'تصویر پست'; img.loading = 'lazy'; img.decoding = 'async';
      img.onclick = function () { openLightbox(p.image); };
      imgWrap.appendChild(img);
      card.appendChild(imgWrap);
    }
    if (p.doc) {
      var docBtn = el('button', 'feed-doc-card');
      docBtn.type = 'button';
      docBtn.setAttribute('aria-label', 'خواندن سند ' + (p.doc.title || ''));
      var docIc = el('span', 'feed-doc-ic'); docIc.innerHTML = icon('file-text');
      var docTxt = el('span', 'feed-doc-txt');
      docTxt.appendChild(el('span', 'feed-doc-title', p.doc.title || 'بدون عنوان'));
      if (p.doc.summary) docTxt.appendChild(el('span', 'feed-doc-sum', String(p.doc.summary).slice(0, 110)));
      docBtn.append(docIc, docTxt);
      docBtn.onclick = function () {
        if (window.VXDocs && typeof window.VXDocs.openReader === 'function') window.VXDocs.openReader(p.doc.id);
        else say('خوانندهٔ نوشته‌ها در دسترس نیست', 'error');
      };
      card.appendChild(docBtn);
    }

    var acts = el('div', 'feed-actions');
    function actBtn(act, ic, label, extraCls) {
      var b = el('button', 'feed-act ' + (extraCls || '') + ' feed-act-' + act);
      b.type = 'button';
      b.dataset.act = act;
      b.setAttribute('aria-label', label);
      b.title = label;
      b.innerHTML = icon(ic) + '<span class="feed-cnt"></span>';
      acts.appendChild(b);
      return b;
    }
    var replyBtn = actBtn('reply', 'message-circle', 'پاسخ', 'feed-act-reply');
    replyBtn.onclick = function () { openComposer({ replyTo: p, onDone: function () { if (S && S.view === 'thread') reloadThread(); } }); };
    var repostBtn = actBtn('repost', 'repeat', 'بازنشر');
    repostBtn.onclick = function () { toggleAction(p, 'repost', card); };
    var likeBtn = actBtn('like', 'heart', 'پسند');
    likeBtn.onclick = function () { toggleAction(p, 'like', card); };
    var bmBtn = actBtn('bookmark', 'bookmark', 'نشان‌گذاری');
    bmBtn.onclick = function () { toggleAction(p, 'bookmark', card); };
    card.appendChild(acts);
    syncActions(card, p);
    return card;
  }

  function toggleAction(p, kind, card) {
    if (!p || !p.id) return;
    var btn = card && card.querySelector('.feed-act[data-act="' + kind + '"]');
    if (btn) btn.disabled = true;
    apiCall('/api/feed/posts/' + encodeURIComponent(p.id) + '/' + kind, { method: 'POST' })
      .then(function (res) {
        if (btn) btn.disabled = false;
        if (!res.ok) { say(res.data.error || 'انجام نشد', 'error'); return; }
        var d = res.data;
        if (kind === 'like') { p.liked = !!d.liked; p.likes = d.count || 0; }
        else if (kind === 'repost') { p.reposted = !!d.reposted; p.reposts = d.count || 0; }
        else if (kind === 'bookmark') { p.bookmarked = !!d.bookmarked; p.bookmarks = d.count || 0; }
        syncActions(card, p);
        if (kind === 'bookmark') say(p.bookmarked ? 'به نشان‌ها اضافه شد' : 'از نشان‌ها برداشته شد', 'success');
      })
      .catch(function () { if (btn) btn.disabled = false; say('اتصال برقرار نشد — دوباره تلاش کنید', 'error'); });
  }

  function toggleMute(p) {
    var username = p && p.author && p.author.username;
    if (!username) return;
    apiCall('/api/feed/users/' + encodeURIComponent(username) + '/mute', { method: 'POST' })
      .then(function (res) {
        if (!res.ok) { say(res.data.error || 'انجام نشد', 'error'); return; }
        var muted = !!res.data.muted;
        p.author.muted = muted;
        say(muted ? 'این کاربر بی‌صدا شد' : 'بی‌صدا کردن لغو شد', 'success');
        if (muted && S && S.view === 'list') removeAuthorFromList(username);
      })
      .catch(function () { say('اتصال برقرار نشد — دوباره تلاش کنید', 'error'); });
  }

  function toggleBlock(p) {
    var username = p && p.author && p.author.username;
    if (!username) return;
    apiCall('/api/feed/users/' + encodeURIComponent(username) + '/block', { method: 'POST' })
      .then(function (res) {
        if (!res.ok) { say(res.data.error || 'انجام نشد', 'error'); return; }
        var blocked = !!res.data.blocked;
        p.author.blocked = blocked;
        say(blocked ? 'این کاربر مسدود شد' : 'رفع مسدودیت انجام شد', 'success');
        if (blocked && S) {
          if (S.view === 'list') removeAuthorFromList(username);
          else if (S.view === 'thread' && S.thread) reloadThread();
          else if (S.view === 'profile' && S.profile && S.profile.username === username) openProfile(username, true);
        }
      })
      .catch(function () { say('اتصال برقرار نشد — دوباره تلاش کنید', 'error'); });
  }

  function deletePost(p) {
    if (!p || !p.id) return;
    var confirmFn = (window.VXComponents && window.VXComponents.confirmModal) ? window.VXComponents.confirmModal : null;
    var ask = confirmFn
      ? confirmFn({ title: 'حذف پست', text: 'این پست و پاسخ‌های زیر آن حذف می‌شوند. این کار برگشت‌پذیر نیست.', ok: 'حذف', cancel: 'انصراف', danger: true })
      : Promise.resolve(window.confirm('این پست حذف شود؟'));
    ask.then(function (yes) {
      if (!yes) return;
      apiCall('/api/feed/posts/' + encodeURIComponent(p.id), { method: 'DELETE' })
        .then(function (res) {
          if (!res.ok) { say(res.data.error || 'حذف ناموفق بود', 'error'); return; }
          say('پست حذف شد', 'success');
          if (S) {
            if (S.view === 'list') {
              var st = S.tabs[S.tab];
              st.posts = st.posts.filter(function (x) { return x.id !== p.id && x.rootId !== p.id; });
              if (S.heights) S.heights.delete(p.id);
              renderListContent();
            } else if (S.view === 'thread') {
              if (S.thread && S.thread.id === p.id) backToList();
              else reloadThread();
            } else if (S.view === 'profile') {
              openProfile(S.profile.username, true);
            }
          }
        })
        .catch(function () { say('اتصال برقرار نشد — دوباره تلاش کنید', 'error'); });
    });
  }

  function removeAuthorFromList(username) {
    if (!S) return;
    var st = S.tabs[S.tab];
    st.posts = st.posts.filter(function (x) { return !(x.author && x.author.username === username); });
    renderListContent();
  }

  /* ───────────────────────────── list rendering / virtual window ───────────────────────────── */
  function defaultHeight(p) {
    if (!p) return 180;
    if (p.image) return p.text ? 380 : 300;
    if (p.doc) return p.text ? 250 : 190;
    return p.text && p.text.length > 180 ? 200 : 150;
  }

  function listOffsetTop() {
    if (!S || !S.listEl || !S.wrap) return 0;
    return S.listEl.getBoundingClientRect().top - S.wrap.getBoundingClientRect().top + S.wrap.scrollTop;
  }

  function updateSentinel() {
    if (!S || !S.sentinel) return;
    var st = S.tabs[S.tab];
    clearNode(S.sentinel);
    if (!st.posts.length) return;
    if (st.loading) {
      var l = el('span', 'feed-sentinel-load');
      l.innerHTML = icon('loader');
      l.appendChild(el('span', '', 'در حال بارگذاری…'));
      S.sentinel.appendChild(l);
    } else if (st.error) {
      var box = el('div', 'feed-sentinel-err');
      box.appendChild(el('span', '', st.error));
      var r = el('button', 'feed-retry-btn');
      r.type = 'button'; r.innerHTML = icon('refresh-cw');
      r.appendChild(el('span', '', 'تلاش دوباره'));
      r.onclick = function () { loadTab(S.tab, false); };
      box.appendChild(r);
      S.sentinel.appendChild(box);
    } else if (!st.hasMore) {
      S.sentinel.appendChild(el('span', 'feed-sentinel-end', 'به پایان فید رسیدی'));
    }
  }

  function ensureRO() {
    if (!S) return;
    if (!S.ro && typeof window.ResizeObserver === 'function') {
      S.ro = new window.ResizeObserver(function () { scheduleMeasure(); });
    }
    if (S.ro) {
      try { S.ro.disconnect(); } catch (e) {}
    }
  }

  function measureRendered() {
    if (!S || !S.win) return;
    var cards = S.win.children;
    var changed = false;
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      var id = c.dataset && c.dataset.postId;
      if (!id) continue;
      var h = Math.round(c.getBoundingClientRect().height);
      if (h > 0 && Math.abs((S.heights.get(id) || 0) - h) > 1) {
        S.heights.set(id, h);
        changed = true;
      }
    }
    if (changed) layoutList(false);
  }

  function scheduleMeasure() {
    if (!S || S.measureRaf) return;
    S.measureRaf = requestAnimationFrame(function () {
      if (!S) return;
      S.measureRaf = 0;
      measureRendered();
    });
  }

  function layoutList(force) {
    if (!S || S.view !== 'list' || !S.listEl || !S.win) return;
    var st = S.tabs[S.tab];
    var arr = st.posts;
    var len = arr.length;
    if (!len) return;
    var sc = S.wrap;
    var listTop = listOffsetTop();
    var viewTop = sc.scrollTop - listTop;
    var viewH = sc.clientHeight || window.innerHeight || 700;
    var offs = new Array(len + 1);
    offs[0] = 0;
    for (var i = 0; i < len; i++) {
      var h = S.heights.get(arr[i].id) || defaultHeight(arr[i]);
      offs[i + 1] = offs[i] + h;
    }
    var yTop = viewTop - OVERSCAN;
    var yBot = viewTop + viewH + OVERSCAN;
    var start = 0;
    while (start < len && offs[start + 1] < yTop) start++;
    if (start >= len) start = len - 1;
    var end = start;
    while (end < len && offs[end] < yBot) end++;
    if (end - start < 3) end = Math.min(len, start + 4);
    if (end <= start) end = Math.min(len, start + 1);

    if (S.topPad) S.topPad.style.height = offs[start] + 'px';
    if (S.botPad) S.botPad.style.height = Math.max(0, offs[len] - offs[end]) + 'px';

    var key = start + ':' + end + ':' + len + ':' + (arr[0] ? arr[0].id : '');
    if (!force && key === S.rangeKey) return;
    S.rangeKey = key;
    ensureRO();
    clearNode(S.win);
    S.rendered = [];
    for (var j = start; j < end; j++) {
      var card = postCard(arr[j]);
      S.win.appendChild(card);
      S.rendered.push(arr[j].id);
      if (S.ro) { try { S.ro.observe(card); } catch (e) {} }
    }
    paint(S.win);
    if (S.measureRaf) { cancelAnimationFrame(S.measureRaf); S.measureRaf = 0; }
    scheduleMeasure();
  }

  function maybeLoadMore() {
    if (!S || S.view !== 'list' || !S.wrap) return;
    var st = S.tabs[S.tab];
    if (!st.loaded || st.loading || !st.hasMore) return;
    var sc = S.wrap;
    if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 760) loadTab(S.tab, false);
  }

  function skeletonList() {
    var frag = document.createDocumentFragment();
    for (var i = 0; i < 4; i++) {
      var sk = el('div', 'feed-card feed-skel-card');
      sk.innerHTML = '<div class="feed-card-head"><div class="skeleton feed-sk-av"></div>'
        + '<div class="feed-sk-meta"><div class="skeleton feed-sk-line w40"></div><div class="skeleton feed-sk-line w25"></div></div></div>'
        + '<div class="skeleton feed-sk-line"></div><div class="skeleton feed-sk-line w80"></div>';
      frag.appendChild(sk);
    }
    return frag;
  }

  function stateBox(icName, title, sub, btnLabel, btnIcon, onClick) {
    var box = el('div', 'feed-state');
    var ic = el('span', 'feed-state-ic'); ic.innerHTML = icon(icName);
    box.append(ic, el('div', 'feed-state-t', title), el('div', 'feed-state-s', sub));
    if (btnLabel) {
      var b = el('button', 'feed-state-btn');
      b.type = 'button';
      b.innerHTML = icon(btnIcon || 'refresh-cw');
      b.appendChild(el('span', '', btnLabel));
      b.onclick = onClick;
      box.appendChild(b);
    }
    paint(box);
    return box;
  }

  function renderListContent() {
    if (!S || S.view !== 'list') return;
    clearNode(S.host);
    S.listEl = S.topPad = S.botPad = S.win = S.sentinel = null;
    S.rangeKey = ''; S.rendered = [];
    var st = S.tabs[S.tab];

    if (!st.loaded && st.loading) {
      S.host.appendChild(skeletonList());
      return;
    }
    if (st.error && !st.posts.length) {
      S.host.appendChild(stateBox('alert-triangle', 'دریافت فید ناموفق بود', st.error, 'تلاش دوباره', 'refresh-cw', function () { loadTab(S.tab, true); }));
      return;
    }
    if (st.loaded && !st.posts.length) {
      var t = S.tab === 'following' ? 'دنبال‌شده‌ها' : 'برای شما';
      S.host.appendChild(stateBox('message-square', 'هنوز پستی در «' + t + '» نیست',
        S.tab === 'following' ? 'کاربران را دنبال کنید تا پست‌هایشان این‌جا نمایش داده شود.' : 'اولین پست کوتاه را بنویسید و با دیگران به اشتراک بگذارید.',
        'نوشتن اولین پست', 'square-pen', function () { openComposer({}); }));
      return;
    }
    if (!st.posts.length) {
      if (st.loading) S.host.appendChild(skeletonList());
      return;
    }

    var list = el('div', 'feed-list');
    list.setAttribute('role', 'feed');
    list.setAttribute('aria-busy', st.loading ? 'true' : 'false');
    list.setAttribute('aria-label', 'پست‌های فید');
    var topPad = el('div', 'feed-vpad feed-vpad-top'); topPad.setAttribute('aria-hidden', 'true');
    var win = el('div', 'feed-vwin');
    var botPad = el('div', 'feed-vpad feed-vpad-bot'); botPad.setAttribute('aria-hidden', 'true');
    var sentinel = el('div', 'feed-sentinel');
    list.append(topPad, win, botPad, sentinel);
    S.host.appendChild(list);
    S.listEl = list; S.topPad = topPad; S.botPad = botPad; S.win = win; S.sentinel = sentinel;
    layoutList(true);
    updateSentinel();
  }

  function updateTabs() {
    if (!S || !S.tabsEl) return;
    S.tabsEl.querySelectorAll('.feed-tab').forEach(function (b) {
      var on = b.dataset.tab === S.tab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
  }

  function switchTab(id) {
    if (!S || id === S.tab) return;
    if (S.view !== 'list') { if (S.view === 'thread') backToList(); else if (S.view === 'profile') backToList(); }
    var old = S.tabs[S.tab];
    if (S.wrap) old.scrollTop = S.wrap.scrollTop;
    S.tab = id;
    updateTabs();
    var st = S.tabs[id];
    if (S.wrap) S.wrap.scrollTop = st.loaded ? (st.scrollTop || 0) : 0;
    if (st.loaded) renderListContent();
    else loadTab(id, true);
    setTimeout(maybeLoadMore, 120);
  }

  function loadTab(tab, reset) {
    var st = S ? S.tabs[tab] : null;
    if (!st) return Promise.resolve();
    if (st.loading && !reset) return Promise.resolve();
    var rid = (st.reqId || 0) + 1;
    st.reqId = rid;
    st.loading = true;
    st.error = null;
    if (reset) {
      st.loaded = false;
      st.posts = [];
      st.cursor = null;
      st.hasMore = false;
      if (S && tab === S.tab) { S.heights.clear(); S.rangeKey = ''; }
    }
    if (S && tab === S.tab && S.view === 'list') {
      if (st.posts.length) updateSentinel(); else renderListContent();
    }
    var qs = '/api/feed?tab=' + encodeURIComponent(tab) + '&limit=' + PAGE_LIMIT;
    if (st.cursor && !reset) qs += '&cursor=' + encodeURIComponent(st.cursor);
    return apiCall(qs).then(function (res) {
      if (!S || !S.tabs[tab] || st.reqId !== rid) return;
      st.loading = false;
      if (!res.ok) {
        st.error = res.data.error || 'دریافت فید ناموفق بود';
        if (tab === S.tab && S.view === 'list') {
          if (st.posts.length) updateSentinel(); else renderListContent();
        }
        return;
      }
      var posts = Array.isArray(res.data.posts) ? res.data.posts : [];
      if (reset) {
        st.posts = posts;
      } else {
        var seen = new Set(st.posts.map(function (x) { return x.id; }));
        posts.forEach(function (p) { if (p && p.id && !seen.has(p.id)) { seen.add(p.id); st.posts.push(p); } });
      }
      st.cursor = res.data.nextCursor || null;
      st.hasMore = !!res.data.hasMore;
      st.loaded = true;
      if (tab === S.tab && S.view === 'list') {
        if (reset || !st.posts.length) renderListContent();
        else { layoutList(false); updateSentinel(); }
        if (S.listEl) S.listEl.setAttribute('aria-busy', 'false');
        setTimeout(maybeLoadMore, 120);
      }
    }).catch(function () {
      if (!S || !S.tabs[tab] || st.reqId !== rid) return;
      st.loading = false;
      var offline = (typeof navigator !== 'undefined' && navigator.onLine === false) || !S.online;
      st.error = offline ? 'آفلاین هستید — اتصال اینترنت را بررسی کنید' : 'ارتباط با سرور برقرار نشد';
      if (tab === S.tab && S.view === 'list') {
        if (st.posts.length) updateSentinel(); else renderListContent();
      }
    });
  }

  function refreshActive(fromPull) {
    if (!S || S.refreshing) return;
    S.refreshing = true;
    if (S.page) {
      S.page.classList.add('is-refreshing');
      S.page.classList.remove('pulling');
      S.page.style.removeProperty('--feed-pull');
    }
    if (S.refreshBtn) {
      S.refreshBtn.classList.add('is-spinning');
      S.refreshBtn.setAttribute('aria-busy', 'true');
    }
    if (!fromPull && S.wrap) {
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      try { S.wrap.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); } catch (e) { S.wrap.scrollTop = 0; }
    }
    var p = loadTab(S.tab, true);
    function finish() {
      if (!S) return;
      S.refreshing = false;
      if (S.page) S.page.classList.remove('is-refreshing');
      if (S.refreshBtn) {
        S.refreshBtn.classList.remove('is-spinning');
        S.refreshBtn.setAttribute('aria-busy', 'false');
      }
      var st = S.tabs[S.tab];
      if (st && st.error && !st.posts.length) say(st.error, 'error');
    }
    Promise.resolve(p).then(finish, finish);
  }

  function updateOnline() {
    if (!S || !S.page) return;
    var st = S.tabs[S.tab];
    var off = !S.online;
    if (S.banner) S.banner.hidden = !off;
    S.page.classList.toggle('is-offline', off);
    if (!off && st && st.error && !st.loading && S.view === 'list') loadTab(S.tab, true);
  }

  function bindScrollAndTouch() {
    if (!S || !S.wrap) return;
    var sc = S.wrap;
    S.scrollHandler = function () {
      if (!S || S.view !== 'list') return;
      if (S.raf) return;
      S.raf = requestAnimationFrame(function () {
        if (!S) return;
        S.raf = 0;
        layoutList(false);
        maybeLoadMore();
      });
    };
    sc.addEventListener('scroll', S.scrollHandler, { passive: true });
    S.cleanup.push(function () { if (sc) sc.removeEventListener('scroll', S.scrollHandler); });

    function readTouch(e) { return e.touches && e.touches[0] ? e.touches[0] : null; }
    S.touchStart = function (e) {
      if (!S || S.view !== 'list' || S.refreshing) { if (S) S.pull.active = false; return; }
      if (sc.scrollTop > 0) { S.pull.active = false; return; }
      var t = readTouch(e);
      if (!t) return;
      S.pull = { active: true, startY: t.clientY, delta: 0 };
    };
    S.touchMove = function (e) {
      if (!S || !S.pull || !S.pull.active) return;
      if (sc.scrollTop > 0) { S.pull.active = false; setPull(0); return; }
      var t = readTouch(e);
      if (!t) return;
      var d = t.clientY - S.pull.startY;
      if (d <= 0) { S.pull.delta = 0; setPull(0); return; }
      S.pull.delta = Math.min(96, d * 0.55);
      setPull(S.pull.delta);
    };
    S.touchEnd = function () {
      if (!S || !S.pull || !S.pull.active) return;
      var d = S.pull.delta || 0;
      S.pull.active = false;
      S.pull.delta = 0;
      setPull(0);
      if (d >= PULL_THRESHOLD) refreshActive(true);
    };
    sc.addEventListener('touchstart', S.touchStart, { passive: true });
    sc.addEventListener('touchmove', S.touchMove, { passive: true });
    sc.addEventListener('touchend', S.touchEnd, { passive: true });
    sc.addEventListener('touchcancel', S.touchEnd, { passive: true });
    S.cleanup.push(function () {
      if (S && S.wrap === sc) {
        sc.removeEventListener('touchstart', S.touchStart);
        sc.removeEventListener('touchmove', S.touchMove);
        sc.removeEventListener('touchend', S.touchEnd);
        sc.removeEventListener('touchcancel', S.touchEnd);
      }
    });
  }

  function setPull(px) {
    if (!S || !S.page) return;
    S.page.style.setProperty('--feed-pull', Math.max(0, Math.round(px)) + 'px');
    S.page.classList.toggle('pulling', px > 2);
  }

  function buildShell() {
    var wrap = S.wrap;
    var page = el('div', 'feed-page');
    var pull = el('div', 'feed-pull');
    pull.setAttribute('aria-hidden', 'true');
    pull.innerHTML = icon('refresh-cw');
    pull.appendChild(el('span', '', 'برای بازآوری بکشید'));

    var top = el('div', 'feed-top');
    var tabs = el('div', 'feed-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'زبانه‌های فید');
    FEED_TABS.forEach(function (t) {
      var b = el('button', 'feed-tab');
      b.type = 'button';
      b.id = 'feed-tab-' + t.id;
      b.dataset.tab = t.id;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-controls', 'feed-content');
      b.setAttribute('aria-selected', 'false');
      b.textContent = t.label;
      b.onclick = function () { switchTab(t.id); };
      b.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        var idx = FEED_TABS.findIndex(function (x) { return x.id === S.tab; });
        var dir = e.key === 'ArrowRight' ? 1 : -1;
        var next = FEED_TABS[(idx + dir + FEED_TABS.length) % FEED_TABS.length];
        switchTab(next.id);
        var nb = S.tabsEl && S.tabsEl.querySelector('.feed-tab[data-tab="' + next.id + '"]');
        if (nb) nb.focus();
      });
      tabs.appendChild(b);
    });
    var refresh = el('button', 'feed-icon-btn feed-refresh');
    refresh.type = 'button';
    refresh.setAttribute('aria-label', 'بازآوری فید');
    refresh.title = 'بازآوری فید';
    refresh.innerHTML = icon('refresh-cw');
    refresh.onclick = function () { refreshActive(false); };
    top.append(tabs, refresh);

    var banner = el('div', 'feed-banner');
    banner.hidden = true;
    banner.setAttribute('role', 'status');
    banner.innerHTML = icon('wifi-off');
    banner.appendChild(el('span', '', 'آفلاین هستید — پست‌های ذخیره‌شده نمایش داده می‌شوند و ارسال ممکن نیست.'));

    var host = el('div', 'feed-content');
    host.id = 'feed-content';
    host.setAttribute('role', 'tabpanel');

    var fab = el('button', 'feed-fab');
    fab.type = 'button';
    fab.setAttribute('aria-label', 'نوشتن پست جدید');
    fab.innerHTML = icon('square-pen');
    fab.appendChild(el('span', '', 'نوشتن'));
    fab.onclick = function () { openComposer({}); };

    page.append(pull, top, banner, host, fab);
    wrap.appendChild(page);
    S.page = page; S.tabsEl = tabs; S.refreshBtn = refresh; S.banner = banner;
    S.host = host; S.fab = fab;
    paint(page);
  }

  /* ───────────────────────────── composer ───────────────────────────── */
  function bumpReplyCount(postId) {
    if (!S || !postId) return;
    var post = null;
    Object.keys(S.tabs).forEach(function (k) {
      S.tabs[k].posts.forEach(function (p) { if (p.id === postId) { p.replies = (p.replies || 0) + 1; post = p; } });
    });
    if (S.view === 'list' && S.win && post) {
      var cards = S.win.querySelectorAll('.feed-card');
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].dataset.postId === postId) syncActions(cards[i], post);
      }
    }
    if (S.view === 'profile' && S.profile && S.profile.data) {
      var pp = S.profile.data.posts || [];
      pp.forEach(function (p) { if (p.id === postId) { p.replies = (p.replies || 0) + 1; } });
      var host = S.host;
      if (host) {
        var c2 = host.querySelector('.feed-card[data-post-id="' + postId + '"]');
        if (c2) syncActions(c2, pp.filter(function (x) { return x.id === postId; })[0]);
      }
    }
  }

  function trapFocus(ov, onEscape) {
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); onEscape(); return; }
      if (e.key !== 'Tab') return;
      var f = ov.querySelectorAll('button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])');
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    return function () { document.removeEventListener('keydown', onKey); };
  }

  function openComposer(opts) {
    opts = opts || {};
    if (S && (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      say('آفلاین هستید — ارسال پست ممکن نیست', 'error');
      return;
    }
    var replyObj = opts.replyTo || null;
    var replyId = replyObj ? (replyObj.id || null) : null;
    var replyName = replyObj && replyObj.author ? (replyObj.author.displayName || replyObj.author.username) : '';
    var image = null;
    var doc = null;
    var uploading = false;
    var sending = false;

    var ov = el('div', 'feed-modal');
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', replyId ? 'پاسخ به پست' : 'نوشتن پست جدید');

    var sheet = el('div', 'feed-sheet feed-composer');
    var head = el('div', 'feed-sheet-head');
    var title = el('h3', 'feed-sheet-title', replyId ? (replyName ? 'پاسخ به ' + replyName : 'پاسخ به پست') : 'نوشتن پست جدید');
    var closeBtn = el('button', 'feed-icon-btn');
    closeBtn.type = 'button'; closeBtn.setAttribute('aria-label', 'بستن'); closeBtn.innerHTML = icon('x');
    head.append(title, closeBtn);

    var body = el('div', 'feed-composer-body');

    if (replyObj && replyObj.text) {
      var quote = el('div', 'feed-reply-preview');
      var qa = el('span', 'feed-reply-to', replyName ? '@' + (replyObj.author.username || '') : '');
      var qt = el('span', 'feed-reply-quote', String(replyObj.text).slice(0, 140));
      quote.append(qa, qt);
      body.appendChild(quote);
    }

    var ta = document.createElement('textarea');
    ta.className = 'feed-textarea';
    ta.rows = 5;
    ta.maxLength = MAX_LEN;
    ta.placeholder = replyId ? 'پاسخ خود را بنویسید…' : 'چه خبر؟ حداکثر ۵۰۰ کاراکتر';
    ta.setAttribute('aria-label', replyId ? 'متن پاسخ' : 'متن پست');
    ta.dir = 'auto';
    body.appendChild(ta);

    var meta = el('div', 'feed-compose-meta');
    var counter = el('span', 'feed-counter');
    var hint = el('span', 'feed-compose-hint', 'متن، تصویر یا یک نوشتهٔ مارک‌داون');
    meta.append(hint, counter);
    body.appendChild(meta);

    var imgPrev = el('div', 'feed-attach-preview');
    imgPrev.hidden = true;
    var imgEl = document.createElement('img');
    imgEl.alt = 'پیش‌نمایش تصویر';
    imgEl.decoding = 'async';
    var imgRemove = el('button', 'feed-attach-remove');
    imgRemove.type = 'button'; imgRemove.setAttribute('aria-label', 'حذف تصویر'); imgRemove.innerHTML = icon('x');
    var imgState = el('span', 'feed-attach-state');
    imgPrev.append(imgEl, imgRemove, imgState);
    body.appendChild(imgPrev);

    var docChip = el('div', 'feed-doc-chip');
    docChip.hidden = true;
    var docChipIc = el('span', 'feed-doc-chip-ic'); docChipIc.innerHTML = icon('file-text');
    var docChipName = el('span', 'feed-doc-chip-name');
    var docChipRemove = el('button', 'feed-attach-remove');
    docChipRemove.type = 'button'; docChipRemove.setAttribute('aria-label', 'حذف نوشته'); docChipRemove.innerHTML = icon('x');
    docChip.append(docChipIc, docChipName, docChipRemove);
    body.appendChild(docChip);

    var tools = el('div', 'feed-compose-tools');
    var imgTool = el('button', 'feed-tool-btn');
    imgTool.type = 'button'; imgTool.innerHTML = icon('image');
    imgTool.appendChild(el('span', '', 'تصویر'));
    var fileIn = document.createElement('input');
    fileIn.type = 'file';
    fileIn.accept = 'image/jpeg,image/png,image/webp,image/gif';
    fileIn.className = 'feed-file-input';
    fileIn.setAttribute('aria-hidden', 'true');
    fileIn.tabIndex = -1;
    imgTool.onclick = function () { if (uploading || sending) return; try { fileIn.value = ''; fileIn.click(); } catch (e) {} };
    var docTool = el('button', 'feed-tool-btn');
    docTool.type = 'button'; docTool.innerHTML = icon('file-text');
    docTool.appendChild(el('span', '', 'نوشته'));
    var polishTool = el('button', 'feed-tool-btn');
    polishTool.type = 'button'; polishTool.id = 'feed-smart-polish'; polishTool.innerHTML = icon('sparkles');
    polishTool.appendChild(el('span', '', 'ویرایش متن'));
    polishTool.title = 'ویرایش نگارشی روی دستگاه';
    polishTool.setAttribute('aria-label', 'ویرایش نگارشی متن روی دستگاه');
    polishTool.onclick = function () {
      if (uploading || sending) return;
      var src = ta.value.trim();
      if (!src) { say('اول متنی برای ویرایش بنویس', 'info'); ta.focus(); return; }
      if (!window.VXSmart || typeof window.VXSmart.polish !== 'function') { say('ویرایشگر محلی آماده نیست', 'error'); return; }
      polishTool.disabled = true; polishTool.classList.add('is-busy');
      window.VXSmart.polish(src).then(function (res) {
        polishTool.disabled = false; polishTool.classList.remove('is-busy');
        if (!res || typeof res.text !== 'string' || !res.text) { say('متنی برای ویرایش نبود', 'info'); return; }
        ta.value = res.text.slice(0, MAX_LEN);
        try { ta.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
        updateCounter();
        say(res.changed ? 'متن روی دستگاه ویرایش شد' : 'متن از قبل مرتب بود', 'success');
        try { ta.focus(); } catch (e) {}
      }).catch(function () {
        polishTool.disabled = false; polishTool.classList.remove('is-busy');
        say('ویرایش محلی انجام نشد', 'error');
      });
    };
    tools.append(imgTool, docTool, polishTool, fileIn);
    body.appendChild(tools);

    var docPick = el('div', 'feed-docpick');
    docPick.hidden = true;
    var pickHead = el('div', 'feed-docpick-head');
    var pickBack = el('button', 'feed-icon-btn');
    pickBack.type = 'button'; pickBack.setAttribute('aria-label', 'بازگشت به نوشتن'); pickBack.innerHTML = icon('chevron-right');
    var pickTitle = el('span', 'feed-docpick-title', 'انتخاب نوشته');
    pickHead.append(pickBack, pickTitle);
    var pickList = el('div', 'feed-docpick-list');
    docPick.append(pickHead, pickList);
    sheet.append(head, body, docPick);

    var foot = el('div', 'feed-sheet-foot');
    var cancelBtn = el('button', 'feed-ghost-btn', 'انصراف');
    cancelBtn.type = 'button';
    var sendBtn = el('button', 'feed-primary-btn');
    sendBtn.type = 'button';
    sendBtn.innerHTML = icon('send');
    sendBtn.appendChild(el('span', '', replyId ? 'ارسال پاسخ' : 'انتشار پست'));
    foot.append(cancelBtn, sendBtn);
    sheet.appendChild(foot);
    ov.appendChild(sheet);

    function updateCounter() {
      var n = ta.value.length;
      counter.textContent = fmtNum(n) + ' / ' + fmtNum(MAX_LEN);
      counter.classList.toggle('is-near', n >= 450 && n < MAX_LEN);
      counter.classList.toggle('is-over', n > MAX_LEN);
      updateSend();
    }
    function updateSend() {
      var has = ta.value.trim().length > 0 || !!image || !!doc;
      sendBtn.disabled = !has || uploading || sending;
    }
    function showImage() {
      if (!image) { imgPrev.hidden = true; imgEl.removeAttribute('src'); return; }
      imgPrev.hidden = false;
      imgEl.src = image;
      imgState.textContent = uploading ? 'در حال بارگذاری…' : '';
      imgRemove.hidden = uploading;
    }
    function showDoc() {
      if (!doc) { docChip.hidden = true; docChipName.textContent = ''; return; }
      docChip.hidden = false;
      docChipName.textContent = doc.title || 'بدون عنوان';
    }
    function renderDocList(docs) {
      clearNode(pickList);
      if (!docs.length) {
        pickList.appendChild(el('div', 'feed-docpick-empty', 'هنوز نوشته‌ای ندارید. از بخش «نوشته‌ها» یک سند مارک‌داون بسازید و بعد به پست ضمیمه کنید.'));
        return;
      }
      docs.forEach(function (d) {
        var b = el('button', 'feed-docpick-row');
        b.type = 'button';
        var ic = el('span', 'feed-docpick-ic'); ic.innerHTML = icon('file-text');
        var tx = el('span', 'feed-docpick-tx');
        tx.appendChild(el('span', 'feed-docpick-row-t', d.title || 'بدون عنوان'));
        if (d.summary) tx.appendChild(el('span', 'feed-docpick-row-s', String(d.summary).slice(0, 90)));
        b.append(ic, tx);
        b.onclick = function () {
          doc = { id: d.id, title: d.title || 'بدون عنوان' };
          showDoc();
          hideDocPicker();
          updateSend();
        };
        pickList.appendChild(b);
      });
      paint(pickList);
    }
    function openDocPicker() {
      docPick.hidden = false;
      clearNode(pickList);
      pickList.appendChild(el('div', 'feed-docpick-loading', 'در حال دریافت نوشته‌ها…'));
      apiCall('/api/docs').then(function (res) {
        if (!ov.isConnected) return;
        if (!res.ok) {
          clearNode(pickList);
          var box = el('div', 'feed-docpick-empty');
          box.appendChild(el('span', '', res.data.error || 'دریافت نوشته‌ها ناموفق بود'));
          var r = el('button', 'feed-ghost-btn');
          r.type = 'button'; r.textContent = 'تلاش دوباره';
          r.onclick = openDocPicker;
          box.appendChild(r);
          pickList.appendChild(box);
          return;
        }
        renderDocList(Array.isArray(res.data.docs) ? res.data.docs : []);
      }).catch(function () {
        if (!ov.isConnected) return;
        clearNode(pickList);
        pickList.appendChild(el('div', 'feed-docpick-empty', 'ارتباط برقرار نشد — دوباره تلاش کنید.'));
      });
    }
    function hideDocPicker() { docPick.hidden = true; }

    imgTool.onclick = function () { showDocPickerGuard(); if (uploading || sending) return; try { fileIn.value = ''; fileIn.click(); } catch (e) {} };
    function showDocPickerGuard() { hideDocPicker(); }
    docTool.onclick = function () { if (uploading || sending) return; openDocPicker(); };
    pickBack.onclick = hideDocPicker;

    fileIn.addEventListener('change', function () {
      var f = fileIn.files && fileIn.files[0];
      if (!f) return;
      if (!/^image\/(jpeg|png|webp|gif)$/i.test(f.type || '')) { say('فقط تصویر JPEG، PNG، WebP یا GIF مجاز است', 'error'); return; }
      if (f.size > 8 * 1024 * 1024) { say('حجم تصویر باید کمتر از ۸ مگابایت باشد', 'error'); return; }
      uploading = true;
      showImage();
      imgPrev.hidden = false;
      imgState.textContent = 'در حال بارگذاری…';
      updateSend();
      var fd = new FormData();
      fd.append('file', f);
      fetch('/api/upload', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token() },
        body: fd,
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d || {} }; });
      }).then(function (res) {
        uploading = false;
        if (!ov.isConnected) return;
        if (!res.ok || !res.data.url) {
          image = null;
          showImage();
          imgState.textContent = '';
          say(res.data.error || 'بارگذاری تصویر ناموفق بود', 'error');
          updateSend();
          return;
        }
        image = res.data.url;
        showImage();
        updateSend();
      }).catch(function () {
        uploading = false;
        if (!ov.isConnected) return;
        image = null;
        showImage();
        imgState.textContent = '';
        say('بارگذاری تصویر ناموفق بود — اتصال را بررسی کنید', 'error');
        updateSend();
      });
    });

    imgRemove.onclick = function () { if (uploading) return; image = null; showImage(); updateSend(); };
    docChipRemove.onclick = function () { doc = null; showDoc(); updateSend(); };

    var untrap;
    function close() {
      if (untrap) untrap();
      ov.remove();
      if (opts.onClose) { try { opts.onClose(); } catch (e) {} }
    }
    closeBtn.onclick = close;
    cancelBtn.onclick = close;
    ov.onclick = function (e) { if (e.target === ov) close(); };
    untrap = trapFocus(ov, function () {
      if (!docPick.hidden) { hideDocPicker(); return; }
      close();
    });

    ta.addEventListener('input', updateCounter);
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submit(); }
    });

    function submit() {
      if (sending || uploading) return;
      var text = ta.value.trim();
      if (text.length > MAX_LEN) { say('متن پست حداکثر ۵۰۰ کاراکتر است', 'error'); return; }
      if (!text && !image && !doc) { say('متن پست خالی است', 'error'); return; }
      sending = true;
      sendBtn.disabled = true;
      sendBtn.classList.add('is-busy');
      sendBtn.querySelector('span').textContent = 'در حال ارسال…';
      var payload = { text: text };
      if (image) payload.image = image;
      if (doc) payload.docId = doc.id;
      if (replyId) payload.replyTo = replyId;
      apiCall('/api/feed/posts', { method: 'POST', body: payload }).then(function (res) {
        sending = false;
        sendBtn.classList.remove('is-busy');
        sendBtn.querySelector('span').textContent = replyId ? 'ارسال پاسخ' : 'انتشار پست';
        if (!res.ok) {
          say(res.data.error || 'ارسال پست ناموفق بود', 'error');
          updateSend();
          return;
        }
        var post = res.data.post;
        say(replyId ? 'پاسخ ارسال شد' : 'پست منتشر شد', 'success');
        close();
        if (replyId) bumpReplyCount(replyId);
        if (S && S.view === 'list' && !replyId && post) {
          ['foryou', 'following'].forEach(function (k) {
            var st = S.tabs[k];
            if (!st || !st.loaded) return;
            if (st.posts.some(function (x) { return x.id === post.id; })) return;
            if (k === 'following' && post.author && !isSelf(post.author.username)) return;
            st.posts.unshift(post);
            st.scrollTop = 0;
          });
          renderListContent();
          if (S.wrap) S.wrap.scrollTop = 0;
        }
        if (opts.onDone) { try { opts.onDone(post); } catch (e) {} }
      }).catch(function () {
        sending = false;
        sendBtn.classList.remove('is-busy');
        sendBtn.querySelector('span').textContent = replyId ? 'ارسال پاسخ' : 'انتشار پست';
        say('ارسال پست ناموفق بود — اتصال را بررسی کنید', 'error');
        updateSend();
      });
    }
    sendBtn.onclick = submit;

    document.body.appendChild(ov);
    paint(ov);
    updateCounter();
    setTimeout(function () { try { ta.focus(); } catch (e) {} }, 30);
  }

  /* ───────────────────────────── thread view ───────────────────────────── */
  function subhead(title, backFn) {
    var bar = el('div', 'feed-subhead');
    var b = el('button', 'feed-icon-btn feed-back-btn');
    b.type = 'button';
    b.setAttribute('aria-label', 'بازگشت');
    b.innerHTML = icon('chevron-right');
    b.onclick = backFn;
    bar.append(b, el('h3', 'feed-subhead-title', title));
    return bar;
  }

  function renderThread() {
    if (!S || S.view !== 'thread') return;
    clearNode(S.host);
    if (S.page) S.page.classList.add('in-thread');
    var th = S.thread;
    var page = el('div', 'feed-subpage');
    page.appendChild(subhead('گفت‌وگو', backToList));
    if (!th) return;
    if (th.loading) {
      var sk = skeletonList();
      page.appendChild(sk);
      S.host.appendChild(page);
      return;
    }
    if (th.error) {
      page.appendChild(stateBox('alert-triangle', 'دریافت گفت‌وگو ناموفق بود', th.error, 'تلاش دوباره', 'refresh-cw', function () { reloadThread(); }));
      S.host.appendChild(page);
      return;
    }
    var data = th.data || {};
    var root = data.root;
    if (!root) {
      page.appendChild(stateBox('message-square', 'پست پیدا نشد', 'ممکن است حذف شده باشد.', 'بازگشت به فید', 'chevron-right', backToList));
      S.host.appendChild(page);
      return;
    }
    page.appendChild(postCard(root, { variant: 'thread-root' }));
    var replies = Array.isArray(data.replies) ? data.replies : [];
    var headRow = el('div', 'feed-thread-head');
    headRow.appendChild(el('span', 'feed-thread-title', 'پاسخ‌ها'));
    headRow.appendChild(el('span', 'feed-thread-count', fmtNum(replies.length)));
    page.appendChild(headRow);
    if (replies.length) {
      var list = el('div', 'feed-thread-replies');
      replies.forEach(function (r) { list.appendChild(postCard(r, { variant: 'thread-reply' + (data.focus === r.id ? ' is-focus' : '') })); });
      page.appendChild(list);
    } else {
      page.appendChild(stateBox('message-circle', 'هنوز پاسخی نیست', 'اولین نفر باشید و به این پست پاسخ دهید.', 'پاسخ بده', 'message-circle', function () { openComposer({ replyTo: root, onDone: function () { reloadThread(); } }); }));
    }
    var cta = el('button', 'feed-reply-cta');
    cta.type = 'button';
    cta.innerHTML = icon('message-circle');
    cta.appendChild(el('span', '', 'پاسخ به این پست'));
    cta.onclick = function () { openComposer({ replyTo: root, onDone: function () { reloadThread(); } }); };
    var ctaWrap = el('div', 'feed-reply-cta-wrap');
    ctaWrap.appendChild(cta);
    page.appendChild(ctaWrap);
    S.host.appendChild(page);
    paint(S.host);
    if (data.focus) {
      var f = S.host.querySelector('.feed-card.is-focus');
      if (f && f.scrollIntoView) {
        try { f.scrollIntoView({ block: 'center', behavior: 'auto' }); } catch (e) { f.scrollIntoView(); }
      }
    }
  }

  function reloadThread() {
    if (!S || !S.thread) return;
    var id = S.thread.id;
    var prev = S.thread.data;
    S.thread = { loading: true, id: id, data: prev, error: null };
    renderThread();
    apiCall('/api/feed/posts/' + encodeURIComponent(id)).then(function (res) {
      if (!S || S.view !== 'thread' || !S.thread || S.thread.id !== id) return;
      if (!res.ok) { S.thread.loading = false; S.thread.error = res.data.error || 'دریافت گفت‌وگو ناموفق بود'; renderThread(); return; }
      S.thread.loading = false; S.thread.data = res.data; S.thread.error = null;
      renderThread();
    }).catch(function () {
      if (!S || S.view !== 'thread' || !S.thread || S.thread.id !== id) return;
      S.thread.loading = false;
      S.thread.error = (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'آفلاین هستید — اتصال اینترنت را بررسی کنید' : 'ارتباط با سرور برقرار نشد';
      renderThread();
    });
  }

  function openThread(id, opts) {
    if (!S || !id) return;
    opts = opts || {};
    if (S.view === 'list' && S.wrap) S.prevScroll = S.wrap.scrollTop;
    S.view = 'thread';
    S.thread = { loading: true, id: id, data: null, error: null };
    if (S.wrap) S.wrap.scrollTop = 0;
    renderThread();
    apiCall('/api/feed/posts/' + encodeURIComponent(id)).then(function (res) {
      if (!S || S.view !== 'thread' || !S.thread || S.thread.id !== id) return;
      if (!res.ok) { S.thread.loading = false; S.thread.error = res.data.error || 'پست پیدا نشد'; renderThread(); return; }
      S.thread.loading = false; S.thread.data = res.data; S.thread.error = null;
      renderThread();
    }).catch(function () {
      if (!S || S.view !== 'thread' || !S.thread || S.thread.id !== id) return;
      S.thread.loading = false;
      S.thread.error = (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'آفلاین هستید — اتصال اینترنت را بررسی کنید' : 'ارتباط با سرور برقرار نشد';
      renderThread();
    });
  }

  function backToList() {
    if (!S) return;
    S.view = 'list';
    S.thread = null;
    if (S.page) S.page.classList.remove('in-thread');
    renderListContent();
    var target = S.prevScroll || 0;
    if (S.wrap) {
      S.wrap.scrollTop = target;
      requestAnimationFrame(function () { if (S && S.wrap && S.view === 'list') { S.wrap.scrollTop = target; layoutList(false); } });
    }
  }

  /* ───────────────────────────── profile view ───────────────────────────── */
  function renderProfile() {
    if (!S || S.view !== 'profile') return;
    clearNode(S.host);
    if (S.page) S.page.classList.add('in-thread');
    var pr = S.profile;
    if (!pr) return;
    var page = el('div', 'feed-subpage');
    page.appendChild(subhead(pr.username ? '@' + pr.username : 'پروفایل', backFromProfile));
    if (pr.loading && !pr.data) {
      var wrapSk = el('div', 'feed-profile-skel');
      wrapSk.innerHTML = '<div class="skeleton feed-prof-sk-av"></div><div class="skeleton feed-sk-line w40"></div><div class="skeleton feed-sk-line w60"></div><div class="skeleton feed-sk-line"></div>';
      page.appendChild(wrapSk);
      S.host.appendChild(page);
      paint(S.host);
      return;
    }
    if (pr.error) {
      page.appendChild(stateBox('alert-triangle', 'دریافت پروفایل ناموفق بود', pr.error, 'تلاش دوباره', 'refresh-cw', function () { openProfile(pr.username, true); }));
      S.host.appendChild(page);
      return;
    }
    var data = pr.data || {};
    var user = data.user || {};
    var counts = data.counts || {};
    var card = el('section', 'feed-profile');
    var top = el('div', 'feed-profile-top');
    var avWrap = el('div', 'feed-profile-av');
    avWrap.appendChild(avNode(user, 'lg'));
    var names = el('div', 'feed-profile-names');
    var nameRow = el('div', 'feed-profile-name-row');
    nameRow.appendChild(el('span', 'feed-profile-name', user.displayName || user.username || 'کاربر'));
    if (user.verified) nameRow.appendChild(verifiedNode());
    names.append(nameRow, el('span', 'feed-handle', '@' + (user.username || '')));
    top.append(avWrap, names);
    card.appendChild(top);
    var bio = el('p', 'feed-profile-bio' + (user.bio ? '' : ' is-empty'), user.bio || 'بیوگرافی ثبت نشده است.');
    bio.dir = 'auto';
    card.appendChild(bio);
    var stats = el('div', 'feed-profile-stats');
    [['posts', 'پست'], ['followers', 'دنبال‌کننده'], ['following', 'دنبال‌شونده']].forEach(function (m) {
      var s = el('div', 'feed-profile-stat');
      s.appendChild(el('span', 'feed-profile-stat-n', fmtNum(counts[m[0]] || 0)));
      s.appendChild(el('span', 'feed-profile-stat-l', m[1]));
      stats.appendChild(s);
    });
    card.appendChild(stats);
    var actions = el('div', 'feed-profile-actions');
    if (!data.isSelf) {
      if (data.isBlocked) {
        var ub = el('button', 'feed-primary-btn');
        ub.type = 'button'; ub.innerHTML = icon('ban');
        ub.appendChild(el('span', '', 'رفع مسدودیت'));
        ub.onclick = function () {
          apiCall('/api/feed/users/' + encodeURIComponent(pr.username) + '/block', { method: 'POST' }).then(function (res) {
            if (!res.ok) { say(res.data.error || 'انجام نشد', 'error'); return; }
            say('رفع مسدودیت انجام شد', 'success');
            openProfile(pr.username, true);
          }).catch(function () { say('اتصال برقرار نشد — دوباره تلاش کنید', 'error'); });
        };
        actions.appendChild(ub);
      } else {
        var fb = el('button', 'feed-primary-btn' + (data.isFollowing ? ' is-secondary' : ''));
        fb.type = 'button';
        fb.innerHTML = icon(data.isFollowing ? 'check' : 'user-plus');
        fb.appendChild(el('span', '', data.isFollowing ? 'دنبال می‌کنید' : 'دنبال کردن'));
        fb.setAttribute('aria-pressed', data.isFollowing ? 'true' : 'false');
        fb.onclick = function () {
          fb.disabled = true;
          apiCall('/api/feed/users/' + encodeURIComponent(pr.username) + '/follow', { method: 'POST' }).then(function (res) {
            if (!res.ok) { fb.disabled = false; say(res.data.error || 'انجام نشد', 'error'); return; }
            data.isFollowing = !!res.data.following;
            if (data.counts) data.counts.followers = res.data.followers || 0;
            say(data.isFollowing ? 'دنبال کردن انجام شد' : 'دنبال کردن لغو شد', 'success');
            renderProfile();
          }).catch(function () { fb.disabled = false; say('اتصال برقرار نشد — دوباره تلاش کنید', 'error'); });
        };
        actions.appendChild(fb);
        var mb = el('button', 'feed-ghost-btn feed-profile-mini');
        mb.type = 'button';
        mb.innerHTML = icon(data.isMuted ? 'volume-2' : 'volume-x');
        mb.appendChild(el('span', '', data.isMuted ? 'لغو بی‌صدا' : 'بی‌صدا'));
        mb.setAttribute('aria-pressed', data.isMuted ? 'true' : 'false');
        mb.onclick = function () {
          apiCall('/api/feed/users/' + encodeURIComponent(pr.username) + '/mute', { method: 'POST' }).then(function (res) {
            if (!res.ok) { say(res.data.error || 'انجام نشد', 'error'); return; }
            data.isMuted = !!res.data.muted;
            say(data.isMuted ? 'این کاربر بی‌صدا شد' : 'بی‌صدا کردن لغو شد', 'success');
            renderProfile();
          }).catch(function () { say('اتصال برقرار نشد — دوباره تلاش کنید', 'error'); });
        };
        actions.appendChild(mb);
        var bb = el('button', 'feed-ghost-btn feed-profile-mini is-danger');
        bb.type = 'button';
        bb.innerHTML = icon('ban');
        bb.appendChild(el('span', '', 'مسدود کردن'));
        bb.onclick = function () { toggleBlock({ author: { username: pr.username } }); };
        actions.appendChild(bb);
      }
    } else {
      var nb = el('button', 'feed-primary-btn');
      nb.type = 'button'; nb.innerHTML = icon('square-pen');
      nb.appendChild(el('span', '', 'پست جدید'));
      nb.onclick = function () { openComposer({}); };
      actions.appendChild(nb);
    }
    card.appendChild(actions);
    page.appendChild(card);

    var headRow = el('div', 'feed-thread-head');
    headRow.appendChild(el('span', 'feed-thread-title', data.isSelf ? 'پست‌های من' : 'پست‌ها'));
    headRow.appendChild(el('span', 'feed-thread-count', fmtNum(counts.posts || 0)));
    page.appendChild(headRow);
    var posts = Array.isArray(data.posts) ? data.posts : [];
    if (data.isBlocked) {
      page.appendChild(stateBox('ban', 'این کاربر مسدود شده است', 'برای دیدن پست‌ها ابتدا مسدودیت را بردارید.', 'رفع مسدودیت', 'ban', function () {
        apiCall('/api/feed/users/' + encodeURIComponent(pr.username) + '/block', { method: 'POST' }).then(function (res) {
          if (res.ok) { say('رفع مسدودیت انجام شد', 'success'); openProfile(pr.username, true); }
        }).catch(function () { say('اتصال برقرار نشد', 'error'); });
      }));
    } else if (!posts.length) {
      page.appendChild(stateBox('message-square', 'هنوز پستی منتشر نشده', data.isSelf ? 'اولین پست خود را بنویسید.' : 'وقتی این کاربر پست بگذارد این‌جا نمایش داده می‌شود.', data.isSelf ? 'نوشتن پست' : null, 'square-pen', function () { openComposer({}); }));
    } else {
      var list = el('div', 'feed-profile-posts');
      posts.forEach(function (p) { list.appendChild(postCard(p, { variant: 'profile-post' })); });
      page.appendChild(list);
    }
    S.host.appendChild(page);
    paint(S.host);
  }

  function openProfile(username, keep) {
    if (!S || !username) return;
    if (!keep) {
      if (S.view === 'list' && S.wrap) S.prevScroll = S.wrap.scrollTop;
      S.returnView = S.view === 'thread' ? 'thread' : (S.view === 'profile' ? (S.returnView || 'list') : 'list');
    }
    S.view = 'profile';
    S.profile = { loading: true, username: username, data: (S.profile && S.profile.username === username) ? S.profile.data : null, error: null };
    if (!keep && S.wrap) S.wrap.scrollTop = 0;
    renderProfile();
    apiCall('/api/feed/users/' + encodeURIComponent(username)).then(function (res) {
      if (!S || S.view !== 'profile' || !S.profile || S.profile.username !== username) return;
      if (!res.ok) { S.profile.loading = false; S.profile.error = res.data.error || 'کاربر یافت نشد'; renderProfile(); return; }
      S.profile.loading = false; S.profile.data = res.data; S.profile.error = null;
      renderProfile();
    }).catch(function () {
      if (!S || S.view !== 'profile' || !S.profile || S.profile.username !== username) return;
      S.profile.loading = false;
      S.profile.error = (typeof navigator !== 'undefined' && navigator.onLine === false) ? 'آفلاین هستید — اتصال اینترنت را بررسی کنید' : 'ارتباط با سرور برقرار نشد';
      renderProfile();
    });
  }

  function backFromProfile() {
    if (!S) return;
    if (S.returnView === 'thread' && S.thread) {
      S.view = 'thread';
      S.returnView = null;
      renderThread();
      return;
    }
    backToList();
  }

  /* ───────────────────────────── public mount ───────────────────────────── */
  function renderFeed(wrap) {
    if (!wrap) return;
    if (S && S.cleanup) { try { S.cleanup.forEach(function (fn) { fn(); }); } catch (e) {} }
    if (S && S.ro) { try { S.ro.disconnect(); } catch (e) {} }
    S = freshState();
    S.wrap = wrap;
    buildShell();
    updateTabs();
    updateOnline();
    bindScrollAndTouch();
    loadTab(S.tab, true);
    var initialPost = null;
    try {
      var u = new URLSearchParams(location.search);
      if (u.get('view') === 'feed' && u.get('post')) initialPost = u.get('post');
    } catch (e) {}
    if (initialPost) openThread(initialPost);
    else if (pendingPost) { var pp = pendingPost; pendingPost = null; openThread(pp); }
    paint(S.page);
  }

  function destroy() {
    if (!S) return;
    try { if (S.cleanup) S.cleanup.forEach(function (fn) { fn(); }); } catch (e) {}
    try { if (S.ro) S.ro.disconnect(); } catch (e) {}
    if (S.raf) cancelAnimationFrame(S.raf);
    if (S.measureRaf) cancelAnimationFrame(S.measureRaf);
    S = null;
  }

  window.addEventListener('online', function () {
    if (!S) return;
    S.online = true;
    if (S.page && S.page.isConnected) {
      updateOnline();
      if (S.view === 'list') {
        var st = S.tabs[S.tab];
        if (st.error || !st.loaded) loadTab(S.tab, true);
      }
    }
  });
  window.addEventListener('offline', function () {
    if (!S) return;
    S.online = false;
    if (S.page && S.page.isConnected) updateOnline();
  });

  function openPost(id) {
    if (!id) return;
    if (S) { openThread(id); return; }
    pendingPost = id;
  }

  window.VXFeed = { render: renderFeed, destroy: destroy, openPost: openPost };
})();
