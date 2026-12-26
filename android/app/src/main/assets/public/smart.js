/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — on-device smart text (Stage 6 + Stage 13 + Stage 14 honesty).

   Honest capability contract:
     - Everything here runs in plain JavaScript: a small fa↔en phrasebook
       (/models/on-device-v1.json) plus deterministic heuristics in
       /smart-worker.js?v=3. There is NO neural language model, no speech
       recognition model, and no GPU/WASM inference — UI and results say so.
     - Summary = extractive heuristic, quick replies = pattern-based,
       rewrite = rule-based, translation = dictionary/phrasebook preview,
       voice text = caption/transcript sidecar passthrough only.

   Privacy contract:
     - This module NEVER sends conversation text to an API. It only loads the
       versioned worker script and — after explicit user consent in the consent
       dialog — the same-origin phrasebook asset /models/on-device-v1.json?v=2.
       Remote AI endpoints remain opt-in in the «ابر (سرور)» tab / «خلاصهٔ ابری»
       link, untouched.
     - The worker is created lazily on first use, so opening a chat without
       using the tools starts no worker at all. The phrasebook is only fetched
       after the user confirms the consent dialog, shows a progress bar with
       the real byte size, can be cancelled mid-download, is cached in Cache
       Storage (localStorage fallback) and can be deleted at any time.

   Public API (window.VXSmart):
     init() / destroy()
     onRoomActivity(rid) / scheduleRefresh(delay) / refreshChips()
     openRoomSheet() / closeSheet() / close()
     renderView(wrap)                         — the «دستیار هوشمند» view
     polish(text) / summarizeText(text) / rewrite(text, mode)
     probeRuntime() / ensureOnDeviceReady() / translate(text) /
     transcribe(msg) / openUnreadSummary(rid) / openConsentDialog() /
     renderSettingsCard(host) / onSettingChanged() / deleteModel()
     debugState()
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var WORKER_URL = '/smart-worker.js?v=3';
  var MODEL_URL = '/models/on-device-v1.json?v=2';
  var MODEL_ID = 'vortex-ondevice-lite';
  var MODEL_VERSION = 1;
  var MODEL_BYTES = 9808;
  var MODEL_STORE_KEY = 'vx_ondevice_model_v1';
  var MODEL_META_KEY = 'vx_ondevice_meta_v1';
  var MODEL_CACHE = 'vx-ondevice-model-v1';
  var MODEL_CACHE_KEY = '/models/on-device-v1.json?v=2';
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  var TONES = [
    { id: 'polish', label: 'ویرایش نگارشی', short: 'نگارشی', icon: 'sparkles' },
    { id: 'formal', label: 'رسمی', short: 'رسمی', icon: 'file-text' },
    { id: 'friendly', label: 'دوستانه', short: 'دوستانه', icon: 'message-square' },
    { id: 'short', label: 'کوتاه', short: 'کوتاه', icon: 'zap' }
  ];

  var S = {
    inited: false,
    worker: null,
    seq: 0,
    pending: new Map(),
    stats: { ops: 0, errors: 0, lastMs: 0 },
    chips: {
      el: null, rid: '', lastKey: '', lastId: '', items: [], loading: false,
      dismissedFor: '', timer: null, seq: 0, error: '', bound: false, rowRO: null
    },
    sheet: null,
    view: null,
    dialog: null,
    consent: null,
    settingsCard: null,
    localTranslations: {},
    localTranscripts: {},
    _localLoaded: {},
    model: {
      loadedFromStorage: false, status: 'none', progress: 0, error: '',
      data: null, bytes: MODEL_BYTES, meta: null, sentToWorker: false,
      job: null, cancel: null, restorePromise: null, gen: 0
    },
    runtime: {
      probed: false, weak: false, reasons: [],
      backend: 'js', engine: 'javascript', neural: false,
      memory: 0, cores: 0, saveData: false, _promise: null
    }
  };

  /* ────────────────────────────── tiny helpers ────────────────────────────── */

  function $(id) { return document.getElementById(id); }
  function appState() {
    try { return (typeof state !== 'undefined') ? state : null; } catch (e) { return null; }
  }
  function icn(n) { return (typeof window.ic === 'function') ? window.ic(n) : '<i data-lucide="' + n + '" class="icon"></i>'; }
  function paint(scope) {
    try {
      if (typeof window.applyIcons === 'function') window.applyIcons(scope);
      else if (window.lucide) window.lucide.createIcons(scope || document);
    } catch (e) {}
  }
  function say(msg, type) {
    try { if (typeof window.toast === 'function') { window.toast(msg, type); return; } } catch (e) {}
    if (type === 'error') { try { console.warn('[smart]', msg); } catch (e) {} }
  }
  function faNum(n) { return String(n == null ? '' : n).replace(/[0-9]/g, function (d) { return FA[+d]; }); }
  function reducedMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function haptic(ms) {
    if (reducedMotion()) return;
    try { if (navigator.vibrate) navigator.vibrate(ms || 8); } catch (e) {}
  }
  function roomTitleSafe(rid) {
    try { if (typeof window.roomTitle === 'function') return window.roomTitle(rid) || rid || ''; } catch (e) {}
    return rid || '';
  }
  function canPost(rid) {
    try { if (typeof window.roomCanPost === 'function') return !!window.roomCanPost(rid); } catch (e) {}
    return true;
  }
  function msgText(m) {
    if (!m || m.deleted) return '';
    var t = m.content != null ? m.content : (m.caption != null ? m.caption : '');
    return typeof t === 'string' ? t : '';
  }
  function displayName(username, rid) {
    var st = appState();
    if (!st || !username) return '';
    if (st.me && username === st.me.username) return 'شما';
    var u = (st.users || []).find(function (x) { return x && x.username === username; });
    if (u && u.displayName) return u.displayName;
    if (rid && rid.indexOf('dm:') === 0) {
      var title = roomTitleSafe(rid);
      if (title) return title;
    }
    return username;
  }
  function messagesFor(rid, limit) {
    var st = appState();
    if (!st || !rid) return [];
    var r = st.rooms && st.rooms[rid];
    var list = (r && Array.isArray(r.messages)) ? r.messages : [];
    var out = [];
    var start = Math.max(0, list.length - (limit || 140));
    for (var i = start; i < list.length; i++) {
      var m = list[i];
      if (!m || m.deleted) continue;
      var text = msgText(m);
      if (!text.trim()) continue;
      out.push({
        id: m.id || '',
        from: m.from || '',
        name: displayName(m.from, rid),
        mine: !!(st.me && m.from === st.me.username),
        time: +m.time || 0,
        text: text.slice(0, 6000)
      });
    }
    return out;
  }
  function lastKeyOf(msgs) {
    var last = msgs[msgs.length - 1];
    if (!last) return '';
    return String(last.id || (last.time + ':' + last.text.slice(0, 24)));
  }

  /* ─────────────────── settings / on-device model lifecycle ──────────────── */

  /* `VXSettings` is a top-level `const` in app.js, so it is reachable as a
     global lexical binding, not as a property of window. */
  function settingsApi() {
    try {
      if (typeof VXSettings !== 'undefined' && VXSettings) return VXSettings;
    } catch (e) {}
    try { return window.VXSettings || null; } catch (e) { return null; }
  }
  function settingsGet(path, def) {
    try {
      var api = settingsApi();
      if (api && typeof api.get === 'function') {
        var v = api.get(path);
        return v === undefined || v === null ? def : v;
      }
    } catch (e) {}
    try {
      var raw = localStorage.getItem('vx_ondevice_enabled');
      if (raw != null && path === 'ai.onDevice') return raw === '1';
    } catch (e) {}
    return def;
  }

  function settingsSet(path, value) {
    try {
      var api = settingsApi();
      if (api && typeof api.set === 'function') {
        api.set(path, value);
        if (typeof api.flush === 'function') api.flush();
      }
    } catch (e) {}
    try { if (path === 'ai.onDevice') localStorage.setItem('vx_ondevice_enabled', value ? '1' : '0'); } catch (e) {}
  }

  function isOnDeviceOn() { return settingsGet('ai.onDevice', false) === true; }

  function syncSettingsToggle() {
    try {
      var cb = $('ai-ondevice');
      if (cb) cb.checked = isOnDeviceOn();
    } catch (e) {}
  }

  function groupDigits(n) {
    return String(Math.max(0, Math.round(+n || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, '٬');
  }

  /* Exact byte count first, with a rounded KB hint only as secondary info. */
  function formatBytes(n) {
    n = +n || 0;
    var bytes = faNum(groupDigits(n)) + ' بایت';
    if (n >= 1024) {
      var kb = n / 1024;
      var txt = (kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)).replace(/\.0$/, '').replace('.', '٫');
      return bytes + ' (' + faNum(txt) + ' کیلوبایت)';
    }
    return bytes;
  }

  function formatProgressSize(loaded, total) {
    return faNum(groupDigits(loaded || 0)) + ' از ' + faNum(groupDigits(total || MODEL_BYTES)) + ' بایت';
  }

  function modelCacheKey() {
    try {
      if (typeof location !== 'undefined' && location && location.origin) return location.origin + MODEL_CACHE_KEY;
    } catch (e) {}
    return MODEL_CACHE_KEY;
  }

  function cacheAvailable() {
    try { return (typeof caches !== 'undefined') && !!caches && typeof caches.open === 'function'; } catch (e) { return false; }
  }

  function cacheModelText(text) {
    if (!cacheAvailable() || typeof Response === 'undefined') return Promise.resolve(false);
    var key = modelCacheKey();
    try {
      return caches.open(MODEL_CACHE).then(function (cache) {
        return cache.put(key, new Response(text, {
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        }));
      }).then(function () { return true; }).catch(function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }

  function clearModelCache() {
    if (!cacheAvailable()) return Promise.resolve(false);
    var key = modelCacheKey();
    try {
      return caches.open(MODEL_CACHE).then(function (cache) {
        return cache.delete(key);
      }).then(function () { return true; }).catch(function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }

  function applyModelText(text, opts) {
    opts = opts || {};
    var data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('فایل واژه‌نامه روی دستگاه معتبر نیست'); }
    if (!data || data.name !== MODEL_ID || !(data.phrases || data.words)) throw new Error('واژه‌نامهٔ روی دستگاه ناشناخته است');
    var bytes = MODEL_BYTES;
    try { bytes = (typeof TextEncoder !== 'undefined') ? new TextEncoder().encode(text).length : text.length; } catch (e) {}
    var meta = {
      id: MODEL_ID, name: data.name, version: data.version || MODEL_VERSION,
      bytes: bytes, at: Date.now(), kind: 'phrasebook', neural: false,
      storage: opts.fromCache ? 'cache' : 'cache+local'
    };
    S.model.data = data;
    S.model.status = 'ready';
    S.model.progress = 100;
    S.model.bytes = bytes;
    S.model.meta = meta;
    S.model.error = '';
    S.model.sentToWorker = false;
    if (opts.persistLocal !== false) {
      try {
        localStorage.setItem(MODEL_STORE_KEY, text);
        localStorage.setItem(MODEL_META_KEY, JSON.stringify(meta));
      } catch (e) {}
    }
    return meta;
  }

  function loadStoredModel() {
    if (S.model.loadedFromStorage) return;
    S.model.loadedFromStorage = true;
    try {
      var raw = localStorage.getItem(MODEL_STORE_KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!data || data.name !== MODEL_ID || !(data.phrases || data.words)) return;
      var meta = null;
      try { meta = JSON.parse(localStorage.getItem(MODEL_META_KEY) || 'null'); } catch (e) { meta = null; }
      S.model.data = data;
      S.model.status = 'ready';
      S.model.progress = 100;
      S.model.bytes = (meta && meta.bytes) || MODEL_BYTES;
      S.model.meta = meta || {
        id: MODEL_ID, bytes: S.model.bytes, at: Date.now(), name: data.name,
        version: data.version || 1, kind: 'phrasebook', neural: false, storage: 'local'
      };
      S.model.error = '';
    } catch (e) {}
  }

  function restoreModelFromCache() {
    loadStoredModel();
    if (S.model.data && S.model.status === 'ready') return Promise.resolve(true);
    if (S.model.status === 'downloading') return Promise.resolve(false);
    if (S.model.restorePromise) return S.model.restorePromise;
    if (!cacheAvailable()) return Promise.resolve(false);
    var gen = S.model.gen;
    var key = modelCacheKey();
    S.model.restorePromise = caches.open(MODEL_CACHE).then(function (cache) {
      return cache.match(key);
    }).then(function (res) {
      return res ? res.text() : '';
    }).then(function (text) {
      if (!text || gen !== S.model.gen || S.model.status === 'downloading') return false;
      applyModelText(text, { fromCache: true, persistLocal: true });
      return true;
    }).catch(function () { return false; }).then(function (ok) {
      S.model.restorePromise = null;
      if (ok) {
        updateProgressUI(100, S.model.bytes, S.model.bytes);
        notifyChange();
      }
      return ok;
    });
    return S.model.restorePromise;
  }

  function modelReady() {
    loadStoredModel();
    return !!(S.model.status === 'ready' && S.model.data);
  }

  function runtimeLabel(r) {
    r = r || S.runtime;
    if (!r || !r.probed) return 'در حال بررسی…';
    return 'JavaScript محلی — بدون مدل عصبی';
  }

  function weakReasonText(reasons) {
    var map = {
      memory: 'حافظهٔ دستگاه کم است',
      cores: 'هسته‌های پردازش کم است',
      savedata: 'حالت صرفه‌جویی در داده روشن است'
    };
    return (reasons || []).map(function (k) { return map[k] || k; }).join('، ');
  }

  function probeRuntime() {
    if (S.runtime.probed) return Promise.resolve(S.runtime);
    if (S.runtime._promise) return S.runtime._promise;
    var p = new Promise(function (resolve) {
      var nav = (typeof navigator !== 'undefined') ? navigator : {};
      var r = {
        probed: true, weak: false, reasons: [],
        backend: 'js', engine: 'javascript', neural: false,
        memory: +nav.deviceMemory || 0, cores: +nav.hardwareConcurrency || 0,
        saveData: !!(nav.connection && nav.connection.saveData), _promise: null
      };
      if (r.memory && r.memory < 4) r.reasons.push('memory');
      if (r.cores && r.cores < 4) r.reasons.push('cores');
      if (r.saveData) r.reasons.push('savedata');
      r.weak = r.reasons.length > 0;
      S.runtime = r;
      notifyChange();
      resolve(r);
    });
    S.runtime._promise = p;
    return p;
  }

  function notifyChange() {
    try { window.dispatchEvent(new CustomEvent('vx-ondevice-change')); } catch (e) {}
    if (S.settingsCard && S.settingsCard.isConnected) renderSettingsCard(S.settingsCard);
    syncSettingsToggle();
    if (S.inited) scheduleRefresh(120);
  }

  function updateProgressUI(pct, loaded, total) {
    var value = Math.max(0, Math.min(100, Math.round(+pct || 0)));
    var bars = document.querySelectorAll('.smart-progress');
    for (var i = 0; i < bars.length; i++) {
      bars[i].setAttribute('aria-valuenow', String(value));
      var fill = bars[i].querySelector('.smart-progress-fill');
      if (fill) fill.style.width = value + '%';
    }
    var txts = document.querySelectorAll('.smart-progress-txt');
    for (var j = 0; j < txts.length; j++) txts[j].textContent = faNum(value) + '٪';
    var sizes = document.querySelectorAll('.smart-progress-size');
    var label = formatProgressSize(loaded || 0, total || MODEL_BYTES);
    for (var k = 0; k < sizes.length; k++) sizes[k].textContent = label;
  }

  function closeDialog() {
    var d = S.dialog;
    if (!d) return;
    S.dialog = null;
    try { if (d.onKey) document.removeEventListener('keydown', d.onKey, true); } catch (e) {}
    try { document.body.style.overflow = d.prevOverflow || ''; } catch (e) {}
    try { if (d.ov && d.ov.parentNode) d.ov.parentNode.removeChild(d.ov); } catch (e) {}
    try {
      if (d.prevFocus && d.prevFocus.isConnected && typeof d.prevFocus.focus === 'function') d.prevFocus.focus({ preventScroll: true });
    } catch (e) {}
  }

  function openDialogShell(id, html, opts) {
    opts = opts || {};
    closeDialog();
    var prevFocus = document.activeElement;
    var prevOverflow = document.body.style.overflow || '';
    var ov = document.createElement('div');
    ov.className = 'smart-modal';
    if (id) ov.id = id;
    ov.innerHTML =
      '<div class="smart-modal-scrim" data-dialog-close="1"></div>' +
      '<div class="smart-sheet smart-dialog-sheet" role="dialog" aria-modal="true" tabindex="-1">' + html + '</div>';
    var sheet = ov.querySelector('.smart-dialog-sheet');
    if (opts.ariaLabel) sheet.setAttribute('aria-label', opts.ariaLabel);
    document.body.appendChild(ov);
    paint(ov);
    var dialog = {
      ov: ov, prevFocus: prevFocus, prevOverflow: prevOverflow,
      dismiss: opts.onDismiss || closeDialog, onClose: opts.onClose || null
    };
    S.dialog = dialog;
    ov._vxClose = closeDialog;
    ov.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-dialog-close]')) {
        if (S.dialog === dialog) dialog.dismiss();
      }
    });
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        if (S.dialog === dialog) dialog.dismiss();
        return;
      }
      if (e.key === 'Tab') trapTab(e, sheet);
    }
    dialog.onKey = onKey;
    document.addEventListener('keydown', onKey, true);
    document.body.style.overflow = 'hidden';
    setTimeout(function () {
      if (S.dialog !== dialog) return;
      var focusTarget = sheet.querySelector('.smart-primary-btn, .smart-ghost-btn, .smart-icon-btn') || sheet;
      if (focusTarget && focusTarget.focus) { try { focusTarget.focus({ preventScroll: true }); } catch (e) { try { focusTarget.focus(); } catch (err) {} } }
    }, 40);
    return dialog;
  }

  function finishConsent(result) {
    var c = S.consent;
    if (!c) return;
    S.consent = null;
    closeDialog();
    if (c.resolve) c.resolve(result);
    notifyChange();
  }

  function openConsentDialog() {
    loadStoredModel();
    if (modelReady()) return Promise.resolve({ ok: true, meta: S.model.meta });
    return restoreModelFromCache().then(function () {
      if (modelReady()) return { ok: true, meta: S.model.meta };
      return openConsentDialogNow();
    });
  }

  function openConsentDialogNow() {
    if (S.consent) return S.consent.promise;
    probeRuntime();
    var resolveConsent;
    var promise = new Promise(function (resolve) { resolveConsent = resolve; });
    var html =
      '<div class="smart-sheet-grab" aria-hidden="true"></div>' +
      '<header class="smart-sheet-head">' +
        '<span class="smart-sheet-mark" aria-hidden="true">' + icn('cpu') + '</span>' +
        '<div class="smart-sheet-titles">' +
          '<h2 class="smart-sheet-title">ابزارهای متنی روی دستگاه</h2>' +
          '<span class="smart-sheet-sub">' + icn('shield-check') + '<span>پردازش محلی — بدون مدل عصبی</span></span>' +
        '</div>' +
        '<button type="button" class="smart-icon-btn" data-consent="cancel" aria-label="بستن">' + icn('x') + '</button>' +
      '</header>' +
      '<div class="smart-consent-body">' +
        '<div class="smart-privacy" role="note">' + icn('lock') + '<span>متن پیام‌ها فقط داخل همین دستگاه با JavaScript محلی (واژه‌نامه و قواعد ساده) پردازش می‌شود و هرگز به سرور فرستاده نمی‌شود. این نسخه مدل زبانی عصبی یا شتاب سخت‌افزاری ندارد. واژه‌نامهٔ کوچک فقط پس از تأیید شما دانلود و در Cache Storage مرورگر ذخیره می‌شود و هر زمان می‌توانید حذفش کنید.</span></div>' +
        '<div class="smart-consent-rows">' +
          '<div class="smart-consent-row"><span>حجم واقعی واژه‌نامه</span><b data-k="size"></b></div>' +
          '<div class="smart-consent-row"><span>نوع مدل</span><b>واژه‌نامهٔ دوطرفه فارسی/انگلیسی — بدون مدل عصبی</b></div>' +
          '<div class="smart-consent-row"><span>موتور پردازش</span><b data-k="engine"></b></div>' +
          '<div class="smart-consent-row"><span>محل ذخیره</span><b>Cache Storage مرورگر (پشتیبان localStorage)</b></div>' +
        '</div>' +
        '<div class="smart-warn" data-k="warn" role="status" hidden>' + icn('alert-triangle') + '<div class="smart-warn-copy"><span data-k="warnText"></span></div></div>' +
        '<div class="smart-consent-err" data-k="err" role="alert" hidden></div>' +
        '<div class="smart-consent-actions" data-k="actions">' +
          '<button type="button" class="smart-ghost-btn" data-consent="cancel">لغو</button>' +
          '<button type="button" class="smart-primary-btn" data-consent="accept">' + icn('download') + '<span>موافقم، دانلود کن</span></button>' +
          '<button type="button" class="smart-ghost-btn smart-danger-btn" data-consent="disable" hidden>غیرفعال کردن ابزارهای متنی روی دستگاه</button>' +
        '</div>' +
        '<div class="smart-consent-progress" data-k="progress" hidden>' +
          '<div class="smart-progress" role="progressbar" aria-label="پیشرفت دانلود واژه‌نامه" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span class="smart-progress-fill"></span></div>' +
          '<div class="smart-progress-meta"><span class="smart-progress-txt">۰٪</span><span class="smart-progress-size"></span></div>' +
          '<button type="button" class="smart-ghost-btn" data-consent="cancel-dl">لغو دانلود</button>' +
        '</div>' +
      '</div>';
    var dialog = openDialogShell('vx-ai-consent', html, {
      ariaLabel: 'تأیید دانلود واژه‌نامهٔ محلی',
      onDismiss: function () { finishConsent({ ok: false, cancelled: true }); }
    });
    var ov = dialog.ov;
    var c = { ov: ov, promise: promise, resolve: resolveConsent, busy: false };
    S.consent = c;
    var sizeEl = ov.querySelector('[data-k="size"]');
    if (sizeEl) sizeEl.textContent = formatBytes(MODEL_BYTES);
    var engEl = ov.querySelector('[data-k="engine"]');
    if (engEl) engEl.textContent = runtimeLabel(S.runtime);
    probeRuntime().then(function (r) {
      if (S.consent !== c) return;
      if (engEl) engEl.textContent = runtimeLabel(r);
      if (r.weak) {
        var warn = ov.querySelector('[data-k="warn"]');
        var wt = ov.querySelector('[data-k="warnText"]');
        var dis = ov.querySelector('[data-consent="disable"]');
        if (wt) wt.textContent = 'این دستگاه برای پردازش متن‌های طولانی ممکن است کند باشد: ' + weakReasonText(r.reasons) + '. می‌توانید این قابلیت را غیرفعال نگه دارید یا با آگاهی ادامه دهید.';
        if (warn) warn.hidden = false;
        if (dis) dis.hidden = false;
      }
    });
    ov.addEventListener('click', function (e) {
      if (!e.target.closest || S.consent !== c) return;
      var b = e.target.closest('[data-consent]');
      if (!b) return;
      var act = b.dataset.consent;
      if (act === 'cancel') finishConsent({ ok: false, cancelled: true });
      else if (act === 'cancel-dl') { cancelDownload(); }
      else if (act === 'disable') {
        settingsSet('ai.onDevice', false);
        syncSettingsToggle();
        finishConsent({ ok: false, disabled: true });
        say('ابزارهای متنی روی دستگاه غیرفعال شد', 'info');
      } else if (act === 'accept') {
        if (c.busy) return;
        c.busy = true;
        var actions = ov.querySelector('[data-k="actions"]');
        var prog = ov.querySelector('[data-k="progress"]');
        var err = ov.querySelector('[data-k="err"]');
        if (actions) actions.hidden = true;
        if (prog) prog.hidden = false;
        if (err) err.hidden = true;
        updateProgressUI(0, 0, MODEL_BYTES);
        downloadModel().then(function (meta) {
          if (S.consent !== c) return;
          /* Only switch the feature on after the phrasebook really arrived and
             was cached; cancelling the download must not leave a dangling toggle. */
          if (!isOnDeviceOn()) { settingsSet('ai.onDevice', true); syncSettingsToggle(); }
          finishConsent({ ok: true, meta: meta });
          say('واژه‌نامهٔ محلی در Cache Storage ذخیره شد', 'success');
        }).catch(function (e) {
          if (S.consent !== c) return;
          c.busy = false;
          if (e && (e.name === 'AbortError' || e.cancelled)) {
            finishConsent({ ok: false, cancelled: true });
            say('دانلود واژه‌نامه لغو شد', 'info');
            return;
          }
          if (actions) actions.hidden = false;
          if (prog) prog.hidden = true;
          if (err) { err.hidden = false; err.textContent = (e && e.message) || 'دانلود واژه‌نامه ناموفق بود'; }
        });
      }
    });
    return promise;
  }

  function downloadModel() {
    if (S.model.job) return S.model.job;
    if (typeof fetch !== 'function') return Promise.reject(new Error('مرورگر از دانلود واژه‌نامه پشتیبانی نمی‌کند'));
    var ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    S.model.status = 'downloading';
    S.model.progress = 0;
    S.model.error = '';
    S.model._aborted = false;
    if (ac) S.model.cancel = function () { S.model._aborted = true; try { ac.abort(); } catch (e) {} };
    else S.model.cancel = function () { S.model._aborted = true; };
    notifyChange();
    var job = fetch(MODEL_URL, ac ? { signal: ac.signal, cache: 'force-cache' } : { cache: 'force-cache' }).then(function (res) {
      if (!res.ok) throw new Error('دانلود واژه‌نامه ناموفق بود (' + res.status + ')');
      var total = Number(res.headers && res.headers.get ? res.headers.get('content-length') : 0) || MODEL_BYTES;
      function report(loaded) {
        var pct = total ? Math.min(99, Math.round(loaded / total * 100)) : 50;
        S.model.progress = pct;
        updateProgressUI(pct, loaded, total);
      }
      if (res.body && typeof res.body.getReader === 'function' && typeof TextDecoder !== 'undefined') {
        var reader = res.body.getReader();
        var dec = new TextDecoder('utf-8');
        var loaded = 0;
        var text = '';
        function pump() {
          return reader.read().then(function (step) {
            if (step.done) return text + dec.decode();
            if (step.value) {
              loaded += step.value.byteLength;
              text += dec.decode(step.value, { stream: true });
              report(loaded);
            }
            return pump();
          });
        }
        return pump();
      }
      return res.text().then(function (t) {
        report(MODEL_BYTES);
        return t;
      });
    }).then(function (text) {
      var meta = applyModelText(text, { persistLocal: true });
      return cacheModelText(text).then(function (cached) {
        if (cached && S.model.meta) {
          S.model.meta.storage = 'cache';
          try { localStorage.setItem(MODEL_META_KEY, JSON.stringify(S.model.meta)); } catch (e) {}
        }
        updateProgressUI(100, meta.bytes, meta.bytes);
        notifyChange();
        return S.model.meta || meta;
      });
    }).catch(function (err) {
      var aborted = !!(err && err.name === 'AbortError') || !!S.model._aborted;
      S.model.status = S.model.data ? 'ready' : (aborted ? 'none' : 'error');
      S.model.progress = 0;
      S.model.error = aborted ? '' : ((err && err.message) || 'دانلود واژه‌نامه ناموفق بود');
      notifyChange();
      if (aborted) { var e2 = new Error('دانلود واژه‌نامه لغو شد'); e2.name = 'AbortError'; e2.cancelled = true; throw e2; }
      throw err;
    }).then(function (meta) {
      S.model.job = null; S.model.cancel = null; S.model._aborted = false;
      return meta;
    }, function (err) {
      S.model.job = null; S.model.cancel = null; S.model._aborted = false;
      throw err;
    });
    S.model.job = job;
    return job;
  }

  function cancelDownload() {
    if (typeof S.model.cancel === 'function') { try { S.model.cancel(); } catch (e) {} }
  }

  function deleteModel() {
    cancelDownload();
    S.model.gen++;
    S.model.data = null;
    S.model.meta = null;
    S.model.status = 'none';
    S.model.progress = 0;
    S.model.error = '';
    S.model.sentToWorker = false;
    S.model.bytes = MODEL_BYTES;
    S.model.restorePromise = null;
    try {
      localStorage.removeItem(MODEL_STORE_KEY);
      localStorage.removeItem(MODEL_META_KEY);
    } catch (e) {}
    if (S.worker) { try { callWorker('loadModel', { model: null }).catch(function () {}); } catch (e) {} }
    var done = function () {
      notifyChange();
      say('واژه‌نامهٔ محلی از Cache Storage و حافظهٔ مرورگر حذف شد', 'success');
    };
    return clearModelCache().then(done, done);
  }

  function ensureModelInWorker() {
    loadStoredModel();
    if (!S.model.data) return Promise.reject(new Error('واژه‌نامهٔ روی دستگاه دانلود نشده است'));
    if (S.model.sentToWorker && S.worker) return Promise.resolve();
    return callWorker('loadModel', { model: S.model.data }).then(function (res) {
      if (res && res.loaded) S.model.sentToWorker = true;
      return res;
    });
  }

  function ensureOnDeviceReady(opts) {
    loadStoredModel();
    var interactive = !opts || opts.interactive !== false;
    if (!isOnDeviceOn()) {
      if (!interactive) return Promise.reject(new Error('ابزارهای متنی روی دستگاه خاموش است؛ از تنظیمات آن را روشن کنید.'));
      /* The user explicitly tapped an on-device action: if the model is
         already downloaded, turn the toggle on; otherwise the consent dialog
         below asks before anything is downloaded. */
      if (modelReady()) { settingsSet('ai.onDevice', true); syncSettingsToggle(); }
    }
    return probeRuntime().then(function () {
      return restoreModelFromCache();
    }).then(function () {
      if (!isOnDeviceOn()) {
        return openConsentDialog().then(function (res) {
          if (!res || !res.ok) {
            if (res && res.cancelled) { var ce = new Error('دانلود واژه‌نامه لغو شد'); ce.cancelled = true; throw ce; }
            var msg = res && res.disabled ? 'ابزارهای متنی روی دستگاه غیرفعال شد' : 'برای استفاده، دانلود واژه‌نامهٔ محلی را تأیید کنید.';
            throw new Error(msg);
          }
          settingsSet('ai.onDevice', true);
          syncSettingsToggle();
          return { ok: true, meta: S.model.meta };
        });
      }
      if (modelReady()) return { ok: true, meta: S.model.meta };
      return openConsentDialog().then(function (res) {
        if (!res || !res.ok) {
          if (res && res.cancelled) { var ce2 = new Error('دانلود واژه‌نامه لغو شد'); ce2.cancelled = true; throw ce2; }
          var msg = res && res.disabled ? 'ابزارهای متنی روی دستگاه غیرفعال شد' : 'برای استفاده، دانلود واژه‌نامهٔ محلی را تأیید کنید.';
          throw new Error(msg);
        }
        settingsSet('ai.onDevice', true);
        syncSettingsToggle();
        return { ok: true, meta: S.model.meta };
      });
    }).then(function () {
      if (!isOnDeviceOn()) { settingsSet('ai.onDevice', true); syncSettingsToggle(); }
      return ensureModelInWorker().then(function () { return { ok: true, meta: S.model.meta }; });
    });
  }

  function onDeviceDisable() {
    settingsSet('ai.onDevice', false);
    syncSettingsToggle();
    notifyChange();
    say('ابزارهای متنی روی دستگاه غیرفعال شد', 'info');
  }

  function renderSettingsCard(host) {
    if (!host) host = (S.settingsCard && S.settingsCard.isConnected) ? S.settingsCard : $('ai-ondevice-card');
    if (!host) return;
    S.settingsCard = host;
    loadStoredModel();
    if (!S.model.data) { try { restoreModelFromCache(); } catch (e) {} }
    if (!S.runtime.probed) probeRuntime();
    var r = S.runtime;
    var m = S.model;
    host.innerHTML =
      '<div class="smart-settings-card">' +
        '<div class="smart-settings-note">' + icn('lock') + '<span>ابزارهای متنی روی دستگاه با JavaScript محلی و یک واژه‌نامهٔ کوچک کار می‌کنند — بدون مدل عصبی یا شتاب سخت‌افزاری. متن پیام‌ها هرگز به سرور فرستاده نمی‌شود. واژه‌نامه فقط با تأیید صریح شما دانلود و در Cache Storage مرورگر ذخیره می‌شود و هر زمان می‌توانید آن را حذف کنید.</span></div>' +
        '<div class="smart-settings-rows">' +
          '<div class="smart-settings-row">' +
            '<span class="smart-settings-ic" aria-hidden="true">' + icn('cpu') + '</span>' +
            '<span class="smart-settings-lbl"><b>موتور محلی</b><small class="smart-settings-sub" data-k="runtime"></small></span>' +
            '<span class="smart-runtime-badge" data-k="backend"></span>' +
          '</div>' +
          '<div class="smart-settings-row">' +
            '<span class="smart-settings-ic" aria-hidden="true">' + icn('hard-drive') + '</span>' +
            '<span class="smart-settings-lbl"><b>واژه‌نامهٔ روی دستگاه</b><small class="smart-settings-sub" data-k="model"></small></span>' +
            '<span class="smart-model-status" data-k="modelState"></span>' +
          '</div>' +
        '</div>' +
        '<div class="smart-warn" data-k="warn" role="status" hidden>' + icn('alert-triangle') + '<div class="smart-warn-copy"><span data-k="warnText"></span><button type="button" class="smart-ghost-btn" data-ondevice="disable">غیرفعال کردن ابزارهای متنی روی دستگاه</button></div></div>' +
        '<div class="smart-settings-actions" data-k="actions"></div>' +
      '</div>';
    var q = function (sel) { return host.querySelector(sel); };
    var rt = q('[data-k="runtime"]');
    if (rt) rt.textContent = r.probed ? 'واژه‌نامه و قواعد JavaScript — بدون مدل عصبی' : 'در حال بررسی…';
    var be = q('[data-k="backend"]');
    if (be) be.textContent = runtimeLabel(r);
    var ms = q('[data-k="modelState"]');
    var stateText = m.status === 'ready' && m.data ? 'آماده' : m.status === 'downloading' ? 'در حال دانلود' : m.status === 'error' ? 'خطا' : 'دانلود نشده';
    if (ms) ms.textContent = stateText;
    var mm = q('[data-k="model"]');
    if (mm) {
      if (m.status === 'ready' && m.data) {
        var storeTxt = (m.meta && m.meta.storage === 'local') ? 'حافظهٔ مرورگر' : 'Cache Storage';
        mm.textContent = 'حجم واقعی: ' + formatBytes(m.bytes) + (m.meta && m.meta.at ? ' — ذخیره‌شده در ' + storeTxt : '');
      }
      else if (m.status === 'downloading') mm.textContent = 'در حال دانلود ' + faNum(m.progress) + '٪ — ' + formatBytes(m.bytes || MODEL_BYTES);
      else if (m.status === 'error') mm.textContent = m.error || 'دانلود واژه‌نامه ناموفق بود';
      else mm.textContent = 'حجم دانلود: ' + formatBytes(MODEL_BYTES) + ' — فقط با تأیید شما';
    }
    var warn = q('[data-k="warn"]');
    var wt = q('[data-k="warnText"]');
    if (r.probed && r.weak) {
      if (warn) warn.hidden = false;
      if (wt) wt.textContent = 'این دستگاه برای پردازش متن‌های طولانی ممکن است کند باشد: ' + weakReasonText(r.reasons) + '. می‌توانید ابزارهای متنی روی دستگاه را غیرفعال کنید.';
    } else if (warn) warn.hidden = true;
    var actions = q('[data-k="actions"]');
    if (actions) {
      actions.innerHTML = '';
      if (m.status === 'downloading') {
        var wrap = document.createElement('div');
        wrap.className = 'smart-settings-progress';
        wrap.innerHTML =
          '<div class="smart-progress" role="progressbar" aria-label="پیشرفت دانلود واژه‌نامه" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + m.progress + '"><span class="smart-progress-fill" style="width:' + m.progress + '%"></span></div>' +
          '<div class="smart-progress-meta"><span class="smart-progress-txt"></span><span class="smart-progress-size"></span></div>';
        actions.appendChild(wrap);
        actions.appendChild(actionBtn('x', 'لغو دانلود', 'is-ghost', function () { cancelDownload(); }));
        updateProgressUI(m.progress, Math.round((m.bytes || MODEL_BYTES) * m.progress / 100), m.bytes || MODEL_BYTES);
      } else if (m.status === 'ready' && m.data) {
        actions.appendChild(actionBtn('trash-2', 'حذف واژه‌نامه', 'is-ghost', function () { deleteModel(); }));
      } else {
        actions.appendChild(actionBtn('download', 'دانلود واژه‌نامه', 'is-primary', function () { openConsentDialog(); }));
      }
    }
    if (!host._vxOnDeviceBound) {
      host._vxOnDeviceBound = true;
      host.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('[data-ondevice]') : null;
        if (!b) return;
        var act = b.dataset.ondevice;
        if (act === 'download') openConsentDialog();
        else if (act === 'delete') deleteModel();
        else if (act === 'cancel') cancelDownload();
        else if (act === 'disable') onDeviceDisable();
      });
    }
    paint(host);
  }

  function onSettingChanged() {
    syncSettingsToggle();
    notifyChange();
  }

  /* ─────────────────────────────── worker bridge ──────────────────────────── */

  function ensureWorker() {
    if (S.worker) return S.worker;
    if (typeof Worker === 'undefined') throw new Error('این مرورگر از Web Worker پشتیبانی نمی‌کند');
    var w = new Worker(WORKER_URL, { name: 'vx-smart' });
    w.onmessage = function (ev) {
      var d = ev && ev.data ? ev.data : {};
      var job = S.pending.get(d.id);
      if (!job) return;
      S.pending.delete(d.id);
      if (d.ok) job.resolve(d.result);
      else job.reject(new Error(d.error || 'خطای پردازش محلی'));
    };
    w.onerror = function (ev) {
      try { if (ev && ev.preventDefault) ev.preventDefault(); } catch (e) {}
      var err = new Error('پردازشگر محلی بارگذاری نشد');
      S.pending.forEach(function (job) { try { job.reject(err); } catch (e) {} });
      S.pending.clear();
      try { w.terminate(); } catch (e) {}
      if (S.worker === w) S.worker = null;
    };
    S.worker = w;
    return w;
  }

  function callWorker(op, payload) {
    return new Promise(function (resolve, reject) {
      var w;
      try { w = ensureWorker(); } catch (e) { S.stats.errors++; reject(e); return; }
      var id = ++S.seq;
      var started = (window.performance && performance.now) ? performance.now() : Date.now();
      S.stats.ops++;
      var timer = setTimeout(function () {
        if (!S.pending.has(id)) return;
        S.pending.delete(id);
        S.stats.errors++;
        reject(new Error('پردازش محلی بیش از حد طول کشید'));
      }, 12000);
      S.pending.set(id, {
        resolve: function (res) {
          clearTimeout(timer);
          var now = (window.performance && performance.now) ? performance.now() : Date.now();
          S.stats.lastMs = Math.round(now - started);
          resolve(res);
        },
        reject: function (err) { clearTimeout(timer); S.stats.errors++; reject(err); }
      });
      try { w.postMessage(Object.assign({ id: id, op: op }, payload || {})); }
      catch (e) {
        clearTimeout(timer); S.pending.delete(id); S.stats.errors++; reject(e);
      }
    });
  }

  /* ────────────────────────────── composer chips ──────────────────────────── */

  function ensureChipsEl() {
    if (S.chips.el && S.chips.el.isConnected) return S.chips.el;
    var composer = $('composer');
    if (!composer || !composer.parentNode) return null;
    var el = $('smart-replies');
    if (!el) {
      el = document.createElement('div');
      el.id = 'smart-replies';
      el.className = 'smart-replies hidden';
      composer.parentNode.insertBefore(el, composer);
    }
    S.chips.el = el;
    if (!S.chips.bound) {
      S.chips.bound = true;
      el.addEventListener('click', function (e) {
        var dismiss = e.target.closest ? e.target.closest('.smart-replies-x') : null;
        if (dismiss) {
          var st = appState();
          S.chips.dismissedFor = S.chips.lastKey || '';
          hideChips();
          try { var ta = $('composer-input'); if (ta) ta.focus(); } catch (err) {}
          return;
        }
        var chip = e.target.closest ? e.target.closest('.smart-chip[data-idx]') : null;
        if (!chip) return;
        var idx = +chip.dataset.idx;
        var item = S.chips.items[idx];
        if (!item || !item.text) return;
        sendNow(item.text);
      });
    }
    return el;
  }

  function hideChips() {
    var el = S.chips.el;
    if (S.chips.rowRO) { try { S.chips.rowRO.disconnect(); } catch (e) {} S.chips.rowRO = null; }
    if (el) { el.classList.add('hidden'); el.innerHTML = ''; el.setAttribute('aria-busy', 'false'); }
    S.chips.items = [];
    S.chips.loading = false;
  }

  /* Smooth horizontal scroll row: fade only the edge(s) with hidden content.
     Physical sides are computed so RTL and LTR both fade the right edge. */
  function updateRowFades(row) {
    if (!row || !row.classList) return;
    var max = Math.max(0, row.scrollWidth - row.clientWidth);
    var pos = Math.abs(row.scrollLeft || 0);
    var rtl = false;
    try { rtl = window.getComputedStyle ? window.getComputedStyle(row).direction === 'rtl' : false; } catch (e) {}
    var hiddenStart = max > 1 && pos > 1;
    var hiddenEnd = max > 1 && pos < max - 1;
    var fadeRight = rtl ? hiddenStart : hiddenEnd;
    var fadeLeft = rtl ? hiddenEnd : hiddenStart;
    row.classList.toggle('fade-right', fadeRight);
    row.classList.toggle('fade-left', fadeLeft);
  }

  function bindRowScroll(row) {
    if (!row) return;
    var update = function () { updateRowFades(row); };
    row.addEventListener('scroll', update, { passive: true });
    update();
    try {
      if (typeof ResizeObserver === 'function') {
        var ro = new ResizeObserver(update);
        ro.observe(row);
        S.chips.rowRO = ro;
      } else {
        window.addEventListener('resize', update);
      }
    } catch (e) {}
  }

  function buildChipsMeta(tagText) {
    var meta = document.createElement('div');
    meta.className = 'smart-replies-meta';
    var tag = document.createElement('span');
    tag.className = 'smart-replies-tag';
    tag.innerHTML = icn('sparkles') + '<span>' + tagText + '</span>';
    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'smart-replies-x';
    x.setAttribute('aria-label', 'بستن پیشنهادهای پاسخ');
    x.title = 'بستن پیشنهادها';
    x.innerHTML = icn('x');
    meta.append(tag, x);
    return meta;
  }

  function renderChips(items, loading) {
    var el = ensureChipsEl();
    if (!el) return;
    if (S.chips.rowRO) { try { S.chips.rowRO.disconnect(); } catch (e) {} S.chips.rowRO = null; }
    el.innerHTML = '';
    if (loading) {
      el.setAttribute('aria-busy', 'true');
      el.appendChild(buildChipsMeta('در حال ساخت پاسخ پیشنهادی الگویی…'));
      var row = document.createElement('div');
      row.className = 'smart-replies-row';
      row.setAttribute('aria-hidden', 'true');
      var sk1 = document.createElement('span'); sk1.className = 'smart-chip is-skel';
      var sk2 = document.createElement('span'); sk2.className = 'smart-chip is-skel short';
      row.append(sk1, sk2);
      el.appendChild(row);
      el.classList.remove('hidden');
      bindRowScroll(row);
      paint(el);
      return;
    }
    if (!items || !items.length) { hideChips(); return; }
    el.setAttribute('aria-busy', 'false');
    el.appendChild(buildChipsMeta('پاسخ پیشنهادی الگویی'));
    var list = document.createElement('div');
    list.className = 'smart-replies-row';
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'پاسخ‌های پیشنهادی الگویی');
    items.forEach(function (it, idx) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'smart-chip';
      b.dataset.idx = String(idx);
      b.title = 'ارسال سریع: ' + it.text;
      b.setAttribute('aria-label', 'ارسال پاسخ: ' + it.text);
      var ic = document.createElement('span');
      ic.className = 'smart-chip-ic';
      ic.setAttribute('aria-hidden', 'true');
      ic.innerHTML = icn(it.icon || 'message-square');
      var tx = document.createElement('span');
      tx.className = 'smart-chip-txt';
      tx.textContent = it.text;
      b.append(ic, tx);
      list.appendChild(b);
    });
    el.appendChild(list);
    el.classList.remove('hidden');
    bindRowScroll(list);
    paint(el);
  }

  function insertComposer(text) {
    var ta = $('composer-input');
    if (!ta) return false;
    ta.value = text;
    try { ta.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
    try { if (typeof window.syncComposerState === 'function') window.syncComposerState(); } catch (e) {}
    try { ta.focus(); } catch (e) {}
    return true;
  }

  function sendNow(text) {
    if (!insertComposer(text)) return false;
    S.chips.dismissedFor = S.chips.lastKey || '';
    hideChips();
    haptic(8);
    try {
      if (typeof window.sendMessage === 'function') { window.sendMessage(); return true; }
    } catch (e) {}
    return false;
  }

  function refreshChips() {
    if (!S.inited) return Promise.resolve(null);
    var st = appState();
    var el = ensureChipsEl();
    if (!el) return Promise.resolve(null);
    var rid = st && st.room;
    if (!rid || !st.me) { S.chips.seq++; hideChips(); return Promise.resolve(null); }
    /* On-device pattern-based chips are gated by the explicit toggle (default
       off) and require the consented local phrasebook. */
    if (!isOnDeviceOn() || !modelReady()) {
      if (isOnDeviceOn() && !modelReady()) {
        restoreModelFromCache().then(function (ok) { if (ok) scheduleRefresh(60); });
      }
      S.chips.seq++; hideChips(); return Promise.resolve(null);
    }
    if (!S.model.sentToWorker) { try { ensureModelInWorker().catch(function () {}); } catch (e) {} }
    var msgs = messagesFor(rid, 14);
    var last = msgs[msgs.length - 1];
    if (!last || last.mine || !canPost(rid)) { S.chips.seq++; hideChips(); return Promise.resolve(null); }
    var lk = lastKeyOf(msgs);
    if (!last.id && last.time && (Date.now() - last.time) > 30 * 60 * 1000) { S.chips.seq++; hideChips(); return Promise.resolve(null); }
    if (last.time && (Date.now() - last.time) > 30 * 60 * 1000) { S.chips.seq++; hideChips(); return Promise.resolve(null); }
    if (S.chips.dismissedFor === lk) { S.chips.seq++; hideChips(); return Promise.resolve(null); }
    if (!S.chips.loading && S.chips.rid === rid && S.chips.lastKey === lk && S.chips.items.length) {
      if (!el.classList.contains('hidden')) return Promise.resolve(S.chips.items);
    }
    /* room changed => a previously dismissed message should not hide the new room */
    if (S.chips.rid !== rid) S.chips.dismissedFor = '';
    var seq = ++S.chips.seq;
    S.chips.rid = rid; S.chips.lastId = last.id || ''; S.chips.lastKey = lk;
    S.chips.items = []; S.chips.loading = true; S.chips.error = '';
    /* Loading row should not flash for instant local worker replies. */
    var skeletonTimer = setTimeout(function () {
      if (seq === S.chips.seq && S.chips.loading && S.chips.rid === rid) renderChips(null, true);
    }, 80);
    return callWorker('suggest', { messages: msgs }).then(function (res) {
      clearTimeout(skeletonTimer);
      if (seq !== S.chips.seq) return null;
      S.chips.loading = false;
      var st2 = appState();
      if (!st2 || st2.room !== rid) { hideChips(); return null; }
      S.chips.items = (res && Array.isArray(res.suggestions)) ? res.suggestions : [];
      if (!S.chips.items.length) { hideChips(); return []; }
      renderChips(S.chips.items, false);
      return S.chips.items;
    }).catch(function (err) {
      clearTimeout(skeletonTimer);
      if (seq !== S.chips.seq) return null;
      S.chips.loading = false;
      S.chips.error = (err && err.message) || 'خطای محلی';
      hideChips();
      return null;
    });
  }

  function scheduleRefresh(delay) {
    if (S.chips.timer) clearTimeout(S.chips.timer);
    S.chips.timer = setTimeout(function () {
      S.chips.timer = null;
      refreshChips();
    }, typeof delay === 'number' ? delay : 160);
  }

  function onRoomActivity(rid) {
    if (!S.inited) init();
    var st = appState();
    if (S.sheet && S.sheet.rid && st && st.room !== S.sheet.rid) closeSheet();
    if (!st || !st.room) { if (S.chips.timer) clearTimeout(S.chips.timer); hideChips(); return; }
    if (rid && rid !== st.room) return;
    scheduleRefresh(140);
  }

  /* ─────────────────────────────── DOM builders ───────────────────────────── */

  function clearNode(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }

  function emptyState(container, icon, title, sub) {
    clearNode(container);
    container.setAttribute('aria-busy', 'false');
    var box = document.createElement('div');
    box.className = 'smart-empty';
    var ic = document.createElement('span');
    ic.className = 'smart-empty-ic';
    ic.setAttribute('aria-hidden', 'true');
    ic.innerHTML = icn(icon || 'sparkles');
    var b = document.createElement('b'); b.textContent = title || '';
    var p = document.createElement('p'); p.textContent = sub || '';
    box.append(ic, b, p);
    container.appendChild(box);
    paint(box);
  }

  function skeleton(container, lines) {
    clearNode(container);
    container.setAttribute('aria-busy', 'true');
    var box = document.createElement('div');
    box.className = 'smart-skel';
    box.setAttribute('aria-label', 'در حال پردازش روی دستگاه…');
    var n = lines || 3;
    for (var i = 0; i < n; i++) {
      var ln = document.createElement('span');
      ln.className = 'smart-skel-line' + (i === n - 1 ? ' short' : '');
      box.appendChild(ln);
    }
    container.appendChild(box);
  }

  function metaRow(container, text) {
    var meta = document.createElement('div');
    meta.className = 'smart-result-meta';
    var sp = document.createElement('span'); sp.textContent = text;
    var chip = document.createElement('span');
    chip.className = 'smart-local-chip';
    chip.innerHTML = icn('shield-check') + '<span>پردازش محلی</span>';
    meta.append(sp, chip);
    container.appendChild(meta);
    return meta;
  }

  function chipRow(container, label, items) {
    if (!items || !items.length) return;
    var wrap = document.createElement('div');
    wrap.className = 'smart-tags';
    var lab = document.createElement('span');
    lab.className = 'smart-tags-label';
    lab.textContent = label;
    wrap.appendChild(lab);
    items.forEach(function (t) {
      var s = document.createElement('span');
      s.className = 'smart-key';
      s.textContent = '#' + t;
      wrap.appendChild(s);
    });
    container.appendChild(wrap);
  }

  function copyText(text) {
    var s = String(text == null ? '' : text);
    return new Promise(function (resolve) {
      var legacy = function () {
        try {
          var ta = document.createElement('textarea');
          ta.value = s; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
          document.body.appendChild(ta); ta.select();
          var ok = document.execCommand('copy');
          ta.remove(); resolve(!!ok);
        } catch (e) { resolve(false); }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(s).then(function () { resolve(true); }, legacy);
      } else legacy();
    });
  }

  function actionBtn(icon, label, cls, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'smart-mini-btn' + (cls ? ' ' + cls : '');
    b.innerHTML = icn(icon) + '<span></span>';
    b.querySelector('span').textContent = label;
    b.onclick = onClick;
    return b;
  }

  function summaryPlain(data) {
    if (!data || !Array.isArray(data.bullets)) return '';
    return data.bullets.map(function (b) {
      return (b.speaker ? b.speaker + ': ' : '') + b.text;
    }).join('\n');
  }

  function renderSummaryInto(container, data, opts) {
    opts = opts || {};
    clearNode(container);
    container.setAttribute('aria-busy', 'false');
    if (!data || data.empty || !data.bullets || !data.bullets.length) {
      emptyState(container, 'file-text', 'متنی برای خلاصه‌سازی پیدا نشد', 'پیام‌های متنی بیشتری در این گفتگو نیست یا متن خیلی کوتاه است.');
      return;
    }
    metaRow(container, faNum(data.bullets.length) + ' نکته از ' + faNum(data.messageCount || 0) + ' جمله');
    var ul = document.createElement('ul');
    ul.className = 'smart-bullets';
    data.bullets.forEach(function (b) {
      var li = document.createElement('li');
      if (b.speaker && opts.showSpeakers !== false) {
        var sp = document.createElement('span');
        sp.className = 'smart-speaker';
        sp.textContent = b.speaker;
        li.appendChild(sp);
      }
      var tx = document.createElement('span');
      tx.className = 'smart-bullet-tx';
      tx.setAttribute('dir', 'auto');
      tx.textContent = b.text;
      li.appendChild(tx);
      ul.appendChild(li);
    });
    container.appendChild(ul);
    if (data.participants && data.participants.length > 1) {
      var p = document.createElement('p');
      p.className = 'smart-participants';
      p.textContent = 'شرکت‌کننده‌ها: ' + data.participants.map(function (x) { return x.name + ' (' + faNum(x.count) + ')'; }).join('، ');
      container.appendChild(p);
    }
    chipRow(container, 'کلیدواژه‌ها', data.topics || []);
    var actions = document.createElement('div');
    actions.className = 'smart-result-actions';
    actions.appendChild(actionBtn('copy', 'کپی خلاصه', 'is-ghost', function () {
      var txt = summaryPlain(data);
      copyText(txt).then(function (ok) { say(ok ? 'خلاصه کپی شد' : 'کپی ممکن نشد', ok ? 'success' : 'error'); });
    }));
    if (opts.onUse) actions.appendChild(actionBtn('edit-3', 'درج در کادر پیام', 'is-ghost', function () { opts.onUse(summaryPlain(data)); }));
    container.appendChild(actions);
    paint(container);
  }

  function renderSuggestionsInto(container, data, opts) {
    opts = opts || {};
    clearNode(container);
    container.setAttribute('aria-busy', 'false');
    var items = (data && Array.isArray(data.suggestions)) ? data.suggestions : [];
    if (!items.length) {
      emptyState(container, 'corner-down-left', 'پیشنهادی برای این پیام نیست', 'وقتی آخرین پیام از طرف مقابل باشد، پاسخ‌های پیشنهادی اینجا ساخته می‌شوند.');
      return;
    }
    metaRow(container, 'بر اساس آخرین پیام گفتگو');
    var list = document.createElement('div');
    list.className = 'smart-suggest-list';
    items.forEach(function (s) {
      var card = document.createElement('div');
      card.className = 'smart-suggest';
      var top = document.createElement('div');
      top.className = 'smart-suggest-top';
      var intent = document.createElement('span');
      intent.className = 'smart-intent';
      intent.innerHTML = icn(s.icon || 'message-square') + '<span></span>';
      intent.querySelector('span').textContent = s.label || 'پیشنهاد';
      top.appendChild(intent);
      var tx = document.createElement('p');
      tx.className = 'smart-suggest-text';
      tx.setAttribute('dir', 'auto');
      tx.textContent = s.text;
      card.append(top, tx);
      var acts = document.createElement('div');
      acts.className = 'smart-suggest-actions';
      if (opts.mode === 'sheet') {
        acts.appendChild(actionBtn('send', 'ارسال', 'is-primary', function () { (opts.onSend || sendNow)(s.text); }));
        acts.appendChild(actionBtn('edit-3', 'درج', 'is-ghost', function () { (opts.onInsert || insertComposer)(s.text); }));
      } else {
        acts.appendChild(actionBtn('copy', 'کپی', 'is-ghost', function () {
          copyText(s.text).then(function (ok) { say(ok ? 'پاسخ کپی شد' : 'کپی ممکن نشد', ok ? 'success' : 'error'); });
        }));
      }
      card.appendChild(acts);
      list.appendChild(card);
    });
    container.appendChild(list);
    paint(container);
  }

  function renderTasksInto(container, data, opts) {
    opts = opts || {};
    clearNode(container);
    container.setAttribute('aria-busy', 'false');
    var tasks = (data && Array.isArray(data.tasks)) ? data.tasks : [];
    var topics = (data && data.topics) || [];
    var dates = (data && data.dates) || [];
    if (!tasks.length && !topics.length && !dates.length) {
      emptyState(container, 'check-square', 'موردی برای پیگیری پیدا نشد', 'جمله‌هایی با «باید»، «لطفاً»، «بفرست» یا چک‌لیست اینجا نمایش داده می‌شوند.');
      return;
    }
    metaRow(container, tasks.length ? faNum(tasks.length) + ' کار در جریان' : 'کلیدواژه‌های گفتگو');
    if (tasks.length) {
      var ul = document.createElement('ul');
      ul.className = 'smart-tasks';
      tasks.forEach(function (t) {
        var li = document.createElement('li');
        var ic = document.createElement('span');
        ic.className = 'smart-task-ic';
        ic.setAttribute('aria-hidden', 'true');
        ic.innerHTML = icn('check-square');
        var body = document.createElement('div');
        body.className = 'smart-task-body';
        var tx = document.createElement('span');
        tx.className = 'smart-task-tx';
        tx.setAttribute('dir', 'auto');
        tx.textContent = t.text;
        body.appendChild(tx);
        if (t.speaker) {
          var sp = document.createElement('span');
          sp.className = 'smart-task-sp';
          sp.textContent = t.speaker;
          body.appendChild(sp);
        }
        li.append(ic, body);
        ul.appendChild(li);
      });
      container.appendChild(ul);
    }
    if (dates.length) chipRow(container, 'زمان‌ها', dates);
    if (topics.length) chipRow(container, 'کلیدواژه‌ها', topics);
    var actions = document.createElement('div');
    actions.className = 'smart-result-actions';
    if (tasks.length) {
      actions.appendChild(actionBtn('copy', 'کپی کارها', 'is-ghost', function () {
        var txt = tasks.map(function (t) { return '□ ' + t.text; }).join('\n');
        copyText(txt).then(function (ok) { say(ok ? 'فهرست کارها کپی شد' : 'کپی ممکن نشد', ok ? 'success' : 'error'); });
      }));
    }
    container.appendChild(actions);
    paint(container);
  }

  function renderAskInto(container, data, opts) {
    opts = opts || {};
    clearNode(container);
    container.setAttribute('aria-busy', 'false');
    if (!data || !data.found || !data.matches || !data.matches.length) {
      emptyState(container, 'search', 'پاسخی در گفتگو پیدا نشد', 'عبارت دیگری را امتحان کن؛ مثلاً نام یک فرد، زمان یا موضوع.');
      if (data && data.topics && data.topics.length) chipRow(container, 'موضوع‌های گفتگو', data.topics);
      paint(container);
      return;
    }
    metaRow(container, faNum(data.matches.length) + ' جملهٔ مرتبط پیدا شد');
    var list = document.createElement('div');
    list.className = 'smart-match-list';
    data.matches.forEach(function (m) {
      var card = document.createElement('div');
      card.className = 'smart-match';
      if (m.speaker) {
        var sp = document.createElement('span');
        sp.className = 'smart-speaker';
        sp.textContent = m.speaker;
        card.appendChild(sp);
      }
      var tx = document.createElement('p');
      tx.className = 'smart-match-tx';
      tx.setAttribute('dir', 'auto');
      tx.textContent = m.text;
      card.appendChild(tx);
      list.appendChild(card);
    });
    container.appendChild(list);
    paint(container);
  }

  function renderRewriteInto(container, res, opts) {
    opts = opts || {};
    clearNode(container);
    container.setAttribute('aria-busy', 'false');
    if (!res || !res.text) {
      emptyState(container, 'edit-3', 'متنی برای بازنویسی نبود', 'یک متن کوتاه بنویس یا از دکمهٔ «متن کادر پیام» استفاده کن.');
      return;
    }
    var tone = TONES.find(function (t) { return t.id === res.mode; });
    metaRow(container, 'لحن: ' + (tone ? tone.label : 'ویرایش نگارشی'));
    var out = document.createElement('div');
    out.className = 'smart-output';
    var p = document.createElement('p');
    p.className = 'smart-output-tx';
    p.setAttribute('dir', 'auto');
    p.textContent = res.text;
    out.appendChild(p);
    container.appendChild(out);
    var actions = document.createElement('div');
    actions.className = 'smart-result-actions';
    actions.appendChild(actionBtn('copy', 'کپی', 'is-ghost', function () {
      copyText(res.text).then(function (ok) { say(ok ? 'متن کپی شد' : 'کپی ممکن نشد', ok ? 'success' : 'error'); });
    }));
    if (opts.onUse) actions.appendChild(actionBtn('edit-3', 'درج در کادر پیام', 'is-primary', function () { opts.onUse(res.text); }));
    container.appendChild(actions);
    paint(container);
  }

  function errorState(container, message) {
    clearNode(container);
    container.setAttribute('aria-busy', 'false');
    var box = document.createElement('div');
    box.className = 'smart-empty is-error';
    var ic = document.createElement('span'); ic.className = 'smart-empty-ic'; ic.innerHTML = icn('alert-circle');
    var b = document.createElement('b'); b.textContent = 'پردازش محلی انجام نشد';
    var p = document.createElement('p'); p.textContent = message || 'دوباره تلاش کن.';
    box.append(ic, b, p);
    container.appendChild(box);
    paint(box);
  }

  function toneButtonsHTML(scope) {
    return TONES.map(function (t, i) {
      return '<button type="button" class="smart-tone' + (i === 0 ? ' is-active' : '') + '" data-tone="' + t.id + '" aria-pressed="' + (i === 0 ? 'true' : 'false') + '" title="' + t.label + '">'
        + icn(t.icon) + '<span>' + t.short + '</span></button>';
    }).join('');
  }

  function bindTones(root, initial, onPick) {
    var holder = root.querySelector('.smart-tones');
    if (!holder) return;
    holder.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.smart-tone') : null;
      if (!b || !holder.contains(b)) return;
      var mode = b.dataset.tone;
      holder.querySelectorAll('.smart-tone').forEach(function (x) {
        var on = x === b;
        x.classList.toggle('is-active', on);
        x.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      haptic(6);
      onPick(mode);
    });
  }

  /* ───────────────────────────── room assistant sheet ─────────────────────── */

  function trapTab(e, root) {
    var sel = 'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])';
    var nodes = Array.prototype.slice.call(root.querySelectorAll(sel)).filter(function (n) {
      return n.offsetParent !== null || getComputedStyle(n).position === 'fixed';
    });
    if (!nodes.length) return;
    var first = nodes[0], last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function openRoomSheet() {
    var st = appState();
    if (!st || !st.me) { say('ابتدا وارد شوید', 'error'); return null; }
    if (!st.room) { say('اول یک گفتگو را باز کنید', 'info'); return null; }
    if (S.sheet) {
      if (S.sheet.rid === st.room) { try { S.sheet.ov.querySelector('.smart-sheet').focus(); } catch (e) {} return S.sheet.ov; }
      closeSheet();
    }
    var rid = st.room;
    var prevFocus = document.activeElement;
    var prevOverflow = document.body.style.overflow || '';
    var msgs = messagesFor(rid, 160);
    var ov = document.createElement('div');
    ov.className = 'smart-modal';
    ov.id = 'vx-smart-sheet';
    ov.innerHTML =
      '<div class="smart-modal-scrim" data-close="1"></div>' +
      '<div class="smart-sheet" role="dialog" aria-modal="true" aria-labelledby="smart-sheet-title" tabindex="-1">' +
        '<div class="smart-sheet-grab" aria-hidden="true"></div>' +
        '<header class="smart-sheet-head">' +
          '<span class="smart-sheet-mark" aria-hidden="true">' + icn('sparkles') + '</span>' +
          '<div class="smart-sheet-titles">' +
            '<h2 class="smart-sheet-title" id="smart-sheet-title">ابزارهای متنی روی دستگاه</h2>' +
            '<span class="smart-sheet-sub">' + icn('shield-check') + '<span>بدون ارسال به سرور — قواعد محلی</span></span>' +
          '</div>' +
          '<button type="button" class="smart-icon-btn smart-close" data-close="1" aria-label="بستن ابزارهای متنی">' + icn('x') + '</button>' +
        '</header>' +
        '<div class="smart-privacy" role="note">' + icn('lock') + '<span>همه‌چیز با JavaScript محلی و بدون مدل عصبی داخل همین دستگاه پردازش می‌شود؛ متن گفتگو از مرورگر خارج نمی‌شود.</span></div>' +
        '<div class="smart-ctx"><span class="smart-ctx-name"></span><span class="smart-ctx-meta"></span></div>' +
        '<div class="smart-tabs smart-sheet-tabs" role="tablist" aria-label="حالت دستیار">' +
          '<button type="button" class="smart-tab is-active" role="tab" id="smart-sheet-tab-chat" aria-selected="true" aria-controls="smart-sheet-pane-chat" data-sheet-tab="chat">' + icn('message-square') + '<span>گفتگو</span></button>' +
          '<button type="button" class="smart-tab" role="tab" id="smart-sheet-tab-rewrite" aria-selected="false" aria-controls="smart-sheet-pane-rewrite" data-sheet-tab="rewrite" tabindex="-1">' + icn('edit-3') + '<span>بازنویسی</span></button>' +
        '</div>' +
        '<div class="smart-sheet-body">' +
          '<section class="smart-pane" id="smart-sheet-pane-chat" role="tabpanel" aria-labelledby="smart-sheet-tab-chat" data-sheet-pane="chat">' +
            '<div class="smart-actions" role="group" aria-label="کارهای محلی روی گفتگو">' +
              '<button type="button" class="smart-action-btn" data-chat-act="summarize">' + icn('file-text') + '<span>خلاصهٔ استخراجی</span></button>' +
              '<button type="button" class="smart-action-btn" data-chat-act="suggest">' + icn('corner-down-left') + '<span>پاسخ پیشنهادی الگویی</span></button>' +
              '<button type="button" class="smart-action-btn" data-chat-act="tasks">' + icn('check-square') + '<span>کارها</span></button>' +
            '</div>' +
            '<form class="smart-ask" id="smart-sheet-ask" autocomplete="off">' +
              '<input type="search" id="smart-sheet-ask-in" class="smart-input" placeholder="از این گفتگو بپرس…" aria-label="پرسش از گفتگو روی دستگاه" maxlength="200" autocomplete="off" />' +
              '<button type="submit" class="smart-send-btn" aria-label="جستجوی محلی در گفتگو">' + icn('search') + '</button>' +
            '</form>' +
            '<div class="smart-result" id="smart-sheet-result" aria-live="polite"></div>' +
          '</section>' +
          '<section class="smart-pane" id="smart-sheet-pane-rewrite" role="tabpanel" aria-labelledby="smart-sheet-tab-rewrite" data-sheet-pane="rewrite" hidden>' +
            '<textarea id="smart-sheet-rewrite-in" class="smart-textarea" rows="4" maxlength="4000" placeholder="متنی برای بازنویسی بنویسید…" aria-label="متن برای بازنویسی"></textarea>' +
            '<div class="smart-tones" role="group" aria-label="لحن بازنویسی">' + toneButtonsHTML() + '</div>' +
            '<div class="smart-rewrite-foot">' +
              '<button type="button" class="smart-primary-btn" id="smart-sheet-run">' + icn('sparkles') + '<span>بازنویسی قاعده‌محور</span></button>' +
              '<button type="button" class="smart-ghost-btn" id="smart-sheet-use-draft">متن کادر پیام</button>' +
            '</div>' +
            '<div class="smart-result" id="smart-sheet-rewrite-out" aria-live="polite"></div>' +
          '</section>' +
        '</div>' +
        '<footer class="smart-sheet-foot">' +
          '<span class="smart-foot-note">' + icn('cpu') + '<span>JavaScript محلی — بدون مدل عصبی</span></span>' +
          '<button type="button" class="smart-foot-link" id="smart-sheet-cloud" hidden>' + icn('cloud') + '<span>خلاصهٔ ابری</span></button>' +
        '</footer>' +
      '</div>';
    document.body.appendChild(ov);
    paint(ov);

    var sheet = {
      ov: ov, rid: rid, prevFocus: prevFocus, prevOverflow: prevOverflow,
      tab: 'chat', tone: 'polish', chatSeq: 0, rwSeq: 0, busyChat: false
    };
    S.sheet = sheet;
    ov._vxClose = closeSheet;

    /* context */
    var nameEl = ov.querySelector('.smart-ctx-name');
    var metaEl = ov.querySelector('.smart-ctx-meta');
    nameEl.textContent = roomTitleSafe(rid) || 'گفتگو';
    metaEl.textContent = msgs.length ? faNum(msgs.length) + ' پیام متنی' : 'پیام متنی ندارد';
    var cloudBtn = ov.querySelector('#smart-sheet-cloud');
    try {
      if (typeof AI_CAP !== 'undefined' && AI_CAP.enabled && typeof window.aiDigestSheet === 'function') cloudBtn.hidden = false;
    } catch (e) {}

    function setTab(tab) {
      sheet.tab = tab === 'rewrite' ? 'rewrite' : 'chat';
      ov.querySelectorAll('[data-sheet-tab]').forEach(function (b) {
        var on = b.dataset.sheetTab === sheet.tab;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      ov.querySelectorAll('[data-sheet-pane]').forEach(function (p) {
        p.hidden = p.dataset.sheetPane !== sheet.tab;
      });
      if (sheet.tab === 'rewrite') {
        var ta = $('smart-sheet-rewrite-in');
        if (ta && !ta.value) {
          var ci = $('composer-input');
          if (ci && ci.value.trim()) ta.value = ci.value;
        }
      }
    }

    function chatResultEl() { return ov.querySelector('#smart-sheet-result'); }
    function rwResultEl() { return ov.querySelector('#smart-sheet-rewrite-out'); }

    function useInComposer(text) {
      closeSheet();
      insertComposer(text);
      say('متن در کادر پیام قرار گرفت', 'success');
    }

    function runChatAction(kind, extra) {
      var msgsNow = messagesFor(sheet.rid, 200);
      var out = chatResultEl();
      if (!out) return;
      if (kind !== 'suggest' && !msgsNow.length) {
        emptyState(out, 'message-square', 'پیام متنی‌ای برای تحلیل نیست', 'اول چند پیام متنی در این گفتگو رد و بدل شود.');
        return;
      }
      var token = ++sheet.chatSeq;
      sheet.busyChat = true;
      skeleton(out, 3);
      var p;
      if (kind === 'summarize') p = callWorker('summarize', { messages: msgsNow, maxBullets: 4 });
      else if (kind === 'tasks') p = callWorker('tasks', { messages: msgsNow });
      else if (kind === 'ask') p = callWorker('ask', { messages: msgsNow, query: extra || '' });
      else p = callWorker('suggest', { messages: msgsNow.slice(-14) });
      p.then(function (res) {
        if (S.sheet !== sheet || token !== sheet.chatSeq) return;
        sheet.busyChat = false;
        if (kind === 'summarize') renderSummaryInto(out, res, { mode: 'sheet', onUse: useInComposer });
        else if (kind === 'tasks') renderTasksInto(out, res, { mode: 'sheet' });
        else if (kind === 'ask') renderAskInto(out, res, { mode: 'sheet' });
        else renderSuggestionsInto(out, res, {
          mode: 'sheet',
          onSend: function (text) { closeSheet(); sendNow(text); },
          onInsert: useInComposer
        });
      }).catch(function (err) {
        if (S.sheet !== sheet || token !== sheet.chatSeq) return;
        sheet.busyChat = false;
        errorState(out, err && err.message);
      });
    }

    function runRewrite() {
      var ta = $('smart-sheet-rewrite-in');
      var out = rwResultEl();
      if (!ta || !out) return;
      var src = ta.value.trim();
      if (!src) {
        emptyState(out, 'edit-3', 'متنی برای بازنویسی نبود', 'یک متن کوتاه بنویس یا از دکمهٔ «متن کادر پیام» استفاده کن.');
        try { ta.focus(); } catch (e) {}
        return;
      }
      var token = ++sheet.rwSeq;
      skeleton(out, 2);
      callWorker('rewrite', { text: src, mode: sheet.tone }).then(function (res) {
        if (S.sheet !== sheet || token !== sheet.rwSeq) return;
        renderRewriteInto(out, res, { mode: 'sheet', onUse: useInComposer });
      }).catch(function (err) {
        if (S.sheet !== sheet || token !== sheet.rwSeq) return;
        errorState(out, err && err.message);
      });
    }

    /* initial hint */
    emptyState(chatResultEl(), 'sparkles', 'چه کاری انجام بدهم؟', 'یکی از کارهای بالا را انتخاب کن یا از گفتگو بپرس. این‌ها خلاصهٔ استخراجی و قواعد ساده‌اند و همه‌چیز روی همین دستگاه می‌ماند.');

    /* events */
    ov.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-close]')) { closeSheet(); return; }
      if (!e.target.closest) return;
      var tab = e.target.closest('[data-sheet-tab]');
      if (tab) { setTab(tab.dataset.sheetTab); return; }
      var act = e.target.closest('[data-chat-act]');
      if (act) { runChatAction(act.dataset.chatAct); return; }
      if (e.target.closest('#smart-sheet-use-draft')) {
        var ta = $('smart-sheet-rewrite-in');
        var ci = $('composer-input');
        if (!ci || !ci.value.trim()) { say('کادر پیام خالی است', 'info'); return; }
        if (ta) { ta.value = ci.value; try { ta.focus(); } catch (err) {} }
        return;
      }
      if (e.target.closest('#smart-sheet-cloud')) {
        closeSheet();
        try { if (typeof window.aiDigestSheet === 'function') window.aiDigestSheet(); } catch (err) {}
        return;
      }
      if (e.target.closest('#smart-sheet-run')) { runRewrite(); return; }
    });

    var askForm = ov.querySelector('#smart-sheet-ask');
    askForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var inp = $('smart-sheet-ask-in');
      var q = inp ? inp.value.trim() : '';
      if (!q) { if (inp) inp.focus(); return; }
      runChatAction('ask', q);
    });

    bindTones(ov, 'polish', function (mode) {
      sheet.tone = mode;
      try {
        var rwPane = ov.querySelector('#smart-sheet-pane-rewrite');
        var ta = $('smart-sheet-rewrite-in');
        if (rwPane && !rwPane.hidden && ta && ta.value.trim()) runRewrite();
      } catch (e) {}
    });

    var tablist = ov.querySelector('.smart-sheet-tabs');
    tablist.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      var next = sheet.tab === 'chat' ? 'rewrite' : 'chat';
      setTab(next);
      var b = ov.querySelector('[data-sheet-tab="' + next + '"]');
      if (b) b.focus();
    });

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSheet(); return; }
      if (e.key === 'Tab') trapTab(e, ov.querySelector('.smart-sheet'));
    }
    sheet.onKey = onKey;
    document.addEventListener('keydown', onKey, true);
    document.body.style.overflow = 'hidden';
    setTimeout(function () {
      if (S.sheet !== sheet) return;
      var focusTarget = ov.querySelector('.smart-actions .smart-action-btn') || ov.querySelector('.smart-close');
      if (focusTarget) { try { focusTarget.focus({ preventScroll: true }); } catch (e) { try { focusTarget.focus(); } catch (err) {} } }
    }, 40);
    return ov;
  }

  function closeSheet() {
    var sheet = S.sheet;
    if (!sheet) return;
    S.sheet = null;
    try { if (sheet.onKey) document.removeEventListener('keydown', sheet.onKey, true); } catch (e) {}
    try { document.body.style.overflow = sheet.prevOverflow || ''; } catch (e) {}
    try { if (sheet.ov && sheet.ov.parentNode) sheet.ov.parentNode.removeChild(sheet.ov); } catch (e) {}
    try {
      if (sheet.prevFocus && sheet.prevFocus.isConnected && typeof sheet.prevFocus.focus === 'function') sheet.prevFocus.focus({ preventScroll: true });
    } catch (e) {}
  }

  /* ─────────────────────────────── AI view ────────────────────────────────── */

  function roomOptions() {
    var st = appState();
    if (!st || !st.rooms) return [];
    var ids = Object.keys(st.rooms).filter(function (rid) {
      var r = st.rooms[rid];
      if (!r || !Array.isArray(r.messages)) return false;
      for (var i = r.messages.length - 1; i >= 0; i--) if (msgText(r.messages[i]).trim()) return true;
      return false;
    });
    ids.sort(function (a, b) {
      var ra = st.rooms[a], rb = st.rooms[b];
      var ta = (ra && ra.last && ra.last.time) || 0, tb = (rb && rb.last && rb.last.time) || 0;
      return tb - ta;
    });
    return ids.slice(0, 20).map(function (rid) {
      var r = st.rooms[rid];
      var n = 0;
      for (var i = 0; i < r.messages.length; i++) if (msgText(r.messages[i]).trim()) n++;
      return { rid: rid, label: roomTitleSafe(rid) || rid, count: n };
    });
  }

  function renderView(wrap) {
    if (!wrap) return;
    S.view = null;
    var st = appState();
    var opts = roomOptions();
    var currentRid = (st && st.room) ? st.room : '';
    if (currentRid && !opts.some(function (o) { return o.rid === currentRid; })) {
      /* open room with no text yet: still show it as current context */
      opts.unshift({ rid: currentRid, label: roomTitleSafe(currentRid) || currentRid, count: 0 });
    }
    if (!opts.some(function (o) { return o.rid === currentRid; })) currentRid = opts.length ? opts[0].rid : '';

    wrap.innerHTML =
      '<div class="smart-view">' +
        '<div class="smart-hero">' +
          '<span class="smart-hero-mark" aria-hidden="true">' + icn('sparkles') + '</span>' +
          '<div class="smart-hero-copy">' +
            '<h2>ابزارهای متنی روی دستگاه</h2>' +
            '<p>خلاصهٔ استخراجی، پاسخ‌های پیشنهادی الگویی، بازنویسی قاعده‌محور و جستجوی محلی — همه با JavaScript داخل همین دستگاه. این نسخه مدل زبانی عصبی یا شتاب سخت‌افزاری ندارد و هیچ متنی به سرور فرستاده نمی‌شود.</p>' +
          '</div>' +
          '<span class="smart-priv-badge">' + icn('shield-check') + '<span>بدون ارسال به سرور</span></span>' +
        '</div>' +
        '<div class="smart-tabs smart-view-tabs" role="tablist" aria-label="نوع دستیار">' +
          '<button type="button" class="smart-tab is-active" role="tab" id="smart-view-tab-local" aria-selected="true" aria-controls="smart-view-pane-local" data-ai-tab="local">' + icn('sparkles') + '<span>روی دستگاه</span></button>' +
          '<button type="button" class="smart-tab" role="tab" id="smart-view-tab-cloud" aria-selected="false" aria-controls="smart-view-pane-cloud" data-ai-tab="cloud" tabindex="-1">' + icn('cloud') + '<span>ابر (سرور)</span></button>' +
        '</div>' +
        '<section class="smart-pane" id="smart-view-pane-local" role="tabpanel" aria-labelledby="smart-view-tab-local" data-ai-pane="local">' +
          '<div class="smart-view-grid">' +
            '<section class="smart-card">' +
              '<div class="smart-card-head"><h3>از گفتگوی فعلی</h3><span class="smart-local-chip">' + icn('cpu') + '<span>قواعد محلی</span></span></div>' +
              '<label class="smart-field"><span>انتخاب گفتگو</span><select id="smart-view-room" class="smart-select"></select></label>' +
              '<p class="smart-context" id="smart-view-ctx"></p>' +
              '<div class="smart-actions" role="group" aria-label="کارهای محلی روی گفتگو">' +
                '<button type="button" class="smart-action-btn" data-view-act="summarize">' + icn('file-text') + '<span>خلاصهٔ استخراجی</span></button>' +
                '<button type="button" class="smart-action-btn" data-view-act="suggest">' + icn('corner-down-left') + '<span>پاسخ پیشنهادی الگویی</span></button>' +
                '<button type="button" class="smart-action-btn" data-view-act="tasks">' + icn('check-square') + '<span>کارها</span></button>' +
              '</div>' +
              '<form class="smart-ask" id="smart-view-ask" autocomplete="off">' +
                '<input type="search" id="smart-view-ask-in" class="smart-input" placeholder="از این گفتگو بپرس…" aria-label="پرسش از گفتگو روی دستگاه" maxlength="200" autocomplete="off" />' +
                '<button type="submit" class="smart-send-btn" aria-label="جستجوی محلی در گفتگو">' + icn('search') + '</button>' +
              '</form>' +
              '<div class="smart-result" id="smart-view-result" aria-live="polite"></div>' +
            '</section>' +
            '<section class="smart-card">' +
              '<div class="smart-card-head"><h3>ابزار متن</h3><span class="smart-local-chip">' + icn('cpu') + '<span>بدون شبکه</span></span></div>' +
              '<textarea id="smart-view-text" class="smart-textarea" rows="5" maxlength="12000" placeholder="متن دلخواه را اینجا بنویس یا بچسبان…" aria-label="متن برای ابزار محلی"></textarea>' +
              '<div class="smart-tones" role="group" aria-label="لحن بازنویسی">' + toneButtonsHTML() + '</div>' +
              '<div class="smart-rewrite-foot">' +
                '<button type="button" class="smart-primary-btn" id="smart-view-run">' + icn('sparkles') + '<span>بازنویسی قاعده‌محور</span></button>' +
                '<button type="button" class="smart-ghost-btn" id="smart-view-sum">' + icn('file-text') + '<span>خلاصهٔ استخراجی</span></button>' +
              '</div>' +
              '<div class="smart-result" id="smart-view-output" aria-live="polite"></div>' +
            '</section>' +
          '</div>' +
        '</section>' +
        '<section class="smart-pane smart-cloud-pane" id="smart-view-pane-cloud" role="tabpanel" aria-labelledby="smart-view-tab-cloud" data-ai-pane="cloud" hidden>' +
          '<div class="smart-cloud-note" id="smart-cloud-note" hidden></div>' +
          '<div class="ai-card">' +
            '<div class="ai-conv" id="ai-conv"></div>' +
            '<div class="ai-input-row"><input id="ai-input" placeholder="به دستیار پیام دهید…" /><button id="ai-send">' + icn('send') + '</button></div>' +
            '<div class="ai-actions">' +
              '<button data-a="summarize">' + icn('file-text') + ' خلاصه کن</button>' +
              '<button data-a="reply">' + icn('corner-down-left') + ' پیشنهاد پاسخ</button>' +
              '<button data-a="translate">' + icn('languages') + ' ترجمه</button>' +
              '<button data-a="rewrite">' + icn('edit-3') + ' بازنویسی</button>' +
            '</div>' +
          '</div>' +
        '</section>' +
      '</div>';
    paint(wrap);

    var view = {
      wrap: wrap, tab: 'local', tone: 'polish', roomId: currentRid,
      chatSeq: 0, outSeq: 0, rendered: true
    };
    S.view = view;

    var sel = wrap.querySelector('#smart-view-room');
    if (sel) {
      if (!opts.length) {
        var o0 = document.createElement('option');
        o0.value = ''; o0.textContent = 'گفتگویی با پیام متنی نیست';
        sel.appendChild(o0); sel.disabled = true;
      } else {
        opts.forEach(function (o) {
          var opt = document.createElement('option');
          opt.value = o.rid;
          opt.textContent = o.label + ' · ' + faNum(o.count) + ' پیام';
          if (o.rid === view.roomId) opt.selected = true;
          sel.appendChild(opt);
        });
      }
    }

    var resEl = wrap.querySelector('#smart-view-result');
    var outEl = wrap.querySelector('#smart-view-output');

    function updateCtx() {
      var msgs = messagesFor(view.roomId, 300);
      var ctx = wrap.querySelector('#smart-view-ctx');
      var has = msgs.length > 0;
      if (ctx) {
        ctx.textContent = has
          ? 'گفتگوی «' + roomTitleSafe(view.roomId) + '» · ' + faNum(msgs.length) + ' پیام متنی آمادهٔ تحلیل استخراجی/الگویی'
          : 'گفتگویی با پیام متنی پیدا نشد؛ از ابزار متن استفاده کن یا اول یک چت باز کن.';
      }
      wrap.querySelectorAll('[data-view-act]').forEach(function (b) { b.disabled = !has; });
      var askIn = wrap.querySelector('#smart-view-ask-in');
      var askBtn = wrap.querySelector('#smart-view-ask .smart-send-btn');
      if (askIn) askIn.disabled = !has;
      if (askBtn) askBtn.disabled = !has;
      if (!has) emptyState(resEl, 'message-square', 'گفتگویی برای تحلیل نیست', 'وقتی در یک گفتگو پیام متنی باشد، خلاصه و پاسخ پیشنهادی همین‌جا ساخته می‌شود.');
      else if (resEl.getAttribute('aria-busy') !== 'true' && !resEl.firstChild) {
        emptyState(resEl, 'sparkles', 'آمادهٔ تحلیل محلی', 'یکی از کارهای بالا را انتخاب کن یا از گفتگو بپرس؛ خروجی‌ها استخراجی یا الگویی‌اند، نه تولید مدل عصبی.');
      }
    }
    if (view.roomId) updateCtx();
    else {
      updateCtx();
      emptyState(outEl, 'edit-3', 'ابزار متن روی دستگاه', 'متن دلخواه را بنویس و لحن را انتخاب کن؛ خروجی بدون هیچ درخواست شبکه‌ای ساخته می‌شود.');
    }

    function setTab(tab) {
      view.tab = tab === 'cloud' ? 'cloud' : 'local';
      wrap.querySelectorAll('[data-ai-tab]').forEach(function (b) {
        var on = b.dataset.aiTab === view.tab;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      wrap.querySelectorAll('[data-ai-pane]').forEach(function (p) {
        var on = p.dataset.aiPane === view.tab;
        p.hidden = !on;
      });
      if (view.tab === 'cloud') updateCloud();
    }

    function runViewChat(kind, extra) {
      var msgs = messagesFor(view.roomId, 300);
      if (kind !== 'suggest' && !msgs.length) { updateCtx(); return; }
      var token = ++view.chatSeq;
      skeleton(resEl, 3);
      var p;
      if (kind === 'summarize') p = callWorker('summarize', { messages: msgs, maxBullets: 4 });
      else if (kind === 'tasks') p = callWorker('tasks', { messages: msgs });
      else if (kind === 'ask') p = callWorker('ask', { messages: msgs, query: extra || '' });
      else p = callWorker('suggest', { messages: msgs.slice(-14) });
      p.then(function (res) {
        if (S.view !== view || !wrap.isConnected || token !== view.chatSeq) return;
        if (kind === 'summarize') renderSummaryInto(resEl, res, { mode: 'view' });
        else if (kind === 'tasks') renderTasksInto(resEl, res, { mode: 'view' });
        else if (kind === 'ask') renderAskInto(resEl, res, { mode: 'view' });
        else renderSuggestionsInto(resEl, res, { mode: 'view' });
      }).catch(function (err) {
        if (S.view !== view || !wrap.isConnected || token !== view.chatSeq) return;
        errorState(resEl, err && err.message);
      });
    }

    function runViewRewrite(kind) {
      var ta = wrap.querySelector('#smart-view-text');
      if (!ta) return;
      var src = ta.value.trim();
      if (!src) {
        emptyState(outEl, kind === 'summary' ? 'file-text' : 'edit-3', kind === 'summary' ? 'متنی برای خلاصه‌سازی نیست' : 'متنی برای بازنویسی نیست', 'متن دلخواه را در کادر بالا بنویس یا بچسبان.');
        try { ta.focus(); } catch (e) {}
        return;
      }
      var token = ++view.outSeq;
      skeleton(outEl, 3);
      var p = kind === 'summary'
        ? callWorker('summarize', { text: src, maxBullets: 4 })
        : callWorker('rewrite', { text: src, mode: view.tone });
      p.then(function (res) {
        if (S.view !== view || !wrap.isConnected || token !== view.outSeq) return;
        if (kind === 'summary') renderSummaryInto(outEl, res, { mode: 'view', showSpeakers: false });
        else renderRewriteInto(outEl, res, { mode: 'view' });
      }).catch(function (err) {
        if (S.view !== view || !wrap.isConnected || token !== view.outSeq) return;
        errorState(outEl, err && err.message);
      });
    }

    /* cloud pane: preserve the exact existing remote behaviour, opt-in only */
    function updateCloud() {
      var note = wrap.querySelector('#smart-cloud-note');
      var inp = $('ai-input');
      var send = $('ai-send');
      var enabled = false;
      try { enabled = !!(typeof AI_CAP !== 'undefined' && AI_CAP.enabled); } catch (e) {}
      if (note) {
        note.hidden = enabled;
        note.textContent = enabled
          ? ''
          : 'دستیار ابری روی این سرور فعال نیست. ابزارهای «روی دستگاه» (بدون مدل عصبی) بدون سرور کار می‌کنند.';
      }
      if (inp) inp.disabled = !enabled;
      if (send) send.disabled = !enabled;
      wrap.querySelectorAll('#smart-view-pane-cloud .ai-actions button').forEach(function (b) { b.disabled = !enabled; });
      if (!enabled) return;
      if (inp) inp.placeholder = 'به دستیار ابری پیام دهید… (متن به سرور فرستاده می‌شود)';
    }

    /* view events */
    wrap.addEventListener('click', function (e) {
      if (!e.target.closest) return;
      var tab = e.target.closest('[data-ai-tab]');
      if (tab) { setTab(tab.dataset.aiTab); return; }
      var act = e.target.closest('[data-view-act]');
      if (act) { runViewChat(act.dataset.viewAct); return; }
      if (e.target.closest('#smart-view-run')) { runViewRewrite('rewrite'); return; }
      if (e.target.closest('#smart-view-sum')) { runViewRewrite('summary'); return; }
    });
    var viewTabs = wrap.querySelector('.smart-view-tabs');
    if (viewTabs) viewTabs.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      var next = view.tab === 'local' ? 'cloud' : 'local';
      setTab(next);
      var b = wrap.querySelector('[data-ai-tab="' + next + '"]');
      if (b) b.focus();
    });
    if (sel) sel.addEventListener('change', function () {
      view.roomId = sel.value;
      view.chatSeq++;
      if (resEl) { clearNode(resEl); resEl.setAttribute('aria-busy', 'false'); }
      updateCtx();
    });
    var askView = wrap.querySelector('#smart-view-ask');
    if (askView) askView.addEventListener('submit', function (e) {
      e.preventDefault();
      var inp = wrap.querySelector('#smart-view-ask-in');
      var q = inp ? inp.value.trim() : '';
      if (!q) { if (inp) inp.focus(); return; }
      runViewChat('ask', q);
    });
    bindTones(wrap, 'polish', function (mode) {
      view.tone = mode;
      var src = wrap.querySelector('#smart-view-text');
      if (src && src.value.trim()) runViewRewrite('rewrite');
    });

    /* remote pane bindings (same as the legacy «ai» view) */
    var cloudSend = $('ai-send');
    if (cloudSend) cloudSend.onclick = function () {
      try { if (typeof AI_CAP !== 'undefined' && AI_CAP.enabled && typeof window.aiOnMessage === 'function') window.aiOnMessage(state.room); } catch (e) {}
    };
    var cloudInput = $('ai-input');
    if (cloudInput) cloudInput.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      try { if (typeof AI_CAP !== 'undefined' && AI_CAP.enabled && typeof window.aiOnMessage === 'function') window.aiOnMessage(state.room); } catch (err) {}
    });
    wrap.querySelectorAll('#smart-view-pane-cloud .ai-actions button').forEach(function (b) {
      b.onclick = async function () {
        try { if (typeof AI_CAP !== 'undefined' && !AI_CAP.enabled) { say('دستیار ابری تنظیم نشده است', 'info'); return; } } catch (e) {}
        var a = b.dataset.a;
        if ((a === 'summarize' || a === 'reply') && !state.room) { say('ابتدا یک چت باز کن', 'info'); return; }
        var act = a === 'summarize' ? 'summarize' : a === 'reply' ? 'reply' : a === 'translate' ? 'translate' : 'rewrite';
        try {
          var inp = $('ai-input');
          var d = await (await api('/api/ai', { method: 'POST', body: JSON.stringify({ action: act, roomId: state.room, text: inp ? inp.value : '' }) })).json();
          if (typeof appendAIMsg === 'function') appendAIMsg('bot', d.result || d.error || '');
        } catch (err) {
          if (typeof appendAIMsg === 'function') appendAIMsg('bot', 'خطا: ' + ((err && err.message) || 'ارتباط با سرور'));
        }
      };
    });
    updateCloud();
  }

  /* ─────────────────── local translation & voice transcript (Stage 13) ─────── */

  function localStoreKey(kind) {
    var st = appState();
    var u = (st && st.me && st.me.username) ? st.me.username : 'anon';
    return 'vx_local_' + kind + '_' + u;
  }
  function loadLocalCache(kind) {
    if (S._localLoaded[kind]) return;
    S._localLoaded[kind] = true;
    var key = kind === 'tr' ? 'localTranslations' : 'localTranscripts';
    try {
      var raw = localStorage.getItem(localStoreKey(kind));
      var obj = raw ? JSON.parse(raw) : {};
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) S[key] = obj;
    } catch (e) {}
  }
  function saveLocalCache(kind) {
    var key = kind === 'tr' ? 'localTranslations' : 'localTranscripts';
    try {
      var now = Date.now(); var keep = {};
      var src = S[key] || {};
      Object.keys(src).forEach(function (id) {
        var v = src[id];
        if (v && v.at && (now - v.at) < 30 * 24 * 3600 * 1000) keep[id] = v;
      });
      S[key] = keep;
      localStorage.setItem(localStoreKey(kind), JSON.stringify(keep));
    } catch (e) {}
  }

  function langNameOf(code) {
    if (code === 'fa') return 'فارسی';
    if (code === 'en') return 'انگلیسی';
    return code || 'نامشخص';
  }

  function bubbleForMsg(msg, bubble) {
    if (bubble) return bubble;
    if (!msg || !msg.id) return null;
    try {
      var id = (window.CSS && CSS.escape) ? CSS.escape(msg.id) : String(msg.id).replace(/"/g, '\\"');
      var b = document.querySelector('#messages .msg[data-id="' + id + '"] .bubble');
      if (b) return b;
    } catch (e) {}
    return null;
  }

  function showLocalLoading(bubble, label, icon) {
    if (!bubble) return;
    removeLocalLoading(bubble);
    var wrap = document.createElement('div');
    wrap.className = 'msg-local-tr is-loading';
    wrap.dataset.localTr = 'loading';
    wrap.setAttribute('role', 'status');
    var head = document.createElement('div');
    head.className = 'msg-local-tr-head';
    var icEl = document.createElement('span');
    icEl.className = 'msg-local-tr-ic';
    icEl.setAttribute('aria-hidden', 'true');
    icEl.innerHTML = icn(icon || 'languages');
    var lbl = document.createElement('span');
    lbl.className = 'msg-local-tr-lbl';
    lbl.textContent = label || 'در حال پردازش روی دستگاه…';
    head.append(icEl, lbl);
    var dots = document.createElement('div');
    dots.className = 'msg-local-tr-dots';
    dots.setAttribute('aria-hidden', 'true');
    dots.innerHTML = '<i></i><i></i><i></i>';
    wrap.append(head, dots);
    bubble.appendChild(wrap);
    paint(wrap);
  }
  function removeLocalLoading(bubble) {
    if (!bubble) return;
    var nodes = bubble.querySelectorAll('.msg-local-tr.is-loading');
    for (var i = 0; i < nodes.length; i++) nodes[i].remove();
  }

  function buildLocalTranslationEl(entry) {
    var wrap = document.createElement('div');
    wrap.className = 'msg-local-tr';
    wrap.dataset.localTr = 'done';
    wrap.setAttribute('role', 'note');
    wrap.setAttribute('dir', 'rtl');
    var head = document.createElement('div');
    head.className = 'msg-local-tr-head';
    var icEl = document.createElement('span');
    icEl.className = 'msg-local-tr-ic';
    icEl.setAttribute('aria-hidden', 'true');
    icEl.innerHTML = icn('languages');
    var lbl = document.createElement('span');
    lbl.className = 'msg-local-tr-lbl';
    lbl.textContent = 'ترجمهٔ ساده روی دستگاه (فرهنگ لغت محلی) — ' + langNameOf(entry.sourceLang) + ' به ' + langNameOf(entry.targetLang);
    var badge = document.createElement('span');
    badge.className = 'msg-local-tr-badge';
    badge.textContent = 'واژه‌نامهٔ محلی';
    head.append(icEl, lbl, badge);
    var p = document.createElement('div');
    p.className = 'msg-local-tr-text';
    p.setAttribute('dir', 'auto');
    p.setAttribute('lang', entry.targetLang || '');
    p.textContent = entry.text;
    wrap.append(head, p);
    var original = entry.original != null ? String(entry.original) : '';
    if (original) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'msg-local-tr-toggle';
      btn.setAttribute('aria-pressed', 'false');
      btn.textContent = 'نمایش متن اصلی';
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var showingOrig = !entry._showOriginal;
        entry._showOriginal = showingOrig;
        p.textContent = showingOrig ? original : entry.text;
        p.setAttribute('lang', showingOrig ? (entry.sourceLang || '') : (entry.targetLang || ''));
        btn.textContent = showingOrig ? 'نمایش ترجمه' : 'نمایش متن اصلی';
        btn.setAttribute('aria-pressed', showingOrig ? 'true' : 'false');
        wrap.classList.toggle('is-original', showingOrig);
      });
      wrap.appendChild(btn);
    }
    if (entry.partial) wrap.classList.add('is-partial');
    paint(wrap);
    return wrap;
  }

  function buildLocalTranscriptEl(entry) {
    var wrap = document.createElement('div');
    wrap.className = 'msg-transcript is-local' + (entry.unavailable ? ' is-unavailable' : '');
    wrap.dataset.localTranscript = '1';
    wrap.setAttribute('role', 'note');
    var head = document.createElement('div');
    head.className = 'msg-translation-head';
    head.innerHTML = icn('mic') + '<span></span>';
    var span = head.querySelector('span');
    if (span) span.textContent = 'متن همراه/زیرنویس پیام صوتی (بدون تشخیص گفتار)';
    wrap.appendChild(head);
    var p = document.createElement('div');
    p.className = 'msg-translation-text';
    p.setAttribute('dir', 'auto');
    p.textContent = entry.text;
    wrap.appendChild(p);
    paint(head);
    return wrap;
  }

  /* Restores cached local translation / transcript after a room re-render. */
  function decorateMessageBubble(msg, bubble) {
    if (!msg || !msg.id || !bubble) return;
    loadLocalCache('tr');
    loadLocalCache('sr');
    var id = msg.id;
    if (S.localTranslations[id] && !bubble.querySelector('.msg-local-tr')) {
      bubble.appendChild(buildLocalTranslationEl(S.localTranslations[id]));
    }
    if (S.localTranscripts[id] && !bubble.querySelector('.msg-transcript.is-local')) {
      bubble.appendChild(buildLocalTranscriptEl(S.localTranscripts[id]));
    }
  }

  function translateMessage(msg, bubble) {
    if (!msg || !msg.id) return Promise.resolve(null);
    var text = msg.content != null ? String(msg.content) : '';
    if (msg.kind && msg.kind !== 'text' && !text.trim()) {
      say('این پیام متنی برای ترجمه ندارد', 'info');
      return Promise.resolve(null);
    }
    if (!text.trim()) { say('این پیام متنی برای ترجمه ندارد', 'info'); return Promise.resolve(null); }
    var bub = bubbleForMsg(msg, bubble);
    loadLocalCache('tr');
    var seqKey = '_trSeq_' + msg.id;
    S[seqKey] = (S[seqKey] || 0) + 1;
    var mySeq = S[seqKey];
    showLocalLoading(bub, 'در حال ترجمه روی دستگاه…', 'languages');
    return ensureOnDeviceReady({ interactive: true }).then(function () {
      return callWorker('translate', { text: text, backend: S.runtime.backend });
    }).then(function (res) {
      if (S[seqKey] !== mySeq) return null;
      if (!res || !res.text) throw new Error('ترجمه‌ای پیدا نشد');
      var entry = {
        text: res.text, original: text, sourceLang: res.sourceLang, targetLang: res.targetLang,
        backend: res.backend, engine: res.engine, changed: !!res.changed,
        partial: !!res.partial, at: Date.now()
      };
      S.localTranslations[msg.id] = entry;
      saveLocalCache('tr');
      removeLocalLoading(bub);
      if (bub) {
        var old = bub.querySelectorAll('.msg-local-tr:not(.is-loading)');
        for (var i = 0; i < old.length; i++) old[i].remove();
        bub.appendChild(buildLocalTranslationEl(entry));
      }
      haptic(8);
      say(res.changed ? 'ترجمه روی دستگاه انجام شد' : 'زبان این پیام برای ترجمهٔ خودکار شناسایی نشد',
        res.changed ? 'success' : 'info');
      return entry;
    }).catch(function (err) {
      if (S[seqKey] !== mySeq) return null;
      removeLocalLoading(bub);
      if (err && err.cancelled) return null;
      say((err && err.message) || 'ترجمه روی دستگاه انجام نشد', 'error');
      return null;
    });
  }

  function transcribeMessage(msg, bubble) {
    if (!msg || !msg.id) return Promise.resolve(null);
    var caption = (msg.content != null ? String(msg.content) : '') || (msg.transcript != null ? String(msg.transcript) : '');
    var bub = bubbleForMsg(msg, bubble);
    loadLocalCache('sr');
    var seqKey = '_srSeq_' + msg.id;
    S[seqKey] = (S[seqKey] || 0) + 1;
    var mySeq = S[seqKey];
    showLocalLoading(bub, 'در حال تبدیل صوت به متن روی دستگاه…', 'mic');
    return ensureOnDeviceReady({ interactive: true }).then(function () {
      return callWorker('transcribe', { caption: caption, duration: +msg.duration || 0, backend: S.runtime.backend });
    }).then(function (res) {
      if (S[seqKey] !== mySeq) return null;
      removeLocalLoading(bub);
      var entry = {
        text: (res && res.text) || (res && res.unavailable && res.reason) || 'متن محلی برای این پیام صوتی در دسترس نیست.',
        unavailable: !!(res && res.unavailable),
        reason: (res && res.reason) || '',
        duration: (res && res.duration) || 0,
        backend: res && res.backend, engine: res && res.engine, at: Date.now()
      };
      S.localTranscripts[msg.id] = entry;
      saveLocalCache('sr');
      if (bub) {
        var old = bub.querySelectorAll('.msg-transcript.is-local');
        for (var i = 0; i < old.length; i++) old[i].remove();
        bub.appendChild(buildLocalTranscriptEl(entry));
      }
      if (entry.unavailable) say(entry.reason || 'متن محلی برای این پیام صوتی موجود نیست', 'info');
      else { haptic(8); say('متن پیام صوتی روی دستگاه آماده شد', 'success'); }
      return entry;
    }).catch(function (err) {
      if (S[seqKey] !== mySeq) return null;
      removeLocalLoading(bub);
      if (err && err.cancelled) return null;
      say((err && err.message) || 'تبدیل صوت روی دستگاه انجام نشد', 'error');
      return null;
    });
  }

  function openUnreadSummary(rid, opts) {
    opts = opts || {};
    var st = appState();
    var id = rid || (st && st.room);
    var room = st && st.rooms ? st.rooms[id] : null;
    var mark = typeof opts.mark === 'number' ? opts.mark : 0;
    var list = (room && Array.isArray(room.messages)) ? room.messages : [];
    var unread = list.filter(function (m) { return m && !m.deleted && (!mark || (+m.time || 0) > mark); });
    if (!unread.length) unread = list.slice(-40);
    var units = [];
    unread.forEach(function (m) {
      if (!m || m.deleted) return;
      var text = msgText(m);
      if (!text.trim()) return;
      units.push({
        id: m.id || '',
        from: m.from || '',
        name: displayName(m.from, id),
        mine: !!(st && st.me && m.from === st.me.username),
        time: +m.time || 0,
        text: text.slice(0, 6000)
      });
    });
    if (!units.length) { say('پیام متنی نخوانده‌ای برای خلاصه‌سازی نیست', 'info'); return Promise.resolve(null); }
    var count = opts.count && opts.count > 0 ? opts.count : units.length;
    return ensureOnDeviceReady({ interactive: true }).then(function () {
      return callWorker('summarize', { messages: units, maxBullets: 5 });
    }).then(function (data) {
      var html =
        '<div class="smart-sheet-grab" aria-hidden="true"></div>' +
        '<header class="smart-sheet-head">' +
          '<span class="smart-sheet-mark" aria-hidden="true">' + icn('sparkles') + '</span>' +
          '<div class="smart-sheet-titles">' +
            '<h2 class="smart-sheet-title">خلاصهٔ پیام‌های خوانده‌نشده</h2>' +
            '<span class="smart-sheet-sub">' + icn('shield-check') + '<span>پردازش روی دستگاه</span></span>' +
          '</div>' +
          '<button type="button" class="smart-icon-btn" data-summary-close="1" aria-label="بستن">' + icn('x') + '</button>' +
        '</header>' +
        '<div class="smart-sheet-body smart-unread-summary-body" data-k="body"></div>' +
        '<footer class="smart-sheet-foot">' +
          '<span class="smart-foot-note">' + icn('lock') + '<span>متن پیام‌ها از این دستگاه خارج نشد.</span></span>' +
          '<button type="button" class="smart-ghost-btn" data-summary-close="1">بستن</button>' +
        '</footer>';
      var dialog = openDialogShell('vx-unread-summary', html, { ariaLabel: 'خلاصهٔ پیام‌های خوانده‌نشده' });
      var ov = dialog.ov;
      var body = ov.querySelector('[data-k="body"]');
      var metaLine = document.createElement('div');
      metaLine.className = 'smart-unread-meta';
      metaLine.textContent = faNum(count) + ' پیام خوانده‌نشده در این گروه';
      body.appendChild(metaLine);
      var resultHost = document.createElement('div');
      resultHost.className = 'smart-result';
      body.appendChild(resultHost);
      renderSummaryInto(resultHost, data, {
        showSpeakers: true,
        onUse: function (txt) { closeDialog(); insertComposer(txt); }
      });
      ov.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('[data-summary-close]')) closeDialog();
      });
      return data;
    }).catch(function (err) {
      if (err && err.cancelled) return null;
      say((err && err.message) || 'خلاصه‌سازی روی دستگاه انجام نشد', 'error');
      return null;
    });
  }

  /* ──────────────────────────────── public ops ────────────────────────────── */

  function polish(text) {
    return callWorker('rewrite', { text: String(text == null ? '' : text), mode: 'polish' });
  }
  function rewrite(text, mode) {
    return callWorker('rewrite', { text: String(text == null ? '' : text), mode: mode || 'polish' });
  }
  function summarizeText(text) {
    return callWorker('summarize', { text: String(text == null ? '' : text), maxBullets: 4 });
  }
  function summarizeRoom(rid) {
    var id = rid || (appState() && appState().room);
    return callWorker('summarize', { messages: messagesFor(id, 200), maxBullets: 4 });
  }
  function suggestRoom(rid) {
    var id = rid || (appState() && appState().room);
    return callWorker('suggest', { messages: messagesFor(id, 14) });
  }
  function tasksRoom(rid) {
    var id = rid || (appState() && appState().room);
    return callWorker('tasks', { messages: messagesFor(id, 200) });
  }
  function askRoom(rid, query) {
    var id = rid || (appState() && appState().room);
    return callWorker('ask', { messages: messagesFor(id, 200), query: String(query || '') });
  }

  function init() {
    if (S.inited) { ensureChipsEl(); scheduleRefresh(160); return; }
    S.inited = true;
    loadStoredModel();
    try { probeRuntime(); } catch (e) {}
    ensureChipsEl();
    try {
      if (typeof VX_FULL_OVERLAYS !== 'undefined' && !VX_FULL_OVERLAYS.some(function (k) { return k.sel === '.smart-modal'; })) {
        VX_FULL_OVERLAYS.push({ sel: '.smart-modal', close: '_vxClose' });
      }
    } catch (e) {}
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) scheduleRefresh(260);
    });
    var st = appState();
    if (st && st.room) scheduleRefresh(180);
  }

  function destroy() {
    if (S.chips.timer) { clearTimeout(S.chips.timer); S.chips.timer = null; }
    S.chips.seq++;
    closeSheet();
    hideChips();
    S.chips.rid = ''; S.chips.lastKey = ''; S.chips.dismissedFor = '';
    S.view = null;
  }

  function debugState() {
    var st = appState();
    return {
      inited: S.inited,
      workerStarted: !!S.worker,
      workerUrl: WORKER_URL,
      pending: S.pending.size,
      stats: Object.assign({}, S.stats),
      room: st ? (st.room || null) : null,
      chips: {
        rid: S.chips.rid, lastKey: S.chips.lastKey, lastId: S.chips.lastId,
        items: S.chips.items.map(function (x) { return x.text; }),
        loading: !!S.chips.loading, dismissedFor: S.chips.dismissedFor,
        error: S.chips.error || '',
        visible: !!(S.chips.el && !S.chips.el.classList.contains('hidden'))
      },
      sheet: S.sheet ? { open: true, rid: S.sheet.rid, tab: S.sheet.tab, tone: S.sheet.tone } : null,
      view: (S.view && S.view.wrap && S.view.wrap.isConnected) ? { tab: S.view.tab, roomId: S.view.roomId, tone: S.view.tone } : null
    };
  }

  window.VXSmart = {
    init: init,
    destroy: destroy,
    refreshChips: refreshChips,
    scheduleRefresh: scheduleRefresh,
    onRoomActivity: onRoomActivity,
    openRoomSheet: openRoomSheet,
    openSheet: openRoomSheet,
    closeSheet: closeSheet,
    close: closeSheet,
    renderView: renderView,
    polish: polish,
    rewrite: rewrite,
    summarizeText: summarizeText,
    summarizeRoom: summarizeRoom,
    suggestRoom: suggestRoom,
    tasksRoom: tasksRoom,
    askRoom: askRoom,
    /* Stage 13 — on-device translation, voice text, unread summary & consent */
    translate: function (text) {
      return ensureOnDeviceReady({ interactive: true }).then(function () {
        return callWorker('translate', { text: String(text == null ? '' : text), backend: S.runtime.backend });
      });
    },
    translateMessage: translateMessage,
    transcribeMessage: transcribeMessage,
    decorateMessageBubble: decorateMessageBubble,
    openUnreadSummary: openUnreadSummary,
    openConsentDialog: openConsentDialog,
    ensureOnDeviceReady: ensureOnDeviceReady,
    probeRuntime: probeRuntime,
    renderSettingsCard: renderSettingsCard,
    onSettingChanged: onSettingChanged,
    deleteModel: deleteModel,
    cancelDownload: cancelDownload,
    isOnDeviceOn: isOnDeviceOn,
    modelReady: modelReady,
    debugState: debugState
  };
})();
