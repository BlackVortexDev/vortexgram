/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — Identity cards + Theme builder (Stage 10)
   · Identity card overlay (full-screen, registered in VX_FULL_OVERLAYS):
     public opt-in profile card with headline/location/website, accent and
     style; live editor + save for the owner, read-only + chat for others,
     QR (local qr.js), copy link and on-device PNG export via canvas.
   · Theme builder (settings category 'theme-builder'): live preview,
     mode/theme/accent/glass/layout/wallpaper controls wired to VXDesign,
     built-in presets, saved user presets in localStorage, reset.
   All user text is written with textContent / DOM APIs (never innerHTML).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var V = {};
  var PRESETS_LS = 'vx_theme_presets';
  var MAX_SAVED = 12;

  var ID_ACCENTS = [
    ['blue', 'آبی', '#5B86FF'], ['cyan', 'فیروزه‌ای', '#22D3EE'], ['green', 'سبز', '#34C759'],
    ['pink', 'صورتی', '#EC4899'], ['orange', 'نارنجی', '#F97316'], ['red', 'قرمز', '#EF4444'],
    ['ios', 'iOS', '#0A84FF'], ['indigo', 'نیلی', '#6366F1'], ['teal', 'سبزآبی', '#14B8A6'],
    ['amber', 'کهربایی', '#F59E0B'], ['rose', 'رز', '#F43F5E'], ['violet', 'بنفش', '#8B5CF6'],
    ['sky', 'آسمانی', '#0EA5E9'], ['lime', 'لیمویی', '#84CC16']
  ];
  var ID_ACCENT_MAP = {};
  ID_ACCENTS.forEach(function (a) { ID_ACCENT_MAP[a[0]] = a[2]; });

  var ID_STYLES = [
    ['glass', 'شیشه‌ای'], ['aurora', 'شفق'], ['midnight', 'نیمه‌شب'], ['sunset', 'غروب']
  ];

  var THEME_LABELS = {
    night: 'شب', dark: 'تیره', day: 'روز', cyber: 'سایبر', midnight: 'نیمه‌شب',
    amoled: 'AMOLED', 'midnight-rose': 'نیمه‌شب رز', matrix: 'ماتریکس', light: 'روشن', ios: 'iOS'
  };
  var ACCENT_OPTIONS = [
    ['blue', 'آبی', '#5B86FF'], ['cyan', 'فیروزه‌ای', '#22D3EE'], ['green', 'سبز', '#34C759'],
    ['pink', 'صورتی', '#EC4899'], ['orange', 'نارنجی', '#F97316'], ['red', 'قرمز', '#EF4444'],
    ['ios', 'iOS', '#0A84FF'], ['indigo', 'نیلی', '#6366F1'], ['teal', 'سبزآبی', '#14B8A6'],
    ['amber', 'کهربایی', '#F59E0B'], ['rose', 'رز', '#F43F5E'], ['violet', 'بنفش', '#8B5CF6'],
    ['sky', 'آسمانی', '#0EA5E9'], ['lime', 'لیمویی', '#84CC16']
  ];
  var OPT = {
    pref: [['system', 'سیستم'], ['light', 'روشن'], ['dark', 'تیره'], ['schedule', 'زمان‌بندی']],
    uiRadius: [['sharp', 'تیز'], ['compact', 'کم'], ['round', 'گرد']],
    bubbleRadius: [['sharp', 'تیز'], ['compact', 'کم'], ['round', 'گرد'], ['pill', 'قرصی']],
    density: [['compact', 'فشرده'], ['comfortable', 'راحت'], ['spacious', 'جادار']],
    font: [['default', 'پیش‌فرض'], ['mono', 'مونو'], ['round', 'گرد'], ['vazir', 'وزیرمتن']],
    bubbleStyle: [['classic', 'کلاسیک'], ['accent', 'تأکیدی'], ['glass', 'شیشه‌ای']],
    textScale: [['small', 'کوچک'], ['normal', 'معمولی'], ['large', 'بزرگ'], ['xlarge', 'خیلی بزرگ']],
    wallpaper: [
      ['none', 'ساده'], ['grad-ocean', 'اقیانوس'], ['grad-sunset', 'غروب'], ['grad-aurora', 'شفق'],
      ['grad-forest', 'جنگل'], ['pattern-dots', 'نقطه'], ['pattern-grid', 'شبکه'], ['pattern-bubbles', 'حباب']
    ]
  };

  var BUILTIN_PRESETS = [
    {
      id: 'aurora-night', name: 'شب شفق', desc: 'تیره، بنفش و شیشه‌ای با پس‌زمینهٔ شفق',
      snap: { pref: 'dark', theme: 'night', accent: 'violet', glass: true, aurora: true, reduceGlass: false,
        uiRadius: 'round', bubbleRadius: 'round', density: 'comfortable', font: 'vazir', bubbleStyle: 'glass',
        wallpaper: 'grad-aurora', textScale: 'normal', animations: true, wallMotion: true, wallBlur: 0, wallBright: 1, bubbleRadiusPx: null, textScalePx: null }
    },
    {
      id: 'day-calm', name: 'روز آرام', desc: 'روشن، آرام و خوانا با آبی آسمانی',
      snap: { pref: 'light', theme: 'day', accent: 'sky', glass: true, aurora: false, reduceGlass: false,
        uiRadius: 'round', bubbleRadius: 'compact', density: 'comfortable', font: 'vazir', bubbleStyle: 'classic',
        wallpaper: 'none', textScale: 'normal', animations: true, wallMotion: true, wallBlur: 0, wallBright: 1, bubbleRadiusPx: null, textScalePx: null }
    },
    {
      id: 'neon-cyber', name: 'نئون سایبر', desc: 'سایبری با صورتی نئونی و حباب‌های شیشه‌ای',
      snap: { pref: 'dark', theme: 'cyber', accent: 'pink', glass: true, aurora: true, reduceGlass: false,
        uiRadius: 'compact', bubbleRadius: 'compact', density: 'compact', font: 'mono', bubbleStyle: 'accent',
        wallpaper: 'pattern-grid', textScale: 'normal', animations: true, wallMotion: true, wallBlur: 0, wallBright: 1, bubbleRadiusPx: null, textScalePx: null }
    },
    {
      id: 'matrix-green', name: 'ماتریکس', desc: 'سبز کلاسیک روی تم ماتریکس',
      snap: { pref: 'dark', theme: 'matrix', accent: 'green', glass: false, aurora: false, reduceGlass: true,
        uiRadius: 'sharp', bubbleRadius: 'sharp', density: 'compact', font: 'mono', bubbleStyle: 'classic',
        wallpaper: 'pattern-grid', textScale: 'small', animations: false, wallMotion: false, wallBlur: 0, wallBright: 1, bubbleRadiusPx: null, textScalePx: null }
    },
    {
      id: 'sunset-warm', name: 'غروب گرم', desc: 'نارنجی گرم با پس‌زمینهٔ غروب',
      snap: { pref: 'dark', theme: 'night', accent: 'orange', glass: true, aurora: true, reduceGlass: false,
        uiRadius: 'round', bubbleRadius: 'round', density: 'comfortable', font: 'vazir', bubbleStyle: 'accent',
        wallpaper: 'grad-sunset', textScale: 'normal', animations: true, wallMotion: true, wallBlur: 0, wallBright: 1, bubbleRadiusPx: null, textScalePx: null }
    }
  ];

  /* ── tiny helpers ─────────────────────────────────────────────────────── */
  function E(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function IC(name, cls) {
    var i = document.createElement('i');
    i.setAttribute('data-lucide', name);
    i.className = 'icon' + (cls ? ' ' + cls : '');
    i.setAttribute('aria-hidden', 'true');
    return i;
  }
  function BTN(cls, iconName, label, aria) {
    var b = E('button', cls);
    b.type = 'button';
    if (iconName) b.appendChild(IC(iconName));
    if (label != null) b.appendChild(E('span', 'vx-id-btn-txt', label));
    if (aria) b.setAttribute('aria-label', aria);
    return b;
  }
  function paint(scope) {
    try {
      if (typeof applyIcons === 'function') applyIcons(scope || document);
      else if (typeof luc === 'function') luc();
    } catch (e) {}
  }
  function say(msg, type) {
    try { if (typeof toast === 'function') toast(msg, type); } catch (e) {}
  }
  function vibrate(ms) {
    try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {}
  }
  function myName() {
    try { return (typeof state !== 'undefined' && state && state.me && state.me.username) || ''; } catch (e) { return ''; }
  }
  function apiCall(path, opts) {
    if (typeof api !== 'function') return Promise.reject(new Error('api unavailable'));
    return api(path, opts || {}).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        return { ok: r.ok, status: r.status, d: d || {} };
      });
    });
  }
  function normHex(s) {
    var v = String(s == null ? '' : s).trim().replace(/^#/, '');
    if (v.length === 3) v = v[0] + v[0] + v[1] + v[1] + v[2] + v[2];
    if (!/^[0-9a-fA-F]{6}$/.test(v)) return '';
    return '#' + v.toUpperCase();
  }
  function hexToRgb(hex) {
    var h = normHex(hex);
    if (!h) return { r: 91, g: 134, b: 255 };
    var n = parseInt(h.slice(1), 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  function rgbStr(c, a) {
    if (a == null) return 'rgb(' + c.r + ',' + c.g + ',' + c.b + ')';
    return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + a + ')';
  }
  function mixHex(a, b, t) {
    var ca = hexToRgb(a), cb = hexToRgb(b);
    var m = {
      r: Math.round(ca.r + (cb.r - ca.r) * t),
      g: Math.round(ca.g + (cb.g - ca.g) * t),
      b: Math.round(ca.b + (cb.b - ca.b) * t)
    };
    function h(n) { var s = n.toString(16); return s.length < 2 ? '0' + s : s; }
    return '#' + h(m.r) + h(m.g) + h(m.b);
  }
  function accentHex(key, custom) {
    if (key === 'custom') {
      var c = normHex(custom);
      if (c) return c;
      return ID_ACCENT_MAP.blue;
    }
    return ID_ACCENT_MAP[key] || ID_ACCENT_MAP.blue;
  }
  function fmtSince(ts) {
    if (!ts) return '';
    try { return new Intl.DateTimeFormat('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(ts)); }
    catch (e) { return ''; }
  }
  /* Public card links must always point at the production domain. The server
     injects <meta name="vx-public-base"> into /app from PUBLIC_BASE_URL /
     PUBLIC_ORIGIN; if the page was opened on localhost/LAN dev or the meta is
     missing, fall back to the canonical production host instead of emitting a
     localhost URL that nobody outside this machine can open. */
  var PROD_BASE = 'https://vortexgram.onrender.com';
  function publicBase() {
    var base = '';
    try {
      var meta = document.querySelector('meta[name="vx-public-base"]');
      if (meta) base = String(meta.getAttribute('content') || '').trim();
    } catch (e) {}
    if (!base) {
      try { base = String(location.origin || (location.protocol + '//' + location.host) || ''); } catch (e2) {}
    }
    base = base.replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) return PROD_BASE;
    try {
      var u = new URL(base);
      var host = String(u.hostname || '').toLowerCase();
      if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === '0.0.0.0' || host.slice(-10) === '.localhost') return PROD_BASE;
    } catch (e3) { return PROD_BASE; }
    return base;
  }
  function cardLink(username) {
    return publicBase() + '/id/' + encodeURIComponent(username || '');
  }
  function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacyCopy(text); });
      }
    } catch (e) {}
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.opacity = '0'; ta.style.pointerEvents = 'none';
      document.body.appendChild(ta); ta.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  /* ═══════════════════════════════════════════════════════════════════════
     IDENTITY CARD
     ═══════════════════════════════════════════════════════════════════════ */
  var overlay = null;

  function fieldsFromCard(c) {
    return {
      username: c.username || '',
      displayName: c.displayName || c.username || '',
      avatar: c.avatar || null,
      bio: c.bio || '',
      isPremium: !!c.isPremium,
      isAdmin: !!c.isAdmin,
      isSelf: !!c.isSelf,
      headline: c.headline || '',
      location: c.location || '',
      website: c.website || '',
      accent: c.accent || 'blue',
      accentCustom: c.accentCustom || '',
      style: c.style || 'glass',
      showSince: c.showSince !== false,
      memberSince: c.memberSince || null,
      enabled: c.enabled === true
    };
  }
  function draftFromCard(c) {
    return {
      headline: c.headline, location: c.location, website: c.website,
      accent: c.accent, accentCustom: c.accentCustom || '',
      style: c.style, showSince: c.showSince !== false, enabled: c.enabled === true
    };
  }
  function previewData(o) {
    var base = o.card || {};
    var d = o.draft || {};
    return {
      username: base.username || o.username,
      displayName: base.displayName || base.username || o.username,
      avatar: base.avatar || null,
      bio: base.bio || '',
      isPremium: !!base.isPremium,
      isAdmin: !!base.isAdmin,
      isSelf: !!o.self,
      headline: d.headline != null ? d.headline : (base.headline || ''),
      location: d.location != null ? d.location : (base.location || ''),
      website: d.website != null ? d.website : (base.website || ''),
      accent: d.accent || base.accent || 'blue',
      accentCustom: d.accentCustom != null ? d.accentCustom : (base.accentCustom || ''),
      style: d.style || base.style || 'glass',
      showSince: d.showSince != null ? d.showSince : (base.showSince !== false),
      memberSince: base.memberSince || null,
      enabled: d.enabled != null ? d.enabled : (base.enabled === true),
      bioVisible: true
    };
  }
  function applyCardVars(card, d) {
    var hex = accentHex(d.accent, d.accentCustom);
    var c = hexToRgb(hex);
    card.style.setProperty('--vx-id-accent', hex);
    card.style.setProperty('--vx-id-accent-soft', rgbStr(c, 0.18));
    card.style.setProperty('--vx-id-accent-strong', rgbStr(c, 0.46));
    card.style.setProperty('--vx-id-accent-glow', rgbStr(c, 0.34));
    card.dataset.style = d.style || 'glass';
  }
  function initialsOf(d) {
    var s = String(d.displayName || d.username || '?').trim();
    return s ? s.charAt(0) : '?';
  }
  function makeAvatar(d) {
    var wrap = E('div', 'vx-id-av');
    var initials = initialsOf(d);
    if (d.avatar) {
      var img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.src = d.avatar;
      img.onerror = function () {
        try { img.remove(); } catch (e) {}
        if (!wrap.querySelector('.vx-id-initials')) wrap.appendChild(E('span', 'vx-id-initials', initials));
      };
      wrap.appendChild(img);
    } else {
      wrap.appendChild(E('span', 'vx-id-initials', initials));
    }
    return wrap;
  }
  function renderCardNode(d, o) {
    var card = E('div', 'vx-id-card');
    applyCardVars(card, d);
    if (o && o.self && !d.enabled) card.classList.add('is-private');
    ['o1', 'o2', 'o3'].forEach(function (k) {
      var orb = E('span', 'vx-id-orb ' + k);
      orb.setAttribute('aria-hidden', 'true');
      card.appendChild(orb);
    });

    var head = E('div', 'vx-id-card-head');
    var brand = E('span', 'vx-id-brand');
    brand.appendChild(IC('sparkles'));
    brand.appendChild(E('span', '', (window.VX_BRAND_NAME || 'VortexGram')));
    var tagTxt = (o && o.self && !d.enabled) ? 'پیش‌نمایش · خصوصی' : 'کارت هویت';
    head.appendChild(brand);
    head.appendChild(E('span', 'vx-id-tag', tagTxt));
    card.appendChild(head);

    card.appendChild(makeAvatar(d));

    var nameRow = E('div', 'vx-id-name-row');
    nameRow.appendChild(E('h3', 'vx-id-name', d.displayName || d.username || ''));
    if (d.isAdmin) nameRow.appendChild(E('span', 'vx-id-badge adm', 'ادمین'));
    if (d.isPremium) nameRow.appendChild(E('span', 'vx-id-badge prem', 'ویژه'));
    card.appendChild(nameRow);

    card.appendChild(E('div', 'vx-id-handle', '@' + (d.username || '')));

    var headline = String(d.headline || '').trim();
    if (headline) card.appendChild(E('p', 'vx-id-headline', headline));
    else if (o && o.self) card.appendChild(E('p', 'vx-id-headline vx-id-placeholder', 'عنوان کارت را اینجا بنویس…'));

    var bio = String(d.bio || '').trim();
    if (bio) card.appendChild(E('p', 'vx-id-bio', bio));

    var meta = E('div', 'vx-id-meta');
    var loc = String(d.location || '').trim();
    if (loc) {
      var r1 = E('div', 'vx-id-meta-row');
      r1.appendChild(IC('map-pin'));
      r1.appendChild(E('span', '', loc));
      meta.appendChild(r1);
    }
    var site = String(d.website || '').trim();
    if (site && /^https?:\/\//i.test(site)) {
      var r2 = E('div', 'vx-id-meta-row');
      r2.appendChild(IC('link'));
      var a = E('a', 'vx-id-site', site.replace(/^https?:\/\//i, '').replace(/\/$/, ''));
      a.href = site; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow'; a.dir = 'ltr';
      r2.appendChild(a);
      meta.appendChild(r2);
    }
    if (d.showSince) {
      var since = fmtSince(d.memberSince);
      if (since) {
        var r3 = E('div', 'vx-id-meta-row');
        r3.appendChild(IC('calendar'));
        r3.appendChild(E('span', '', 'عضو از ' + since));
        meta.appendChild(r3);
      }
    }
    if (meta.childNodes.length) card.appendChild(meta);

    var foot = E('div', 'vx-id-card-foot');
    foot.appendChild(E('span', 'vx-id-foot-brand', ((window.VX_BRAND_NAME || 'VortexGram') + ' ID')));
    foot.appendChild(E('span', 'vx-id-foot-handle', '@' + (d.username || '')));
    card.appendChild(foot);
    return card;
  }

  function buildQR(text) {
    var tile = E('div', 'vx-id-qr-tile');
    tile.style.background = '#F7F9FC';
    var holder = E('div', 'vx-id-qr-svg');
    holder.style.color = '#0B1226';
    try {
      if (window.VXQR && typeof window.VXQR.encode === 'function') {
        var qr = window.VXQR.encode(text);
        var n = qr.modules.length;
        var quiet = 4, size = n + quiet * 2;
        var NS = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', 'QR لینک کارت هویت');
        var bg = document.createElementNS(NS, 'rect');
        bg.setAttribute('width', size); bg.setAttribute('height', size); bg.setAttribute('fill', '#F7F9FC');
        svg.appendChild(bg);
        for (var r = 0; r < n; r++) {
          for (var c = 0; c < n; c++) {
            if (!qr.modules[r][c]) continue;
            var rc = document.createElementNS(NS, 'rect');
            rc.setAttribute('x', c + quiet);
            rc.setAttribute('y', r + quiet);
            rc.setAttribute('width', '1');
            rc.setAttribute('height', '1');
            rc.setAttribute('fill', '#0B1226');
            rc.setAttribute('shape-rendering', 'crispEdges');
            svg.appendChild(rc);
          }
        }
        svg.style.display = 'block';
        svg.style.width = '100%';
        svg.style.height = '100%';
        holder.appendChild(svg);
      } else {
        holder.appendChild(E('span', 'vx-id-qr-fallback', 'QR'));
      }
    } catch (e) {
      holder.appendChild(E('span', 'vx-id-qr-fallback', 'QR'));
    }
    tile.appendChild(holder);
    return tile;
  }

  function buildOverlayChrome(o) {
    o.root.textContent = '';
    var shell = E('div', 'vx-id-shell');
    var top = E('header', 'vx-id-top');
    /* Three independent glass pills: back, title, share (matches the other
       full-screen pages instead of one long bar). */
    var closeB = BTN('vx-id-pill vx-id-circle', 'chevron-right', null, 'بستن کارت هویت');
    closeB.dataset.a = 'close';
    closeB.onclick = function () { closeCard(); };
    var title = E('div', 'vx-id-pill vx-id-top-title', 'کارت هویت');
    title.id = 'vx-id-title';
    var right = E('div', 'vx-id-pill vx-id-top-act');
    var shareTop = BTN('vx-id-top-share', 'share-2', null, 'کپی لینک کارت');
    shareTop.id = 'id-share-top';
    shareTop.onclick = function () { if (overlay === o) doCopyLink(o); };
    right.appendChild(shareTop);
    top.appendChild(closeB); top.appendChild(title); top.appendChild(right);
    var scroll = E('div', 'vx-id-scroll');
    scroll.id = 'vx-id-scroll';
    scroll.tabIndex = 0;
    var bottombar = E('div', 'vx-id-bottombar');
    bottombar.id = 'id-bottombar';
    shell.appendChild(top); shell.appendChild(scroll); shell.appendChild(bottombar);
    o.root.appendChild(shell);
    o.refs = { title: title, right: right, scroll: scroll, bottombar: bottombar };
  }
  function showLoading(o) {
    if (!overlay || overlay !== o || o.closed) return;
    o.refs.scroll.textContent = '';
    var box = E('div', 'vx-id-loading');
    box.appendChild(E('div', 'vx-id-spinner'));
    box.appendChild(E('div', 'vx-id-loading-txt', 'در حال بارگذاری کارت هویت…'));
    o.refs.scroll.appendChild(box);
  }
  function showError(o, msg) {
    if (!overlay || overlay !== o || o.closed) return;
    o.refs.scroll.textContent = '';
    var box = E('div', 'vx-id-error');
    box.appendChild(IC('info'));
    box.appendChild(E('div', 'vx-id-error-title', 'کارت هویت پیدا نشد'));
    if (msg && msg !== 'کارت هویت پیدا نشد') box.appendChild(E('div', 'vx-id-error-sub', msg));
    var back = BTN('vx-id-btn primary', 'chevron-right', 'بازگشت');
    back.onclick = function () { closeCard(); };
    box.appendChild(back);
    o.refs.scroll.appendChild(box);
    paint(o.refs.scroll);
  }
  function fetchCard(o) {
    showLoading(o);
    apiCall('/api/identity/' + encodeURIComponent(o.username)).then(function (res) {
      if (!overlay || overlay !== o || o.closed) return;
      if (!res.ok || !res.d.card) {
        showError(o, res.d.error || 'کارت هویت پیدا نشد');
        return;
      }
      o.card = fieldsFromCard(res.d.card);
      o.draft = draftFromCard(o.card);
      o.self = !!o.card.isSelf;
      o.loaded = true;
      renderLoaded(o);
    }).catch(function () {
      if (!overlay || overlay !== o || o.closed) return;
      showError(o, 'خطای شبکه — کارت بارگذاری نشد');
    });
  }

  function renderCardPreview(o) {
    if (!o || !o.refs || !o.refs.cardWrap) return;
    var d = previewData(o);
    o.refs.cardWrap.textContent = '';
    o.refs.cardWrap.appendChild(renderCardNode(d, o));
  }

  function renderLoaded(o) {
    if (!overlay || overlay !== o || o.closed) return;
    var c = o.card;
    var d = previewData(o);
    o.refs.title.textContent = o.self ? 'کارت هویت من' : 'کارت هویت';
    try { o.root.classList.toggle('has-bottombar', !!o.self); } catch (e) {}
    if (o.refs.bottombar) { o.refs.bottombar.textContent = ''; o.refs.bottombar.classList.remove('on'); }

    var scroll = o.refs.scroll;
    scroll.textContent = '';
    scroll.appendChild(E('div', 'vx-id-lead', o.self ? 'کارت هویت تو به‌صورت پیش‌فرض خصوصی است؛ تا وقتی «نمایش عمومی کارت» را روشن نکنی کسی آن را نمی‌بیند.' : 'کارت هویت عمومی ' + (c.displayName || c.username)));

    var wrap = E('div', 'vx-id-card-wrap');
    scroll.appendChild(wrap);
    o.refs.cardWrap = wrap;
    renderCardPreview(o);

    var link = cardLink(o.username);
    var qrBox = E('div', 'vx-id-qr');
    qrBox.appendChild(buildQR(link));
    var qrTxt = E('div', 'vx-id-qr-txt');
    qrTxt.appendChild(E('div', 'vx-id-qr-title', 'لینک کارت'));
    var linkEl = E('div', 'vx-id-qr-link', link);
    linkEl.dir = 'ltr';
    qrTxt.appendChild(linkEl);
    qrTxt.appendChild(E('div', 'vx-id-qr-hint', 'با اسکن QR یا کپی لینک، کارت را با دوستانت به اشتراک بگذار.'));
    qrBox.appendChild(qrTxt);
    scroll.appendChild(qrBox);

    var actions = E('div', 'vx-id-actions');
    var copyB = BTN('vx-id-btn', 'copy', 'کپی لینک');
    copyB.id = 'id-copy';
    copyB.onclick = function () { doCopyLink(o); };
    actions.appendChild(copyB);
    var dlB = BTN('vx-id-btn', 'download', 'ذخیرهٔ تصویر');
    dlB.id = 'id-download';
    dlB.onclick = function () { downloadCard(o); };
    actions.appendChild(dlB);
    if (!o.self) {
      var chatB = BTN('vx-id-btn primary', 'message-circle', 'شروع چت');
      chatB.id = 'id-chat';
      chatB.onclick = function () {
        var uname = o.username;
        closeCard();
        try { if (typeof openDM === 'function') openDM(uname); } catch (e) {}
      };
      actions.appendChild(chatB);
    }
    scroll.appendChild(actions);

    if (o.self) {
      scroll.appendChild(buildEditor(o));
      o.refs.scroll.scrollTop = 0;
    }
    paint(o.root);
  }

  function switchRow(labelText, hint, checked, onChange, testKey, id) {
    var row = E('div', 'vx-id-field vx-id-field-row');
    var txt = E('div', 'vx-id-field-txt');
    var lab = E('span', 'vx-id-label', labelText);
    txt.appendChild(lab);
    if (hint) txt.appendChild(E('div', 'vx-id-hint', hint));
    var sw = E('button', 'vx-id-switch');
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', checked ? 'true' : 'false');
    sw.setAttribute('aria-label', labelText);
    if (testKey) sw.dataset.idToggle = testKey;
    if (id) sw.id = id;
    sw.classList.toggle('on', checked);
    sw.onclick = function () {
      var nv = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', nv ? 'true' : 'false');
      sw.classList.toggle('on', nv);
      vibrate(8);
      onChange(nv);
    };
    row.appendChild(txt);
    row.appendChild(sw);
    return { row: row, control: sw };
  }
  function inputField(labelText, id, value, opts) {
    opts = opts || {};
    var row = E('div', 'vx-id-field');
    var lab = E('label', 'vx-id-label', labelText);
    lab.setAttribute('for', id);
    var inp = E('input', 'vx-id-input');
    inp.id = id;
    inp.type = 'text';
    inp.autocomplete = 'off';
    inp.maxLength = opts.max || 80;
    inp.value = value == null ? '' : String(value);
    inp.placeholder = opts.placeholder || '';
    if (opts.ltr) inp.dir = 'ltr';
    row.appendChild(lab);
    row.appendChild(inp);
    if (opts.hint) row.appendChild(E('div', 'vx-id-hint', opts.hint));
    return { row: row, input: inp };
  }

  function buildEditor(o) {
    var d = o.draft;
    var sec = E('section', 'vx-id-editor');
    sec.setAttribute('aria-label', 'ویرایش کارت هویت');

    var head = E('div', 'vx-id-ed-head');
    head.appendChild(E('h3', 'vx-id-ed-title', 'ویرایش کارت'));
    sec.appendChild(head);

    var status = E('div', 'vx-id-ed-status', '');
    status.id = 'id-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    sec.appendChild(status);

    var enabledSw = switchRow('نمایش عمومی کارت', 'کارت به‌صورت پیش‌فرض خصوصی است؛ با روشن کردن این گزینه لینک عمومی کارت برای همه نمایش داده می‌شود.', d.enabled === true, function (v) {
      o.draft.enabled = v;
      renderCardPreview(o);
    }, 'enabled');
    enabledSw.control.id = 'id-public';
    sec.appendChild(enabledSw.row);

    var headline = inputField('عنوان کارت', 'id-headline', d.headline, { max: 80, placeholder: 'مثلاً طراح محصول · سازنده' });
    headline.input.addEventListener('input', function () {
      o.draft.headline = headline.input.value;
      renderCardPreview(o);
    });
    sec.appendChild(headline.row);

    var loc = inputField('موقعیت مکانی', 'id-location', d.location, { max: 60, placeholder: 'مثلاً تهران، ایران' });
    loc.input.addEventListener('input', function () {
      o.draft.location = loc.input.value;
      renderCardPreview(o);
    });
    sec.appendChild(loc.row);

    var web = inputField('وب‌سایت', 'id-website', d.website, { max: 160, placeholder: 'https://example.com', ltr: true, hint: 'فقط نشانی‌های http یا https پذیرفته می‌شوند.' });
    web.input.addEventListener('input', function () {
      o.draft.website = web.input.value;
      renderCardPreview(o);
    });
    sec.appendChild(web.row);

    /* style */
    var styleField = E('div', 'vx-id-field');
    styleField.appendChild(E('div', 'vx-id-label', 'سبک کارت'));
    var stylesRow = E('div', 'vx-id-chips');
    var styleBtns = {};
    ID_STYLES.forEach(function (st) {
      var b = E('button', 'vx-id-style-chip', st[1]);
      b.type = 'button';
      b.dataset.idStyle = st[0];
      b.setAttribute('aria-pressed', d.style === st[0] ? 'true' : 'false');
      if (d.style === st[0]) b.classList.add('on');
      b.onclick = function () {
        o.draft.style = st[0];
        syncEditorUI(o);
        renderCardPreview(o);
        vibrate(8);
      };
      styleBtns[st[0]] = b;
      stylesRow.appendChild(b);
    });
    styleField.appendChild(stylesRow);
    sec.appendChild(styleField);

    /* accent swatches */
    var accentField = E('div', 'vx-id-field');
    accentField.appendChild(E('div', 'vx-id-label', 'رنگ کارت'));
    var swWrap = E('div', 'vx-id-swatches');
    var swBtns = {};
    ID_ACCENTS.forEach(function (a) {
      var b = E('button', 'vx-id-swatch');
      b.type = 'button';
      b.dataset.idAccent = a[0];
      b.setAttribute('aria-label', 'رنگ ' + a[1]);
      b.setAttribute('aria-pressed', 'false');
      b.title = a[1];
      b.style.setProperty('--sw', a[2]);
      b.appendChild(E('span', 'vx-id-swatch-dot'));
      b.onclick = function () {
        o.draft.accent = a[0];
        syncEditorUI(o);
        renderCardPreview(o);
        vibrate(8);
      };
      swBtns[a[0]] = b;
      swWrap.appendChild(b);
    });
    var customBtn = E('button', 'vx-id-swatch vx-id-swatch-custom');
    customBtn.type = 'button';
    customBtn.dataset.idAccent = 'custom';
    customBtn.setAttribute('aria-label', 'رنگ سفارشی');
    customBtn.setAttribute('aria-pressed', 'false');
    customBtn.title = 'سفارشی';
    customBtn.style.setProperty('--sw', normHex(d.accentCustom) || '#5B86FF');
    customBtn.appendChild(E('span', 'vx-id-swatch-dot'));
    customBtn.onclick = function () {
      if (!normHex(o.draft.accentCustom)) o.draft.accentCustom = '#5B86FF';
      o.draft.accent = 'custom';
      syncEditorUI(o);
      renderCardPreview(o);
      vibrate(8);
    };
    swBtns.custom = customBtn;
    swWrap.appendChild(customBtn);
    accentField.appendChild(swWrap);

    var customRow = E('div', 'vx-id-color-row');
    var colorLab = E('label', 'vx-id-label', 'رنگ سفارشی');
    colorLab.setAttribute('for', 'id-accent-color');
    var colorInp = E('input', 'vx-id-color');
    colorInp.type = 'color';
    colorInp.id = 'id-accent-color';
    colorInp.value = normHex(d.accentCustom) || (d.accent === 'custom' ? accentHex('custom', d.accentCustom) : '#5B86FF');
    colorInp.setAttribute('aria-label', 'انتخاب رنگ سفارشی');
    var colorHex = E('span', 'vx-id-hex-val', colorInp.value.toUpperCase());
    colorHex.dir = 'ltr';
    colorInp.addEventListener('input', function () {
      var h = normHex(colorInp.value);
      if (!h) return;
      o.draft.accent = 'custom';
      o.draft.accentCustom = h;
      colorHex.textContent = h;
      syncEditorUI(o);
      renderCardPreview(o);
    });
    customRow.appendChild(colorLab);
    customRow.appendChild(colorInp);
    customRow.appendChild(colorHex);
    accentField.appendChild(customRow);
    sec.appendChild(accentField);

    var sinceSw = switchRow('نمایش تاریخ عضویت', 'تاریخ پیوستن به VortexGram روی کارت نمایش داده می‌شود.', d.showSince !== false, function (v) {
      o.draft.showSince = v;
      renderCardPreview(o);
    }, 'since');
    sinceSw.control.id = 'id-since';
    sec.appendChild(sinceSw.row);

    /* Sticky bottom glass bar: «ذخیره» + «انصراف» (lifts with the mobile keyboard). */
    var save = BTN('vx-id-save vx-id-save-primary', 'save', 'ذخیره');
    save.id = 'id-save';
    save.onclick = function () { saveIdentity(o); };
    var cancel = BTN('vx-id-save vx-id-cancel', 'x', 'انصراف');
    cancel.id = 'id-cancel';
    cancel.onclick = function () {
      vibrate(8);
      closeCard();
    };
    var bar = o.refs.bottombar;
    if (bar) {
      bar.textContent = '';
      bar.appendChild(save);
      bar.appendChild(cancel);
      bar.classList.add('on');
    }

    o.refs.ed = {
      status: status,
      headline: headline.input, location: loc.input, website: web.input,
      color: colorInp, colorHex: colorHex,
      styleBtns: styleBtns, swBtns: swBtns,
      enabled: enabledSw.control, since: sinceSw.control,
      saves: [save]
    };
    syncEditorUI(o);
    return sec;
  }

  function syncEditorUI(o) {
    if (!o || !o.refs || !o.refs.ed) return;
    var d = o.draft, ed = o.refs.ed;
    Object.keys(ed.styleBtns).forEach(function (k) {
      var on = d.style === k;
      ed.styleBtns[k].classList.toggle('on', on);
      ed.styleBtns[k].setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    Object.keys(ed.swBtns).forEach(function (k) {
      var on = d.accent === k;
      ed.swBtns[k].classList.toggle('on', on);
      ed.swBtns[k].setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var hex = normHex(d.accentCustom) || '#5B86FF';
    if (ed.swBtns.custom) ed.swBtns.custom.style.setProperty('--sw', hex);
    if (ed.color && !ed.color.matches(':focus')) ed.color.value = hex;
    if (ed.colorHex) ed.colorHex.textContent = (d.accent === 'custom' ? hex : '—');
    if (ed.enabled) {
      var onPub = d.enabled === true;
      ed.enabled.classList.toggle('on', onPub);
      ed.enabled.setAttribute('aria-checked', onPub ? 'true' : 'false');
    }
  }

  function setStatus(o, text, ok) {
    if (!o || !o.refs || !o.refs.ed) return;
    var s = o.refs.ed.status;
    s.textContent = text || '';
    s.classList.toggle('ok', !!ok);
    s.classList.toggle('err', ok === false);
  }

  function saveIdentity(o) {
    if (!o || !o.loaded || o.saving) return;
    var d = o.draft;
    var website = String(d.website || '').trim();
    if (website && !/^https?:\/\//i.test(website)) {
      setStatus(o, 'نشانی وب‌سایت باید با http:// یا https:// شروع شود', false);
      say('نشانی وب‌سایت نامعتبر است', 'error');
      if (o.refs.ed && o.refs.ed.website) { try { o.refs.ed.website.focus(); } catch (e) {} }
      return;
    }
    var custom = String(d.accentCustom || '').trim();
    if (d.accent === 'custom' && !normHex(custom)) {
      setStatus(o, 'رنگ سفارشی باید کد هگز معتبر باشد', false);
      say('رنگ سفارشی نامعتبر است', 'error');
      return;
    }
    var payload = {
      enabled: d.enabled === true,
      headline: String(d.headline || '').trim(),
      location: String(d.location || '').trim(),
      website: website,
      accent: d.accent,
      accentCustom: d.accent === 'custom' ? normHex(custom) : '',
      style: d.style,
      showSince: d.showSince !== false
    };
    o.saving = true;
    var saves = (o.refs.ed && o.refs.ed.saves) || [];
    saves.forEach(function (b) { b.disabled = true; });
    setStatus(o, 'در حال ذخیره…', null);
    apiCall('/api/identity', { method: 'PUT', body: JSON.stringify(payload) }).then(function (res) {
      o.saving = false;
      saves.forEach(function (b) { b.disabled = false; });
      if (!overlay || overlay !== o || o.closed) return;
      if (!res.ok || !res.d.identity) {
        setStatus(o, res.d.error || 'ذخیره ناموفق بود', false);
        say(res.d.error || 'ذخیره ناموفق بود', 'error');
        return;
      }
      var id = res.d.identity;
      o.draft = {
        headline: id.headline || '', location: id.location || '', website: id.website || '',
        accent: id.accent || 'blue', accentCustom: id.accentCustom || '',
        style: id.style || 'glass', showSince: id.showSince !== false,
        enabled: id.enabled === true
      };
      o.card.headline = o.draft.headline;
      o.card.location = o.draft.location;
      o.card.website = o.draft.website;
      o.card.accent = o.draft.accent;
      o.card.accentCustom = o.draft.accentCustom;
      o.card.style = o.draft.style;
      o.card.showSince = o.draft.showSince;
      o.card.enabled = o.draft.enabled;
      syncEditorUI(o);
      renderCardPreview(o);
      setStatus(o, 'ذخیره شد ✓', true);
      say('کارت هویت ذخیره شد');
      vibrate(12);
    }).catch(function () {
      o.saving = false;
      saves.forEach(function (b) { b.disabled = false; });
      if (!overlay || overlay !== o || o.closed) return;
      setStatus(o, 'خطای شبکه — دوباره تلاش کن', false);
      say('خطای شبکه — ذخیره نشد', 'error');
    });
  }

  function doCopyLink(o) {
    var link = cardLink(o.username);
    copyText(link).then(function (ok) {
      say(ok ? 'لینک کارت کپی شد' : link);
      if (ok) vibrate(8);
    });
  }

  /* ── PNG export (on-device canvas, no external service) ───────────────── */
  function roundRect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
  function wrapLines(ctx, text, maxW, maxLines) {
    var words = String(text || '').split(/\s+/).filter(Boolean);
    var lines = [], cur = '';
    for (var i = 0; i < words.length; i++) {
      var test = cur ? cur + ' ' + words[i] : words[i];
      if (cur && ctx.measureText(test).width > maxW) {
        lines.push(cur);
        cur = words[i];
        if (lines.length >= maxLines) { cur = ''; break; }
      } else cur = test;
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    return lines;
  }
  function loadImgForCanvas(img) {
    return new Promise(function (resolve) {
      if (!img) { resolve(null); return; }
      if (img.complete && img.naturalWidth) { resolve(img); return; }
      var done = false;
      var fin = function (v) { if (done) return; done = true; clearTimeout(tm); resolve(v); };
      var tm = setTimeout(function () { fin(null); }, 1600);
      img.addEventListener('load', function () { fin(img.naturalWidth ? img : null); });
      img.addEventListener('error', function () { fin(null); });
    });
  }
  function drawCardCanvas(d, link, avatarImg) {
    return loadImgForCanvas(avatarImg).then(function (img) {
      var W = 900, H = 1250;
      var canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      var ctx = canvas.getContext('2d');
      var accent = accentHex(d.accent, d.accentCustom);
      var ac = hexToRgb(accent);
      var dark = '#0A0F1E';
      var bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, mixHex(accent, dark, 0.72));
      bg.addColorStop(0.5, dark);
      bg.addColorStop(1, '#060913');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      function orb(cx, cy, r, a) {
        var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        g.addColorStop(0, rgbStr(ac, a));
        g.addColorStop(1, rgbStr(ac, 0));
        ctx.fillStyle = g;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      }
      orb(160, 180, 300, 0.42);
      orb(780, 760, 360, 0.28);
      orb(820, 120, 220, 0.22);

      /* glass panel */
      roundRect(ctx, 55, 55, W - 110, H - 110, 46);
      ctx.fillStyle = 'rgba(15, 22, 42, 0.72)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = rgbStr(ac, 0.55);
      ctx.stroke();

      /* header */
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.direction = 'rtl';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 26px Vazirmatn, system-ui, sans-serif';
      ctx.fillText('VortexGram', W / 2 - 46, 118);
      ctx.font = '500 20px Vazirmatn, system-ui, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.fillText(!d.enabled ? 'کارت خصوصی' : 'کارت هویت', W / 2 + 86, 119);
      ctx.fillStyle = rgbStr(ac, 0.85);
      ctx.beginPath(); ctx.arc(W / 2 - 160, 118, 7, 0, Math.PI * 2); ctx.fill();

      /* avatar */
      var avX = W / 2, avY = 292, avR = 96;
      var ag = ctx.createLinearGradient(avX - avR, avY - avR, avX + avR, avY + avR);
      ag.addColorStop(0, accent);
      ag.addColorStop(1, mixHex(accent, '#0A0F1E', 0.45));
      ctx.save();
      ctx.beginPath(); ctx.arc(avX, avY, avR, 0, Math.PI * 2); ctx.closePath();
      ctx.fillStyle = ag; ctx.fill();
      ctx.clip();
      var drewImg = false;
      if (img) { try { ctx.drawImage(img, avX - avR, avY - avR, avR * 2, avR * 2); drewImg = true; } catch (e) { drewImg = false; } }
      if (!drewImg) {
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 78px Vazirmatn, system-ui, sans-serif';
        ctx.fillText(initialsOf(d), avX, avY + 4);
      }
      ctx.restore();
      ctx.beginPath(); ctx.arc(avX, avY, avR + 5, 0, Math.PI * 2);
      ctx.lineWidth = 5; ctx.strokeStyle = rgbStr(ac, 0.85); ctx.stroke();

      /* name + handle */
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 46px Vazirmatn, system-ui, sans-serif';
      ctx.fillText(String(d.displayName || d.username || '').slice(0, 40), W / 2, 438);
      ctx.font = '500 26px Vazirmatn, system-ui, sans-serif';
      ctx.fillStyle = rgbStr(ac, 0.95);
      ctx.fillText('@' + String(d.username || ''), W / 2, 494);

      /* headline */
      var y = 550;
      var headline = String(d.headline || '').trim();
      if (headline) {
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.font = '600 28px Vazirmatn, system-ui, sans-serif';
        var hl = wrapLines(ctx, headline, 650, 2);
        hl.forEach(function (ln) { ctx.fillText(ln, W / 2, y); y += 38; });
      }
      /* bio */
      var bio = String(d.bio || '').trim();
      if (bio) {
        ctx.fillStyle = 'rgba(255,255,255,0.62)';
        ctx.font = '400 23px Vazirmatn, system-ui, sans-serif';
        var bl = wrapLines(ctx, bio, 640, 2);
        y += 4;
        bl.forEach(function (ln) { ctx.fillText(ln, W / 2, y); y += 32; });
      }
      /* meta rows */
      y = Math.max(y + 20, 700);
      ctx.font = '500 23px Vazirmatn, system-ui, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      var loc = String(d.location || '').trim();
      if (loc) { ctx.fillText('📍 ' + loc, W / 2, y); y += 38; }
      var site = String(d.website || '').trim();
      if (site && /^https?:\/\//i.test(site)) {
        ctx.direction = 'ltr';
        ctx.fillText(site.replace(/^https?:\/\//i, '').replace(/\/$/, '').slice(0, 48), W / 2, y);
        ctx.direction = 'rtl';
        y += 38;
      }
      if (d.showSince) {
        var since = fmtSince(d.memberSince);
        if (since) { ctx.fillText('عضو از ' + since, W / 2, y); y += 36; }
      }

      /* QR tile */
      var tile = 196, qx = (W - tile) / 2, qy = 880;
      roundRect(ctx, qx, qy, tile, tile, 24);
      ctx.fillStyle = '#F7F9FC'; ctx.fill();
      try {
        if (window.VXQR && window.VXQR.encode) {
          var qr = window.VXQR.encode(link);
          var n = qr.modules.length, quiet = 4, cell = tile / (n + quiet * 2);
          ctx.fillStyle = '#0B1226';
          for (var r = 0; r < n; r++) {
            for (var c = 0; c < n; c++) {
              if (qr.modules[r][c]) ctx.fillRect(qx + (c + quiet) * cell, qy + (r + quiet) * cell, Math.ceil(cell), Math.ceil(cell));
            }
          }
        }
      } catch (e) {}
      ctx.fillStyle = 'rgba(255,255,255,0.62)';
      ctx.font = '500 21px Vazirmatn, system-ui, sans-serif';
      ctx.fillText('اسکن کن تا کارت را ببینی', W / 2, 1110);
      ctx.fillStyle = rgbStr(ac, 0.85);
      ctx.font = '600 19px Vazirmatn, system-ui, sans-serif';
      ctx.fillText('VortexGram ID  ·  /id/' + String(d.username || ''), W / 2, 1152);
      return canvas;
    });
  }
  function downloadCard(o) {
    if (!o || !o.loaded) return;
    var d = previewData(o);
    var link = cardLink(o.username);
    var avatarImg = null;
    try { avatarImg = o.refs.cardWrap ? o.refs.cardWrap.querySelector('.vx-id-av img') : null; } catch (e) {}
    drawCardCanvas(d, link, avatarImg).then(function (canvas) {
      return new Promise(function (resolve) {
        try { canvas.toBlob(function (b) { resolve(b); }, 'image/png'); }
        catch (e) { resolve(null); }
      });
    }).then(function (blob) {
      if (!blob) { say('ذخیرهٔ تصویر ناموفق بود', 'error'); return; }
      var a = document.createElement('a');
      var url = URL.createObjectURL(blob);
      a.href = url;
      a.download = (o.username || 'identity') + '-card.png';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { a.remove(); URL.revokeObjectURL(url); } catch (e) {} }, 1600);
      say('تصویر کارت ذخیره شد');
      vibrate(10);
    }).catch(function () {
      say('ذخیرهٔ تصویر ناموفق بود', 'error');
    });
  }

  function closeCard() {
    var o = overlay;
    if (!o) return;
    overlay = null;
    o.closed = true;
    try { if (o.keyHandler) document.removeEventListener('keydown', o.keyHandler); } catch (e) {}
    try { if (o.root && o.root.parentNode) o.root.parentNode.removeChild(o.root); } catch (e) {}
    try { if (typeof vxOverlayClose === 'function') vxOverlayClose(); } catch (e) {}
    try { if (o.restoreFocus && o.restoreFocus.focus && document.contains(o.restoreFocus)) o.restoreFocus.focus(); } catch (e) {}
  }

  function openCard(username, opts) {
    username = String(username || '').trim().replace(/^@/, '');
    if (!username) return;
    opts = opts || {};
    if (overlay) closeCard();
    var root = E('div', 'vx-id-overlay');
    root.dir = 'rtl';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'کارت هویت');
    root._vxClose = function () { closeCard(); };
    var o = {
      root: root, username: username, restoreFocus: document.activeElement,
      card: null, draft: null, self: false, loaded: false, saving: false,
      closed: false, refs: {}, keyHandler: null, editing: !!opts.edit
    };
    overlay = o;
    buildOverlayChrome(o);
    document.body.appendChild(root);
    try {
      if (typeof VX_FULL_OVERLAYS !== 'undefined' && !VX_FULL_OVERLAYS.some(function (k) { return k.sel === '.vx-id-overlay'; })) {
        VX_FULL_OVERLAYS.push({ sel: '.vx-id-overlay', close: '_vxClose' });
      }
    } catch (e) {}
    try { if (typeof vxOverlayOpen === 'function') vxOverlayOpen(); } catch (e) {}
    o.keyHandler = function (ev) {
      if (!overlay || overlay !== o) return;
      if (ev.key === 'Escape') {
        ev.preventDefault(); ev.stopPropagation();
        closeCard();
      }
    };
    try { document.addEventListener('keydown', o.keyHandler); } catch (e) {}
    fetchCard(o);
  }

  /* ═══════════════════════════════════════════════════════════════════════
     THEME BUILDER
     ═══════════════════════════════════════════════════════════════════════ */
  function loadPresets() {
    try {
      var raw = localStorage.getItem(PRESETS_LS);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (p) {
        return p && typeof p === 'object' && typeof p.name === 'string' && p.snap && typeof p.snap === 'object';
      }).slice(0, MAX_SAVED);
    } catch (e) { return []; }
  }
  function savePresets(list) {
    try {
      localStorage.setItem(PRESETS_LS, JSON.stringify(list.slice(0, MAX_SAVED)));
      return true;
    } catch (e) { return false; }
  }
  var currentSyncAll = null;
  function builderSection(title, iconName) {
    var sec = E('section', 'tb-section');
    var h = E('h3', 'tb-section-title');
    h.appendChild(IC(iconName));
    h.appendChild(E('span', '', title));
    sec.appendChild(h);
    return sec;
  }
  function chipRow(parent, labelText, options, getVal, onPick, testPrefix) {
    var row = E('div', 'tb-row');
    row.appendChild(E('div', 'tb-row-label', labelText));
    var chips = E('div', 'tb-chips');
    var btns = {};
    options.forEach(function (opt) {
      var val = opt[0], label = opt[1];
      var b = E('button', 'tb-chip', label);
      b.type = 'button';
      b.dataset.tb = testPrefix + ':' + val;
      b.setAttribute('aria-pressed', getVal() === val ? 'true' : 'false');
      if (getVal() === val) b.classList.add('on');
      b.onclick = function () {
        onPick(val);
        vibrate(8);
        if (currentSyncAll) currentSyncAll();
      };
      btns[val] = b;
      chips.appendChild(b);
    });
    row.appendChild(chips);
    parent.appendChild(row);
    return {
      sync: function () {
        Object.keys(btns).forEach(function (k) {
          var on = getVal() === k;
          btns[k].classList.toggle('on', on);
          btns[k].setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      }
    };
  }
  function switchLine(parent, labelText, hint, getVal, setVal, testKey) {
    var row = E('div', 'tb-switch-row');
    var txt = E('div', 'tb-switch-txt');
    txt.appendChild(E('span', 'tb-switch-label', labelText));
    if (hint) txt.appendChild(E('span', 'tb-switch-hint', hint));
    var sw = E('button', 'tb-switch');
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-label', labelText);
    sw.dataset.tb = testKey;
    sw.onclick = function () {
      var nv = !getVal();
      setVal(nv);
      vibrate(8);
      if (currentSyncAll) currentSyncAll();
    };
    row.appendChild(txt); row.appendChild(sw);
    parent.appendChild(row);
    return {
      sync: function () {
        var on = !!getVal();
        sw.classList.toggle('on', on);
        sw.setAttribute('aria-checked', on ? 'true' : 'false');
      }
    };
  }

  function renderBuilder(host) {
    if (!host) return;
    host.textContent = '';
    var D = window.VXDesign;
    if (!D) {
      host.appendChild(E('div', 'placeholder', 'موتور تم در دسترس نیست.'));
      return;
    }
    var page = E('div', 'tb-page');
    host.appendChild(page);
    var syncers = [];
    var preview = { sync: function () {} };

    function syncAll() {
      syncers.forEach(function (s) { try { s.sync(); } catch (e) {} });
      try { preview.sync(); } catch (e) {}
    }
    currentSyncAll = syncAll;
    function afterChange() {
      try { if (typeof applyAppearance === 'function') applyAppearance(); } catch (e) {}
      syncAll();
    }
    function setAndSync(fn) {
      try { fn(); } catch (e) {}
      afterChange();
    }

    /* hero */
    var hero = E('div', 'tb-hero');
    var heroTxt = E('div', 'tb-hero-txt');
    heroTxt.appendChild(E('h2', 'tb-hero-title', 'تم خودت را بساز'));
    heroTxt.appendChild(E('p', 'tb-hero-sub', 'تم را زنده تغییر بده، پیش‌نمایش بگیر و به‌عنوان پیش‌تنظیم ذخیره کن.'));
    hero.appendChild(heroTxt);
    var resetBtn = BTN('tb-hero-btn', 'rotate-ccw', 'بازنشانی');
    resetBtn.dataset.tb = 'reset';
    resetBtn.setAttribute('aria-label', 'بازنشانی به تم پیش‌فرض');
    resetBtn.onclick = function () {
      var run = function () {
        try { D.reset(); } catch (e) {}
        afterChange();
        say('تم به پیش‌فرض بازگشت');
        vibrate(10);
      };
      if (typeof uConfirm === 'function') {
        uConfirm('همهٔ تنظیمات ظاهر به حالت پیش‌فرض برگردد؟').then(function (ok) { if (ok) run(); });
      } else run();
    };
    hero.appendChild(resetBtn);
    page.appendChild(hero);

    /* live preview mock */
    var pv = E('div', 'tb-preview');
    pv.setAttribute('aria-hidden', 'true');
    var pvTop = E('div', 'tb-pv-top');
    var pvAv = E('span', 'tb-pv-av', 'و');
    var pvNameWrap = E('div', 'tb-pv-name-wrap');
    pvNameWrap.appendChild(E('span', 'tb-pv-name', 'گفتگوی زنده'));
    var pvStatus = E('span', 'tb-pv-status', 'آنلاین');
    pvNameWrap.appendChild(pvStatus);
    var pvDot = E('span', 'tb-pv-dot');
    pvTop.appendChild(pvAv); pvTop.appendChild(pvNameWrap); pvTop.appendChild(pvDot);
    var pvBody = E('div', 'tb-pv-body');
    var inB = E('div', 'tb-pv-bubble in', 'سلام! این پیش‌نمایش تم جدید است.');
    var outB = E('div', 'tb-pv-bubble out', 'عالیه، رنگ و حباب‌ها رو دوست دارم ✨');
    var metaB = E('div', 'tb-pv-meta', '۱۲:۳۰ ✓✓');
    var outWrap = E('div', 'tb-pv-out-wrap');
    outWrap.appendChild(outB); outWrap.appendChild(metaB);
    pvBody.appendChild(inB); pvBody.appendChild(outWrap);
    var pvInput = E('div', 'tb-pv-input');
    pvInput.appendChild(E('span', 'tb-pv-input-txt', 'پیام…'));
    var pvSend = E('span', 'tb-pv-send');
    pvSend.appendChild(IC('send'));
    pvInput.appendChild(pvSend);
    pv.appendChild(pvTop); pv.appendChild(pvBody); pv.appendChild(pvInput);
    page.appendChild(pv);
    preview.sync = function () {
      /* CSS variables are applied live by VXDesign; only update accent chip text */
    };

    /* mode + theme */
    var secMode = builderSection('حالت و تم', 'sun');
    syncers.push(chipRow(secMode, 'حالت نمایش', OPT.pref, function () { return D.pref; }, function (v) {
      setAndSync(function () { D.setPref(v); });
    }, 'mode'));
    var themeOpts = (D.themes || ['night', 'dark', 'day']).map(function (t) { return [t, THEME_LABELS[t] || t]; });
    syncers.push(chipRow(secMode, 'گونهٔ تم', themeOpts, function () { return D.theme; }, function (v) {
      setAndSync(function () { D.setTheme(v); });
    }, 'theme'));
    page.appendChild(secMode);

    /* accent */
    var secAccent = builderSection('رنگ تأکید', 'palette');
    var swRow = E('div', 'tb-swatches');
    var swBtns = {};
    ACCENT_OPTIONS.forEach(function (a) {
      var b = E('button', 'tb-swatch');
      b.type = 'button';
      b.dataset.tb = 'accent:' + a[0];
      b.title = a[1];
      b.setAttribute('aria-label', 'رنگ ' + a[1]);
      b.style.setProperty('--sw', a[2]);
      b.appendChild(E('span', 'tb-swatch-dot'));
      b.onclick = function () {
        setAndSync(function () { D.setAccent(a[0]); });
        vibrate(8);
      };
      swBtns[a[0]] = b;
      swRow.appendChild(b);
    });
    secAccent.appendChild(swRow);
    var customAccentRow = E('div', 'tb-custom-accent');
    var cLab = E('label', 'tb-row-label', 'رنگ سفارشی');
    cLab.setAttribute('for', 'tb-accent-color');
    var cInp = E('input', 'tb-color');
    cInp.type = 'color';
    cInp.id = 'tb-accent-color';
    cInp.value = normHex(D.accentCustom) || '#5B86FF';
    cInp.setAttribute('aria-label', 'رنگ تأکید سفارشی');
    var cHex = E('span', 'tb-hex', (D.accent === 'custom' ? accentHex('custom', D.accentCustom) : '#5B86FF'));
    cHex.dir = 'ltr';
    cInp.addEventListener('input', function () {
      var h = normHex(cInp.value);
      if (!h) return;
      setAndSync(function () { D.setAccent('custom', h); });
      vibrate(6);
    });
    customAccentRow.appendChild(cLab);
    customAccentRow.appendChild(cInp);
    customAccentRow.appendChild(cHex);
    secAccent.appendChild(customAccentRow);
    syncers.push({
      sync: function () {
        Object.keys(swBtns).forEach(function (k) {
          var on = D.accent === k;
          swBtns[k].classList.toggle('on', on);
          swBtns[k].setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        var h = (D.accent === 'custom' ? accentHex('custom', D.accentCustom) : normHex(D.accentCustom)) || '#5B86FF';
        if (!cInp.matches(':focus')) cInp.value = h;
        cHex.textContent = D.accent === 'custom' ? h : '—';
      }
    });
    page.appendChild(secAccent);

    /* glass & effects */
    var secFx = builderSection('شیشه و جلوه‌ها', 'sparkles');
    syncers.push(switchLine(secFx, 'شیشهٔ مایع', 'افکت بلور و شفافیت روی پنل‌ها', function () { return !!D.glass; }, function (v) { setAndSync(function () { D.setGlass(v); }); }, 'glass'));
    syncers.push(switchLine(secFx, 'شفق پس‌زمینه', 'نورهای رنگی متحرک در پس‌زمینه', function () { return !!D.aurora; }, function (v) { setAndSync(function () { D.setAurora(v); }); }, 'aurora'));
    syncers.push(switchLine(secFx, 'انیمیشن‌ها', 'ترنزیشن‌ها و حرکت‌های رابط', function () { return !!D.animations; }, function (v) { setAndSync(function () { D.setAnimations(v); }); }, 'animations'));
    syncers.push(switchLine(secFx, 'حرکت پس‌زمینه', 'حرکت آرام پس‌زمینهٔ گفتگو', function () { return !!D.wallMotion; }, function (v) { setAndSync(function () { D.setWallMotion(v); }); }, 'wallMotion'));
    syncers.push(switchLine(secFx, 'کاهش شیشه', 'بلور را برای دستگاه‌های ضعیف‌تر کم کن', function () { return !!D.reduceGlass; }, function (v) { setAndSync(function () { D.setReduceGlass(v); }); }, 'reduceGlass'));
    page.appendChild(secFx);

    /* layout & shape */
    var secShape = builderSection('شکل و چیدمان', 'sliders-horizontal');
    syncers.push(chipRow(secShape, 'گردی پنل‌ها', OPT.uiRadius, function () { return D.uiRadius; }, function (v) { setAndSync(function () { D.setUiRadius(v); }); }, 'uiRadius'));
    syncers.push(chipRow(secShape, 'گردی حباب‌ها', OPT.bubbleRadius, function () { return D.bubbleRadius; }, function (v) { setAndSync(function () { D.setBubbleRadius(v); }); }, 'bubbleRadius'));
    syncers.push(chipRow(secShape, 'سبک حباب', OPT.bubbleStyle, function () { return D.bubbleStyle; }, function (v) { setAndSync(function () { D.setBubbleStyle(v); }); }, 'bubbleStyle'));
    syncers.push(chipRow(secShape, 'چگالی', OPT.density, function () { return D.density; }, function (v) { setAndSync(function () { D.setDensity(v); }); }, 'density'));
    syncers.push(chipRow(secShape, 'قلم', OPT.font, function () { return D.font; }, function (v) { setAndSync(function () { D.setFont(v); }); }, 'font'));
    syncers.push(chipRow(secShape, 'اندازهٔ متن', OPT.textScale, function () { return D.textScale; }, function (v) { setAndSync(function () { D.setTextScale(v); }); }, 'textScale'));
    syncers.push(chipRow(secShape, 'پس‌زمینهٔ گفتگو', OPT.wallpaper, function () { return D.wallpaper; }, function (v) { setAndSync(function () { D.setWallpaper(v); }); }, 'wallpaper'));
    page.appendChild(secShape);

    /* built-in presets */
    var secBuiltin = builderSection('پیش‌تنظیم‌های آماده', 'star');
    var bGrid = E('div', 'tb-preset-grid');
    BUILTIN_PRESETS.forEach(function (p) {
      var card = E('div', 'tb-preset');
      var info = E('div', 'tb-preset-info');
      info.appendChild(E('b', 'tb-preset-name', p.name));
      info.appendChild(E('span', 'tb-preset-desc', p.desc));
      var apply = BTN('tb-preset-apply', 'check', 'اعمال');
      apply.dataset.tbPreset = p.id;
      apply.onclick = function () {
        setAndSync(function () { D.applySnapshot(p.snap); });
        say('پیش‌تنظیم «' + p.name + '» اعمال شد');
        vibrate(10);
      };
      card.appendChild(info); card.appendChild(apply);
      bGrid.appendChild(card);
    });
    secBuiltin.appendChild(bGrid);
    page.appendChild(secBuiltin);

    /* saved presets */
    var secSaved = builderSection('تم‌های ذخیره‌شده', 'save');
    var saveRow = E('div', 'tb-save-row');
    var nameInp = E('input', 'tb-name-input');
    nameInp.id = 'tb-save-name';
    nameInp.type = 'text';
    nameInp.maxLength = 30;
    nameInp.placeholder = 'نام تم (مثلاً شب آرام)';
    nameInp.setAttribute('aria-label', 'نام تم برای ذخیره');
    var saveBtn = BTN('tb-save-btn', 'plus', 'ذخیرهٔ تم');
    saveBtn.id = 'tb-save';
    saveBtn.onclick = function () {
      var name = String(nameInp.value || '').trim().slice(0, 30);
      if (!name) {
        name = 'تم من ' + (loadPresets().length + 1);
      }
      var list = loadPresets();
      var snap = D.snapshot();
      var existing = null;
      for (var i = 0; i < list.length; i++) { if (list[i].name === name) { existing = list[i]; break; } }
      if (existing) {
        existing.snap = snap;
        existing.at = Date.now();
      } else {
        if (list.length >= MAX_SAVED) {
          say('حداکثر ' + MAX_SAVED + ' تم ذخیره‌شده — یکی را حذف کن', 'error');
          return;
        }
        list.push({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name, snap: snap, at: Date.now() });
      }
      if (!savePresets(list)) { say('ذخیرهٔ تم ناموفق بود', 'error'); return; }
      nameInp.value = '';
      renderSaved();
      say('تم «' + name + '» ذخیره شد');
      vibrate(10);
    };
    saveRow.appendChild(nameInp); saveRow.appendChild(saveBtn);
    secSaved.appendChild(saveRow);
    var savedList = E('div', 'tb-saved-list');
    secSaved.appendChild(savedList);
    page.appendChild(secSaved);

    function renderSaved() {
      savedList.textContent = '';
      var list = loadPresets();
      if (!list.length) {
        var empty = E('div', 'tb-saved-empty', 'هنوز تمی ذخیره نکرده‌ای. تم فعلی را با یک نام ذخیره کن تا بعداً یک‌کلیکی برگردی.');
        savedList.appendChild(empty);
        return;
      }
      list.forEach(function (p) {
        var item = E('div', 'tb-saved-item');
        item.dataset.presetId = p.id;
        var info = E('div', 'tb-preset-info');
        info.appendChild(E('b', 'tb-preset-name', p.name));
        var when = '';
        try { when = new Intl.DateTimeFormat('fa-IR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(p.at || Date.now())); } catch (e) {}
        info.appendChild(E('span', 'tb-preset-desc', when ? 'ذخیره: ' + when : 'تم ذخیره‌شده'));
        var acts = E('div', 'tb-saved-acts');
        var ap = BTN('tb-preset-apply', 'check', 'اعمال');
        ap.dataset.tbApplySaved = p.id;
        ap.onclick = function () {
          setAndSync(function () { D.applySnapshot(p.snap); });
          say('تم «' + p.name + '» اعمال شد');
          vibrate(10);
        };
        var del = BTN('tb-preset-del', 'trash-2', null, 'حذف تم ' + p.name);
        del.dataset.tbDelete = p.id;
        del.onclick = function () {
          var runDel = function () {
            var next = loadPresets().filter(function (x) { return x.id !== p.id; });
            savePresets(next);
            renderSaved();
            say('تم حذف شد');
            vibrate(8);
          };
          if (typeof uConfirm === 'function') {
            uConfirm('تم «' + p.name + '» حذف شود؟').then(function (ok) { if (ok) runDel(); });
          } else runDel();
        };
        acts.appendChild(ap); acts.appendChild(del);
        item.appendChild(info); item.appendChild(acts);
        savedList.appendChild(item);
      });
      paint(savedList);
    }

    renderSaved();
    syncAll();
    paint(page);
  }

  /* ── public surface ───────────────────────────────────────────────────── */
  V.openCard = openCard;
  V.closeCard = closeCard;
  V.renderBuilder = renderBuilder;
  V.isOpen = function () { return !!overlay; };
  V.cardLink = cardLink;
  V.publicBase = publicBase;
  V.debugState = function () {
    if (!overlay) return { open: false };
    return {
      open: true, username: overlay.username, self: !!overlay.self,
      loaded: !!overlay.loaded, draft: overlay.draft ? Object.assign({}, overlay.draft) : null
    };
  };

  window.VXIdentity = V;
})();
