/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — Docs (Stage 1): Markdown editor, reader and chat doc cards.

   Loaded as a classic script after app.js so it shares the app's top-level
   helpers (state, api, toast, ic, luc, applyIcons, vxMenu, allRoomIds,
   roomTitle, roomCanPost, vxOverlayOpen/Close, switchNav, fmt). The editor and
   reader are body-level full-screen overlays registered in VX_FULL_OVERLAYS
   so the back button/gesture closes them. Every network body is sanitized
   twice: marked escapes raw HTML, DOMPurify strips anything else, then the
   DOM is post-processed (links, images, tables, checkboxes, dir=auto).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const D = {};
  const FA = '۰۱۲۳۴۵۶۷۸۹';
  const toFa = (n) => String(n == null ? '' : n).replace(/[0-9]/g, (d) => FA[+d]);
  const escH = (s) => (window.VXSanitize
    ? VXSanitize.escText(s)
    : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const icn = (n) => (typeof ic === 'function' ? ic(n) : '');
  const iconNode = (n) => {
    try {
      const tpl = document.createElement('template');
      tpl.innerHTML = icn(n);
      return tpl.content.firstElementChild || document.createElement('span');
    } catch (e) { return document.createElement('span'); }
  };
  const paintIcons = (scope) => { try { if (typeof applyIcons === 'function') applyIcons(scope || document); else if (typeof luc === 'function') luc(); } catch (e) {} };
  const say = (m) => { try { if (typeof toast === 'function') toast(m); } catch (e) {} };
  /* `state` lives as a top-level const in app.js (not on window); resolve it by name first. */
  const appState = () => { try { return (typeof state !== 'undefined' && state) ? state : (window.state || null); } catch (e) { return window.state || null; } };
  const username = () => { const s = appState(); return (s && s.me && s.me.username) || 'anon'; };
  const isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  const fmtWhen = (ts) => { try { if (typeof fmt === 'function') return fmt(ts); } catch (e) {} try { return new Date(ts).toLocaleString('fa-IR'); } catch (e2) { return ''; } };

  /* ── tiny storage helpers ─────────────────────────────────────────────── */
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  const lsDel = (k) => { try { localStorage.removeItem(k); } catch (e) {} };

  const draftKey = (id) => (id ? 'vx_doc_draft_' + username() + '_' + id : 'vx_doc_draft_new_' + username());
  const cacheKey = () => 'vx_docs_cache_' + username();
  function readDraft(id) {
    const raw = lsGet(draftKey(id));
    if (!raw) return null;
    try {
      const d = JSON.parse(raw);
      if (d && typeof d.markdown === 'string') return d;
    } catch (e) {}
    return null;
  }
  function writeDraft(id, title, markdown) {
    lsSet(draftKey(id), JSON.stringify({ title: title || '', markdown: markdown || '', updatedAt: Date.now() }));
  }
  function clearDraft(id) { lsDel(draftKey(id)); }
  function collectDrafts() {
    const u = username();
    const newKey = 'vx_doc_draft_new_' + u;
    const idPrefix = 'vx_doc_draft_' + u + '_';
    const out = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k !== newKey && k.indexOf(idPrefix) !== 0) continue;
        const raw = lsGet(k);
        if (!raw) continue;
        try {
          const d = JSON.parse(raw);
          if (!d || typeof d.markdown !== 'string') continue;
          const id = k === newKey ? null : k.slice(idPrefix.length);
          if (id && !/^[\w-]{1,80}$/.test(id)) continue;
          out.push({ key: k, id: id, title: d.title || '', markdown: d.markdown, updatedAt: d.updatedAt || 0 });
        } catch (e) {}
      }
    } catch (e) {}
    out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out;
  }
  function readDocCache() {
    try {
      const arr = JSON.parse(lsGet(cacheKey()) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function writeDocCache(arr) {
    try { lsSet(cacheKey(), JSON.stringify((arr || []).slice(0, 200))); } catch (e) {}
  }
  function updateDocCache(doc) {
    if (!doc || !doc.id) return;
    const arr = readDocCache();
    const row = { id: doc.id, owner: doc.owner, title: doc.title || 'بدون عنوان', summary: doc.summary || '', createdAt: doc.createdAt || 0, updatedAt: doc.updatedAt || 0 };
    const i = arr.findIndex((x) => x && x.id === doc.id);
    if (i >= 0) arr[i] = row; else arr.unshift(row);
    writeDocCache(arr);
  }

  /* ── safe markdown rendering ──────────────────────────────────────────── */
  const ALLOWED_TAGS = ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input', 'span', 'div'];
  const ALLOWED_ATTR = ['href', 'title', 'src', 'alt', 'class', 'type', 'checked', 'disabled', 'dir', 'colspan', 'rowspan', 'start'];
  function renderMarkdown(md) {
    const src = String(md == null ? '' : md);
    if (!src.trim()) return '';
    const M = window.marked;
    const P = window.DOMPurify;
    if (!M || !P) return '<p dir="auto">' + escH(src).replace(/\n/g, '<br>') + '</p>';
    let raw = '';
    try {
      let opts = { gfm: true, breaks: true };
      if (typeof M.Renderer === 'function') {
        const r = new M.Renderer();
        /* Raw HTML in markdown is escaped, never executed. */
        r.html = function (token) {
          const s = String((token && (token.text || token.raw)) || token || '');
          return escH(s);
        };
        opts.renderer = r;
      }
      raw = M.parse(src, opts);
    } catch (e) {
      return '<p dir="auto">' + escH(src).replace(/\n/g, '<br>') + '</p>';
    }
    let clean = '';
    try {
      clean = P.sanitize(String(raw == null ? '' : raw), {
        ALLOWED_TAGS: ALLOWED_TAGS,
        ALLOWED_ATTR: ALLOWED_ATTR,
        ALLOW_DATA_ATTR: false,
      });
    } catch (e) {
      return '<p dir="auto">' + escH(src).replace(/\n/g, '<br>') + '</p>';
    }
    const box = document.createElement('div');
    box.innerHTML = clean;
    /* Defense in depth: strip anything executable even if the sanitizer missed it. */
    box.querySelectorAll('script,iframe,object,embed,form,style,link,meta,base,svg,math,template').forEach((n) => n.remove());
    box.querySelectorAll('a').forEach((a) => {
      const href = String(a.getAttribute('href') || '').trim();
      if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer nofollow');
      } else if (!href || /^javascript:/i.test(href) || /^data:/i.test(href) || /^vbscript:/i.test(href)) {
        a.removeAttribute('href');
      }
    });
    box.querySelectorAll('img').forEach((img) => {
      const s = String(img.getAttribute('src') || '').trim();
      if (!/^(https:\/\/|\/uploads\/|data:image\/)/i.test(s)) { img.remove(); return; }
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
    });
    box.querySelectorAll('input').forEach((inp) => {
      if (String(inp.getAttribute('type') || '').toLowerCase() !== 'checkbox') { inp.remove(); return; }
      inp.setAttribute('disabled', '');
    });
    /* dir=auto belongs on the innermost block only: an element whose children
       already carry dir is skipped by the bidi algorithm and would fall back to
       LTR (e.g. a Persian <li><p>…</p></li> or <blockquote><p>…</p></blockquote>). */
    box.querySelectorAll('p,h1,h2,h3,h4,h5,h6,td,th').forEach((el) => {
      if (el.closest('pre')) return;
      if (!el.getAttribute('dir')) el.setAttribute('dir', 'auto');
    });
    box.querySelectorAll('li,blockquote').forEach((el) => {
      if (el.closest('pre')) return;
      if (el.querySelector('p,ul,ol,blockquote,pre,table,h1,h2,h3,h4,h5,h6')) return;
      if (!el.getAttribute('dir')) el.setAttribute('dir', 'auto');
    });
    box.querySelectorAll('ul,ol').forEach((list) => {
      let hasTask = false;
      for (const li of Array.from(list.children)) {
        if (li.tagName !== 'LI') continue;
        const first = li.firstElementChild;
        const probe = (first && first.tagName === 'P') ? first : li;
        if (probe.querySelector('input[type="checkbox"]')) { li.classList.add('task-list-item'); hasTask = true; }
      }
      if (hasTask) list.classList.add('task-list');
    });
    box.querySelectorAll('pre').forEach((pre) => {
      pre.setAttribute('dir', 'ltr');
      const c = pre.querySelector('code');
      if (c) c.setAttribute('dir', 'ltr');
    });
    box.querySelectorAll('table').forEach((tbl) => {
      if (tbl.parentElement && tbl.parentElement.classList.contains('vx-md-table')) return;
      const w = document.createElement('div');
      w.className = 'vx-md-table';
      w.setAttribute('dir', 'ltr');
      if (tbl.parentNode) { tbl.parentNode.insertBefore(w, tbl); w.appendChild(tbl); }
    });
    return box.innerHTML;
  }

  /* ── clipboard / download / confirm helpers ───────────────────────────── */
  function copyToClipboard(text) {
    const s = String(text == null ? '' : text);
    return new Promise((resolve) => {
      const legacy = () => {
        try {
          const ta = document.createElement('textarea');
          ta.value = s;
          ta.setAttribute('readonly', '');
          ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand('copy');
          ta.remove();
          resolve(!!ok);
        } catch (e) { resolve(false); }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(s).then(() => resolve(true)).catch(legacy);
      } else legacy();
    });
  }
  function downloadFile(name, content, mime) {
    const safeName = (String(name || 'document.md').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80)) || 'document.md';
    try {
      const blob = new Blob([String(content == null ? '' : content)], { type: mime || 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 4000);
    } catch (e) {}
  }
  function confirmDialog(opts) {
    if (window.VXComponents && typeof VXComponents.confirmModal === 'function') {
      try { return VXComponents.confirmModal(opts); } catch (e) {}
    }
    try { return Promise.resolve(window.confirm((opts && opts.title ? opts.title + '\n' : '') + (opts && opts.text ? opts.text.replace(/<[^>]*>/g, '') : ''))); } catch (e) { return Promise.resolve(false); }
  }
  function focusables(root) {
    const sel = 'button:not([disabled]):not([hidden]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
    return Array.from(root.querySelectorAll(sel)).filter((el) => {
      if (el.hidden) return false;
      if (el.closest('[hidden]')) return false;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      return true;
    });
  }
  function trapTab(e, root) {
    if (e.key !== 'Tab') return;
    const list = focusables(root);
    if (!list.length) { e.preventDefault(); return; }
    const first = list[0], last = list[list.length - 1];
    const active = document.activeElement;
    if (!root.contains(active)) { e.preventDefault(); first.focus(); return; }
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }

  /* ── overlay bookkeeping ──────────────────────────────────────────────── */
  let activeOverlay = null;
  function closeActiveOverlay() {
    if (activeOverlay && typeof activeOverlay.close === 'function') {
      try { activeOverlay.close(); } catch (e) {}
    }
    activeOverlay = null;
  }
  function mountOverlay(el, closeFn, focusTarget) {
    el._vxClose = closeFn;
    document.body.appendChild(el);
    activeOverlay = { el: el, close: closeFn };
    try { if (typeof vxOverlayOpen === 'function') vxOverlayOpen(); } catch (e) {}
    if (focusTarget) setTimeout(() => { try { if (focusTarget.focus) focusTarget.focus(); } catch (e) {} }, 40);
  }
  function refreshDocsListIfVisible() {
    try {
      const pg = document.querySelector('.docs-page');
      if (pg && pg.isConnected && pg.parentNode) D.renderList(pg.parentNode);
    } catch (e) {}
  }

  /* ── chat doc card ────────────────────────────────────────────────────── */
  D.card = function (m) {
    const doc = (m && m.doc) || {};
    const title = doc.title || (m && m.content) || 'سند';
    const summary = doc.summary || '';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'doc-card';
    btn.setAttribute('aria-label', 'باز کردن سند: ' + title);
    if (summary) btn.title = summary;
    btn.innerHTML = '<span class="doc-card-ic" aria-hidden="true">' + icn('file-text') + '</span>'
      + '<span class="doc-card-main">'
      + '<span class="doc-card-title" dir="auto"></span>'
      + '<span class="doc-card-sub" dir="auto"></span>'
      + '</span>'
      + '<span class="doc-card-cta" aria-hidden="true">' + icn('chevron-left') + '</span>';
    btn.querySelector('.doc-card-title').textContent = title;
    const sub = btn.querySelector('.doc-card-sub');
    sub.textContent = summary ? ('سند · ' + summary) : 'سند مارک‌داون';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (doc.id) D.openReader(doc.id);
      else say('سند در دسترس نیست');
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); btn.click(); }
    });
    paintIcons(btn);
    return btn;
  };

  /* ── send picker ──────────────────────────────────────────────────────── */
  function sendDocToRoom(docId, title, rid) {
    if (!docId || !rid) return Promise.resolve(false);
    const st = appState();
    if (!st || !st.ws || st.ws.readyState !== 1) { say('اتصال برقرار نیست — بعداً تلاش کنید'); return Promise.resolve(false); }
    let canPost = true;
    try { canPost = typeof roomCanPost === 'function' ? roomCanPost(rid) : true; } catch (e) {}
    if (!canPost) { say('در این کانال فقط مدیران می‌توانند پیام بفرستند'); return Promise.resolve(false); }
    const payload = {
      type: 'message',
      roomId: rid,
      kind: 'doc',
      doc: { id: docId },
      content: title || 'سند',
      clientId: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    };
    try {
      state.ws.send(JSON.stringify(payload));
      let rn = rid;
      try { rn = (typeof roomTitle === 'function' && roomTitle(rid)) || rid; } catch (e) {}
      say('سند به «' + rn + '» ارسال شد');
      return Promise.resolve(true);
    } catch (e) {
      say('ارسال ناموفق بود');
      return Promise.resolve(false);
    }
  }

  function openSendPicker(docId, title, host) {
    const scrim = document.createElement('div');
    scrim.className = 'vx-docs-picker-scrim';
    scrim.setAttribute('role', 'dialog');
    scrim.setAttribute('aria-modal', 'true');
    scrim.setAttribute('aria-label', 'ارسال سند به گفتگو');
    let rooms = [];
    try { rooms = (typeof allRoomIds === 'function' ? allRoomIds() : []).slice(0, 120); } catch (e) { rooms = []; }
    rooms.sort((a, b) => {
      const ra = a === state.room ? 0 : 1, rb = b === state.room ? 0 : 1;
      if (ra !== rb) return ra - rb;
      const ga = a.indexOf('group:') === 0 ? 0 : 1, gb = b.indexOf('group:') === 0 ? 0 : 1;
      return ga - gb;
    });
    const panel = document.createElement('div');
    panel.className = 'vx-docs-picker vx-docs-glass';
    const head = document.createElement('div');
    head.className = 'vx-docs-picker-head';
    head.innerHTML = '<h3 class="vx-docs-picker-title">ارسال سند به گفتگو</h3>'
      + '<button type="button" class="vx-docs-picker-x" aria-label="بستن" title="بستن">' + icn('x') + '</button>';
    const list = document.createElement('div');
    list.className = 'vx-docs-picker-list';
    if (!rooms.length) {
      list.innerHTML = '<div class="vx-docs-picker-empty">گفتگویی برای ارسال پیدا نشد</div>';
    }
    rooms.forEach((rid) => {
      let canPost = true;
      try { canPost = typeof roomCanPost === 'function' ? roomCanPost(rid) : true; } catch (e) {}
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'vx-docs-picker-row';
      const isGroup = rid.indexOf('group:') === 0;
      b.innerHTML = '<span class="vx-docs-picker-ic" aria-hidden="true">' + icn(isGroup ? 'users' : 'message-circle') + '</span>'
        + '<span class="vx-docs-picker-name" dir="auto"></span>'
        + (canPost ? '' : '<span class="vx-docs-picker-hint">فقط مدیران</span>');
      let rn = rid;
      try { rn = (typeof roomTitle === 'function' && roomTitle(rid)) || rid; } catch (e) {}
      b.querySelector('.vx-docs-picker-name').textContent = rn;
      if (!canPost) { b.disabled = true; b.title = 'در این کانال فقط مدیران می‌توانند پیام بفرستند'; }
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        b.disabled = true;
        const ok = await sendDocToRoom(docId, title, rid);
        if (ok) close();
        else b.disabled = false;
      });
      list.appendChild(b);
    });
    panel.appendChild(head);
    panel.appendChild(list);
    scrim.appendChild(panel);
    let closed = false;
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') trapTab(e, panel);
    };
    const close = () => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      scrim.remove();
      if (host && host.picker === pickerObj) host.picker = null;
    };
    const pickerObj = { close: close, el: scrim };
    head.querySelector('.vx-docs-picker-x').onclick = close;
    scrim.addEventListener('click', (e) => { if (e.target === scrim) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(scrim);
    paintIcons(scrim);
    const first = list.querySelector('.vx-docs-picker-row:not([disabled])');
    if (first) setTimeout(() => { try { if (!closed) first.focus(); } catch (e) {} }, 30);
    return pickerObj;
  }

  /* ── docs list page ───────────────────────────────────────────────────── */
  function docRow(doc) {
    const row = document.createElement('div');
    row.className = 'docs-row';
    row.dataset.id = doc.id;
    row.innerHTML = '<button type="button" class="docs-row-main">'
      + '<span class="docs-row-ic" aria-hidden="true">' + icn('file-text') + '</span>'
      + '<span class="docs-row-txt">'
      + '<span class="docs-row-title" dir="auto"></span>'
      + '<span class="docs-row-sum" dir="auto"></span>'
      + '<span class="docs-row-meta"></span>'
      + '</span>'
      + '</button>'
      + '<button type="button" class="docs-row-more" aria-label="گزینه‌های سند" title="گزینه‌ها">' + icn('more-horizontal') + '</button>';
    row.querySelector('.docs-row-title').textContent = doc.title || 'بدون عنوان';
    const sumEl = row.querySelector('.docs-row-sum');
    if (doc.summary) sumEl.textContent = doc.summary; else sumEl.remove();
    const metaBits = [];
    if (doc.sharedWithMe) metaBits.push('مشترک با من');
    if (doc.updatedAt) metaBits.push('به‌روزرسانی ' + fmtWhen(doc.updatedAt));
    row.querySelector('.docs-row-meta').textContent = metaBits.join(' · ');
    row.querySelector('.docs-row-main').onclick = () => D.openEditor(doc.id);
    const more = row.querySelector('.docs-row-more');
    more.onclick = (e) => {
      e.stopPropagation();
      const items = [
        { id: 'read', icon: 'eye', label: 'خواندن', onSelect: () => D.openReader(doc.id) },
        { id: 'edit', icon: 'edit-3', label: 'ویرایش', onSelect: () => D.openEditor(doc.id) },
        { id: 'send', icon: 'send', label: 'ارسال به چت', onSelect: () => openSendPicker(doc.id, doc.title, null) },
        {
          id: 'copy', icon: 'copy', label: 'کپی متن',
          onSelect: async () => {
            try {
              const r = await api('/api/docs/' + encodeURIComponent(doc.id));
              const d = await r.json().catch(() => ({}));
              if (!r.ok || !d.doc) throw new Error((d && d.error) || 'سند در دسترس نیست');
              const ok = await copyToClipboard(d.doc.markdown || '');
              say(ok ? 'متن سند کپی شد' : 'کپی ممکن نشد');
            } catch (err) { say((err && err.message) || 'کپی ممکن نشد'); }
          },
        },
      ];
      if (doc.isOwner !== false) {
        items.push({ id: 'delete', icon: 'trash-2', label: 'حذف', danger: true, separatorBefore: true, onSelect: () => deleteDoc(doc, row) });
      }
      if (typeof vxMenu === 'function') vxMenu(more, items, 'عملیات سند');
    };
    return row;
  }

  async function deleteDoc(doc, row) {
    const title = escH(doc.title || 'بدون عنوان');
    const ok = await confirmDialog({
      title: 'حذف سند؟',
      text: 'سند «' + title + '» برای همیشه حذف می‌شود. این کار قابل بازگشت نیست.',
      ok: 'حذف',
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api('/api/docs/' + encodeURIComponent(doc.id), { method: 'DELETE' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) throw new Error((d && d.error) || 'حذف ناموفق بود');
      clearDraft(doc.id);
      const arr = readDocCache().filter((x) => x && x.id !== doc.id);
      writeDocCache(arr);
      if (row && row.parentNode) row.remove();
      say('سند حذف شد');
      refreshDocsListIfVisible();
    } catch (e) {
      say((e && e.message) || 'حذف ناموفق بود');
    }
  }

  D.renderList = function (wrap) {
    if (!wrap) return;
    wrap.innerHTML = '<div class="docs-page">'
      + '<div class="docs-bar">'
      + '<button type="button" class="docs-new-btn" data-act="new">' + icn('file-plus') + '<span>سند جدید</span></button>'
      + '<label class="docs-search"><span class="docs-search-ic" aria-hidden="true">' + icn('search') + '</span>'
      + '<input type="search" class="docs-search-in" placeholder="جستجو در نوشته‌ها…" aria-label="جستجو در نوشته‌ها" autocomplete="off" /></label>'
      + '</div>'
      + '<div class="docs-offline" hidden role="status">' + icn('wifi-off') + '<span>آفلاین هستید — اسناد ذخیره‌شده در این دستگاه نمایش داده می‌شود.</span></div>'
      + '<div class="docs-drafts" hidden></div>'
      + '<div class="docs-list" aria-live="polite"></div>'
      + '</div>';
    const page = wrap.querySelector('.docs-page');
    const listEl = page.querySelector('.docs-list');
    const draftsEl = page.querySelector('.docs-drafts');
    const offlineEl = page.querySelector('.docs-offline');
    const searchIn = page.querySelector('.docs-search-in');
    paintIcons(page);
    page.querySelector('[data-act="new"]').onclick = () => D.openEditor(null);

    let allDocs = [];
    let query = '';

    const renderDrafts = () => {
      const drafts = collectDrafts();
      if (!drafts.length) { draftsEl.hidden = true; draftsEl.innerHTML = ''; return; }
      draftsEl.hidden = false;
      draftsEl.innerHTML = '<div class="docs-sec-title">پیش‌نویس‌های محلی</div><div class="docs-list"></div>';
      const inner = draftsEl.querySelector('.docs-list');
      drafts.forEach((d) => {
        const row = document.createElement('div');
        row.className = 'docs-row is-draft';
        row.innerHTML = '<button type="button" class="docs-row-main">'
          + '<span class="docs-row-ic" aria-hidden="true">' + icn('edit-3') + '</span>'
          + '<span class="docs-row-txt"><span class="docs-row-title" dir="auto"></span><span class="docs-row-sum">ذخیره‌نشده · پیش‌نویس محلی</span></span>'
          + '</button>'
          + '<button type="button" class="docs-row-more" aria-label="حذف پیش‌نویس" title="حذف پیش‌نویس">' + icn('trash-2') + '</button>';
        row.querySelector('.docs-row-title').textContent = d.title || (d.id ? 'سند بدون عنوان' : 'سند جدید');
        row.querySelector('.docs-row-main').onclick = () => D.openEditor(d.id || null);
        row.querySelector('.docs-row-more').onclick = () => {
          clearDraft(d.id || null);
          renderDrafts();
          say('پیش‌نویس محلی حذف شد');
        };
        inner.appendChild(row);
      });
      paintIcons(inner);
    };

    const showSkeleton = () => {
      listEl.innerHTML = '';
      for (let i = 0; i < 3; i++) {
        const sk = document.createElement('div');
        sk.className = 'docs-row docs-skel';
        sk.innerHTML = '<div class="skeleton docs-sk-ic"></div>'
          + '<div class="docs-sk-txt"><div class="skeleton docs-sk-line w40"></div><div class="skeleton docs-sk-line"></div><div class="skeleton docs-sk-line w60"></div></div>';
        listEl.appendChild(sk);
      }
    };

    const showError = (title, sub, retry) => {
      listEl.innerHTML = '';
      const st = document.createElement('div');
      st.className = 'docs-state';
      st.innerHTML = '<span class="docs-state-ic" aria-hidden="true">' + icn('alert-triangle') + '</span>'
        + '<div class="docs-state-t"></div><div class="docs-state-s"></div>'
        + '<button type="button" class="docs-retry-btn">' + icn('refresh-cw') + '<span>تلاش دوباره</span></button>';
      st.querySelector('.docs-state-t').textContent = title || 'بارگذاری اسناد ناموفق بود';
      st.querySelector('.docs-state-s').textContent = sub || '';
      st.querySelector('.docs-retry-btn').onclick = () => { if (retry) retry(); };
      listEl.appendChild(st);
      paintIcons(st);
    };

    const draw = () => {
      const q = query.trim().toLowerCase();
      const docs = allDocs.filter((d) => !q || String(d.title || '').toLowerCase().indexOf(q) !== -1 || String(d.summary || '').toLowerCase().indexOf(q) !== -1);
      listEl.innerHTML = '';
      if (!allDocs.length) {
        const st = document.createElement('div');
        st.className = 'docs-state';
        st.innerHTML = '<span class="docs-state-ic" aria-hidden="true">' + icn('file-text') + '</span>'
          + '<div class="docs-state-t">هنوز سندی ننوشته‌اید</div>'
          + '<div class="docs-state-s">یادداشت، مستند یا مقالهٔ مارک‌داون بنویسید و مستقیم به گفتگو بفرستید.</div>'
          + '<button type="button" class="docs-retry-btn" data-act="first">' + icn('file-plus') + '<span>نوشتن اولین سند</span></button>';
        listEl.appendChild(st);
        paintIcons(st);
        const b = st.querySelector('[data-act="first"]');
        if (b) b.onclick = () => D.openEditor(null);
        return;
      }
      if (!docs.length) {
        const empty = document.createElement('div');
        empty.className = 'docs-empty-search';
        empty.innerHTML = icn('search') + '<span></span>';
        empty.querySelector('span').textContent = 'نتیجه‌ای برای «' + query.trim() + '» پیدا نشد';
        listEl.appendChild(empty);
        paintIcons(empty);
        return;
      }
      docs.forEach((d) => listEl.appendChild(docRow(d)));
      paintIcons(listEl);
    };

    const load = async () => {
      const cached = readDocCache();
      offlineEl.hidden = isOnline();
      if (cached.length) { allDocs = cached; draw(); }
      else if (!listEl.querySelector('.docs-row')) showSkeleton();
      if (!isOnline() && cached.length) return;
      try {
        const r = await api('/api/docs');
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d && d.error) || 'بارگذاری ناموفق بود');
        allDocs = Array.isArray(d.docs) ? d.docs : [];
        writeDocCache(allDocs);
        offlineEl.hidden = true;
        draw();
      } catch (e) {
        if (cached.length) { offlineEl.hidden = false; return; }
        if (!isOnline()) {
          offlineEl.hidden = false;
          showError('اتصال برقرار نیست', 'برای دیدن اسناد به اینترنت وصل شوید.', load);
        } else {
          showError('بارگذاری اسناد ناموفق بود', (e && e.message) || 'خطای شبکه — دوباره تلاش کنید.', load);
        }
      }
    };

    searchIn.addEventListener('input', () => { query = searchIn.value || ''; draw(); });
    const onOnline = () => {
      if (!page.isConnected) { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); return; }
      offlineEl.hidden = true;
      load();
    };
    const onOffline = () => {
      if (!page.isConnected) { window.removeEventListener('offline', onOffline); return; }
      offlineEl.hidden = false;
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    renderDrafts();
    load();
  };

  /* ── editor overlay ───────────────────────────────────────────────────── */
  D.openEditor = async function (id) {
    if (!appState() || !appState().me) { say('ابتدا وارد شوید'); return; }
    closeActiveOverlay();
    const editingId = id || null;
    const el = document.createElement('div');
    el.className = 'vx-docs-overlay vx-docs-editor';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', editingId ? 'ویرایش سند' : 'سند جدید');
    el.innerHTML = '<header class="vx-docs-top">'
      + '<button type="button" class="vx-docs-circle vx-docs-glass" data-act="back" aria-label="بازگشت" title="بازگشت">' + icn('chevron-right') + '</button>'
      + '<div class="vx-docs-title-pill vx-docs-glass">'
      + '<input type="text" class="vx-docs-title-input" maxlength="120" placeholder="عنوان سند…" aria-label="عنوان سند" autocomplete="off" spellcheck="false" />'
      + '</div>'
      + '<div class="vx-docs-trailing">'
      + '<button type="button" class="vx-docs-circle vx-docs-glass" data-act="share" aria-label="همکاران سند" title="همکاران سند" hidden>' + icn('user-plus') + '</button>'
      + '<button type="button" class="vx-docs-circle vx-docs-glass" data-act="send" aria-label="ارسال به چت" title="ارسال به چت">' + icn('send') + '</button>'
      + '</div>'
      + '</header>'
      + '<div class="vx-docs-metabar">'
      + '<div class="vx-docs-modes" role="group" aria-label="حالت نمایش">'
      + '<button type="button" class="vx-docs-mode" data-mode="write" aria-pressed="false">' + icn('edit-3') + '<span>نوشتن</span></button>'
      + '<button type="button" class="vx-docs-mode" data-mode="preview" aria-pressed="false">' + icn('eye') + '<span>پیش‌نمایش</span></button>'
      + '<button type="button" class="vx-docs-mode" data-mode="split" aria-pressed="false">' + icn('layout') + '<span>دو ستونه</span></button>'
      + '</div>'
      + '<span class="vx-docs-save-status" role="status" aria-live="polite">آماده</span>'
      + '</div>'
      + '<div class="vx-docs-livebar" role="status" aria-live="polite" hidden></div>'
      + '<div class="vx-docs-draftbar" hidden role="status"></div>'
      + '<div class="vx-docs-toolbar vx-docs-glass" role="toolbar" aria-label="ابزارهای قالب‌بندی">'
      + '<button type="button" class="dt-btn" data-cmd="h2" aria-label="عنوان" title="عنوان"><span class="dt-glyph" aria-hidden="true">H</span></button>'
      + '<button type="button" class="dt-btn" data-cmd="bold" aria-label="پررنگ (Ctrl+B)" title="پررنگ (Ctrl+B)"><span class="dt-glyph" aria-hidden="true">B</span></button>'
      + '<button type="button" class="dt-btn" data-cmd="italic" aria-label="کج (Ctrl+I)" title="کج (Ctrl+I)"><span class="dt-glyph dt-italic" aria-hidden="true">I</span></button>'
      + '<span class="dt-sep" aria-hidden="true"></span>'
      + '<button type="button" class="dt-btn" data-cmd="list" aria-label="لیست" title="لیست">' + icn('list') + '</button>'
      + '<button type="button" class="dt-btn" data-cmd="checklist" aria-label="چک‌لیست" title="چک‌لیست">' + icn('check-square') + '</button>'
      + '<button type="button" class="dt-btn" data-cmd="quote" aria-label="نقل‌قول" title="نقل‌قول"><span class="dt-glyph" aria-hidden="true">❝</span></button>'
      + '<button type="button" class="dt-btn" data-cmd="code" aria-label="کد" title="کد">' + icn('code') + '</button>'
      + '<span class="dt-sep" aria-hidden="true"></span>'
      + '<button type="button" class="dt-btn" data-cmd="link" aria-label="لینک (Ctrl+K)" title="لینک (Ctrl+K)">' + icn('link') + '</button>'
      + '<button type="button" class="dt-btn" data-cmd="table" aria-label="جدول" title="جدول">' + icn('table') + '</button>'
      + '<button type="button" class="dt-btn" data-cmd="image" aria-label="تصویر" title="تصویر">' + icn('image') + '</button>'
      + '<span class="dt-sep" aria-hidden="true"></span>'
      + '<button type="button" class="dt-btn dt-smart" data-cmd="smart-polish" aria-label="ویرایش نگارشی روی دستگاه" title="ویرایش نگارشی (روی دستگاه)">' + icn('sparkles') + '</button>'
      + '<button type="button" class="dt-btn dt-smart" data-cmd="smart-summary" aria-label="خلاصه روی دستگاه" title="خلاصه (روی دستگاه)">' + icn('file-text') + '</button>'
      + '</div>'
      + '<div class="vx-docs-body mode-write">'
      + '<div class="vx-docs-pane vx-docs-write-pane">'
      + '<textarea class="vx-docs-input" dir="auto" placeholder="با مارک‌داون بنویسید… برای درج بلوک «/» را در ابتدای خط بزنید." aria-label="متن سند" spellcheck="false"></textarea>'
      + '<div class="vx-doc-cursors" aria-hidden="true"></div>'
      + '</div>'
      + '<div class="vx-docs-pane vx-docs-preview-pane">'
      + '<div class="vx-docs-preview-scroll"><article class="vx-md vx-docs-preview" aria-label="پیش‌نمایش سند"></article></div>'
      + '</div>'
      + '</div>'
      + '<input type="file" class="vx-docs-file" accept="image/*" hidden />'
      + '<div class="vx-docs-slash" role="listbox" aria-label="درج بلوک" hidden></div>';
    paintIcons(el);

    const ta = el.querySelector('.vx-docs-input');
    const titleIn = el.querySelector('.vx-docs-title-input');
    const previewEl = el.querySelector('.vx-docs-preview');
    const statusEl = el.querySelector('.vx-docs-save-status');
    const draftBar = el.querySelector('.vx-docs-draftbar');
    const toolbarEl = el.querySelector('.vx-docs-toolbar');
    const bodyEl = el.querySelector('.vx-docs-body');
    const slashEl = el.querySelector('.vx-docs-slash');
    const fileIn = el.querySelector('.vx-docs-file');
    const shareBtn = el.querySelector('[data-act="share"]');
    const livebarEl = el.querySelector('.vx-docs-livebar');
    const cursorsEl = el.querySelector('.vx-doc-cursors');
    const writePane = el.querySelector('.vx-docs-write-pane');

    const ed = {
      el: el, id: editingId, server: null, owner: true, isOwner: true, canEdit: true,
      rev: 0, savedRev: 0,
      saveTimer: null, busy: false, busyPromise: null, queued: false,
      mode: window.innerWidth >= 860 ? 'split' : 'write',
      destroyed: false, picker: null, slash: null, mirror: null, prevTimer: null,
      col: null, ui: null,
    };

    const setStatus = (text, kind) => {
      statusEl.textContent = text;
      statusEl.className = 'vx-docs-save-status' + (kind ? ' is-' + kind : '');
    };
    const snapshot = () => ({
      title: ((titleIn.value || '').trim().slice(0, 120)) || 'بدون عنوان',
      markdown: ta.value || '',
    });
    const hasContent = () => !!(String(ta.value || '').trim() || String(titleIn.value || '').trim());

    /* mode */
    const applyMode = () => {
      if (ed.destroyed) return;
      const narrow = window.innerWidth < 860;
      const eff = (ed.mode === 'split' && narrow) ? 'write' : ed.mode;
      bodyEl.classList.remove('mode-write', 'mode-preview', 'mode-split');
      bodyEl.classList.add('mode-' + eff);
      el.querySelectorAll('.vx-docs-mode').forEach((b) => {
        const on = b.dataset.mode === eff;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.classList.toggle('is-active', on);
      });
      if (eff !== 'write') updatePreview();
    };

    /* preview */
    const updatePreview = () => {
      if (ed.destroyed || !previewEl.isConnected) return;
      const html = renderMarkdown(ta.value || '');
      previewEl.innerHTML = html || '<p class="vx-md-empty" dir="auto">هنوز متنی ننوشته‌اید…</p>';
    };
    const updatePreviewSoon = () => {
      if (ed.prevTimer) clearTimeout(ed.prevTimer);
      ed.prevTimer = setTimeout(() => { ed.prevTimer = null; if (!ed.destroyed) updatePreview(); }, 140);
    };

    /* save queue */
    const saveNow = async () => {
      if (ed.destroyed) return ed.server;
      if (ed.busy && ed.busyPromise) { ed.queued = true; await ed.busyPromise.catch(() => null); }
      if (ed.destroyed || !ed.owner) return ed.server;
      /* Live collaboration: ops are persisted by the server; wait for acks instead of PUT. */
      if (ed.id && ed.col && ed.col.joined) {
        if (ed.saveTimer) { clearTimeout(ed.saveTimer); ed.saveTimer = null; }
        await collabFlush(ed);
        return ed.server;
      }
      const snap = snapshot();
      if (!ed.id && !hasContent()) return ed.server;
      if (ed.id && ed.rev <= ed.savedRev && ed.server) return ed.server;
      const rev = ed.rev;
      const wasNew = !ed.id;
      ed.busy = true;
      ed.queued = false;
      setStatus('در حال ذخیره…', 'saving');
      ed.busyPromise = (async () => {
        try {
          if (!isOnline()) throw new Error('offline');
          const r = ed.id
            ? await api('/api/docs/' + encodeURIComponent(ed.id), { method: 'PUT', body: JSON.stringify(snap) })
            : await api('/api/docs', { method: 'POST', body: JSON.stringify(snap) });
          const d = await r.json().catch(() => ({}));
          if (!r.ok || !d.doc) throw new Error((d && d.error) || 'ذخیره ناموفق بود');
          ed.id = d.doc.id;
          ed.server = d.doc;
          if (d.doc.canEdit !== undefined) {
            ed.owner = !!d.doc.canEdit;
            ed.isOwner = !!(state.me && d.doc.owner === state.me.username);
          } else {
            ed.owner = !state.me || d.doc.owner === state.me.username;
            ed.isOwner = ed.owner;
          }
          ed.savedRev = rev;
          updateDocCache(d.doc);
          try { collabAfterSave(ed, d.doc, wasNew); } catch (e) {}
          if (ed.rev === rev) {
            clearDraft(ed.id);
            if (wasNew) clearDraft(null);
            setStatus('ذخیره شد', 'saved');
          } else {
            setStatus('در حال ذخیره…', 'saving');
          }
          ed.busy = false;
          if (!ed.destroyed && ed.rev > ed.savedRev && !ed.queued && !ed.saveTimer) {
            ed.saveTimer = setTimeout(() => { ed.saveTimer = null; if (!ed.destroyed) saveNow(); }, 400);
          }
          return d.doc;
        } catch (e) {
          ed.busy = false;
          const off = /offline/i.test(String((e && e.message) || '')) || !isOnline();
          writeDraft(ed.id, titleIn.value, ta.value);
          setStatus(off ? 'آفلاین — پیش‌نویس محلی ذخیره شد' : ('ذخیره نشد — ' + ((e && e.message) || 'خطای شبکه')), 'error');
          return null;
        }
      })();
      return ed.busyPromise;
    };
    const flushSave = async () => {
      if (ed.saveTimer) { clearTimeout(ed.saveTimer); ed.saveTimer = null; }
      let res = await saveNow();
      for (let i = 0; i < 3 && !ed.destroyed && ed.owner && ed.id && ed.rev > ed.savedRev && isOnline(); i++) {
        const r2 = await saveNow();
        if (r2) res = r2; else break;
      }
      return res;
    };
    const scheduleSave = (delay) => {
      if (ed.saveTimer) clearTimeout(ed.saveTimer);
      ed.saveTimer = setTimeout(() => {
        ed.saveTimer = null;
        if (!ed.destroyed) saveNow();
      }, delay == null ? 900 : delay);
    };

    /* draft bar */
    const showDraftBar = (isNewDoc) => {
      draftBar.hidden = false;
      draftBar.innerHTML = '<span></span><button type="button"></button>';
      draftBar.querySelector('span').textContent = 'پیش‌نویس محلی بازیابی شد.';
      const btn = draftBar.querySelector('button');
      btn.textContent = isNewDoc ? 'شروع تازه' : 'بازگردانی نسخهٔ سرور';
      btn.onclick = () => {
        if (isNewDoc) {
          clearDraft(null);
          titleIn.value = '';
          ta.value = '';
        } else {
          const s = ed.server || { title: '', markdown: '' };
          titleIn.value = s.title || '';
          ta.value = s.markdown || '';
          clearDraft(ed.id);
        }
        ed.rev++;
        ed.savedRev = isNewDoc ? 0 : ed.rev;
        draftBar.hidden = true;
        draftBar.innerHTML = '';
        updatePreview();
        setStatus(isNewDoc ? 'سند جدید' : 'ذخیره شد', isNewDoc ? '' : 'saved');
      };
    };

    /* textarea helpers */
    const replaceRange = (start, end, text, selStart, selEnd) => {
      const v = ta.value;
      const s = Math.max(0, Math.min(start, v.length));
      const e2 = Math.max(s, Math.min(end, v.length));
      ta.value = v.slice(0, s) + text + v.slice(e2);
      const a = selStart == null ? s + text.length : selStart;
      const b = selEnd == null ? a : selEnd;
      try { ta.focus(); ta.setSelectionRange(a, b); } catch (err) {}
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const selRange = () => ({ start: ta.selectionStart || 0, end: ta.selectionEnd || 0 });
    const wrapSel = (before, after, placeholder) => {
      const r = selRange();
      const chosen = ta.value.slice(r.start, r.end) || placeholder || '';
      replaceRange(r.start, r.end, before + chosen + after, r.start + before.length, r.start + before.length + chosen.length);
    };
    const currentLine = () => {
      const r = selRange();
      const v = ta.value;
      const ls = r.start === 0 ? 0 : v.lastIndexOf('\n', r.start - 1) + 1;
      let le = v.indexOf('\n', r.end);
      if (le === -1) le = v.length;
      return { r: r, ls: ls, le: le, text: v.slice(ls, le) };
    };
    const toggleLinePrefix = (prefixes, prefix) => {
      const cur = currentLine();
      const lines = cur.text.split('\n');
      const allHave = lines.every((l) => !l.trim() || prefixes.some((p) => l.indexOf(p) === 0));
      const out = lines.map((l) => {
        if (!l.trim() && lines.length === 1) return prefix;
        let stripped = l;
        for (const p of prefixes) {
          if (stripped.indexOf(p) === 0) { stripped = stripped.slice(p.length); break; }
        }
        if (allHave) return stripped;
        return prefix + stripped;
      }).join('\n');
      replaceRange(cur.ls, cur.le, out, cur.ls, cur.ls + out.length);
    };
    const headingCmd = () => {
      const cur = currentLine();
      const m = cur.text.match(/^(#{1,6})\s+(.*)$/);
      let next;
      if (!m) next = '## ' + cur.text;
      else if (m[1].length === 2) next = m[2];
      else next = '## ' + m[2];
      replaceRange(cur.ls, cur.le, next, cur.ls + next.length, cur.ls + next.length);
    };
    const headingLevel = (n) => {
      const cur = currentLine();
      const m = cur.text.match(/^#{1,6}\s+/);
      const body = m ? cur.text.slice(m[0].length) : cur.text;
      const next = '#'.repeat(n) + ' ' + body;
      replaceRange(cur.ls, cur.le, next, cur.ls + next.length, cur.ls + next.length);
    };
    const listCmd = () => toggleLinePrefix(['- ', '* '], '- ');
    const olCmd = () => toggleLinePrefix(['1. '], '1. ');
    const checkCmd = () => toggleLinePrefix(['- [ ] ', '- [x] ', '- [X] '], '- [ ] ');
    const quoteCmd = () => toggleLinePrefix(['> '], '> ');
    const codeCmd = () => {
      const r = selRange();
      const chosen = ta.value.slice(r.start, r.end);
      if (!chosen) {
        replaceRange(r.start, r.end, '```\n\n```', r.start + 4, r.start + 4);
      } else if (chosen.indexOf('\n') !== -1) {
        replaceRange(r.start, r.end, '```\n' + chosen + '\n```', r.start + 4, r.start + 4 + chosen.length);
      } else {
        wrapSel('`', '`', 'code');
      }
    };
    const linkCmd = () => {
      const r = selRange();
      const chosen = ta.value.slice(r.start, r.end);
      if (chosen) {
        const text = '[' + chosen + '](https://)';
        const p = r.start + chosen.length + 3;
        replaceRange(r.start, r.end, text, p, p + 8);
      } else {
        const ph = 'متن لینک';
        const text = '[' + ph + '](https://)';
        replaceRange(r.start, r.end, text, r.start + 1, r.start + 1 + ph.length);
      }
    };
    const insertBlock = (tpl) => {
      const r = selRange();
      const before = ta.value.slice(0, r.start);
      const after = ta.value.slice(r.end);
      const lead = before && before.slice(-1) !== '\n' ? '\n' : '';
      const tail = after && after.slice(0, 1) !== '\n' ? '\n' : '';
      const text = lead + tpl + tail;
      const end = r.start + lead.length + tpl.length;
      replaceRange(r.start, r.end, text, end, end);
    };
    const imageCmd = () => { try { fileIn.value = ''; fileIn.click(); } catch (e) {} };

    fileIn.addEventListener('change', async () => {
      const f = fileIn.files && fileIn.files[0];
      if (!f || ed.destroyed) return;
      if (!/^image\//i.test(f.type || '')) { say('فقط فایل تصویری مجاز است'); return; }
      if (f.size > 10 * 1024 * 1024) { say('حجم تصویر بیش از ۱۰ مگابایت است'); return; }
      const fd = new FormData();
      fd.append('file', f);
      setStatus('در حال آپلود تصویر…', 'saving');
      try {
        const r = await fetch('/api/upload', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + ((appState() && appState().token) || '') },
          body: fd,
        });
        const d = await r.json().catch(() => ({}));
        if (ed.destroyed) return;
        if (!r.ok || !d.url) throw new Error((d && d.error) || 'آپلود ناموفق بود');
        const alt = String(f.name || 'تصویر').replace(/\.[^.]+$/, '').replace(/[\[\]\n\r]+/g, ' ').trim().slice(0, 60) || 'تصویر';
        const md = '![' + alt + '](' + d.url + ')\n';
        const pos = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
        replaceRange(pos, pos, md, pos + md.length, pos + md.length);
        setStatus('تصویر درج شد', 'saved');
        scheduleSave(400);
      } catch (e) {
        if (ed.destroyed) return;
        setStatus('آپلود تصویر ناموفق بود', 'error');
        say((e && e.message) || 'آپلود تصویر ناموفق بود');
      }
    });

    /* slash menu */
    const slashCommands = [
      { id: 'h1', label: 'عنوان ۱', hint: 'H1', run: () => headingLevel(1) },
      { id: 'h2', label: 'عنوان ۲', hint: 'H2', run: () => headingLevel(2) },
      { id: 'h3', label: 'عنوان ۳', hint: 'H3', run: () => headingLevel(3) },
      { id: 'list', label: 'لیست نمایشی', hint: '•', run: () => listCmd() },
      { id: 'ol', label: 'لیست شماره‌دار', hint: '1.', run: () => olCmd() },
      { id: 'check', label: 'چک‌لیست', hint: '☑', run: () => checkCmd() },
      { id: 'quote', label: 'نقل‌قول', hint: '❝', run: () => quoteCmd() },
      { id: 'code', label: 'بلوک کد', hint: '</>', run: () => insertBlock('```\n\n```') },
      { id: 'table', label: 'جدول', hint: '▦', run: () => insertBlock('| ستون ۱ | ستون ۲ |\n| --- | --- |\n|  |  |') },
      { id: 'hr', label: 'خط جداکننده', hint: '—', run: () => insertBlock('---') },
      { id: 'link', label: 'لینک', hint: '🔗', run: () => linkCmd() },
      { id: 'image', label: 'تصویر', hint: '🖼', run: () => imageCmd() },
    ];
    const hideSlash = () => {
      ed.slash = null;
      slashEl.hidden = true;
      slashEl.innerHTML = '';
    };
    const detectSlash = () => {
      if (!ta.isConnected || ta.selectionStart !== ta.selectionEnd) return null;
      const pos = ta.selectionStart || 0;
      const val = ta.value;
      const ls = pos === 0 ? 0 : val.lastIndexOf('\n', pos - 1) + 1;
      const before = val.slice(ls, pos);
      const m = before.match(/(?:^|\s)\/([^\s/]{0,24})$/);
      if (!m) return null;
      const fences = (val.slice(0, pos).match(/^```/gm) || []).length;
      if (fences % 2 === 1) return null;
      const slashAt = ls + before.lastIndexOf('/');
      return { start: slashAt, end: pos, query: m[1] || '' };
    };
    const caretCoords = (pos) => {
      if (!ed.mirror) {
        const m = document.createElement('div');
        m.setAttribute('aria-hidden', 'true');
        m.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;white-space:pre-wrap;word-wrap:break-word;overflow:hidden;';
        document.body.appendChild(m);
        ed.mirror = m;
      }
      const m = ed.mirror;
      const cs = window.getComputedStyle(ta);
      ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'textIndent', 'boxSizing'].forEach((k) => { m.style[k] = cs[k]; });
      m.style.width = ta.clientWidth + 'px';
      m.style.height = 'auto';
      m.style.direction = cs.direction;
      m.style.whiteSpace = 'pre-wrap';
      m.style.wordWrap = 'break-word';
      m.textContent = ta.value.slice(0, pos);
      const span = document.createElement('span');
      span.textContent = '\u200b';
      m.appendChild(span);
      const mr = m.getBoundingClientRect();
      const sr = span.getBoundingClientRect();
      const tr = ta.getBoundingClientRect();
      const lineH = parseFloat(cs.lineHeight) || 24;
      return {
        left: tr.left + (sr.left - mr.left) - ta.scrollLeft,
        top: tr.top + (sr.top - mr.top) - ta.scrollTop,
        height: lineH,
      };
    };
    const placeSlash = () => {
      if (!ed.slash) return;
      let pt = null;
      try { pt = caretCoords(ed.slash.end); } catch (e) { pt = null; }
      const mw = slashEl.offsetWidth || 240;
      const mh = slashEl.offsetHeight || 220;
      let left, top;
      if (pt) { left = pt.left; top = pt.top + pt.height + 6; }
      else { const r = ta.getBoundingClientRect(); left = r.left + 16; top = r.top + 64; }
      left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
      if (top + mh > window.innerHeight - 8) top = Math.max(8, (pt ? pt.top : 80) - mh - 6);
      slashEl.style.left = Math.round(left) + 'px';
      slashEl.style.top = Math.round(top) + 'px';
    };
    const renderSlash = () => {
      if (!ed.slash) return;
      const s = ed.slash;
      slashEl.hidden = false;
      slashEl.innerHTML = s.items.map((it, i) => '<button type="button" class="vx-docs-slash-item' + (i === s.idx ? ' is-active' : '') + '" role="option" aria-selected="' + (i === s.idx ? 'true' : 'false') + '" data-si="' + i + '">'
        + '<span class="vx-docs-slash-k" aria-hidden="true">' + escH(it.hint || '') + '</span>'
        + '<span class="vx-docs-slash-l">' + escH(it.label) + '</span>'
        + '<span class="vx-docs-slash-h" aria-hidden="true">/' + escH(it.id) + '</span></button>').join('');
      placeSlash();
      const active = slashEl.querySelector('.is-active');
      if (active && active.scrollIntoView) { try { active.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    };
    const updateSlash = () => {
      if (!ta.isConnected) { hideSlash(); return; }
      const info = detectSlash();
      if (!info) { hideSlash(); return; }
      const q = info.query.toLowerCase();
      const items = slashCommands.filter((c) => !q || c.label.toLowerCase().indexOf(q) !== -1 || c.id.indexOf(q) !== -1 || String(c.hint || '').toLowerCase().indexOf(q) !== -1);
      if (!items.length) { hideSlash(); return; }
      const prev = ed.slash ? ed.slash.idx : 0;
      ed.slash = { start: info.start, end: info.end, query: info.query, items: items, idx: Math.min(prev, items.length - 1) };
      renderSlash();
    };
    const chooseSlash = (i) => {
      if (!ed.slash) return;
      const s = ed.slash;
      const item = s.items[i] || s.items[0];
      if (!item) { hideSlash(); return; }
      const start = s.start, end = s.end;
      hideSlash();
      replaceRange(start, end, '', start, start);
      try { item.run(); } catch (e) {}
      try { ta.focus(); } catch (e) {}
    };
    slashEl.addEventListener('mousedown', (e) => e.preventDefault());
    slashEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-si]');
      if (b) chooseSlash(Number(b.dataset.si));
    });

    /* input / status */
    const onInput = () => {
      if (ed.destroyed) return;
      ed.rev++;
      if (!(ed.col && ed.col.joined)) writeDraft(ed.id, titleIn.value, ta.value);
      setStatus('در حال ذخیره…', 'saving');
      scheduleSave(900);
      updatePreviewSoon();
      updateSlash();
      try { collabOnLocalInput(ed); } catch (e) {}
      try { collabOnCursor(ed); } catch (e) {}
    };
    const onTitleInput = () => {
      if (ed.destroyed) return;
      ed.rev++;
      if (!(ed.col && ed.col.joined)) writeDraft(ed.id, titleIn.value, ta.value);
      setStatus('در حال ذخیره…', 'saving');
      scheduleSave(900);
      try { collabOnTitleInput(ed); } catch (e) {}
    };
    ta.addEventListener('input', onInput);
    titleIn.addEventListener('input', onTitleInput);
    ta.addEventListener('keyup', () => { try { collabOnCursor(ed); } catch (e) {} if (!ed.slash) return; const info = detectSlash(); if (!info) hideSlash(); });
    ta.addEventListener('click', () => { updateSlash(); try { collabOnCursor(ed); } catch (e) {} });
    ta.addEventListener('select', () => { try { collabOnCursor(ed); } catch (e) {} });
    ta.addEventListener('scroll', () => { if (ed.slash) placeSlash(); try { collabRenderRemoteCursors(ed); } catch (e) {} }, { passive: true });

    const onTaKey = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        const k = (e.key || '').toLowerCase();
        if (k === 'b') { e.preventDefault(); wrapSel('**', '**', 'متن پررنگ'); return; }
        if (k === 'i') { e.preventDefault(); wrapSel('*', '*', 'متن کج'); return; }
        if (k === 'k') { e.preventDefault(); linkCmd(); return; }
        if (k === 's') { e.preventDefault(); flushSave(); return; }
      }
      if (ed.slash && ed.slash.items && ed.slash.items.length) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          ed.slash.idx = (ed.slash.idx + 1) % ed.slash.items.length;
          renderSlash();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          ed.slash.idx = (ed.slash.idx - 1 + ed.slash.items.length) % ed.slash.items.length;
          renderSlash();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          chooseSlash(ed.slash.idx);
          return;
        }
        if (e.key === 'Escape') { e.preventDefault(); hideSlash(); return; }
      }
    };
    ta.addEventListener('keydown', onTaKey);
    titleIn.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key || '').toLowerCase() === 's') { e.preventDefault(); flushSave(); return; }
      if (e.key === 'Enter') { e.preventDefault(); ta.focus(); }
    });

    /* Stage 6: on-device polish / summary (local Web Worker, no network) */
    let smartBusy = false;
    const runSmart = (cmd) => {
      if (smartBusy) return;
      const smart = window.VXSmart;
      if (!smart || typeof smart.polish !== 'function' || typeof smart.summarizeText !== 'function') {
        setStatus('دستیار محلی آماده نیست', '');
        return;
      }
      const r = selRange();
      const v = ta.value || '';
      const picked = r.end > r.start ? v.slice(r.start, r.end) : '';
      const src = (picked || v).trim();
      if (!src) { setStatus(cmd === 'smart-polish' ? 'متنی برای ویرایش نیست' : 'متنی برای خلاصه نیست', ''); return; }
      smartBusy = true;
      toolbarEl.querySelectorAll('.dt-smart').forEach((b) => { b.disabled = true; b.classList.add('is-busy'); });
      const done = () => {
        smartBusy = false;
        toolbarEl.querySelectorAll('.dt-smart').forEach((b) => { b.disabled = false; b.classList.remove('is-busy'); });
      };
      if (cmd === 'smart-polish') {
        smart.polish(src).then((res) => {
          done();
          const out = res && typeof res.text === 'string' ? res.text : '';
          if (!out) { setStatus('متنی برای ویرایش نبود', ''); return; }
          if (picked && r.end <= (ta.value || '').length) replaceRange(r.start, r.end, out, r.start, r.start + out.length);
          else replaceRange(0, (ta.value || '').length, out, out.length, out.length);
          setStatus(res && res.changed ? 'ویرایش شد (روی دستگاه)' : 'متن از قبل مرتب بود', 'saved');
        }).catch(() => { done(); setStatus('ویرایش محلی انجام نشد', ''); });
      } else {
        smart.summarizeText(src).then((res) => {
          done();
          if (!res || res.empty || !Array.isArray(res.bullets) || !res.bullets.length) { setStatus('برای این متن خلاصه‌ای پیدا نشد', ''); return; }
          const lines = ['', '> خلاصهٔ روی دستگاه:', ...res.bullets.map((b) => '- ' + b.text), ''].join('\n');
          const cur = ta.value || '';
          const r2 = selRange();
          const at = picked ? Math.min(cur.length, r2.end) : cur.length;
          const lead = at > 0 && cur[at - 1] !== '\n' ? '\n' : '';
          const ins = lead + lines;
          replaceRange(at, at, ins, at + ins.length, at + ins.length);
          setStatus('خلاصه اضافه شد (روی دستگاه)', 'saved');
        }).catch(() => { done(); setStatus('خلاصه‌سازی محلی انجام نشد', ''); });
      }
    };

    /* toolbar */
    toolbarEl.addEventListener('mousedown', (e) => { if (e.target.closest('.dt-btn')) e.preventDefault(); });
    el.querySelectorAll('.dt-btn').forEach((b) => {
      b.addEventListener('click', () => {
        if (!ta.isConnected || ta.readOnly) return;
        const cmd = b.dataset.cmd;
        if (cmd === 'smart-polish' || cmd === 'smart-summary') { runSmart(cmd); return; }
        try {
          if (cmd === 'h2') headingCmd();
          else if (cmd === 'bold') wrapSel('**', '**', 'متن پررنگ');
          else if (cmd === 'italic') wrapSel('*', '*', 'متن کج');
          else if (cmd === 'list') listCmd();
          else if (cmd === 'checklist') checkCmd();
          else if (cmd === 'quote') quoteCmd();
          else if (cmd === 'code') codeCmd();
          else if (cmd === 'link') linkCmd();
          else if (cmd === 'table') insertBlock('| ستون ۱ | ستون ۲ |\n| --- | --- |\n|  |  |');
          else if (cmd === 'image') imageCmd();
        } catch (e) {}
        try { ta.focus(); } catch (e) {}
      });
    });

    /* modes */
    el.querySelectorAll('.vx-docs-mode').forEach((b) => {
      b.addEventListener('click', () => {
        const m = b.dataset.mode;
        if (m === 'split' && window.innerWidth < 860) return;
        ed.mode = m;
        applyMode();
        if (m === 'write') { try { ta.focus(); } catch (e) {} }
      });
    });
    const onResize = () => { applyMode(); hideSlash(); };
    window.addEventListener('resize', onResize);

    /* close / overlay keys */
    const closeEditor = () => {
      if (ed.destroyed) return;
      if (ed.saveTimer) { clearTimeout(ed.saveTimer); ed.saveTimer = null; }
      if (ed.prevTimer) { clearTimeout(ed.prevTimer); ed.prevTimer = null; }
      if (ed.owner && (ed.id || hasContent()) && (ed.rev > ed.savedRev)) {
        try { if (hasContent()) saveNow(); } catch (e) {}
      }
      try { collabLeave(ed); } catch (e) {}
      if (ed.picker) { try { ed.picker.close(); } catch (e) {} ed.picker = null; }
      ed.destroyed = true;
      hideSlash();
      if (ed.mirror && ed.mirror.parentNode) ed.mirror.remove();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('online', onOnlineEd);
      if (activeOverlay && activeOverlay.el === el) activeOverlay = null;
      el.remove();
      try { if (typeof vxOverlayClose === 'function') vxOverlayClose(); } catch (e) {}
      refreshDocsListIfVisible();
    };
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (ed.picker) { e.preventDefault(); try { ed.picker.close(); } catch (err) {} return; }
        if (e.key === 'Escape' && ed.slash) { e.preventDefault(); hideSlash(); return; }
        e.preventDefault();
        closeEditor();
        return;
      }
      if (e.key === 'Tab') trapTab(e, el);
    });
    el.querySelector('[data-act="back"]').onclick = closeEditor;
    el.querySelector('[data-act="send"]').onclick = async () => {
      if (ed.picker || ed.destroyed || !ta.isConnected) return;
      if (ed.owner) {
        setStatus('در حال ذخیره…', 'saving');
        await flushSave();
      }
      if (ed.destroyed) return;
      if (!ed.id) { say('برای ارسال، ابتدا متنی بنویسید تا سند ذخیره شود'); return; }
      if (ed.owner && ed.rev > ed.savedRev) { say('ذخیرهٔ سند کامل نشد — اتصال را بررسی کنید'); return; }
      const title = ((titleIn.value || '').trim()) || (ed.server && ed.server.title) || 'سند';
      ed.picker = openSendPicker(ed.id, title, ed);
    };

    const onOnlineEd = () => {
      if (ed.destroyed || !ed.owner) return;
      if (ed.rev > ed.savedRev) saveNow();
    };
    window.addEventListener('online', onOnlineEd);

    shareBtn.onclick = () => {
      if (!ed.id || !ed.isOwner || ed.picker || ed.destroyed) return;
      try { ed.picker = openCollabSheet(ed); } catch (e) {}
    };

    ed.ui = {
      ta: ta, titleIn: titleIn, previewEl: previewEl, statusEl: statusEl,
      toolbarEl: toolbarEl, bodyEl: bodyEl, livebarEl: livebarEl,
      cursorsEl: cursorsEl, writePane: writePane, shareBtn: shareBtn,
      setStatus: setStatus, updatePreview: updatePreview, updatePreviewSoon: updatePreviewSoon,
      updateSlash: updateSlash, caretCoords: caretCoords, applyMode: applyMode,
      scheduleSave: scheduleSave, closeEditor: closeEditor,
    };

    /* initial content */
    if (editingId) {
      titleIn.disabled = true;
      ta.readOnly = true;
      setStatus('در حال بارگذاری…', 'saving');
      try {
        const r = await api('/api/docs/' + encodeURIComponent(editingId));
        const d = await r.json().catch(() => ({}));
        if (ed.destroyed) return;
        if (!r.ok || !d.doc) throw new Error((d && d.error) || 'سند پیدا نشد');
        ed.server = d.doc;
        ed.isOwner = !!(state.me && d.doc.owner === state.me.username);
        ed.owner = d.doc.canEdit !== undefined ? !!d.doc.canEdit : (!state.me || d.doc.owner === state.me.username);
        ed.canEdit = ed.owner;
        titleIn.value = d.doc.title || '';
        ta.value = d.doc.markdown || '';
        titleIn.disabled = !ed.owner;
        ta.readOnly = !ed.owner;
        const draft = readDraft(editingId);
        if (ed.owner && draft && (draft.markdown !== (d.doc.markdown || '') || (draft.title || '') !== (d.doc.title || ''))) {
          titleIn.value = draft.title || d.doc.title || '';
          ta.value = draft.markdown || '';
          ed.rev = 1;
          showDraftBar(false);
          setStatus('پیش‌نویس محلی بازیابی شد', '');
        } else {
          if (draft) clearDraft(editingId);
          if (!ed.owner) { setStatus('فقط خواندنی', ''); toolbarEl.hidden = true; }
          else if (!ed.isOwner) setStatus('همکار — ذخیره شد', 'saved');
          else setStatus('ذخیره شد', 'saved');
        }
        updatePreview();
        applyMode();
        try { collabAttach(ed, d.doc); } catch (e) {}
      } catch (e) {
        if (ed.destroyed) return;
        setStatus('بارگذاری ناموفق بود', 'error');
        toolbarEl.hidden = true;
        const msg = (e && e.message) || 'خطای شبکه';
        bodyEl.innerHTML = '<div class="docs-state">' + '<span class="docs-state-ic" aria-hidden="true">' + icn('alert-triangle') + '</span>'
          + '<div class="docs-state-t">سند باز نشد</div><div class="docs-state-s"></div>'
          + '<button type="button" class="docs-retry-btn">' + icn('refresh-cw') + '<span>تلاش دوباره</span></button></div>';
        bodyEl.querySelector('.docs-state-s').textContent = msg;
        bodyEl.querySelector('.docs-retry-btn').onclick = () => { const rid = editingId; closeEditor(); D.openEditor(rid); };
        paintIcons(bodyEl);
      }
    } else {
      const draft = readDraft(null);
      if (draft && (draft.markdown || draft.title)) {
        titleIn.value = draft.title || '';
        ta.value = draft.markdown || '';
        ed.rev = 1;
        showDraftBar(true);
        setStatus('پیش‌نویس محلی بازیابی شد', '');
      } else {
        if (draft) clearDraft(null);
        setStatus('سند جدید', '');
      }
      updatePreview();
      applyMode();
      try { collabAttach(ed, null); } catch (e) {}
    }

    mountOverlay(el, closeEditor, editingId ? (ed.owner ? ta : el.querySelector('[data-act="back"]')) : ta);
  };

  /* ── reader overlay ───────────────────────────────────────────────────── */
  D.openReader = async function (id) {
    if (!id) return;
    closeActiveOverlay();
    const el = document.createElement('div');
    el.className = 'vx-docs-overlay vx-docs-reader';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'خواندن سند');
    el.innerHTML = '<header class="vx-docs-top">'
      + '<button type="button" class="vx-docs-circle vx-docs-glass" data-act="back" aria-label="بازگشت" title="بازگشت">' + icn('chevron-right') + '</button>'
      + '<div class="vx-docs-title-pill vx-docs-glass"><h2 class="vx-docs-reader-title" dir="auto">در حال بارگذاری…</h2></div>'
      + '<div class="vx-docs-trailing"></div>'
      + '</header>'
      + '<div class="vx-docs-reader-meta"><span class="vx-doc-r-by"></span><span class="vx-doc-r-time"></span></div>'
      + '<div class="vx-docs-reader-scroll">'
      + '<article class="vx-docs-reader-sheet vx-md" aria-label="متن سند">'
      + '<div class="skeleton vx-docs-skel-line w55"></div><div class="skeleton vx-docs-skel-line"></div><div class="skeleton vx-docs-skel-line w75"></div>'
      + '</article>'
      + '</div>'
      + '<div class="vx-docs-readbar vx-docs-glass" role="toolbar" aria-label="ابزارهای سند">'
      + '<button type="button" class="vx-docs-readbtn" data-r="copy">' + icn('copy') + '<span>کپی</span></button>'
      + '<button type="button" class="vx-docs-readbtn" data-r="md">' + icn('download') + '<span>Markdown</span></button>'
      + '<button type="button" class="vx-docs-readbtn" data-r="pdf">' + icn('printer') + '<span>PDF</span></button>'
      + '<button type="button" class="vx-docs-readbtn" data-r="edit" hidden>' + icn('edit-3') + '<span>ویرایش</span></button>'
      + '</div>';
    paintIcons(el);

    const titleEl = el.querySelector('.vx-docs-reader-title');
    const byEl = el.querySelector('.vx-doc-r-by');
    const timeEl = el.querySelector('.vx-doc-r-time');
    const sheet = el.querySelector('.vx-docs-reader-sheet');
    const scroll = el.querySelector('.vx-docs-reader-scroll');
    const editBtn = el.querySelector('[data-r="edit"]');
    let docData = null;
    let closed = false;

    const closeReader = () => {
      if (closed) return;
      closed = true;
      if (activeOverlay && activeOverlay.el === el) activeOverlay = null;
      el.remove();
      try { if (typeof vxOverlayClose === 'function') vxOverlayClose(); } catch (e) {}
    };
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeReader(); return; }
      if (e.key === 'Tab') trapTab(e, el);
    });
    el.querySelector('[data-act="back"]').onclick = closeReader;

    const needDoc = () => {
      if (docData) return docData;
      say('سند در حال بارگذاری است');
      return null;
    };
    el.querySelector('[data-r="copy"]').onclick = async () => {
      const d = needDoc();
      if (!d) return;
      const ok = await copyToClipboard(d.markdown || '');
      say(ok ? 'متن سند کپی شد' : 'کپی ممکن نشد');
    };
    el.querySelector('[data-r="md"]').onclick = () => {
      const d = needDoc();
      if (!d) return;
      const name = String(d.title || 'document').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'document';
      downloadFile(name + '.md', d.markdown || '', 'text/markdown;charset=utf-8');
      say('فایل Markdown دانلود شد');
    };
    el.querySelector('[data-r="pdf"]').onclick = () => {
      const d = needDoc();
      if (!d) return;
      try { window.print(); } catch (e) {}
    };
    editBtn.onclick = () => {
      const d = needDoc();
      if (!d) return;
      const did = d.id;
      closeReader();
      D.openEditor(did);
    };

    mountOverlay(el, closeReader, el.querySelector('[data-act="back"]'));

    try {
      const r = await api('/api/docs/' + encodeURIComponent(id));
      const d = await r.json().catch(() => ({}));
      if (closed) return;
      if (!r.ok || !d.doc) throw new Error((d && d.error) || 'سند پیدا نشد');
      docData = d.doc;
      const t = docData.title || 'بدون عنوان';
      titleEl.textContent = t;
      el.setAttribute('aria-label', 'خواندن سند: ' + t);
      const owner = docData.owner || '';
      const meNow = appState() && appState().me;
      const isOwner = !!(meNow && owner === meNow.username);
      let ownerName = owner;
      if (isOwner) ownerName = 'شما';
      else {
        const u = ((appState() && appState().users) || []).find((x) => x && x.username === owner);
        ownerName = (u && (u.displayName || u.username)) || owner || 'ناشناس';
      }
      byEl.textContent = ownerName;
      timeEl.textContent = docData.updatedAt ? ('· ' + fmtWhen(docData.updatedAt)) : '';
      if (isOwner || docData.canEdit) editBtn.hidden = false;
      const html = renderMarkdown(docData.markdown || '');
      sheet.innerHTML = html || '<p class="vx-md-empty" dir="auto">این سند هنوز متنی ندارد.</p>';
      scroll.scrollTop = 0;
    } catch (e) {
      if (closed) return;
      titleEl.textContent = 'سند باز نشد';
      byEl.textContent = '';
      timeEl.textContent = '';
      sheet.innerHTML = '';
      const st = document.createElement('div');
      st.className = 'docs-state';
      st.innerHTML = '<span class="docs-state-ic" aria-hidden="true">' + icn('alert-triangle') + '</span>'
        + '<div class="docs-state-t">سند باز نشد</div><div class="docs-state-s"></div>'
        + '<button type="button" class="docs-retry-btn">' + icn('refresh-cw') + '<span>تلاش دوباره</span></button>';
      st.querySelector('.docs-state-s').textContent = (e && e.message) || 'خطای شبکه';
      st.querySelector('.docs-retry-btn').onclick = () => { closeReader(); D.openReader(id); };
      sheet.appendChild(st);
      paintIcons(sheet);
    }
  };

  /* ── Stage 8: live collaborative docs (line ops, presence, share) ─────── */
  const C = { activeEd: null };

  function colMyName() {
    const s = appState();
    return (s && s.me && s.me.username) || '';
  }
  function colWs() {
    const s = appState();
    return (s && s.ws && s.ws.readyState === 1) ? s.ws : null;
  }
  function colSend(obj) {
    const ws = colWs();
    if (!ws) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
  }
  function colUserInfo(un) {
    const s = appState();
    const arr = (s && Array.isArray(s.users)) ? s.users : [];
    return arr.find((u) => u && u.username === un) || null;
  }
  function colColorIndex(un) {
    const str = String(un || '');
    let h = 0;
    for (let i = 0; i < str.length; i++) h = ((h * 31) + str.charCodeAt(i)) >>> 0;
    return h % 3;
  }
  function colNormalizeLines(lines, fallbackText) {
    if (Array.isArray(lines) && lines.length) {
      return lines.map((l, i) => ({
        id: (l && typeof l.id === 'string' && l.id) ? l.id : ('ln' + i + '-' + Math.random().toString(36).slice(2, 7)),
        text: String(l && l.text != null ? l.text : ''),
      }));
    }
    const parts = String(fallbackText == null ? '' : fallbackText).split('\n');
    if (!parts.length) parts.push('');
    return parts.map((t, i) => ({ id: 'lt' + i + '-' + Math.random().toString(36).slice(2, 7), text: t }));
  }
  function colEnsure(ed) {
    if (!ed.col) {
      ed.col = {
        id: ed.id || null, joined: false, joining: false, canEdit: !!ed.owner,
        isOwner: !!ed.isOwner, owner: ed.isOwner ? colMyName() : '',
        lines: [], users: [], collaborators: [], pending: new Map(), seq: 0,
        lastCursorKey: '', cursorAt: 0, activity: {}, activityTimer: null,
        cursorTimer: null, titleTimer: null, joinTimer: null, flushWaiters: [],
        destroyed: false, shareSheet: null,
      };
    }
    return ed.col;
  }
  function colUpdateShareBtn(ed) {
    const ui = ed && ed.ui;
    if (!ui || !ui.shareBtn) return;
    ui.shareBtn.hidden = !(ed.isOwner && ed.col && ed.col.id);
  }
  function colApplyReadonly(ed, canEdit) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui || ed.destroyed) return;
    col.canEdit = !!canEdit;
    ed.owner = !!canEdit;
    ed.canEdit = !!canEdit;
    try { ui.titleIn.disabled = !canEdit; } catch (e) {}
    try { ui.ta.readOnly = !canEdit; } catch (e) {}
    try { ui.toolbarEl.hidden = !canEdit; } catch (e) {}
    if (ui.setStatus) {
      if (!canEdit) ui.setStatus('فقط خواندنی', '');
      else ui.setStatus(col.isOwner ? 'ذخیره شد' : 'همکار — ذخیره شد', 'saved');
    }
  }
  function collabAttach(ed, doc) {
    if (!ed || ed.destroyed) return;
    const col = colEnsure(ed);
    const me = colMyName();
    if (doc) {
      col.id = doc.id || ed.id || null;
      col.lines = colNormalizeLines(doc.lines, doc.markdown || '');
      col.collaborators = Array.isArray(doc.collaborators) ? doc.collaborators.slice() : [];
      col.owner = doc.owner || (ed.isOwner ? me : '');
      col.isOwner = ed.isOwner = !!col.owner && col.owner === me;
      col.canEdit = ed.canEdit = !!ed.owner;
    } else {
      col.id = ed.id || null;
      col.isOwner = ed.isOwner = true;
      col.canEdit = ed.canEdit = true;
      if (!col.lines.length) col.lines = colNormalizeLines(null, (ed.ui && ed.ui.ta && ed.ui.ta.value) || '');
    }
    col.destroyed = false;
    C.activeEd = ed;
    colUpdateShareBtn(ed);
    colRenderPresence(ed);
    if (col.id && !col.joined && !col.joining) colJoin(ed);
  }
  function colJoin(ed) {
    const col = ed && ed.col;
    if (!ed || ed.destroyed || !col || !col.id) return;
    if (!colWs()) { colRenderPresence(ed); return; }
    col.joining = true;
    if (colSend({ type: 'doc-join', docId: col.id })) {
      if (col.joinTimer) clearTimeout(col.joinTimer);
      col.joinTimer = setTimeout(() => { col.joinTimer = null; col.joining = false; }, 4500);
    } else {
      col.joining = false;
    }
  }
  function collabLeave(ed) {
    const col = ed && ed.col;
    if (!col) return;
    if (col.id && col.joined) { try { colSend({ type: 'doc-leave', docId: col.id }); } catch (e) {} }
    col.destroyed = true;
    col.joined = false; col.joining = false;
    if (col.cursorTimer) { clearTimeout(col.cursorTimer); col.cursorTimer = null; }
    if (col.titleTimer) { clearTimeout(col.titleTimer); col.titleTimer = null; }
    if (col.activityTimer) { clearTimeout(col.activityTimer); col.activityTimer = null; }
    if (col.joinTimer) { clearTimeout(col.joinTimer); col.joinTimer = null; }
    if (col.pending) col.pending.clear();
    if (col.shareSheet && col.shareSheet.close) { try { col.shareSheet.close(); } catch (e) {} }
    colResolveFlush(ed);
    if (C.activeEd === ed) C.activeEd = null;
  }
  function collabAfterSave(ed, doc, wasNew) {
    if (!ed || ed.destroyed || !doc) return;
    const col = colEnsure(ed);
    if (wasNew) {
      col.id = doc.id;
      col.lines = colNormalizeLines(doc.lines, doc.markdown || '');
      col.owner = doc.owner || colMyName();
      col.isOwner = ed.isOwner = !!col.owner && col.owner === colMyName();
      col.collaborators = Array.isArray(doc.collaborators) ? doc.collaborators.slice() : [];
      col.canEdit = true;
      colUpdateShareBtn(ed);
      if (!col.joined && !col.joining) colJoin(ed);
    } else {
      col.lines = colNormalizeLines(doc.lines, doc.markdown || '');
      if (col.pending) col.pending.clear();
      colResolveFlush(ed);
    }
  }
  function collabFlush(ed) {
    const col = ed && ed.col;
    if (!col || !col.joined || !col.pending || !col.pending.size) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const fin = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const i = col.flushWaiters.indexOf(fin);
        if (i >= 0) col.flushWaiters.splice(i, 1);
        resolve(false);
      }, 2000);
      col.flushWaiters.push(fin);
    });
  }
  function colResolveFlush(ed) {
    const col = ed && ed.col;
    if (!col || !Array.isArray(col.flushWaiters) || !col.flushWaiters.length) return;
    const list = col.flushWaiters.splice(0);
    for (const f of list) { try { f(); } catch (e) {} }
  }
  function colSendOps(ed, ops) {
    const col = ed && ed.col;
    if (!col || !col.canEdit || !Array.isArray(ops) || !ops.length) return false;
    col.seq = (col.seq || 0) + 1;
    const opId = 'o' + Date.now().toString(36) + '-' + col.seq + '-' + Math.random().toString(36).slice(2, 6);
    const ok = colSend({ type: 'doc-op', docId: col.id, opId: opId, ops: ops });
    if (ok) {
      col.pending.set(opId, { localRev: ed.rev, at: Date.now() });
      if (col.pending.size > 200) { const k = col.pending.keys().next().value; col.pending.delete(k); }
    } else {
      col.joined = false;
      col.joining = false;
    }
    return ok;
  }
  function diffLines(oldLines, text) {
    const src = Array.isArray(oldLines) && oldLines.length ? oldLines : [{ id: 'l0', text: '' }];
    const newTexts = String(text == null ? '' : text).split('\n');
    const oldN = src.length, newN = newTexts.length;
    let p = 0;
    while (p < oldN && p < newN && src[p].text === newTexts[p]) p++;
    let s = 0;
    while (s < (oldN - p) && s < (newN - p) && src[oldN - 1 - s].text === newTexts[newN - 1 - s]) s++;
    const oldMid = src.slice(p, oldN - s);
    const newMid = newTexts.slice(p, newN - s);
    const ops = [];
    const out = src.slice(0, p).map((l) => ({ id: l.id, text: l.text }));
    const base = 'c' + Date.now().toString(36) + Math.floor(Math.random() * 46656).toString(36);
    const pair = Math.min(oldMid.length, newMid.length);
    for (let i = 0; i < pair; i++) {
      const id = oldMid[i].id;
      if (oldMid[i].text !== newMid[i]) ops.push({ kind: 'line-set', id: id, text: newMid[i] });
      out.push({ id: id, text: newMid[i] });
    }
    for (let i = pair; i < oldMid.length; i++) ops.push({ kind: 'line-delete', id: oldMid[i].id });
    let afterId = out.length ? out[out.length - 1].id : '';
    for (let i = pair; i < newMid.length; i++) {
      const id = base + '-' + i + '-' + Math.floor(Math.random() * 46656).toString(36);
      ops.push({ kind: 'line-insert', afterId: afterId || '', id: id, text: newMid[i] });
      out.push({ id: id, text: newMid[i] });
      afterId = id;
    }
    for (let i = oldN - s; i < oldN; i++) out.push({ id: src[i].id, text: src[i].text });
    return { ops: ops, lines: out };
  }
  function colPosToLine(lines, pos) {
    const arr = Array.isArray(lines) && lines.length ? lines : [{ id: 'l0', text: '' }];
    let total = 0;
    for (let i = 0; i < arr.length; i++) total += arr[i].text.length + (i < arr.length - 1 ? 1 : 0);
    const p = Math.max(0, Math.min(Number(pos) || 0, total));
    let rem = p;
    for (let i = 0; i < arr.length; i++) {
      const len = arr[i].text.length;
      if (rem <= len || i === arr.length - 1) {
        return { idx: i, off: Math.max(0, Math.min(rem, len)), id: arr[i].id };
      }
      rem -= len + 1;
    }
    return { idx: arr.length - 1, off: 0, id: arr[arr.length - 1].id };
  }
  function colCaptureAnchor(ta, lines) {
    if (!ta) return null;
    const val = ta.value || '';
    const arr = Array.isArray(lines) && lines.length ? lines : [{ id: 'l0', text: '' }];
    const mk = (pos) => {
      const p = Math.max(0, Math.min(Number(pos) || 0, val.length));
      const before = val.slice(0, p);
      const parts = before.split('\n');
      const idx = Math.max(0, Math.min(parts.length - 1, arr.length - 1));
      return { idx: idx, id: arr[idx] ? arr[idx].id : null, off: parts[parts.length - 1].length };
    };
    return { a: mk(ta.selectionStart || 0), b: mk(ta.selectionEnd || 0) };
  }
  function colRestoreSel(ta, lines, anchor) {
    if (!ta || !anchor) return;
    const arr = Array.isArray(lines) && lines.length ? lines : [{ id: 'l0', text: '' }];
    let ai = anchor.a && anchor.a.id ? arr.findIndex((l) => l.id === anchor.a.id) : -1;
    if (ai < 0) ai = Math.max(0, Math.min(anchor.a ? anchor.a.idx : 0, arr.length - 1));
    let bi = anchor.b && anchor.b.id ? arr.findIndex((l) => l.id === anchor.b.id) : -1;
    if (bi < 0) bi = Math.max(0, Math.min(anchor.b ? anchor.b.idx : ai, arr.length - 1));
    const posOf = (idx, off) => {
      let p = 0;
      for (let i = 0; i < idx; i++) p += arr[i].text.length + 1;
      return p + Math.max(0, Math.min(Number(off) || 0, arr[idx].text.length));
    };
    const a = posOf(ai, anchor.a ? anchor.a.off : 0);
    const b = posOf(bi, anchor.b ? anchor.b.off : 0);
    try { ta.setSelectionRange(a, Math.max(a, b)); } catch (e) {}
  }
  function collabOnLocalInput(ed) {
    const col = ed && ed.col;
    if (!col || ed.destroyed || !col.id || !col.joined || !col.canEdit) return;
    const ta = ed.ui && ed.ui.ta;
    if (!ta) return;
    const d = diffLines(col.lines, ta.value || '');
    col.lines = d.lines;
    if (d.ops.length) colSendOps(ed, d.ops);
  }
  function collabOnTitleInput(ed) {
    const col = ed && ed.col;
    if (!col || ed.destroyed || !col.id || !col.joined || !col.canEdit) return;
    if (col.titleTimer) clearTimeout(col.titleTimer);
    col.titleTimer = setTimeout(() => {
      col.titleTimer = null;
      if (ed.destroyed || !ed.col || !ed.col.joined) return;
      const title = String((ed.ui.titleIn.value || '').trim().slice(0, 120)) || 'بدون عنوان';
      colSendOps(ed, [{ kind: 'title', title: title }]);
    }, 240);
  }
  function collabOnCursor(ed) {
    const col = ed && ed.col;
    if (!col || ed.destroyed || !col.joined || !col.id || col.cursorTimer) return;
    const ta = ed.ui && ed.ui.ta;
    if (!ta) return;
    col.cursorTimer = setTimeout(() => {
      col.cursorTimer = null;
      if (ed.destroyed || !ed.col || !ed.col.joined) return;
      const lines = ed.col.lines || [];
      if (!lines.length) return;
      const pos = colPosToLine(lines, ta.selectionStart || 0);
      const key = pos.id + ':' + pos.off;
      if (key === col.lastCursorKey) return;
      col.lastCursorKey = key;
      colSend({ type: 'doc-cursor', docId: col.id, lineId: pos.id, offset: pos.off });
    }, 180);
  }
  function applyRemoteOps(ed, ops) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui || !Array.isArray(ops) || !ops.length) return;
    const ta = ui.ta;
    const oldLines = col.lines.map((l) => ({ id: l.id, text: l.text }));
    const anchor = ta ? colCaptureAnchor(ta, oldLines) : null;
    const lines = oldLines.map((l) => ({ id: l.id, text: l.text }));
    for (const raw of ops) {
      if (!raw || typeof raw !== 'object') continue;
      const kind = String(raw.kind || '');
      if (kind === 'line-set') {
        const idx = lines.findIndex((l) => l.id === String(raw.id || ''));
        if (idx >= 0) lines[idx].text = String(raw.text == null ? '' : raw.text);
      } else if (kind === 'line-insert') {
        const id = String(raw.id || '');
        if (!id || lines.some((l) => l.id === id)) continue;
        const afterId = raw.afterId == null ? '' : String(raw.afterId);
        let at;
        if (!afterId) at = 0;
        else {
          const ai = lines.findIndex((l) => l.id === afterId);
          at = ai >= 0 ? ai + 1 : lines.length;
        }
        lines.splice(at, 0, { id: id, text: String(raw.text == null ? '' : raw.text) });
      } else if (kind === 'line-delete') {
        const idx = lines.findIndex((l) => l.id === String(raw.id || ''));
        if (idx < 0) continue;
        if (lines.length === 1) lines[0] = { id: lines[0].id, text: '' };
        else lines.splice(idx, 1);
      }
    }
    col.lines = lines;
    if (ta) {
      const next = lines.map((l) => l.text).join('\n');
      if (ta.value !== next) {
        ta.value = next;
        colRestoreSel(ta, lines, anchor);
      }
    }
    if (ed.server) ed.server.markdown = lines.map((l) => l.text).join('\n');
  }
  function reconcileLines(ed, snap) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui || ed.destroyed) return;
    const prevLines = col.lines && col.lines.length ? col.lines.map((l) => ({ id: l.id, text: l.text })) : [{ id: 'l0', text: '' }];
    const anchor = ui.ta ? colCaptureAnchor(ui.ta, prevLines) : null;
    const snapLines = colNormalizeLines(snap.lines, snap.markdown || '');
    const localDirty = ed.rev > (ed.savedRev || 0) && !!col.canEdit;
    col.id = snap.docId || col.id;
    col.owner = snap.owner || col.owner;
    col.isOwner = ed.isOwner = !!col.owner && col.owner === colMyName();
    col.collaborators = Array.isArray(snap.collaborators) ? snap.collaborators.slice() : [];
    col.joined = true;
    col.joining = false;
    if (col.joinTimer) { clearTimeout(col.joinTimer); col.joinTimer = null; }
    if (col.pending) col.pending.clear();
    ed.server = Object.assign({}, ed.server || {}, {
      id: col.id, title: snap.title, markdown: snap.markdown || '', owner: col.owner,
      collaborators: col.collaborators.slice(), rev: snap.rev, updatedAt: snap.updatedAt,
    });
    if (ui.titleIn && String(ui.titleIn.value || '') !== String(snap.title || '')) {
      if (document.activeElement !== ui.titleIn || !localDirty) ui.titleIn.value = snap.title || '';
    }
    colApplyReadonly(ed, snap.canEdit !== false);
    if (localDirty) {
      /* keep unsaved local edits (e.g. offline/reconnect) and push them on top */
      const df = diffLines(snapLines, (ui.ta && ui.ta.value) || '');
      col.lines = df.lines;
      if (ui.ta) {
        const next = df.lines.map((l) => l.text).join('\n');
        if (ui.ta.value !== next) { ui.ta.value = next; colRestoreSel(ui.ta, df.lines, anchor); }
      }
      if (df.ops.length) colSendOps(ed, df.ops);
    } else {
      col.lines = snapLines;
      if (ui.ta) {
        const next = snapLines.map((l) => l.text).join('\n');
        if (ui.ta.value !== next) {
          ui.ta.value = next;
          colRestoreSel(ui.ta, snapLines, anchor);
        }
      }
      ed.savedRev = ed.rev;
      clearDraft(col.id);
      if (ui.setStatus) ui.setStatus(col.isOwner ? 'ذخیره شد' : 'همکار — ذخیره شد', 'saved');
    }
    updateDocCache({ id: col.id, owner: col.owner, title: snap.title || 'بدون عنوان', summary: snap.summary || '', createdAt: (ed.server && ed.server.createdAt) || 0, updatedAt: snap.updatedAt || Date.now() });
    if (ui.updatePreview) ui.updatePreview();
    if (col.shareSheet && col.shareSheet.refresh) col.shareSheet.refresh();
  }
  function colOnRemoteOp(ed, d) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui) return;
    if (d.by === colMyName()) return;
    const ops = Array.isArray(d.ops) ? d.ops : [];
    let newTitle = null;
    for (const op of ops) if (op && op.kind === 'title') newTitle = String(op.title == null ? '' : op.title);
    applyRemoteOps(ed, ops);
    if (ed.server && Number.isInteger(d.rev)) ed.server.rev = d.rev;
    if (newTitle != null) {
      if (document.activeElement !== ui.titleIn) {
        ui.titleIn.value = newTitle;
        if (ed.server) ed.server.title = newTitle;
      }
      updateDocCache({ id: col.id, owner: col.owner, title: newTitle, summary: d.summary || '', createdAt: (ed.server && ed.server.createdAt) || 0, updatedAt: d.updatedAt || Date.now() });
    }
    col.activity = col.activity || {};
    col.activity[d.by] = Date.now();
    colScheduleActivity(ed);
    colRenderPresence(ed);
    collabRenderRemoteCursors(ed);
    if (ui.updatePreviewSoon) ui.updatePreviewSoon();
    else if (ui.updatePreview) ui.updatePreview();
  }
  function colOnReload(ed, d) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui) return;
    const oldLines = col.lines && col.lines.length ? col.lines.map((l) => ({ id: l.id, text: l.text })) : [{ id: 'l0', text: '' }];
    const anchor = ui.ta ? colCaptureAnchor(ui.ta, oldLines) : null;
    const localDirty = ed.rev > (ed.savedRev || 0) && !!col.canEdit;
    const newLines = colNormalizeLines(d.lines, d.markdown || '');
    col.lines = newLines;
    col.owner = d.owner || col.owner;
    col.isOwner = ed.isOwner = !!col.owner && col.owner === colMyName();
    if (Array.isArray(d.collaborators)) col.collaborators = d.collaborators.slice();
    if (ed.server) Object.assign(ed.server, { title: d.title, markdown: d.markdown || '', rev: d.rev, updatedAt: d.updatedAt, collaborators: col.collaborators.slice() });
    if (document.activeElement !== ui.titleIn) ui.titleIn.value = d.title || '';
    if (col.pending) col.pending.clear();
    colResolveFlush(ed);
    if (localDirty && d.by !== colMyName()) {
      const df = diffLines(newLines, (ui.ta && ui.ta.value) || '');
      col.lines = df.lines;
      if (df.ops.length) colSendOps(ed, df.ops);
    } else {
      ed.savedRev = ed.rev;
      if (ui.ta) {
        const next = newLines.map((l) => l.text).join('\n');
        if (ui.ta.value !== next) { ui.ta.value = next; colRestoreSel(ui.ta, newLines, anchor); }
      }
      if (ui.setStatus) ui.setStatus(col.isOwner ? 'ذخیره شد' : 'همکار — ذخیره شد', 'saved');
    }
    if (ui.updatePreviewSoon) ui.updatePreviewSoon();
    else if (ui.updatePreview) ui.updatePreview();
    colRenderPresence(ed);
    collabRenderRemoteCursors(ed);
    if (col.shareSheet && col.shareSheet.refresh) col.shareSheet.refresh();
  }
  function colHandleAck(ed, d) {
    const col = ed && ed.col;
    if (!col || !col.pending) return;
    const p = col.pending.get(d.opId);
    if (!p) return;
    col.pending.delete(d.opId);
    if (d.ok) {
      if (Number.isInteger(d.rev) && ed.server) ed.server.rev = d.rev;
      ed.savedRev = Math.max(ed.savedRev || 0, p.localRev);
      if (!col.pending.size) {
        if (ed.rev <= ed.savedRev) {
          if (ed.ui && ed.ui.setStatus) ed.ui.setStatus('ذخیره شد', 'saved');
          clearDraft(col.id);
        }
        colResolveFlush(ed);
      }
    } else {
      if (ed.ui && ed.ui.setStatus) ed.ui.setStatus('ذخیره نشد — ' + (d.error || 'خطا'), 'error');
      col.pending.clear();
      col.joined = false;
      col.joining = false;
      colResolveFlush(ed);
      colJoin(ed);
    }
  }
  function colScheduleActivity(ed) {
    const col = ed && ed.col;
    if (!col) return;
    if (col.activityTimer) clearTimeout(col.activityTimer);
    col.activityTimer = setTimeout(() => {
      col.activityTimer = null;
      if (ed.destroyed || !ed.col) return;
      const now = Date.now();
      let active = false;
      for (const k of Object.keys(col.activity || {})) {
        if (now - col.activity[k] > 2600) delete col.activity[k];
        else active = true;
      }
      colRenderPresence(ed);
      if (active) colScheduleActivity(ed);
    }, 2700);
  }
  function colRenderPresence(ed) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui || !ui.livebarEl) return;
    const bar = ui.livebarEl;
    const me = colMyName();
    const users = Array.isArray(col.users) ? col.users : [];
    if (!col.joined) { bar.hidden = true; bar.textContent = ''; return; }
    const others = users.filter((u) => u && u.username && u.username !== me);
    const now = Date.now();
    const active = others.filter((u) => col.activity && (now - (col.activity[u.username] || 0) < 2600));
    bar.textContent = '';
    bar.hidden = false;
    const dot = document.createElement('span');
    dot.className = 'vx-docs-live-dot';
    dot.setAttribute('aria-hidden', 'true');
    bar.appendChild(dot);
    if (others.length) {
      const avs = document.createElement('span');
      avs.className = 'vx-docs-live-avs';
      avs.setAttribute('aria-hidden', 'true');
      for (const u of others.slice(0, 4)) {
        let node = null;
        try {
          if (typeof avatarEl === 'function') node = avatarEl({ username: u.username, displayName: u.displayName || u.username, avatar: u.avatar || null }, 'sm', { noFlags: true });
        } catch (e) { node = null; }
        if (!node) { node = document.createElement('span'); node.textContent = String(u.displayName || u.username || '?').trim().slice(0, 1) || '?'; }
        avs.appendChild(node);
      }
      bar.appendChild(avs);
    }
    const txt = document.createElement('span');
    txt.className = 'vx-docs-live-txt';
    if (!others.length) {
      const collabN = Array.isArray(col.collaborators) ? col.collaborators.length : 0;
      txt.textContent = collabN ? ('شما آنلاین هستید · ' + toFa(collabN) + ' همکار دعوت‌شده') : 'شما آخرین نفر آنلاین هستید';
    } else {
      const names = others.slice(0, 2).map((u) => u.displayName || u.username).join('، ');
      const extra = others.length > 2 ? ' و ' + toFa(others.length - 2) + ' نفر دیگر' : '';
      const b = document.createElement('b');
      b.textContent = names + extra;
      txt.appendChild(b);
      txt.appendChild(document.createTextNode(' آنلاین'));
    }
    bar.appendChild(txt);
    if (active.length) {
      const tp = document.createElement('span');
      tp.className = 'vx-docs-live-typing';
      tp.textContent = active.length === 1 ? ((active[0].displayName || active[0].username) + ' در حال ویرایش…') : (toFa(active.length) + ' نفر در حال ویرایش…');
      bar.appendChild(tp);
    } else if (!col.canEdit) {
      const ro = document.createElement('span');
      ro.className = 'vx-docs-live-typing';
      ro.textContent = 'فقط خواندنی';
      bar.appendChild(ro);
    }
  }
  function collabRenderRemoteCursors(ed) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui || !ui.cursorsEl) return;
    const layer = ui.cursorsEl;
    layer.textContent = '';
    if (!col.joined) return;
    if (ui.bodyEl && ui.bodyEl.classList.contains('mode-preview')) return;
    const me = colMyName();
    const users = (Array.isArray(col.users) ? col.users : []).filter((u) => u && u.username && u.username !== me && u.cursor && u.cursor.lineId);
    if (!users.length) return;
    const ta = ui.ta;
    if (!ta || !ta.isConnected || !ui.caretCoords) return;
    const lines = col.lines || [];
    if (!lines.length) return;
    let pr;
    try { pr = layer.getBoundingClientRect(); } catch (e) { return; }
    let count = 0;
    for (const u of users) {
      if (count >= 8) break;
      const idx = lines.findIndex((l) => l.id === u.cursor.lineId);
      if (idx < 0) continue;
      const off = Math.max(0, Math.min(Number(u.cursor.offset) || 0, lines[idx].text.length));
      let pos = off;
      for (let i = 0; i < idx; i++) pos += lines[i].text.length + 1;
      let pt;
      try { pt = ui.caretCoords(pos); } catch (e) { continue; }
      if (!pt) continue;
      const x = pt.left - pr.left;
      const y = pt.top - pr.top;
      if (y < -48 || y > pr.height + 48) continue;
      const mk = document.createElement('div');
      mk.className = 'vx-doc-rcaret is-c' + colColorIndex(u.username);
      mk.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
      mk.style.height = Math.max(14, Math.round(pt.height || 24)) + 'px';
      const lb = document.createElement('span');
      lb.className = 'vx-doc-rcaret-label';
      lb.textContent = u.displayName || u.username;
      mk.appendChild(lb);
      layer.appendChild(mk);
      count++;
    }
  }
  function openCollabSheet(host) {
    const ed = host && host.ed ? host.ed : host;
    if (!ed || ed.destroyed || !ed.col || !ed.col.id || !ed.isOwner) return null;
    const col = ed.col;
    const scrim = document.createElement('div');
    scrim.className = 'vx-docs-picker-scrim';
    scrim.setAttribute('role', 'dialog');
    scrim.setAttribute('aria-modal', 'true');
    scrim.setAttribute('aria-label', 'همکاران سند');
    const panel = document.createElement('div');
    panel.className = 'vx-docs-picker vx-docs-collab-sheet vx-docs-glass';
    const head = document.createElement('div');
    head.className = 'vx-docs-picker-head';
    const h3 = document.createElement('h3');
    h3.className = 'vx-docs-picker-title';
    h3.textContent = 'همکاران سند';
    const xBtn = document.createElement('button');
    xBtn.type = 'button';
    xBtn.className = 'vx-docs-picker-x';
    xBtn.setAttribute('aria-label', 'بستن');
    xBtn.setAttribute('title', 'بستن');
    xBtn.appendChild(iconNode('x'));
    head.appendChild(h3);
    head.appendChild(xBtn);
    const note = document.createElement('div');
    note.className = 'vx-docs-collab-note';
    note.textContent = 'همکاران می‌توانند همین سند را زنده و هم‌زمان ویرایش کنند. حداکثر ۲۰ همکار.';
    const searchWrap = document.createElement('label');
    searchWrap.className = 'vx-docs-collab-search';
    searchWrap.appendChild(iconNode('search'));
    const searchIn = document.createElement('input');
    searchIn.type = 'search';
    searchIn.placeholder = 'جستجوی کاربر برای افزودن…';
    searchIn.setAttribute('aria-label', 'جستجوی کاربر');
    searchIn.setAttribute('autocomplete', 'off');
    searchWrap.appendChild(searchIn);
    const list = document.createElement('div');
    list.className = 'vx-docs-picker-list vx-docs-collab-list';
    panel.appendChild(head);
    panel.appendChild(note);
    panel.appendChild(searchWrap);
    panel.appendChild(list);
    scrim.appendChild(panel);
    let closed = false;
    let busy = false;
    let query = '';
    let remoteUsers = [];
    let searching = false;
    let searchSeq = 0;
    let searchTimer = null;
    let sheetObj = null;

    const ownerName = () => {
      const owner = (ed.col && ed.col.owner) || col.owner || colMyName();
      if (owner === colMyName()) return 'شما';
      const u = colUserInfo(owner);
      return (u && (u.displayName || u.username)) || owner || 'نویسنده';
    };
    const ownerAvatar = () => {
      const owner = (ed.col && ed.col.owner) || col.owner || colMyName();
      return colAvatarNode({ username: owner, displayName: owner === colMyName() ? 'شما' : ((colUserInfo(owner) || {}).displayName || owner) });
    };
    function colAvatarNode(u) {
      try {
        if (typeof avatarEl === 'function') {
          const a = avatarEl({ username: u.username, displayName: u.displayName || u.username, avatar: u.avatar || null }, 'sm', { noFlags: true });
          a.classList.add('vx-docs-collab-av');
          return a;
        }
      } catch (e) {}
      const d = document.createElement('span');
      d.className = 'vx-docs-collab-av vx-docs-collab-initial';
      d.textContent = String(u.displayName || u.username || '?').trim().slice(0, 1) || '?';
      return d;
    }
    const currentMembers = () => {
      const src = ed.col && Array.isArray(ed.col.collaborators) ? ed.col.collaborators : [];
      return src.filter((u) => u && u !== ((ed.col && ed.col.owner) || ''));
    };
    const saveMembers = async (next, okMsg) => {
      if (busy) return;
      busy = true;
      try {
        const r = await api('/api/docs/' + encodeURIComponent(col.id) + '/collab', { method: 'PUT', body: JSON.stringify({ usernames: next }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.doc) throw new Error((d && d.error) || 'ذخیرهٔ همکاران ناموفق بود');
        col.collaborators = Array.isArray(d.doc.collaborators) ? d.doc.collaborators.slice() : next.slice();
        if (ed.server) ed.server.collaborators = col.collaborators.slice();
        if (okMsg) say(okMsg);
        if (col.shareSheet && col.shareSheet.refresh) col.shareSheet.refresh();
        colRenderPresence(ed);
      } catch (e) {
        say((e && e.message) || 'ذخیرهٔ همکاران ناموفق بود');
      } finally {
        busy = false;
        render();
      }
    };
    const buildRow = (u, sub, actionLabel, onAction, actionIcon) => {
      const row = document.createElement('div');
      row.className = 'vx-docs-picker-row vx-docs-collab-row';
      row.appendChild(colAvatarNode(u));
      const txt = document.createElement('span');
      txt.className = 'vx-docs-collab-txt';
      const nm = document.createElement('span');
      nm.className = 'vx-docs-collab-name';
      nm.setAttribute('dir', 'auto');
      nm.textContent = u.displayName || u.username;
      const sb = document.createElement('span');
      sb.className = 'vx-docs-collab-sub';
      sb.textContent = sub || '';
      txt.appendChild(nm);
      txt.appendChild(sb);
      row.appendChild(txt);
      if (actionLabel) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'vx-docs-collab-remove';
        b.setAttribute('aria-label', actionLabel);
        b.setAttribute('title', actionLabel);
        b.disabled = busy;
        b.appendChild(iconNode(actionIcon || 'x'));
        b.addEventListener('click', onAction);
        row.appendChild(b);
      }
      return row;
    };
    const render = () => {
      if (closed) return;
      list.textContent = '';
      const members = currentMembers();
      const secOwner = document.createElement('div');
      secOwner.className = 'vx-docs-collab-sec';
      secOwner.textContent = 'نویسنده';
      list.appendChild(secOwner);
      const meOwner = (ed.col && ed.col.owner) === colMyName();
      list.appendChild(buildRow({ username: (ed.col && ed.col.owner) || '', displayName: ownerName() }, meOwner ? 'نویسنده — ویرایش کامل' : 'نویسنده سند', '', null, ''));
      if (members.length) {
        const secM = document.createElement('div');
        secM.className = 'vx-docs-collab-sec';
        secM.textContent = 'همکاران (' + toFa(members.length) + ')';
        list.appendChild(secM);
        for (const un of members) {
          const u = colUserInfo(un) || { username: un, displayName: un };
          const nm = u.displayName || u.username || un;
          list.appendChild(buildRow(u, 'ویرایش زنده', 'حذف همکار: ' + nm, () => {
            saveMembers(currentMembers().filter((x) => x !== un), 'همکار حذف شد: ' + nm);
          }, 'x'));
        }
      }
      const q = query.trim().toLowerCase();
      const s = appState();
      const merged = [];
      const seenU = {};
      const pushU = (u) => {
        if (!u || !u.username || seenU[u.username]) return;
        seenU[u.username] = 1;
        merged.push(u);
      };
      if (s && Array.isArray(s.users)) s.users.forEach(pushU);
      if (Array.isArray(remoteUsers)) remoteUsers.forEach(pushU);
      const me = colMyName();
      const ownerUn = (ed.col && ed.col.owner) || '';
      const cands = merged.filter((u) => {
        if (!u || !u.username || u.banned) return false;
        if (u.username === me || u.username === ownerUn || members.includes(u.username)) return false;
        if (!q) return true;
        return String(u.username).toLowerCase().indexOf(q) !== -1 || String(u.displayName || '').toLowerCase().indexOf(q) !== -1;
      });
      const secA = document.createElement('div');
      secA.className = 'vx-docs-collab-sec';
      secA.textContent = 'افزودن همکار';
      list.appendChild(secA);
      if (!cands.length) {
        const empty = document.createElement('div');
        empty.className = 'vx-docs-picker-empty';
        empty.textContent = searching ? 'در حال جستجو…' : (q ? 'کاربری پیدا نشد' : 'نام کاربری یا نام کاربر را جستجو کنید');
        list.appendChild(empty);
      } else {
        for (const u of cands.slice(0, 60)) {
          const nm = u.displayName || u.username;
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'vx-docs-picker-row vx-docs-collab-row';
          row.disabled = busy;
          row.appendChild(colAvatarNode(u));
          const txt = document.createElement('span');
          txt.className = 'vx-docs-collab-txt';
          const n1 = document.createElement('span');
          n1.className = 'vx-docs-collab-name';
          n1.setAttribute('dir', 'auto');
          n1.textContent = nm;
          const n2 = document.createElement('span');
          n2.className = 'vx-docs-collab-sub';
          n2.setAttribute('dir', 'ltr');
          n2.textContent = '@' + u.username;
          txt.appendChild(n1);
          txt.appendChild(n2);
          row.appendChild(txt);
          const hint = document.createElement('span');
          hint.className = 'vx-docs-picker-hint';
          hint.textContent = 'افزودن';
          row.appendChild(hint);
          row.setAttribute('aria-label', 'افزودن همکار: ' + nm);
          row.addEventListener('click', () => {
            if (busy) return;
            if (currentMembers().length >= 20) { say('حداکثر ۲۰ همکار مجاز است'); return; }
            saveMembers(currentMembers().concat([u.username]), 'همکار اضافه شد: ' + nm);
          });
          list.appendChild(row);
        }
      }
      paintIcons(panel);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') trapTab(e, panel);
    };
    const close = () => {
      if (closed) return;
      closed = true;
      searchSeq++;
      if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
      document.removeEventListener('keydown', onKey, true);
      scrim.remove();
      if (ed.col && ed.col.shareSheet === sheetObj) ed.col.shareSheet = null;
      if (ed.picker === sheetObj) ed.picker = null;
    };
    const runSearch = () => {
      if (closed) return;
      searchTimer = null;
      const q = query.trim();
      const seq = ++searchSeq;
      if (!q) { searching = false; remoteUsers = []; render(); return; }
      searching = true;
      render();
      api('/api/users/search?q=' + encodeURIComponent(q)).then((r) => r.json().catch(() => ({}))).then((d) => {
        if (closed || seq !== searchSeq) return;
        searching = false;
        remoteUsers = Array.isArray(d.users) ? d.users.filter((u) => u && !u.banned) : [];
        render();
      }).catch(() => {
        if (closed || seq !== searchSeq) return;
        searching = false;
        render();
      });
    };
    sheetObj = { close: close, el: scrim, refresh: () => { if (!closed) render(); } };
    xBtn.onclick = close;
    scrim.addEventListener('click', (e) => { if (e.target === scrim) close(); });
    searchIn.addEventListener('input', () => {
      query = searchIn.value || '';
      remoteUsers = [];
      searching = !!query.trim();
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(runSearch, 220);
      render();
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(scrim);
    col.shareSheet = sheetObj;
    ed.picker = sheetObj;
    render();
    paintIcons(scrim);
    setTimeout(() => { try { if (!closed) searchIn.focus(); } catch (e) {} }, 30);
    return sheetObj;
  }
  function onSocketOpen() {
    const ed = C.activeEd;
    const col = ed && ed.col;
    if (!ed || ed.destroyed || !col || !col.id) return;
    col.joined = false;
    col.joining = false;
    if (col.pending) col.pending.clear();
    colResolveFlush(ed);
    colJoin(ed);
  }
  function onSocketClose() {
    const ed = C.activeEd;
    const col = ed && ed.col;
    if (!ed || ed.destroyed || !col) return;
    if (col.joinTimer) { clearTimeout(col.joinTimer); col.joinTimer = null; }
    col.joined = false;
    col.joining = false;
    if (col.pending) col.pending.clear();
    colResolveFlush(ed);
    colUpdateShareBtn(ed);
    colRenderPresence(ed);
    collabRenderRemoteCursors(ed);
  }
  function onSocketMessage(d) {
    if (!d || typeof d !== 'object') return;
    const type = String(d.type || '');
    const docId = String(d.docId || '');
    const ed = C.activeEd;
    if (type === 'doc-deleted') {
      if (ed && !ed.destroyed && ed.col && ed.col.id === docId) {
        say('این سند حذف شد');
        try { if (ed.ui && ed.ui.closeEditor) ed.ui.closeEditor(); } catch (e) {}
      }
      return;
    }
    if (!ed || ed.destroyed || !ed.col || !docId || ed.col.id !== docId) return;
    const col = ed.col;
    if (type === 'doc-snapshot') {
      col.joining = false;
      if (col.joinTimer) { clearTimeout(col.joinTimer); col.joinTimer = null; }
      reconcileLines(ed, d);
      colRenderPresence(ed);
      collabRenderRemoteCursors(ed);
      return;
    }
    if (type === 'doc-op') { colOnRemoteOp(ed, d); return; }
    if (type === 'doc-ack') { colHandleAck(ed, d); return; }
    if (type === 'doc-presence') {
      col.users = Array.isArray(d.users) ? d.users : [];
      colRenderPresence(ed);
      collabRenderRemoteCursors(ed);
      return;
    }
    if (type === 'doc-reload') { colOnReload(ed, d); return; }
    if (type === 'doc-members') {
      col.collaborators = Array.isArray(d.collaborators) ? d.collaborators.slice() : [];
      col.owner = d.owner || col.owner;
      col.isOwner = ed.isOwner = !!col.owner && col.owner === colMyName();
      if (ed.server) ed.server.collaborators = col.collaborators.slice();
      colUpdateShareBtn(ed);
      colRenderPresence(ed);
      if (col.shareSheet && col.shareSheet.refresh) col.shareSheet.refresh();
      return;
    }
    if (type === 'doc-role') {
      if (Array.isArray(d.collaborators)) col.collaborators = d.collaborators.slice();
      if (ed.server) ed.server.collaborators = col.collaborators.slice();
      colApplyReadonly(ed, !!d.canEdit);
      colUpdateShareBtn(ed);
      colRenderPresence(ed);
      if (col.shareSheet && col.shareSheet.refresh) col.shareSheet.refresh();
      return;
    }
    if (type === 'doc-revoked') {
      col.joined = false;
      col.joining = false;
      col.users = [];
      if (col.pending) col.pending.clear();
      colApplyReadonly(ed, false);
      colResolveFlush(ed);
      if (col.shareSheet && col.shareSheet.close) { try { col.shareSheet.close(); } catch (e) {} }
      say('دسترسی ویرایش این سند برداشته شد');
      colRenderPresence(ed);
      collabRenderRemoteCursors(ed);
      return;
    }
    if (type === 'doc-error') {
      col.joining = false;
      col.joined = false;
      if (d.error) {
        try { if (ed.ui && ed.ui.setStatus) ed.ui.setStatus(d.error, 'error'); } catch (e) {}
        say(d.error);
      }
      colRenderPresence(ed);
      colResolveFlush(ed);
      return;
    }
  }
  function debugState() {
    const ed = C.activeEd;
    if (!ed || !ed.col) return { active: false };
    const col = ed.col;
    return {
      active: true, id: col.id, joined: !!col.joined, canEdit: !!col.canEdit,
      isOwner: !!col.isOwner, pending: col.pending ? col.pending.size : 0,
      lines: col.lines ? col.lines.length : 0, rev: ed.server && ed.server.rev,
      users: (col.users || []).map((u) => ({ username: u.username, canEdit: !!u.canEdit, cursor: u.cursor || null })),
      collaborators: (col.collaborators || []).slice(),
      savedRev: ed.savedRev, revLocal: ed.rev,
      text: (ed.ui && ed.ui.ta && ed.ui.ta.value) || '',
    };
  }

  C.attachCollab = collabAttach;
  C.reconcileLines = reconcileLines;
  C.applyRemoteOps = applyRemoteOps;
  C.onSocketMessage = onSocketMessage;
  C.onSocketOpen = onSocketOpen;
  C.onSocketClose = onSocketClose;
  C.openCollabSheet = openCollabSheet;
  C.debugState = debugState;
  C.leave = collabLeave;
  window.VXDocCollab = C;

  window.VXDocs = D;
})();
