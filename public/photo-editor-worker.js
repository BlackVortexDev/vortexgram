/* VortexGram photo editor pixel worker — Stage 23 Phase 2.
 *
 * Applies live colour filters and adjustments on an OffscreenCanvas inside a
 * dedicated Worker so slider drags and export previews never block the UI
 * thread. The main thread keeps a synchronous fallback for browsers without
 * OffscreenCanvas. Receives an ImageBitmap and returns a transferable
 * ImageBitmap; EXIF/GPS never reaches this worker (canvas pixels only).
 */
'use strict';

function clamp255(v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }

function applyParams(data, p) {
  var b = (p.b || 0) / 100;          // brightness  -1..1 (approx +-80 levels)
  var c = 1 + ((p.c || 0) / 100) * 0.85; // contrast
  var s = Math.max(0, 1 + (p.s || 0) / 100); // saturation
  var warm = (p.warm || 0) / 100;    // warmth -1..1
  var sepia = Math.max(0, Math.min(1, (p.sepia || 0) / 100));
  var mono = Math.max(0, Math.min(1, (p.mono || 0) / 100));
  var fade = Math.max(0, Math.min(1, (p.fade || 0) / 100));
  var bright = b * 85;
  var wr = warm * 42, wg = warm * 14, wb = warm * -42;
  for (var i = 0; i < data.length; i += 4) {
    var r = data[i], g = data[i + 1], bl = data[i + 2];
    // contrast + brightness
    r = (r - 128) * c + 128 + bright;
    g = (g - 128) * c + 128 + bright;
    bl = (bl - 128) * c + 128 + bright;
    // saturation around luma
    var l = 0.299 * r + 0.587 * g + 0.114 * bl;
    r = l + (r - l) * s;
    g = l + (g - l) * s;
    bl = l + (bl - l) * s;
    // warmth
    r += wr; g += wg; bl += wb;
    // sepia matrix mix
    if (sepia > 0) {
      var pr = r, pg = g, pb = bl;
      var tr = 0.393 * pr + 0.769 * pg + 0.189 * pb;
      var tg = 0.349 * pr + 0.686 * pg + 0.168 * pb;
      var tb = 0.272 * pr + 0.534 * pg + 0.131 * pb;
      r = pr + (tr - pr) * sepia;
      g = pg + (tg - pg) * sepia;
      bl = pb + (tb - pb) * sepia;
    }
    // monochrome mix
    if (mono > 0) {
      var ml = 0.299 * r + 0.587 * g + 0.114 * bl;
      r = r + (ml - r) * mono;
      g = g + (ml - g) * mono;
      bl = bl + (ml - bl) * mono;
    }
    // faded film: lift blacks and compress highlights
    if (fade > 0) {
      var f = fade * 0.26;
      r = r * (1 - f) + 34 * f;
      g = g * (1 - f) + 34 * f;
      bl = bl * (1 - f) + 34 * f;
    }
    data[i] = clamp255(r);
    data[i + 1] = clamp255(g);
    data[i + 2] = clamp255(bl);
  }
}

self.onmessage = function (ev) {
  var m = ev.data || {};
  if (m.type !== 'process') return;
  var id = m.id;
  try {
    if (typeof OffscreenCanvas === 'undefined') throw new Error('no OffscreenCanvas');
    var bmp = m.bitmap;
    var w = bmp.width, h = bmp.height;
    var oc = new OffscreenCanvas(w, h);
    var ctx = oc.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    try { bmp.close && bmp.close(); } catch (e) {}
    var img = ctx.getImageData(0, 0, w, h);
    applyParams(img.data, m.params || {});
    ctx.putImageData(img, 0, 0);
    var out = oc.transferToImageBitmap();
    self.postMessage({ id: id, ok: true, bitmap: out }, [out]);
  } catch (err) {
    self.postMessage({ id: id, ok: false, error: String((err && err.message) || err) });
  }
};
