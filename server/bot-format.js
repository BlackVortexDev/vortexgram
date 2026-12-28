// VORTEXGRAM — safe Bot API text formatting (Stage 20 phase 3).
//
// Bots may send `parse_mode: 'HTML' | 'MarkdownV2' | 'Markdown'` (case
// sensitive, matching Telegram) or plain text. Instead of trusting any HTML,
// we parse the input ourselves into:
//   { text: '<plain text>', entities: [{ type, offset, length, url?, language? }] }
// The client renders entities with DOM APIs only (no innerHTML), so a bot can
// never inject markup, scripts or CSS. Offsets are UTF-16 code unit offsets
// (the same units the browser uses), entities are properly nested.
//
// Supported entity types:
//   bold, italic, underline, strikethrough, spoiler, code, pre, blockquote,
//   expandable_blockquote, text_link
'use strict';

const MAX_ENTITIES = 100;
const MAX_DEPTH = 16;
const MAX_TEXT = 4096;
const MAX_CAPTION = 1024;

const RESERVED_MD2 = new Set(['_', '*', '[', ']', '(', ')', '~', '`', '>', '#', '+', '-', '=', '|', '{', '}', '.', '!']);

function isSafeLinkUrl(raw) {
  const url = String(raw || '').trim();
  if (!url || url.length > 2048) return null;
  // Refuse control characters / whitespace inside the URL.
  if (/[\u0000-\u001f\u007f\s]/.test(url)) return null;
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u.toString();
  } catch (e) {
    return null;
  }
}

function makeBuilder() {
  const out = { text: '', entities: [] };
  return {
    out,
    append(s) { if (s) out.text += s; },
    textLen() { return out.text.length; },
    entity(type, start, end, extra) {
      const length = end - start;
      if (length <= 0) return;
      const e = { type, offset: start, length };
      if (extra && extra.url) e.url = extra.url;
      if (extra && extra.language) e.language = extra.language;
      out.entities.push(e);
    }
  };
}

function decodeHtmlEntities(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, body) => {
    const low = body.toLowerCase();
    if (low === 'lt') return '<';
    if (low === 'gt') return '>';
    if (low === 'amp') return '&';
    if (low === 'quot') return '"';
    if (low === 'apos') return "'";
    if (body[0] === '#') {
      let cp;
      try {
        cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      } catch (e) { return m; }
      if (!Number.isFinite(cp) || cp < 32 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return m;
      try { return String.fromCodePoint(cp); } catch (e) { return m; }
    }
    return m;
  });
}

function finalize(b) {
  const out = b.out;
  const seen = new Set();
  out.entities = out.entities
    .filter((e) => e.offset >= 0 && e.length > 0 && e.offset + e.length <= out.text.length)
    .sort((a, c) => a.offset - c.offset || c.length - a.length)
    .filter((e) => {
      const key = e.type + ':' + e.offset + ':' + e.length;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  if (out.entities.length > MAX_ENTITIES) {
    return { ok: false, error: 'تعداد استایل‌های متن بیش از ' + MAX_ENTITIES + ' است' };
  }
  return { ok: true, text: out.text, entities: out.entities };
}

function parseError(msg) {
  return { ok: false, error: 'متن قابل تجزیه نیست: ' + msg };
}

/* ------------------------------ HTML mode ------------------------------ */

const HTML_TAG_TYPES = {
  b: 'bold', strong: 'bold',
  i: 'italic', em: 'italic',
  u: 'underline', ins: 'underline',
  s: 'strikethrough', strike: 'strikethrough', del: 'strikethrough',
  'tg-spoiler': 'spoiler',
};

function parseHtmlAttrs(raw) {
  const attrs = {};
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && /\s/.test(raw[i])) i++;
    if (i >= n) break;
    const nameMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(raw.slice(i));
    if (!nameMatch) return { error: 'ویژگی نامعتبر در تگ HTML' };
    const name = nameMatch[0].toLowerCase();
    i += nameMatch[0].length;
    while (i < n && /\s/.test(raw[i])) i++;
    if (attrs[name] !== undefined) return { error: 'ویژگی تکراری ' + name };
    if (raw[i] === '=') {
      i++;
      while (i < n && /\s/.test(raw[i])) i++;
      const q = raw[i];
      if (q !== '"' && q !== "'") return { error: 'مقدار ویژگی باید داخل کوتیشن باشد' };
      const end = raw.indexOf(q, i + 1);
      if (end === -1) return { error: 'کوتیشن ویژگی بسته نشده است' };
      attrs[name] = decodeHtmlEntities(raw.slice(i + 1, end));
      i = end + 1;
    } else {
      // Boolean attribute (only <blockquote expandable> is accepted later).
      attrs[name] = true;
    }
  }
  return { attrs };
}

