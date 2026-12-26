/* Persian-aware text normalization + match mapping for search (Phase 3 2.1, Stage 16) */
const PERS_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARAB_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const LAT_DIGITS = '0123456789';
const DIACRITIC_RE = /[\u064B-\u0652\u0670\u0711\u0640]/;

function foldChar(ch) {
  if (!ch) return '';
  let c = ch;
  if (c === 'ي' || c === 'ى') c = 'ی';
  else if (c === 'ك') c = 'ک';
  else if (c === 'ة') c = 'ه';
  const pd = PERS_DIGITS.indexOf(c);
  if (pd >= 0) return LAT_DIGITS[pd];
  const ad = ARAB_DIGITS.indexOf(c);
  if (ad >= 0) return LAT_DIGITS[ad];
  return c.toLowerCase();
}

/* Builds the normalized string plus a map from each normalized char back to
   its index in the original text so match ranges can highlight the original
   (including ZWNJ / Arabic-letter variants / Persian digits). */
function buildNorm(text) {
  const src = String(text == null ? '' : text);
  let norm = '';
  const map = [];
  let lastSpace = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\u200C' || ch === '\u200D' || DIACRITIC_RE.test(ch)) continue;
    if (/\s/.test(ch)) {
      if (!norm || lastSpace) continue;
      norm += ' ';
      map.push(i);
      lastSpace = true;
      continue;
    }
    lastSpace = false;
    const folded = foldChar(ch);
    for (let j = 0; j < folded.length; j++) {
      norm += folded[j];
      map.push(i);
    }
  }
  while (norm.endsWith(' ')) { norm = norm.slice(0, -1); map.pop(); }
  return { norm, map };
}

function normalizePersian(text) {
  if (!text) return '';
  return buildNorm(text).norm;
}

function tokenizeQuery(query) {
  const q = normalizePersian(query);
  if (!q) return [];
  return q.split(' ').filter((w) => w.length > 0);
}

function matchesPersian(text, query) {
  const words = tokenizeQuery(query);
  if (!words.length) return false;
  const norm = normalizePersian(text);
  return words.every((w) => norm.includes(w));
}

function findMatchRanges(text, query) {
  const src = String(text == null ? '' : text);
  const words = tokenizeQuery(query);
  if (!src || !words.length) return [];
  const { norm, map } = buildNorm(src);
  if (!norm) return [];
  const ranges = [];
  for (const w of words) {
    let from = 0;
    let guard = 0;
    while (from <= norm.length && guard++ < 100) {
      const idx = norm.indexOf(w, from);
      if (idx < 0) break;
      const s = map[idx];
      const e = map[idx + w.length - 1] + 1;
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) ranges.push([s, e]);
      from = idx + Math.max(1, w.length);
    }
  }
  if (!ranges.length) return [];
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function highlightMatches(text, query) {
  if (!text || !query) return escapeHtml(text || '');
  const src = String(text);
  const ranges = findMatchRanges(src, query);
  if (!ranges.length) return escapeHtml(src);
  let html = '';
  let pos = 0;
  for (const [s, e] of ranges) {
    if (s < pos) continue;
    html += escapeHtml(src.slice(pos, s));
    html += '<mark>' + escapeHtml(src.slice(s, e)) + '</mark>';
    pos = e;
  }
  html += escapeHtml(src.slice(pos));
  return html;
}

/* Short plain-text excerpt around the first match (used by global search). */
function excerpt(text, query, max) {
  const src = String(text == null ? '' : text);
  const limit = Math.max(40, Number(max) || 160);
  if (src.length <= limit) return src;
  const ranges = findMatchRanges(src, query);
  if (!ranges.length) return src.slice(0, limit).trim() + '…';
  const first = ranges[0][0];
  let start = Math.max(0, first - Math.floor(limit * 0.3));
  let end = Math.min(src.length, start + limit);
  if (end - start < limit) start = Math.max(0, end - limit);
  let out = src.slice(start, end);
  if (start > 0) out = '…' + out;
  if (end < src.length) out = out + '…';
  return out;
}

module.exports = {
  normalizePersian,
  tokenizeQuery,
  matchesPersian,
  findMatchRanges,
  highlightMatches,
  excerpt,
};
