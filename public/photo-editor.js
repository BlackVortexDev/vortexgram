/* =========================================================================
   ویرایشگر عکس V3 — مرحله ۲ (Stage 23)
   برش/چرخش، ۱۰ فیلتر زنده با شدت، تنظیم نور/کنتراست/اشباع/گرمی، قلم چندنوعی،
   متن با فونت/رنگ/جابه‌جایی/چرخش، ایموجی/استیکر، تاری ناحیه‌ای، افزایش کیفیت
   روی دستگاه (VXUpscaler)، حذف EXIF/GPS، اصلاح چرخش و خروجی خودکار/HD/اصلی با
   حجم واقعی + ارسال به‌صورت فایل.
   پردازش سنگین پیکسلی در Worker/OffscreenCanvas انجام می‌شود و برای مرورگرهای
   قدیمی‌تر نسخه همگام روی رشته اصلی fallback دارد.
   ========================================================================= */
const PE_TOOLS = [
  { id: 'pen', label: 'مداد', icon: 'pencil', w: 1.0, alpha: 1, composite: 'source-over' },
  { id: 'marker', label: 'ماژیک', icon: 'pen-tool', w: 1.7, alpha: .95, composite: 'source-over' },
  { id: 'brush', label: 'قلم‌مو', icon: 'paintbrush', w: 2.6, alpha: 1, composite: 'source-over' },
  { id: 'neon', label: 'نئون', icon: 'sparkles', w: 1.5, alpha: 1, composite: 'lighter' },
  { id: 'hilite', label: 'هایلایت', icon: 'highlighter', w: 3.2, alpha: .45, composite: 'source-over' },
];
const PE_COLORS = ['#ffffff', '#000000', '#e53935', '#1e88e5', '#43a047', '#fdd835', '#fb8c00', '#8e24aa', '#00bcd4', '#ff6f91'];
const PE_RATIOS = [
  { k: 'free', label: 'آزاد', r: 0 },
  { k: '1', label: '۱:۱', r: 1 },
  { k: '45', label: '۴:۵', r: 4 / 5 },
  { k: '169', label: '۱۶:۹', r: 16 / 9 },
  { k: '34', label: '۳:۴', r: 3 / 4 },
  { k: '916', label: '۹:۱۶', r: 9 / 16 },
  { k: 'orig', label: 'نسبت اصلی', r: -1 },
];
const PE_FILTERS = [
  { id: 'none', label: 'اصلی', p: {} },
  { id: 'vivid', label: 'وویید', p: { c: 12, s: 26 } },
  { id: 'warm', label: 'گرم', p: { warm: 34, s: 8, b: 4 } },
  { id: 'cool', label: 'سرد', p: { warm: -32, c: 4, s: 6 } },
  { id: 'mono', label: 'مونو', p: { mono: 100, c: 10 } },
  { id: 'film', label: 'فیلم', p: { c: -6, s: -12, fade: 18, warm: 8, sepia: 10 } },
  { id: 'fade', label: 'محو', p: { fade: 28, c: -10, b: 8, s: -15 } },
  { id: 'drama', label: 'دراماتیک', p: { c: 24, s: -18, b: -2 } },
  { id: 'cinema', label: 'سینمایی', p: { c: 14, s: 10, warm: 10, fade: 8 } },
  { id: 'vintage', label: 'وینتیج', p: { sepia: 42, s: -10, c: -4, fade: 10 } },
  { id: 'cream', label: 'کرم', p: { b: 8, warm: 14, s: -8, fade: 10 } },
];
const PE_FONTS = [
  { id: 'vazir', label: 'وزیرمتن', css: 'Vazirmatn, system-ui, sans-serif' },
  { id: 'serif', label: 'سریف', css: 'Georgia, "Times New Roman", serif' },
  { id: 'mono', label: 'مونو', css: 'ui-monospace, Menlo, Consolas, monospace' },
];
const PE_EMOJIS = ['😀', '😂', '😍', '🔥', '❤️', '👍', '🎉', '✨', '🌹', '🎈', '⭐', '🦋', '📸', '🌙'];
const PE_MAIN_TOOLS = [
  { id: 'crop', label: 'برش', icon: 'crop' },
  { id: 'filter', label: 'فیلتر', icon: 'sparkles' },
  { id: 'adjust', label: 'تنظیم', icon: 'sliders-horizontal' },
  { id: 'pen', label: 'قلم', icon: 'pencil' },
  { id: 'text', label: 'متن', icon: 'type' },
  { id: 'sticker', label: 'ایموجی', icon: 'smile' },
  { id: 'blur', label: 'تاری', icon: 'eye-off' },
  { id: 'upscale', label: 'کیفیت', icon: 'maximize' },
];
const PE_QUALITIES = [
  { id: 'auto', label: 'خودکار', maxSide: 1600, q: 0.86 },
  { id: 'hd', label: 'HD', maxSide: 2048, q: 0.92 },
  { id: 'orig', label: 'اصلی', maxSide: 2560, q: 0.96 },
];

function peC(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, w | 0); c.height = Math.max(1, h | 0); return c; }
function peClone(c) { const n = peC(c.width, c.height); n.getContext('2d').drawImage(c, 0, 0); return n; }
function peHasPaint(ctx, w, h) {
  try { const d = ctx.getImageData(0, 0, w, h).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 8) return true; } catch (e) {}
  return false;
}
function peHasAlpha(ctx, w, h) {
  try { const d = ctx.getImageData(0, 0, w, h).data; for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true; } catch (e) {}
  return false;
}
function peFa(n) { return String(n).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]); }
function peVibrate(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {} }
function peBytes(n) {
  if (!(n >= 0)) return '—';
  if (n < 1024) return peFa(Math.max(1, Math.round(n))) + ' بایت';
  if (n < 1024 * 1024) return peFa(Math.round(n / 1024)) + ' کیلوبایت';
  return peFa((n / (1024 * 1024)).toFixed(1)) + ' مگابایت';
}
function peClamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

/* Combined filter preset + manual adjustments -> pixel parameters. */
function peCombinedParams(filterId, intensity, adj) {
  const f = PE_FILTERS.find((x) => x.id === filterId) || PE_FILTERS[0];
  const k = peClamp(intensity, 0, 1);
  const out = { b: 0, c: 0, s: 0, warm: 0, sepia: 0, mono: 0, fade: 0 };
  for (const key of Object.keys(out)) if (f.p[key]) out[key] = f.p[key] * k;
  out.b += (adj.brightness || 0) * 0.62;
  out.c += (adj.contrast || 0) * 0.62;
  out.s += (adj.saturation || 0) * 0.62;
  out.warm += (adj.warmth || 0) * 0.7;
  return out;
}
function peIsNeutral(p) {
  return !p || (!p.b && !p.c && !p.s && !p.warm && !p.sepia && !p.mono && !p.fade);
}
function peApplyParamsData(data, p) {
  const b = (p.b || 0) / 100, c = 1 + ((p.c || 0) / 100) * 0.85;
  const s = Math.max(0, 1 + (p.s || 0) / 100);
  const warm = (p.warm || 0) / 100;
  const sepia = peClamp((p.sepia || 0) / 100, 0, 1);
  const mono = peClamp((p.mono || 0) / 100, 0, 1);
  const fade = peClamp((p.fade || 0) / 100, 0, 1);
  const bright = b * 85, wr = warm * 42, wg = warm * 14, wb = warm * -42;
  const clamp = (v) => v < 0 ? 0 : (v > 255 ? 255 : v);
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i], g = data[i + 1], bl = data[i + 2];
    r = (r - 128) * c + 128 + bright;
    g = (g - 128) * c + 128 + bright;
    bl = (bl - 128) * c + 128 + bright;
    const l = 0.299 * r + 0.587 * g + 0.114 * bl;
    r = l + (r - l) * s; g = l + (g - l) * s; bl = l + (bl - l) * s;
    r += wr; g += wg; bl += wb;
    if (sepia > 0) {
      const pr = r, pg = g, pb = bl;
      const tr = (0.393 * pr + 0.769 * pg + 0.189 * pb);
      const tg = (0.349 * pr + 0.686 * pg + 0.168 * pb);
      const tb = (0.272 * pr + 0.534 * pg + 0.131 * pb);
      r = pr + (tr - pr) * sepia; g = pg + (tg - pg) * sepia; bl = pb + (tb - pb) * sepia;
    }
    if (mono > 0) {
      const ml = 0.299 * r + 0.587 * g + 0.114 * bl;
      r += (ml - r) * mono; g += (ml - g) * mono; bl += (ml - bl) * mono;
    }
    if (fade > 0) {
      const f = fade * 0.26;
      r = r * (1 - f) + 34 * f; g = g * (1 - f) + 34 * f; bl = bl * (1 - f) + 34 * f;
    }
    data[i] = clamp(r); data[i + 1] = clamp(g); data[i + 2] = clamp(bl);
  }
}
function peProcessSync(srcCanvas, params) {
  const out = peC(srcCanvas.width, srcCanvas.height);
  const x = out.getContext('2d', { willReadFrequently: true });
  x.drawImage(srcCanvas, 0, 0);
  if (!peIsNeutral(params)) {
    const img = x.getImageData(0, 0, out.width, out.height);
    peApplyParamsData(img.data, params);
    x.putImageData(img, 0, 0);
  }
  return out;
}

/* Minimal EXIF reader: orientation, camera make/model and GPS IFD presence. */
function peReadExif(file) {
  return new Promise((resolve) => {
    const res = { hasExif: false, hasGps: false, orientation: 1, camera: '' };
    if (!file || file.size < 4 || !file.slice) { resolve(res); return; }
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(res); } };
    const timer = setTimeout(finish, 1200);
    const end = () => { clearTimeout(timer); finish(); };
    let p;
    try { p = file.slice(0, 131072).arrayBuffer(); } catch (e) { end(); return; }
    Promise.resolve(p).then((buf) => {
      try {
        const b = new Uint8Array(buf);
        if (b[0] !== 0xFF || b[1] !== 0xD8) { end(); return; }
        let off = 2;
        while (off + 4 < b.length) {
          if (b[off] !== 0xFF) break;
          const marker = b[off + 1];
          if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { off += 2; continue; }
          if (marker === 0xDA || marker === 0xD9) break;
          const len = (b[off + 2] << 8) | b[off + 3];
          if (marker === 0xE1 && len > 8 && b[off + 4] === 0x45 && b[off + 5] === 0x78 && b[off + 6] === 0x69 && b[off + 7] === 0x66) {
            const base = off + 10;
            const le = b[base] === 0x49 && b[base + 1] === 0x4D;
            const u16 = (o) => le ? (b[o] | (b[o + 1] << 8)) : ((b[o] << 8) | b[o + 1]);
            const u32 = (o) => le ? ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0) : (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
            if (u16(base + 2) === 42) {
              res.hasExif = true;
              const ifd = base + u32(base + 4);
              if (ifd + 2 <= b.length) {
                const n = u16(ifd);
                for (let i = 0; i < n && ifd + 2 + i * 12 + 12 <= b.length; i++) {
                  const e = ifd + 2 + i * 12, tag = u16(e), count = u32(e + 4);
                  if (tag === 0x0112) res.orientation = u16(e + 8) || 1;
                  else if (tag === 0x010F || tag === 0x0110) {
                    const vo = count > 4 ? base + u32(e + 8) : e + 8;
                    let s = '';
                    for (let k = 0; k < Math.min(count, 40) && vo + k < b.length; k++) { const c = b[vo + k]; if (!c) break; s += String.fromCharCode(c); }
                    s = s.trim(); if (s && !res.camera) res.camera = s;
                  } else if (tag === 0x8825 && u32(e + 8)) res.hasGps = true;
                }
              }
            }
            end(); return;
          }
          if (len < 2) break;
          off += 2 + len;
        }
      } catch (e) {}
      end();
    }).catch(end);
  });
}

