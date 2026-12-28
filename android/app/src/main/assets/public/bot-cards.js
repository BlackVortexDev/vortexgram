/* VortexGram — bot card renderer, mini-app glass sheet, creator bots page
   (Stage 17 item 7). Classic script loaded after app.js.

   Security notes
   --------------
   * Every card field is rendered through document.createTextNode/textContent;
     no card value ever touches innerHTML. Links are http(s)-only and open with
     rel="noopener noreferrer".
   * Mini-apps run in a sandboxed iframe WITHOUT allow-same-origin (opaque
     origin, no cookies/localStorage/token access). Parent listens only for
     the allow-listed `vx-miniapp-*` messages, requires event.source to be the
     iframe's contentWindow, and sanitizes every submitted payload.
   * The API key returned by POST /api/bots or rotate-key is displayed once in
     a modal and never stored in localStorage. */
(function () {
  'use strict';

  var MINI_APPS = {
    poll: { title: 'نظرسنجی سریع', sub: 'ساخت نظرسنجی و ارسال برای ربات' },
    expense: { title: 'تقسیم هزینه', sub: 'تقسیم مساوی هزینه بین افراد' },
    calendar: { title: 'رویداد و تقویم', sub: 'ثبت رویداد با تاریخ و یادآور' }
  };
  var ALLOWED_MESSAGES = ['vx-miniapp-ready', 'vx-miniapp-submit', 'vx-miniapp-close', 'vx-miniapp-resize'];
  var ALLOWED_MSG = {};
  ALLOWED_MESSAGES.forEach(function (t) { ALLOWED_MSG[t] = true; });
  var IFRAME_SANDBOX = 'allow-scripts allow-forms';

  function st() {
    try { if (typeof state !== 'undefined' && state) return state; } catch (e) {}
    try { return window.state || {}; } catch (e) { return {}; }
  }
  function token() {
    try { var t = localStorage.getItem('ft_token'); if (t) return t; } catch (e) {}
    return (st() && st().token) || '';
  }
  function toastMsg(m) {
    try { if (typeof toast === 'function') { toast(String(m)); return; } } catch (e) {}
    try { if (typeof window.toastMsg === 'function') window.toastMsg(String(m)); } catch (e) {}
  }
  function meName() { var s = st(); return (s && s.me && s.me.username) || ''; }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); return node; }
  function currentTheme() {
    try {
      var t = document.documentElement.getAttribute('data-theme');
      if (t === 'day' || t === 'light' || t === 'ios') return 'day';
      if (t) return 'night';
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'day' : 'night';
    } catch (e) { return 'night'; }
  }

  function postJson(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e1 = new Error((d && d.error) || 'درخواست ناموفق بود'); e1.status = r.status; throw e1; }
        return d;
      });
    });
  }
  function getJson(path) {
    return fetch(path, { headers: { Authorization: 'Bearer ' + token() } }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e2 = new Error((d && d.error) || 'درخواست ناموفق بود'); e2.status = r.status; throw e2; }
        return d;
      });
    });
  }
  function sendJson(method, path, body) {
    return fetch(path, {
      method: method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e3 = new Error((d && d.error) || 'درخواست ناموفق بود'); e3.status = r.status; throw e3; }
        return d;
      });
    });
  }

  function validImageUrl(raw) {
    var s = String(raw || '').trim();
    if (!s) return false;
    if (s.indexOf('/uploads/') === 0) return true;
    return /^https?:\/\//i.test(s);
  }
  function safeHttpUrl(raw) {
    var s = String(raw || '').trim();
    if (!/^https?:\/\//i.test(s)) return '';
    try { var u = new URL(s); if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString(); } catch (e) {}
    return '';
  }

  /* ------------------------------------------------------------------ */
  /* Card renderer                                                       */
  /* ------------------------------------------------------------------ */

  function setDisabled(scope, on) {
    if (!scope) return;
    scope.querySelectorAll('button').forEach(function (b) { b.disabled = !!on || b.dataset.done === '1'; });
  }

  function pollEl(msgId, roomId, card) {
    var poll = card.poll;
    var wrap = el('div', 'vx-bcard-poll');
    wrap.appendChild(el('div', 'vx-bcard-q', poll.question || ''));
    var votes = (poll.votes && typeof poll.votes === 'object' && !Array.isArray(poll.votes)) ? poll.votes : {};
    var counts = poll.options.map(function () { return 0; });
    var total = 0;
    Object.keys(votes).forEach(function (u) {
      var v = Number(votes[u]);
      if (Number.isInteger(v) && v >= 0 && v < counts.length) { counts[v]++; total++; }
    });
    var mine = votes[meName()];
    var opts = el('div', 'vx-bcard-opts');
    poll.options.forEach(function (label, i) {
      var btn = el('button', 'vx-bcard-opt');
      btn.type = 'button';
      if (Number(mine) === i) { btn.classList.add('is-voted'); btn.setAttribute('aria-pressed', 'true'); }
      var pct = total ? Math.round(counts[i] * 100 / total) : 0;
      var fill = el('span', 'vx-bcard-opt-fill');
      fill.style.width = pct + '%';
      btn.appendChild(fill);
      btn.appendChild(el('span', 'vx-bcard-opt-label', label));
      btn.appendChild(el('span', 'vx-bcard-opt-meta', counts[i] ? (String(counts[i]) + ' · ' + pct + '٪') : ''));
      btn.addEventListener('click', function () {
        if (btn.dataset.busy === '1') return;
        btn.dataset.busy = '1';
        setDisabled(wrap, true);
        postJson('/api/card/vote', { roomId: roomId, msgId: msgId, option: i })
          .then(function (d) {
            if (d && d.card) applyCardUpdate(msgId, roomId, d.card);
            else setDisabled(wrap, false);
          })
          .catch(function (err) { setDisabled(wrap, false); toastMsg(err.message || 'خطا'); });
      });
      opts.appendChild(btn);
    });
    wrap.appendChild(opts);
    wrap.appendChild(el('div', 'vx-bcard-poll-foot', total ? ('مجموع رأی‌ها: ' + total) : 'هنوز رأیی ثبت نشده'));
    return wrap;
  }

  function showFormErr(node, text) {
    node.hidden = false;
    node.textContent = text;
  }

  function formEl(msgId, roomId, card) {
    var form = card.form;
    var wrap = el('div', 'vx-bcard-form');
    if (form.title) wrap.appendChild(el('div', 'vx-bcard-form-title', form.title));
    if (form.submitted) {
      wrap.appendChild(el('div', 'vx-bcard-form-done', '✓ فرم ارسال شد'));
      return wrap;
    }
    var inputs = [];
    form.fields.forEach(function (f) {
      var lab = el('label', 'vx-bcard-field');
      lab.appendChild(document.createTextNode(String(f.label || f.name || '')));
      var input;
      if (f.type === 'select' && Array.isArray(f.options) && f.options.length) {
        input = document.createElement('select');
        input.className = 'vx-bcard-select';
        if (!f.required) {
          var o0 = document.createElement('option');
          o0.value = '';
          o0.textContent = '— انتخاب کنید —';
          input.appendChild(o0);
        }
        f.options.forEach(function (o) {
          var op = document.createElement('option');
          op.value = String(o);
          op.textContent = String(o);
          input.appendChild(op);
        });
      } else if (f.type === 'textarea') {
        input = document.createElement('textarea');
        input.className = 'vx-bcard-textarea';
        input.maxLength = 1000;
      } else {
        input = document.createElement('input');
        input.className = 'vx-bcard-input';
        input.type = f.type === 'number' ? 'number' : (f.type === 'email' ? 'email' : 'text');
        if (f.type === 'email') input.dir = 'ltr';
        if (f.type === 'number') input.inputMode = 'decimal';
        if (f.type !== 'number') input.maxLength = 1000;
      }
      input.name = String(f.name || '');
      input.required = !!f.required;
      lab.appendChild(input);
      inputs.push({ field: f, input: input });
      wrap.appendChild(lab);
    });
    var msg = el('div', 'vx-bcard-hint');
    msg.hidden = true;
    msg.setAttribute('role', 'alert');
    var submit = el('button', 'vx-bcard-btn is-primary', 'ارسال فرم');
    submit.type = 'button';
    submit.addEventListener('click', function () {
      if (submit.dataset.busy === '1') return;
      var values = {};
      for (var i = 0; i < inputs.length; i++) {
        var f = inputs[i].field;
        var input = inputs[i].input;
        var v = String(input.value == null ? '' : input.value).trim();
        if (!v) {
          if (f.required) { showFormErr(msg, 'فیلد «' + (f.label || f.name) + '» الزامی است'); try { input.focus(); } catch (e) {} return; }
          continue;
        }
        if (f.type === 'number') {
          var n = Number(v);
          if (!Number.isFinite(n)) { showFormErr(msg, 'عدد نامعتبر در «' + (f.label || f.name) + '»'); return; }
          values[f.name] = n;
        } else {
          values[f.name] = v;
        }
      }
      submit.dataset.busy = '1';
      submit.disabled = true;
      msg.hidden = true;
      postJson('/api/card/form', { roomId: roomId, msgId: msgId, values: values })
        .then(function (d) { if (d && d.card) applyCardUpdate(msgId, roomId, d.card); else { submit.dataset.busy = ''; submit.disabled = false; } })
        .catch(function (err) { submit.dataset.busy = ''; submit.disabled = false; showFormErr(msg, err.message || 'خطا'); });
    });
    wrap.appendChild(msg);
    wrap.appendChild(submit);
    return wrap;
  }

  function buttonsEl(msgId, roomId, m, card) {
    var wrap = el('div', 'vx-bcard-buttons');
    card.buttons.forEach(function (b, idx) {
      if (!b || typeof b !== 'object') return;
      var index = Number.isInteger(b.index) ? b.index : idx;
      var label = String(b.label || '');
      if (b.type === 'link') {
        var url = safeHttpUrl(b.url);
        var a = el('a', 'vx-bcard-btn', label);
        if (url) {
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          wrap.appendChild(a);
        }
        return;
      }
      if (b.type === 'webapp') {
        var app = String(b.app || '').toLowerCase();
        if (!MINI_APPS[app]) return;
        var wb = el('button', 'vx-bcard-btn', label);
        wb.type = 'button';
        wb.dataset.app = app;
        if (card.myWebapp && card.myWebapp.app === app) {
          wb.classList.add('is-done');
          wb.appendChild(document.createTextNode(' ✓'));
        }
        wb.addEventListener('click', function () {
          openMiniApp(app, { msgId: msgId, roomId: roomId, card: card, from: m && m.from });
        });
        wrap.appendChild(wb);
        return;
      }
      if (b.type !== 'callback') return;
      var cb = el('button', 'vx-bcard-btn', label);
      cb.type = 'button';
      cb.dataset.index = String(index);
      if (card.myCallback && Number(card.myCallback.index) === index) {
        cb.classList.add('is-done');
        cb.appendChild(document.createTextNode(' ✓'));
      }
      cb.addEventListener('click', function () {
        if (cb.dataset.busy === '1') return;
        cb.dataset.busy = '1';
        cb.disabled = true;
        postJson('/api/card/callback', { roomId: roomId, msgId: msgId, index: index, data: b.data })
          .then(function (d) {
            if (d && d.card) applyCardUpdate(msgId, roomId, d.card);
            else { cb.disabled = false; cb.dataset.busy = ''; }
          })
          .catch(function (err) { cb.disabled = false; cb.dataset.busy = ''; toastMsg(err.message || 'خطا'); });
      });
      wrap.appendChild(cb);
    });
    return wrap;
  }

  function render(m) {
    var card = (m && m.card && typeof m.card === 'object') ? m.card : {};
    var msgId = (m && m.id) || '';
    var roomId = (m && m.roomId) || ((st() && st().room) || '');
    var root = el('div', 'vx-bcard');
    root.dataset.msgId = msgId;

    if (card.title) root.appendChild(el('div', 'vx-bcard-title', card.title));
    if (card.text) root.appendChild(el('div', 'vx-bcard-text', card.text));

    if (card.imageUrl && validImageUrl(card.imageUrl)) {
      var fig = el('figure', 'vx-bcard-media');
      var img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', function () { fig.hidden = true; });
      img.src = card.imageUrl;
      fig.appendChild(img);
      root.appendChild(fig);
    }

    if (card.poll && Array.isArray(card.poll.options) && card.poll.options.length >= 2) {
      root.appendChild(pollEl(msgId, roomId, card));
    }
    if (card.form && Array.isArray(card.form.fields) && card.form.fields.length) {
      root.appendChild(formEl(msgId, roomId, card));
    }
    if (Array.isArray(card.buttons) && card.buttons.length) {
      var btns = buttonsEl(msgId, roomId, m, card);
      if (btns.firstChild) root.appendChild(btns);
    }
    if (card.myWebapp && card.myWebapp.app && MINI_APPS[card.myWebapp.app]) {
      root.appendChild(el('div', 'vx-bcard-hint', 'نتیجهٔ مینی‌اپ «' + MINI_APPS[card.myWebapp.app].title + '» برای ربات ارسال شده است.'));
    }
    if (!root.firstChild) root.appendChild(el('div', 'vx-bcard-hint', 'کارت'));
    return root;
  }

  function applyCardUpdate(msgId, roomId, card, opts) {
    if (!msgId || !card) return false;
    var s = st();
    var msg = null;
    try {
      var room = s && s.rooms && s.rooms[roomId];
      if (room && Array.isArray(room.messages)) {
        msg = room.messages.find(function (x) { return x && x.id === msgId; });
        if (msg) msg.card = card;
      }
    } catch (e) {}
    var bodies = document.querySelectorAll('#messages .msg .msg-body');
    var body = null;
    for (var i = 0; i < bodies.length; i++) {
      var wrap = bodies[i].closest('.msg');
      if (wrap && wrap.dataset && wrap.dataset.id === msgId) { body = bodies[i]; break; }
    }
    if (!body) return false;
    // Never yank an input/select/textarea the user is currently editing.
    var active = document.activeElement;
    if (active && body.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName || '')) return true;
    var fresh = render({
      id: msgId,
      roomId: roomId,
      from: msg ? msg.from : '',
      card: card
    });
    clear(body);
    body.appendChild(fresh);
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Mini-app glass sheet                                                */
  /* ------------------------------------------------------------------ */

  var activeSheet = null;

  function sanitizeClientData(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    function clean(v, depth) {
      if (v === null) return null;
      if (typeof v === 'string') return v.replace(/[<>]/g, '').slice(0, 1000);
      if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
      if (typeof v === 'boolean') return v;
      if (depth <= 0) return undefined;
      if (Array.isArray(v)) {
        var arr = [];
        for (var i = 0; i < Math.min(v.length, 50); i++) {
          var cv = clean(v[i], depth - 1);
          if (cv !== undefined) arr.push(cv);
        }
        return arr;
      }
      if (typeof v === 'object') {
        var obj = {};
        var keys = Object.keys(v).slice(0, 20);
        for (var k = 0; k < keys.length; k++) {
          var key = String(keys[k]).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40);
          if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          var c = clean(v[keys[k]], depth - 1);
          if (c !== undefined) obj[key] = c;
        }
        return obj;
      }
      return undefined;
    }
    var out = {};
    var count = 0;
    var ks = Object.keys(input).slice(0, 40);
    for (var i = 0; i < ks.length; i++) {
      var key = String(ks[i]).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40);
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      var c = clean(input[ks[i]], 2);
      if (c !== undefined) { out[key] = c; count++; }
    }
    if (!count) return null;
    try { if (JSON.stringify(out).length > 16000) return null; } catch (e) { return null; }
    return out;
  }

  function closeMiniApp() {
    if (!activeSheet) return;
    var s = activeSheet;
    activeSheet = null;
    try { s.cleanup(); } catch (e) {}
    try { s.overlay.remove(); } catch (e) {}
    try { if (s.returnFocus && document.contains(s.returnFocus)) s.returnFocus.focus(); } catch (e) {}
  }

  function openMiniApp(app, opts) {
    if (!MINI_APPS[app]) return;
    opts = opts || {};
    closeMiniApp();
    var msgId = String(opts.msgId || '');
    var roomId = String(opts.roomId || (st() && st().room) || '');
    var card = opts.card && typeof opts.card === 'object' ? opts.card : {};
    /* Stage 19: reply-keyboard / menu-button mini-apps report their result to
       the creator bot instead of a card message. */
    var botUsername = String(opts.botUsername || (opts.bot && opts.bot.username) || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
    var botContext = opts.context === 'reply_keyboard' ? 'reply_keyboard' : 'menu_button';
    var returnFocus = document.activeElement;

    var overlay = el('div', 'vx-ma-backdrop');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', MINI_APPS[app].title);
    var sheet = el('div', 'vx-ma-sheet');
    var head = el('div', 'vx-ma-head');
    var headTxt = el('div', 'vx-ma-head-txt');
    headTxt.appendChild(el('h3', 'vx-ma-title', MINI_APPS[app].title));
    headTxt.appendChild(el('span', 'vx-ma-sub', 'مینی‌اپ ایزوله — فقط با اجازهٔ تو داده می‌فرستد'));
    var closeBtn = el('button', 'vx-ma-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'بستن مینی‌اپ');
    closeBtn.addEventListener('click', closeMiniApp);
    head.appendChild(headTxt);
    head.appendChild(closeBtn);
    var status = el('p', 'vx-ma-status', 'در حال بارگذاری…');
    status.setAttribute('role', 'status');
    var frameWrap = el('div', 'vx-ma-frame-wrap');
    var iframe = document.createElement('iframe');
    iframe.className = 'vx-ma-frame';
    iframe.setAttribute('sandbox', IFRAME_SANDBOX);
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('title', MINI_APPS[app].title);
    iframe.src = '/mini-apps/' + app + '.html?app=' + encodeURIComponent(app) + '&v=1&theme=' + encodeURIComponent(currentTheme());
    frameWrap.appendChild(iframe);
    sheet.appendChild(head);
    sheet.appendChild(status);
    sheet.appendChild(frameWrap);
    overlay.appendChild(sheet);

    var submitting = false;

    function postContext() {
      try {
        if (!iframe.contentWindow) return;
        var ctx = {};
        if (app === 'poll' && card.poll) ctx.poll = { question: card.poll.question, options: (card.poll.options || []).slice() };
        if (app === 'expense' && card.myWebapp && card.myWebapp.app === 'expense') ctx.expense = card.myWebapp.data;
        if (app === 'calendar' && card.myWebapp && card.myWebapp.app === 'calendar') ctx.event = card.myWebapp.data;
        if (botUsername) { ctx.bot = { username: botUsername }; ctx.context = botContext; }
        iframe.contentWindow.postMessage({ vx: 1, type: 'vx-miniapp-context', context: ctx }, '*');
      } catch (e) {}
    }

    function onMessage(ev) {
      if (!iframe.contentWindow || ev.source !== iframe.contentWindow) return;
      var d = ev.data;
      if (!d || typeof d !== 'object' || d.vx !== 1 || d.app !== app) return;
      var type = typeof d.type === 'string' ? d.type : '';
      if (!ALLOWED_MSG[type]) return;
      if (type === 'vx-miniapp-ready') {
        status.hidden = true;
        postContext();
        return;
      }
      if (type === 'vx-miniapp-close') { closeMiniApp(); return; }
      if (type === 'vx-miniapp-resize') {
        var h = Number(d.height);
        if (Number.isFinite(h)) {
          var maxH = Math.round((window.innerHeight || 700) * 0.76);
          iframe.style.height = Math.max(240, Math.min(h, maxH)) + 'px';
        }
        return;
      }
      if (type === 'vx-miniapp-submit') {
        if (submitting) return;
        var data = sanitizeClientData(d.data);
        if (!data) {
          status.hidden = false;
          status.textContent = 'دادهٔ ارسالی نامعتبر است.';
          return;
        }
        submitting = true;
        status.hidden = false;
        status.textContent = 'در حال ارسال به ربات…';
        var req;
        if (botUsername) {
          req = postJson('/api/bots/' + encodeURIComponent(botUsername) + '/miniapp-result', { app: app, roomId: roomId, data: data, context: botContext })
            .then(function (res) { return { res: res, bot: true }; });
        } else {
          req = postJson('/api/card/miniapp', { roomId: roomId, msgId: msgId, app: app, data: data })
            .then(function (res) { return { res: res, bot: false }; });
        }
        req.then(function (out) {
          var res = out && out.res;
          status.textContent = 'نتیجه برای ربات ارسال شد.';
          if (!out.bot && res && res.card) applyCardUpdate(msgId, roomId, res.card);
          toastMsg('نتیجه برای ربات ارسال شد');
          try {
            iframe.contentWindow.postMessage({ vx: 1, type: 'vx-miniapp-submitted' }, '*');
          } catch (e) {}
        })
          .catch(function (err) {
            status.textContent = (err && err.message) || 'ارسال ناموفق بود';
            toastMsg((err && err.message) || 'ارسال ناموفق بود');
          })
          .finally(function () { submitting = false; });
      }
    }

    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); closeMiniApp(); } }
    function onBackdrop(e) { if (e.target === overlay) closeMiniApp(); }

    iframe.addEventListener('load', function () { status.textContent = 'ایزوله‌سازی فعال است؛ در انتظار آماده‌شدن مینی‌اپ…'; });
    window.addEventListener('message', onMessage);
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', onBackdrop);

    activeSheet = {
      overlay: overlay,
      cleanup: function () {
        window.removeEventListener('message', onMessage);
        document.removeEventListener('keydown', onKey);
        overlay.removeEventListener('click', onBackdrop);
      },
      returnFocus: returnFocus
    };
    document.body.appendChild(overlay);
    try { closeBtn.focus(); } catch (e) {}
  }

  /* ------------------------------------------------------------------ */
  /* Creator bots page (Settings → ربات‌های من)                         */
  /* ------------------------------------------------------------------ */

  function showKeyModal(rawKey, warning) {
    var existing = document.querySelector('.vx-bot-key-modal');
    if (existing) existing.remove();
    var overlay = el('div', 'vx-bot-key-modal');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'کلید API ربات');
    var card = el('div', 'vx-bot-key-card');
    card.appendChild(el('h3', '', 'کلید API ربات'));
    card.appendChild(el('p', 'vx-bot-key-warn', warning || 'این کلید فقط همین یک‌بار نمایش داده می‌شود. آن را در جای امن ذخیره کنید؛ بعداً قابل بازیابی نیست.'));
    var code = el('code', 'vx-bot-key-code', rawKey || '');
    card.appendChild(code);
    var row = el('div', 'vx-bot-actions');
    var copyBtn = el('button', 'vx-bot-btn primary', 'کپی کلید');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', function () {
      var done = function () { toastMsg('کلید کپی شد'); };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(rawKey || '').then(done).catch(function () { toastMsg('کپی ناموفق بود — کلید را دستی انتخاب کن'); });
        } else { toastMsg('کپی در این مرورگر پشتیبانی نمی‌شود — کلید را دستی انتخاب کن'); }
      } catch (e) { toastMsg('کپی ناموفق بود'); }
    });
    var closeBtn = el('button', 'vx-bot-btn', 'بستن');
    closeBtn.type = 'button';
    function close() { try { overlay.remove(); } catch (e) {} document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
    row.appendChild(copyBtn);
    row.appendChild(closeBtn);
    card.appendChild(row);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    try { copyBtn.focus(); } catch (e) {}
  }

  function setPageMsg(node, text, kind) {
    if (!node) return;
    node.textContent = text || '';
    node.className = 'vx-bot-msg' + (kind === 'err' ? ' is-err' : kind === 'ok' ? ' is-ok' : '');
  }

  function renderCreatorPage(body) {
    clear(body);
    var page = el('div', 'vx-bots-page');
    page.appendChild(el('p', 'vx-bots-lead', 'ربات‌هایت را بساز و مدیریت کن. کلید API فقط یک‌بار هنگام ساخت یا چرخش نمایش داده می‌شود؛ دستورها، آدرس وب‌هوک و کلید امضای درخواست‌ها را از همین‌جا تنظیم کن.'));

    var pageMsg = el('div', 'vx-bot-msg');
    pageMsg.setAttribute('role', 'status');
    var listBox = el('div', 'vx-bots-list');
    var createBox = el('div', 'vx-bot-create');
    createBox.appendChild(el('h3', '', 'ساخت ربات جدید'));
    createBox.appendChild(el('p', 'vx-bot-bio', 'نام کاربری ربات با @ شروع نمی‌شود و فقط حروف کوچک انگلیسی، عدد و _ می‌پذیرد (۳ تا ۲۰ کاراکتر).'));

    function field(labelText, input, hint) {
      var lab = el('label', 'vx-bot-field');
      lab.appendChild(document.createTextNode(labelText));
      lab.appendChild(input);
      if (hint) lab.appendChild(el('span', 'vx-bot-bio', hint));
      return lab;
    }
    var cUser = el('input', 'vx-bot-in');
    cUser.type = 'text';
    cUser.dir = 'ltr';
    cUser.maxLength = 20;
    cUser.placeholder = 'my_helper_bot';
    cUser.autocomplete = 'off';
    var cName = el('input', 'vx-bot-in');
    cName.type = 'text';
    cName.maxLength = 30;
    cName.placeholder = 'دستیار من';
    var cBio = el('input', 'vx-bot-in');
    cBio.type = 'text';
    cBio.maxLength = 200;
    cBio.placeholder = 'ربات نظرسنجی و کارت‌های تیمی';
    var cShort = el('input', 'vx-bot-in');
    cShort.type = 'text';
    cShort.maxLength = 120;
    cShort.placeholder = 'توضیح کوتاه (زیر نام ربات)';
    var cDesc = el('textarea', 'vx-bot-ta');
    cDesc.maxLength = 512;
    cDesc.rows = 3;
    cDesc.placeholder = 'توضیحات کامل ربات در صفحهٔ پروفایل';
    var cGroupPrivacy = document.createElement('input');
    cGroupPrivacy.type = 'checkbox';
    cGroupPrivacy.checked = true;
    var cAllowGroups = document.createElement('input');
    cAllowGroups.type = 'checkbox';
    cAllowGroups.checked = true;
    function checkField(labelText, input) {
      var lab = el('label', 'vx-bot-check');
      lab.appendChild(input);
      lab.appendChild(document.createTextNode(labelText));
      return lab;
    }
    createBox.appendChild(field('نام کاربری ربات', cUser, 'مثال: team_helper'));
    createBox.appendChild(field('نام نمایشی', cName));
    createBox.appendChild(field('بیو (اختیاری)', cBio));
    createBox.appendChild(field('توضیح کوتاه (اختیاری)', cShort));
    createBox.appendChild(field('توضیحات (اختیاری)', cDesc));
    createBox.appendChild(checkField('حریم خصوصی گروه (فقط دستورها، منشن و پاسخ)', cGroupPrivacy));
    createBox.appendChild(checkField('اجازهٔ افزودن به گروه‌ها و کانال‌ها', cAllowGroups));
    var createBtn = el('button', 'vx-bot-btn primary', 'ساخت ربات و دریافت کلید');
    createBtn.type = 'button';
    createBox.appendChild(createBtn);

    function load() {
      getJson('/api/bots/mine').then(function (d) {
        if (!document.body.contains(page)) return;
        renderList(d.bots || []);
      }).catch(function (err) {
        if (!document.body.contains(page)) return;
        setPageMsg(pageMsg, (err && err.message) || 'خطا در دریافت فهرست ربات‌ها', 'err');
      });
    }

    function renderList(bots) {
      clear(listBox);
      if (!bots.length) {
        listBox.appendChild(el('div', 'vx-bot-empty', 'هنوز رباتی نساخته‌ای. از فرم پایین اولین رباتت را بساز.'));
        return;
      }
      bots.forEach(function (bot) {
        try { listBox.appendChild(botCardEl(bot, load, pageMsg)); } catch (e) {}
      });
    }

    createBtn.addEventListener('click', function () {
      if (createBtn.dataset.busy === '1') return;
      var username = String(cUser.value || '').trim().replace(/^@/, '').toLowerCase();
      var displayName = String(cName.value || '').trim();
      var bio = String(cBio.value || '').trim();
      if (!/^[a-z0-9_]{3,20}$/.test(username)) { setPageMsg(pageMsg, 'نام کاربری ربات: ۳ تا ۲۰ حرف انگلیسی کوچک، عدد یا _', 'err'); try { cUser.focus(); } catch (e) {} return; }
      if (displayName.length < 2) { setPageMsg(pageMsg, 'نام نمایشی حداقل ۲ حرف باشد', 'err'); try { cName.focus(); } catch (e) {} return; }
      createBtn.dataset.busy = '1';
      createBtn.disabled = true;
      setPageMsg(pageMsg, 'در حال ساخت ربات…');
      sendJson('POST', '/api/bots', {
        username: username, displayName: displayName, bio: bio,
        shortDescription: String(cShort.value || '').trim(),
        description: String(cDesc.value || '').trim(),
        groupPrivacy: cGroupPrivacy.checked,
        allowGroups: cAllowGroups.checked
      })
        .then(function (d) {
          createBtn.dataset.busy = '';
          createBtn.disabled = false;
          cUser.value = ''; cName.value = ''; cBio.value = ''; cShort.value = ''; cDesc.value = '';
          cGroupPrivacy.checked = true; cAllowGroups.checked = true;
          setPageMsg(pageMsg, 'ربات @' + username + ' ساخته شد. کلید API را ذخیره کن.', 'ok');
          showKeyModal(d.apiKey || '', d.warning);
          load();
        })
        .catch(function (err) {
          createBtn.dataset.busy = '';
          createBtn.disabled = false;
          setPageMsg(pageMsg, (err && err.message) || 'ساخت ربات ناموفق بود', 'err');
        });
    });

    page.appendChild(pageMsg);
    page.appendChild(listBox);
    page.appendChild(createBox);
    body.appendChild(page);
    load();
  }

  function botCardEl(bot, reload, pageMsg) {
    var username = String(bot.username || '');
    var card = el('div', 'vx-bot-card');
    card.dataset.bot = username;

    var head = el('div', 'vx-bot-head');
    var name = String(bot.displayName || username || '?');
    head.appendChild(el('span', 'vx-bot-av', name.charAt(0)));
    var idBox = el('div', 'vx-bot-id');
    var nameEl = el('span', 'vx-bot-name');
    nameEl.textContent = name;
    var userEl = el('span', 'vx-bot-user');
    userEl.textContent = '@' + username;
    idBox.appendChild(nameEl);
    idBox.appendChild(userEl);
    head.appendChild(idBox);
    card.appendChild(head);

    if (bot.bio) {
      var bioEl = el('p', 'vx-bot-bio');
      bioEl.textContent = bot.bio;
      card.appendChild(bioEl);
    }

    var keysBox = el('div', 'vx-bot-keys');
    var keys = Array.isArray(bot.keys) ? bot.keys : [];
    if (!keys.length) {
      keysBox.appendChild(el('span', '', 'کلید فعالی ندارد'));
    } else {
      keys.slice().reverse().forEach(function (k) {
        var row = el('div', 'vx-bot-key' + (k.status === 'active' ? ' is-active' : ''));
        var prefix = String(k.prefix || k.keyPrefix || '');
        row.appendChild(el('span', 'vx-bot-key-prefix', prefix + '…'));
        row.appendChild(el('span', 'vx-bot-key-status', k.status === 'active' ? 'فعال' : 'باطل‌شده'));
        keysBox.appendChild(row);
      });
    }
    card.appendChild(keysBox);

    var msg = el('div', 'vx-bot-msg');
    msg.setAttribute('role', 'status');
    card.appendChild(msg);

    var actions = el('div', 'vx-bot-actions');
    var editBtn = el('button', 'vx-bot-btn', 'تنظیمات و دستورها');
    editBtn.type = 'button';
    var rotateBtn = el('button', 'vx-bot-btn', 'چرخاندن کلید');
    rotateBtn.type = 'button';
    var revokeBtn = el('button', 'vx-bot-btn danger', 'لغو همهٔ کلیدها');
    revokeBtn.type = 'button';
    actions.appendChild(editBtn);
    actions.appendChild(rotateBtn);
    actions.appendChild(revokeBtn);
    card.appendChild(actions);

    /* Editor (collapsed by default) */
    var editor = el('div', 'vx-bot-editor');
    editor.hidden = true;
    var prof = bot.profile && typeof bot.profile === 'object' ? bot.profile : {};

    function field(labelText, input) {
      var lab = el('label', 'vx-bot-field');
      lab.appendChild(document.createTextNode(labelText));
      lab.appendChild(input);
      return lab;
    }
    var fName = el('input', 'vx-bot-in');
    fName.type = 'text';
    fName.maxLength = 30;
    fName.value = bot.displayName || '';
    var fBio = el('input', 'vx-bot-in');
    fBio.type = 'text';
    fBio.maxLength = 200;
    fBio.value = bot.bio || '';
    editor.appendChild(field('نام نمایشی', fName));
    editor.appendChild(field('بیو', fBio));

    /* Stage 19 (Phase 2): public profile, group permissions, menu button, avatar. */
    var fShort = el('input', 'vx-bot-in');
    fShort.type = 'text';
    fShort.maxLength = 120;
    fShort.placeholder = 'توضیح کوتاه (زیر نام ربات)';
    fShort.value = prof.shortDescription || '';
    var fDesc = el('textarea', 'vx-bot-ta');
    fDesc.maxLength = 512;
    fDesc.rows = 3;
    fDesc.placeholder = 'توضیحات کامل ربات در صفحهٔ پروفایل';
    fDesc.value = prof.description || '';
    editor.appendChild(field('توضیح کوتاه', fShort));
    editor.appendChild(field('توضیحات', fDesc));

    var fGroupPrivacy = document.createElement('input');
    fGroupPrivacy.type = 'checkbox';
    fGroupPrivacy.checked = prof.groupPrivacy !== false;
    var fAllowGroups = document.createElement('input');
    fAllowGroups.type = 'checkbox';
    fAllowGroups.checked = prof.allowGroups !== false;
    editor.appendChild(checkField('حریم خصوصی گروه (فقط دستورها، منشن و پاسخ)', fGroupPrivacy));
    editor.appendChild(checkField('اجازهٔ افزودن به گروه‌ها و کانال‌ها', fAllowGroups));

    var mb = prof.menuButton && typeof prof.menuButton === 'object' ? prof.menuButton : {};
    var fMenuType = document.createElement('select');
    fMenuType.className = 'vx-bot-in';
    [['default', 'پیش‌فرض (دکمهٔ منو)'], ['commands', 'فهرست دستورها'], ['web_app', 'مینی‌اپ']].forEach(function (opt) {
      var o = document.createElement('option');
      o.value = opt[0];
      o.textContent = opt[1];
      fMenuType.appendChild(o);
    });
    fMenuType.value = (mb.type === 'commands' || mb.type === 'web_app') ? mb.type : 'default';
    var fMenuText = el('input', 'vx-bot-in');
    fMenuText.type = 'text';
    fMenuText.maxLength = 64;
    fMenuText.placeholder = 'برچسب دکمهٔ منو';
    fMenuText.value = mb.text || '';
    var fMenuApp = document.createElement('select');
    fMenuApp.className = 'vx-bot-in';
    (Object.keys(MINI_APPS)).forEach(function (appId) {
      var o = document.createElement('option');
      o.value = appId;
      o.textContent = MINI_APPS[appId].title + ' (' + appId + ')';
      fMenuApp.appendChild(o);
    });
    fMenuApp.value = (mb.web_app && mb.web_app.app && MINI_APPS[mb.web_app.app]) ? mb.web_app.app : 'poll';
    var fMenuTextField = field('برچسب دکمهٔ منو', fMenuText);
    var fMenuAppField = field('مینی‌اپ دکمهٔ منو', fMenuApp);
    function syncMenuFields() {
      var t = String(fMenuType.value || 'default');
      fMenuTextField.hidden = t === 'default';
      fMenuAppField.hidden = t !== 'web_app';
    }
    fMenuType.addEventListener('change', syncMenuFields);
    editor.appendChild(field('دکمهٔ منو', fMenuType));
    editor.appendChild(fMenuTextField);
    editor.appendChild(fMenuAppField);
    syncMenuFields();

    editor.appendChild(el('div', 'vx-bot-field', 'عکس ربات'));
    var fAvatarFile = document.createElement('input');
    fAvatarFile.type = 'file';
    fAvatarFile.accept = 'image/png,image/jpeg,image/webp';
    fAvatarFile.className = 'vx-bot-in vx-bot-file';
    editor.appendChild(field('فایل عکس جدید (jpg/png/webp)', fAvatarFile));
    var avUploadBtn = el('button', 'vx-bot-btn', 'بارگذاری عکس ربات');
    avUploadBtn.type = 'button';
    editor.appendChild(avUploadBtn);
    var avClearBtn = el('button', 'vx-bot-btn danger', 'حذف عکس ربات');
    avClearBtn.type = 'button';
    editor.appendChild(avClearBtn);
    var fAvUrl = el('input', 'vx-bot-in');
    fAvUrl.type = 'url';
    fAvUrl.dir = 'ltr';
    fAvUrl.maxLength = 2048;
    fAvUrl.placeholder = 'https://example.com/bot.png';
    editor.appendChild(field('یا آدرس عکس ربات (اختیاری — در ذخیره اعمال می‌شود)', fAvUrl));

    var cmdWrap = el('div');
    cmdWrap.appendChild(el('div', 'vx-bot-field', 'دستورها (حداکثر ۲۰ مورد)'));
    var cmdList = el('div', 'vx-bot-keys');
    function addCmdRow(name, desc) {
      if (cmdList.querySelectorAll('.vx-bot-cmd-row').length >= 20) return;
      var row = el('div', 'vx-bot-cmd-row');
      var nIn = el('input', 'vx-bot-in');
      nIn.type = 'text'; nIn.dir = 'ltr'; nIn.maxLength = 32; nIn.placeholder = 'command'; nIn.value = name || '';
      var dIn = el('input', 'vx-bot-in');
      dIn.type = 'text'; dIn.maxLength = 80; dIn.placeholder = 'توضیح دستور'; dIn.value = desc || '';
      var del = el('button', 'vx-bot-cmd-del', '×');
      del.type = 'button';
      del.setAttribute('aria-label', 'حذف دستور');
      del.addEventListener('click', function () { row.remove(); });
      row.appendChild(nIn); row.appendChild(dIn); row.appendChild(del);
      cmdList.appendChild(row);
    }
    (Array.isArray(prof.commands) ? prof.commands : []).forEach(function (c) { addCmdRow(c && c.name, c && c.description); });
    cmdWrap.appendChild(cmdList);
    var addCmdBtn = el('button', 'vx-bot-btn', 'افزودن دستور');
    addCmdBtn.type = 'button';
    addCmdBtn.addEventListener('click', function () { addCmdRow('', ''); });
    cmdWrap.appendChild(addCmdBtn);
    editor.appendChild(cmdWrap);

    var fHook = el('input', 'vx-bot-in');
    fHook.type = 'url';
    fHook.dir = 'ltr';
    fHook.maxLength = 2048;
    fHook.placeholder = 'https://example.com/webhook';
    fHook.value = prof.webhookUrl || '';
    editor.appendChild(field('آدرس وب‌هوک (HTTPS عمومی)', fHook));

    if (prof.webhookSecret) {
      editor.appendChild(el('div', 'vx-bot-field', 'کلید امضای وب‌هوک (هدر X-Vortex-Signature)'));
      var sec = el('code', 'vx-bot-secret', prof.webhookSecret);
      editor.appendChild(sec);
    }
    var saveBtn = el('button', 'vx-bot-btn primary', 'ذخیرهٔ تغییرات');
    saveBtn.type = 'button';
    editor.appendChild(saveBtn);
    card.appendChild(editor);

    editBtn.addEventListener('click', function () {
      editor.hidden = !editor.hidden;
      editBtn.setAttribute('aria-expanded', editor.hidden ? 'false' : 'true');
      if (!editor.hidden) { try { fName.focus(); } catch (e) {} }
    });
    editBtn.setAttribute('aria-expanded', 'false');

    function uploadBotAvatar(file) {
      if (!file) { setPageMsg(msg, 'اول یک فایل عکس انتخاب کن', 'err'); return; }
      var fd = new FormData();
      fd.append('file', file);
      setPageMsg(msg, 'در حال بارگذاری عکس ربات…');
      fetch('/api/bots/' + encodeURIComponent(username) + '/avatar', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token() },
        body: fd
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) throw new Error((d && d.error) || 'بارگذاری عکس ناموفق بود');
          return d;
        });
      }).then(function () {
        setPageMsg(msg, 'عکس ربات به‌روزرسانی شد.', 'ok');
        reload();
      }).catch(function (err) {
        setPageMsg(msg, (err && err.message) || 'بارگذاری عکس ناموفق بود', 'err');
      });
    }
    avUploadBtn.addEventListener('click', function () {
      uploadBotAvatar(fAvatarFile.files && fAvatarFile.files[0]);
    });
    avClearBtn.addEventListener('click', function () {
      if (avClearBtn.dataset.busy === '1') return;
      avClearBtn.dataset.busy = '1'; avClearBtn.disabled = true;
      sendJson('PATCH', '/api/bots/' + encodeURIComponent(username), { avatarUrl: null })
        .then(function () {
          avClearBtn.dataset.busy = ''; avClearBtn.disabled = false;
          setPageMsg(msg, 'عکس ربات حذف شد.', 'ok');
          reload();
        })
        .catch(function (err) {
          avClearBtn.dataset.busy = ''; avClearBtn.disabled = false;
          setPageMsg(msg, (err && err.message) || 'حذف عکس ناموفق بود', 'err');
        });
    });

    rotateBtn.addEventListener('click', function () {
      if (rotateBtn.dataset.busy === '1') return;
      if (!window.confirm('کلید قبلی @' + username + ' باطل می‌شود و کلید تازه فقط یک‌بار نمایش داده می‌شود. ادامه؟')) return;
      rotateBtn.dataset.busy = '1'; rotateBtn.disabled = true;
      sendJson('POST', '/api/bots/' + encodeURIComponent(username) + '/rotate-key', {})
        .then(function (d) {
          rotateBtn.dataset.busy = ''; rotateBtn.disabled = false;
          setPageMsg(msg, 'کلید جدید ساخته شد؛ کلید قبلی باطل شد.', 'ok');
          showKeyModal(d.apiKey || '', d.warning);
          reload();
        })
        .catch(function (err) {
          rotateBtn.dataset.busy = ''; rotateBtn.disabled = false;
          setPageMsg(msg, (err && err.message) || 'چرخش کلید ناموفق بود', 'err');
        });
    });

    revokeBtn.addEventListener('click', function () {
      if (revokeBtn.dataset.busy === '1') return;
      if (!window.confirm('همهٔ کلیدهای فعال @' + username + ' لغو شوند؟ ربات تا ساخت کلید جدید نمی‌تواند پیام بفرستد.')) return;
      revokeBtn.dataset.busy = '1'; revokeBtn.disabled = true;
      sendJson('POST', '/api/bots/' + encodeURIComponent(username) + '/revoke-keys', {})
        .then(function (d) {
          revokeBtn.dataset.busy = ''; revokeBtn.disabled = false;
          setPageMsg(msg, (Number(d.revoked) || 0) + ' کلید لغو شد.', 'ok');
          reload();
        })
        .catch(function (err) {
          revokeBtn.dataset.busy = ''; revokeBtn.disabled = false;
          setPageMsg(msg, (err && err.message) || 'لغو کلید ناموفق بود', 'err');
        });
    });

    saveBtn.addEventListener('click', function () {
      if (saveBtn.dataset.busy === '1') return;
      var commands = [];
      cmdList.querySelectorAll('.vx-bot-cmd-row').forEach(function (row) {
        var ins = row.querySelectorAll('input');
        var cn = String(ins[0] && ins[0].value || '').trim().replace(/^\//, '').toLowerCase();
        var cd = String(ins[1] && ins[1].value || '').trim();
        if (cn) commands.push({ name: cn, description: cd });
      });
      var hookVal = String(fHook.value || '').trim();
      if (hookVal && !/^https?:\/\//i.test(hookVal)) {
        setPageMsg(msg, 'آدرس وب‌هوک باید با http:// یا https:// شروع شود', 'err');
        return;
      }
      saveBtn.dataset.busy = '1'; saveBtn.disabled = true;
      setPageMsg(msg, 'در حال ذخیره…');
      var menuType = String(fMenuType.value || 'default');
      var menuButton = { type: menuType };
      if (menuType !== 'default') menuButton.text = String(fMenuText.value || '').trim();
      if (menuType === 'web_app') menuButton.web_app = { app: String(fMenuApp.value || 'poll') };
      var patchBody = {
        displayName: String(fName.value || '').trim(),
        bio: String(fBio.value || '').trim(),
        shortDescription: String(fShort.value || '').trim(),
        description: String(fDesc.value || '').trim(),
        groupPrivacy: fGroupPrivacy.checked,
        allowGroups: fAllowGroups.checked,
        menuButton: menuButton,
        commands: commands,
        webhookUrl: hookVal || null
      };
      var avVal = String(fAvUrl.value || '').trim();
      if (avVal) patchBody.avatarUrl = avVal;
      sendJson('PATCH', '/api/bots/' + encodeURIComponent(username), patchBody).then(function (d) {
        saveBtn.dataset.busy = ''; saveBtn.disabled = false;
        setPageMsg(msg, 'تغییرات ذخیره شد.', 'ok');
        if (d && d.bot) {
          if (d.bot.profile && d.bot.profile.webhookSecret) {
            try { toastMsg('کلید امضای وب‌هوک ساخته/به‌روزرسانی شد'); } catch (e) {}
          }
        }
        reload();
      }).catch(function (err) {
        saveBtn.dataset.busy = ''; saveBtn.disabled = false;
        setPageMsg(msg, (err && err.message) || 'ذخیرهٔ تغییرات ناموفق بود', 'err');
        setPageMsg(pageMsg, (err && err.message) || 'ذخیرهٔ تغییرات ناموفق بود', 'err');
      });
    });

    return card;
  }

  /* ------------------------------------------------------------------ */
  /* Inline keyboards, callbacks, link consent, live edits (Stage 18 ph1) */
  /* ------------------------------------------------------------------ */

  var LINK_CONSENT_KEY = 'vx_link_consent_v1';
  var CB_TIMEOUT_MS = 20000;
  var pendingCallbacks = {};
  var earlyCallbackAnswers = {};

  function prefersReducedMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }

  function kindOfButton(b) {
    if (b.callback === true) return 'callback';
    if (typeof b.url === 'string' && b.url) return 'url';
    if (b.web_app && typeof b.web_app === 'object' && b.web_app.app) return 'web_app';
    if (b.login_url && typeof b.login_url === 'object' && b.login_url.url) return 'login_url';
    if (b.copy_text && typeof b.copy_text === 'object' && typeof b.copy_text.text === 'string') return 'copy_text';
    if (b.switch_inline_query !== undefined) return 'switch_inline_query';
    if (b.switch_inline_query_current_chat !== undefined) return 'switch_inline_query_current_chat';
    return '';
  }

  function iconNameForButton(b, kind) {
    if (kind === 'url') return 'corner-up-right';
    if (kind === 'web_app') return 'layout';
    if (kind === 'login_url') return 'user-check';
    if (kind === 'copy_text') return 'copy';
    if (kind === 'switch_inline_query' || kind === 'switch_inline_query_current_chat') return 'search';
    return '';
  }

  /* ── Glass dialog (alert / confirm) ── */
  function showDialog(opts) {
    opts = opts || {};
    var prev = document.querySelector('.vx-tg-dialog-backdrop');
    if (prev) prev.remove();
    var returnFocus = document.activeElement;
    var overlay = el('div', 'vx-tg-dialog-backdrop');
    overlay.setAttribute('role', opts.alert ? 'alertdialog' : 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', opts.title || 'گفت‌وگو');
    var card = el('div', 'vx-tg-dialog');
    card.appendChild(el('h3', 'vx-tg-dialog-title', opts.title || ''));
    (opts.lines || []).forEach(function (line, idx) {
      card.appendChild(el('p', idx === 0 ? 'vx-tg-dialog-lead' : 'vx-tg-dialog-line', line));
    });
    var actions = el('div', 'vx-tg-dialog-actions');
    var closed = false;
    function close() {
      if (closed) return;
      closed = true;
      try { overlay.remove(); } catch (e) {}
      document.removeEventListener('keydown', onKey, true);
      try { if (returnFocus && document.contains(returnFocus)) returnFocus.focus(); } catch (e) {}
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') {
        var f = card.querySelectorAll('button');
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    if (opts.cancelLabel !== null) {
      var cancel = el('button', 'vx-tg-dialog-btn', opts.cancelLabel || 'لغو');
      cancel.type = 'button';
      cancel.addEventListener('click', close);
      actions.appendChild(cancel);
    }
    var ok = el('button', 'vx-tg-dialog-btn is-primary', opts.confirmLabel || 'باشه');
    ok.type = 'button';
    ok.addEventListener('click', function () {
      var fn = opts.onConfirm;
      close();
      if (typeof fn === 'function') { try { fn(); } catch (e) {} }
    });
    actions.appendChild(ok);
    card.appendChild(actions);
    overlay.appendChild(card);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    try {
      var focusTarget = opts.alert || opts.cancelLabel === null ? ok : (actions.querySelector('button') || ok);
      focusTarget.focus();
    } catch (e) {}
    return { close: close, ok: ok };
  }

  /* ── External link consent (first time per origin, always for login_url) ── */
  function approvedOrigins() {
    try {
      var list = JSON.parse(window.sessionStorage.getItem(LINK_CONSENT_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }
  function rememberOrigin(origin) {
    try {
      var list = approvedOrigins();
      if (list.indexOf(origin) === -1) list.push(origin);
      if (list.length > 30) list = list.slice(-30);
      window.sessionStorage.setItem(LINK_CONSENT_KEY, JSON.stringify(list));
    } catch (e) {}
  }
  function openExternalLink(rawUrl, forceConsent) {
    var url = safeHttpUrl(rawUrl);
    if (!url) { toastMsg('این لینک معتبر نیست — فقط لینک http یا https مجاز است'); return; }
    var parsed;
    try { parsed = new URL(url); } catch (e) { toastMsg('این لینک معتبر نیست'); return; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') { toastMsg('فقط لینک http یا https مجاز است'); return; }
    var host = parsed.hostname;
    function open() {
      try {
        var w = window.open(url, '_blank', 'noopener,noreferrer');
        if (w) { try { w.opener = null; } catch (e) {} }
      } catch (e) {}
    }
    if (!forceConsent && approvedOrigins().indexOf(parsed.origin) !== -1) { open(); return; }
    showDialog({
      title: 'باز کردن این لینک؟',
      lines: ['دامنه: ' + host, url],
      confirmLabel: 'باز کردن',
      cancelLabel: 'لغو',
      onConfirm: function () {
        if (!forceConsent) rememberOrigin(parsed.origin);
        open();
      }
    });
  }

  /* ── Callback queries (spinner + answer polling + WS push) ── */
  function setBtnBusy(btn, on) {
    if (!btn) return;
    if (on) {
      btn.dataset.busy = '1';
      btn.classList.add('is-busy');
      btn.setAttribute('aria-busy', 'true');
      var sp = btn.querySelector('.vx-ikb-spin');
      if (sp) sp.hidden = false;
    } else {
      btn.dataset.busy = '';
      btn.classList.remove('is-busy');
      btn.removeAttribute('aria-busy');
      var sp2 = btn.querySelector('.vx-ikb-spin');
      if (sp2) sp2.hidden = true;
    }
  }
  function cleanupCallback(qid) {
    var p = pendingCallbacks[qid];
    if (!p) return null;
    if (p.timer) clearTimeout(p.timer);
    delete pendingCallbacks[qid];
    return p;
  }
  function failCallback(qid, btn, message) {
    var p = cleanupCallback(qid);
    setBtnBusy(btn || (p && p.btn), false);
    if (message) toastMsg(message);
  }
  function finishCallbackAnswer(qid, btn, d) {
    var p = cleanupCallback(qid);
    setBtnBusy(btn || (p && p.btn), false);
    if (!d) return;
    var text = String(d.text || '');
    var url = d.url ? safeHttpUrl(d.url) : '';
    if (d.show_alert) {
      showDialog({
        alert: true,
        title: 'پیام ربات',
        lines: [text || 'ربات هشدار داد'],
        confirmLabel: 'باشه',
        cancelLabel: null,
        onConfirm: function () { if (url) openExternalLink(url, false); }
      });
    } else if (text) {
      toastMsg(text);
      if (url) openExternalLink(url, false);
    } else if (url) {
      openExternalLink(url, false);
    }
  }
  function pollCallbackAnswer(qid, btn, startedAt) {
    if (!pendingCallbacks[qid]) return;
    getJson('/api/bot-callback/answer/' + encodeURIComponent(qid))
      .then(function (d) {
        if (!pendingCallbacks[qid]) return;
        var status = d && d.status;
        if (status === 'answered') { finishCallbackAnswer(qid, btn, d); return; }
        if (status === 'expired') { failCallback(qid, btn, 'مهلت پاسخ ربات به پایان رسید'); return; }
        if (Date.now() - startedAt >= CB_TIMEOUT_MS) { failCallback(qid, btn, 'ربات به این دکمه پاسخ نداد'); return; }
        pendingCallbacks[qid].timer = setTimeout(function () { pollCallbackAnswer(qid, btn, startedAt); }, 800);
      })
      .catch(function (err) {
        if (!pendingCallbacks[qid]) return;
        var st = err && err.status;
        if (st === 400 || st === 403 || st === 404 || st === 429) {
          failCallback(qid, btn, (err && err.message) || 'خطا در دریافت پاسخ ربات');
          return;
        }
        if (Date.now() - startedAt >= CB_TIMEOUT_MS) {
          failCallback(qid, btn, 'ارتباط با سرور قطع شد — پاسخ ربات دریافت نشد');
          return;
        }
        pendingCallbacks[qid].timer = setTimeout(function () { pollCallbackAnswer(qid, btn, startedAt); }, 1500);
      });
  }
  function onCallbackAnswerEvent(d) {
    if (!d || !d.queryId) return;
    var qid = String(d.queryId);
    if (pendingCallbacks[qid]) {
      finishCallbackAnswer(qid, null, d);
      return;
    }
    earlyCallbackAnswers[qid] = d;
    var keys = Object.keys(earlyCallbackAnswers);
    if (keys.length > 50) delete earlyCallbackAnswers[keys[0]];
    setTimeout(function () { delete earlyCallbackAnswers[qid]; }, 30000);
  }
  try {
    window.addEventListener('vx-callback-answer', function (ev) { onCallbackAnswerEvent(ev && ev.detail); });
  } catch (e) {}

  function startCallbackQuery(btn, roomId, msgId, row, col) {
    if (!btn || btn.dataset.busy === '1') return;
    if (!roomId || !msgId) { toastMsg('این دکمه دیگر فعال نیست'); return; }
    setBtnBusy(btn, true);
    postJson('/api/bot-callback/tap', { roomId: roomId, msgId: msgId, row: row, col: col })
      .then(function (d) {
        var qid = d && d.queryId ? String(d.queryId) : '';
        if (!qid) throw new Error('پاسخ نامعتبر از سرور');
        if (earlyCallbackAnswers[qid]) {
          var early = earlyCallbackAnswers[qid];
          delete earlyCallbackAnswers[qid];
          finishCallbackAnswer(qid, btn, early);
          return;
        }
        pendingCallbacks[qid] = { btn: btn, timer: null, startedAt: Date.now() };
        pollCallbackAnswer(qid, btn, Date.now());
      })
      .catch(function (err) {
        setBtnBusy(btn, false);
        toastMsg((err && err.message) || 'ارسال کال‌بک ناموفق بود');
      });
  }

  /* ── copy_text ── */
  function legacyCopyText(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }
  function copyTextForButton(text, btn) {
    function done() {
      toastMsg('متن کپی شد');
      if (!btn) return;
      btn.classList.add('is-copied');
      var okMark = btn.querySelector('.vx-ikb-ok');
      if (okMark) okMark.hidden = false;
      setTimeout(function () {
        btn.classList.remove('is-copied');
        if (okMark) okMark.hidden = true;
      }, 1500);
    }
    function fail() { toastMsg('کپی ناموفق بود — مرورگر اجازهٔ دسترسی به کلیپ‌بورد نداد'); }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(function () { if (legacyCopyText(text)) done(); else fail(); });
      } else if (legacyCopyText(text)) done(); else fail();
    } catch (e) { if (legacyCopyText(text)) done(); else fail(); }
  }

  /* ── switch_inline_query*: prefill the composer (full inline mode = phase 3) ── */
  function prefillInlineQuery(botUsername, query) {
    var input = document.getElementById('composer-input');
    if (!input) { toastMsg('کادر پیام در دسترس نیست'); return; }
    var q = query === undefined || query === null ? '' : String(query);
    var text = '@' + String(botUsername || '').replace(/^@/, '') + (q ? ' ' + q : ' ');
    input.value = text;
    try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
    try { input.focus(); input.setSelectionRange(text.length, text.length); } catch (e) {}
    toastMsg('در حالت اینلاین، نام ربات و عبارت را بفرست');
  }

  /* ── Inline keyboard renderer ── */
  function renderInlineKeyboard(m) {
    if (!m || !m.replyMarkup || typeof m.replyMarkup !== 'object') return null;
    var rows = Array.isArray(m.replyMarkup.inline_keyboard) ? m.replyMarkup.inline_keyboard : [];
    if (!rows.length) return null;
    var roomId = m.roomId || (st() && st().room) || '';
    var msgId = m.id || '';
    var fromBot = m.from || '';
    var kb = el('div', 'vx-ikb');
    kb.setAttribute('role', 'group');
    kb.setAttribute('aria-label', 'دکمه‌های شیشه‌ای پیام');
    kb.dataset.msgId = msgId;
    var total = 0;
    rows.forEach(function (row, r) {
      if (!Array.isArray(row) || !row.length) return;
      var rowEl = el('div', 'vx-ikb-row');
      var rowCount = 0;
      row.forEach(function (b, c) {
        if (!b || typeof b !== 'object') return;
        var kind = kindOfButton(b);
        if (!kind) return;
        var label = String(b.text === undefined || b.text === null ? '' : b.text);
        var btn = el('button', 'vx-ikb-btn');
        btn.type = 'button';
        btn.dataset.kind = kind;
        btn.dataset.row = String(r);
        btn.dataset.col = String(c);
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.appendChild(el('span', 'vx-ikb-txt', label));

        var icon = iconNameForButton(b, kind);
        if (icon) {
          var ico = el('span', 'vx-ikb-ico');
          ico.setAttribute('aria-hidden', 'true');
          var iEl = document.createElement('i');
          iEl.className = 'icon';
          iEl.setAttribute('data-lucide', icon);
          ico.appendChild(iEl);
          btn.appendChild(ico);
        }
        if (kind === 'copy_text') {
          var okMark = el('span', 'vx-ikb-ok', '✓');
          okMark.hidden = true;
          okMark.setAttribute('aria-hidden', 'true');
          btn.appendChild(okMark);
        }

        if (kind === 'callback') {
          var spin = el('span', 'vx-ikb-spin');
          spin.hidden = true;
          spin.setAttribute('aria-hidden', 'true');
          btn.appendChild(spin);
          btn.addEventListener('click', function () { startCallbackQuery(btn, roomId, msgId, r, c); });
        } else if (kind === 'url') {
          btn.addEventListener('click', function () { openExternalLink(b.url, false); });
        } else if (kind === 'login_url') {
          btn.addEventListener('click', function () { openExternalLink(b.login_url && b.login_url.url, true); });
        } else if (kind === 'web_app') {
          var app = String(b.web_app && b.web_app.app || '').toLowerCase();
          btn.addEventListener('click', function () {
            if (!MINI_APPS[app]) { toastMsg('این مینی‌اپ در دسترس نیست'); return; }
            openMiniApp(app, { msgId: msgId, roomId: roomId, from: fromBot, card: {} });
          });
        } else if (kind === 'copy_text') {
          btn.addEventListener('click', function () { copyTextForButton(String(b.copy_text && b.copy_text.text || ''), btn); });
        } else if (kind === 'switch_inline_query') {
          btn.addEventListener('click', function () { prefillInlineQuery(fromBot, b.switch_inline_query); });
        } else if (kind === 'switch_inline_query_current_chat') {
          btn.addEventListener('click', function () { prefillInlineQuery(fromBot, b.switch_inline_query_current_chat); });
        }
        rowEl.appendChild(btn);
        rowCount++;
        total++;
      });
      if (rowCount) kb.appendChild(rowEl);
    });
    if (!total) return null;
    if (typeof applyIcons === 'function') { try { applyIcons(kb); } catch (e) {} }
    return kb;
  }

  /* ── Live edit / markup update from server (message-updated botEdit) ── */
  function applyInlineBotUpdate(msgId, roomId, patch) {
    if (!msgId || !patch || typeof patch !== 'object') return false;
    var s = st();
    var msg = null;
    try {
      var room = s && s.rooms && s.rooms[roomId];
      if (room && Array.isArray(room.messages)) {
        msg = room.messages.find(function (x) { return x && x.id === msgId; }) || null;
      }
    } catch (e) {}
    var wraps = document.querySelectorAll('#messages .msg');
    var wrap = null;
    for (var i = 0; i < wraps.length; i++) {
      if (wraps[i].dataset && wraps[i].dataset.id === msgId) { wrap = wraps[i]; break; }
    }
    if (!wrap) return false;
    var bubble = wrap.querySelector(':scope > .bubble');
    if (!bubble) return false;
    var changed = false;

    /* Text content is rendered by app.js updateMessage (formatText), never
       here: bot-cards.js must not use innerHTML. We only flag the change. */
    if (typeof patch.content === 'string') {
      bubble.classList.remove('vx-msg-updated');
      if (!prefersReducedMotion()) {
        try { void bubble.offsetWidth; } catch (e) {}
        bubble.classList.add('vx-msg-updated');
        setTimeout(function () { bubble.classList.remove('vx-msg-updated'); }, 380);
      }
      changed = true;
    }

    if (patch.replyMarkup !== undefined) {
      if (msg) {
        if (patch.replyMarkup) msg.replyMarkup = patch.replyMarkup;
        else delete msg.replyMarkup;
      }
      var oldKb = wrap.querySelector(':scope > .vx-ikb');
      if (oldKb) oldKb.remove();
      if (patch.replyMarkup) {
        var fresh = renderInlineKeyboard({ id: msgId, roomId: roomId, from: msg ? msg.from : '', replyMarkup: patch.replyMarkup });
        if (fresh) {
          if (!prefersReducedMotion()) fresh.classList.add('vx-ikb-enter');
          bubble.after(fresh);
          if (!prefersReducedMotion()) setTimeout(function () { fresh.classList.remove('vx-ikb-enter'); }, 320);
        }
      }
      changed = true;
    }
    return changed;
  }

  window.VXBotCards = {
    render: render,
    applyCardUpdate: applyCardUpdate,
    renderCreatorPage: renderCreatorPage,
    openMiniApp: openMiniApp,
    closeMiniApp: closeMiniApp,
    sanitizeClientData: sanitizeClientData,
    showKeyModal: showKeyModal,
    renderInlineKeyboard: renderInlineKeyboard,
    applyInlineBotUpdate: applyInlineBotUpdate,
    openExternalLink: openExternalLink,
    showDialog: showDialog,
    _meta: {
      MINI_APPS: Object.keys(MINI_APPS),
      ALLOWED_MESSAGES: ALLOWED_MESSAGES.slice(),
      IFRAME_SANDBOX: IFRAME_SANDBOX
    }
  };
})();
