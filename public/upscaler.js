/* VortexGram — on-device image upscaler (Stage 2, main-thread controller).
 *
 * Privacy / network contract:
 *   - Pixels are decoded with createImageBitmap and processed in a dedicated
 *     Worker (/upscaler-worker.js?v=1). Nothing is uploaded for processing;
 *     the resulting file is only uploaded when the user taps "ارسال".
 *   - The worker and its kernel profile (/models/upscale-profile.json?v=1) are
 *     requested on the FIRST use only. Both carry ?v=, so the service worker
 *     caches them cache-first and later runs work offline from that cache.
 *
 * Public API (window.VXUpscaler):
 *   detectDevice()                      -> { low, reasons, mem, cores, webgpu, saveData }
 *   planUpscale(width, height, scale)   -> { ok, outW, outH, reason, code, ... }
 *   run(file, scale, { onProgress, onBackend, prefer }) -> { promise, cancel }
 *   NAME_MAP / MAX_IN_SIDE
 */
(function () {
  'use strict';
  const WORKER_URL = '/upscaler-worker.js?v=1';
  const MAX_IN_SIDE = 4096;
  const MAX_OUT_CANVAS = 16777216; /* 4096 x 4096: safe canvas area on mobile Safari */
  const NORMAL_LIMITS = { maxInPixels: 4000000, maxOutPixels: 16777216 };
  const LOW_LIMITS = { maxInPixels: 1500000, maxOutPixels: 6000000 };
  const CANCEL_MESSAGE = 'لغو شد';

  function faDigits(v) {
    return String(v).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
  }

  let _device = null;
  function detectDevice(force) {
    if (_device && !force) return _device;
    const reasons = [];
    const mem = (typeof navigator.deviceMemory === 'number') ? navigator.deviceMemory : null;
    const cores = (typeof navigator.hardwareConcurrency === 'number') ? navigator.hardwareConcurrency : null;
    if (mem != null && mem > 0 && mem <= 2) reasons.push('حافظهٔ کم');
    if (cores != null && cores > 0 && cores <= 2) reasons.push('پردازندهٔ کم‌هسته');
    const info = {
      low: reasons.length > 0,
      reasons,
      mem,
      cores,
      webgpu: !!navigator.gpu,
      saveData: !!(navigator.connection && navigator.connection.saveData),
    };
    _device = info;
    return info;
  }

  function limitsFor(dev) {
    return (dev && dev.low) ? LOW_LIMITS : NORMAL_LIMITS;
  }

  function planUpscale(width, height, scale, dev) {
    dev = dev || detectDevice();
    const lim = limitsFor(dev);
    const w = Math.max(0, width | 0), h = Math.max(0, height | 0);
    const s = scale === 4 ? 4 : 2;
    if (!w || !h) return { ok: false, code: 'bad-input', reason: 'ابعاد تصویر نامعتبر است.' };
    if (Math.max(w, h) > MAX_IN_SIDE) {
      return { ok: false, code: 'input-side', reason: 'ضلع بزرگ تصویر بیش از ' + faDigits(MAX_IN_SIDE) + ' پیکسل است و برای افزایش کیفیت روی دستگاه مناسب نیست.' };
    }
    const inPx = w * h;
    if (inPx > lim.maxInPixels) {
      return { ok: false, code: 'input-pixels', reason: 'تصویر برای پردازش روی دستگاه بزرگ است (حداکثر ' + faDigits((lim.maxInPixels / 1e6).toFixed(lim.maxInPixels % 1e6 ? 1 : 0)) + ' مگاپیکسل).' };
    }
    const outW = w * s, outH = h * s, outPx = outW * outH;
    if (outPx > lim.maxOutPixels || outPx > MAX_OUT_CANVAS) {
      return { ok: false, code: 'output-pixels', reason: 'خروجی ' + faDigits(s) + '× (' + faDigits(outW) + '×' + faDigits(outH) + ') از سقف ایمن حافظه بیشتر است؛ ۲× را امتحان کنید یا تصویر کوچک‌تری انتخاب کنید.' };
    }
    return { ok: true, code: '', reason: '', scale: s, inW: w, inH: h, outW, outH, inPixels: inPx, outPixels: outPx };
  }

  /* ───────────────────────── worker & jobs ───────────────────────── */

  let worker = null;
  let seq = 0;
  const jobs = new Map();

  function cancelError() {
    const err = new Error(CANCEL_MESSAGE);
    err.code = 'cancelled';
    return err;
  }

  function ensureWorker() {
    if (worker) return worker;
    const w = new Worker(WORKER_URL, { name: 'vx-upscaler' });
    w.onmessage = (e) => {
      const m = e.data || {};
      const job = jobs.get(m.id);
      if (!job) return;
      if (m.type === 'progress') {
        job.onProgress({ pct: m.pct || 0, tile: m.tile || 0, tiles: m.tiles || 0, backend: m.backend || '' });
        return;
      }
      if (m.type === 'backend') {
        job.onBackend(m.backend || '');
        return;
      }
      if (m.type === 'done') {
        if (job.settled) return;
        job.settled = true;
        jobs.delete(m.id);
        job.onDone(m);
        return;
      }
      if (m.type === 'cancelled') {
        job.onFail(cancelError());
        return;
      }
      if (m.type === 'error') {
        const err = new Error(m.message || 'پردازش ناموفق بود');
        err.code = m.code || 'fail';
        job.onFail(err);
        return;
      }
    };
    w.onerror = (e) => {
      const err = new Error('پردازشگر روی دستگاه بارگذاری نشد');
      for (const job of Array.from(jobs.values())) job.onFail(err);
      jobs.clear();
      try { w.terminate(); } catch (e2) {}
      if (worker === w) worker = null;
    };
    worker = w;
    return w;
  }

  function decodeViaImageElement(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.naturalWidth, h = img.naturalHeight;
          if (!w || !h) throw new Error('empty image');
          const cv = document.createElement('canvas');
          cv.width = w; cv.height = h;
          const ctx = cv.getContext('2d', { willReadFrequently: true });
          if (!ctx) throw new Error('2d context unavailable');
          ctx.drawImage(img, 0, 0);
          const d = ctx.getImageData(0, 0, w, h);
          URL.revokeObjectURL(url);
          resolve({ rgba: new Uint8ClampedArray(d.data), width: w, height: h });
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
  }

  async function decodeSource(file) {
    if (typeof createImageBitmap === 'function') {
      let bmp = null;
      try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { bmp = null; }
      if (!bmp) { try { bmp = await createImageBitmap(file); } catch (e) { bmp = null; } }
      if (bmp && bmp.width && bmp.height) return { bitmap: bmp, width: bmp.width, height: bmp.height };
      if (bmp && bmp.close) { try { bmp.close(); } catch (e) {} }
    }
    return await decodeViaImageElement(file);
  }

  function decodeBitmapOnMain(bitmap, width, height) {
    try {
      const cv = document.createElement('canvas');
      cv.width = width; cv.height = height;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      const d = ctx.getImageData(0, 0, width, height);
      return { rgba: new Uint8ClampedArray(d.data), width, height };
    } finally {
      try { bitmap.close && bitmap.close(); } catch (e) {}
    }
  }

  function encodeCanvas(rgba, w, h, type, quality, whiteBg) {
    return new Promise((resolve) => {
      try {
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        if (!ctx) { resolve(null); return; }
        if (whiteBg) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); }
        ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
        cv.toBlob((b) => resolve(b), type, quality);
      } catch (e) { resolve(null); }
    });
  }

  async function encodeResult(pixels, fileName, scale) {
    const { width, height, rgba, hasAlpha } = pixels;
    const base = String(fileName || 'image').replace(/\.[^.]+$/, '') || 'image';
    let type = hasAlpha ? 'image/png' : 'image/jpeg';
    let blob = await encodeCanvas(rgba, width, height, type, 0.92, false);
    if (!blob) throw new Error('رمزگذاری تصویر خروجی ناموفق بود.');
    /* A 12–16 MP PNG with alpha can exceed the upload cap: fall back to JPEG. */
    if (hasAlpha && blob.size > 22 * 1024 * 1024) {
      const jpg = await encodeCanvas(rgba, width, height, 'image/jpeg', 0.92, true);
      if (jpg) { blob = jpg; type = 'image/jpeg'; }
    }
    const ext = type === 'image/png' ? 'png' : 'jpg';
    const name = base + '@' + scale + 'x.' + ext;
    let file = blob;
    try { file = new File([blob], name, { type, lastModified: Date.now() }); } catch (e) { file = blob; }
    return { blob, file, name, type };
  }

  function run(file, scale, opts) {
    opts = opts || {};
    const id = 'up-' + (++seq) + '-' + Date.now().toString(36);
    let cancelled = false;
    let activeWorker = null;
    let activeEntry = null;
    let hardTimer = null;
    let lastTiles = 0;
    let lastBackend = '';
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const onBackend = typeof opts.onBackend === 'function' ? opts.onBackend : null;

    function cancel() {
      if (cancelled) return;
      cancelled = true;
      const entry = activeEntry;
      if (!entry || entry.settled) return;
      try { activeWorker.postMessage({ type: 'cancel', id }); } catch (e) {}
      hardTimer = setTimeout(() => {
        if (!entry || entry.settled) return;
        try { activeWorker.terminate(); } catch (e) {}
        if (worker === activeWorker) worker = null;
        entry.onFail(cancelError());
      }, 3500);
    }

    const promise = (async () => {
      let decoded;
      try { decoded = await decodeSource(file); }
      catch (e) { const err = new Error('خواندن تصویر ناموفق بود؛ فایل ممکن است پشتیبانی نشود.'); err.code = 'decode'; throw err; }
      if (cancelled) {
        if (decoded.bitmap && decoded.bitmap.close) { try { decoded.bitmap.close(); } catch (e) {} }
        throw cancelError();
      }
      const dev = detectDevice();
      const plan = planUpscale(decoded.width, decoded.height, scale, dev);
      if (!plan.ok) {
        if (decoded.bitmap && decoded.bitmap.close) { try { decoded.bitmap.close(); } catch (e) {} }
        const err = new Error(plan.reason);
        err.code = plan.code;
        throw err;
      }

      function runOnce(source) {
        return new Promise((resolve, reject) => {
          if (cancelled) { reject(cancelError()); return; }
          const w = ensureWorker();
          activeWorker = w;
          const entry = { settled: false };
          entry.onFail = (err) => {
            if (entry.settled) return;
            entry.settled = true;
            jobs.delete(id);
            reject(err);
          };
          entry.onProgress = (p) => {
            if (p.backend) lastBackend = p.backend;
            if (p.tiles) lastTiles = p.tiles;
            if (onProgress) { try { onProgress(Object.assign({ backend: lastBackend || p.backend || '' }, p)); } catch (e) {} }
          };
          entry.onBackend = (b) => {
            if (!b) return;
            lastBackend = b;
            if (onBackend) { try { onBackend(b); } catch (e) {} }
          };
          entry.onDone = (m) => {
            resolve({
              width: m.width, height: m.height, srcW: m.srcW, srcH: m.srcH, scale: m.scale,
              backend: m.backend, hasAlpha: !!m.hasAlpha, ms: m.ms || 0,
              rgba: new Uint8ClampedArray(m.buffer),
            });
          };
          jobs.set(id, entry);
          activeEntry = entry;

          const payload = { type: 'run', id, scale: plan.scale, prefer: opts.prefer || 'auto' };
          let posted = false;
          if (source.bitmap) {
            payload.bitmap = source.bitmap;
            try { w.postMessage(payload, [source.bitmap]); posted = true; } catch (e) { posted = false; }
          }
          if (!posted) {
            let rgba = source.rgba || null;
            if (!rgba && source.bitmap) rgba = decodeBitmapOnMain(source.bitmap, source.width, source.height).rgba;
            payload.bitmap = undefined;
            payload.rgba = rgba.buffer ? rgba.buffer : rgba;
            payload.width = source.width;
            payload.height = source.height;
            try { w.postMessage(payload, [payload.rgba]); } catch (e2) {
              entry.onFail(new Error('ارسال تصویر به پردازشگر روی دستگاه ناموفق بود.'));
            }
          }
        });
      }

      let pixels = null;
      let usedFallback = false;
      try {
        pixels = await runOnce(decoded);
      } catch (err) {
        if (cancelled) throw cancelError();
        if (err && err.code === 'decode' && !usedFallback) {
          /* Worker could not draw the transferred ImageBitmap → decode here and retry once. */
          usedFallback = true;
          if (decoded.bitmap && decoded.bitmap.close) { try { decoded.bitmap.close(); } catch (e) {} }
          const fb = await decodeViaImageElement(file);
          if (cancelled) throw cancelError();
          pixels = await runOnce({ rgba: fb.rgba, width: fb.width, height: fb.height });
        } else {
          throw err;
        }
      } finally {
        if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
        activeEntry = null;
        activeWorker = null;
      }
      if (cancelled) throw cancelError();
      if (onProgress) { try { onProgress({ pct: 100, tile: lastTiles, tiles: lastTiles, backend: pixels.backend || lastBackend }); } catch (e) {} }
      const enc = await encodeResult(pixels, file.name || 'image', pixels.scale);
      return {
        blob: enc.blob, file: enc.file, name: enc.name, type: enc.type, bytes: enc.blob.size,
        width: pixels.width, height: pixels.height, srcW: pixels.srcW, srcH: pixels.srcH,
        scale: pixels.scale, backend: pixels.backend, hasAlpha: pixels.hasAlpha, ms: pixels.ms,
      };
    })();

    return { promise, cancel };
  }

  window.VXUpscaler = {
    MAX_IN_SIDE,
    detectDevice,
    planUpscale,
    limitsFor,
    run,
    _workerUrl: WORKER_URL,
  };
})();