function openPhotoEditor(file, onDone, opts = {}) {
  const url = URL.createObjectURL(file);
  let destroyed = false;
  (async function init() {
    let src;
    try { if (window.createImageBitmap) src = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) {}
    if (!src) {
      const im = new Image(); im.src = url;
      try { await im.decode(); } catch (e) {}
      src = im;
    }
    if (destroyed) { try { src.close && src.close(); } catch (e) {} return; }
    const exif = await peReadExif(file);
    if (destroyed) { try { src.close && src.close(); } catch (e) {} return; }
    const natW = src.width || src.naturalWidth || 1, natH = src.height || src.naturalHeight || 1;
    const origRatio = natW / natH;
    const MAX = 2560;
    const scl = Math.min(1, MAX / Math.max(natW, natH));
    let W = Math.max(1, Math.round(natW * scl)), H = Math.max(1, Math.round(natH * scl));

    let base = peC(W, H);
    let bctx = base.getContext('2d', { willReadFrequently: true });
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(src, 0, 0, W, H);
    const hasAlphaSrc = peHasAlpha(bctx, W, H);
    const original = peClone(base);
    let ink = peC(W, H), ictx = ink.getContext('2d', { willReadFrequently: true });
    let mask = peC(W, H), mctx = mask.getContext('2d', { willReadFrequently: true });
    let fbase = peC(W, H), fctx = fbase.getContext('2d', { willReadFrequently: true });
    let blurF = peC(W, H), mb = peC(W, H), bc = peC(W, H), bcx = bc.getContext('2d', { willReadFrequently: true });
    let blurDirty = true;

    function resetBuffers(w, h) {
      fbase = peC(w, h); fctx = fbase.getContext('2d', { willReadFrequently: true });
      blurF = peC(w, h); mb = peC(w, h); bc = peC(w, h); bcx = bc.getContext('2d', { willReadFrequently: true });
      blurDirty = true;
    }

    /* ---------- state ---------- */
    let angle = 0;
    let crop = { x1: 0, y1: 0, x2: 1, y2: 1 };
    let ratioValue = 0, activeRatioKey = 'free';
    let mode = opts.startTool || (opts.startInCrop ? 'crop' : 'filter');
    if (!PE_MAIN_TOOLS.some((t) => t.id === mode)) mode = 'filter';
    let penTool = 'pen', penColor = PE_COLORS[2];
    let penSize = Math.max(8, Math.round(Math.min(W, H) * .03));
    let blurSize = Math.max(18, Math.round(Math.min(W, H) * .07));
    let filterId = 'none', filterIntensity = 0.75;
    let adj = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };
    let objects = [], selectedObj = null, objSeq = 0;
    let textDefaults = { color: '#ffffff', font: 'vazir', size: 0.085, rot: 0 };
    let stickerDefaults = { size: 0.2, rot: 0 };
    let upscaleScale = 0;
    let comparing = false, gridOn = false, baseChanged = false;
    let exportQuality = 'auto', sendAsFile = false;
    const exportCache = {};
    let exportSeq = 0;
    const hist = [], future = [];
    const perf = { last: 0, max: 0, frames: 0 };
    window.__pePerf = perf;

    /* ---------- pixel worker (Worker + OffscreenCanvas, sync fallback) ---------- */
    const proc = (function makeProc() {
      let worker = null, failed = false, seq = 0;
      const jobs = new Map();
      function start() {
        if (worker || failed) return worker;
        if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') { failed = true; return null; }
        try {
          const w = new Worker('/photo-editor-worker.js?v=1');
          w.onmessage = (ev) => {
            const d = ev.data || {}, job = jobs.get(d.id);
            if (!job) return;
            jobs.delete(d.id);
            if (d.ok && d.bitmap) job.cb(d.bitmap, true);
            else job.cb(peProcessSync(job.canvas, job.params), false);
          };
          w.onerror = () => {
            failed = true;
            try { w.terminate(); } catch (e) {}
            worker = null;
            jobs.forEach((job) => job.cb(peProcessSync(job.canvas, job.params), false));
            jobs.clear();
          };
          worker = w;
        } catch (e) { failed = true; worker = null; }
        return worker;
      }
      function request(canvas, params, cb) {
        const w = start();
        if (!w) { cb(peProcessSync(canvas, params), false); return; }
        const id = ++seq;
        jobs.set(id, { cb: cb, canvas: canvas, params: params });
        createImageBitmap(canvas).then((bmp) => {
          if (!worker) { try { bmp.close && bmp.close(); } catch (e) {} jobs.delete(id); cb(peProcessSync(canvas, params), false); return; }
          try { worker.postMessage({ type: 'process', id: id, bitmap: bmp, params: params }, [bmp]); }
          catch (e) { jobs.delete(id); cb(peProcessSync(canvas, params), false); }
        }).catch(() => { jobs.delete(id); cb(peProcessSync(canvas, params), false); });
      }
      function stop() {
        failed = true;
        if (worker) { try { worker.terminate(); } catch (e) {} }
        worker = null; jobs.clear();
      }
      return { request: request, stop: stop };
    })();
    let procToken = 0;

    function paramsNow() { return peCombinedParams(filterId, filterIntensity, adj); }
    let fbaseDirty = true;
    function scheduleProcess(sync) {
      const tok = ++procToken;
      fbaseDirty = false;
      const p = paramsNow();
      const apply = (result) => {
        if (destroyed || tok !== procToken) {
          if (result && result.close && !result.getContext) { try { result.close(); } catch (e) {} }
          return;
        }
        if (result && typeof result.getContext === 'function') {
          if (fbase.width !== result.width || fbase.height !== result.height) { fbase = peC(result.width, result.height); fctx = fbase.getContext('2d', { willReadFrequently: true }); }
          fctx.clearRect(0, 0, fbase.width, fbase.height);
          fctx.drawImage(result, 0, 0);
        } else if (result) {
          if (fbase.width !== result.width || fbase.height !== result.height) { fbase = peC(result.width, result.height); fctx = fbase.getContext('2d', { willReadFrequently: true }); }
          fctx.clearRect(0, 0, fbase.width, fbase.height);
          fctx.drawImage(result, 0, 0);
          if (result.close) { try { result.close(); } catch (e) {} }
        }
        blurDirty = true;
        exportSeq++; invalidateExport();
        render();
      };
      if (peIsNeutral(p)) {
        fbase.width = W; fbase.height = H; fctx = fbase.getContext('2d', { willReadFrequently: true });
        fctx.clearRect(0, 0, W, H); fctx.drawImage(base, 0, 0);
        blurDirty = true; invalidateExport(); render();
        return;
      }
      if (sync) {
        const out = peProcessSync(base, p);
        fbase = out; fctx = fbase.getContext('2d', { willReadFrequently: true });
        blurDirty = true; invalidateExport(); render();
        return;
      }
      /* Draw base immediately as a low-latency placeholder? No: keep last good fbase;
         worker result arrives in a few ms and triggers render. */
      proc.request(base, p, apply);
    }
    /* invalidateExport is declared once below (it also refreshes the export sheet). */

    /* ---------- DOM ---------- */
    const m = document.createElement('div');
    m.className = 'modal-ov pe-ov';
    const ratioBtns = PE_RATIOS.map((r) => '<button type="button" class="pe-chip pe-ratio" data-k="' + r.k + '">' + r.label + '</button>').join('');
    const mainBtns = PE_MAIN_TOOLS.map((t) => '<button type="button" class="pe-main-tool" data-tool="' + t.id + '" title="' + t.label + '"><i data-lucide="' + t.icon + '" class="icon"></i><span>' + t.label + '</span></button>').join('');
    const penToolsHtml = PE_TOOLS.map((t) => '<button type="button" class="pe-tool' + (t.id === 'pen' ? ' active' : '') + '" data-tool="' + t.id + '" title="' + t.label + '"><i data-lucide="' + t.icon + '" class="icon"></i><span>' + t.label + '</span></button>').join('');
    const colorBtns = PE_COLORS.map((c, i) => '<button type="button" class="pe-color' + (i === 2 ? ' active' : '') + '" data-c="' + c + '" style="background:' + c + '" title="' + c + '" aria-label="رنگ"></button>').join('');
    const textColorBtns = PE_COLORS.map((c, i) => '<button type="button" class="pe-tcolor' + (i === 0 ? ' active' : '') + '" data-c="' + c + '" style="background:' + c + '" title="' + c + '" aria-label="رنگ متن"></button>').join('');
    const fontBtns = PE_FONTS.map((f, i) => '<button type="button" class="pe-font' + (i === 0 ? ' active' : '') + '" data-f="' + f.id + '" style="font-family:' + f.css.replace(/"/g, "'") + '">' + f.label + '</button>').join('');
    const emojiBtns = PE_EMOJIS.map((e) => '<button type="button" class="pe-emoji" data-e="' + e + '">' + e + '</button>').join('');

    m.innerHTML = '<div class="pe-modal" role="dialog" aria-modal="true" aria-label="ویرایش عکس">'
      + '<div class="pe-top">'
      +   '<button type="button" class="pe-ib" id="pe-cancel" title="لغو" aria-label="لغو">' + ic('x') + '</button>'
      +   '<span class="pe-top-ttl">' + ic('image') + '<span>ویرایش عکس</span></span>'
      +   '<span class="pe-hist">'
      +     '<button type="button" class="pe-ib" id="pe-undo" title="واگرد (Ctrl+Z)" aria-label="واگرد" disabled>' + ic('undo-2') + '</button>'
      +     '<button type="button" class="pe-ib" id="pe-redo" title="تکرار (Shift+Ctrl+Z)" aria-label="تکرار" disabled>' + ic('redo-2') + '</button>'
      +     '<button type="button" class="pe-ib" id="pe-reset" title="بازنشانی" aria-label="بازنشانی">' + ic('eraser') + '</button>'
      +   '</span>'
      +   '<button type="button" class="pe-ib pe-send" id="pe-ok" title="خروجی و ارسال" aria-label="خروجی و ارسال">' + ic('check') + '</button>'
      + '</div>'
      + '<div class="pe-stage" id="pe-stage">'
      +   '<div class="pe-wrap" id="pe-wrap">'
      +     '<canvas id="pe-canvas"></canvas>'
      +     '<div class="pe-crop" id="pe-crop">'
      +       '<div class="pe-grid" id="pe-grid"></div>'
      +       '<i class="pe-h" data-h="nw"></i><i class="pe-h" data-h="n"></i><i class="pe-h" data-h="ne"></i>'
      +       '<i class="pe-h" data-h="e"></i><i class="pe-h" data-h="se"></i><i class="pe-h" data-h="s"></i>'
      +       '<i class="pe-h" data-h="sw"></i><i class="pe-h" data-h="w"></i>'
      +     '</div>'
      +   '</div>'
      +   '<button type="button" class="pe-compare-btn" id="pe-compare-btn" title="نگه دارید تا اصل را ببینید" aria-label="نگه دارید تا اصل را ببینید">' + ic('eye') + '</button>'
      +   '<span class="pe-compare-label" id="pe-compare-label" hidden>اصل</span>'
      + '</div>'
      + '<div class="pe-dock" id="pe-dock">'
      +   '<div class="pe-meta">'
      +     '<span class="pe-dims" id="pe-dims" dir="ltr"></span>'
      +     '<span class="pe-exif-chip" id="pe-exif-chip"></span>'
      +     '<span class="pe-up-chip" id="pe-up-chip" hidden></span>'
      +   '</div>'
      +   '<div class="pe-rail" id="pe-rail" role="tablist" aria-label="ابزارهای ویرایش">' + mainBtns + '</div>'
      +   '<div class="pe-panel pe-panel-crop" id="pe-panel-crop" data-panel="crop" hidden>'
      +     '<div class="pe-chips pe-ratios" id="pe-ratios">' + ratioBtns + '</div>'
      +     '<div class="pe-row pe-rotate-row">'
      +       '<button type="button" class="pe-mini" id="pe-rot-ccw" title="چرخش ۹۰° چپ" aria-label="چرخش چپ">' + ic('rotate-ccw') + '</button>'
      +       '<button type="button" class="pe-mini" id="pe-rot-cw" title="چرخش ۹۰° راست" aria-label="چرخش راست">' + ic('rotate-cw') + '</button>'
      +       '<button type="button" class="pe-mini" id="pe-flip" title="برگردان افقی" aria-label="برگردان افقی">' + ic('flip-horizontal') + '</button>'
      +       '<button type="button" class="pe-mini" id="pe-flip-v" title="برگردان عمودی" aria-label="برگردان عمودی">' + ic('flip-vertical') + '</button>'
      +       '<input type="range" id="pe-angle" class="pe-range" min="-45" max="45" step="0.1" value="0" aria-label="چرخش ظریف">'
      +       '<span class="pe-val" id="pe-angle-val" dir="ltr">۰°</span>'
      +     '</div>'
      +   '</div>'
      +   '<div class="pe-panel pe-panel-filter" id="pe-panel-filter" data-panel="filter" hidden>'
      +     '<div class="pe-filters" id="pe-filters"></div>'
      +     '<div class="pe-row pe-slider-row">'
      +       '<span class="pe-lbl">شدت</span>'
      +       '<input type="range" id="pe-filter-intensity" class="pe-range" min="0" max="100" value="75" aria-label="شدت فیلتر">'
      +       '<span class="pe-val" id="pe-filter-intensity-val" dir="ltr">۷۵٪</span>'
      +     '</div>'
      +   '</div>'
      +   '<div class="pe-panel pe-panel-adjust" id="pe-panel-adjust" data-panel="adjust" hidden>'
      +     '<div class="pe-adjust-grid">'
      +       '<label class="pe-adj"><span>نور</span><input type="range" class="pe-range" data-adj="brightness" min="-100" max="100" value="0"><output data-out="brightness" dir="ltr">۰</output></label>'
      +       '<label class="pe-adj"><span>کنتراست</span><input type="range" class="pe-range" data-adj="contrast" min="-100" max="100" value="0"><output data-out="contrast" dir="ltr">۰</output></label>'
      +       '<label class="pe-adj"><span>اشباع</span><input type="range" class="pe-range" data-adj="saturation" min="-100" max="100" value="0"><output data-out="saturation" dir="ltr">۰</output></label>'
      +       '<label class="pe-adj"><span>گرمی</span><input type="range" class="pe-range" data-adj="warmth" min="-100" max="100" value="0"><output data-out="warmth" dir="ltr">۰</output></label>'
      +     '</div>'
      +   '</div>'
      +   '<div class="pe-panel pe-panel-pen" id="pe-panel" data-panel="pen" hidden>'
      +     '<div class="pe-tools" id="pe-tools">' + penToolsHtml + '</div>'
      +     '<div class="pe-colors" id="pe-colors">' + colorBtns + '</div>'
      +     '<div class="pe-row pe-slider-row">'
      +       '<span class="pe-lbl">ضخامت</span>'
      +       '<input type="range" id="pe-size" class="pe-range" min="6" max="140" value="' + penSize + '" aria-label="ضخامت قلم">'
      +       '<span class="pe-val" id="pe-size-val" dir="ltr"></span>'
      +     '</div>'
      +   '</div>'
      +   '<div class="pe-panel pe-panel-text" id="pe-panel-text" data-panel="text" hidden>'
      +     '<div class="pe-row pe-text-row">'
      +       '<input type="text" id="pe-text-input" class="pe-input" maxlength="80" placeholder="متن را بنویسید…" aria-label="متن">'
      +       '<button type="button" class="pe-add" id="pe-text-add">افزودن</button>'
      +       '<button type="button" class="pe-mini pe-del" id="pe-obj-del" title="حذف انتخاب" aria-label="حذف متن یا ایموجی">' + ic('trash-2') + '</button>'
      +     '</div>'
      +     '<div class="pe-row pe-text-row2">'
      +       '<div class="pe-fonts" id="pe-fonts">' + fontBtns + '</div>'
      +       '<div class="pe-colors pe-tcolors" id="pe-tcolors">' + textColorBtns + '</div>'
      +     '</div>'
      +     '<div class="pe-row pe-slider-row">'
      +       '<span class="pe-lbl">اندازه</span>'
      +       '<input type="range" id="pe-text-size" class="pe-range" min="4" max="24" value="9" aria-label="اندازه متن">'
      +       '<span class="pe-lbl">چرخش</span>'
      +       '<input type="range" id="pe-text-rot" class="pe-range" min="-180" max="180" value="0" aria-label="چرخش متن">'
      +       '<span class="pe-val" id="pe-text-rot-val" dir="ltr">۰°</span>'
      +     '</div>'
      +   '</div>'
      +   '<div class="pe-panel pe-panel-sticker" id="pe-panel-sticker" data-panel="sticker" hidden>'
      +     '<div class="pe-emojis" id="pe-emojis">' + emojiBtns + '</div>'
      +     '<div class="pe-row pe-slider-row">'
      +       '<span class="pe-lbl">اندازه</span>'
      +       '<input type="range" id="pe-sticker-size" class="pe-range" min="6" max="42" value="20" aria-label="اندازه ایموجی">'
      +       '<span class="pe-lbl">چرخش</span>'
      +       '<input type="range" id="pe-sticker-rot" class="pe-range" min="-180" max="180" value="0" aria-label="چرخش ایموجی">'
      +       '<span class="pe-val" id="pe-sticker-rot-val" dir="ltr">۰°</span>'
      +     '</div>'
      +   '</div>'
      +   '<div class="pe-panel pe-panel-blur" id="pe-panel-blur" data-panel="blur" hidden>'
      +     '<div class="pe-note">' + ic('eye-off') + '<span>روی بخش حساس بکشید تا تاری اعمال شود؛ خروجی همیشه امن است.</span></div>'
      +     '<div class="pe-row pe-slider-row">'
      +       '<span class="pe-lbl">قلم تاری</span>'
      +       '<input type="range" id="pe-blur-size" class="pe-range" min="10" max="220" value="' + blurSize + '" aria-label="اندازه قلم تاری">'
      +       '<span class="pe-val" id="pe-blur-size-val" dir="ltr"></span>'
      +     '</div>'
      +   '</div>'
      +   '<div class="pe-panel pe-panel-upscale" id="pe-panel-upscale" data-panel="upscale" hidden>'
      +     '<div class="pe-note">' + ic('maximize') + '<span>افزایش کیفیت ۲× روی همین دستگاه و بدون آپلود انجام می‌شود.</span></div>'
      +     '<div class="pe-row">'
      +       '<button type="button" class="pe-chip pe-up-btn" id="pe-upscale-btn">فعال‌سازی افزایش کیفیت ۲×</button>'
      +       '<span class="pe-up-hint" id="pe-upscale-hint"></span>'
      +     '</div>'
      +   '</div>'
      + '</div>'
      + '<div class="pe-sheet-scrim" id="pe-sheet-scrim" hidden></div>'
      + '<div class="pe-sheet" id="pe-sheet" role="dialog" aria-label="خروجی و ارسال" hidden>'
      +   '<div class="pe-grab"><i></i></div>'
      +   '<div class="pe-sheet-head"><b>خروجی و ارسال</b><button type="button" class="pe-ib" id="pe-sheet-close" aria-label="بستن">' + ic('x') + '</button></div>'
      +   '<div class="pe-qualities" id="pe-qualities">'
      +     PE_QUALITIES.map((q) => '<button type="button" class="pe-quality' + (q.id === 'auto' ? ' active' : '') + '" data-q="' + q.id + '"><span class="pe-qdot"></span><span class="pe-qmeta"><b>' + q.label + '</b><small data-qdesc="' + q.id + '"></small></span><span class="pe-qsize" data-qsize="' + q.id + '">…</span></button>').join('')
      +   '</div>'
      +   '<div class="pe-note pe-exif-note">' + ic('shield') + '<span id="pe-exif-note"></span></div>'
      +   '<label class="pe-toggle"><span>ارسال به‌صورت فایل (بدون فشرده‌سازی بیشتر)</span><input type="checkbox" id="pe-asfile"><i></i></label>'
      +   '<button type="button" class="pe-bigbtn" id="pe-export-send">ارسال عکس</button>'
      + '</div>'
      + '<div class="pe-prog" id="pe-prog" hidden>'
      +   '<div class="pe-prog-card"><b id="pe-prog-title">در حال افزایش کیفیت…</b>'
      +   '<div class="pe-prog-track"><i id="pe-prog-fill"></i></div>'
      +   '<span id="pe-prog-pct" dir="ltr">۰٪</span>'
      +   '<button type="button" class="pe-chip" id="pe-prog-cancel">لغو</button></div>'
      + '</div>'
      + '</div>';
    document.body.appendChild(m);
    applyIcons(m);
    vxOverlayOpen();
    const parentModal = [...document.querySelectorAll('.modal-ov')].find((el) => el !== m && !el.classList.contains('pe-ov') && el.classList.contains('open'));
    const parentInner = parentModal && parentModal.querySelector('.modal');
    if (parentModal) { parentModal.inert = true; parentModal.setAttribute('aria-hidden', 'true'); }
    if (parentInner) { parentInner.inert = true; parentInner.setAttribute('aria-hidden', 'true'); }
    m.dataset.nested = parentModal ? '1' : '0';

    const stage = m.querySelector('#pe-stage');
    const wrap = m.querySelector('#pe-wrap');
    const cv = m.querySelector('#pe-canvas');
    const ctx = cv.getContext('2d');
    const cropEl = m.querySelector('#pe-crop');
    const gridEl = m.querySelector('#pe-grid');
    const dimsEl = m.querySelector('#pe-dims');
    const exifChip = m.querySelector('#pe-exif-chip');
    const upChip = m.querySelector('#pe-up-chip');
    const compareBtn = m.querySelector('#pe-compare-btn'), compareLabel = m.querySelector('#pe-compare-label');
    const angleIn = m.querySelector('#pe-angle'), angleVal = m.querySelector('#pe-angle-val');
    const undoBtn = m.querySelector('#pe-undo'), redoBtn = m.querySelector('#pe-redo');
    const exifNote = m.querySelector('#pe-exif-note');
    const panelEls = [...m.querySelectorAll('.pe-panel')];
    const mainToolBtns = [...m.querySelectorAll('.pe-main-tool')];

    /* EXIF chip + export note */
    if (exif.hasExif || exif.hasGps) {
      exifChip.textContent = exif.hasGps ? 'EXIF/GPS حذف می‌شود' : 'EXIF حذف می‌شود';
      exifChip.hidden = false;
    } else {
      exifChip.textContent = 'بدون EXIF';
      exifChip.hidden = false;
    }
    if (exif.orientation && exif.orientation !== 1) exifChip.textContent = 'چرخش اصلاح شد · ' + (exif.hasGps ? 'EXIF/GPS' : 'EXIF') + ' حذف می‌شود';
    exifNote.textContent = (exif.hasGps || exif.hasExif)
      ? 'فراداده EXIF' + (exif.hasGps ? ' و موقعیت GPS' : '') + ' هنگام خروجی حذف می‌شود' + (exif.orientation !== 1 ? ' و چرخش دستگاه اصلاح شده است.' : '.')
      : 'خروجی بدون فراداده EXIF/GPS ساخته می‌شود' + (exif.orientation !== 1 ? ' و چرخش دستگاه اصلاح شده است.' : '.');

    /* ---------- پذیرش تغییر / رندر ---------- */
    function rsize() {
      const a = Math.abs(angle) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      return { w: Math.max(1, Math.ceil(W * c + H * s)), h: Math.max(1, Math.ceil(W * s + H * c)) };
    }
    function fontSizePx(o) { return Math.max(8, o.size * Math.min(W, H)); }
    function fontCss(o) {
      const f = PE_FONTS.find((x) => x.id === o.font) || PE_FONTS[0];
      return f.css;
    }
    function objBox(o) {
      const px = fontSizePx(o);
      if (o.type === 'emoji') return { w: px * 1.12, h: px * 1.12 };
      ctx.save(); ctx.font = '700 ' + px + 'px ' + fontCss(o);
      const lines = String(o.text || '').split('\n');
      let maxW = 1;
      for (const ln of lines) maxW = Math.max(maxW, ctx.measureText(ln || ' ').width);
      ctx.restore();
      return { w: Math.max(px * 0.8, maxW), h: px * 1.3 * Math.max(1, lines.length) };
    }
    function drawObjects(g) {
      for (const o of objects) {
        const px = fontSizePx(o);
        g.save();
        g.translate(o.x * W, o.y * H);
        g.rotate((o.rot || 0) * Math.PI / 180);
        g.textAlign = 'center'; g.textBaseline = 'middle';
        if (o.type === 'emoji') {
          g.font = px + 'px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
          g.shadowColor = 'rgba(0,0,0,.28)'; g.shadowBlur = px * .08;
          g.fillText(o.text, 0, 0);
        } else {
          g.font = '700 ' + px + 'px ' + fontCss(o);
          g.fillStyle = o.color || '#ffffff';
          g.shadowColor = 'rgba(0,0,0,.42)'; g.shadowBlur = Math.max(2, px * .12); g.shadowOffsetY = Math.max(1, px * .03);
          const lines = String(o.text || '').split('\n');
          const lh = px * 1.3;
          lines.forEach((ln, i) => g.fillText(ln, 0, (i - (lines.length - 1) / 2) * lh));
        }
        g.restore();
      }
    }
    function rebuildBlur() {
      if (!blurDirty && blurF.width === W && blurF.height === H) return;
      if (blurF.width !== W || blurF.height !== H) blurF = peC(W, H);
      const fx = blurF.getContext('2d');
      fx.clearRect(0, 0, W, H);
      fx.filter = 'blur(' + Math.max(6, Math.min(W, H) * .024).toFixed(1) + 'px) saturate(1.12)';
      fx.drawImage(fbase, 0, 0);
      fx.filter = 'none';
      blurDirty = false;
    }
    function composite() {
      if (bc.width !== W || bc.height !== H) { bc = peC(W, H); bcx = bc.getContext('2d', { willReadFrequently: true }); }
      if (mb.width !== W || mb.height !== H) mb = peC(W, H);
      bcx.clearRect(0, 0, W, H);
      bcx.drawImage(fbase, 0, 0);
      rebuildBlur();
      const mbx = mb.getContext('2d');
      mbx.clearRect(0, 0, W, H);
      mbx.drawImage(blurF, 0, 0);
      mbx.globalCompositeOperation = 'destination-in';
      mbx.drawImage(mask, 0, 0);
      mbx.globalCompositeOperation = 'source-over';
      bcx.drawImage(mb, 0, 0);
      bcx.drawImage(ink, 0, 0);
      drawObjects(bcx);
    }
    function dimOutside(w, h) {
      const x = crop.x1 * w, y = crop.y1 * h;
      const cw = Math.max(0, (crop.x2 - crop.x1) * w), ch = Math.max(0, (crop.y2 - crop.y1) * h);
      ctx.save(); ctx.fillStyle = 'rgba(4,8,16,.6)';
      ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.rect(x, y, cw, ch); ctx.fill('evenodd');
      ctx.restore();
    }
    function drawSelection(w, h, sx, sy) {
      if (!selectedObj || comparing) return;
      if (mode !== 'text' && mode !== 'sticker') return;
      const o = selectedObj, box = objBox(o);
      const sc = sx || 1;
      ctx.save();
      ctx.translate(o.x * w, o.y * h); ctx.rotate((o.rot || 0) * Math.PI / 180);
      ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.lineWidth = Math.max(1.5, 2 / sc);
      ctx.setLineDash([6 / sc, 5 / sc]);
      const bx = box.w / 2 + 8 / sc, by = box.h / 2 + 8 / sc;
      ctx.strokeRect(-bx, -by, bx * 2, by * 2);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(62,136,247,.95)';
      ctx.beginPath(); ctx.arc(0, -by - 14 / sc, 9 / sc, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    let raf = 0;
    function paintNow() {
      const t0 = performance.now();
      composite();
      const { w, h } = rsize();
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.save(); ctx.translate(w / 2, h / 2); ctx.rotate(angle * Math.PI / 180);
      const drawSrc = comparing ? original : bc;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(drawSrc, -drawSrc.width / 2, -drawSrc.height / 2, drawSrc.width, drawSrc.height);
      ctx.restore();
      if (mode === 'crop' && !comparing) dimOutside(w, h);
      cropEl.style.left = (crop.x1 * 100) + '%'; cropEl.style.top = (crop.y1 * 100) + '%';
      cropEl.style.width = ((crop.x2 - crop.x1) * 100) + '%'; cropEl.style.height = ((crop.y2 - crop.y1) * 100) + '%';
      gridEl.classList.toggle('on', gridOn || Math.abs(angle) > .05);
      const cw = Math.max(1, Math.round((crop.x2 - crop.x1) * w)), ch = Math.max(1, Math.round((crop.y2 - crop.y1) * h));
      dimsEl.textContent = peFa(cw) + ' × ' + peFa(ch);
      const scs = getComputedStyle(stage);
      const stW = Math.max(80, stage.clientWidth - parseFloat(scs.paddingLeft || '0') - parseFloat(scs.paddingRight || '0') - 2);
      const stH = Math.max(80, stage.clientHeight - parseFloat(scs.paddingTop || '0') - parseFloat(scs.paddingBottom || '0') - 2);
      const k = Math.min(stW / w, stH / h, 1);
      const cssW = Math.max(1, Math.round(w * k)), cssH = Math.max(1, Math.round(h * k));
      cv.style.width = cssW + 'px'; cv.style.height = cssH + 'px';
      if (wrap) { wrap.style.width = cssW + 'px'; wrap.style.height = cssH + 'px'; }
      if (mode === 'text' || mode === 'sticker') {
        /* selection overlay sits on the display canvas; w/h match bc at angle 0 */
        drawSelection(w, h, k);
      }
      const dt = performance.now() - t0;
      perf.last = +dt.toFixed(2); perf.frames++; if (dt > perf.max) perf.max = +dt.toFixed(2);
    }
    function render() {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; if (!destroyed) paintNow(); });
    }
    function renderNow() { if (destroyed) return; composite(); const { w, h } = rsize(); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h); ctx.save(); ctx.translate(w / 2, h / 2); ctx.rotate(angle * Math.PI / 180); const s = comparing ? original : bc; ctx.drawImage(s, -s.width / 2, -s.height / 2, s.width, s.height); ctx.restore(); if (mode === 'crop' && !comparing) dimOutside(w, h); }

    /* ---------- history ---------- */
    function snapshot() {
      return {
        W, H, base: peClone(base), ink: peClone(ink), mask: peClone(mask),
        crop: { ...crop }, angle, ratioValue, activeRatioKey, baseChanged,
        objects: objects.map((o) => ({ ...o })), selectedId: selectedObj ? selectedObj.id : null,
        filterId, filterIntensity, adj: { ...adj }, upscaleScale,
        textDefaults: { ...textDefaults }, stickerDefaults: { ...stickerDefaults },
      };
    }
    function pushHistory() {
      hist.push(snapshot()); if (hist.length > 8) hist.shift();
      future.length = 0; syncHistory();
    }
    function applySnapshot(s) {
      W = s.W; H = s.H; base = s.base; ink = s.ink; mask = s.mask;
      bctx = base.getContext('2d', { willReadFrequently: true });
      ictx = ink.getContext('2d', { willReadFrequently: true });
      mctx = mask.getContext('2d', { willReadFrequently: true });
      crop = { ...s.crop }; angle = s.angle; ratioValue = s.ratioValue; activeRatioKey = s.activeRatioKey; baseChanged = !!s.baseChanged;
      objects = (s.objects || []).map((o) => ({ ...o }));
      selectedObj = s.selectedId ? (objects.find((o) => o.id === s.selectedId) || null) : null;
      filterId = s.filterId; filterIntensity = s.filterIntensity; adj = { ...s.adj }; upscaleScale = s.upscaleScale || 0;
      textDefaults = { ...(s.textDefaults || textDefaults) }; stickerDefaults = { ...(s.stickerDefaults || stickerDefaults) };
      resetBuffers(W, H);
      angleIn.value = String(angle); angleVal.textContent = peFa(Math.round(angle * 10) / 10) + '°';
      syncControlsFromState();
      scheduleProcess(true);
      syncHistory();
    }
    function undo() { const s = hist.pop(); if (!s) return; future.push(snapshot()); applySnapshot(s); }
    function redo() { const s = future.pop(); if (!s) return; hist.push(snapshot()); applySnapshot(s); }
    function syncHistory() { undoBtn.disabled = hist.length === 0; redoBtn.disabled = future.length === 0; }
    syncHistory();

    /* ---------- transforms ---------- */
    function inscribedCrop() {
      const t = ((Math.abs(angle) % 180) + 180) % 180;
      const a = Math.min(t, 180 - t) * Math.PI / 180;
      if (a < .001) return { x1: 0, y1: 0, x2: 1, y2: 1 };
      const c = Math.cos(a), s = Math.sin(a), { w, h } = rsize();
      const W2 = W / 2, H2 = H / 2;
      const det = c * c - s * s;
      let hw, hh;
      if (Math.abs(det) < 0.08) { hw = Math.min(W2, H2) * 0.72; hh = hw; }
      else {
        hw = (W2 * c - H2 * s) / det; hh = (H2 * c - W2 * s) / det;
        hw = Math.max(1, Math.min(hw, W2)); hh = Math.max(1, Math.min(hh, H2));
      }
      return { x1: (w / 2 - hw) / w, y1: (h / 2 - hh) / h, x2: (w / 2 + hw) / w, y2: (h / 2 + hh) / h };
    }
    function rotateLayer(cnv, w, h, aDeg) {
      const out = peC(w, h), x = out.getContext('2d');
      x.translate(w / 2, h / 2); x.rotate(aDeg * Math.PI / 180); x.drawImage(cnv, -cnv.width / 2, -cnv.height / 2);
      x.setTransform(1, 0, 0, 1, 0, 0);
      return out;
    }
    function rotateObjectsForAngle(a) {
      const { w, h } = rsize(), rad = a * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
      for (const o of objects) {
        const dx = (o.x - .5) * W, dy = (o.y - .5) * H;
        const nx = dx * c - dy * s, ny = dx * s + dy * c;
        o.x = (w / 2 + nx) / w; o.y = (h / 2 + ny) / h; o.rot = ((o.rot || 0) + a) % 360;
      }
    }
    function bakeAngle() {
      if (Math.abs(angle) < .001) return;
      const a = angle, { w, h } = rsize();
      const nc = inscribedCrop();
      base = rotateLayer(base, w, h, a); ink = rotateLayer(ink, w, h, a); mask = rotateLayer(mask, w, h, a);
      rotateObjectsForAngle(a);
      bctx = base.getContext('2d', { willReadFrequently: true });
      ictx = ink.getContext('2d', { willReadFrequently: true });
      mctx = mask.getContext('2d', { willReadFrequently: true });
      W = w; H = h; angle = 0; crop = nc; baseChanged = true;
      resetBuffers(W, H);
      angleIn.value = '0'; angleVal.textContent = '۰°';
      fbaseDirty = true;
    }
    function bakeCrop() {
      const sx = Math.round(crop.x1 * W), sy = Math.round(crop.y1 * H);
      const sw = Math.max(1, Math.round((crop.x2 - crop.x1) * W)), sh = Math.max(1, Math.round((crop.y2 - crop.y1) * H));
      if (sx === 0 && sy === 0 && sw === W && sh === H) return false;
      const nb = peC(sw, sh), ni = peC(sw, sh), nm = peC(sw, sh);
      nb.getContext('2d').drawImage(base, sx, sy, sw, sh, 0, 0, sw, sh);
      ni.getContext('2d').drawImage(ink, sx, sy, sw, sh, 0, 0, sw, sh);
      nm.getContext('2d').drawImage(mask, sx, sy, sw, sh, 0, 0, sw, sh);
      const oldMin = Math.min(W, H);
      for (const o of objects) {
        const pxOld = o.size * oldMin;
        o.x = (o.x * W - sx) / sw; o.y = (o.y * H - sy) / sh;
        o.size = pxOld / Math.min(sw, sh);
      }
      base = nb; ink = ni; mask = nm; W = sw; H = sh;
      bctx = base.getContext('2d', { willReadFrequently: true });
      ictx = ink.getContext('2d', { willReadFrequently: true });
      mctx = mask.getContext('2d', { willReadFrequently: true });
      resetBuffers(W, H);
      crop = { x1: 0, y1: 0, x2: 1, y2: 1 }; baseChanged = true;
      fbaseDirty = true;
      return true;
    }
    function rotate90(dir) {
      pushHistory(); bakeAngle();
      const oldW = W, oldH = H;
      const nb = peC(oldH, oldW), ni = peC(oldH, oldW), nm = peC(oldH, oldW);
      for (const [srcC, dst] of [[base, nb], [ink, ni], [mask, nm]]) {
        const x = dst.getContext('2d');
        if (dir > 0) { x.translate(oldH, 0); x.rotate(Math.PI / 2); }
        else { x.translate(0, oldW); x.rotate(-Math.PI / 2); }
        x.drawImage(srcC, 0, 0); x.setTransform(1, 0, 0, 1, 0, 0);
      }
      if (dir > 0) for (const o of objects) { const nx = 1 - o.y, ny = o.x; o.x = nx; o.y = ny; o.rot = ((o.rot || 0) + 90) % 360; }
      else for (const o of objects) { const nx = o.y, ny = 1 - o.x; o.x = nx; o.y = ny; o.rot = ((o.rot || 0) - 90) % 360; }
      base = nb; ink = ni; mask = nm; W = oldH; H = oldW;
      bctx = base.getContext('2d', { willReadFrequently: true });
      ictx = ink.getContext('2d', { willReadFrequently: true });
      mctx = mask.getContext('2d', { willReadFrequently: true });
      crop = { x1: 0, y1: 0, x2: 1, y2: 1 }; baseChanged = true; gridOn = false;
      resetBuffers(W, H); scheduleProcess(true); renderNow(); peVibrate(8);
    }
    function flipAxis(horizontal) {
      pushHistory(); bakeAngle();
      const nb = peC(W, H), ni = peC(W, H), nm = peC(W, H);
      for (const [srcC, dst] of [[base, nb], [ink, ni], [mask, nm]]) {
        const x = dst.getContext('2d');
        x.setTransform(1, 0, 0, 1, 0, 0);
        if (horizontal) { x.translate(W, 0); x.scale(-1, 1); }
        else { x.translate(0, H); x.scale(1, -1); }
        x.drawImage(srcC, 0, 0); x.setTransform(1, 0, 0, 1, 0, 0);
      }
      if (horizontal) for (const o of objects) { o.x = 1 - o.x; o.rot = -(o.rot || 0); }
      else for (const o of objects) { o.y = 1 - o.y; o.rot = -(o.rot || 0); }
      base = nb; ink = ni; mask = nm;
      bctx = base.getContext('2d', { willReadFrequently: true });
      ictx = ink.getContext('2d', { willReadFrequently: true });
      mctx = mask.getContext('2d', { willReadFrequently: true });
      const x1 = crop.x1; crop.x1 = 1 - crop.x2; crop.x2 = 1 - x1;
      if (!horizontal) { const y1 = crop.y1; crop.y1 = 1 - crop.y2; crop.y2 = 1 - y1; }
      baseChanged = true; resetBuffers(W, H); scheduleProcess(true); renderNow(); peVibrate(8);
    }

    /* ---------- ratios & angle input ---------- */
    const ratiosEl = m.querySelector('#pe-ratios');
    function syncRatioButtons() {
      ratiosEl.querySelectorAll('.pe-ratio').forEach((b) => b.classList.toggle('active', b.dataset.k === activeRatioKey));
    }
    function setCropRatio(r) {
      activeRatioKey = r.k;
      ratioValue = r.r === -1 ? origRatio : r.r;
      if (r.k !== 'free' && r.r > 0) {
        const cur = { ...crop }, cx = (cur.x1 + cur.x2) / 2, cy = (cur.y1 + cur.y2) / 2;
        const { w, h } = rsize();
        const rw = (cur.x2 - cur.x1) * w, rh = (cur.y2 - cur.y1) * h;
        let nw = cur.x2 - cur.x1, nh = cur.y2 - cur.y1;
        if (rw / rh > ratioValue) nw = (rh * ratioValue) / w; else nh = (rw / ratioValue) / h;
        nw = Math.min(nw, 1); nh = Math.min(nh, 1);
        const x1 = Math.max(0, Math.min(1 - nw, cx - nw / 2)), y1 = Math.max(0, Math.min(1 - nh, cy - nh / 2));
        crop = { x1, y1, x2: x1 + nw, y2: y1 + nh };
      }
      syncRatioButtons(); render();
    }
    PE_RATIOS.forEach((r) => {
      const b = ratiosEl.querySelector('.pe-ratio[data-k="' + r.k + '"]');
      if (b) b.onclick = () => { pushHistory(); setCropRatio(r); peVibrate(9); };
    });
    syncRatioButtons();
    angleIn.addEventListener('pointerdown', () => { pushHistory(); });
    angleIn.addEventListener('input', () => {
      angle = Number(angleIn.value) || 0;
      angleVal.textContent = peFa(Math.round(angle * 10) / 10) + '°';
      if (activeRatioKey === 'free' && Math.abs(angle) > .05) crop = inscribedCrop();
      gridOn = Math.abs(angle) > .05;
      render();
    });
    angleIn.addEventListener('change', () => { bakeAngle(); scheduleProcess(true); renderNow(); });

    /* ---------- filter thumbnails & controls ---------- */
    const filtersEl = m.querySelector('#pe-filters');
    (function buildFilterThumbs() {
      const side = 112, tw = Math.min(side, W), th = Math.max(1, Math.round(tw * H / W));
      const tw2 = Math.min(tw, 72), th2 = Math.max(1, Math.round(tw2 * H / W));
      const tmp = peC(tw2, th2), tx = tmp.getContext('2d', { willReadFrequently: true });
      tx.drawImage(base, 0, 0, tw2, th2);
      const baseData = tx.getImageData(0, 0, tw2, th2);
      for (const f of PE_FILTERS) {
        const c = peC(tw2, th2), cx = c.getContext('2d');
        const img = new ImageData(new Uint8ClampedArray(baseData.data), tw2, th2);
        peApplyParamsData(img.data, peCombinedParams(f.id, 1, { brightness: 0, contrast: 0, saturation: 0, warmth: 0 }));
        cx.putImageData(img, 0, 0);
        let dataUrl = '';
        try { dataUrl = c.toDataURL('image/jpeg', 0.78); } catch (e) {}
        const b = document.createElement('button'); b.type = 'button'; b.className = 'pe-filter' + (f.id === 'none' ? ' active' : ''); b.dataset.f = f.id;
        b.innerHTML = '<img alt="" src="' + dataUrl + '"><span>' + f.label + '</span>';
        b.onclick = () => {
          pushHistory();
          filterId = f.id;
          if (f.id === 'none') filterIntensity = 0.75;
          syncFilterButtons();
          scheduleProcess(false);
          peVibrate(8);
        };
        filtersEl.appendChild(b);
      }
    })();
    function syncFilterButtons() {
      filtersEl.querySelectorAll('.pe-filter').forEach((b) => b.classList.toggle('active', b.dataset.f === filterId));
    }
    const filtIntIn = m.querySelector('#pe-filter-intensity'), filtIntVal = m.querySelector('#pe-filter-intensity-val');
    let filtIntStart = null;
    filtIntIn.addEventListener('pointerdown', () => { filtIntStart = filterIntensity; });
    filtIntIn.addEventListener('input', () => {
      if (filtIntStart === null) { pushHistory(); filtIntStart = filterIntensity; }
      filterIntensity = peClamp(Number(filtIntIn.value) / 100, 0, 1);
      filtIntVal.textContent = peFa(Math.round(filterIntensity * 100)) + '٪';
      scheduleProcess(false);
    });
    filtIntIn.addEventListener('change', () => { filtIntStart = null; });
    filtIntVal.textContent = peFa(Math.round(filterIntensity * 100)) + '٪';

    /* ---------- adjustments ---------- */
    const adjInputs = [...m.querySelectorAll('[data-adj]')];
    adjInputs.forEach((inp) => {
      let startVal = null;
      inp.addEventListener('pointerdown', () => { startVal = inp.dataset.adj; pushHistory(); });
      inp.addEventListener('input', () => {
        if (startVal === null) { pushHistory(); startVal = inp.dataset.adj; }
        const k = inp.dataset.adj; adj[k] = peClamp(Number(inp.value) || 0, -100, 100);
        const out = m.querySelector('[data-out="' + k + '"]'); if (out) out.textContent = peFa(adj[k]);
        scheduleProcess(false);
      });
      inp.addEventListener('change', () => { startVal = null; });
    });

    /* ---------- pen & blur tools ---------- */
    const toolsEl = m.querySelector('#pe-tools');
    toolsEl.querySelectorAll('.pe-tool').forEach((b) => {
      b.onclick = () => { penTool = b.dataset.tool; toolsEl.querySelectorAll('.pe-tool').forEach((x) => x.classList.toggle('active', x === b)); peVibrate(6); };
    });
    const colorsEl = m.querySelector('#pe-colors');
    colorsEl.querySelectorAll('.pe-color').forEach((b) => {
      b.onclick = () => { penColor = b.dataset.c; colorsEl.querySelectorAll('.pe-color').forEach((x) => x.classList.toggle('active', x === b)); peVibrate(6); };
    });
    const sizeIn = m.querySelector('#pe-size'), sizeVal = m.querySelector('#pe-size-val');
    const setSize = () => { penSize = peClamp(Number(sizeIn.value) || 6, 6, 140); sizeVal.textContent = peFa(penSize) + 'px'; };
    sizeIn.addEventListener('input', setSize); setSize();
    const blurIn = m.querySelector('#pe-blur-size'), blurVal = m.querySelector('#pe-blur-size-val');
    const setBlurSize = () => { blurSize = peClamp(Number(blurIn.value) || 10, 10, 220); blurVal.textContent = peFa(blurSize) + 'px'; };
    blurIn.addEventListener('input', setBlurSize); setBlurSize();

    function strokePen(x0, y0, x1, y1) {
      const t = PE_TOOLS.find((x) => x.id === penTool) || PE_TOOLS[0];
      ictx.globalCompositeOperation = t.composite; ictx.globalAlpha = t.alpha;
      ictx.strokeStyle = penColor; ictx.lineCap = 'round'; ictx.lineJoin = 'round'; ictx.lineWidth = penSize * t.w;
      ictx.beginPath(); ictx.moveTo(x0, y0); ictx.lineTo(x1, y1); ictx.stroke();
      if (t.id === 'neon') { ictx.shadowColor = penColor; ictx.shadowBlur = penSize * 2; ictx.stroke(); ictx.shadowBlur = 0; }
      ictx.globalAlpha = 1; ictx.globalCompositeOperation = 'source-over';
    }
    function strokeBlur(x0, y0, x1, y1) {
      mctx.globalCompositeOperation = 'source-over';
      mctx.strokeStyle = '#ffffff'; mctx.lineCap = 'round'; mctx.lineJoin = 'round'; mctx.lineWidth = blurSize;
      mctx.beginPath(); mctx.moveTo(x0, y0); mctx.lineTo(x1, y1); mctx.stroke();
      mctx.beginPath(); mctx.arc(x1, y1, blurSize / 2, 0, Math.PI * 2); mctx.fillStyle = '#ffffff'; mctx.fill();
    }
    function toLocal(e) {
      const r = cv.getBoundingClientRect();
      const p = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
      const { w, h } = rsize();
      return { x: Math.max(0, Math.min(w, (p.clientX - r.left) * (w / r.width))), y: Math.max(0, Math.min(h, (p.clientY - r.top) * (h / r.height))) };
    }

    /* ---------- text & sticker objects ---------- */
    const textInput = m.querySelector('#pe-text-input');
    const textSizeIn = m.querySelector('#pe-text-size'), textRotIn = m.querySelector('#pe-text-rot'), textRotVal = m.querySelector('#pe-text-rot-val');
    const stickerSizeIn = m.querySelector('#pe-sticker-size'), stickerRotIn = m.querySelector('#pe-sticker-rot'), stickerRotVal = m.querySelector('#pe-sticker-rot-val');
    const fontsEl = m.querySelector('#pe-fonts'), tcolorsEl = m.querySelector('#pe-tcolors'), emojisEl = m.querySelector('#pe-emojis');
    let textFont = textDefaults.font, textColor = textDefaults.color;

    function syncObjectControls() {
      const o = selectedObj;
      const sizeValNum = o ? o.size : (mode === 'sticker' ? stickerDefaults.size : textDefaults.size);
      const rotValNum = o ? (o.rot || 0) : (mode === 'sticker' ? stickerDefaults.rot : textDefaults.rot);
      if (mode === 'sticker') {
        stickerSizeIn.value = String(Math.round(sizeValNum * 100));
        stickerRotIn.value = String(Math.round(rotValNum));
        stickerRotVal.textContent = peFa(Math.round(rotValNum)) + '°';
      } else {
        textSizeIn.value = String(Math.round(sizeValNum * 100));
        textRotIn.value = String(Math.round(rotValNum));
        textRotVal.textContent = peFa(Math.round(rotValNum)) + '°';
      }
      if (o && o.type === 'text') {
        if (document.activeElement !== textInput) textInput.value = o.text;
        textFont = o.font; textColor = o.color;
        fontsEl.querySelectorAll('.pe-font').forEach((b) => b.classList.toggle('active', b.dataset.f === textFont));
        tcolorsEl.querySelectorAll('.pe-tcolor').forEach((b) => b.classList.toggle('active', b.dataset.c === textColor));
      }
    }
    function selectObject(o) {
      selectedObj = o || null;
      syncObjectControls();
      render();
    }
    function addTextObject(txt) {
      const t = String(txt || '').trim();
      if (!t) { textInput.focus(); return; }
      pushHistory();
      const o = { id: ++objSeq, type: 'text', text: t, x: 0.5, y: 0.34, rot: textDefaults.rot, size: textDefaults.size, color: textColor, font: textFont };
      objects.push(o); selectedObj = o;
      textInput.value = '';
      syncObjectControls(); renderNow();
    }
    function addEmojiObject(emoji) {
      pushHistory();
      const o = { id: ++objSeq, type: 'emoji', text: emoji, x: 0.5, y: 0.42, rot: stickerDefaults.rot, size: stickerDefaults.size };
      objects.push(o); selectedObj = o;
      syncObjectControls(); renderNow();
    }
    function deleteSelectedObject() {
      if (!selectedObj) return;
      pushHistory();
      objects = objects.filter((o) => o !== selectedObj);
      selectedObj = null; syncObjectControls(); renderNow();
    }
    m.querySelector('#pe-text-add').onclick = () => addTextObject(textInput.value);
    m.querySelector('#pe-obj-del').onclick = deleteSelectedObject;
    textInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (selectedObj && selectedObj.type === 'text') { pushHistory(); selectedObj.text = textInput.value.trim() || selectedObj.text; renderNow(); } else addTextObject(textInput.value); } e.stopPropagation(); });
    textInput.addEventListener('input', () => {
      if (selectedObj && selectedObj.type === 'text') { selectedObj.text = textInput.value; render(); }
    });
    fontsEl.querySelectorAll('.pe-font').forEach((b) => {
      b.onclick = () => {
        textFont = b.dataset.f; textDefaults.font = textFont;
        if (selectedObj && selectedObj.type === 'text') { pushHistory(); selectedObj.font = textFont; renderNow(); }
        fontsEl.querySelectorAll('.pe-font').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
    tcolorsEl.querySelectorAll('.pe-tcolor').forEach((b) => {
      b.onclick = () => {
        textColor = b.dataset.c; textDefaults.color = textColor;
        if (selectedObj && selectedObj.type === 'text') { pushHistory(); selectedObj.color = textColor; renderNow(); }
        tcolorsEl.querySelectorAll('.pe-tcolor').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
    textSizeIn.addEventListener('pointerdown', () => { pushHistory(); });
    textSizeIn.addEventListener('input', () => {
      const v = peClamp(Number(textSizeIn.value) / 100, 0.04, 0.24);
      textDefaults.size = v;
      if (selectedObj) { selectedObj.size = v; render(); }
    });
    function bindRot(inp, out, defaults) {
      inp.addEventListener('pointerdown', () => { pushHistory(); });
      inp.addEventListener('input', () => {
        const v = peClamp(Number(inp.value) || 0, -180, 180);
        defaults.rot = v;
        if (out) out.textContent = peFa(Math.round(v)) + '°';
        if (selectedObj) { selectedObj.rot = v; render(); }
      });
    }
    bindRot(textRotIn, textRotVal, textDefaults);
    bindRot(stickerRotIn, stickerRotVal, stickerDefaults);
    stickerSizeIn.addEventListener('pointerdown', () => { pushHistory(); });
    stickerSizeIn.addEventListener('input', () => {
      const v = peClamp(Number(stickerSizeIn.value) / 100, 0.06, 0.42);
      stickerDefaults.size = v;
      if (selectedObj) { selectedObj.size = v; render(); }
    });
    emojisEl.querySelectorAll('.pe-emoji').forEach((b) => {
      b.onclick = () => { addEmojiObject(b.dataset.e); peVibrate(8); };
    });

    function hitObject(x, y) {
      for (let i = objects.length - 1; i >= 0; i--) {
        const o = objects[i], box = objBox(o);
        const dx = x - o.x * W, dy = y - o.y * H;
        const r = -(o.rot || 0) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
        const lx = dx * c - dy * s, ly = dx * s + dy * c;
        if (Math.abs(lx) <= box.w / 2 + 10 && Math.abs(ly) <= box.h / 2 + 10) return o;
      }
      return null;
    }

    /* ---------- pointer interactions ---------- */
    let drawing = false, lx = 0, ly = 0;
    let objDrag = null;                 // {o, ox, oy, moved}
    const activePts = new Map();        // pointerId -> {x,y} for two-finger rotate
    let pinch = null;                   // {a0, r0}

    function startTwoFinger() {
      if (activePts.size < 2) return;
      const pts = [...activePts.values()].slice(0, 2);
      if (!selectedObj) {
        /* First finger may have landed outside the object and cleared the
           selection; recover by hit-testing the pinch midpoint, then the
           topmost object, so two-finger rotate always has a target. */
        const mid = { clientX: (pts[0].x + pts[1].x) / 2, clientY: (pts[0].y + pts[1].y) / 2 };
        const p = toLocal(mid);
        const picked = hitObject(p.x, p.y) || objects[objects.length - 1] || null;
        if (!picked) return;
        selectObject(picked);
      }
      pinch = { a0: Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x), r0: selectedObj.rot || 0 };
      objDrag = null;
    }
    function updateTwoFinger() {
      if (!pinch || activePts.size < 2 || !selectedObj) return;
      const pts = [...activePts.values()].slice(0, 2);
      const a = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
      let deg = (a - pinch.a0) * 180 / Math.PI;
      selectedObj.rot = Math.round(pinch.r0 + deg);
      syncObjectControls(); render();
    }

    cv.addEventListener('pointerdown', (e) => {
      if (comparing) return;
      if (mode === 'crop') return; // handled below
      if (mode === 'pen' || mode === 'blur') {
        if (!e.isPrimary) return;
        e.preventDefault(); pushHistory(); drawing = true;
        const p = toLocal(e); lx = p.x; ly = p.y;
        if (mode === 'pen') strokePen(lx, ly, lx + .01, ly); else strokeBlur(lx, ly, lx + .01, ly);
        render(); return;
      }
      if (mode === 'text' || mode === 'sticker') {
        e.preventDefault();
        activePts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try { cv.setPointerCapture(e.pointerId); } catch (err) {}
        if (activePts.size === 2) { pushHistory(); startTwoFinger(); return; }
        if (activePts.size > 2) return;
        const p = toLocal(e), o = hitObject(p.x, p.y);
        if (o) {
          selectObject(o); objDrag = { o: o, ox: p.x - o.x * W, oy: p.y - o.y * H, moved: false, snap: null };
        } else if (mode === 'sticker' && e.pointerType !== 'mouse') {
          /* tap empty area adds the selected emoji at tap position */
          const cur = emojisEl.querySelector('.pe-emoji.act') ? emojisEl.querySelector('.pe-emoji.act').dataset.e : PE_EMOJIS[0];
          pushHistory();
          const no = { id: ++objSeq, type: 'emoji', text: cur, x: p.x / W, y: p.y / H, rot: stickerDefaults.rot, size: stickerDefaults.size };
          objects.push(no); selectedObj = no; objDrag = { o: no, ox: 0, oy: 0, moved: true }; syncObjectControls(); renderNow();
        } else { selectObject(null); }
        return;
      }
    });
    cv.addEventListener('pointermove', (e) => {
      if (activePts.has(e.pointerId)) {
        activePts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch) { e.preventDefault(); updateTwoFinger(); return; }
      }
      if (mode === 'pen' || mode === 'blur') {
        if (!drawing) return;
        e.preventDefault();
        const p = toLocal(e);
        if (mode === 'pen') strokePen(lx, ly, p.x, p.y); else strokeBlur(lx, ly, p.x, p.y);
        lx = p.x; ly = p.y; render(); return;
      }
      if (objDrag) {
        if (activePts.size > 1) return;
        e.preventDefault();
        const p = toLocal(e);
        const nx = peClamp((p.x - objDrag.ox) / W, 0.02, 0.98), ny = peClamp((p.y - objDrag.oy) / H, 0.02, 0.98);
        if (!objDrag.moved && (Math.abs(nx - objDrag.o.x) > 0.004 || Math.abs(ny - objDrag.o.y) > 0.004)) { pushHistory(); objDrag.moved = true; }
        objDrag.o.x = nx; objDrag.o.y = ny; render();
      }
    });
    function endPointer(e) {
      if (activePts.has(e.pointerId)) {
        activePts.delete(e.pointerId);
        if (activePts.size < 2) pinch = null;
      }
      if (drawing) { drawing = false; renderNow(); }
      if (objDrag) { if (objDrag.moved) renderNow(); objDrag = null; }
    }
    cv.addEventListener('pointerup', endPointer);
    cv.addEventListener('pointercancel', endPointer);

    /* ---------- crop pointer handles (from V2) ---------- */
    let drag = null;
    function normRect(a, b) {
      let x1 = Math.min(a.x, b.x), y1 = Math.min(a.y, b.y), x2 = Math.max(a.x, b.x), y2 = Math.max(a.y, b.y);
      const { w, h } = rsize(), MIN = .06;
      if ((x2 - x1) / w < MIN) { x1 = Math.max(0, x1 - w * MIN / 2); x2 = Math.min(w, x1 + w * MIN); }
      if ((y2 - y1) / h < MIN) { y1 = Math.max(0, y1 - h * MIN / 2); y2 = Math.min(h, y1 + h * MIN); }
      return { x1: x1 / w, y1: y1 / h, x2: x2 / w, y2: y2 / h };
    }
    function applyRect(r) { crop = r; gridOn = true; render(); }
    function pickHandle(rx, ry) {
      const r = crop, T = .055;
      if (Math.abs(rx - r.x1) < T && Math.abs(ry - r.y1) < T) return 'nw';
      if (Math.abs(rx - r.x2) < T && Math.abs(ry - r.y1) < T) return 'ne';
      if (Math.abs(rx - r.x1) < T && Math.abs(ry - r.y2) < T) return 'sw';
      if (Math.abs(rx - r.x2) < T && Math.abs(ry - r.y2) < T) return 'se';
      if (Math.abs(rx - r.x1) < T && ry > r.y1 && ry < r.y2) return 'w';
      if (Math.abs(rx - r.x2) < T && ry > r.y1 && ry < r.y2) return 'e';
      if (Math.abs(ry - r.y1) < T && rx > r.x1 && rx < r.x2) return 'n';
      if (Math.abs(ry - r.y2) < T && rx > r.x1 && rx < r.x2) return 's';
      if (rx > r.x1 && rx < r.x2 && ry > r.y1 && ry < r.y2) return 'move';
      return null;
    }
    cropEl.addEventListener('pointerdown', (e) => {
      if (mode !== 'crop' || !e.isPrimary) return;
      const h = e.target.dataset && e.target.dataset.h;
      if (!h) return;
      e.preventDefault(); e.stopPropagation(); pushHistory();
      drag = { type: h, r: { ...crop } }; gridOn = true;
      try { e.target.setPointerCapture(e.pointerId); } catch (err) {}
    });
    cv.addEventListener('pointerdown', (e) => {
      if (mode !== 'crop' || !e.isPrimary || comparing) return;
      e.preventDefault(); pushHistory();
      const p = toLocal(e), { w, h } = rsize();
      const rx = p.x / w, ry = p.y / h, r = { ...crop };
      const handle = pickHandle(rx, ry);
      gridOn = true;
      if (handle === 'move') drag = { type: 'move', r, ox: rx - r.x1, oy: ry - r.y1 };
      else if (handle) drag = { type: handle, r };
      else { drag = { type: 'new', from: p }; applyRect(normRect(p, p)); }
    });
    function clampRect(r) {
      return { x1: peClamp(r.x1, 0, 1), y1: peClamp(r.y1, 0, 1), x2: peClamp(r.x2, 0, 1), y2: peClamp(r.y2, 0, 1) };
    }
    function cropMove(e) {
      if (!drag || mode !== 'crop') return;
      e.preventDefault();
      const p = toLocal(e), { w, h } = rsize(), r = drag.r;
      if (drag.type === 'new') { const nr = normRect(drag.from, p); applyRectWithRatio(nr); return; }
      const rx = p.x / w, ry = p.y / h;
      if (drag.type === 'move') {
        const cw = r.x2 - r.x1, ch = r.y2 - r.y1;
        const nx = Math.max(0, Math.min(1 - cw, rx - drag.ox)), ny = Math.max(0, Math.min(1 - ch, ry - drag.oy));
        applyRect({ x1: nx, y1: ny, x2: nx + cw, y2: ny + ch }); return;
      }
      const nr = { x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2 }, MIN = .06;
      if (drag.type.includes('n')) nr.y1 = Math.min(ry, r.y2 - MIN);
      if (drag.type.includes('s')) nr.y2 = Math.max(ry, r.y1 + MIN);
      if (drag.type.includes('w')) nr.x1 = Math.min(rx, r.x2 - MIN);
      if (drag.type.includes('e')) nr.x2 = Math.max(rx, r.x1 + MIN);
      applyRectWithRatio(clampRect(nr));
    }
    function applyRectWithRatio(nr) {
      /* keep the locked aspect ratio while dragging corners/edges */
      if (activeRatioKey !== 'free' && ratioValue > 0 && drag && drag.type.length === 2) {
        const { w, h } = rsize();
        const cw = (nr.x2 - nr.x1) * w, ch = (nr.y2 - nr.y1) * h;
        const targetR = ratioValue;
        // adjust height or width around the opposite anchor
        if (cw / Math.max(1, ch) > targetR) {
          const nch = cw / targetR / h;
          if (drag.type.includes('n')) nr.y1 = nr.y2 - nch; else nr.y2 = nr.y1 + nch;
        } else {
          const ncw = ch * targetR / w;
          if (drag.type.includes('w')) nr.x1 = nr.x2 - ncw; else nr.x2 = nr.x1 + ncw;
        }
        nr = clampRect(nr);
      }
      applyRect(nr);
    }
    function cropUp() { if (drag) { drag = null; gridOn = Math.abs(angle) > .05; renderNow(); } }
    window.addEventListener('pointermove', cropMove);
    window.addEventListener('pointerup', cropUp);
    try { const ro = new ResizeObserver(() => render()); ro.observe(stage); m._ro = ro; } catch (e) {}

    /* ---------- compare (hold / Space) ---------- */
    let holdTimer = 0, holdStart = null, spaceDown = false;
    function setCompare(on) { comparing = on; compareLabel.hidden = !on; render(); }
    compareBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); setCompare(true); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => compareBtn.addEventListener(t, (e) => { e.stopPropagation(); setCompare(false); }));
    cv.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary) return;
      holdStart = { x: e.clientX, y: e.clientY };
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => { if (holdStart) setCompare(true); }, 380);
    });
    function onHoldMove(e) { if (holdStart && (Math.abs(e.clientX - holdStart.x) > 10 || Math.abs(e.clientY - holdStart.y) > 10)) { clearTimeout(holdTimer); holdStart = null; } }
    function onHoldUp() { clearTimeout(holdTimer); holdStart = null; if (comparing && !spaceDown) setCompare(false); }
    window.addEventListener('pointermove', onHoldMove);
    window.addEventListener('pointerup', onHoldUp);

    /* ---------- tool switching / panels ---------- */
    function setTool(nm, fromRestore) {
      if (!PE_MAIN_TOOLS.some((t) => t.id === nm)) nm = 'filter';
      if (nm !== 'crop' && mode === 'crop') {
        if (!fromRestore) { pushHistory(); }
        bakeAngle();
        const partial = crop.x1 > .001 || crop.y1 > .001 || crop.x2 < .999 || crop.y2 < .999;
        if (partial) bakeCrop();
        scheduleProcess(true);
      } else if (nm === 'crop' && mode !== 'crop' && mode !== 'pen' && mode !== 'blur' && mode !== 'text' && mode !== 'sticker') {
        /* leaving non-crop after edits: nothing to bake */
      }
      mode = nm;
      if (selectedObj && ((nm === 'text' && selectedObj.type !== 'text') || (nm === 'sticker' && selectedObj.type !== 'emoji') || (nm !== 'text' && nm !== 'sticker'))) selectedObj = null;
      mainToolBtns.forEach((b) => { const on = b.dataset.tool === nm; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
      panelEls.forEach((p) => { p.hidden = p.dataset.panel !== nm; });
      cropEl.classList.toggle('on', nm === 'crop');
      gridOn = nm === 'crop' && Math.abs(angle) > .05;
      if (!fromRestore) closeExportSheet();
      if (nm === 'crop') { syncRatioButtons(); }
      if (nm === 'text' || nm === 'sticker') syncObjectControls();
      if (nm === 'upscale') syncUpscalePanel();
      render();
    }
    mainToolBtns.forEach((b) => { b.onclick = () => { setTool(b.dataset.tool); peVibrate(5); }; });

    function syncControlsFromState() {
      syncRatioButtons(); syncFilterButtons();
      filtIntIn.value = String(Math.round(filterIntensity * 100));
      filtIntVal.textContent = peFa(Math.round(filterIntensity * 100)) + '٪';
      adjInputs.forEach((inp) => { const k = inp.dataset.adj; inp.value = String(adj[k] || 0); const out = m.querySelector('[data-out="' + k + '"]'); if (out) out.textContent = peFa(adj[k] || 0); });
      mainToolBtns.forEach((b) => { const on = b.dataset.tool === mode; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
      panelEls.forEach((p) => { p.hidden = p.dataset.panel !== mode; });
      cropEl.classList.toggle('on', mode === 'crop');
      syncObjectControls(); syncUpscalePanel();
    }

    /* ---------- upscale (reuse VXUpscaler) ---------- */
    const upBtn = m.querySelector('#pe-upscale-btn'), upHint = m.querySelector('#pe-upscale-hint');
    function upscalePlan() {
      if (!window.VXUpscaler || typeof window.VXUpscaler.planUpscale !== 'function') return { ok: false, reason: 'افزایش کیفیت در این مرورگر پشتیبانی نمی‌شود.' };
      const dev = window.VXUpscaler.detectDevice();
      const dims = currentOutDims('orig');
      return window.VXUpscaler.planUpscale(dims.w, dims.h, 2, dev);
    }
    function syncUpscalePanel() {
      const plan = upscalePlan();
      if (upscaleScale > 1) {
        upBtn.textContent = 'افزایش کیفیت ۲× فعال است (برای لغو بزنید)';
        upBtn.classList.add('active');
        upHint.textContent = 'خروجی نهایی ' + peFa(plan.outW || '') + '×' + peFa(plan.outH || '') + ' روی دستگاه';
        upChip.hidden = false; upChip.textContent = 'افزایش کیفیت ۲× هنگام خروجی';
      } else {
        upBtn.textContent = 'فعال‌سازی افزایش کیفیت ۲×';
        upBtn.classList.remove('active');
        upHint.textContent = plan.ok ? ('خروجی ' + peFa(plan.outW) + '×' + peFa(plan.outH) + ' — روی دستگاه') : (plan.reason || '');
        upBtn.disabled = !plan.ok;
        upChip.hidden = true;
      }
      invalidateExport();
    }
    upBtn.onclick = () => {
      if (upscaleScale > 1) { upscaleScale = 0; syncUpscalePanel(); toast('افزایش کیفیت لغو شد'); return; }
      const plan = upscalePlan();
      if (!plan.ok) { toast(plan.reason || 'امکان افزایش کیفیت نیست', 'error'); return; }
      pushHistory(); upscaleScale = 2; syncUpscalePanel(); peVibrate(8);
      toast('هنگام خروجی ۲× افزایش کیفیت اعمال می‌شود');
    };

    /* ---------- export sheet ---------- */
    const sheet = m.querySelector('#pe-sheet'), sheetScrim = m.querySelector('#pe-sheet-scrim');
    const sheetClose = m.querySelector('#pe-sheet-close');
    const qualEl = m.querySelector('#pe-qualities');
    const asFileCb = m.querySelector('#pe-asfile');
    const exportSend = m.querySelector('#pe-export-send');
    const progEl = m.querySelector('#pe-prog'), progTitle = m.querySelector('#pe-prog-title'), progFill = m.querySelector('#pe-prog-fill'), progPct = m.querySelector('#pe-prog-pct'), progCancel = m.querySelector('#pe-prog-cancel');
    let upscaleJob = null;

    function croppedDims() {
      const w = Math.max(1, Math.round((crop.x2 - crop.x1) * W)), h = Math.max(1, Math.round((crop.y2 - crop.y1) * H));
      return { w: w, h: h };
    }
    function currentOutDims(qid) {
      const q = PE_QUALITIES.find((x) => x.id === qid) || PE_QUALITIES[0];
      const cd = croppedDims();
      const long = Math.max(cd.w, cd.h);
      const s = long > q.maxSide ? q.maxSide / long : 1;
      return { w: Math.max(1, Math.round(cd.w * s)), h: Math.max(1, Math.round(cd.h * s)), scale: s, q: q };
    }
    function renderOutputCanvas(qid) {
      const d = currentOutDims(qid);
      const sx = Math.round(crop.x1 * W), sy = Math.round(crop.y1 * H);
      const sw = Math.max(1, Math.round((crop.x2 - crop.x1) * W)), sh = Math.max(1, Math.round((crop.y2 - crop.y1) * H));
      const out = peC(d.w, d.h), ox = out.getContext('2d');
      ox.imageSmoothingEnabled = true; ox.imageSmoothingQuality = 'high';
      /* bc is already filtered + transformed; compare overlay excluded */
      const tmp = peC(sw, sh), tx = tmp.getContext('2d');
      tx.drawImage(bc, sx, sy, sw, sh, 0, 0, sw, sh);
      ox.drawImage(tmp, 0, 0, sw, sh, 0, 0, d.w, d.h);
      return { canvas: out, dims: d };
    }
    function encodeCanvas(canvas, q) {
      return new Promise((resolve) => {
        const type = (hasAlphaSrc && !sendAsFile) ? 'image/png' : 'image/jpeg';
        try { canvas.toBlob((b) => resolve(b), type, type === 'image/png' ? undefined : q); }
        catch (e) { resolve(null); }
      });
    }
    function qualityDesc(qid) {
      const d = currentOutDims(qid);
      const q = PE_QUALITIES.find((x) => x.id === qid);
      const capTxt = qid === 'auto' ? 'حداکثر ۱۶۰۰px' : qid === 'hd' ? 'حداکثر ۲۰۴۸px' : 'اندازه کامل';
      return capTxt + ' · ' + peFa(d.w) + '×' + peFa(d.h) + (hasAlphaSrc ? ' · PNG' : ' · کیفیت ' + peFa(Math.round(q.q * 100)) + '٪');
    }
    function syncQualityButtons() {
      qualEl.querySelectorAll('.pe-quality').forEach((b) => b.classList.toggle('active', b.dataset.q === exportQuality));
    }
    function invalidateExport() {
      for (const k of Object.keys(exportCache)) delete exportCache[k];
      if (typeof sheet !== 'undefined' && sheet && !sheet.hidden) scheduleEstimates();
    }
    let estToken = 0;
    function scheduleEstimates() {
      const tok = ++estToken;
      PE_QUALITIES.forEach((q) => {
        const d = currentOutDims(q.id);
        const descEl = m.querySelector('[data-qdesc="' + q.id + '"]'); if (descEl) descEl.textContent = qualityDesc(q.id);
        if (exportCache[q.id] != null) { const el = m.querySelector('[data-qsize="' + q.id + '"]'); if (el) el.textContent = peBytes(exportCache[q.id]); }
        else { const el = m.querySelector('[data-qsize="' + q.id + '"]'); if (el) el.textContent = 'در حال محاسبه…'; }
      });
      (async () => {
        for (const q of PE_QUALITIES) {
          if (tok !== estToken || destroyed || sheet.hidden) return;
          if (exportCache[q.id] != null) continue;
          const { canvas } = renderOutputCanvas(q.id);
          const blob = await encodeCanvas(canvas, q.q);
          if (tok !== estToken || destroyed) return;
          if (blob) {
            exportCache[q.id] = blob.size;
            const el = m.querySelector('[data-qsize="' + q.id + '"]'); if (el) el.textContent = peBytes(blob.size);
          } else {
            const el = m.querySelector('[data-qsize="' + q.id + '"]'); if (el) el.textContent = '—';
          }
          await new Promise((r) => setTimeout(r, 16));
        }
        if (tok === estToken && !destroyed && sheet && !sheet.hidden) await updateSendEstimate();
      })();
    }
    async function updateSendEstimate() {
      /* keep the send button informative but stable */
      exportSend.textContent = sendAsFile ? 'ارسال به‌صورت فایل' : 'ارسال عکس';
    }
    function openExportSheet() {
      if (mode === 'crop') {
        pushHistory();
        setTool('filter', true);
      } else if (Math.abs(angle) > .001) {
        pushHistory(); bakeAngle();
      }
      /* Guarantee the composed pixels reflect the latest filter/adjust state
         before sizes are measured or the final blob is encoded. */
      scheduleProcess(true);
      for (const k of Object.keys(exportCache)) delete exportCache[k];
      syncQualityButtons();
      sheet.hidden = false; sheetScrim.hidden = false;
      m.classList.add('pe-sheet-open');
      asFileCb.checked = sendAsFile;
      scheduleEstimates();
      setTimeout(() => { try { exportSend.focus(); } catch (e) {} }, 40);
    }
    function closeExportSheet() {
      if (!sheet || sheet.hidden) return;
      estToken++;
      sheet.hidden = true; sheetScrim.hidden = true;
      m.classList.remove('pe-sheet-open');
    }
    sheetClose.onclick = closeExportSheet;
    sheetScrim.onclick = closeExportSheet;
    qualEl.querySelectorAll('.pe-quality').forEach((b) => {
      b.onclick = () => { exportQuality = b.dataset.q; syncQualityButtons(); updateSendEstimate(); };
    });
    asFileCb.addEventListener('change', () => { sendAsFile = !!asFileCb.checked; updateSendEstimate(); });

    function setProg(on, pct, title) {
      progEl.hidden = !on;
      if (title) progTitle.textContent = title;
      if (pct != null) { const v = peClamp(pct, 0, 100); progFill.style.width = v + '%'; progPct.textContent = peFa(Math.round(v)) + '٪'; }
    }
    progCancel.onclick = () => { if (upscaleJob) { try { upscaleJob.cancel(); } catch (e) {} upscaleJob = null; setProg(false); toast('افزایش کیفیت لغو شد'); } };

    async function buildFinalBlob(qid) {
      const q = PE_QUALITIES.find((x) => x.id === qid) || PE_QUALITIES[0];
      const { canvas, dims } = renderOutputCanvas(qid);
      const blob = await encodeCanvas(canvas, q.q);
      if (!blob) throw new Error('ساخت خروجی ناموفق بود');
      return { blob, dims, q: q };
    }
    async function commit() {
      if (!sheet.hidden) {
        exportSend.disabled = true; exportSend.classList.add('is-busy');
        try {
          const res = await buildFinalBlob(exportQuality);
          let blob = res.blob, dims = res.dims;
          let nm = (file.name || 'image').replace(/\.[^.]+$/, '') + (blob.type === 'image/png' ? '.png' : '.jpg');
          if (upscaleScale > 1 && window.VXUpscaler && typeof window.VXUpscaler.run === 'function') {
            const baseFile = new File([blob], nm, { type: blob.type || 'image/jpeg' });
            setProg(true, 0, 'افزایش کیفیت ۲× روی دستگاه…');
            const job = window.VXUpscaler.run(baseFile, 2, {
              onProgress: (p) => setProg(true, p && p.pct != null ? p.pct : 0, 'افزایش کیفیت ۲× روی دستگاه…'),
            });
            upscaleJob = job;
            try {
              const out = await job.promise;
              upscaleJob = null; setProg(false);
              if (out && out.blob) {
                blob = out.blob; nm = out.name || nm;
                if (out.width) dims = { w: out.width, h: out.height };
              }
            } catch (e) {
              upscaleJob = null; setProg(false);
              if (!(e && e.code === 'cancelled')) { toast((e && e.message) || 'افزایش کیفیت ناموفق بود', 'error'); }
              exportSend.disabled = false; exportSend.classList.remove('is-busy');
              return;
            }
          }
          if (!blob) { toast('خطا در ساخت تصویر', 'error'); exportSend.disabled = false; exportSend.classList.remove('is-busy'); return; }
          cleanup();
          if (onDone) onDone(blob, nm, { asFile: sendAsFile, quality: exportQuality, width: dims && dims.w, height: dims && dims.h, exifStripped: true, upscaled: upscaleScale > 1 ? 2 : 0 });
        } catch (e) {
          toast((e && e.message) || 'خطا در ساخت تصویر', 'error');
          exportSend.disabled = false; exportSend.classList.remove('is-busy');
        }
      } else {
        openExportSheet();
      }
    }
    m.querySelector('#pe-ok').onclick = commit;
    exportSend.onclick = commit;

    /* ---------- reset / cleanup / keyboard ---------- */
    function cleanup() {
      if (destroyed) return; destroyed = true;
      window.removeEventListener('pointermove', cropMove); window.removeEventListener('pointerup', cropUp);
      window.removeEventListener('pointermove', onHoldMove); window.removeEventListener('pointerup', onHoldUp);
      try { if (m._ro) m._ro.disconnect(); } catch (e) {}
      document.removeEventListener('keydown', onKey); document.removeEventListener('keydown', trapFocus, true);
      window.removeEventListener('keyup', onKeyUp);
      if (parentModal) { parentModal.inert = false; parentModal.removeAttribute('aria-hidden'); }
      if (parentInner) { parentInner.inert = false; parentInner.removeAttribute('aria-hidden'); }
      proc.stop();
      m.remove(); try { src.close && src.close(); } catch (e) {}
      URL.revokeObjectURL(url);
      try { vxOverlayClose(); } catch (e) {}
    }
    const trapFocus = (e) => {
      if (e.key !== 'Tab') return;
      const fs = [...m.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null);
      if (!fs.length) return;
      const first = fs[0], last = fs[fs.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopImmediatePropagation();
        if (!sheet.hidden) { closeExportSheet(); return; }
        if (mode === 'crop') { setTool('filter'); return; }
        cleanup(); if (opts.onCancel) opts.onCancel(); return;
      }
      if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName) && e.key !== 'Enter') return;
      if (!sheet.hidden) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if (e.key === ' ' && !e.repeat) { e.preventDefault(); spaceDown = true; setCompare(true); return; }
      if (e.key.toLowerCase() === 'r') { e.preventDefault(); rotate90(1); return; }
      if (e.key.toLowerCase() === 'h') { e.preventDefault(); flipAxis(true); return; }
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      if (e.key === 'Delete' || e.key === 'Backspace') { if (selectedObj && (mode === 'text' || mode === 'sticker')) { e.preventDefault(); deleteSelectedObject(); } }
    };
    const onKeyUp = (e) => { if (e.key === ' ') { spaceDown = false; if (comparing) setCompare(false); } };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keydown', trapFocus, true);
    window.addEventListener('keyup', onKeyUp);

    undoBtn.onclick = undo; redoBtn.onclick = redo;
    m.querySelector('#pe-reset').onclick = () => {
      pushHistory(); bakeAngle();
      ictx.clearRect(0, 0, W, H); mctx.clearRect(0, 0, W, H);
      objects = []; selectedObj = null;
      crop = { x1: 0, y1: 0, x2: 1, y2: 1 }; activeRatioKey = 'free'; ratioValue = 0;
      angle = 0; angleIn.value = '0'; angleVal.textContent = '۰°';
      base = peClone(original); baseChanged = false; bctx = base.getContext('2d', { willReadFrequently: true });
      filterId = 'none'; filterIntensity = 0.75; adj = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };
      upscaleScale = 0;
      resetBuffers(W, H); syncControlsFromState(); scheduleProcess(true); renderNow(); toast('ویرایش‌ها بازنشانی شد');
    };
    m.querySelector('#pe-cancel').onclick = () => { cleanup(); if (opts.onCancel) opts.onCancel(); };
    m.querySelector('#pe-rot-cw').onclick = () => rotate90(1);
    m.querySelector('#pe-rot-ccw').onclick = () => rotate90(-1);
    m.querySelector('#pe-flip').onclick = () => flipAxis(true);
    m.querySelector('#pe-flip-v').onclick = () => flipAxis(false);
    m._vxClose = function () { cleanup(); if (opts.onCancel) opts.onCancel(); };
    m.onclick = (e) => { if (e.target === m) { cleanup(); if (opts.onCancel) opts.onCancel(); } };

    /* initial state */
    syncControlsFromState();
    setTool(mode, true);
    syncQualityButtons();
    scheduleProcess(true);
    renderNow();
    setTimeout(() => { try { m.querySelector('#pe-ok').focus(); } catch (e) {} }, 30);
  })();
  return { close: () => { destroyed = true; } };
}
