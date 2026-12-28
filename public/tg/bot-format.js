/* VORTEXGRAM — safe Telegram-style entity renderer for bot messages.
 * Stage 20 (phase 3). Renders plain text + server-parsed entities with DOM
 * APIs only (createElement / textContent / appendChild). No markup string is
 * ever evaluated, so bot text can never inject HTML, scripts or CSS.
 *
 * Public API: window.VXBotFormat = { render, fragment, apply, hasEntities, isSafeUrl }
 */
(function () {
  'use strict';

  var WRAP_TAGS = {
    bold: 'strong',
    italic: 'em',
    underline: 'u',
    strikethrough: 's'
  };

  function isSafeUrl(raw) {
    var url = String(raw == null ? '' : raw).trim();
    if (!url || url.length > 2048) return null;
    if (/[\u0000-\u001f\u007f\s]/.test(url)) return null;
    if (!/^https?:\/\//i.test(url)) return null;
    try {
      var u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (!u.hostname) return null;
      return u.toString();
    } catch (e) { return null; }
  }

  function makeEl(tag, cls) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    return el;
  }

  function appendTextBreaks(parent, str) {
    var text = String(str == null ? '' : str);
    if (!text) return;
    var parts = text.split('\n');
    for (var i = 0; i < parts.length; i++) {
      if (i) parent.appendChild(document.createElement('br'));
      if (parts[i]) parent.appendChild(document.createTextNode(parts[i]));
    }
  }

  function rawText(text, start, end) {
    return String(text || '').slice(start, end);
  }

  function copyToClipboard(txt, done) {
    function fallback() {
      var ok = false;
      try {
        var ta = document.createElement('textarea');
        ta.value = txt;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        document.body.appendChild(ta);
        ta.select();
        if (typeof document.execCommand === 'function') ok = !!document.execCommand('copy');
        ta.remove();
      } catch (e) { ok = false; }
      done(ok);
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(txt).then(function () { done(true); }, fallback);
        return;
      }
    } catch (e) { /* fall through */ }
    fallback();
  }

  function normalizeEntities(entities, textLen) {
    if (!Array.isArray(entities)) return [];
    var out = [];
    for (var i = 0; i < entities.length && out.length < 100; i++) {
      var e = entities[i];
      if (!e || typeof e !== 'object') continue;
      var type = String(e.type || '').toLowerCase();
      if (!type) continue;
      var offset = Number(e.offset);
      var length = Number(e.length);
      if (!isFinite(offset) || !isFinite(length)) continue;
      offset = Math.floor(offset);
      length = Math.floor(length);
      if (offset < 0 || length <= 0 || offset >= textLen) continue;
      if (offset + length > textLen) length = textLen - offset;
      if (length <= 0) continue;
      var item = { type: type, offset: offset, length: length };
      if (e.url) item.url = String(e.url);
      if (e.language) item.language = String(e.language).slice(0, 20);
      out.push(item);
    }
    out.sort(function (a, b) {
      if (a.offset !== b.offset) return a.offset - b.offset;
      return (b.offset + b.length) - (a.offset + a.length);
    });
    return out;
  }

  function toggleSpoiler(el) {
    var revealed = el.classList.toggle('revealed');
    el.setAttribute('aria-expanded', revealed ? 'true' : 'false');
    el.setAttribute('aria-label', revealed ? 'اسپویلر نمایش داده شد' : 'نمایش اسپویلر');
  }

  function makeSpoiler(parent, text, ent, nested, renderSlice) {
    var sp = makeEl('span', 'vxf-spoiler');
    sp.setAttribute('role', 'button');
    sp.setAttribute('tabindex', '0');
    sp.setAttribute('aria-expanded', 'false');
    sp.setAttribute('aria-label', 'نمایش اسپویلر');
    var inner = makeEl('span', 'vxf-spoiler-body');
    renderSlice(inner, text, nested, ent.offset, ent.offset + ent.length);
    sp.appendChild(inner);
    sp.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      toggleSpoiler(sp);
    });
    sp.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
        ev.preventDefault();
        ev.stopPropagation();
        toggleSpoiler(sp);
      }
    });
    parent.appendChild(sp);
  }

  function makeCodeBlock(parent, text, ent) {
    var codeText = rawText(text, ent.offset, ent.offset + ent.length);
    var wrap = makeEl('div', 'vxf-pre');
    var head = makeEl('div', 'vxf-pre-head');
    var lang = makeEl('span', 'vxf-pre-lang');
    var label = (ent.language || '').replace(/[^a-zA-Z0-9_+#.-]/g, '').slice(0, 20);
    lang.textContent = label || 'کد';
    lang.setAttribute('dir', 'ltr');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vxf-copy';
    btn.setAttribute('aria-label', 'کپی کد');
    var btnLabel = document.createElement('span');
    btnLabel.className = 'vxf-copy-label';
    btnLabel.textContent = 'کپی';
    btn.appendChild(btnLabel);
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      copyToClipboard(codeText, function (ok) {
        btnLabel.textContent = ok ? 'کپی شد' : 'ناموفق';
        btn.classList.toggle('copied', !!ok);
        setTimeout(function () {
          btnLabel.textContent = 'کپی';
          btn.classList.remove('copied');
        }, 1600);
      });
    });
    head.appendChild(lang);
    head.appendChild(btn);
    var pre = makeEl('pre', 'vxf-pre-body');
    pre.setAttribute('dir', 'ltr');
    pre.setAttribute('tabindex', '0');
    var code = document.createElement('code');
    code.textContent = codeText;
    pre.appendChild(code);
    wrap.appendChild(head);
    wrap.appendChild(pre);
    parent.appendChild(wrap);
  }

  function makeBlockquote(parent, text, ent, nested, renderSlice, expandable) {
    if (expandable) {
      var details = makeEl('details', 'vxf-quote vxf-quote-exp');
      var summary = makeEl('summary', 'vxf-quote-sum');
      summary.textContent = 'نقل‌قول';
      var body = makeEl('blockquote', 'vxf-quote-body');
      renderSlice(body, text, nested, ent.offset, ent.offset + ent.length);
      details.appendChild(summary);
      details.appendChild(body);
      parent.appendChild(details);
      return;
    }
    var q = makeEl('blockquote', 'vxf-quote');
    renderSlice(q, text, nested, ent.offset, ent.offset + ent.length);
    parent.appendChild(q);
  }

  function renderEntity(parent, text, ent, nested, renderSlice) {
    var start = ent.offset;
    var end = ent.offset + ent.length;
    var type = ent.type;
    if (type === 'code') {
      var code = makeEl('code', 'vxf-code');
      code.setAttribute('dir', 'ltr');
      code.textContent = rawText(text, start, end);
      parent.appendChild(code);
      return;
    }
    if (type === 'pre') {
      makeCodeBlock(parent, text, ent);
      return;
    }
    if (type === 'spoiler') {
      makeSpoiler(parent, text, ent, nested, renderSlice);
      return;
    }
    if (type === 'blockquote' || type === 'expandable_blockquote') {
      makeBlockquote(parent, text, ent, nested, renderSlice, type === 'expandable_blockquote');
      return;
    }
    if (type === 'text_link') {
      var safe = isSafeUrl(ent.url);
      if (safe) {
        var a = document.createElement('a');
        a.className = 'vxf-link';
        a.href = safe;
        a.target = '_blank';
        a.rel = 'noopener noreferrer nofollow';
        renderSlice(a, text, nested, start, end);
        a.addEventListener('click', function (ev) { ev.stopPropagation(); });
        parent.appendChild(a);
        return;
      }
      renderSlice(parent, text, nested, start, end);
      return;
    }
    var tag = WRAP_TAGS[type];
    if (!tag) {
      renderSlice(parent, text, nested, start, end);
      return;
    }
    var el = document.createElement(tag);
    el.className = 'vxf-' + type;
    renderSlice(el, text, nested, start, end);
    parent.appendChild(el);
  }

  function renderSlice(parent, text, candidates, start, end) {
    var list = [];
    for (var i = 0; i < candidates.length; i++) {
      var e = candidates[i];
      if (e.offset >= start && e.offset + e.length <= end && e.length > 0) list.push(e);
    }
    list.sort(function (a, b) {
      if (a.offset !== b.offset) return a.offset - b.offset;
      return (b.offset + b.length) - (a.offset + a.length);
    });
    var cursor = start;
    for (var k = 0; k < list.length; k++) {
      var ent = list[k];
      if (ent.offset < cursor) continue;
      var entEnd = ent.offset + ent.length;
      if (ent.offset > cursor) appendTextBreaks(parent, text.slice(cursor, ent.offset));
      var nested = [];
      for (var j = 0; j < list.length; j++) {
        var x = list[j];
        if (x === ent) continue;
        if (x.offset >= ent.offset && x.offset + x.length <= entEnd) nested.push(x);
      }
      renderEntity(parent, text, ent, nested, renderSlice);
      cursor = entEnd;
    }
    if (cursor < end) appendTextBreaks(parent, text.slice(cursor, end));
  }

  function fragment(text, entities) {
    var frag = document.createDocumentFragment();
    var str = String(text == null ? '' : text);
    var ents = normalizeEntities(entities, str.length);
    if (!ents.length) {
      appendTextBreaks(frag, str);
      return frag;
    }
    renderSlice(frag, str, ents, 0, str.length);
    return frag;
  }

  function render(el, text, entities) {
    if (!el) return el;
    el.classList.add('vxf-root');
    el.setAttribute('dir', 'auto');
    while (el.firstChild) el.removeChild(el.firstChild);
    el.appendChild(fragment(text, entities));
    return el;
  }

  function apply(el, m) {
    if (!el || !m) return el;
    return render(el, m.content || '', Array.isArray(m.entities) ? m.entities : []);
  }

  function hasEntities(m) {
    return !!(m && Array.isArray(m.entities) && m.entities.length > 0);
  }

  window.VXBotFormat = {
    render: render,
    fragment: fragment,
    apply: apply,
    hasEntities: hasEntities,
    isSafeUrl: isSafeUrl
  };
})();
