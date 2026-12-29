'use strict';
// Stage 22 item 4 — fullscreen image viewer: contain fit, pinch/double-tap zoom,
// drag-down close, horizontal album swipe, authenticated next-photo preload and
// a real/eligible sender avatar (no empty circle).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');

function sliceBetween(src, start, end) {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `could not slice ${start}`);
  return src.slice(a, b);
}

const LB_JS = sliceBetween(APP, 'function openLightbox(', '\n/* Override openViewer');
const LB_CSS = sliceBetween(CSS, '.lightbox {', '.shared-media-grid {');

test('stage22 item 4: viewer image fills the stage and uses object-fit contain', () => {
  assert.match(LB_CSS, /\.lightbox-stage \{[^}]*position: absolute; inset: 0; overflow: hidden;/, 'stage fills the viewport');
  assert.match(LB_CSS, /\.lightbox-img \{\s*position: absolute; inset: 0;\s*width: 100%; height: 100%;[\s\S]*?object-fit: contain;/, 'image box fits screen with contain');
  assert.match(LB_CSS, /touch-action: none;/, 'viewer image blocks native browser gestures');
  assert.match(CSS, /\.lightbox-profile \.lightbox-img \{[^}]*width: auto; height: auto; object-fit: contain;/, 'profile mode keeps intrinsic contain box');
});

test('stage22 item 4: pinch zoom and double-tap/double-click zoom keep focal point', () => {
  assert.match(LB_JS, /function zoomToPoint\(nextScale, clientX, clientY\)/, 'focal zoom helper exists');
  assert.match(LB_JS, /function beginPinch\(t1, t2\)/, 'pinch start helper exists');
  assert.match(LB_JS, /if \(e\.touches\.length === 2\)[\s\S]*?beginPinch\(e\.touches\[0\], e\.touches\[1\]\)/, 'two touches start pinch');
  assert.match(LB_JS, /const next = clampScale\(pinch\.scale \* \(dist \/ pinch\.dist\)\);/, 'pinch scales by finger distance ratio');
  assert.match(LB_JS, /const isDouble = \(now - lastTap < 320\) && Math\.hypot\(t\.clientX - lastTapX, t\.clientY - lastTapY\) < 32;/, 'touch double-tap detected');
  assert.match(LB_JS, /gesture = \{ mode: 'double' \};[\s\S]*?if \(scale > 1\.05\) resetZoom\(\); else zoomToPoint\(2\.5, t\.clientX, t\.clientY\);/, 'double-tap toggles zoom');
  assert.match(LB_JS, /img\.addEventListener\('dblclick'[\s\S]*?zoomToPoint\(2\.5, e\.clientX, e\.clientY\);/, 'desktop double-click toggles zoom');
  assert.match(LB_JS, /stage\.addEventListener\('wheel'[\s\S]*?zoomToPoint\(scale \* delta, e\.clientX, e\.clientY\);/, 'wheel zoom uses focal point');
});

test('stage22 item 4: drag down closes and horizontal swipe moves between album photos', () => {
  assert.match(LB_JS, /gesture\.mode = 'swipe-x';/, 'horizontal gesture recognized');
  assert.match(LB_JS, /gesture\.mode = 'swipe-y';/, 'vertical gesture recognized');
  assert.match(LB_JS, /const dir = \(Math\.abs\(dx\) >= threshold \|\| Math\.abs\(g\.vx\) > 0\.45\) \? \(dx < 0 \? 1 : -1\) : 0;/, 'horizontal swipe threshold');
  assert.match(LB_JS, /const canGo = dir !== 0 && \(\(dir === 1 && idx < items\.length - 1\) \|\| \(dir === -1 && idx > 0\)\);/, 'swipe bounded to album/chat items');
  assert.match(LB_JS, /loadItem\(idx \+ dir\);/, 'swipe loads adjacent item');
  assert.match(LB_JS, /const shouldClose = dy > threshold \|\| g\.vy > 0\.55;/, 'drag-down distance/velocity threshold');
  assert.match(LB_JS, /v\.dataset\.gesture = 'swipe-close';/, 'drag-down visual state');
  assert.match(LB_JS, /if \(!closed\) close\(\);/, 'drag-down closes the viewer');
  assert.match(LB_CSS, /\.lightbox\.dragging-down \.lightbox-img \{ transition: none; \}/, 'drag follows finger without lag');
});

test('stage22 item 4: next photo is preloaded through authenticated cache', () => {
  assert.match(LB_JS, /const tracked = p\.then\(/, 'in-flight media fetches are deduped');
  assert.match(LB_JS, /thumbs\.querySelectorAll\('img\[data-src\]'\)[\s\S]*?mediaSrcFor\(u\)\.then/, 'album thumbnails use authenticated media cache');
  assert.match(LB_JS, /function preloadNeighbors\(i\) \{[\s\S]*?for \(const di of \[1, -1\]\)/, 'preloads next first then previous');
  assert.match(LB_JS, /mediaSrcFor\(u\)\.then\(\(real\) => \{[\s\S]*?pre\.src = real;[\s\S]*?if \(di === 1 && v\.isConnected\) v\.dataset\.preloadedNext = '1';/, 'preload resolves via mediaSrcFor and is observable');
});

test('stage22 item 4: sender avatar shows real avatar or initial and never an empty circle', () => {
  assert.match(APP, /function avatarUrlForMessage\(m\)/, 'avatar resolver exists');
  assert.match(APP, /if \(m\.from && \(m\.from === me\.username \|\| m\.from === me\.id\)\) return me\.avatar \|\| '';/, 'own messages resolve to my avatar');
  assert.match(APP, /avatar: avatarUrlForMessage\(m\)/, 'chat items carry sender avatar');
  assert.match(LB_JS, /<span class="lb-av" aria-hidden="true" hidden><\/span>/, 'avatar starts hidden');
  assert.match(LB_JS, /av\.hidden = true;[\s\S]*?if \(avatarUrl\) \{[\s\S]*?av\.hidden = false;[\s\S]*?mediaSrcFor\(avatarUrl\)\.then/, 'avatar visible only with real image or initial');
  assert.match(LB_JS, /else if \(initialChar\) \{\s*av\.textContent = initialChar;\s*av\.hidden = false;/, 'falls back to sender initial');
  assert.match(LB_CSS, /\.lightbox-header \.lb-av\[hidden\] \{ display: none; \}/, 'hidden avatar is not rendered as an empty circle');
});
