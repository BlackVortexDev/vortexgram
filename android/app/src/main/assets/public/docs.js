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
    const row = {
      id: doc.id, owner: doc.owner, title: doc.title || 'بدون عنوان', summary: doc.summary || '',
      createdAt: doc.createdAt || 0, updatedAt: doc.updatedAt || 0,
      canEdit: doc.canEdit !== undefined ? !!doc.canEdit : undefined,
      groupId: doc.groupId || null, groupName: doc.groupName || null,
      groupShared: !!doc.groupShared, isOwner: doc.isOwner !== undefined ? !!doc.isOwner : undefined,
      commentCount: Number(doc.commentCount) || 0, versionCount: Number(doc.versionCount) || 0,
    };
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
    if (doc.groupShared || doc.groupId) metaBits.push(doc.groupName ? ('گروه: ' + doc.groupName) : 'سند گروهی');
    if (doc.canEdit === false) metaBits.push('فقط خواندنی');
    if (doc.commentCount) metaBits.push('نظر: ' + toFa(doc.commentCount));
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
      + '<input type="text" class="vx-docs-title-input" dir="auto" maxlength="120" placeholder="عنوان سند…" aria-label="عنوان سند" autocomplete="off" spellcheck="false" />'
      + '</div>'
      + '<div class="vx-docs-trailing">'
      + '<button type="button" class="vx-docs-circle vx-docs-glass" data-act="more" aria-label="گزینه‌های بیشتر سند" title="بیشتر" aria-haspopup="menu" aria-expanded="false">' + icn('more-horizontal') + '</button>'
      + '</div>'
      + '</header>'
      + '<div class="vx-docs-aux" hidden>'
      + '<button type="button" class="vx-docs-circle vx-docs-glass" data-act="share" aria-label="اشتراک و دعوت همکاران" title="اشتراک و دعوت" hidden>' + icn('user-plus') + '</button>'
      + '<button type="button" class="vx-docs-circle" data-act="history" aria-label="تاریخچهٔ نسخه‌ها" title="تاریخچهٔ نسخه‌ها" hidden></button>'
      + '<button type="button" class="vx-docs-circle" data-act="comments" aria-label="نظرات" title="نظرات" hidden></button>'
      + '<button type="button" class="vx-docs-circle" data-act="send" aria-label="ارسال به چت" title="ارسال به چت" hidden></button>'
      + '</div>'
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
    const historyBtn = el.querySelector('[data-act="history"]');
    const commentsBtn = el.querySelector('[data-act="comments"]');
    const sendBtn = el.querySelector('[data-act="send"]');
    const moreBtn = el.querySelector('[data-act="more"]');
    const modesEl = el.querySelector('.vx-docs-modes');
    const livebarEl = el.querySelector('.vx-docs-livebar');
    const cursorsEl = el.querySelector('.vx-doc-cursors');
    const writePane = el.querySelector('.vx-docs-write-pane');

    const ed = {
      el: el, id: editingId, server: null, owner: true, isOwner: true, canEdit: true,
      rev: 0, savedRev: 0,
      saveTimer: null, busy: false, busyPromise: null, queued: false,
      mode: window.innerWidth >= 860 ? 'split' : 'write',
      destroyed: false, picker: null, slash: null, mirror: null, prevTimer: null,
      col: null, ui: null, inlineComments: null,
      snapshotTimer: null, snapshotDirty: false, snapshotBusy: false, lastSnapshotAt: 0,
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
      const readOnly = !!ed.id && (!ed.owner || !!(ed.col && ed.col.canEdit === false));
      const eff = readOnly ? 'preview' : ((ed.mode === 'split' && narrow) ? 'write' : ed.mode);
      bodyEl.classList.remove('mode-write', 'mode-preview', 'mode-split');
      bodyEl.classList.add('mode-' + eff);
      if (modesEl) modesEl.hidden = readOnly;
      el.querySelectorAll('.vx-docs-mode').forEach((b) => {
        const on = b.dataset.mode === eff;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.classList.toggle('is-active', on);
        if (readOnly && (b.dataset.mode === 'write' || b.dataset.mode === 'split')) b.hidden = true;
      });
      if (eff !== 'write') updatePreview();
    };

    /* preview */
    const updatePreview = () => {
      if (ed.destroyed || !previewEl.isConnected) return;
      const html = renderMarkdown(ta.value || '');
      previewEl.innerHTML = html || '<p class="vx-md-empty" dir="auto">هنوز متنی ننوشته‌اید…</p>';
      try { if (ed.inlineComments) ed.inlineComments.decorate(); } catch (e) {}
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

    /* Auto snapshots: 30s idle after edits, at most one every 5 minutes. */
    const SNAP_IDLE_MS = 30000, SNAP_MIN_MS = 5 * 60 * 1000;
    const clearSnapTimer = () => {
      if (ed.snapshotTimer) { clearTimeout(ed.snapshotTimer); ed.snapshotTimer = null; }
    };
    const runAutoSnapshot = async () => {
      if (ed.destroyed || !ed.owner || !ed.id || ed.snapshotBusy || !ed.snapshotDirty) return;
      if (!isOnline()) return;
      const now = Date.now();
      if (ed.lastSnapshotAt && (now - ed.lastSnapshotAt) < SNAP_MIN_MS) { scheduleAutoSnapshot(); return; }
      ed.snapshotBusy = true;
      const revAt = ed.rev;
      try {
        try { await flushSave(); } catch (e) {}
        if (ed.destroyed || !ed.id || !ed.owner) return;
        const r = await api('/api/docs/' + encodeURIComponent(ed.id) + '/snapshots', { method: 'POST', body: JSON.stringify({}) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) throw new Error((d && d.error) || 'ثبت نسخهٔ خودکار ناموفق بود');
        if (d.skipped) {
          const nextAt = Number(d.nextAt) || 0;
          if (nextAt > SNAP_MIN_MS) ed.lastSnapshotAt = nextAt - SNAP_MIN_MS;
        } else {
          ed.lastSnapshotAt = Number(d.lastAutoAt) || Date.now();
          if (ed.rev === revAt) ed.snapshotDirty = false;
          if (ed.server) ed.server.versionCount = Number(d.versionCount) || (Number(ed.server.versionCount) || 0) + 1;
          if (ed.col && ed.col.historySheet && ed.col.historySheet.refresh) { try { ed.col.historySheet.refresh(); } catch (e) {} }
          if (ed.ui && ed.ui.setStatus && !ed.destroyed) ed.ui.setStatus(ed.isOwner ? 'ذخیره شد · نسخهٔ خودکار' : 'همکار — ذخیره شد', 'saved');
        }
      } catch (e) { /* silent; the next edit will retry */ }
      finally { ed.snapshotBusy = false; }
    };
    const scheduleAutoSnapshot = () => {
      if (ed.destroyed || !ed.owner) return;
      clearSnapTimer();
      const now = Date.now();
      const waitMin = ed.lastSnapshotAt ? Math.max(0, SNAP_MIN_MS - (now - ed.lastSnapshotAt)) : 0;
      ed.snapshotTimer = setTimeout(() => {
        ed.snapshotTimer = null;
        runAutoSnapshot();
      }, Math.max(SNAP_IDLE_MS, waitMin));
    };
    const markSnapshotDirty = () => {
      if (ed.destroyed || !ed.owner) return;
      ed.snapshotDirty = true;
      scheduleAutoSnapshot();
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
      markSnapshotDirty();
      updatePreviewSoon();
      updateSlash();
      try { collabOnLocalInput(ed); } catch (e) {}
      try { collabOnCursor(ed); } catch (e) {}
    };
    const syncTitleTip = () => { try { titleIn.title = String(titleIn.value || ''); } catch (e) {} };
    const onTitleInput = () => {
      if (ed.destroyed) return;
      syncTitleTip();
      ed.rev++;
      if (!(ed.col && ed.col.joined)) writeDraft(ed.id, titleIn.value, ta.value);
      setStatus('در حال ذخیره…', 'saving');
      scheduleSave(900);
      markSnapshotDirty();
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
      clearSnapTimer();
      if (ed.inlineComments) { try { ed.inlineComments.destroy(); } catch (e) {} ed.inlineComments = null; }
      if (ed.owner && (ed.id || hasContent()) && (ed.rev > ed.savedRev)) {
        try { if (hasContent()) saveNow(); } catch (e) {}
      }
      try { collabLeave(ed); } catch (e) {}
      if (ed.picker) { try { ed.picker.close(); } catch (e) {} ed.picker = null; }
      try { if (ed.col && ed.col.historySheet && ed.col.historySheet.close) ed.col.historySheet.close(); } catch (e) {}
      try { if (ed.col && ed.col.commentsSheet && ed.col.commentsSheet.close) ed.col.commentsSheet.close(); } catch (e) {}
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
        if (ed.picker) { e.preventDefault(); try { ed.picker.close(); } catch (err) {} ed.picker = null; return; }
        if (ed.inlineComments && ed.inlineComments.isOpen && ed.inlineComments.isOpen()) { e.preventDefault(); ed.inlineComments.close(); return; }
        if (ed.slash) { e.preventDefault(); hideSlash(); return; }
        e.preventDefault();
        closeEditor();
        return;
      }
      if (e.key === 'Tab') trapTab(e, el);
    });
    el.querySelector('[data-act="back"]').onclick = closeEditor;
    sendBtn.onclick = async () => {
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
    const docFileName = () => (String((titleIn.value || (ed.server && ed.server.title) || 'document').trim()).replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'document');
    const exportMarkdown = () => {
      downloadFile(docFileName() + '.md', ta.value || '', 'text/markdown;charset=utf-8');
      say('فایل Markdown دانلود شد');
    };
    const copyMarkdown = async () => {
      const ok = await copyToClipboard(ta.value || '');
      say(ok ? 'متن سند کپی شد' : 'کپی ممکن نشد');
    };
    const openMoreMenu = () => {
      if (ed.destroyed) return;
      const hasId = !!(ed.id || (ed.col && ed.col.id));
      let unresolved = 0;
      if (ed.col) {
        if (Array.isArray(ed.col.comments) && ed.col.comments.length) unresolved = ed.col.comments.filter((c) => c && !c.resolved).length;
        else unresolved = Number(ed.col.commentCount) || 0;
      }
      const items = [];
      if (ed.isOwner) {
        items.push({ id: 'share', icon: 'user-plus', label: 'همکاران و دعوت', disabled: !hasId, onSelect: () => { try { shareBtn.click(); } catch (e) {} } });
      }
      if (hasId) {
        items.push({ id: 'history', icon: 'history', label: 'تاریخچهٔ نسخه‌ها', onSelect: () => { if (ed.picker) return; try { ed.picker = openHistorySheet(ed); } catch (e) {} } });
        items.push({ id: 'comments', icon: 'message-square', label: unresolved ? ('نظرات (' + toFa(unresolved) + ')') : 'نظرات', onSelect: () => { if (ed.picker) return; try { ed.picker = openCommentsSheet(ed); } catch (e) {} } });
      }
      items.push({ id: 'export-md', icon: 'download', label: 'خروجی Markdown', separatorBefore: items.length > 0, disabled: !String(ta.value || '').trim(), onSelect: exportMarkdown });
      items.push({ id: 'export-pdf', icon: 'printer', label: 'خروجی PDF / چاپ', onSelect: () => { try { window.print(); } catch (e) {} } });
      items.push({ id: 'export-copy', icon: 'copy', label: 'کپی متن', disabled: !String(ta.value || '').trim(), onSelect: copyMarkdown });
      items.push({ id: 'send', icon: 'send', label: 'ارسال به چت', separatorBefore: true, onSelect: () => { try { sendBtn.click(); } catch (e) {} } });
      try {
        const closeMenu = () => { try { moreBtn.setAttribute('aria-expanded', 'false'); } catch (e) {} };
        moreBtn.setAttribute('aria-expanded', 'true');
        const extra = { onClose: closeMenu };
        if (typeof vxMenu === 'function') vxMenu(moreBtn, items, 'گزینه‌های بیشتر سند', extra);
        else if (window.VXMenu && VXMenu.open) VXMenu.open(Object.assign({ anchor: moreBtn, items: items, ariaLabel: 'گزینه‌های بیشتر سند' }, extra));
      } catch (e) {}
    };
    moreBtn.onclick = openMoreMenu;

    const onOnlineEd = () => {
      if (ed.destroyed || !ed.owner) return;
      if (ed.rev > ed.savedRev) saveNow();
    };
    window.addEventListener('online', onOnlineEd);

    shareBtn.onclick = () => {
      if (!ed.id || !ed.isOwner || ed.picker || ed.destroyed) return;
      try { ed.picker = openCollabSheet(ed); } catch (e) {}
    };
    historyBtn.onclick = () => {
      if (!(ed.id || (ed.col && ed.col.id)) || ed.destroyed) return;
      if (ed.picker) return;
      try { ed.picker = openHistorySheet(ed); } catch (e) {}
    };
    commentsBtn.onclick = () => {
      if (!(ed.id || (ed.col && ed.col.id)) || ed.destroyed) return;
      if (ed.picker) return;
      try { ed.picker = openCommentsSheet(ed); } catch (e) {}
    };

    ed.ui = {
      ta: ta, titleIn: titleIn, previewEl: previewEl, statusEl: statusEl,
      toolbarEl: toolbarEl, bodyEl: bodyEl, livebarEl: livebarEl,
      cursorsEl: cursorsEl, writePane: writePane, shareBtn: shareBtn,
      historyBtn: historyBtn, commentsBtn: commentsBtn, sendBtn: sendBtn,
      moreBtn: moreBtn, modesEl: modesEl, openMoreMenu: openMoreMenu,
      exportMarkdown: exportMarkdown, copyMarkdown: copyMarkdown,
      setStatus: setStatus, updatePreview: updatePreview, updatePreviewSoon: updatePreviewSoon,
      updateSlash: updateSlash, caretCoords: caretCoords, applyMode: applyMode,
      scheduleSave: scheduleSave, closeEditor: closeEditor,
    };
    try {
      ed.inlineComments = colCreateInlineComments({
        ed: ed,
        article: previewEl,
        writeHost: writePane,
        docId: () => ed.col && ed.col.id ? ed.col.id : ed.id,
        getMarkdown: () => ta.value || '',
        getComments: () => (ed.col && Array.isArray(ed.col.comments)) ? ed.col.comments : [],
        applyComments: (comments) => colApplyComments(ed, comments),
        canEdit: () => !!(ed.col ? ed.col.canEdit : ed.owner),
        canModerate: () => !!(ed.col && (ed.col.canEdit || ed.col.isOwner)),
        isActive: () => !ed.destroyed && el.isConnected,
        getHostVisible: () => previewEl.offsetParent !== null && previewEl.getClientRects().length > 0,
        getTextarea: () => ta,
        caretCoords: caretCoords,
        paragraphAtPos: (pos) => colParagraphIndexAt(ta.value || '', pos),
      });
    } catch (e) { ed.inlineComments = null; }
    ed.ui.inlineComments = ed.inlineComments;
    if (sendBtn) sendBtn.hidden = true;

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
        if (!ed.owner) {
          /* Read-only role: only the reader opens (no write tab, no toolbar). */
          ed.destroyed = true;
          clearSnapTimer();
          if (ed.saveTimer) { clearTimeout(ed.saveTimer); ed.saveTimer = null; }
          if (ed.prevTimer) { clearTimeout(ed.prevTimer); ed.prevTimer = null; }
          if (ed.inlineComments) { try { ed.inlineComments.destroy(); } catch (e2) {} ed.inlineComments = null; }
          try { collabLeave(ed); } catch (e2) {}
          window.removeEventListener('resize', onResize);
          window.removeEventListener('online', onOnlineEd);
          el.remove();
          if (activeOverlay && activeOverlay.el === el) activeOverlay = null;
          D.openReader(editingId);
          return;
        }
        titleIn.value = d.doc.title || '';
        ta.value = d.doc.markdown || '';
        syncTitleTip();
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
        syncTitleTip();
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
    return h % 6;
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
        destroyed: false, shareSheet: null, historySheet: null, commentsSheet: null,
        groupId: null, groupName: null, groupRole: null,
        comments: [], commentCount: 0,
        yjs: false, ydoc: null, ytext: null, awareness: null, ySynced: false, yPendingPos: null,
      };
    }
    return ed.col;
  }
  function colUpdateShareBtn(ed) {
    const ui = ed && ed.ui;
    if (!ui || !ui.shareBtn) return;
    ui.shareBtn.hidden = !(ed.isOwner && ed.col && ed.col.id);
  }
  function colUpdateAuxButtons(ed) {
    const ui = ed && ed.ui;
    if (!ui) return;
    const hasId = !!(ed.id || (ed.col && ed.col.id));
    if (ui.historyBtn) ui.historyBtn.hidden = !hasId;
    let n = 0;
    if (ed.col) {
      if (Array.isArray(ed.col.comments) && ed.col.comments.length) n = ed.col.comments.filter((c) => c && !c.resolved).length;
      else n = Number(ed.col.commentCount) || 0;
    }
    if (ui.commentsBtn) {
      ui.commentsBtn.hidden = !hasId;
      try { ui.commentsBtn.dataset.count = n > 0 ? toFa(n) : ''; } catch (e) {}
    }
    if (ui.moreBtn) {
      try { ui.moreBtn.dataset.count = n > 0 ? toFa(n) : ''; } catch (e) {}
      ui.moreBtn.hidden = false;
    }
  }
  /* ── Stage 15: Yjs binding + awareness (local vendor bundle, JSON-framed) ── */
  function colYBundle() { return window.VXYjs || null; }
  function colBytesToB64(u8) {
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + chunk)));
    }
    return btoa(s);
  }
  function colB64ToBytes(str) {
    const bin = atob(String(str || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function colYEncodeUpdateFrame(update) {
    const B = colYBundle();
    const enc = B.encoding.createEncoder();
    B.encoding.writeVarUint(enc, 0);
    B.syncProtocol.writeUpdate(enc, update);
    return B.encoding.toUint8Array(enc);
  }
  function colYEncodeSyncStep1(ydoc) {
    const B = colYBundle();
    const enc = B.encoding.createEncoder();
    B.encoding.writeVarUint(enc, 0);
    B.syncProtocol.writeSyncStep1(enc, ydoc);
    return B.encoding.toUint8Array(enc);
  }
  function colYEncodeAwarenessFrame(payload) {
    const B = colYBundle();
    const enc = B.encoding.createEncoder();
    B.encoding.writeVarUint(enc, 1);
    B.encoding.writeVarUint8Array(enc, payload);
    return B.encoding.toUint8Array(enc);
  }
  function colYDestroy(ed) {
    const col = ed && ed.col;
    if (!col) return;
    if (col.ySendTimer) { clearTimeout(col.ySendTimer); col.ySendTimer = null; }
    if (col.yRetryTimer) { clearTimeout(col.yRetryTimer); col.yRetryTimer = null; }
    col.yUnsentBefore = null; col.yRetryBase = null;
    try { if (col.awareness && col.awareness.destroy) col.awareness.destroy(); } catch (e) {}
    try { if (col.ydoc && col.ydoc.destroy) col.ydoc.destroy(); } catch (e) {}
    col.awareness = null; col.ydoc = null; col.ytext = null;
    col.yjs = false; col.ySynced = false; col.yPendingPos = null;
  }
  function colYLocalUser(ed) {
    const col = ed && ed.col;
    const me = colMyName();
    const s = appState();
    const self = (s && s.me && s.me.username === me) ? s.me : {};
    const info = colUserInfo(me) || self || {};
    return { username: me, name: info.displayName || me, color: colColorIndex(me), canEdit: !!(col && col.canEdit) };
  }
  function colSyncYLocalUser(ed) {
    const col = ed && ed.col;
    if (!col || !col.yjs || !col.awareness) return;
    try {
      const cur = col.awareness.getLocalState() || {};
      col.awareness.setLocalState({ user: colYLocalUser(ed), cursor: cur.cursor || null });
      colYSendAwareness(ed);
    } catch (e) {}
  }
  function colYSendAwareness(ed) {
    const col = ed && ed.col;
    const B = colYBundle();
    if (!col || !col.yjs || !col.awareness || !col.ydoc || !B || !col.joined) return;
    try {
      const payload = B.awarenessProtocol.encodeAwarenessUpdate(col.awareness, [col.ydoc.clientID]);
      if (!payload || !payload.length) return;
      colSend({ type: 'doc-y', docId: col.id, data: colBytesToB64(colYEncodeAwarenessFrame(payload)) });
    } catch (e) {}
  }
  function colYUpdateLocalCursor(ed) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    const B = colYBundle();
    if (!col || !ui || !col.yjs || !col.awareness || !col.ytext || !B) return;
    const ta = ui.ta;
    if (!ta) return;
    try {
      const len = col.ytext.length;
      const start = Math.max(0, Math.min(Number(ta.selectionStart) || 0, len));
      const end = Math.max(start, Math.min(Number(ta.selectionEnd) || 0, len));
      const a = B.Y.createRelativePositionFromTypeIndex(col.ytext, start, 0);
      const h = B.Y.createRelativePositionFromTypeIndex(col.ytext, end, 0);
      col.awareness.setLocalState({
        user: colYLocalUser(ed),
        cursor: { anchor: JSON.parse(JSON.stringify(a)), head: JSON.parse(JSON.stringify(h)) },
      });
      colYSendAwareness(ed);
    } catch (e) {}
  }
  function colYFlushSend(ed) {
    const col = ed && ed.col;
    const B = colYBundle();
    if (!col || !col.yjs || !col.ydoc || !B) return true;
    if (col.ySendTimer) { clearTimeout(col.ySendTimer); col.ySendTimer = null; }
    if (!col.yUnsentBefore) return true;
    if (!col.joined) return false;
    const before = col.yUnsentBefore;
    col.yUnsentBefore = null;
    let upd = null;
    try { upd = B.Y.encodeStateAsUpdate(col.ydoc, before); } catch (e) { return true; }
    if (!upd || !upd.length) return true;
    if (upd.length > 200 * 1024) { col.yUnsentBefore = before; return false; }
    col.seq = (col.seq || 0) + 1;
    col.ySeq = (col.ySeq || 0) + 1;
    const ySeq = col.ySeq;
    const opId = 'y' + Date.now().toString(36) + '-' + col.seq + '-' + Math.random().toString(36).slice(2, 6);
    const ok = colSend({ type: 'doc-y', docId: col.id, opId: opId, data: colBytesToB64(colYEncodeUpdateFrame(upd)) });
    if (ok) {
      col.pending.set(opId, { localRev: ed.rev, at: Date.now(), yBefore: before, ySeq: ySeq });
      if (col.pending.size > 200) { const k = col.pending.keys().next().value; col.pending.delete(k); }
    } else {
      col.yUnsentBefore = before;
      col.joined = false;
      col.joining = false;
    }
    return ok;
  }
  function colYScheduleFlush(ed, delay) {
    const col = ed && ed.col;
    if (!col) return;
    if (col.ySendTimer) return;
    col.ySendTimer = setTimeout(() => {
      col.ySendTimer = null;
      if (ed.destroyed || !ed.col || ed.col !== col) return;
      colYFlushSend(ed);
    }, typeof delay === 'number' ? delay : 140);
  }
  function colYPushLocalText(ed, localText) {
    const col = ed && ed.col;
    const B = colYBundle();
    if (!col || !col.yjs || !col.ydoc || !col.ytext || !B) return false;
    const next = String(localText == null ? '' : localText);
    const prev = col.ytext.toString();
    if (next === prev) return true;
    let p = 0;
    const minLen = Math.min(prev.length, next.length);
    while (p < minLen && prev.charCodeAt(p) === next.charCodeAt(p)) p++;
    let s = 0;
    while (s < (prev.length - p) && s < (next.length - p) && prev.charCodeAt(prev.length - 1 - s) === next.charCodeAt(next.length - 1 - s)) s++;
    const delLen = prev.length - p - s;
    const insText = next.slice(p, next.length - s);
    const before = B.Y.encodeStateVector(col.ydoc);
    col.ydoc.transact(() => {
      if (delLen > 0) col.ytext.delete(p, delLen);
      if (insText) col.ytext.insert(p, insText);
    }, 'local');
    if (!col.yUnsentBefore) col.yUnsentBefore = before;
    /* Batch rapid keystrokes into one update frame (keeps us well under the server rate limit). */
    colYScheduleFlush(ed, 140);
    return true;
  }
  function colYBind(ed, snap) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    const B = colYBundle();
    if (!col || !ui || !B || !B.Y || !B.syncProtocol || !B.awarenessProtocol || !B.encoding || !B.decoding) return false;
    if (!snap || snap.hasY === false) return false;
    if (col.yjs && col.ydoc) {
      if (col.awareness) {
        try {
          const cur = col.awareness.getLocalState();
          const cursor = cur && cur.cursor ? cur.cursor : null;
          col.awareness.setLocalState({ user: colYLocalUser(ed), cursor: cursor });
        } catch (e) {}
      }
      /* Re-joined (reconnect / snapshot): the server's sync step1 pulls any offline
         edits from us and our sync step1 pulls anything we missed while away. */
      col.yUnsentBefore = null; col.yRetryBase = null;
      if (col.joined) {
        try {
          const enc = B.encoding.createEncoder();
          B.encoding.writeVarUint(enc, 0);
          B.syncProtocol.writeSyncStep1(enc, col.ydoc);
          colSend({ type: 'doc-y', docId: col.id, data: colBytesToB64(B.encoding.toUint8Array(enc)) });
          colYSendAwareness(ed);
        } catch (e) {}
      }
      return true;
    }
    try {
      const ydoc = new B.Y.Doc();
      const ytext = ydoc.getText('markdown');
      if (typeof snap.yState === 'string' && snap.yState) {
        try { B.Y.applyUpdate(ydoc, colB64ToBytes(snap.yState), 'snapshot'); } catch (e) {}
      } else if (snap.markdown) {
        ytext.insert(0, String(snap.markdown));
      }
      const awareness = new B.awarenessProtocol.Awareness(ydoc);
      if (awareness._checkInterval && awareness._checkInterval.unref) awareness._checkInterval.unref();
      awareness.setLocalState({ user: colYLocalUser(ed), cursor: null });
      col.ydoc = ydoc; col.ytext = ytext; col.awareness = awareness;
      col.yjs = true; col.ySynced = true; col.yPendingPos = null;
      ydoc.on('beforeTransaction', (tr) => {
        if (!tr || tr.origin === 'local') return;
        try {
          const ta = ui.ta;
          if (ta && ta.setSelectionRange && ta.selectionStart != null) {
            const len = ytext.length;
            const a = B.Y.createRelativePositionFromTypeIndex(ytext, Math.max(0, Math.min(ta.selectionStart, len)), 0);
            const h = B.Y.createRelativePositionFromTypeIndex(ytext, Math.max(0, Math.min(ta.selectionEnd, len)), 0);
            col.yPendingPos = { a: JSON.parse(JSON.stringify(a)), h: JSON.parse(JSON.stringify(h)) };
          }
        } catch (e) {}
      });
      ytext.observe(() => {
        if (ed.destroyed || !ed.col || ed.col !== col) return;
        const next = ytext.toString();
        const ta2 = ui.ta;
        if (ta2 && ta2.value !== next) {
          const pos = col.yPendingPos;
          ta2.value = next;
          if (pos) {
            try {
              const ap = B.Y.createAbsolutePositionFromRelativePosition(B.Y.createRelativePositionFromJSON(pos.a), ydoc);
              const hp = B.Y.createAbsolutePositionFromRelativePosition(B.Y.createRelativePositionFromJSON(pos.h), ydoc);
              if (ap && hp) ta2.setSelectionRange(Math.min(ap.index, next.length), Math.min(hp.index, next.length));
            } catch (e) {}
          }
        }
        col.yPendingPos = null;
        const prevLines = col.lines && col.lines.length ? col.lines : colNormalizeLines(null, '');
        col.lines = diffLines(prevLines, next).lines;
        if (ed.server) ed.server.markdown = next;
        if (ui.updatePreviewSoon) ui.updatePreviewSoon(); else if (ui.updatePreview) ui.updatePreview();
        if (ui.updateSlash) ui.updateSlash();
        colRenderPresence(ed);
        collabRenderRemoteCursors(ed);
      });
      awareness.on('change', () => {
        if (ed.destroyed || !ed.col || ed.col !== col) return;
        colRenderPresence(ed);
        collabRenderRemoteCursors(ed);
      });
      if (col.joined) {
        try { colSend({ type: 'doc-y', docId: col.id, data: colBytesToB64(colYEncodeSyncStep1(ydoc)) }); } catch (e) {}
        colYSendAwareness(ed);
      }
      return true;
    } catch (e) {
      col.yjs = false; col.ydoc = null; col.ytext = null; col.awareness = null;
      return false;
    }
  }
  function colYApplyIncoming(ed, d) {
    const col = ed && ed.col;
    const B = colYBundle();
    if (!col || !B || !col.yjs || !col.ydoc) return false;
    let bytes;
    try { bytes = colB64ToBytes(d.data); } catch (e) { return true; }
    try {
      const dec = B.decoding.createDecoder(bytes);
      const msgType = B.decoding.readVarUint(dec);
      if (msgType === 0) {
        const syncType = B.decoding.readVarUint(dec);
        if (syncType === 0) {
          const enc = B.encoding.createEncoder();
          B.encoding.writeVarUint(enc, 0);
          B.syncProtocol.readSyncStep1(dec, enc, col.ydoc);
          if (B.encoding.length(enc) > 1) {
            const data = colBytesToB64(B.encoding.toUint8Array(enc));
            if (col.joined && col.canEdit) {
              col.seq = (col.seq || 0) + 1;
              col.ySeq = (col.ySeq || 0) + 1;
              const opId = 'ys' + Date.now().toString(36) + '-' + col.seq + '-' + Math.random().toString(36).slice(2, 6);
              if (colSend({ type: 'doc-y', docId: col.id, opId: opId, data: data })) {
                col.pending.set(opId, { localRev: ed.rev, at: Date.now(), yBefore: 'full', ySeq: col.ySeq });
                if (col.pending.size > 200) { const k = col.pending.keys().next().value; col.pending.delete(k); }
              }
            } else {
              colSend({ type: 'doc-y', docId: col.id, data: data });
            }
          }
        } else if (syncType === 1 || syncType === 2) {
          const upd = B.decoding.readVarUint8Array(dec);
          if (upd && upd.length) {
            B.Y.applyUpdate(col.ydoc, upd, 'remote');
            col.ySynced = true;
          }
        }
      } else if (msgType === 1) {
        const payload = B.decoding.readVarUint8Array(dec);
        if (payload && payload.length && col.awareness) {
          B.awarenessProtocol.applyAwarenessUpdate(col.awareness, payload, 'remote');
        }
      }
    } catch (e) {}
    return true;
  }
  function colRefreshComments(ed) {
    const col = ed && ed.col;
    if (!col || !col.id || ed.destroyed) return;
    const id = col.id;
    try {
      api('/api/docs/' + encodeURIComponent(id) + '/comments').then((r) => r.json().catch(() => ({}))).then((d) => {
        if (ed.destroyed || !ed.col || ed.col.id !== id) return;
        if (Array.isArray(d.comments)) {
          colApplyComments(ed, d.comments);
        }
      }).catch(() => {});
    } catch (e) {}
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
    try {
      if (ui.modesEl) {
        ui.modesEl.hidden = !canEdit;
        const wb = ui.modesEl.querySelector('[data-mode="write"]');
        const sb = ui.modesEl.querySelector('[data-mode="split"]');
        if (wb) wb.hidden = !canEdit;
        if (sb) sb.hidden = !canEdit;
      }
      if (!canEdit) { ed.mode = 'preview'; if (ui.applyMode) ui.applyMode(); }
    } catch (e) {}
    try {
      if (col.yjs && col.awareness) {
        const cur = col.awareness.getLocalState() || {};
        col.awareness.setLocalState({ user: colYLocalUser(ed), cursor: cur.cursor || null });
        colYSendAwareness(ed);
      }
    } catch (e) {}
    colUpdateAuxButtons(ed);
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
      col.groupId = doc.groupId || null;
      col.groupName = doc.groupName || null;
      col.groupRole = doc.groupRole || null;
      if (Array.isArray(doc.comments)) col.comments = doc.comments.slice();
      col.commentCount = Number.isFinite(Number(doc.commentCount)) ? Number(doc.commentCount) : col.comments.filter((c) => c && !c.resolved).length;
    } else {
      col.id = ed.id || null;
      col.isOwner = ed.isOwner = true;
      col.canEdit = ed.canEdit = true;
      if (!col.lines.length) col.lines = colNormalizeLines(null, (ed.ui && ed.ui.ta && ed.ui.ta.value) || '');
    }
    col.destroyed = false;
    C.activeEd = ed;
    colUpdateShareBtn(ed);
    colUpdateAuxButtons(ed);
    colRenderPresence(ed);
    if (col.id && !col.joined && !col.joining) colJoin(ed);
    if (col.id) colRefreshComments(ed);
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
    colYDestroy(ed);
    if (col.cursorTimer) { clearTimeout(col.cursorTimer); col.cursorTimer = null; }
    if (col.titleTimer) { clearTimeout(col.titleTimer); col.titleTimer = null; }
    if (col.activityTimer) { clearTimeout(col.activityTimer); col.activityTimer = null; }
    if (col.joinTimer) { clearTimeout(col.joinTimer); col.joinTimer = null; }
    if (col.pending) col.pending.clear();
    if (col.shareSheet && col.shareSheet.close) { try { col.shareSheet.close(); } catch (e) {} }
    if (col.historySheet && col.historySheet.close) { try { col.historySheet.close(); } catch (e) {} }
    if (col.commentsSheet && col.commentsSheet.close) { try { col.commentsSheet.close(); } catch (e) {} }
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
      col.groupId = doc.groupId || null;
      col.groupName = doc.groupName || null;
      col.groupRole = doc.groupRole || null;
      colUpdateShareBtn(ed);
      colUpdateAuxButtons(ed);
      if (!col.joined && !col.joining) colJoin(ed);
      colRefreshComments(ed);
    } else {
      col.lines = colNormalizeLines(doc.lines, doc.markdown || '');
      if (Array.isArray(doc.comments)) col.comments = doc.comments.slice();
      if (col.pending) col.pending.clear();
      colResolveFlush(ed);
      colUpdateAuxButtons(ed);
    }
  }
  function collabFlush(ed) {
    const col = ed && ed.col;
    if (!col) return Promise.resolve(true);
    try { if (col.yjs && col.joined && col.yUnsentBefore) colYFlushSend(ed); } catch (e) {}
    if (!col.joined || !col.pending || !col.pending.size) return Promise.resolve(true);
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
    if (col.yjs && col.ytext && colYBundle()) {
      colYPushLocalText(ed, ta.value || '');
      return;
    }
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
      const key = (ta.selectionStart || 0) + ':' + (ta.selectionEnd || 0);
      if (key !== col.lastCursorKey) {
        col.lastCursorKey = key;
        if (col.yjs) {
          try { colYUpdateLocalCursor(ed); } catch (e) {}
        }
        const lines = ed.col.lines || [];
        if (lines.length) {
          const pos = colPosToLine(lines, ta.selectionStart || 0);
          colSend({ type: 'doc-cursor', docId: col.id, lineId: pos.id, offset: pos.off });
        }
      }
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
    if (snap.groupId !== undefined) col.groupId = snap.groupId || null;
    if (snap.groupName !== undefined) col.groupName = snap.groupName || null;
    if (snap.groupRole !== undefined) col.groupRole = snap.groupRole || null;
    col.joined = true;
    col.joining = false;
    if (col.joinTimer) { clearTimeout(col.joinTimer); col.joinTimer = null; }
    if (col.pending) col.pending.clear();
    ed.server = Object.assign({}, ed.server || {}, {
      id: col.id, title: snap.title, markdown: snap.markdown || '', owner: col.owner,
      collaborators: col.collaborators.slice(), rev: snap.rev, updatedAt: snap.updatedAt,
      groupId: col.groupId, groupName: col.groupName, groupRole: col.groupRole,
    });
    if (ui.titleIn && String(ui.titleIn.value || '') !== String(snap.title || '')) {
      if (document.activeElement !== ui.titleIn || !localDirty) { ui.titleIn.value = snap.title || ''; try { ui.titleIn.title = ui.titleIn.value; } catch (e) {} }
    }
    colApplyReadonly(ed, snap.canEdit !== false);
    const yBound = colYBind(ed, snap);
    if (localDirty) {
      /* keep unsaved local edits (e.g. offline/reconnect) and push them on top */
      if (yBound && col.yjs) {
        const df = diffLines(snapLines, (ui.ta && ui.ta.value) || '');
        col.lines = df.lines;
        colYPushLocalText(ed, (ui.ta && ui.ta.value) || '');
      } else {
        const df = diffLines(snapLines, (ui.ta && ui.ta.value) || '');
        col.lines = df.lines;
        if (ui.ta) {
          const next = df.lines.map((l) => l.text).join('\n');
          if (ui.ta.value !== next) { ui.ta.value = next; colRestoreSel(ui.ta, df.lines, anchor); }
        }
        if (df.ops.length) colSendOps(ed, df.ops);
      }
    } else {
      let nextLines = snapLines;
      if (yBound && col.yjs && col.ytext) {
        const yText = col.ytext.toString();
        nextLines = diffLines(snapLines, yText).lines;
        if (ui.ta && ui.ta.value !== yText) {
          ui.ta.value = yText;
          colRestoreSel(ui.ta, nextLines, anchor);
        }
      } else if (ui.ta) {
        const next = snapLines.map((l) => l.text).join('\n');
        if (ui.ta.value !== next) {
          ui.ta.value = next;
          colRestoreSel(ui.ta, snapLines, anchor);
        }
      }
      col.lines = nextLines;
      ed.savedRev = ed.rev;
      clearDraft(col.id);
      if (ui.setStatus) {
        if (!col.canEdit) ui.setStatus('فقط خواندنی', '');
        else ui.setStatus(col.isOwner ? 'ذخیره شد' : 'همکار — ذخیره شد', 'saved');
      }
    }
    updateDocCache({
      id: col.id, owner: col.owner, title: snap.title || 'بدون عنوان', summary: snap.summary || '',
      createdAt: (ed.server && ed.server.createdAt) || 0, updatedAt: snap.updatedAt || Date.now(),
      canEdit: !!col.canEdit, isOwner: !!col.isOwner, groupId: col.groupId || null,
      groupName: col.groupName || null, groupRole: col.groupRole || null,
    });
    if (ui.updatePreview) ui.updatePreview();
    if (col.shareSheet && col.shareSheet.refresh) col.shareSheet.refresh();
    colUpdateShareBtn(ed);
    colUpdateAuxButtons(ed);
    colRefreshComments(ed);
  }
  function colOnRemoteOp(ed, d) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui) return;
    if (d.by === colMyName()) return;
    const ops = Array.isArray(d.ops) ? d.ops : [];
    let newTitle = null;
    for (const op of ops) if (op && op.kind === 'title') newTitle = String(op.title == null ? '' : op.title);
    if (!col.yjs) applyRemoteOps(ed, ops);
    if (ed.server && Number.isInteger(d.rev)) ed.server.rev = d.rev;
    if (newTitle != null) {
      if (document.activeElement !== ui.titleIn) {
        ui.titleIn.value = newTitle;
        if (ed.server) ed.server.title = newTitle;
      }
      updateDocCache({ id: col.id, owner: col.owner, title: newTitle, summary: d.summary || '', createdAt: (ed.server && ed.server.createdAt) || 0, updatedAt: d.updatedAt || Date.now(), canEdit: !!col.canEdit, isOwner: !!col.isOwner, groupId: col.groupId || null, groupName: col.groupName || null, groupRole: col.groupRole || null });
    }
    col.activity = col.activity || {};
    col.activity[d.by] = Date.now();
    colScheduleActivity(ed);
    colRenderPresence(ed);
    collabRenderRemoteCursors(ed);
    if (!col.yjs) {
      if (ui.updatePreviewSoon) ui.updatePreviewSoon();
      else if (ui.updatePreview) ui.updatePreview();
    }
  }
  function colOnReload(ed, d) {
    const col = ed && ed.col;
    const ui = ed && ed.ui;
    if (!col || !ui) return;
    if (col.yjs && col.ytext && col.ydoc) {
      col.owner = d.owner || col.owner;
      col.isOwner = ed.isOwner = !!col.owner && col.owner === colMyName();
      if (Array.isArray(d.collaborators)) col.collaborators = d.collaborators.slice();
      if (d.groupId !== undefined) col.groupId = d.groupId || null;
      if (d.groupRole !== undefined) col.groupRole = d.groupRole || null;
      if (ed.server) Object.assign(ed.server, { title: d.title, markdown: d.markdown || '', rev: d.rev, updatedAt: d.updatedAt, collaborators: col.collaborators.slice(), groupId: col.groupId, groupRole: col.groupRole });
      if (document.activeElement !== ui.titleIn) ui.titleIn.value = d.title || '';
      if (col.pending) col.pending.clear();
      colResolveFlush(ed);
      ed.savedRev = ed.rev;
      const target = String(d.markdown || '');
      if (col.ytext.toString() !== target) {
        /* Out-of-band REST write raced our CRDT state: re-sync from the authoritative snapshot. */
        colYDestroy(ed);
        col.joined = false;
        col.joining = false;
        if (ui.ta) ui.ta.value = target;
        col.lines = colNormalizeLines(d.lines, target);
        ed.rev = 0; ed.savedRev = 0;
        clearDraft(col.id);
        if (ui.setStatus) ui.setStatus('در حال همگام‌سازی…', 'saving');
        colJoin(ed);
      } else {
        if (ui.ta && ui.ta.value !== target) ui.ta.value = target;
        col.lines = diffLines(col.lines, target).lines;
        if (ui.setStatus) ui.setStatus(col.canEdit ? (col.isOwner ? 'ذخیره شد' : 'همکار — ذخیره شد') : 'فقط خواندنی', col.canEdit ? 'saved' : '');
      }
      if (ui.updatePreviewSoon) ui.updatePreviewSoon();
      else if (ui.updatePreview) ui.updatePreview();
      colRenderPresence(ed);
      collabRenderRemoteCursors(ed);
      if (col.shareSheet && col.shareSheet.refresh) col.shareSheet.refresh();
      colUpdateAuxButtons(ed);
      colRefreshComments(ed);
      return;
    }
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
    } else if (d.code === 'rate' && col.yjs) {
      /* Transient rate limit: retry the same CRDT delta shortly instead of losing edits. */
      const B = colYBundle();
      let baseline = p && p.yBefore && p.yBefore !== 'full' ? p.yBefore : null;
      if (!baseline && B && B.Y) {
        try { baseline = B.Y.encodeStateVector(new B.Y.Doc()); } catch (e) { baseline = null; }
      }
      const seq = p && p.ySeq ? p.ySeq : (col.ySeq || 0);
      col.pending.clear();
      if (baseline) {
        if (!col.yRetryBase || seq <= col.yRetryBase.seq) col.yRetryBase = { seq: seq, sv: baseline };
        if (!col.yRetryTimer) {
          col.yRetryTimer = setTimeout(() => {
            col.yRetryTimer = null;
            if (ed.destroyed || !ed.col || ed.col !== col || !col.joined) return;
            if (col.yRetryBase && col.yRetryBase.sv) col.yUnsentBefore = col.yRetryBase.sv;
            col.yRetryBase = null;
            colYFlushSend(ed);
          }, 1300);
        }
      }
      if (ed.ui && ed.ui.setStatus) ed.ui.setStatus('کمی آرام‌تر…', 'saving');
    } else {
      if (ed.ui && ed.ui.setStatus) ed.ui.setStatus('ذخیره نشد — ' + (d.error || 'خطا'), 'error');
      if (d.error) say(d.error);
      col.pending.clear();
      col.joined = false;
      col.joining = false;
      /* Drop the rejected local CRDT state so the authoritative snapshot replaces it. */
      if (col.yjs) {
        colYDestroy(ed);
        ed.rev = ed.savedRev || 0;
        clearDraft(col.id);
      }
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
    if (col.groupId) {
      const gp = document.createElement('span');
      gp.className = 'vx-docs-live-group';
      gp.textContent = col.groupName ? ('گروه: ' + col.groupName) : 'سند گروهی';
      gp.title = col.groupRole === 'admin' ? 'مدیر گروه — اجازهٔ ویرایش' : 'عضو گروه — فقط خواندنی';
      bar.appendChild(gp);
    }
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
    const ta = ui.ta;
    if (!ta || !ta.isConnected || !ui.caretCoords) return;
    let pr;
    try { pr = layer.getBoundingClientRect(); } catch (e) { return; }
    const items = [];
    const seen = {};
    if (col.yjs && col.awareness && col.ydoc && colYBundle()) {
      const B = colYBundle();
      try {
        for (const [, st] of col.awareness.getStates()) {
          if (!st || !st.user || !st.user.username || st.user.username === me) continue;
          const cur = st.cursor;
          if (!cur || !cur.anchor) continue;
          let abs = null;
          try { abs = B.Y.createAbsolutePositionFromRelativePosition(B.Y.createRelativePositionFromJSON(cur.anchor), col.ydoc); } catch (e) { abs = null; }
          if (!abs) continue;
          const un = st.user.username;
          seen[un] = 1;
          items.push({
            username: un, displayName: st.user.name || un,
            color: (Number(st.user.color) || colColorIndex(un)) % 6, index: abs.index,
          });
        }
      } catch (e) {}
    }
    const lines = col.lines || [];
    for (const u of (Array.isArray(col.users) ? col.users : [])) {
      if (!u || !u.username || u.username === me || seen[u.username]) continue;
      if (!(u.cursor && u.cursor.lineId)) continue;
      const idx = lines.findIndex((l) => l.id === u.cursor.lineId);
      if (idx < 0) continue;
      const off = Math.max(0, Math.min(Number(u.cursor.offset) || 0, lines[idx].text.length));
      let pos = off;
      for (let i = 0; i < idx; i++) pos += lines[i].text.length + 1;
      items.push({ username: u.username, displayName: u.displayName || u.username, color: colColorIndex(u.username), index: pos });
    }
    if (!items.length) return;
    let count = 0;
    for (const it of items) {
      if (count >= 8) break;
      let pt;
      try { pt = ui.caretCoords(it.index); } catch (e) { continue; }
      if (!pt) continue;
      const x = pt.left - pr.left;
      const y = pt.top - pr.top;
      if (y < -48 || y > pr.height + 48) continue;
      const mk = document.createElement('div');
      mk.className = 'vx-doc-rcaret is-c' + it.color;
      mk.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
      mk.style.height = Math.max(14, Math.round(pt.height || 24)) + 'px';
      const lb = document.createElement('span');
      lb.className = 'vx-doc-rcaret-label';
      lb.textContent = it.displayName || it.username;
      mk.appendChild(lb);
      layer.appendChild(mk);
      count++;
    }
  }
  /* ── Stage 15: sheet shell, version history, paragraph comments ───────── */
  function colSheetShell(ed, titleText, ariaLabel, extraCls, slot) {
    const scrim = document.createElement('div');
    scrim.className = 'vx-docs-picker-scrim';
    scrim.setAttribute('role', 'dialog');
    scrim.setAttribute('aria-modal', 'true');
    scrim.setAttribute('aria-label', ariaLabel);
    const panel = document.createElement('div');
    panel.className = 'vx-docs-picker ' + (extraCls || '') + ' vx-docs-glass';
    const head = document.createElement('div');
    head.className = 'vx-docs-picker-head';
    const h3 = document.createElement('h3');
    h3.className = 'vx-docs-picker-title';
    h3.textContent = titleText;
    const xBtn = document.createElement('button');
    xBtn.type = 'button';
    xBtn.className = 'vx-docs-picker-x';
    xBtn.setAttribute('aria-label', 'بستن');
    xBtn.setAttribute('title', 'بستن');
    xBtn.appendChild(iconNode('x'));
    head.appendChild(h3);
    head.appendChild(xBtn);
    panel.appendChild(head);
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
      if (ed.picker === sheetObj) ed.picker = null;
      if (slot && ed.col && ed.col[slot] === sheetObj) ed.col[slot] = null;
    };
    const sheetObj = { close: close, el: scrim, refresh: () => {} };
    xBtn.onclick = close;
    scrim.addEventListener('click', (e) => { if (e.target === scrim) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(scrim);
    paintIcons(scrim);
    ed.picker = sheetObj;
    if (slot && ed.col) ed.col[slot] = sheetObj;
    return { scrim: scrim, panel: panel, head: head, sheetObj: sheetObj, close: close, isClosed: () => closed };
  }
  function colParagraphBlocks(text) {
    const src = String(text == null ? '' : text);
    const blocks = [];
    const re = /[^\n](?:[^\n]|\n(?![ \t]*\n))*/g;
    let m;
    while ((m = re.exec(src))) {
      blocks.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
      if (re.lastIndex === m.index) re.lastIndex++;
    }
    return blocks;
  }
  function colParagraphAtCursor(ed) {
    const ta = ed && ed.ui && ed.ui.ta;
    if (!ta) return 0;
    const blocks = colParagraphBlocks(ta.value || '');
    if (!blocks.length) return 0;
    const pos = Math.max(0, Math.min(Number(ta.selectionStart) || 0, (ta.value || '').length));
    for (let i = 0; i < blocks.length; i++) {
      if (pos >= blocks[i].start && pos <= blocks[i].end) return i;
    }
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (pos >= blocks[i].start) return i;
    }
    return 0;
  }
  function colParagraphInfo(ed, index) {
    const ta = ed && ed.ui && ed.ui.ta;
    const blocks = colParagraphBlocks((ta && ta.value) || '');
    if (!blocks.length) return { index: 0, quote: '', exists: false };
    const idx = Math.max(0, Math.min(Number(index) || 0, blocks.length - 1));
    const quote = blocks[idx].text.replace(/\s+/g, ' ').trim().slice(0, 300);
    return { index: idx, quote: quote, exists: true, count: blocks.length };
  }
  function colVersionSourceLabel(src) {
    const s = String(src || '');
    if (s === 'create') return 'ایجاد';
    if (s === 'init') return 'نسخهٔ اولیه';
    if (s === 'yjs' || s === 'op') return 'ویرایش زنده';
    if (s === 'rest' || s === 'edit') return 'ذخیره';
    if (s === 'restore') return 'بازیابی';
    if (s === 'auto') return 'نسخهٔ خودکار';
    return 'ویرایش';
  }
  function colApplyDocSnapshotLocal(ed, doc) {
    if (!ed || ed.destroyed || !doc) return;
    const ui = ed.ui;
    if (ui) {
      if (ui.titleIn) ui.titleIn.value = doc.title || '';
      if (ui.ta) ui.ta.value = doc.markdown || '';
      if (ui.updatePreview) ui.updatePreview();
    }
    const col = ed.col;
    if (col) {
      col.lines = colNormalizeLines(doc.lines, doc.markdown || '');
      if (Array.isArray(doc.comments)) {
        col.comments = doc.comments.slice();
        col.commentCount = col.comments.filter((c) => c && !c.resolved).length;
        try { if (ed.inlineComments) ed.inlineComments.refresh(); } catch (e) {}
      }
      if (doc.groupId !== undefined) col.groupId = doc.groupId || null;
      if (doc.groupName !== undefined) col.groupName = doc.groupName || null;
      if (doc.groupRole !== undefined) col.groupRole = doc.groupRole || null;
      if (col.yjs) {
        colYDestroy(ed);
        col.joined = false;
        col.joining = false;
        if (col.id) colJoin(ed);
      }
    }
    if (ed.server) {
      Object.assign(ed.server, {
        title: doc.title || 'بدون عنوان', markdown: doc.markdown || '',
        rev: Number.isInteger(doc.rev) ? doc.rev : ed.server.rev,
        updatedAt: doc.updatedAt || Date.now(),
        versionCount: Number(doc.versionCount) || ed.server.versionCount || 0,
      });
    }
    ed.rev = ed.savedRev || 0;
    if (col && col.id) clearDraft(col.id);
    if (col && col.commentsSheet && col.commentsSheet.refresh) col.commentsSheet.refresh();
    colUpdateAuxButtons(ed);
    updateDocCache(doc);
  }
  function colParagraphIndexAt(text, pos) {
    const src = String(text == null ? '' : text);
    const blocks = colParagraphBlocks(src);
    if (!blocks.length) return 0;
    const p = Math.max(0, Math.min(Number(pos) || 0, src.length));
    for (let i = 0; i < blocks.length; i++) {
      if (p >= blocks[i].start && p <= blocks[i].end) return i;
    }
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (p >= blocks[i].start) return i;
    }
    return 0;
  }
  function colNormText(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function colCommentParaCounts(comments) {
    const map = {};
    for (const c of (Array.isArray(comments) ? comments : [])) {
      if (!c || c.resolved) continue;
      const k = Math.max(0, Number(c.paragraph) || 0);
      map[k] = (map[k] || 0) + 1;
    }
    return map;
  }
  function colApplyComments(ed, comments) {
    if (!ed || ed.destroyed || !ed.col) return;
    if (Array.isArray(comments)) {
      ed.col.comments = comments.slice();
      ed.col.commentCount = ed.col.comments.filter((c) => c && !c.resolved).length;
    }
    colUpdateAuxButtons(ed);
    if (ed.col.commentsSheet && ed.col.commentsSheet.refresh) ed.col.commentsSheet.refresh();
    try { if (ed.inlineComments) ed.inlineComments.refresh(); } catch (e) {}
  }
  function colAvatarNode(un) {
    const wrap = document.createElement('span');
    wrap.className = 'vx-docs-history-avatar';
    const key = String(un || '');
    const info = colUserInfo(key);
    const s = appState();
    const self = (s && s.me && s.me.username === key) ? s.me : null;
    const rec = info || self || { username: key, displayName: key || 'ناشناس', avatar: null };
    let node = null;
    try { if (typeof avatarEl === 'function') node = avatarEl(rec, 'sm', { noFlags: true }); } catch (e) { node = null; }
    if (node) {
      wrap.appendChild(node);
    } else {
      const fb = document.createElement('span');
      fb.className = 'vx-docs-avatar-fallback';
      fb.setAttribute('aria-hidden', 'true');
      fb.textContent = String(rec.displayName || rec.username || '?').trim().slice(0, 1) || '?';
      wrap.appendChild(fb);
    }
    return wrap;
  }
  function colCreateInlineComments(cfg) {
    const article = cfg.article;
    const writeHost = cfg.writeHost || null;
    let active = null;
    let panel = null;
    let busyId = '';
    let sending = false;
    let chip = null;
    let selInfo = null;
    let scrimEl = null;
    let destroyed = false;
    function isNarrowPanel() { return window.innerWidth < 768; }
    function ensurePanelScrim() {
      if (scrimEl) return scrimEl;
      scrimEl = document.createElement('div');
      scrimEl.className = 'vx-docs-inline-scrim';
      scrimEl.setAttribute('aria-hidden', 'true');
      scrimEl.addEventListener('click', () => { try { close(); } catch (e) {} });
      document.body.appendChild(scrimEl);
      return scrimEl;
    }
    function removePanelScrim() {
      if (scrimEl && scrimEl.parentNode) scrimEl.parentNode.removeChild(scrimEl);
      scrimEl = null;
    }

    function meName() { return colMyName(); }
    function canResolve(c) { return !!c && (c.author === meName() || !!(cfg.canModerate && cfg.canModerate())); }
    function canDelete(c) { return !!c && (c.author === meName() || !!(cfg.canModerate && cfg.canModerate())); }
    function commentsFor(paragraph) {
      const all = cfg.getComments() || [];
      return all.filter((c) => c && (Number(c.paragraph) || 0) === paragraph);
    }
    function blockElements() {
      const els = [];
      if (!article) return els;
      Array.from(article.children).forEach((ch) => {
        if (!ch || !ch.tagName) return;
        const tag = ch.tagName;
        if (/^(P|H[1-6]|BLOCKQUOTE|PRE|TABLE)$/.test(tag)) els.push(ch);
        else if (/^(UL|OL)$/.test(tag)) Array.from(ch.children).forEach((li) => { if (li && li.tagName === 'LI') els.push(li); });
        else if (ch.classList && ch.classList.contains('vx-md-table')) { const t = ch.querySelector('table'); if (t) els.push(t); }
      });
      return els;
    }
    function updateMarkers() {
      if (!article) return;
      const counts = colCommentParaCounts(cfg.getComments());
      article.querySelectorAll('.vx-docs-pmark').forEach((mk) => {
        const para = Math.max(0, Number(mk.dataset.p) || 0);
        const count = counts[para] || 0;
        mk.classList.toggle('has-comments', count > 0);
        mk.textContent = '';
        if (count > 0) {
          const b = document.createElement('span');
          b.className = 'vx-docs-pmark-count';
          b.textContent = toFa(count);
          mk.appendChild(b);
        } else {
          const d = document.createElement('span');
          d.className = 'vx-docs-pmark-dot';
          d.setAttribute('aria-hidden', 'true');
          mk.appendChild(d);
        }
        const label = count > 0 ? ('نظرات این پاراگراف: ' + toFa(count)) : 'افزودن نظر روی این پاراگراف';
        mk.setAttribute('aria-label', label);
        mk.title = label;
      });
    }
    function decorate() {
      if (!article || destroyed) return;
      article.querySelectorAll('.vx-docs-pmark').forEach((n) => n.remove());
      article.querySelectorAll('.vx-docs-pblock').forEach((n) => { n.classList.remove('vx-docs-pblock'); });
      const md = String(cfg.getMarkdown() || '');
      const blocks = colParagraphBlocks(md);
      const counts = colCommentParaCounts(cfg.getComments());
      const normBlocks = blocks.map((b) => colNormText(b.text));
      let cursor = 0;
      for (const el of blockElements()) {
        const t = colNormText(el.textContent);
        if (!t) continue;
        let para = -1;
        const probe = t.slice(0, 48);
        for (let i = cursor; i < normBlocks.length; i++) {
          if (normBlocks[i] && (normBlocks[i].indexOf(probe) !== -1 || probe.indexOf(normBlocks[i].slice(0, 48)) !== -1)) { para = i; break; }
        }
        if (para < 0) {
          for (let i = 0; i < normBlocks.length; i++) {
            if (normBlocks[i] && normBlocks[i].indexOf(probe) !== -1) { para = i; break; }
          }
        }
        if (para < 0) para = Math.min(cursor, Math.max(0, blocks.length - 1));
        cursor = para;
        el.classList.add('vx-docs-pblock');
        el.dataset.p = String(para);
        const count = counts[para] || 0;
        const mk = document.createElement('button');
        mk.type = 'button';
        mk.className = 'vx-docs-pmark' + (count > 0 ? ' has-comments' : '');
        mk.dataset.p = String(para);
        if (count > 0) {
          const b = document.createElement('span');
          b.className = 'vx-docs-pmark-count';
          b.textContent = toFa(count);
          mk.appendChild(b);
        } else {
          const d = document.createElement('span');
          d.className = 'vx-docs-pmark-dot';
          d.setAttribute('aria-hidden', 'true');
          mk.appendChild(d);
        }
        const label = count > 0 ? ('نظرات این پاراگراف: ' + toFa(count)) : 'افزودن نظر روی این پاراگراف';
        mk.setAttribute('aria-label', label);
        mk.title = label;
        mk.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const quote = blocks[para] ? blocks[para].text : t;
          openPanel(para, quote, el);
        });
        el.appendChild(mk);
      }
      if (active) placePanel();
    }
    function placePanel() {
      if (!panel) return;
      /* Stage 17 item 2: paragraph comments never squeeze the editor.
         <768px → fixed bottom sheet (max 70dvh) over a scrim;
         ≥768px → fixed inline-end side panel (min 320px). Both mount on
         document.body so the editor/preview layout stays untouched. */
      if (panel.parentNode) panel.parentNode.removeChild(panel);
      panel.classList.remove('is-docked', 'is-sheet', 'is-side');
      if (isNarrowPanel()) {
        ensurePanelScrim();
        document.body.appendChild(panel);
        panel.classList.add('is-sheet');
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'true');
        panel.setAttribute('aria-label', 'نظرات پاراگراف');
      } else {
        removePanelScrim();
        document.body.appendChild(panel);
        panel.classList.add('is-side');
        panel.setAttribute('role', 'region');
        panel.removeAttribute('aria-modal');
        panel.setAttribute('aria-label', 'نظرات پاراگراف');
      }
    }
    async function resolveComment(c, resolved) {
      if (!c || busyId) return;
      busyId = c.id;
      try {
        const r = await api('/api/docs/' + encodeURIComponent(cfg.docId()) + '/comments/' + encodeURIComponent(c.id), {
          method: 'PATCH', body: JSON.stringify({ resolved: !!resolved }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d && d.error) || 'تغییر وضعیت نظر ناموفق بود');
        cfg.applyComments(d.comments);
      } catch (e) { say((e && e.message) || 'تغییر وضعیت نظر ناموفق بود'); }
      finally { busyId = ''; }
    }
    async function deleteComment(c) {
      if (!c || busyId) return;
      let ok = true;
      try {
        if (window.VXShared && typeof window.VXShared.confirmDialog === 'function') {
          ok = await window.VXShared.confirmDialog({
            title: 'حذف نظر', text: 'این نظر برای همیشه حذف می‌شود.',
            ok: 'حذف', cancel: 'انصراف', danger: true,
          });
        }
      } catch (e) { ok = true; }
      if (!ok) return;
      busyId = c.id;
      try {
        const r = await api('/api/docs/' + encodeURIComponent(cfg.docId()) + '/comments/' + encodeURIComponent(c.id), { method: 'DELETE' });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d && d.error) || 'حذف نظر ناموفق بود');
        cfg.applyComments(d.comments);
      } catch (e) { say((e && e.message) || 'حذف نظر ناموفق بود'); }
      finally { busyId = ''; }
    }
    function commentCard(c) {
      const card = document.createElement('div');
      card.className = 'vx-docs-comment' + (c.resolved ? ' is-resolved' : '');
      const top = document.createElement('div');
      top.className = 'vx-docs-comment-top';
      const who = document.createElement('span');
      who.className = 'vx-docs-comment-author';
      who.textContent = c.authorName || c.author || 'کاربر';
      const meta = document.createElement('span');
      meta.className = 'vx-docs-comment-meta';
      meta.textContent = c.createdAt ? fmtWhen(c.createdAt) : '';
      top.appendChild(who);
      top.appendChild(meta);
      if (c.resolved) {
        const badge = document.createElement('span');
        badge.className = 'vx-docs-comment-resolved';
        badge.textContent = 'حل‌شده';
        top.appendChild(badge);
      }
      card.appendChild(top);
      if (c.quote) {
        const q = document.createElement('div');
        q.className = 'vx-docs-comment-quote';
        q.textContent = '«' + c.quote + '»';
        card.appendChild(q);
      }
      const body = document.createElement('div');
      body.className = 'vx-docs-comment-text';
      body.setAttribute('dir', 'auto');
      body.textContent = String(c.text || '');
      card.appendChild(body);
      const actions = document.createElement('div');
      actions.className = 'vx-docs-comment-actions';
      if (canResolve(c)) {
        const rb = document.createElement('button');
        rb.type = 'button';
        rb.className = 'vx-docs-comment-btn';
        rb.appendChild(iconNode(c.resolved ? 'rotate-ccw' : 'check'));
        const rt = document.createElement('span');
        rt.textContent = c.resolved ? 'بازگشایی' : 'حل شد';
        rb.appendChild(rt);
        rb.disabled = !!busyId;
        rb.onclick = () => resolveComment(c, !c.resolved);
        actions.appendChild(rb);
      }
      if (canDelete(c)) {
        const db = document.createElement('button');
        db.type = 'button';
        db.className = 'vx-docs-comment-btn is-danger';
        db.appendChild(iconNode('trash-2'));
        const dt = document.createElement('span');
        dt.textContent = 'حذف';
        db.appendChild(dt);
        db.disabled = !!busyId;
        db.onclick = () => deleteComment(c);
        actions.appendChild(db);
      }
      if (actions.childNodes.length) card.appendChild(actions);
      return card;
    }
    async function submitPanel(input, sendBtn, sendTxt) {
      if (sending || !active) return;
      const text = String(input.value || '').trim();
      if (!text) { say('متن نظر را بنویسید'); try { input.focus(); } catch (e) {} return; }
      if (text.length > 2000) { say('متن نظر بیش از حد طولانی است'); return; }
      sending = true;
      sendBtn.disabled = true;
      sendTxt.textContent = 'در حال ارسال…';
      const para = active.paragraph;
      try {
        const blocks = colParagraphBlocks(String(cfg.getMarkdown() || ''));
        const quote = colNormText(active.quote || (blocks[para] ? blocks[para].text : '')).slice(0, 300);
        const r = await api('/api/docs/' + encodeURIComponent(cfg.docId()) + '/comments', {
          method: 'POST',
          body: JSON.stringify({ paragraph: para, quote: quote, text: text }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d && d.error) || 'ثبت نظر ناموفق بود');
        input.value = '';
        cfg.applyComments(d.comments);
        say('نظر ثبت شد');
      } catch (e) {
        say((e && e.message) || 'ثبت نظر ناموفق بود');
      } finally {
        sending = false;
        sendBtn.disabled = false;
        sendTxt.textContent = 'افزودن نظر';
      }
    }
    function renderPanel(draft) {
      if (!active) return;
      const p = document.createElement('section');
      p.className = 'vx-docs-inline-comments';
      p.setAttribute('role', 'region');
      p.setAttribute('aria-label', 'نظرات پاراگراف');
      const head = document.createElement('div');
      head.className = 'vx-docs-inline-head';
      const title = document.createElement('span');
      title.className = 'vx-docs-inline-title';
      title.textContent = 'نظرات پاراگراف';
      const xBtn = document.createElement('button');
      xBtn.type = 'button';
      xBtn.className = 'vx-docs-inline-x';
      xBtn.setAttribute('aria-label', 'بستن نظرات');
      xBtn.setAttribute('title', 'بستن');
      xBtn.appendChild(iconNode('x'));
      xBtn.onclick = () => close();
      head.appendChild(title);
      head.appendChild(xBtn);
      p.appendChild(head);
      if (active.quote) {
        const q = document.createElement('div');
        q.className = 'vx-docs-comment-quote';
        q.textContent = '«' + active.quote + (active.quote.length >= 300 ? '…' : '') + '»';
        p.appendChild(q);
      }
      const list = document.createElement('div');
      list.className = 'vx-docs-inline-list';
      const items = commentsFor(active.paragraph).slice().sort((a, b) => {
        const ar = a && a.resolved ? 1 : 0, br = b && b.resolved ? 1 : 0;
        if (ar !== br) return ar - br;
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'vx-docs-picker-empty';
        empty.textContent = 'هنوز نظری روی این پاراگراف نیست. اولین نظر را بنویسید.';
        list.appendChild(empty);
      } else {
        for (const c of items) if (c) list.appendChild(commentCard(c));
      }
      p.appendChild(list);
      const comp = document.createElement('div');
      comp.className = 'vx-docs-comment-composer';
      const input = document.createElement('textarea');
      input.className = 'vx-docs-comment-input';
      input.rows = 2;
      input.maxLength = 2000;
      input.placeholder = 'نظر خود را دربارهٔ این پاراگراف بنویسید…';
      input.setAttribute('aria-label', 'متن نظر');
      input.value = draft || '';
      const sendRow = document.createElement('div');
      sendRow.className = 'vx-docs-comment-sendrow';
      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'vx-docs-sheet-btn is-primary';
      sendBtn.appendChild(iconNode('send'));
      const sendTxt = document.createElement('span');
      sendTxt.textContent = 'افزودن نظر';
      sendBtn.appendChild(sendTxt);
      sendBtn.onclick = () => submitPanel(input, sendBtn, sendTxt);
      input.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submitPanel(input, sendBtn, sendTxt); }
        if (e.key === 'Escape') { e.stopPropagation(); close(); }
      });
      sendRow.appendChild(sendBtn);
      comp.appendChild(input);
      comp.appendChild(sendRow);
      p.appendChild(comp);
      paintIcons(p);
      if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
      panel = p;
    }
    function openPanel(paragraph, quote, anchorEl) {
      if (!cfg.isActive || !cfg.isActive()) return;
      const para = Math.max(0, Math.min(Number(paragraph) || 0, 4999));
      let q = colNormText(quote || '');
      if (!q) {
        const blocks = colParagraphBlocks(String(cfg.getMarkdown() || ''));
        if (blocks[para]) q = colNormText(blocks[para].text);
      }
      active = { paragraph: para, quote: q.slice(0, 300), anchorEl: anchorEl || null };
      const draft = panel && panel.querySelector('.vx-docs-comment-input') ? panel.querySelector('.vx-docs-comment-input').value : '';
      renderPanel(draft);
      placePanel();
    }
    function close() {
      if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
      panel = null;
      active = null;
      removePanelScrim();
      hideChip();
    }
    function refresh() {
      if (destroyed) return;
      updateMarkers();
      if (active && panel) {
        const draft = panel.querySelector('.vx-docs-comment-input') ? panel.querySelector('.vx-docs-comment-input').value : '';
        renderPanel(draft);
        placePanel();
      }
    }
    function ensureChip() {
      if (chip) return chip;
      chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'vx-docs-selchip vx-docs-glass';
      chip.hidden = true;
      chip.appendChild(iconNode('message-square'));
      const sp = document.createElement('span');
      sp.textContent = 'نظر روی انتخاب';
      chip.appendChild(sp);
      chip.addEventListener('mousedown', (ev) => ev.preventDefault());
      chip.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const info = selInfo;
        hideChip();
        if (info) openPanel(info.paragraph, info.quote, info.anchorEl);
      });
      document.body.appendChild(chip);
      try { if (typeof paintIcons === 'function') paintIcons(chip); } catch (e) {}
      return chip;
    }
    function hideChip() {
      selInfo = null;
      if (chip) chip.hidden = true;
    }
    function showChip(x, y, info) {
      const c = ensureChip();
      selInfo = info;
      c.hidden = false;
      c.style.left = Math.round(Math.max(8, Math.min(x, window.innerWidth - 160))) + 'px';
      c.style.top = Math.round(Math.max(8, Math.min(y, window.innerHeight - 48))) + 'px';
    }
    function checkSelection() {
      if (destroyed || !cfg.isActive || !cfg.isActive()) { hideChip(); return; }
      const ta = cfg.getTextarea ? cfg.getTextarea() : null;
      if (ta && ta.isConnected && document.activeElement === ta && ta.offsetParent !== null && ta.selectionEnd > ta.selectionStart) {
        const start = ta.selectionStart || 0;
        const end = ta.selectionEnd || 0;
        const picked = String(ta.value || '').slice(start, end).trim();
        if (picked) {
          let x = ta.getBoundingClientRect().left + 16;
          let y = ta.getBoundingClientRect().top + 16;
          try {
            if (cfg.caretCoords) {
              const pt = cfg.caretCoords(end);
              if (pt) { x = pt.left; y = pt.top + pt.height + 6; }
            }
          } catch (e) {}
          const para = cfg.paragraphAtPos ? cfg.paragraphAtPos(start) : 0;
          showChip(x, y, { paragraph: para, quote: picked.slice(0, 300), anchorEl: null });
          return;
        }
      }
      let sel = null;
      try { sel = window.getSelection(); } catch (e) { sel = null; }
      if (!sel || sel.isCollapsed || !sel.rangeCount || !article) { hideChip(); return; }
      const range = sel.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const elNode = node && node.nodeType === 1 ? node : (node && node.parentElement);
      if (!elNode || !article.contains(elNode)) { hideChip(); return; }
      const picked = String(sel.toString() || '').trim();
      if (!picked) { hideChip(); return; }
      let rect = null;
      try { rect = range.getBoundingClientRect(); } catch (e) { rect = null; }
      if (!rect || (!rect.width && !rect.height)) { hideChip(); return; }
      let para = -1;
      const pblock = elNode.closest ? elNode.closest('.vx-docs-pblock') : null;
      if (pblock && article.contains(pblock)) para = Number(pblock.dataset.p) || 0;
      if (para < 0) {
        const blocks = colParagraphBlocks(String(cfg.getMarkdown() || ''));
        const probe = colNormText(picked).slice(0, 40);
        for (let i = 0; i < blocks.length; i++) {
          if (colNormText(blocks[i].text).indexOf(probe) !== -1) { para = i; break; }
        }
        if (para < 0) para = 0;
      }
      showChip(rect.left + rect.width / 2 - 60, rect.bottom + 8, { paragraph: para, quote: picked.slice(0, 300), anchorEl: pblock || null });
    }
    function scheduleCheckSelection() { setTimeout(checkSelection, 0); }
    function onArticleClick(e) {
      if (destroyed || !article) return;
      if (e.target.closest && e.target.closest('.vx-docs-inline-comments')) return;
      if (e.target.closest && e.target.closest('a, button, input, textarea, select')) return;
      if (e.target.closest && e.target.closest('.vx-docs-pmark')) return;
      let hasSel = false;
      try { const s = window.getSelection(); hasSel = !!(s && !s.isCollapsed && String(s.toString() || '').trim()); } catch (err) { hasSel = false; }
      if (hasSel) return;
      const blk = e.target.closest ? e.target.closest('.vx-docs-pblock') : null;
      if (!blk || !article.contains(blk)) return;
      const para = Math.max(0, Number(blk.dataset.p) || 0);
      const blocks = colParagraphBlocks(String(cfg.getMarkdown() || ''));
      const quote = blocks[para] ? blocks[para].text : blk.textContent;
      openPanel(para, quote, blk);
    }
    const onDocDown = () => { if (chip && !chip.hidden) hideChip(); };
    const onWinScroll = () => { if (chip && !chip.hidden) hideChip(); };
    const onWinResize = () => { if (active && panel) placePanel(); };
    if (article) {
      article.addEventListener('click', onArticleClick);
      article.addEventListener('mouseup', scheduleCheckSelection);
      article.addEventListener('keyup', scheduleCheckSelection);
      article.addEventListener('touchend', scheduleCheckSelection, { passive: true });
    }
    const ta0 = cfg.getTextarea ? cfg.getTextarea() : null;
    if (ta0) {
      ta0.addEventListener('mouseup', scheduleCheckSelection);
      ta0.addEventListener('keyup', scheduleCheckSelection);
      ta0.addEventListener('touchend', scheduleCheckSelection, { passive: true });
    }
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('mouseup', scheduleCheckSelection);
    document.addEventListener('keyup', scheduleCheckSelection);
    window.addEventListener('scroll', onWinScroll, true);
    window.addEventListener('resize', onWinResize);
    return {
      decorate: decorate,
      open: function (paragraph, quote) { openPanel(paragraph, quote, null); },
      close: close,
      refresh: refresh,
      isOpen: function () { return !!(panel && active); },
      destroy: function () {
        destroyed = true;
        close();
        if (chip && chip.parentNode) chip.parentNode.removeChild(chip);
        chip = null;
        if (article) {
          article.removeEventListener('click', onArticleClick);
          article.removeEventListener('mouseup', scheduleCheckSelection);
          article.removeEventListener('keyup', scheduleCheckSelection);
          article.removeEventListener('touchend', scheduleCheckSelection);
        }
        if (ta0) {
          ta0.removeEventListener('mouseup', scheduleCheckSelection);
          ta0.removeEventListener('keyup', scheduleCheckSelection);
          ta0.removeEventListener('touchend', scheduleCheckSelection);
        }
        document.removeEventListener('pointerdown', onDocDown, true);
        document.removeEventListener('mouseup', scheduleCheckSelection);
        document.removeEventListener('keyup', scheduleCheckSelection);
        window.removeEventListener('scroll', onWinScroll, true);
        window.removeEventListener('resize', onWinResize);
        removePanelScrim();
      },
    };
  }
  function openHistorySheet(host) {
    const ed = host && host.ed ? host.ed : host;
    if (!ed || ed.destroyed || !ed.col) return null;
    const docId = ed.col.id || ed.id;
    if (!docId) return null;
    const shell = colSheetShell(ed, 'تاریخچهٔ نسخه‌ها', 'تاریخچهٔ نسخه‌ها', 'vx-docs-history-sheet', 'historySheet');
    const panel = shell.panel;
    const close = shell.close;
    const note = document.createElement('div');
    note.className = 'vx-docs-collab-note';
    note.textContent = 'زمان‌نما را جابه‌جا کنید تا نسخه‌های سند را ببینید. بازیابی، نسخهٔ انتخاب‌شده را به‌عنوان یک تغییر تازه ثبت می‌کند.';
    const timeWrap = document.createElement('div');
    timeWrap.className = 'vx-docs-history-slider-wrap';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'vx-docs-history-slider';
    slider.min = '0';
    slider.max = '0';
    slider.step = '1';
    slider.value = '0';
    slider.setAttribute('aria-label', 'زمان نسخه‌های سند');
    const whenEl = document.createElement('div');
    whenEl.className = 'vx-docs-history-when';
    whenEl.textContent = 'در حال بارگذاری نسخه‌ها…';
    timeWrap.appendChild(slider);
    timeWrap.appendChild(whenEl);
    const list = document.createElement('div');
    list.className = 'vx-docs-history-list vx-docs-picker-list';
    const previewWrap = document.createElement('div');
    previewWrap.className = 'vx-docs-history-preview-wrap';
    const previewLabel = document.createElement('div');
    previewLabel.className = 'vx-docs-history-preview-label';
    previewLabel.textContent = 'پیش‌نمایش نسخه';
    const previewMeta = document.createElement('div');
    previewMeta.className = 'vx-docs-history-preview-meta';
    const preview = document.createElement('pre');
    preview.className = 'vx-docs-history-preview';
    preview.setAttribute('dir', 'auto');
    preview.textContent = '';
    previewWrap.appendChild(previewLabel);
    previewWrap.appendChild(previewMeta);
    previewWrap.appendChild(preview);
    const foot = document.createElement('div');
    foot.className = 'vx-docs-sheet-foot';
    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'vx-docs-sheet-btn is-primary';
    restoreBtn.appendChild(iconNode('rotate-ccw'));
    const restoreTxt = document.createElement('span');
    restoreTxt.textContent = 'بازیابی این نسخه';
    restoreBtn.appendChild(restoreTxt);
    foot.appendChild(restoreBtn);
    panel.appendChild(note);
    panel.appendChild(timeWrap);
    panel.appendChild(list);
    panel.appendChild(previewWrap);
    panel.appendChild(foot);
    paintIcons(panel);
    let versions = [];
    let selected = -1;
    let loading = true;
    let restoring = false;
    let previewSeq = 0;
    const cache = new Map();
    function canRestore() { return !!(ed.col && ed.col.canEdit) && !ed.destroyed; }
    function updateRestoreBtn() {
      const v = selected >= 0 ? versions[selected] : null;
      restoreBtn.disabled = restoring || !v || !canRestore();
      restoreTxt.textContent = restoring ? 'در حال بازیابی…' : 'بازیابی این نسخه';
      if (v && !canRestore()) restoreBtn.title = 'فقط خواندنی — امکان بازیابی ندارید';
      else restoreBtn.title = '';
    }
    function renderList() {
      list.textContent = '';
      if (!versions.length) {
        const empty = document.createElement('div');
        empty.className = 'vx-docs-picker-empty';
        empty.textContent = loading ? 'در حال بارگذاری نسخه‌ها…' : 'هنوز نسخه‌ای ثبت نشده است';
        list.appendChild(empty);
        return;
      }
      versions.forEach((v, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vx-docs-history-item' + (i === selected ? ' is-active' : '');
        btn.setAttribute('aria-pressed', i === selected ? 'true' : 'false');
        const av = colAvatarNode(v.by || (ed.col && ed.col.owner) || ed.owner || '');
        const txt = document.createElement('span');
        txt.className = 'vx-docs-history-item-txt';
        const t1 = document.createElement('span');
        t1.className = 'vx-docs-history-item-title';
        const who = v.byName || (v.by ? colUserDisplayShort(v.by) : '');
        t1.textContent = 'نسخهٔ ' + toFa(i + 1) + (who ? (' · ' + who) : '');
        const t2 = document.createElement('span');
        t2.className = 'vx-docs-history-item-sub';
        t2.textContent = (v.ts ? fmtWhen(v.ts) : '') + ' · ' + colVersionSourceLabel(v.source);
        txt.appendChild(t1);
        txt.appendChild(t2);
        btn.appendChild(av);
        btn.appendChild(txt);
        btn.addEventListener('click', () => select(i));
        list.appendChild(btn);
      });
    }
    function colUserDisplayShort(un) {
      const info = colUserInfo(un);
      return (info && (info.displayName || info.username)) || un;
    }
    async function select(i) {
      if (!versions.length) return;
      selected = Math.max(0, Math.min(i, versions.length - 1));
      slider.value = String(selected);
      const v = versions[selected];
      const pos = (selected + 1) + ' از ' + versions.length;
      whenEl.textContent = (v && v.ts ? fmtWhen(v.ts) : '') + ' · ' + pos;
      renderList();
      updateRestoreBtn();
      const seq = ++previewSeq;
      let full = cache.get(v.id);
      if (!full) {
        previewMeta.textContent = 'در حال بارگذاری…';
        try {
          const r = await api('/api/docs/' + encodeURIComponent(docId) + '/versions/' + encodeURIComponent(v.id));
          const d = await r.json().catch(() => ({}));
          if (!r.ok || !d.version) throw new Error((d && d.error) || 'نسخه بارگذاری نشد');
          full = d.version;
          cache.set(v.id, full);
        } catch (e) {
          if (seq !== previewSeq || shell.isClosed()) return;
          previewMeta.textContent = (e && e.message) || 'خطای شبکه';
          preview.textContent = '';
          return;
        }
      }
      if (seq !== previewSeq || shell.isClosed()) return;
      const fullWho = full.byName || (full.by ? colUserDisplayShort(full.by) : '');
      previewMeta.textContent = (full.title || 'بدون عنوان') + (fullWho ? (' · ' + fullWho) : '') + (full.ts ? (' · ' + fmtWhen(full.ts)) : '');
      preview.textContent = String(full.markdown || '') || 'این نسخه خالی است.';
    }
    slider.addEventListener('input', () => { select(Number(slider.value) || 0); });
    restoreBtn.onclick = async () => {
      if (restoring || !canRestore() || selected < 0 || !versions[selected]) return;
      const v = versions[selected];
      let ok = true;
      try {
        if (window.VXShared && typeof window.VXShared.confirmDialog === 'function') {
          ok = await window.VXShared.confirmDialog({
            title: 'بازیابی نسخه',
            text: 'نسخهٔ «' + (v.title || 'بدون عنوان') + '» جایگزین متن فعلی سند می‌شود. متن فعلی در تاریخچه می‌ماند.',
            ok: 'بازیابی', cancel: 'انصراف', danger: true,
          });
        }
      } catch (e) { ok = true; }
      if (!ok || shell.isClosed() || ed.destroyed) return;
      restoring = true;
      updateRestoreBtn();
      try {
        const r = await api('/api/docs/' + encodeURIComponent(docId) + '/versions/' + encodeURIComponent(v.id) + '/restore', { method: 'POST', body: JSON.stringify({}) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.doc) throw new Error((d && d.error) || 'بازیابی ناموفق بود');
        if (!(ed.col && ed.col.joined && ed.col.yjs)) colApplyDocSnapshotLocal(ed, d.doc);
        else if (ed.server) { ed.server.versionCount = Number(d.doc.versionCount) || ed.server.versionCount || 0; }
        say('نسخه بازیابی شد');
        close();
      } catch (e) {
        restoring = false;
        updateRestoreBtn();
        say((e && e.message) || 'بازیابی ناموفق بود');
      }
    };
    async function loadVersions(initial) {
      try {
        const r = await api('/api/docs/' + encodeURIComponent(docId) + '/versions');
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !Array.isArray(d.versions)) throw new Error((d && d.error) || 'تاریخچه بارگذاری نشد');
        if (shell.isClosed() || ed.destroyed) return;
        loading = false;
        const prevId = (!initial && selected >= 0 && versions[selected]) ? versions[selected].id : '';
        versions = d.versions.slice().sort((a, b) => (a.ts || 0) - (b.ts || 0));
        if (ed.server) ed.server.versionCount = versions.length;
        const lastAuto = versions.slice().reverse().find((v) => v && v.source === 'auto');
        if (lastAuto && lastAuto.ts && (!ed.lastSnapshotAt || lastAuto.ts > ed.lastSnapshotAt)) ed.lastSnapshotAt = lastAuto.ts;
        if (!versions.length) {
          whenEl.textContent = 'نسخه‌ای ثبت نشده است';
          renderList();
          updateRestoreBtn();
          return;
        }
        slider.max = String(versions.length - 1);
        if (!initial) {
          let keep = prevId ? versions.findIndex((v) => v.id === prevId) : -1;
          if (keep < 0) keep = versions.length - 1;
          renderList();
          updateRestoreBtn();
          if (selected !== keep) await select(keep);
          return;
        }
        renderList();
        await select(versions.length - 1);
      } catch (e) {
        loading = false;
        if (shell.isClosed() || ed.destroyed) return;
        whenEl.textContent = (e && e.message) || 'تاریخچه بارگذاری نشد';
        renderList();
        updateRestoreBtn();
      }
    }
    let refreshTimer = null;
    shell.sheetObj.refresh = () => {
      if (shell.isClosed()) return;
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { refreshTimer = null; if (!shell.isClosed()) loadVersions(false); }, 80);
    };
    renderList();
    updateRestoreBtn();
    loadVersions(true);
    return shell.sheetObj;
  }
  function openCommentsSheet(host) {
    const ed = host && host.ed ? host.ed : host;
    if (!ed || ed.destroyed || !ed.col) return null;
    const docId = ed.col.id || ed.id;
    if (!docId) return null;
    const shell = colSheetShell(ed, 'نظرات پاراگراف‌ها', 'نظرات پاراگراف‌ها', 'vx-docs-comments-sheet', 'commentsSheet');
    const panel = shell.panel;
    const note = document.createElement('div');
    note.className = 'vx-docs-collab-note';
    note.textContent = 'برای نوشتن نظر، روی هر پاراگراف در متن سند بزنید یا بخشی از متن را انتخاب کنید تا پنل نظر همان‌جا باز شود.';
    const list = document.createElement('div');
    list.className = 'vx-docs-comments-list vx-docs-picker-list';
    panel.appendChild(note);
    panel.appendChild(list);
    paintIcons(panel);
    let busyId = '';
    function currentComments() {
      return Array.isArray(ed.col && ed.col.comments) ? ed.col.comments : [];
    }
    function canResolve(c) {
      const me = colMyName();
      return !!c && (c.author === me || !!(ed.col && ed.col.canEdit));
    }
    function canDelete(c) {
      const me = colMyName();
      return !!c && (c.author === me || !!(ed.col && (ed.col.isOwner || ed.col.canEdit)));
    }
    async function resolveComment(c, resolved) {
      if (!c || busyId) return;
      busyId = c.id;
      try {
        const r = await api('/api/docs/' + encodeURIComponent(docId) + '/comments/' + encodeURIComponent(c.id), {
          method: 'PATCH', body: JSON.stringify({ resolved: !!resolved }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d && d.error) || 'تغییر وضعیت نظر ناموفق بود');
        colApplyComments(ed, d.comments);
      } catch (e) { say((e && e.message) || 'تغییر وضعیت نظر ناموفق بود'); }
      finally { busyId = ''; }
    }
    async function deleteComment(c) {
      if (!c || busyId) return;
      let ok = true;
      try {
        if (window.VXShared && typeof window.VXShared.confirmDialog === 'function') {
          ok = await window.VXShared.confirmDialog({
            title: 'حذف نظر', text: 'این نظر برای همیشه حذف می‌شود.',
            ok: 'حذف', cancel: 'انصراف', danger: true,
          });
        }
      } catch (e) { ok = true; }
      if (!ok) return;
      busyId = c.id;
      try {
        const r = await api('/api/docs/' + encodeURIComponent(docId) + '/comments/' + encodeURIComponent(c.id), { method: 'DELETE' });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d && d.error) || 'حذف نظر ناموفق بود');
        colApplyComments(ed, d.comments);
      } catch (e) { say((e && e.message) || 'حذف نظر ناموفق بود'); }
      finally { busyId = ''; }
    }
    function jumpToComment(c) {
      const para = Math.max(0, Number(c && c.paragraph) || 0);
      const quote = (c && c.quote) || '';
      close();
      if (ed.inlineComments) {
        try {
          if (ed.ui && ed.ui.bodyEl && !ed.ui.bodyEl.classList.contains('mode-preview') && !ed.ui.bodyEl.classList.contains('mode-split')) {
            ed.mode = 'preview';
            if (ed.ui.applyMode) ed.ui.applyMode();
          }
        } catch (e) {}
        ed.inlineComments.open(para, quote);
      }
    }
    function close() { try { shell.close(); } catch (e) {} }
    function draw() {
      if (shell.isClosed()) return;
      list.textContent = '';
      const items = currentComments().slice().sort((a, b) => {
        const ar = a && a.resolved ? 1 : 0, br = b && b.resolved ? 1 : 0;
        if (ar !== br) return ar - br;
        return (a.paragraph || 0) - (b.paragraph || 0) || (a.createdAt || 0) - (b.createdAt || 0);
      });
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'vx-docs-picker-empty';
        empty.textContent = 'هنوز نظری ثبت نشده است. روی یک پاراگراف در متن سند بزنید و اولین نظر را بنویسید.';
        list.appendChild(empty);
        return;
      }
      for (const c of items) {
        if (!c) continue;
        const card = document.createElement('div');
        card.className = 'vx-docs-comment' + (c.resolved ? ' is-resolved' : '');
        const top = document.createElement('div');
        top.className = 'vx-docs-comment-top';
        const who = document.createElement('span');
        who.className = 'vx-docs-comment-author';
        who.textContent = c.authorName || c.author || 'کاربر';
        const meta = document.createElement('span');
        meta.className = 'vx-docs-comment-meta';
        meta.textContent = 'پاراگراف ' + toFa((Number(c.paragraph) || 0) + 1) + (c.createdAt ? (' · ' + fmtWhen(c.createdAt)) : '');
        top.appendChild(who);
        top.appendChild(meta);
        if (c.resolved) {
          const badge = document.createElement('span');
          badge.className = 'vx-docs-comment-resolved';
          badge.textContent = 'حل‌شده';
          top.appendChild(badge);
        }
        card.appendChild(top);
        if (c.quote) {
          const q = document.createElement('div');
          q.className = 'vx-docs-comment-quote';
          q.textContent = '«' + c.quote + '»';
          card.appendChild(q);
        }
        const body = document.createElement('div');
        body.className = 'vx-docs-comment-text';
        body.setAttribute('dir', 'auto');
        body.textContent = String(c.text || '');
        card.appendChild(body);
        const actions = document.createElement('div');
        actions.className = 'vx-docs-comment-actions';
        const jb = document.createElement('button');
        jb.type = 'button';
        jb.className = 'vx-docs-comment-jump';
        jb.textContent = 'نمایش در متن';
        jb.onclick = () => jumpToComment(c);
        actions.appendChild(jb);
        if (canResolve(c)) {
          const rb = document.createElement('button');
          rb.type = 'button';
          rb.className = 'vx-docs-comment-btn';
          rb.appendChild(iconNode(c.resolved ? 'rotate-ccw' : 'check'));
          const rt = document.createElement('span');
          rt.textContent = c.resolved ? 'بازگشایی' : 'حل شد';
          rb.appendChild(rt);
          rb.disabled = !!busyId;
          rb.onclick = () => resolveComment(c, !c.resolved);
          actions.appendChild(rb);
        }
        if (canDelete(c)) {
          const db = document.createElement('button');
          db.type = 'button';
          db.className = 'vx-docs-comment-btn is-danger';
          db.appendChild(iconNode('trash-2'));
          const dt = document.createElement('span');
          dt.textContent = 'حذف';
          db.appendChild(dt);
          db.disabled = !!busyId;
          db.onclick = () => deleteComment(c);
          actions.appendChild(db);
        }
        if (actions.childNodes.length) card.appendChild(actions);
        list.appendChild(card);
      }
      paintIcons(list);
    }
    shell.sheetObj.refresh = () => { if (!shell.isClosed()) draw(); };
    draw();
    (async () => {
      try {
        const r = await api('/api/docs/' + encodeURIComponent(docId) + '/comments');
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !Array.isArray(d.comments)) return;
        if (shell.isClosed() || ed.destroyed) return;
        colApplyComments(ed, d.comments);
      } catch (e) {}
    })();
    return shell.sheetObj;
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
    const groupWrap = document.createElement('div');
    groupWrap.className = 'vx-docs-group-row';
    const groupLabel = document.createElement('label');
    groupLabel.className = 'vx-docs-group-label';
    groupLabel.textContent = 'گروه سند — اعضای گروه فقط خواندنی، مدیران گروه می‌توانند ویرایش کنند';
    const groupSel = document.createElement('select');
    groupSel.className = 'vx-docs-group-select';
    groupSel.setAttribute('aria-label', 'انتخاب گروه سند');
    groupLabel.appendChild(groupSel);
    groupWrap.appendChild(groupLabel);
    const fillGroups = () => {
      if (closed) return;
      const curId = (ed.col && ed.col.groupId) || '';
      const curName = (ed.col && ed.col.groupName) || '';
      groupSel.textContent = '';
      const opt0 = document.createElement('option');
      opt0.value = '';
      opt0.textContent = 'بدون گروه';
      groupSel.appendChild(opt0);
      const gs = (appState() && Array.isArray(appState().groups)) ? appState().groups : [];
      let found = false;
      for (const g of gs) {
        if (!g || !g.id) continue;
        const o = document.createElement('option');
        o.value = g.id;
        o.textContent = g.name || 'گروه';
        if (g.id === curId) { found = true; o.selected = true; }
        groupSel.appendChild(o);
      }
      if (curId && !found) {
        const o = document.createElement('option');
        o.value = curId;
        o.textContent = curName || 'گروه فعلی';
        o.selected = true;
        groupSel.appendChild(o);
      }
      try { groupSel.value = curId; } catch (e) {}
    };
    fillGroups();
    groupSel.addEventListener('change', async () => {
      if (!ed.col || !ed.col.id) return;
      const gid = groupSel.value || null;
      groupSel.disabled = true;
      try {
        const r = await api('/api/docs/' + encodeURIComponent(ed.col.id) + '/group', { method: 'PUT', body: JSON.stringify({ groupId: gid }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.doc) throw new Error((d && d.error) || 'ذخیرهٔ گروه ناموفق بود');
        ed.col.groupId = d.doc.groupId || null;
        ed.col.groupName = d.doc.groupName || null;
        ed.col.groupRole = d.doc.groupRole || null;
        if (ed.server) { ed.server.groupId = ed.col.groupId; ed.server.groupName = ed.col.groupName; ed.server.groupRole = ed.col.groupRole; }
        say(gid ? 'سند به گروه پیوند شد' : 'پیوند گروه برداشته شد');
        fillGroups();
        colRenderPresence(ed);
        updateDocCache(Object.assign({}, ed.server || {}, {
          id: ed.col.id, owner: ed.col.owner, canEdit: !!ed.col.canEdit, isOwner: !!ed.col.isOwner,
          groupId: ed.col.groupId, groupName: ed.col.groupName, groupShared: !!ed.col.groupId,
        }));
      } catch (e) {
        say((e && e.message) || 'ذخیرهٔ گروه ناموفق بود');
        fillGroups();
      } finally {
        groupSel.disabled = false;
      }
    });
    panel.appendChild(head);
    panel.appendChild(note);
    panel.appendChild(groupWrap);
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
      try { fillGroups(); } catch (e) {}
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
    if (type === 'doc-y') { colYApplyIncoming(ed, d); return; }
    if (type === 'doc-ack') { colHandleAck(ed, d); return; }
    if (type === 'doc-comments') {
      if (Array.isArray(d.comments)) {
        colApplyComments(ed, d.comments);
      }
      return;
    }
    if (type === 'doc-history-updated') {
      if (col.historySheet && col.historySheet.refresh) { try { col.historySheet.refresh(); } catch (e) {} }
      return;
    }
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
      if (d.groupId !== undefined) {
        col.groupId = d.groupId || null;
        if (col.groupId) {
          const gs = (appState() && Array.isArray(appState().groups)) ? appState().groups : [];
          const g = gs.find((x) => x && x.id === col.groupId);
          col.groupName = (g && g.name) || (d.groupName !== undefined ? d.groupName : col.groupName) || null;
        } else {
          col.groupName = null;
          col.groupRole = null;
        }
      } else if (d.groupName !== undefined) {
        col.groupName = d.groupName || null;
      }
      if (d.groupRole !== undefined) col.groupRole = d.groupRole;
      if (ed.server) {
        ed.server.collaborators = col.collaborators.slice();
        ed.server.groupId = col.groupId;
        ed.server.groupName = col.groupName;
        ed.server.groupRole = col.groupRole;
      }
      colSyncYLocalUser(ed);
      colUpdateShareBtn(ed);
      colRenderPresence(ed);
      if (col.shareSheet && col.shareSheet.refresh) col.shareSheet.refresh();
      return;
    }
    if (type === 'doc-role') {
      if (Array.isArray(d.collaborators)) col.collaborators = d.collaborators.slice();
      if (d.groupId !== undefined) {
        col.groupId = d.groupId || null;
        if (col.groupId) {
          const gs = (appState() && Array.isArray(appState().groups)) ? appState().groups : [];
          const g = gs.find((x) => x && x.id === col.groupId);
          if (g && g.name) col.groupName = g.name;
        } else {
          col.groupName = null;
        }
      }
      if (d.groupRole !== undefined) col.groupRole = d.groupRole;
      else if (d.canEdit) col.groupRole = 'admin';
      if (ed.server) {
        ed.server.collaborators = col.collaborators.slice();
        ed.server.groupId = col.groupId;
        ed.server.groupName = col.groupName;
        ed.server.groupRole = col.groupRole;
      }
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
      const wasJoined = !!col.joined;
      col.joining = false;
      /* A rejected join leaves us unjoined; an error for an in-flight frame while we
         are already in the room must not tear down the live session. */
      if (!wasJoined) col.joined = false;
      if (d.error) {
        try { if (ed.ui && ed.ui.setStatus) ed.ui.setStatus(d.error, 'error'); } catch (e) {}
        say(d.error);
      }
      colRenderPresence(ed);
      if (!wasJoined) colResolveFlush(ed);
      return;
    }
  }
  function debugState() {
    const ed = C.activeEd;
    if (!ed || !ed.col) return { active: false };
    const col = ed.col;
    const yUsers = [];
    if (col.yjs && col.awareness) {
      try {
        for (const [, st] of col.awareness.getStates()) {
          if (st && st.user && st.user.username) {
            yUsers.push({ username: st.user.username, name: st.user.name || '', color: Number(st.user.color) || 0, canEdit: !!st.user.canEdit, cursor: st.cursor || null });
          }
        }
      } catch (e) {}
    }
    return {
      active: true, id: col.id, joined: !!col.joined, canEdit: !!col.canEdit,
      isOwner: !!col.isOwner, pending: col.pending ? col.pending.size : 0,
      lines: col.lines ? col.lines.length : 0, rev: ed.server && ed.server.rev,
      users: (col.users || []).map((u) => ({ username: u.username, canEdit: !!u.canEdit, cursor: u.cursor || null })),
      collaborators: (col.collaborators || []).slice(),
      savedRev: ed.savedRev, revLocal: ed.rev,
      text: (ed.ui && ed.ui.ta && ed.ui.ta.value) || '',
      yjs: !!col.yjs, ySynced: !!col.ySynced, yText: (col.ytext && col.ytext.toString()) || '',
      yUsers: yUsers,
      groupId: col.groupId || null, groupName: col.groupName || null, groupRole: col.groupRole || null,
      comments: Array.isArray(col.comments) ? col.comments.length : 0,
      commentCount: Number(col.commentCount) || 0,
      versionCount: ed.server && Number(ed.server.versionCount) ? Number(ed.server.versionCount) : 0,
      canComment: !!(ed.id || col.id),
      hasHistory: !!(ed.id || col.id),
      historyOpen: !!(ed.col && ed.col.historySheet),
      commentsOpen: !!(ed.col && ed.col.commentsSheet),
    };
  }

  C.attachCollab = collabAttach;
  C.reconcileLines = reconcileLines;
  C.applyRemoteOps = applyRemoteOps;
  C.onSocketMessage = onSocketMessage;
  C.onSocketOpen = onSocketOpen;
  C.onSocketClose = onSocketClose;
  C.openCollabSheet = openCollabSheet;
  C.openHistorySheet = openHistorySheet;
  C.openCommentsSheet = openCommentsSheet;
  C.YjsSupport = colYBundle;
  C.debugState = debugState;
  C.leave = collabLeave;
  window.VXDocCollab = C;

  window.VXDocs = D;
})();
