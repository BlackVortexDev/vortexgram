/* VortexGram — Stage 19 (Phase 2): bot profile sheet (Telegram IA, VortexGram
   Liquid Glass skin). Shows only backend-supported data: short description,
   description, command list, deep link, group permissions, start/stop state.
   «شروع» / «راه‌اندازی مجدد» calls POST /api/bots/:username/start, then opens
   the DM; «توقف ربات» calls POST /api/bots/:username/stop. */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';

  function getState() {
    try { if (typeof state !== 'undefined' && state) return state; } catch (e) {}
    return window.state || {};
  }
  function token() {
    var s = getState();
    if (s && s.token) return s.token;
    try { return localStorage.getItem('ft_token') || ''; } catch (e) { return ''; }
  }
  function storedMe() {
    try { return JSON.parse(localStorage.getItem('ft_me') || '{}') || {}; } catch (e) { return {}; }
  }
  function meName() {
    var s = getState();
    return (s.me && s.me.username) || storedMe().username || '';
  }
  function toast(m) {
    try { if (typeof window.toast === 'function') { window.toast(String(m)); return; } } catch (e) {}
    try { if (typeof toast === 'function') { toast(String(m)); return; } } catch (e2) {}
    try { if (window.VXShared && typeof window.VXShared.toastMsg === 'function') { window.VXShared.toastMsg(String(m)); return; } } catch (e3) {}
    try { if (typeof window.toastMsg === 'function') window.toastMsg(String(m)); } catch (e4) {}
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function icon(name) {
    var i = document.createElement('i');
    i.setAttribute('data-lucide', String(name || 'info'));
    i.setAttribute('aria-hidden', 'true');
    i.className = 'icon vx-ic';
    return i;
  }
  /* Render `<i data-lucide>` placeholders into inline SVGs. The previous
     helper named itself applyIcons and recursed forever, leaving every
     topbar pill / CTA / action icon as an empty <i>. Call the global/local
     lucide shim directly instead. */
  function renderIcons(root) {
    if (!root) return;
    try {
      if (window.lucide && typeof window.lucide.createIcons === 'function') { window.lucide.createIcons(root); return; }
    } catch (e) {}
    try {
      if (typeof window.applyIcons === 'function') { window.applyIcons(root); return; }
    } catch (e2) {}
    try {
      if (typeof window.VXShared !== 'undefined' && window.VXShared && typeof window.VXShared.reloadIcons === 'function') window.VXShared.reloadIcons(root);
    } catch (e3) {}
  }
  function safeAvatar(url) {
    var s = String(url || '').trim();
    if (!s) return null;
    if (/^https?:\/\//i.test(s) || /^\/uploads\//i.test(s) || /^\/uploads\\/i.test(s) || /^data:image\//i.test(s)) return s;
    return null;
  }
  /* Stable per-bot gradient bucket — same hash as avatarEl() in app.js, so a
     bot without a photo gets a coloured initial disc (never a black/empty
     circle) in the chat list, chat header and profile sheet. */
  function avatarGradClass(name) {
    var s = String(name || '').trim() || '?';
    var h = 0;
    for (var i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
    return 'hg-' + (h % 6);
  }
  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error((d && d.error) || ('خطا (' + r.status + ')'));
        return d;
      });
    });
  }
  function getJson(url) {
    return fetch(url, { headers: { Authorization: 'Bearer ' + token() } }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error((d && d.error) || ('خطا (' + r.status + ')'));
        return d;
      });
    });
  }
  function copyText(text, okMsg) {
    var s = String(text || '');
    if (!s) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(s).then(function () { toast(okMsg || 'کپی شد'); }, function () { fallbackCopy(s, okMsg); });
    } else fallbackCopy(s, okMsg);
  }
  function fallbackCopy(text, okMsg) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      toast(okMsg || 'کپی شد');
    } catch (e) { toast('کپی ناموفق بود'); }
  }
  function deepLinkFor(username) {
    var base;
    try { base = (typeof window.vxPublicUrl === 'function') ? window.vxPublicUrl('/b/' + encodeURIComponent(username)) : (location.origin + '/b/' + encodeURIComponent(username)); } catch (e) { base = location.origin + '/b/' + encodeURIComponent(username); }
    return base;
  }

  var cur = null; /* { sheet, scrim, close, username } */

  function closeCurrent(instant) {
    if (cur && typeof cur.close === 'function') {
      try { cur.close({ instant: !!instant, skipFocus: true }); } catch (e) {}
    }
    cur = null;
  }

  function menuSafeText(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
    });
  }

  /* ── Admin-only bot key management (owner keys; never shown elsewhere) ── */
  function openBotEdit(username, parent) {
    if (typeof window.confirm !== 'function') return;
    var m = el('div', 'gm-sheet gm-sheet-centered vx-form-sheet');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-label', 'مدیریت ربات');
    var card = el('div', 'gm-sheet-card vx-form-card');
    var bar = el('div', 'vx-form-toolbar');
    var backBtn = el('button', 'gm-iconbtn');
    backBtn.type = 'button';
    backBtn.setAttribute('aria-label', 'بازگشت');
    backBtn.dataset.act = 'close';
    backBtn.appendChild(icon('chevron-right'));
    var title = el('div', 'gm-topbar-title vx-form-title', 'مدیریت ربات');
    var rotateBtn = el('button', 'vx-form-save', 'چرخاندن کلید');
    rotateBtn.type = 'button';
    rotateBtn.dataset.act = 'rotate';
    bar.appendChild(backBtn); bar.appendChild(title); bar.appendChild(rotateBtn);
    card.appendChild(bar);
    var formScroll = el('div', 'vx-form-scroll');
    formScroll.appendChild(el('div', 'vx-form-sec', 'ربات · @' + username));
    var g1 = el('div', 'vx-form-group');
    var f1 = el('div', 'vx-form-field');
    var msg = el('div', 'vx-form-help', 'چرخاندن کلید، کلید قبلی را باطل می‌کند و کلید جدید فقط یک‌بار نمایش داده می‌شود.');
    msg.id = 'bot-edit-msg';
    msg.setAttribute('role', 'status');
    msg.setAttribute('aria-live', 'polite');
    f1.appendChild(msg); g1.appendChild(f1); formScroll.appendChild(g1);
    formScroll.appendChild(el('div', 'vx-form-sec', 'خطر'));
    var g2 = el('div', 'vx-form-group is-danger');
    var revokeRow = el('div', 'vx-form-row');
    revokeRow.setAttribute('role', 'button');
    revokeRow.tabIndex = 0;
    revokeRow.dataset.act = 'revoke';
    var main = el('div', 'vx-form-row-main');
    main.appendChild(el('div', 'vx-form-row-label', 'لغو همه کلیدها'));
    main.appendChild(el('div', 'vx-form-row-sub', 'دسترسی ربات با کلیدهای فعلی قطع می‌شود.'));
    revokeRow.appendChild(main); g2.appendChild(revokeRow); formScroll.appendChild(g2);
    card.appendChild(formScroll);
    m.appendChild(card);
    document.body.appendChild(m);
    renderIcons(m);
    requestAnimationFrame(function () { m.classList.add('is-open'); });
    var returnFocus = document.activeElement;
    function close() {
      document.removeEventListener('keydown', onKey);
      m.classList.remove('is-open');
      setTimeout(function () {
        m.remove();
        if (parent && document.contains(parent)) { /* parent sheet stays */ }
        else if (returnFocus && document.contains(returnFocus)) { try { returnFocus.focus(); } catch (e) {} }
      }, 250);
    }
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
    document.addEventListener('keydown', onKey);
    m.addEventListener('click', async function (e) {
      if (e.target === m) { close(); return; }
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var act = b.dataset.act;
      if (act === 'close') { close(); return; }
      if (b.dataset.busy === '1') return;
      b.dataset.busy = '1'; b.disabled = true;
      var old = b.textContent;
      b.textContent = 'در حال انجام…';
      try {
        if (act === 'rotate') {
          var d = await postJson('/api/admin/bots/' + encodeURIComponent(username) + '/rotate-key', {});
          msg.textContent = 'کلید جدید (فقط همین یک‌بار): ' + d.apiKey + ' — ' + (d.warning || '');
        } else if (act === 'revoke') {
          var d2 = await postJson('/api/admin/bots/' + encodeURIComponent(username) + '/revoke-keys', {});
          msg.textContent = (Number(d2.revoked) || 0) + ' کلید لغو شد.';
        }
      } catch (err) {
        msg.textContent = (err && err.message) || 'خطا';
      }
      b.dataset.busy = ''; b.disabled = false; b.textContent = old;
    });
    revokeRow.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); revokeRow.click(); } });
    try { backBtn.focus(); } catch (e) {}
  }

  /* ── Add-to-group menu (VXMenu labels are innerHTML, so escape them) ──── */
  function botEligibleGroups() {
    var st = getState();
    var me = meName();
    return ((st.groups) || []).filter(function (g) {
      if (g.owner === me) return true;
      var m = (g.members || []).find(function (x) { return x && x.username === me; });
      return !!(m && (m.role === 'owner' || m.role === 'admin'));
    });
  }
  function openBotGroupMenu(botUsername, anchor, bot) {
    if (!window.VXMenu) return;
    if (bot && bot.botProfile && bot.botProfile.allowGroups === false) {
      toast('این ربات اجازهٔ افزودن به گروه‌ها و کانال‌ها را نداده است');
      return;
    }
    var groups = botEligibleGroups();
    var children = groups.length ? groups.map(function (g) {
      return {
        label: menuSafeText(g.name || 'گروه'),
        icon: 'users',
        run: async function () {
          try {
            var r = await fetch('/api/groups/' + encodeURIComponent(g.id) + '/members', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() },
              body: JSON.stringify({ username: botUsername })
            });
            var d = await r.json().catch(function () { return {}; });
            if (!r.ok) throw new Error((d && d.error) || 'خطا');
            toast('ربات به گروه اضافه شد');
          } catch (e) { toast((e && e.message) || 'خطا'); }
        }
      };
    }) : [{ label: 'گروه یا کانالی با دسترسی شما یافت نشد', icon: 'info', run: null }];
    window.VXMenu.open({
      id: 'bot-group',
      anchor: anchor || null,
      ariaLabel: 'افزودن به گروه یا کانال',
      items: [{ label: 'اضافه کردن به گروه‌ها یا کانال‌ها', icon: 'user-plus', children: children }]
    });
  }

  /* ── Profile sheet ────────────────────────────────────────────────────── */
  function primaryLabel(st) {
    if (st && st.stopped) return 'راه‌اندازی مجدد';
    if (st && st.started) return 'باز کردن گفتگو';
    return 'شروع';
  }
  function primaryIcon(st) {
    if (st && st.stopped) return 'refresh-cw';
    if (st && st.started) return 'message-circle';
    return 'play';
  }
  function primaryAction(st) {
    if (st && st.stopped) return 'restart';
    if (st && st.started) return 'open';
    return 'start';
  }

  async function openBot(username, opts) {
    opts = opts || {};
    username = String(username || '').replace(/^@/, '').trim();
    if (!username) return;
    closeCurrent(true);

    var returnFocus = document.activeElement || null;
    var sheet = el('aside', 'tg-panel-new vx-info-panel vx-botp is-open');
    sheet.dataset.entityType = 'bot';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'پروفایل ربات');
    var scrim = el('div', 'tg-scrim-new is-open');
    document.body.appendChild(scrim);
    document.body.appendChild(sheet);
    document.body.classList.add('tg-open');

    var closed = false;
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key === 'Tab') {
        var f = sheet.querySelectorAll('button:not([disabled]), [tabindex="0"]');
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    function close(o) {
      o = o || {};
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      sheet.classList.remove('is-open');
      scrim.classList.remove('is-open');
      document.body.classList.remove('tg-open');
      try { if (typeof window.vxOverlayClose === 'function') window.vxOverlayClose(); } catch (e) {}
      var rf = returnFocus;
      setTimeout(function () {
        try { sheet.remove(); } catch (e) {}
        try { scrim.remove(); } catch (e2) {}
        if (!o.skipFocus && rf && document.contains(rf)) { try { rf.focus(); } catch (e3) {} }
      }, o.instant ? 0 : 240);
    }
    document.addEventListener('keydown', onKey, true);
    cur = { sheet: sheet, scrim: scrim, close: close, username: username };
    scrim.addEventListener('click', function () { close(); });

    var scroll = el('div', 'vx-info-scroll tg-scroll');
    scroll.appendChild(el('div', 'vx-botp-loading', 'در حال بارگذاری ربات…'));
    sheet.appendChild(scroll);
    try { sheet.focus && sheet.focus(); } catch (e) {}

    var u = null;
    try {
      var d = await getJson('/api/user/' + encodeURIComponent(username));
      u = d && (d.u || d.user || null);
    } catch (err) {
      if (!closed) {
        scroll.replaceChildren(el('div', 'vx-botp-loading', (err && err.message) || 'ربات یافت نشد'));
        var topErr = buildTopbar(username, null, false);
        sheet.insertBefore(topErr, scroll);
        renderIcons(topErr);
      }
      return;
    }
    if (closed) return;
    if (!u) {
      scroll.replaceChildren(el('div', 'vx-botp-loading', 'ربات یافت نشد'));
      sheet.insertBefore(buildTopbar(username, null, false), scroll);
      return;
    }
    if (!u.isBot) {
      /* Not a bot account: hand over to the regular user profile sheet. */
      close({ instant: true, skipFocus: true });
      if (window.VXUserInfo && typeof window.VXUserInfo.open === 'function') {
        try { window.VXUserInfo.open(username); } catch (e) {}
      } else {
        toast('کاربر یافت نشد');
      }
      return;
    }

    /* Cache identity for chat list / header / typing labels. */
    try { if (window.VXBotReply && typeof window.VXBotReply.rememberBot === 'function') window.VXBotReply.rememberBot(u); } catch (e) {}

    var isBuiltin = !u.botProfile && !u.botOwner;
    var st = u.botState || { stopped: false, started: false, startedAt: null, lastStartParam: null };
    var prof = u.botProfile || {};
    var isAdmin = !!(getState().me && getState().me.isAdmin) || !!storedMe().isAdmin;
    var display = String(u.displayName || username);
    var bio = String(u.bio || '');
    var shortDesc = String(prof.shortDescription || '').trim();
    var longDesc = String(prof.description || '').trim();
    var initial = (display.trim().charAt(0) || 'ر').toUpperCase();
    var av = safeAvatar(u.avatar);
    var link = deepLinkFor(username);

    function render() {
      sheet.replaceChildren();
      sheet.appendChild(buildTopbar(username, u, isAdmin));

      var sc = el('div', 'vx-info-scroll tg-scroll');
      /* Hero */
      var hero = el('section', 'vx-hero vx-botp-hero');
      var aura = el('div', 'vx-hero-aura'); aura.setAttribute('aria-hidden', 'true');
      hero.appendChild(aura);
      var inner = el('div', 'vx-hero-inner');
      var avWrap = el('div', 'vx-hero-av-wrap');
      var avBtn = el('button', 'vx-hero-av');
      avBtn.type = 'button';
      avBtn.dataset.act = av ? 'avatar' : '';
      avBtn.setAttribute('aria-label', av ? 'نمایش تصویر ربات' : 'تصویر ربات');
      var ring = el('span', 'vx-hero-av-ring vx-botp-ring');
      var core = el('span', 'vx-hero-av-core ' + avatarGradClass(display));
      /* The initial always sits under the photo: a missing or broken image
         degrades to the coloured letter disc instead of a black/empty ring. */
      core.textContent = initial;
      if (av) {
        var img = document.createElement('img');
        img.alt = '';
        img.decoding = 'async';
        img.src = av;
        img.onerror = function () {
          img.remove();
          core.textContent = initial;
          core.classList.remove('has-photo');
        };
        core.appendChild(img);
      }
      ring.appendChild(core);
      avBtn.appendChild(ring);
      avWrap.appendChild(avBtn);
      inner.appendChild(avWrap);
      inner.appendChild(el('h1', 'vx-hero-name', display));

      var badges = el('div', 'vx-hero-badges');
      var botBadge = el('span', 'vx-badge');
      botBadge.appendChild(icon('robot'));
      botBadge.appendChild(el('span', '', 'ربات'));
      badges.appendChild(botBadge);
      if (u.verified || u.isVerified) {
        var vb = el('span', 'vx-badge');
        vb.appendChild(icon('badge-check'));
        vb.appendChild(el('span', '', 'تأییدشده'));
        badges.appendChild(vb);
      }
      inner.appendChild(badges);
      var unameEl = el('div', 'vx-hero-status vx-botp-user');
      unameEl.setAttribute('dir', 'ltr');
      unameEl.textContent = '@' + String(u.username || username);
      inner.appendChild(unameEl);

      if (shortDesc) inner.appendChild(el('div', 'vx-botp-short', shortDesc));

      var stateText = st.stopped ? 'متوقف‌شده' : (st.started ? 'فعال' : 'شروع‌نشده');
      var stRow = el('div', 'vx-hero-status vx-botp-state');
      stRow.dataset.state = st.stopped ? 'stopped' : (st.started ? 'started' : 'new');
      stRow.appendChild(el('span', 'vx-botp-dot'));
      stRow.appendChild(el('span', '', 'وضعیت: ' + stateText));
      inner.appendChild(stRow);
      hero.appendChild(inner);
      sc.appendChild(hero);

      /* Primary CTA (big, 52px) */
      var ctaWrap = el('div', 'vx-botp-cta-wrap');
      var cta = el('button', 'vx-botp-cta');
      cta.type = 'button';
      cta.id = 'vx-botp-cta';
      cta.dataset.act = 'primary';
      cta.dataset.kind = primaryAction(st);
      cta.appendChild(icon(primaryIcon(st)));
      cta.appendChild(el('span', '', primaryLabel(st)));
      ctaWrap.appendChild(cta);
      sc.appendChild(ctaWrap);

      /* Secondary actions */
      var acts = el('div', 'vx-botp-actions');
      function actionBtn(act, ic, label, primary) {
        var b = el('button', 'vx-botp-act' + (primary ? ' is-danger' : ''));
        b.type = 'button';
        b.dataset.act = act;
        b.setAttribute('aria-label', label);
        b.appendChild(icon(ic));
        b.appendChild(el('span', '', label));
        return b;
      }
      acts.appendChild(actionBtn('share', 'share', 'اشتراک'));
      acts.appendChild(actionBtn('copy-link', 'link', 'کپی لینک'));
      acts.appendChild(actionBtn('group', 'user-plus', 'افزودن به گروه'));
      if (!isBuiltin && st.started && !st.stopped) {
        acts.appendChild(actionBtn('stop', 'ban', 'توقف ربات', true));
      }
      sc.appendChild(acts);

      /* About / description */
      var about = longDesc || bio;
      if (about) {
        var aboutCard = el('section', 'vx-card vx-info-card vx-botp-card');
        aboutCard.appendChild(el('div', 'vx-botp-sec-title', 'درباره'));
        var descEl = el('div', 'vx-botp-desc', about);
        descEl.setAttribute('dir', 'auto');
        aboutCard.appendChild(descEl);
        sc.appendChild(aboutCard);
      }

      /* Commands */
      var cmds = Array.isArray(prof.commands) ? prof.commands : [];
      if (cmds.length) {
        var cmdCard = el('section', 'vx-card vx-info-card vx-botp-card');
        cmdCard.appendChild(el('div', 'vx-botp-sec-title', 'دستورها (' + cmds.length + ')'));
        var cmdList = el('div', 'vx-botp-cmds');
        cmds.forEach(function (c) {
          var name = String((c && c.name) || '').replace(/^\//, '');
          if (!name) return;
          var row = el('div', 'vx-botp-cmd');
          var nm = el('span', 'vx-botp-cmd-name', '/' + name);
          nm.setAttribute('dir', 'ltr');
          row.appendChild(nm);
          var dsc = el('span', 'vx-botp-cmd-desc', String((c && c.description) || ''));
          row.appendChild(dsc);
          cmdList.appendChild(row);
        });
        cmdCard.appendChild(cmdList);
        sc.appendChild(cmdCard);
      }

      /* Info card: username, deep link, group permissions */
      var infoCard = el('section', 'vx-card vx-info-card vx-botp-card');
      infoCard.appendChild(el('div', 'vx-botp-sec-title', 'اطلاعات'));
      function infoRow(act, ic, label, value, dir, copyable) {
        var row = el(act ? 'button' : 'div', 'vx-info-row' + (act ? ' vx-botp-row-btn' : ''));
        if (act) row.type = 'button';
        if (act) row.dataset.act = act;
        var icEl = el('span', 'vx-info-ic'); icEl.appendChild(icon(ic)); row.appendChild(icEl);
        var main = el('span', 'vx-info-main');
        main.appendChild(el('span', 'vx-info-value', value));
        main.appendChild(el('span', 'vx-info-label', label));
        row.appendChild(main);
        if (copyable) {
          var cp = el('span', 'vx-info-copy'); cp.appendChild(icon('copy')); row.appendChild(cp);
        }
        if (dir) { var vEl = main.querySelector('.vx-info-value'); vEl.setAttribute('dir', 'ltr'); }
        return row;
      }
      infoCard.appendChild(infoRow('copy-user', 'at-sign', 'نام کاربری', '@' + String(u.username || username), 'ltr', true));
      infoCard.appendChild(infoRow('copy-link', 'link', 'لینک ربات (شروع با پارامتر)', link, 'ltr', true));
      infoCard.appendChild(infoRow(null, 'users', 'حریم خصوصی گروه', prof.groupPrivacy === false ? 'همهٔ پیام‌های گروه' : 'فقط دستورها، منشن و پاسخ'));
      infoCard.appendChild(infoRow(null, 'shield', 'افزودن به گروه‌ها', prof.allowGroups === false ? 'غیرمجاز' : 'مجاز'));
      if (isAdmin) {
        infoCard.appendChild(infoRow('edit', 'pencil', 'مدیریت ربات‌ها (چرخش / لغو کلید)', 'فقط ادمین سایت'));
      }
      sc.appendChild(infoCard);

      sc.appendChild(el('div', 'vx-botp-hint', 'لینک عمیق ربات: ' + deepLinkFor(username)));

      sheet.appendChild(sc);
      renderIcons(sheet);
      try {
        var focusEl = sheet.querySelector('#vx-botp-cta') || sheet.querySelector('button');
        if (focusEl && !closed) focusEl.focus();
      } catch (e) {}
    }

    async function doPrimary(btn) {
      if (btn.dataset.busy === '1') return;
      btn.dataset.busy = '1'; btn.disabled = true;
      var needStart = !st.started || st.stopped || (!!opts.start && !st.stopped);
      try {
        if (isBuiltin) {
          close({ skipFocus: true });
          if (typeof window.openDM === 'function') window.openDM(username);
          else if (typeof window.openRoom === 'function') window.openRoom('dm:' + [meName(), username].sort().join('|'));
          return;
        }
        var roomId = null;
        if (needStart) {
          var param = (!st.stopped && opts.start) ? String(opts.start) : '';
          if (param && !/^[A-Za-z0-9_-]{1,64}$/.test(param)) param = '';
          var res = await postJson('/api/bots/' + encodeURIComponent(username) + '/start', { param: param });
          if (res && res.state) u.botState = st = res.state;
          if (res && res.roomId) roomId = res.roomId;
          opts.start = '';
        }
        try { if (window.VXBotReply && VXBotReply.rememberBot) VXBotReply.rememberBot(u); } catch (e) {}
        close({ skipFocus: true });
        if (typeof window.openDM === 'function') window.openDM(username);
        else if (typeof window.openRoom === 'function') window.openRoom(roomId || ('dm:' + [meName(), username].sort().join('|')));
      } catch (err) {
        btn.dataset.busy = ''; btn.disabled = false;
        toast((err && err.message) || 'ارتباط با ربات ناموفق بود');
      }
    }

    async function doStop(btn) {
      if (btn.dataset.busy === '1') return;
      btn.dataset.busy = '1'; btn.disabled = true;
      try {
        var res = await postJson('/api/bots/' + encodeURIComponent(username) + '/stop', {});
        if (res && res.state) u.botState = st = res.state;
        toast('ربات متوقف شد');
        render();
      } catch (err) {
        btn.dataset.busy = ''; btn.disabled = false;
        toast((err && err.message) || 'توقف ربات ناموفق بود');
      }
    }

    async function shareBot() {
      var title = display + ' (@' + username + ')';
      if (navigator.share) {
        try { await navigator.share({ title: title, url: link }); return; } catch (e) { /* cancelled → fall through */ }
      }
      copyText(link, 'لینک ربات کپی شد');
    }

    render();
    sheet.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b || !sheet.contains(b)) return;
      var act = b.dataset.act || '';
      if (!act) return;
      if (act === 'close') { close(); return; }
      if (act === 'primary') { doPrimary(b); return; }
      if (act === 'stop') {
        var run = function () { doStop(b); };
        if (window.VXBotCards && typeof window.VXBotCards.showDialog === 'function') {
          window.VXBotCards.showDialog({
            title: 'توقف ربات',
            lines: ['تا وقتی دوباره راه‌اندازی نکنی، ربات به پیام‌های خصوصی تو پاسخ نمی‌دهد.'],
            confirmLabel: 'توقف ربات',
            cancelLabel: 'انصراف',
            onConfirm: run
          });
        } else if (window.confirm('ربات متوقف شود؟')) run();
        return;
      }
      if (act === 'share') { shareBot(); return; }
      if (act === 'copy-link') { copyText(link, 'لینک ربات کپی شد'); return; }
      if (act === 'copy-user') { copyText('@' + username, 'نام کاربری کپی شد'); return; }
      if (act === 'group' || act === 'more') { openBotGroupMenu(username, b, u); return; }
      if (act === 'avatar') { if (av && typeof window.openViewer === 'function') window.openViewer(av, 'image'); return; }
      if (act === 'edit') {
        if (!isAdmin) { toast('دسترسی ادمین لازم است'); return; }
        openBotEdit(username, sheet);
        return;
      }
    });
  }

  function buildTopbar(username, u, isAdmin) {
    var bar = el('div', 'vx-info-topbar glass-header');
    var back = el('button', 'vx-topbar-btn vxs-hbtn glass-pill glass-circle glass-back');
    back.type = 'button';
    back.dataset.act = 'close';
    back.setAttribute('aria-label', 'بازگشت');
    back.appendChild(icon('chevron-right'));
    bar.appendChild(back);
    var center = el('div', 'vx-topbar-center glass-pill');
    var txt = el('div', 'vx-topbar-txt');
    var row = el('div', 'vx-topbar-row');
    row.appendChild(el('span', 'vx-topbar-title', 'پروفایل ربات'));
    if (u && (u.verified || u.isVerified)) {
      var vb = el('span', 'glass-verified'); vb.appendChild(icon('badge-check')); row.appendChild(vb);
    }
    txt.appendChild(row);
    txt.appendChild(el('div', 'vx-topbar-sub', 'ربات · @' + username));
    center.appendChild(txt);
    bar.appendChild(center);
    var actions = el('div', 'vxs-actions glass-pill');
    if (isAdmin) {
      var edit = el('button', 'vx-topbar-btn');
      edit.type = 'button'; edit.dataset.act = 'edit';
      edit.setAttribute('aria-label', 'مدیریت ربات');
      edit.appendChild(icon('pencil'));
      actions.appendChild(edit);
    }
    var more = el('button', 'vx-topbar-btn');
    more.type = 'button'; more.dataset.act = 'more';
    more.setAttribute('aria-label', 'افزودن به گروه');
    more.appendChild(icon('more-horizontal'));
    actions.appendChild(more);
    bar.appendChild(actions);
    return bar;
  }

  window.VXBotInfo = { open: openBot, close: function () { closeCurrent(); } };
})();