function parseHtml(raw) {
  const b = makeBuilder();
  const stack = [];
  let preDepth = 0;
  let i = 0;
  const n = raw.length;

  function pushText(s) {
    if (!s) return;
    b.append(s);
  }

  function openTag(frame) {
    if (stack.length >= MAX_DEPTH) throw new Error('عمق تگ‌ها زیاد است');
    if (preDepth > 0) {
      // Inside <pre> only <code class="language-..."> is tolerated (it sets language).
      if (frame.tag === 'code') {
        const pre = stack.find((f) => f.tag === 'pre');
        if (frame.language && pre) pre.language = frame.language;
        return; // treated as transparent
      }
      throw new Error('تگ <' + frame.tag + '> درون <pre> مجاز نیست');
    }
    frame.start = b.textLen();
    stack.push(frame);
  }

  function closeTag(tag) {
    if (preDepth > 0 && tag === 'code') return; // transparent helper
    const top = stack[stack.length - 1];
    if (!top || top.tag !== tag) throw new Error('تگ بستهٔ نادرست </' + tag + '>');
    stack.pop();
    if (top.tag === 'pre') preDepth--;
    if (top.type) b.entity(top.type, top.start, b.textLen(), { url: top.url, language: top.language });
  }

  try {
    while (i < n) {
      const lt = raw.indexOf('<', i);
      if (lt === -1) {
        pushText(decodeHtmlEntities(raw.slice(i)));
        break;
      }
      if (lt > i) pushText(decodeHtmlEntities(raw.slice(i, lt)));
      const gt = raw.indexOf('>', lt + 1);
      if (gt === -1) throw new Error('تگ بسته‌نشده در HTML');
      const inner = raw.slice(lt + 1, gt);
      if (!inner || inner.indexOf('<') !== -1) throw new Error('تگ HTML نامعتبر');
      i = gt + 1;

      if (inner[0] === '/') {
        const m = /^\/\s*([a-zA-Z][a-zA-Z0-9-]*)\s*$/.exec(inner);
        if (!m) throw new Error('تگ بستهٔ نامعتبر در HTML');
        closeTag(m[1].toLowerCase());
        continue;
      }

      const tm = /^([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*)$/.exec(inner);
      if (!tm) throw new Error('تگ باز نامعتبر در HTML');
      const tag = tm[1].toLowerCase();
      const attrRaw = tm[2] || '';
      const parsedAttrs = parseHtmlAttrs(attrRaw);
      if (parsedAttrs.error) throw new Error(parsedAttrs.error);
      const attrs = parsedAttrs.attrs;
      const attrKeys = Object.keys(attrs);

      if (tag === 'a') {
        if (attrKeys.length !== 1 || attrs.href === undefined) {
          if (attrKeys.length === 0) throw new Error('تگ <a> به href نیاز دارد');
          throw new Error('فقط href روی تگ <a> مجاز است');
        }
        if (preDepth > 0) throw new Error('لینک درون <pre> مجاز نیست');
        const url = isSafeLinkUrl(attrs.href);
        if (!url) throw new Error('آدرس لینک باید http/https معتبر باشد');
        openTag({ tag: 'a', type: 'text_link', url });
        continue;
      }
      if (tag === 'span') {
        if (attrKeys.length !== 1 || attrs['class'] !== 'tg-spoiler') throw new Error('فقط <span class="tg-spoiler"> مجاز است');
        openTag({ tag: 'span', type: 'spoiler' });
        continue;
      }
      if (tag === 'blockquote') {
        if (attrKeys.length !== 0 && !(attrKeys.length === 1 && attrs.expandable === true)) {
          throw new Error('فقط ویژگی expandable روی <blockquote> مجاز است');
        }
        if (stack.some((f) => f.tag === 'blockquote')) throw new Error('نقل‌قول تودرتو مجاز نیست');
        if (preDepth > 0) throw new Error('نقل‌قول درون <pre> مجاز نیست');
        const expandable = attrs.expandable === true;
        openTag({ tag: 'blockquote', type: expandable ? 'expandable_blockquote' : 'blockquote' });
        continue;
      }
      if (tag === 'pre') {
        if (attrKeys.length !== 0) throw new Error('ویژگی روی <pre> مجاز نیست');
        if (preDepth > 0) throw new Error('pre تودرتو مجاز نیست');
        openTag({ tag: 'pre', type: 'pre' });
        preDepth++;
        continue;
      }
      if (tag === 'code') {
        if (attrKeys.length) {
          if (attrKeys.length !== 1 || !/^language-[a-zA-Z0-9_+#.-]{1,32}$/.test(attrs['class'] || '')) {
            throw new Error('فقط کلاس language-* روی <code> مجاز است');
          }
        }
        if (preDepth > 0) {
          // e.g. <pre><code class="language-js">…</code></pre>
          const pre = stack.find((f) => f.tag === 'pre');
          if (pre && attrs['class']) pre.language = attrs['class'].slice('language-'.length);
          openTag({ tag: 'code' });
          continue;
        }
        if (stack.some((f) => f.tag === 'code' || f.tag === 'pre')) throw new Error('code تودرتو مجاز نیست');
        openTag({ tag: 'code', type: 'code' });
        continue;
      }
      const mapped = HTML_TAG_TYPES[tag];
      if (!mapped) throw new Error('تگ <' + tag + '> پشتیبانی نمی‌شود');
      if (attrKeys.length) throw new Error('ویژگی روی <' + tag + '> مجاز نیست');
      if (preDepth > 0) throw new Error('استایل درون <pre> مجاز نیست');
      openTag({ tag, type: mapped });
    }
    if (stack.length) throw new Error('تگ ' + stack[stack.length - 1].tag + ' بسته نشده است');
  } catch (e) {
    return parseError(String((e && e.message) || e));
  }
  return finalize(b);
}

/* ---------------------------- MarkdownV2 mode --------------------------- */

function parseMarkdownV2(raw) {
  const b = makeBuilder();
  const n = raw.length;
  let i = 0;
  let depth = 0;

  function fail(msg) {
    const e = new Error(msg);
    e.userFacing = true;
    throw e;
  }

  function unescapeLiteral(ch) {
    // Backslash escape: any escaped char is output literally.
    if (i + 1 >= n) fail('بک‌اسلش در پایان متن');
    b.append(raw[i + 1]);
    i += 2;
  }

  function parseCodeInline() {
    i++; // opening `
    let text = '';
    while (i < n) {
      const ch = raw[i];
      if (ch === '`') {
        i++;
        const start = b.textLen();
        b.append(text);
        b.entity('code', start, b.textLen());
        return;
      }
      if (ch === '\\' && i + 1 < n && (raw[i + 1] === '`' || raw[i + 1] === '\\')) {
        text += raw[i + 1];
        i += 2;
        continue;
      }
      text += ch;
      i++;
    }
    fail('کد درون‌خطی بسته نشده است');
  }

  function parsePre() {
    i += 3; // ```
    let language = '';
    let contentStart = i;
    // Language only when the opening fence line has a newline before the close.
    const nl = raw.indexOf('\n', i);
    const closeSameLine = raw.indexOf('```', i);
    if (nl !== -1 && (closeSameLine === -1 || nl < closeSameLine)) {
      const prefix = raw.slice(i, nl);
      if (/^[a-zA-Z0-9_+#.-]{0,32}$/.test(prefix)) {
        language = prefix;
        contentStart = nl + 1;
      } else {
        contentStart = nl; // treat line as content (keep newline)
      }
    }
    const end = raw.indexOf('```', contentStart);
    if (end === -1) fail('بلوک کد بسته نشده است');
    let content = raw.slice(contentStart, end);
    // Inside pre/code only ` and \ are escapable.
    content = content.replace(/\\([`\\])/g, '$1');
    i = end + 3;
    const start = b.textLen();
    b.append(content);
    if (language) b.entity('pre', start, b.textLen(), { language });
    else b.entity('pre', start, b.textLen());
  }

  function parseLink() {
    i++; // [
    const start = b.textLen();
    parseSeq({ stops: [']'], allowFormats: true, noBlock: true });
    if (raw[i] !== ']') fail('لینک بسته نشده است');
    i++;
    if (raw[i] !== '(') fail('بعد از ] باید ( باشد');
    i++;
    let urlRaw = '';
    let closed = false;
    while (i < n) {
      const ch = raw[i];
      if (ch === '\\' && i + 1 < n && (raw[i + 1] === ')' || raw[i + 1] === '\\')) {
        urlRaw += raw[i + 1];
        i += 2;
        continue;
      }
      if (ch === ')') { closed = true; i++; break; }
      if (ch === '(') fail('پرانتز داخل آدرس باید escape شود');
      urlRaw += ch;
      i++;
    }
    if (!closed) fail('آدرس لینک بسته نشده است');
    const url = isSafeLinkUrl(urlRaw);
    if (!url) fail('آدرس لینک باید http/https معتبر باشد');
    b.entity('text_link', start, b.textLen(), { url });
  }

  function parseQuote(expandable) {
    const start = b.textLen();
    if (expandable) {
      i += 3; // **>
      if (raw[i] === ' ') i++;
      const innerStart = b.textLen();
      parseSeq({ stops: ['||'], allowFormats: true, noBlock: true, inExpandable: true });
      if (!raw.startsWith('||', i)) fail('نقل‌قول قابل بازشدن بسته نشده است');
      i += 2;
      b.entity('expandable_blockquote', start, b.textLen());
      return;
    }
    // Regular blockquote: one or more consecutive lines starting with ">".
    let first = true;
    for (;;) {
      if (first) { i++; } else { /* '>' consumed by caller loop */ }
      if (raw[i] === ' ') i++;
      parseSeq({ stops: ['\n'], allowFormats: true, noBlock: true, lineStop: true });
      first = false;
      if (raw[i] === '\n' && i + 1 < n && raw[i + 1] === '>' && raw.slice(i + 1, i + 4) !== '**>') {
        b.append('\n');
        i += 2; // consume newline + '>'
        continue;
      }
      break;
    }
    b.entity('blockquote', start, b.textLen());
  }

  function parseDelimited(delimiter, type) {
    i += delimiter.length;
    const start = b.textLen();
    parseSeq({ stops: [delimiter], allowFormats: true, noBlock: true });
    if (!raw.startsWith(delimiter, i)) fail('استایل بسته نشده است');
    i += delimiter.length;
    b.entity(type, start, b.textLen());
  }

  function parseSeq(opts) {
    if (++depth > MAX_DEPTH) fail('عمق استایل‌ها زیاد است');
    const stops = (opts && opts.stops) || [];
    const sortedStops = stops.slice().sort((a, c) => c.length - a.length);
    let lineStart = b.textLen() === 0 || b.out.text[b.out.text.length - 1] === '\n';

    while (i < n) {
      // End conditions
      let stopped = false;
      for (const s of sortedStops) {
        if (raw.startsWith(s, i)) { stopped = true; break; }
      }
      if (stopped) break;
      if (opts && opts.lineStop && raw[i] === '\n') break;

      const ch = raw[i];
      if (ch === '\n') {
        b.append('\n');
        i++;
        lineStart = true;
        continue;
      }

      if (!opts.noBlock && lineStart) {
        if (raw.startsWith('**>', i)) {
          parseQuote(true);
          lineStart = false;
          continue;
        }
        if (ch === '>') {
          parseQuote(false);
          lineStart = false;
          continue;
        }
      }

      if (ch === '\\') { unescapeLiteral(); lineStart = false; continue; }

      if (ch === '`') {
        if (raw.startsWith('```', i)) parsePre();
        else parseCodeInline();
        lineStart = false;
        continue;
      }

      if (ch === '*') {
        if (raw.startsWith('**>', i) && opts.noBlock) {
          // Inside quotes **> is not special: '*' is reserved anyway.
          fail('کاراکتر * باید escape شود');
        }
        parseDelimited('*', 'bold');
        lineStart = false;
        continue;
      }
      if (ch === '_') {
        if (raw.startsWith('__', i)) parseDelimited('__', 'underline');
        else parseDelimited('_', 'italic');
        lineStart = false;
        continue;
      }
      if (ch === '~') {
        parseDelimited('~', 'strikethrough');
        lineStart = false;
        continue;
      }
      if (ch === '|') {
        if (raw.startsWith('||', i)) {
          if (opts.inExpandable) {
            // Let the stop condition handle it; if we're here a nested spoiler is not allowed.
            if (!sortedStops.includes('||')) parseDelimited('||', 'spoiler');
            else fail('اسپویلر درون نقل‌قول قابل بازشدن مجاز نیست');
          } else {
            parseDelimited('||', 'spoiler');
          }
          lineStart = false;
          continue;
        }
        fail('کاراکتر | باید با \\ escape شود');
      }
      if (ch === '[') {
        parseLink();
        lineStart = false;
        continue;
      }
      if (RESERVED_MD2.has(ch)) {
        fail("کاراکتر '" + ch + "' در MarkdownV2 باید با \\ escape شود");
      }
      b.append(ch);
      i++;
      lineStart = false;
    }
    depth--;
    return true;
  }

  try {
    parseSeq({ stops: [], allowFormats: true, noBlock: false });
  } catch (e) {
    return parseError(String((e && e.message) || e));
  }
  return finalize(b);
}

/* --------------------------- Legacy Markdown --------------------------- */

function parseLegacyMarkdown(raw) {
  const b = makeBuilder();
  const n = raw.length;
  let i = 0;

  function findClose(delim, from) {
    for (let k = from; k < n; k++) {
      if (raw[k] === '\\') { k++; continue; }
      if (raw.startsWith(delim, k)) return k;
    }
    return -1;
  }

  function parseRange(end, allowFormat) {
    while (i < end) {
      const ch = raw[i];
      if (ch === '\\' && i + 1 < end) {
        b.append(raw[i + 1]);
        i += 2;
        continue;
      }
      if (!allowFormat) {
        b.append(ch);
        i++;
        continue;
      }
      if (raw.startsWith('```', i)) {
        const close = raw.indexOf('```', i + 3);
        if (close !== -1 && close < end) {
          const start = b.textLen();
          b.append(raw.slice(i + 3, close));
          b.entity('pre', start, b.textLen());
          i = close + 3;
          continue;
        }
        // Unclosed fence stays literal (don't let it pair as inline code).
        b.append('```');
        i += 3;
        continue;
      }
      if (ch === '`') {
        const close = raw.indexOf('`', i + 1);
        if (close !== -1 && close < end) {
          const start = b.textLen();
          b.append(raw.slice(i + 1, close));
          b.entity('code', start, b.textLen());
          i = close + 1;
          continue;
        }
      }
      if (ch === '*' || ch === '_') {
        const close = findClose(ch, i + 1);
        if (close !== -1 && close < end && close > i + 1) {
          i++;
          const start = b.textLen();
          parseRange(close, true);
          b.entity(ch === '*' ? 'bold' : 'italic', start, b.textLen());
          i = close + 1;
          continue;
        }
      }
      if (ch === '[') {
        const closeBracket = raw.indexOf(']', i + 1);
        if (closeBracket !== -1 && closeBracket < end - 1 && raw[closeBracket + 1] === '(') {
          const closeParen = raw.indexOf(')', closeBracket + 2);
          if (closeParen !== -1 && closeParen < end) {
            const url = isSafeLinkUrl(raw.slice(closeBracket + 2, closeParen));
            if (url) {
              const start = b.textLen();
              i++;
              const savedEnd = end;
              // Parse label until ]
              while (i < closeBracket && i < savedEnd) {
                if (raw[i] === '\\' && i + 1 < closeBracket) { b.append(raw[i + 1]); i += 2; continue; }
                b.append(raw[i]); i++;
              }
              b.entity('text_link', start, b.textLen(), { url });
              i = closeParen + 1;
              continue;
            }
          }
        }
      }
      b.append(ch);
      i++;
    }
  }

  parseRange(n, true);
  return finalize(b);
}

/* ------------------------------- public -------------------------------- */

function normalizeParseMode(mode) {
  if (mode === undefined || mode === null || mode === '') return '';
  const m = String(mode);
  if (m === 'HTML' || m === 'MarkdownV2' || m === 'Markdown') return m;
  return null;
}

/**
 * Parse bot text/caption. `maxLen` bounds the resulting plain text.
 * Returns { ok:true, text, entities } or { ok:false, error }.
 */
function parseFormatting(raw, parseMode, maxLen) {
  if (typeof raw !== 'string') return { ok: false, error: 'متن باید رشته باشد' };
  const mode = normalizeParseMode(parseMode);
  if (mode === null) return { ok: false, error: 'parse_mode باید HTML، MarkdownV2 یا Markdown باشد' };
  const input = raw.replace(/\r\n?/g, '\n');
  // Cheap upper bound before parsing (safety against pathological input).
  const hardCap = (maxLen || MAX_TEXT) * 4 + 1024;
  if (input.length > hardCap) return { ok: false, error: 'متن بیش از حد طولانی است' };
  let res;
  if (mode === 'HTML') res = parseHtml(input);
  else if (mode === 'MarkdownV2') res = parseMarkdownV2(input);
  else if (mode === 'Markdown') res = parseLegacyMarkdown(input);
  else res = { ok: true, text: input, entities: [] };
  if (!res.ok) return res;
  const limit = maxLen || MAX_TEXT;
  if (res.text.length > limit) return { ok: false, error: 'متن حداکثر ' + limit + ' کاراکتر است' };
  return res;
}

module.exports = {
  parseFormatting,
  normalizeParseMode,
  isSafeLinkUrl,
  decodeHtmlEntities,
  MAX_TEXT,
  MAX_CAPTION,
  MAX_ENTITIES,
};
