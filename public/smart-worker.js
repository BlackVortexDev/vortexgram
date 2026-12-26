/* ═══════════════════════════════════════════════════════════════════════════
   VortexGram — on-device smart text worker (Stage 6 + Stage 14 honesty pass).

   Privacy contract: this file is a pure local JavaScript engine. It NEVER
   touches the network: no fetch, XMLHttpRequest, WebSocket, EventSource,
   importScripts, sendBeacon or import(). There is NO neural model, WebGPU or
   WASM compute here — every operation is deterministic JavaScript heuristics
   or a tiny phrasebook lookup, and the result is posted back to the page's
   main thread. Results carry `backend: 'js'` plus an `engine` tag so callers
   cannot mistake them for model inference.

   Ops:
     suggest   — pattern-based reply suggestions for the last incoming message
     summarize — extractive heuristic summary + topics + participants + actions
     rewrite   — rule-based polish / formal / friendly / short rewriting
     tasks     — action items, topics and date/time mentions
     ask       — local keyword search over the conversation (grounded excerpts)
     loadModel — loads the consented on-device phrasebook passed by the page
     translate — simple fa ↔ en dictionary/phrasebook translation
     transcribe — caption/transcript sidecar passthrough (no speech recognition)

   The worker is loaded lazily on first use by public/smart.js as
   /smart-worker.js?v=3 so the service worker can cache it cache-first.
   The phrasebook itself is never fetched from here: the page downloads it only
   after explicit user consent and posts the parsed JSON in via loadModel.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  var MAX_TEXT = 60000;
  var MAX_MESSAGES = 1000;

  /* ─────────────────────────── text normalisation ─────────────────────────── */

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function faNum(n) {
    return String(n == null ? '' : n).replace(/[0-9]/g, function (d) { return FA_DIGITS[+d]; });
  }

  function normalizeLetters(s) {
    return String(s == null ? '' : s)
      .replace(/[\u064A\u0649]/g, 'ی')   /* Arabic yeh → Persian yeh */
      .replace(/\u0643/g, 'ک')            /* Arabic kaf → Persian kaf */
      .replace(/[\u0629]/g, 'ه')           /* Arabic teh marbuta → heh */
      .replace(/[\u064B-\u065F\u0670]/g, ''); /* harakat / diacritics */
  }

  /* Clean spacing, Persian punctuation and half-spaces (ZWNJ). Safe to call on
     Markdown-ish text: newlines are preserved and list/heading markers are
     left untouched. */
  function cleanText(raw) {
    var s = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
    if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT);
    s = normalizeLetters(s);
    s = s.replace(/[\u0660-\u0669]/g, function (d) { return FA_DIGITS[d.charCodeAt(0) - 0x0660]; });
    /* normalise ZWNJ to space, then re-insert it in the standard places */
    s = s.replace(/\u200c/g, ' ');
    s = s.replace(/(^|[\s(«"'\[\]{}])(نمی|می|بی)[ \t]+(?=[\u0621-\u062A\u062B-\u06D3])/g, '$1$2\u200c');
    s = s.replace(/([\u0621-\u06D3])[ \t]+(ها|های|هایی|هایم|هایت|هایش|هایمان|هایتان|هایشان|تر|ترین|ترم|تری|تریم|ترید|ترند)(?=$|[\s،؛,.!؟?:;؛)"'»\]}…])/g, '$1\u200c$2');
    /* collapse horizontal whitespace per line, keep paragraph breaks */
    s = s.split('\n').map(function (line) { return line.replace(/[ \t]+/g, ' ').trim(); }).join('\n');
    s = s.replace(/\n{3,}/g, '\n\n').trim();
    /* punctuation spacing */
    s = s.replace(/[ \t]+([،؛,.!؟?:;])/g, '$1');
    s = s.replace(/([\u0600-\u06FF])[ \t]*\.[ \t]*(?=[\u0600-\u06FF])/g, '$1. ');
    s = s.replace(/([،؛!؟?])[ \t]*(?=[\u0600-\u06FFA-Za-z])/g, '$1 ');
    s = s.replace(/([,;!?])[ \t]*(?=[A-Za-z])/g, '$1 ');
    /* repeated punctuation */
    s = s.replace(/؟{2,}/g, '؟').replace(/\?{2,}/g, '?').replace(/!{2,}/g, '!').replace(/،{2,}/g, '،').replace(/,{2,}/g, ',');
    return s;
  }

  function detectLang(text) {
    var s = String(text || '');
    var fa = (s.match(/[\u0600-\u06FF]/g) || []).length;
    var en = (s.match(/[A-Za-z]/g) || []).length;
    return fa >= en ? 'fa' : 'en';
  }

  var QUESTION_FA_RE = /(^|\s)(آیا|چرا|چطور|چگونه|کجا|کی|چی|چه|چند|کدام|چقدر|میشه|می‌شه|میتونی|می‌تونی|میتونم|می‌تونم|میشه\؟?|درسته|هست)(?=$|[\s،,.!؟?:;])/;
  var QUESTION_EN_RE = /\b(how|why|where|when|what|which|who|whose|can|could|would|should|do|does|did|is|are|will|have|has)\b/i;

  function isQuestion(text) {
    var s = String(text || '');
    if (/[?؟]/.test(s)) return true;
    var lang = detectLang(s);
    return lang === 'fa' ? QUESTION_FA_RE.test(s) : QUESTION_EN_RE.test(s);
  }

  function hasEmoji(s) {
    try {
      return /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/u.test(s) || /(^|\s)(:\)|:-\)|:D|;\)|<3)$/.test(s);
    } catch (e) {
      return /[\u2600-\u27BF]/.test(s);
    }
  }

  var MD_LINE_RE = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|\||```|\[[ xX]\])/;

  /* Add a final punctuation mark when missing (unless the line is Markdown
     structure, a URL, or already ends with punctuation/emoji). */
  function polishLine(line, lang) {
    var l = line.trim();
    if (!l) return '';
    if (MD_LINE_RE.test(l)) return l;
    if (lang === 'en' && /^[a-z]/.test(l)) l = l.charAt(0).toUpperCase() + l.slice(1);
    if (/^(https?:\/\/|www\.)\S+$/i.test(l)) return l;
    if (/[.!؟?…:؛,،)\]}]$/.test(l)) return l;
    if (/[.!؟?…][»"']$/.test(l)) return l;
    if (hasEmoji(l)) return l;
    if (!/[\u0600-\u06FFA-Za-z]/.test(l)) return l;
    /* Judge only the trailing clause: «سلام چطوری؟ خوبی» ends as a statement. */
    var lastClause = l.split(/[.!؟?…]/).pop().trim();
    var isQ = lastClause ? isQuestion(lastClause) : false;
    return l + (isQ ? (lang === 'fa' ? '؟' : '?') : '.');
  }

  function polishText(raw) {
    var s = cleanText(raw);
    if (!s) return '';
    return s.split('\n').map(function (line) {
      var lang = detectLang(line);
      return line ? polishLine(line, lang) : '';
    }).join('\n');
  }

  /* Word-level replacement with punctuation-aware boundaries. ZWNJ is part of
     a token, so both «می‌شود» and «میشه» are treated as single words. */
  function replaceWords(text, map) {
    var keys = Object.keys(map).sort(function (a, b) { return b.length - a.length; });
    var edge = '\\s،؛,.!؟?:;؛"\'()\\[\\]{}«»…\\-';
    keys.forEach(function (k) {
      if (!k) return;
      var re = new RegExp('(^|[' + edge + '])' + escapeRe(k) + '(?=$|[' + edge + '])', 'g');
      text = text.replace(re, function (m, pre) { return pre + map[k]; });
    });
    return text;
  }

  var FA_FORMAL = {
    'می‌خوام': 'می‌خواهم', 'میخوام': 'می‌خواهم', 'می‌خوای': 'می‌خواهی', 'میخوای': 'می‌خواهی',
    'می‌خواد': 'می‌خواهد', 'میخواد': 'می‌خواهد', 'می‌خوایم': 'می‌خواهیم', 'میخوایم': 'می‌خواهیم',
    'می‌خواین': 'می‌خواهید', 'میخواین': 'می‌خواهید', 'می‌خوان': 'می‌خواهند', 'میخوان': 'می‌خواهند',
    'می‌تونم': 'می‌توانم', 'میتونم': 'می‌توانم', 'می‌تونی': 'می‌توانی', 'میتونی': 'می‌توانی',
    'می‌تونه': 'می‌تواند', 'میتونه': 'می‌تواند', 'می‌تونیم': 'می‌توانیم', 'میتونیم': 'می‌توانیم',
    'می‌تونید': 'می‌توانید', 'میتونید': 'می‌توانید', 'می‌تونن': 'می‌توانند', 'میتونن': 'می‌توانند',
    'نمی‌تونم': 'نمی‌توانم', 'نمیتونم': 'نمی‌توانم', 'نمی‌تونی': 'نمی‌توانی', 'نمیتونی': 'نمی‌توانی',
    'نمی‌تونه': 'نمی‌تواند', 'نمیتونه': 'نمی‌تواند', 'نمی‌تونیم': 'نمی‌توانیم', 'نمیتونیم': 'نمی‌توانیم',
    'نمی‌تونید': 'نمی‌توانید', 'نمیتونید': 'نمی‌توانید',
    'می‌شه': 'می‌شود', 'میشه': 'می‌شود', 'نمی‌شه': 'نمی‌شود', 'نمیشه': 'نمی‌شود',
    'میای': 'می‌آیید', 'می‌ای': 'می‌آیید', 'میایید': 'می‌آیید', 'میری': 'می‌روید', 'می‌ری': 'می‌روید',
    'بریم': 'برویم', 'بگم': 'بگویم', 'بگی': 'بگویید', 'بگید': 'بگویید', 'بیام': 'بیایم', 'بیاین': 'بیایید',
    'الان': 'اکنون', 'اوکی': 'بسیار خوب', 'باشه': 'بسیار خوب', 'آره': 'بله', 'اره': 'بله',
    'مرسی': 'متشکرم', 'ممنون': 'متشکرم', 'ببخشید': 'پوزش می‌طلبم', 'یه': 'یک',
    'تو': 'شما', 'خیلی': 'بسیار', 'ولی': 'اما', 'دیگه': 'دیگر', 'واسه': 'برای', 'واسه‌ی': 'برای',
    'اینو': 'این را', 'اونو': 'آن را', 'اون': 'آن', 'این': 'این', 'چیه': 'چیست', 'کجاست': 'کجا است'
  };

  var EN_FORMAL = {
    'wanna': 'want to', 'gonna': 'going to', 'gotta': 'have to', 'kinda': 'kind of',
    'ok': 'very well', 'okay': 'very well', 'yeah': 'yes', 'yep': 'yes', 'nope': 'no',
    'thanks': 'thank you', 'thx': 'thank you', 'pls': 'please', 'plz': 'please',
    "can't": 'cannot', "won't": 'will not', "don't": 'do not', "doesn't": 'does not',
    "didn't": 'did not', "isn't": 'is not', "aren't": 'are not', "i'm": 'I am', "it's": 'it is',
    "that's": 'that is', "we're": 'we are', "you're": 'you are', "i'll": 'I will'
  };

  var FA_FRIENDLY = {
    'متشکرم': 'مرسی', 'می‌شود': 'می‌شه', 'نمی‌شود': 'نمی‌شه', 'می‌توانم': 'می‌تونم', 'نمی‌توانم': 'نمی‌تونم',
    'می‌توانی': 'می‌تونی', 'نمی‌توانی': 'نمی‌تونی', 'می‌تواند': 'می‌تونه', 'می‌خواهم': 'می‌خوام',
    'می‌خواهی': 'می‌خوای', 'می‌خواهد': 'می‌خواد', 'بسیار خوب': 'اوکی', 'بله': 'آره', 'یک': 'یه',
    'بسیار': 'خیلی', 'اما': 'ولی', 'دیگر': 'دیگه', 'اکنون': 'الان', 'را': 'رو', 'پوزش می‌طلبم': 'ببخشید',
    'می‌آیید': 'می‌آیید', 'می‌روید': 'می‌رید', 'برویم': 'بریم', 'بگویم': 'بگم', 'بگویید': 'بگید'
  };

  function rewriteFormal(raw, lang) {
    var t = polishText(raw);
    if (!t) return '';
    if (lang === 'fa') {
      t = replaceWords(t, FA_FORMAL);
      if (/^(سلام|درود|صبح بخیر|شب بخیر|وقت بخیر|سلام علیکم)[!،,.\s]*/.test(t)) {
        t = t.replace(/^(سلام|درود|صبح بخیر|شب بخیر|وقت بخیر|سلام علیکم)[!،,.\s]*/, 'با سلام و احترام، ');
      } else if (!/^با سلام/.test(t)) {
        t = 'با سلام و احترام، ' + t;
      }
      if (!/[.!؟?…]$/.test(t)) t += '.';
      return cleanText(t);
    }
    t = replaceWords(t, EN_FORMAL);
    t = t.replace(/\b(do not|does not|did not|cannot|will not|is not|are not)\b/gi, function (m) { return m; });
    if (/^(hi|hey|hello)\b[!,.\s]*/i.test(t)) t = t.replace(/^(hi|hey|hello)\b[!,.\s]*/i, 'Hello, ');
    else if (!/^dear\b/i.test(t)) t = 'Hello, ' + t;
    if (!/[.!?]$/.test(t)) t += '.';
    if (!/\bthank you\b/i.test(t)) t += ' Thank you.';
    return cleanText(t);
  }

  function rewriteFriendly(raw, lang) {
    var t = polishText(raw);
    if (!t) return '';
    if (lang === 'fa') {
      if (/^با سلام و احترام[،,!\s]*/.test(t)) t = t.replace(/^با سلام و احترام[،,!\s]*/, 'سلام! ');
      else if (/^با سلام[،,!\s]*/.test(t)) t = t.replace(/^با سلام[،,!\s]*/, 'سلام! ');
      t = replaceWords(t, FA_FRIENDLY);
      t = t.replace(/\s+([،,.!؟?])/g, '$1');
      if (!hasEmoji(t)) t = t.replace(/\s+$/, '') + ' 😊';
      return cleanText(t);
    }
    t = t.replace(/\b(cannot)\b/gi, "can't").replace(/\b(do not)\b/gi, "don't").replace(/\b(does not)\b/gi, "doesn't")
      .replace(/\b(did not)\b/gi, "didn't").replace(/\b(will not)\b/gi, "won't").replace(/\b(I am)\b/g, "I'm")
      .replace(/\b(it is)\b/gi, "it's").replace(/\b(that is)\b/gi, "that's").replace(/\b(we are)\b/gi, "we're")
      .replace(/\b(you are)\b/gi, "you're").replace(/\b(very well)\b/gi, 'ok').replace(/\b(yes)\b/gi, 'yeah')
      .replace(/\bDear\s+(Sir|Madam|Mr\.?|Ms\.?|Mrs\.?)\b[,]?\s*/gi, 'Hey! ').replace(/\b(Hello|Dear)\b,?\s*/i, 'Hey! ');
    if (!hasEmoji(t)) t = t.replace(/\s+$/, '') + ' 😊';
    return cleanText(t);
  }

  function rewriteShort(raw, lang) {
    var original = polishText(raw);
    if (!original) return '';
    var t = original;
    if (lang === 'fa') {
      t = t.replace(/(^|[\s،,.!؟?:;])(راستش|راستی|در واقع|به نظر من|یعنی|خب|واقعاً|واقعا|اگر امکانش هست|اگه میشه|اگر میشه|لطفاً|لطفا|ببخشید|سلام|درود|عزیزم|جانم)(?=$|[\s،,.!؟?:;])/g, ' ');
      t = t.replace(/[ \t]+/g, ' ').replace(/^[\s،,.:;!-]+/, '').replace(/\s+([،,.!؟?])/g, '$1').trim();
    } else {
      t = t.replace(/\b(actually|basically|just|really|very|well|you know|i mean|please|kindly|hello|hi|hey)\b/gi, ' ');
      t = t.replace(/[ \t]+/g, ' ').replace(/^[\s,.:;!?-]+/, '').trim();
    }
    if (!t || !/[\u0600-\u06FFA-Za-z0-9]/.test(t)) t = original;
    if (t.length > 120) {
      t = t.slice(0, 117);
      t = t.replace(/\s+\S*$/, '').trim() + '…';
    } else if (!/[.!؟?…]$/.test(t)) {
      t = t.replace(/[،,;:]+$/, '');
      t += (isQuestion(t) ? (lang === 'fa' ? '؟' : '?') : '.');
    }
    return cleanText(t);
  }

  function rewrite(input, mode) {
    var raw = String(input == null ? '' : input);
    var api = String(mode || 'polish');
    var lang = detectLang(raw);
    var out;
    if (api === 'formal') out = rewriteFormal(raw, lang);
    else if (api === 'friendly') out = rewriteFriendly(raw, lang);
    else if (api === 'short') out = rewriteShort(raw, lang);
    else { api = 'polish'; out = polishText(raw); }
    return {
      text: out, mode: api, language: lang, changed: out !== raw.trim(),
      backend: 'js', engine: 'rule-based', generative: false
    };
  }

  /* ───────────────────────────── tokenisation ───────────────────────────── */

  var STOP_FA = {
    'و': 1, 'در': 1, 'به': 1, 'از': 1, 'که': 1, 'این': 1, 'آن': 1, 'با': 1, 'را': 1, 'برای': 1, 'تا': 1,
    'هم': 1, 'می': 1, 'نمی': 1, 'یک': 1, 'یه': 1, 'روی': 1, 'شده': 1, 'شد': 1, 'شود': 1, 'بود': 1, 'هست': 1,
    'است': 1, 'هستم': 1, 'هستی': 1, 'هستیم': 1, 'هستید': 1, 'هستند': 1, 'دارم': 1, 'داری': 1, 'دارد': 1,
    'داریم': 1, 'دارید': 1, 'دارند': 1, 'داشت': 1, 'ولی': 1, 'اما': 1, 'یا': 1, 'اگر': 1, 'اگه': 1, 'چون': 1,
    'خب': 1, 'دیگه': 1, 'خیلی': 1, 'من': 1, 'تو': 1, 'او': 1, 'ما': 1, 'شما': 1, 'اونا': 1, 'اون': 1, 'اینا': 1,
    'چه': 1, 'چی': 1, 'کی': 1, 'کجا': 1, 'چرا': 1, 'چطور': 1, 'چگونه': 1, 'چند': 1, 'آیا': 1, 'نه': 1, 'بله': 1,
    'آره': 1, 'باشه': 1, 'اوکی': 1, 'لطفا': 1, 'لطفاً': 1, 'مرسی': 1, 'ممنون': 1, 'سلام': 1, 'درود': 1, 'ببخشید': 1,
    'اینکه': 1, 'برام': 1, 'برات': 1, 'براش': 1, 'واسه': 1, 'واسه‌ی': 1, 'الان': 1, 'فقط': 1, 'باز': 1,
    'دوباره': 1, 'هنوز': 1, 'خیلی': 1, 'بسیار': 1, 'بعد': 1, 'قبل': 1, 'بین': 1, 'کنار': 1, 'رو': 1, 'مثل': 1,
    'میشه': 1, 'می‌شه': 1, 'میتونی': 1, 'می‌تونی': 1, 'میتونم': 1, 'می‌تونم': 1, 'بیا': 1, 'بگو': 1,
    'باشه‌ها': 1, 'چیز': 1, 'چیزایی': 1, 'یکی': 1, 'همه': 1, 'هیچ': 1, 'کسی': 1, 'هر': 1, 'چندتا': 1
  };

  var STOP_EN = {};
  ('a an the and or but if then than so to of in on at for from by with without about into over after before ' +
   'is am are was were be been being do does did done have has had having i you he she it we they me him her us them ' +
   'my your his its our their this that these those there here what which who whom whose when where why how ' +
   'can could should would will shall may might must not no yes ok okay just very really well actually basically ' +
   'please thanks thank thx hi hey hello as up down out off again more most some any all each every just like ' +
   'im dont cant wont youre its thats gonna wanna gotta kind of').split(' ').forEach(function (w) { if (w) STOP_EN[w] = 1; });

  function tokenize(raw) {
    var t = normalizeLetters(String(raw || '').toLowerCase()).replace(/[\u200c\u200e\u200f]/g, ' ');
    var parts = t.split(/[^0-9a-z\u0621-\u06FF\u06F0-\u06F9]+/);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var w = parts[i];
      if (!w) continue;
      w = w.replace(/[\u06F0-\u06F9]/g, function (d) { return String(FA_DIGITS.indexOf(d)); });
      out.push(w);
    }
    return out;
  }

  function isStop(w) { return !!(STOP_FA[w] || STOP_EN[w]); }

  function wordTokens(raw, keepNumbers) {
    var all = tokenize(raw);
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var w = all[i];
      if (w.length < 2) continue;
      if (!keepNumbers && /^\d+$/.test(w)) continue;
      if (isStop(w)) continue;
      out.push(w);
    }
    return out;
  }

  function keywordTokens(raw) {
    var toks = wordTokens(raw, false);
    var out = [];
    for (var i = 0; i < toks.length; i++) {
      if (toks[i].length < 2) continue;
      out.push(toks[i]);
    }
    return out;
  }

  function topKeywords(text, limit) {
    var toks = keywordTokens(text);
    var freq = {};
    for (var i = 0; i < toks.length; i++) freq[toks[i]] = (freq[toks[i]] || 0) + 1;
    var keys = Object.keys(freq);
    keys.sort(function (a, b) {
      if (freq[b] !== freq[a]) return freq[b] - freq[a];
      if (b.length !== a.length) return b.length - a.length;
      return a < b ? -1 : 1;
    });
    var out = [];
    for (var k = 0; k < keys.length && out.length < (limit || 6); k++) out.push(keys[k]);
    return out;
  }

  /* ──────────────────────────── message helpers ──────────────────────────── */

  function messageText(m) {
    if (!m) return '';
    var s = m.text;
    if (s == null) s = m.content;
    if (s == null) s = m.caption;
    return String(s == null ? '' : s);
  }

  function collectUnits(input) {
    var units = [];
    var list = Array.isArray(input.messages) ? input.messages : null;
    if (list) {
      var start = Math.max(0, list.length - MAX_MESSAGES);
      for (var i = start; i < list.length; i++) {
        var m = list[i];
        if (!m) continue;
        if (m.kind && m.kind !== 'text' && !messageText(m)) continue;
        var raw = cleanText(messageText(m));
        if (!raw) continue;
        var speaker = m.name || m.speaker || m.from || '';
        var mine = !!m.mine;
        if (mine && !speaker) speaker = '';
        var sentences = splitSentences(raw);
        for (var s = 0; s < sentences.length; s++) {
          units.push({
            text: sentences[s],
            speaker: speaker,
            mine: mine,
            time: +m.time || 0,
            id: m.id || '',
            idx: units.length
          });
        }
      }
    } else {
      var txt = cleanText(input.text);
      if (txt) {
        var parts = splitSentences(txt);
        for (var p = 0; p < parts.length; p++) {
          units.push({ text: parts[p], speaker: input.speaker || '', mine: false, time: 0, id: '', idx: units.length });
        }
      }
    }
    return units;
  }

  function splitSentences(raw) {
    var out = [];
    var lines = String(raw || '').split(/\n+/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      /* keep Markdown list items as whole lines */
      if (MD_LINE_RE.test(line)) { out.push(line); continue; }
      var parts = line.match(/[^.!؟?…]+[.!؟?…]*/g) || [line];
      for (var j = 0; j < parts.length; j++) {
        var p = parts[j].trim();
        if (!p) continue;
        if (p.length > 280) {
          var chunks = p.split(/[،,;؛]\s*/);
          var buf = '';
          for (var c = 0; c < chunks.length; c++) {
            var next = buf ? buf + '، ' + chunks[c] : chunks[c];
            if (next.length > 220 && buf) { out.push(buf.trim()); buf = chunks[c]; }
            else buf = next;
          }
          if (buf.trim()) out.push(buf.trim());
        } else {
          out.push(p);
        }
      }
    }
    return out.filter(function (x) { return /[\u0600-\u06FFA-Za-z0-9]/.test(x); });
  }

  function tokenSet(text) {
    var toks = wordTokens(text, true);
    var set = {};
    for (var i = 0; i < toks.length; i++) set[toks[i]] = 1;
    return set;
  }

  function jaccard(a, b) {
    var ka = Object.keys(a), kb = Object.keys(b);
    if (!ka.length || !kb.length) return 0;
    var inter = 0;
    var small = ka.length <= kb.length ? ka : kb;
    var other = ka.length <= kb.length ? b : a;
    for (var i = 0; i < small.length; i++) if (other[small[i]]) inter++;
    return inter / (ka.length + kb.length - inter);
  }

  /* ──────────────────────────── summaries / tasks ─────────────────────────── */

  var TIME_RE = /(امروز|فردا|پس‌فردا|پس فردا|امشب|دیشب|صبح|ظهر|بعدازظهر|عصر|شب|آخر هفته|این هفته|هفتهٔ بعد|هفته بعد|ماه بعد|ساعت\s*[0-9۰-۹]{1,2}(?::[0-9۰-۹]{2})?|ساعت\s*[0-9۰-۹]{1,2}|[0-9۰-۹]{1,2}:[0-9۰-۹]{2})/;
  var ACTION_RE = /(^|[\s،,.!؟?:;])(باید|لطفاً|لطفا|یادت|فراموش نکن|یادم|یادآوری|تا فردا|تا امروز|تحویل|ارسال کن|بفرست|تماس بگیر|چک کن|بررسی کن|پیگیری|انجام بده|درستش کن|اوکی کن|todo|to-do|need to|must|don't forget|remember to|please|deadline|due)(?=$|[\s،,.!؟?:;])/i;
  var ACTION_START_RE = /^\s*([-*+]\s*)?(\[[ xX]\]|☐|☑|✅)/;

  function buildActions(units) {
    var out = [];
    var seen = {};
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      var hit = ACTION_RE.test(u.text) || ACTION_START_RE.test(u.text);
      if (!hit) continue;
      var txt = u.text.replace(/^\s*[-*+]\s*(\[[ xX]\]|☐|☑|✅)\s*/, '').replace(/^\[[ xX]\]\s*/, '').trim();
      if (!txt) continue;
      var key = txt.slice(0, 80);
      if (seen[key]) continue;
      seen[key] = 1;
      if (txt.length > 180) txt = txt.slice(0, 177).replace(/\s+\S*$/, '') + '…';
      out.push({ text: txt, speaker: u.speaker || '' });
      if (out.length >= 5) break;
    }
    return out;
  }

  function extractDates(units) {
    var seen = {}, out = [];
    for (var i = 0; i < units.length; i++) {
      var m = units[i].text.match(TIME_RE);
      if (m && !seen[m[0]]) { seen[m[0]] = 1; out.push(m[0].replace(/\s+/g, ' ').trim()); }
      if (out.length >= 6) break;
    }
    return out;
  }

  function summarizeUnits(units, opts) {
    opts = opts || {};
    var empty = {
      summary: '', bullets: [], topics: [], participants: [], actions: [],
      dates: [], messageCount: 0, wordCount: 0, empty: true,
      backend: 'js', engine: 'extractive-heuristic', generative: false
    };
    if (!units.length) return empty;
    var totalWords = 0;
    var texts = [];
    for (var i = 0; i < units.length; i++) {
      texts.push(units[i].text);
      totalWords += tokenize(units[i].text).length;
    }
    var allText = texts.join(' ');
    var freq = {};
    var allToks = wordTokens(allText, false);
    for (var ti = 0; ti < allToks.length; ti++) freq[allToks[ti]] = (freq[allToks[ti]] || 0) + 1;
    var maxFreq = 1;
    Object.keys(freq).forEach(function (k) { if (freq[k] > maxFreq) maxFreq = freq[k]; });

    for (var ui = 0; ui < units.length; ui++) {
      var u = units[ui];
      var toks = wordTokens(u.text, false);
      var uniq = {};
      for (var t = 0; t < toks.length; t++) uniq[toks[t]] = 1;
      var keys = Object.keys(uniq);
      var score = 0;
      for (var k = 0; k < keys.length; k++) score += (freq[keys[k]] || 0) / maxFreq;
      score = toks.length ? score / Math.sqrt(toks.length) : 0;
      if (ui === 0 || ui === units.length - 1) score += 0.14;
      if (/\d|[۰-۹]|ساعت|فردا|امروز|جلسه|قرار|تاریخ|ددلاین|deadline/.test(u.text)) score += 0.32;
      if (ACTION_RE.test(u.text) || ACTION_START_RE.test(u.text)) score += 0.3;
      if (isQuestion(u.text)) score += 0.08;
      var len = u.text.length;
      if (len >= 24 && len <= 220) score += 0.16;
      else if (len < 12) score -= 0.25;
      else if (len > 320) score -= 0.12;
      u._score = score;
      u._set = tokenSet(u.text);
    }

    var maxBullets = opts.maxBullets || (units.length <= 2 ? units.length : (units.length <= 7 ? 3 : 4));
    if (maxBullets < 1) maxBullets = 1;
    if (maxBullets > 5) maxBullets = 5;
    var ranked = units.slice().sort(function (a, b) { return b._score - a._score; });
    var picked = [];
    for (var r = 0; r < ranked.length && picked.length < maxBullets; r++) {
      var cand = ranked[r];
      if (cand.text.replace(/[^\u0600-\u06FFA-Za-z0-9]/g, '').length < 2) continue;
      var dup = false;
      for (var p = 0; p < picked.length; p++) {
        if (jaccard(picked[p]._set, cand._set) >= 0.72) { dup = true; break; }
      }
      if (!dup) picked.push(cand);
    }
    if (!picked.length) picked = [units[0]];
    picked.sort(function (a, b) { return a.idx - b.idx; });
    var bullets = picked.map(function (u) {
      var txt = u.text.replace(/\s+/g, ' ').trim();
      if (txt.length > 200) txt = txt.slice(0, 197).replace(/\s+\S*$/, '') + '…';
      return { text: txt, speaker: u.speaker || '', time: u.time || 0 };
    });

    /* participants */
    var partMap = {};
    for (var pi = 0; pi < units.length; pi++) {
      var sp = units[pi].speaker;
      if (!sp) continue;
      partMap[sp] = (partMap[sp] || 0) + 1;
    }
    var participants = Object.keys(partMap).map(function (n) { return { name: n, count: partMap[n] }; })
      .sort(function (a, b) { return b.count - a.count; });

    /* strip internal scoring fields */
    for (var ci = 0; ci < units.length; ci++) { delete units[ci]._score; delete units[ci]._set; }

    return {
      summary: bullets.map(function (b) { return b.text; }).join(' '),
      bullets: bullets,
      topics: topKeywords(allText, 6),
      participants: participants,
      actions: buildActions(units),
      dates: extractDates(units),
      messageCount: units.length,
      wordCount: totalWords,
      empty: false,
      backend: 'js', engine: 'extractive-heuristic', generative: false
    };
  }

  function opSummarize(d) {
    var units = collectUnits(d);
    var res = summarizeUnits(units, { maxBullets: d.maxBullets ? Math.min(5, Math.max(1, +d.maxBullets || 4)) : 0 });
    res.source = d.messages ? 'messages' : 'text';
    res.backend = 'js';
    res.engine = 'extractive-heuristic';
    res.generative = false;
    return res;
  }

  function opTasks(d) {
    var units = collectUnits(d);
    return {
      tasks: buildActions(units),
      topics: topKeywords(units.map(function (u) { return u.text; }).join(' '), 8),
      dates: extractDates(units),
      messageCount: units.length,
      backend: 'js', engine: 'keyword-heuristic', generative: false
    };
  }

  /* ────────────────────────────── smart replies ───────────────────────────── */

  function extractTime(text) {
    var s = String(text || '');
    var fa = s.match(/(امروز|فردا|پس‌فردا|پس فردا|امشب|صبح|ظهر|بعدازظهر|عصر|شب|آخر هفته|این هفته|هفتهٔ بعد|هفته بعد|ماه بعد)(?:\s*(?:ساعت|ساعتِ)\s*([0-9۰-۹]{1,2}(?::[0-9۰-۹]{2})?))?/);
    if (fa) return fa[0].replace(/\s+/g, ' ').trim();
    var at = s.match(/(?:ساعت|ساعتِ)\s*([0-9۰-۹]{1,2}(?::[0-9۰-۹]{2})?)/);
    if (at) return at[0].replace(/\s+/g, ' ').trim();
    var en = s.match(/\b(today|tomorrow|tonight|this weekend|next week|this week|at \d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i);
    return en ? en[0] : '';
  }

  var INTENT_LABELS = {
    thanks: 'تشکر', apology: 'عذرخواهی', congrats: 'تبریک', sympathy: 'همدلی',
    howareyou: 'احوال‌پرسی', greeting: 'سلام', meeting: 'قرار و زمان', price: 'هزینه',
    location: 'نشانی', plan: 'برنامه', help: 'درخواست', question: 'پرسش', statement: 'گفتگو'
  };

  var INTENT_ICONS = {
    thanks: 'heart', apology: 'smile', congrats: 'star', sympathy: 'heart',
    howareyou: 'smile', greeting: 'smile', meeting: 'calendar', price: 'tag',
    location: 'map-pin', plan: 'calendar', help: 'zap', question: 'info', statement: 'message-circle'
  };

  function buildSuggestions(text, lang, time) {
    var fa = lang === 'fa';
    var t = String(text || '');
    var intent = 'statement';
    var replies;

    if (/(^|\s)(ممنون|مرسی|سپاس|تشکر|متشکرم|دستت درد نکنه|لطف کردی|قابلی نداشت)(?=$|[\s،,.!؟?:;])|thanks|thank you|thx|appreciate/i.test(t)) {
      intent = 'thanks';
      replies = fa ? ['خواهش می‌کنم! 🙌', 'قابلی نداشت 😊', 'خوشحالم که مفید بود.']
        : ["You're welcome! 🙌", 'Happy to help 😊', 'Anytime!'];
    } else if (/ببخشید|معذرت|شرمنده|ببخش|sorry|my bad|apolog/i.test(t)) {
      intent = 'apology';
      replies = fa ? ['مشکلی نیست، طبیعی است.', 'اشکالی نداره 🙂', 'مهم نیست، ادامه بده.']
        : ['No worries at all.', "It's okay, don't mention it 🙂", 'All good!'];
    } else if (/تبریک|مبارک|آفرین|عالی بود|congrat/i.test(t)) {
      intent = 'congrats';
      replies = fa ? ['مرسی! لطف داری 🎉', 'ممنون، خیلی خوشحالم!', 'قربانت 🌹']
        : ['Thank you so much! 🎉', 'Thanks, I really appreciate it!', 'That means a lot 🌹'];
    } else if (/تسلیت|تسلی خاطر|غم|متاسفم|متأسفم|condolence|sorry for your loss/i.test(t)) {
      intent = 'sympathy';
      replies = fa ? ['تسلیت می‌گم، تسلی خاطر 🌷', 'خیلی متأسفم، کنارتم.', 'تسلیت، روحش شاد.']
        : ['I am so sorry for your loss 🌷', 'My deepest condolences.', "I'm here for you."];
    } else if (/خوبی|چطوری|حال(ت|تو| شما)?|چه خبر|how are you|how's it going|what's up/i.test(t)) {
      intent = 'howareyou';
      replies = fa ? ['سلام! خوبم، ممنون. تو چطوری؟', 'سلام 👋 خوبم، تو خوبی؟', 'درود! همه‌چیز خوبه، ممنون.']
        : ["Hi! I'm good, thanks. How are you?", 'Hey 👋 Doing well, you?', 'Hello! All good here, thanks.'];
    } else if (/جلسه|قرار|ساعت|فردا|امروز|امشب|وقت داری|meeting|schedule|appointment|tomorrow|tonight|what time|this week/i.test(t)) {
      intent = 'meeting';
      replies = fa
        ? (time ? ['باشه، ' + time + ' حتماً هستم. ✅', 'اوکی، ' + time + ' یادم می‌مونه.', 'حتماً، ' + time + ' می‌بینمت.']
          : ['اوکی، هماهنگ کنیم.', 'باشه، چه ساعتی برات مناسبه؟', 'حتماً، خبرم کن.'])
        : (time ? ['Sounds good, see you ' + time + '. ✅', 'Okay, I’ll remember ' + time + '.', 'Perfect, ' + time + ' works for me.']
          : ['Okay, let’s coordinate.', 'Sure — what time works for you?', 'Got it, keep me posted.']);
    } else if (/قیمت|هزینه|چقدر|پرداخت|تومان|ریال|کارت به کارت|price|cost|how much|pay|payment/i.test(t)) {
      intent = 'price';
      replies = fa ? ['بررسی می‌کنم و خبر می‌دم.', 'لطفاً جزئیاتش رو بفرست تا بگم.', 'الان چک می‌کنم.']
        : ["I'll check and get back to you.", 'Send me the details and I’ll take a look.', 'Let me check that now.'];
    } else if (/کجا|آدرس|نشانی|مکان|location|address|where/i.test(t)) {
      intent = 'location';
      replies = fa ? ['آدرس رو برام می‌فرستی؟', 'الان چک می‌کنم ببینم کجاست.', 'باشه، مسیرش رو می‌فرستم.']
        : ['Could you send me the address?', 'Let me check where it is.', "Sure, I'll share the directions."];
    } else if (/بریم|بیا|میای|می‌ای|برنامه|پایه‌ای|let's|are you coming|plan/i.test(t)) {
      intent = 'plan';
      replies = fa ? ['حتماً، من پایه‌ام!', 'باشه، بگو کی؟', 'آره، برنامه‌اش رو بچینیم.']
        : ["Sure, I'm in!", 'Okay, when?', "Yes, let's plan it."];
    } else if (/کمک|لطفا|لطفاً|می‌شه|میشه|می‌تونی|میتونی|برام|بفرست|help|can you|could you|please|send/i.test(t)) {
      intent = 'help';
      replies = fa ? ['حتماً، الان انجام می‌دم.', 'باشه، حتماً کمک می‌کنم.', 'الان بررسی می‌کنم و خبر می‌دم.']
        : ['Sure, I’ll do it now.', 'Happy to help!', "I'll check and get back to you."];
    } else if (/^(سلام|درود|صبح بخیر|شب بخیر|وقت بخیر|سلام علیکم|hello|hi|hey)[!،,.\s]*$/i.test(t.trim())) {
      intent = 'greeting';
      replies = fa ? ['سلام! وقت بخیر 👋', 'درود، خوبی؟', 'سلام! چطوری؟']
        : ["Hi! How's it going?", 'Hello 👋', 'Hey! Good to hear from you.'];
    } else if (isQuestion(t)) {
      intent = 'question';
      replies = fa ? ['بذار بررسی کنم و بهت خبر بدم.', 'سؤال خوبیه، الان چک می‌کنم.', 'فکر کنم بله، ولی مطمئن می‌شم.']
        : ['Let me check and get back to you.', 'Good question — I’ll look into it.', "I think so, but let me make sure."];
    } else {
      intent = 'statement';
      replies = fa ? ['ممنون که گفتی.', 'در جریانم، پیگیری می‌کنم.', 'اوکی، متوجه شدم.']
        : ['Thanks for letting me know.', "Got it, I'll follow up.", 'Okay, understood.'];
    }

    var label = INTENT_LABELS[intent] || '';
    var icon = INTENT_ICONS[intent] || 'message-circle';
    var out = [];
    for (var i = 0; i < replies.length; i++) {
      if (replies[i] && out.indexOf(replies[i]) < 0) {
        out.push({ text: replies[i], intent: intent, label: label, icon: icon });
      }
    }
    return out;
  }

  function opSuggest(d) {
    var list = Array.isArray(d.messages) ? d.messages : [];
    var last = list.length ? list[list.length - 1] : null;
    var empty = {
      suggestions: [], language: 'fa', sourceId: last && last.id ? last.id : '', intent: '',
      backend: 'js', engine: 'pattern-heuristic', generative: false
    };
    if (!last) return empty;
    if (last.mine) return empty;
    var raw = messageText(last);
    var text = cleanText(raw);
    if (!text) return empty;
    var lang = detectLang(text);
    var time = extractTime(text);
    var suggestions = buildSuggestions(text, lang, time);
    return {
      suggestions: suggestions,
      language: lang,
      intent: suggestions.length ? suggestions[0].intent : '',
      sourceId: last.id || '',
      lastText: text.slice(0, 300),
      backend: 'js', engine: 'pattern-heuristic', generative: false
    };
  }

  /* ──────────────────────────── local Q&A (search) ────────────────────────── */

  function opAsk(d) {
    var query = cleanText(d.query);
    var units = collectUnits(d);
    if (!query) return {
      found: false, matches: [],
      topics: topKeywords(units.map(function (u) { return u.text; }).join(' '), 6),
      query: '', backend: 'js', engine: 'keyword-search', generative: false
    };
    var qTokens = tokenize(query);
    var q = qTokens.filter(function (w) { return w.length >= 2 && !isStop(w); });
    if (!q.length) q = qTokens.filter(function (w) { return w.length >= 2; });
    if (!q.length) return {
      found: false, matches: [], topics: [], query: query,
      backend: 'js', engine: 'keyword-search', generative: false
    };
    var qLower = query.toLowerCase();
    var scored = [];
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      var toks = tokenize(u.text);
      var set = {};
      for (var t = 0; t < toks.length; t++) set[toks[t]] = 1;
      var hits = 0;
      for (var qi = 0; qi < q.length; qi++) if (set[q[qi]]) hits++;
      var partial = 0;
      if (!hits) {
        for (var qj = 0; qj < q.length; qj++) {
          var qt = q[qj];
          if (qt.length < 3) continue;
          for (var tk = 0; tk < toks.length; tk++) {
            var w = toks[tk];
            if (w.length >= 3 && (w.indexOf(qt) === 0 || qt.indexOf(w) === 0)) { partial++; break; }
          }
        }
      }
      var score = hits + partial * 0.55;
      if (!score) continue;
      if (u.text.toLowerCase().indexOf(qLower) >= 0) score += 2;
      score += (i / Math.max(1, units.length)) * 0.12;
      scored.push({ u: u, score: score, hits: hits, partial: partial });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    var picked = [], seenSets = [];
    for (var s = 0; s < scored.length && picked.length < 3; s++) {
      var setObj = tokenSet(scored[s].u.text);
      var dup = false;
      for (var d2 = 0; d2 < seenSets.length; d2++) if (jaccard(seenSets[d2], setObj) >= 0.78) { dup = true; break; }
      if (dup) continue;
      seenSets.push(setObj);
      picked.push(scored[s]);
    }
    picked.sort(function (a, b) { return a.u.idx - b.u.idx; });
    var matches = picked.map(function (p) {
      var txt = p.u.text.replace(/\s+/g, ' ').trim();
      if (txt.length > 280) txt = txt.slice(0, 277).replace(/\s+\S*$/, '') + '…';
      return { text: txt, speaker: p.u.speaker || '', time: p.u.time || 0, mine: !!p.u.mine };
    });
    return {
      found: matches.length > 0,
      matches: matches,
      topics: matches.length ? [] : topKeywords(units.map(function (u) { return u.text; }).join(' '), 6),
      query: query,
      backend: 'js', engine: 'keyword-search', generative: false
    };
  }

  /* ───────────── on-device phrasebook / simple translation (Stage 13+14) ──── */

  var MODEL = null;
  var MODEL_BACKEND = 'js';

  /* Small built-in fallback so the engine stays useful before the consented
     model arrives (unit tests and the instant fallback path use this). */
  var BUILTIN_MODEL = {
    name: 'builtin-lite',
    version: 1,
    phrases: {
      'fa>en': { 'سلام': 'Hello', 'خوبی': 'How are you?', 'ممنون': 'Thank you', 'فردا جلسه داریم': 'We have a meeting tomorrow' },
      'en>fa': { 'hello': 'سلام', 'how are you?': 'چطوری؟', 'thank you': 'ممنون', 'we have a meeting tomorrow': 'فردا جلسه داریم' }
    },
    words: {
      'fa>en': { 'سلام': 'hello', 'ممنون': 'thank you', 'فردا': 'tomorrow', 'جلسه': 'meeting', 'فایل': 'file', 'گزارش': 'report', 'بفرست': 'send' },
      'en>fa': { 'hello': 'سلام', 'thank': 'ممنون', 'tomorrow': 'فردا', 'meeting': 'جلسه', 'file': 'فایل', 'report': 'گزارش', 'send': 'بفرست' }
    }
  };

  /* Honest backend label: this worker only runs plain JavaScript heuristics
     and phrasebook lookups. Any requested backend value is ignored. */
  function normalizeBackend() {
    return 'js';
  }

  function activeModel() {
    return (MODEL && (MODEL.phrases || MODEL.words)) ? MODEL : BUILTIN_MODEL;
  }

  function opLoadModel(d) {
    if (!d.model) {
      MODEL = null;
      return { loaded: false, cleared: true, backend: 'js', kind: 'phrasebook', neural: false };
    }
    var m = d.model;
    if (typeof m !== 'object' || (!m.phrases && !m.words)) throw new Error('ساختار مدل روی دستگاه معتبر نیست');
    MODEL = m;
    MODEL_BACKEND = 'js';
    var n = 0;
    try {
      n = Object.keys(m.phrases || {}).reduce(function (acc, k) {
        return acc + Object.keys(m.phrases[k] || {}).length;
      }, 0) + Object.keys(m.words || {}).reduce(function (acc, k) {
        return acc + Object.keys(m.words[k] || {}).length;
      }, 0);
    } catch (e) { n = 0; }
    return {
      loaded: true, name: m.name || 'local-phrasebook', version: m.version || 1,
      entries: n, backend: 'js', kind: 'phrasebook', neural: false
    };
  }

  function normalizeModelKey(value) {
    return String(value == null ? '' : value)
      .replace(/[\u064A\u0649]/g, 'ی')
      .replace(/\u0643/g, 'ک')
      .replace(/[\u0629]/g, 'ه')
      .replace(/\u200c/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[.!؟?…،,;:؛]+$/g, '')
      .trim()
      .toLowerCase();
  }

  function buildNormMap(map, srcLang) {
    var out = {};
    if (!map || typeof map !== 'object') return out;
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      var nk = normalizeModelKey(keys[i]);
      if (!nk) continue;
      if (srcLang === 'en') nk = nk.toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(out, nk)) out[nk] = String(map[keys[i]]);
    }
    return out;
  }

  function mapGet(map, key) {
    if (!map) return '';
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : '';
  }

  var EDGE_FA = '\\s\\u060C\\u061B,.!\\u061F?:;\\u2026)»"\\]\\[\\{\\}()\\-';
  function replacePhrases(text, phraseMap, srcLang) {
    var out = text;
    var count = 0;
    var keys = Object.keys(phraseMap).filter(function (k) { return k; }).sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var v = phraseMap[k];
      if (!k || !v) continue;
      if (srcLang === 'fa') {
        var reFa = new RegExp('(^|[' + EDGE_FA + '])' + escapeRe(k) + '(?=$|[' + EDGE_FA + '])', 'g');
        out = out.replace(reFa, function (m, pre) { count++; return pre + v; });
      } else {
        var reEn = new RegExp('(^|[^A-Za-z])' + escapeRe(k) + '(?=$|[^A-Za-z])', 'gi');
        out = out.replace(reEn, function (m, pre) { count++; return pre + v; });
      }
    }
    return { text: out, count: count };
  }

  function replaceWordsModel(text, wordMap, srcLang) {
    var out = text;
    var count = 0;
    var unknown = 0;
    if (srcLang === 'fa') {
      out = text.replace(/[\u0621-\u06D3\u200c]+/g, function (w) {
        var k = normalizeModelKey(w);
        var direct = mapGet(wordMap, k);
        if (direct) { count++; return direct; }
        if (k.length >= 2) unknown++;
        return w;
      });
    } else {
      out = text.replace(/[A-Za-z][A-Za-z']*/g, function (w) {
        var k = w.toLowerCase();
        var direct = mapGet(wordMap, k);
        if (direct) { count++; return direct; }
        if (k.length >= 2) unknown++;
        return w;
      });
    }
    return { text: out, count: count, unknown: unknown };
  }

  function translateWithModel(raw, requestedBackend) {
    var source = String(raw == null ? '' : raw);
    var srcLang = detectLang(source);
    var tgtLang = srcLang === 'fa' ? 'en' : 'fa';
    var model = activeModel();
    var dir = srcLang + '>' + tgtLang;
    var phraseMap = buildNormMap((model.phrases && model.phrases[dir]) || {}, srcLang);
    var wordMap = buildNormMap((model.words && model.words[dir]) || {}, srcLang);
    var base = normalizeLetters(source).replace(/\r\n?/g, '\n');
    if (srcLang === 'fa') base = base.replace(/\u200c/g, ' ');
    base = base.replace(/[ \t]+/g, ' ').trim();
    var backend = normalizeBackend();
    if (!base) {
      return {
        text: '', sourceLang: srcLang, targetLang: tgtLang, translated: 0, unknown: 0,
        partial: false, changed: false, backend: backend,
        engine: MODEL ? 'phrasebook' : 'builtin-phrasebook',
        method: 'dictionary', generative: false
      };
    }
    var normFull = normalizeModelKey(base);
    var exact = mapGet(phraseMap, normFull) || mapGet(wordMap, normFull);
    var out = exact;
    var translated = exact ? 1 : 0;
    var unknown = 0;
    if (!out) {
      var lines = base.split('\n');
      var kept = [];
      for (var li = 0; li < lines.length; li++) {
        var line = lines[li].trim();
        if (!line) { kept.push(''); continue; }
        var ph = replacePhrases(line, phraseMap, srcLang);
        var wd = replaceWordsModel(ph.text, wordMap, srcLang);
        translated += ph.count + wd.count;
        unknown += wd.unknown;
        kept.push(wd.text);
      }
      out = kept.join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    }
    if (translated > 0) {
      if (tgtLang === 'en') {
        out = out.replace(/؟/g, '?').replace(/،/g, ',').replace(/؛/g, ';').replace(/[۰-۹]/g, function (d) { return String(FA_DIGITS.indexOf(d)); });
        if (/^[a-z]/.test(out)) out = out.charAt(0).toUpperCase() + out.slice(1);
      } else {
        out = out.replace(/\?/g, '؟').replace(/,/g, '،').replace(/;/g, '؛').replace(/[0-9]/g, function (d) { return FA_DIGITS[+d]; });
      }
      out = cleanText(out);
    } else {
      unknown = 0;
    }
    return {
      text: out,
      sourceLang: srcLang,
      targetLang: tgtLang,
      translated: translated,
      unknown: unknown,
      partial: unknown > 0,
      changed: out !== source.trim(),
      backend: backend,
      engine: MODEL ? 'phrasebook' : 'builtin-phrasebook',
      method: 'dictionary',
      generative: false
    };
  }

  function opTranslate(d) {
    return translateWithModel(d.text);
  }

  /* There is no speech-recognition model in this build. This op only passes
     through an existing caption/transcript sidecar and says so explicitly. */
  function opTranscribe(d) {
    var raw = d.transcript != null ? d.transcript : (d.caption != null ? d.caption : (d.text != null ? d.text : ''));
    var txt = cleanText(raw);
    var duration = +d.duration || 0;
    var source = d.transcript != null ? 'transcript' : 'caption';
    if (!txt) {
      return {
        text: '',
        unavailable: true,
        reason: 'تبدیل گفتار به متن (مدل گفتار) در این نسخه وجود ندارد؛ برای این پیام صوتی هم متن همراه یا زیرنویس محلی ذخیره نشده است.',
        duration: duration,
        backend: 'js',
        engine: 'none',
        method: 'caption-passthrough',
        speechRecognition: false,
        generative: false
      };
    }
    return {
      text: txt,
      unavailable: false,
      source: source,
      duration: duration,
      backend: 'js',
      engine: 'caption-passthrough',
      method: 'caption-passthrough',
      speechRecognition: false,
      generative: false
    };
  }

  /* ───────────────────────────────── dispatch ─────────────────────────────── */

  var OPS = {
    suggest: opSuggest,
    summarize: opSummarize,
    rewrite: function (d) { return rewrite(d.text, d.mode); },
    tasks: opTasks,
    ask: opAsk,
    loadModel: opLoadModel,
    translate: opTranslate,
    transcribe: opTranscribe
  };

  function handle(d) {
    var op = String(d && d.op || '');
    var fn = OPS[op];
    if (!fn) throw new Error('عملیات محلی ناشناخته است: ' + op);
    return fn(d || {});
  }

  self.onmessage = function (e) {
    var d = e && e.data ? e.data : {};
    var id = d.id;
    try {
      var result = handle(d);
      self.postMessage({ id: id, ok: true, result: result });
    } catch (err) {
      self.postMessage({ id: id, ok: false, error: (err && err.message) || 'خطای پردازش محلی' });
    }
  };

  /* Expose the pure API for unit tests (Node vm) and debugging; in a browser
     worker `self` is the worker global and nothing else is added to the page. */
  self.__VX_SMART_ENGINE__ = {
    handle: handle,
    rewrite: rewrite,
    polishText: polishText,
    cleanText: cleanText,
    summarizeUnits: summarizeUnits,
    collectUnits: collectUnits,
    translate: translateWithModel,
    faNum: faNum
  };
})();
