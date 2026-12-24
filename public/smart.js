/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — on-device smart chat (Stage 6, main-thread controller).

   Privacy contract:
     - Every suggestion, summary, rewrite, task list and answer is computed by
       /smart-worker.js?v=1 inside a dedicated Web Worker on this device.
     - This module NEVER sends conversation text to an API. The only network
       request it ever causes is loading the versioned worker script itself
       (cache-first via the service worker). Remote AI endpoints remain opt-in
       in the «ابر (سرور)» tab / «خلاصهٔ ابری» link, untouched.
     - The worker is created lazily on first use, so opening a chat without
       using the assistant starts no worker at all.

   Public API (window.VXSmart):
     init() / destroy()
     onRoomActivity(rid) / scheduleRefresh(delay) / refreshChips()
     openRoomSheet() / closeSheet() / close()
     renderView(wrap)                         — the «دستیار هوشمند» view
     polish(text) / summarizeText(text) / rewrite(text, mode)
     debugState()
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var WORKER_URL = '/smart-worker.js?v=1';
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
      dismissedFor: '', timer: null, seq: 0, error: '', bound: false
    },
    sheet: null,
    view: null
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
    if (el) { el.classList.add('hidden'); el.innerHTML = ''; el.setAttribute('aria-busy', 'false'); }
    S.chips.items = [];
    S.chips.loading = false;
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
    el.innerHTML = '';
    if (loading) {
      el.setAttribute('aria-busy', 'true');
      el.appendChild(buildChipsMeta('پاسخ سریع روی دستگاه'));
      var row = document.createElement('div');
      row.className = 'smart-replies-row';
      row.setAttribute('aria-hidden', 'true');
      var sk1 = document.createElement('span'); sk1.className = 'smart-chip is-skel';
      var sk2 = document.createElement('span'); sk2.className = 'smart-chip is-skel short';
      row.append(sk1, sk2);
      el.appendChild(row);
      el.classList.remove('hidden');
      paint(el);
      return;
    }
    if (!items || !items.length) { hideChips(); return; }
    el.setAttribute('aria-busy', 'false');
    el.appendChild(buildChipsMeta('پاسخ سریع روی دستگاه'));
    var list = document.createElement('div');
    list.className = 'smart-replies-row';
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'پاسخ‌های پیشنهادی روی دستگاه');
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
            '<h2 class="smart-sheet-title" id="smart-sheet-title">دستیار روی دستگاه</h2>' +
            '<span class="smart-sheet-sub">' + icn('shield-check') + '<span>بدون ارسال به سرور</span></span>' +
          '</div>' +
          '<button type="button" class="smart-icon-btn smart-close" data-close="1" aria-label="بستن دستیار">' + icn('x') + '</button>' +
        '</header>' +
        '<div class="smart-privacy" role="note">' + icn('lock') + '<span>همه‌چیز داخل همین دستگاه پردازش می‌شود؛ متن گفتگو از مرورگر خارج نمی‌شود.</span></div>' +
        '<div class="smart-ctx"><span class="smart-ctx-name"></span><span class="smart-ctx-meta"></span></div>' +
        '<div class="smart-tabs smart-sheet-tabs" role="tablist" aria-label="حالت دستیار">' +
          '<button type="button" class="smart-tab is-active" role="tab" id="smart-sheet-tab-chat" aria-selected="true" aria-controls="smart-sheet-pane-chat" data-sheet-tab="chat">' + icn('message-square') + '<span>گفتگو</span></button>' +
          '<button type="button" class="smart-tab" role="tab" id="smart-sheet-tab-rewrite" aria-selected="false" aria-controls="smart-sheet-pane-rewrite" data-sheet-tab="rewrite" tabindex="-1">' + icn('edit-3') + '<span>بازنویسی</span></button>' +
        '</div>' +
        '<div class="smart-sheet-body">' +
          '<section class="smart-pane" id="smart-sheet-pane-chat" role="tabpanel" aria-labelledby="smart-sheet-tab-chat" data-sheet-pane="chat">' +
            '<div class="smart-actions" role="group" aria-label="کارهای محلی روی گفتگو">' +
              '<button type="button" class="smart-action-btn" data-chat-act="summarize">' + icn('file-text') + '<span>خلاصهٔ گفتگو</span></button>' +
              '<button type="button" class="smart-action-btn" data-chat-act="suggest">' + icn('corner-down-left') + '<span>پیشنهاد پاسخ</span></button>' +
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
              '<button type="button" class="smart-primary-btn" id="smart-sheet-run">' + icn('sparkles') + '<span>بازنویسی روی دستگاه</span></button>' +
              '<button type="button" class="smart-ghost-btn" id="smart-sheet-use-draft">متن کادر پیام</button>' +
            '</div>' +
            '<div class="smart-result" id="smart-sheet-rewrite-out" aria-live="polite"></div>' +
          '</section>' +
        '</div>' +
        '<footer class="smart-sheet-foot">' +
          '<span class="smart-foot-note">' + icn('cpu') + '<span>Web Worker محلی</span></span>' +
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
    emptyState(chatResultEl(), 'sparkles', 'چه کاری انجام بدهم؟', 'یکی از کارهای بالا را انتخاب کن یا از گفتگو بپرس. همه‌چیز روی همین دستگاه می‌ماند.');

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
            '<h2>دستیار خصوصی روی دستگاه</h2>' +
            '<p>خلاصه، پاسخ پیشنهادی، بازنویسی و پرسش از گفتگو — همه با یک Web Worker روی همین دستگاه. هیچ متنی برای این کارها به سرور فرستاده نمی‌شود.</p>' +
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
              '<div class="smart-card-head"><h3>از گفتگوی فعلی</h3><span class="smart-local-chip">' + icn('cpu') + '<span>پردازش محلی</span></span></div>' +
              '<label class="smart-field"><span>انتخاب گفتگو</span><select id="smart-view-room" class="smart-select"></select></label>' +
              '<p class="smart-context" id="smart-view-ctx"></p>' +
              '<div class="smart-actions" role="group" aria-label="کارهای محلی روی گفتگو">' +
                '<button type="button" class="smart-action-btn" data-view-act="summarize">' + icn('file-text') + '<span>خلاصهٔ گفتگو</span></button>' +
                '<button type="button" class="smart-action-btn" data-view-act="suggest">' + icn('corner-down-left') + '<span>پیشنهاد پاسخ</span></button>' +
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
                '<button type="button" class="smart-primary-btn" id="smart-view-run">' + icn('sparkles') + '<span>بازنویسی روی دستگاه</span></button>' +
                '<button type="button" class="smart-ghost-btn" id="smart-view-sum">' + icn('file-text') + '<span>خلاصه</span></button>' +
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
          ? 'گفتگوی «' + roomTitleSafe(view.roomId) + '» · ' + faNum(msgs.length) + ' پیام متنی آمادهٔ تحلیل محلی'
          : 'گفتگویی با پیام متنی پیدا نشد؛ از ابزار متن استفاده کن یا اول یک چت باز کن.';
      }
      wrap.querySelectorAll('[data-view-act]').forEach(function (b) { b.disabled = !has; });
      var askIn = wrap.querySelector('#smart-view-ask-in');
      var askBtn = wrap.querySelector('#smart-view-ask .smart-send-btn');
      if (askIn) askIn.disabled = !has;
      if (askBtn) askBtn.disabled = !has;
      if (!has) emptyState(resEl, 'message-square', 'گفتگویی برای تحلیل نیست', 'وقتی در یک گفتگو پیام متنی باشد، خلاصه و پاسخ پیشنهادی همین‌جا ساخته می‌شود.');
      else if (resEl.getAttribute('aria-busy') !== 'true' && !resEl.firstChild) {
        emptyState(resEl, 'sparkles', 'آمادهٔ تحلیل محلی', 'یکی از کارهای بالا را انتخاب کن یا از گفتگو بپرس.');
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
          : 'دستیار ابری روی این سرور فعال نیست. حالت «روی دستگاه» کامل و بدون سرور کار می‌کند.';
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
    debugState: debugState
  };
})();
