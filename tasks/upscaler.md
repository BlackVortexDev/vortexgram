# On-device image upscaler (Stage 2)

> Scope: an «افزایش کیفیت» (2× / 4×) option in the gallery attach preview that runs
> completely on the user's device inside a dedicated Worker, with a before/after
> slider preview, progress bar, cancel button, tiled processing for low-memory
> phones, input-size ceilings, a weak-device warning, and an "send as original-quality
> file (no compression)" switch next to it. No pixel leaves the device for processing;
> the worker and its kernel profile are downloaded on first use only and cached by
> the service worker.

## Engine (no external models / no CDN)
- The CSP forbids CDN connections and ONNX Runtime Web / TFJS + ESRGAN weights are tens
  of MB, so a neural model is not vendored. The upscaler is an original, dependency-free
  **Lanczos-3 (a = 3) separable resampler with premultiplied alpha** — sharpening edges
  without halos and preserving transparency.
- Backends, tried in order and falling back on any failure:
  1. `webgpu` — WGSL compute shader on storage buffers (8×8 workgroups).
  2. `webgl` — WebGL2 fragment shader on an `OffscreenCanvas` (`texelFetch` taps, FBO).
  3. `cpu` — typed-array JS implementation (works everywhere, also for huge sources).
- Tiles: 512px on GPU, 256px on CPU, so peak buffers stay small; progress is reported
  per tile and the loop yields (`setTimeout 0`) between tiles so `cancel` is honoured.
- "Model/profile" = `public/models/upscale-profile.json?v=1` (`radius`, `tileGpu`,
  `tileCpu`), fetched by the worker with `{ cache: 'force-cache' }` on the first run
  (built-in defaults if offline). Both the worker (`/upscaler-worker.js?v=1`) and the
  profile carry `?v=`, so the service worker's cache-first rule stores them in
  `vortex-v483` after first use. Neither is in `SHELL` (lazy by design).

## Files
- `public/upscaler-worker.js` (classic worker): `run` / `cancel` protocol, decode with
  `OffscreenCanvas`, `progress` / `done` / `cancelled` / `error`, alpha detection, WebGPU
  → WebGL2 → CPU dispatcher.
- `public/upscaler.js` (`window.VXUpscaler`): `detectDevice()`, `planUpscale(w,h,scale)`,
  `run(file, scale, { onProgress, prefer }) -> { promise, cancel }`. Creates the Worker
  lazily on first `run`, decodes with `createImageBitmap(file, { imageOrientation: 'from-image' })`
  (falls back to `<img>` → `ImageData`), encodes JPEG q0.92 (no alpha) or PNG (alpha; if
  >22 MB falls back to JPEG on white), names `name@2x.jpg|png`. Cancel posts `cancel`
  and terminates the worker after 3.5s as a hard fallback.
- `public/tg/upscale.css`: glass panel (token-driven, day/night), 44px controls, focus
  rings, reduced-motion handling. Also `--tg-*`-only; no literals or gradients.

## Limits & device detection
- `MAX_IN_SIDE = 4096`; normal input ≤ 4,000,000 px, low-end ≤ 1,500,000 px; output ≤
  16,777,216 px (so 4× only for inputs ≤ ~1 MP), low-end ≤ 6,000,000 px.
- Low-end = `navigator.deviceMemory <= 2` or `hardwareConcurrency <= 2` → warning banner,
  4× disabled (with reason), image too large for the reduced cap.
- Oversized side/pixels and output over the cap return a clear Persian reason from
  `planUpscale`; the 4× button is disabled with that reason, 2× remains available.

## UI (`public/app.js`, inside `openAttachPreviewModal`)
- Action button `.attach-pv-act.up` (sparkles) in `itemActions` for `image/jpeg|png|webp`
  only; gets `.on` when an upscale is applied and an `aria-label` mentioning the scale.
- Panel `.vx-up` inserted after `.attach-pv-stage` inside `.attach-pv-body`:
  header + close (44px), device chip («شتاب GPU (WebGPU) در دسترس است» / GPU/CPU) +
  privacy chip («تصویر از دستگاه خارج نمی‌شود»), weak-device banner, 2× / 4× buttons
  with output dimensions and disabled reason, applied-state line with «بازگشت به تصویر
  اصلی», the original-quality switch (`role=switch`), error alert, run button, progress
  (bar `role=progressbar` + status `aria-live` + «لغو»), and the compare block:
  overlay before image clipped by `clip-path: inset(0 calc(100% - var(--p)) 0 0)` over
  the after image, tags «قبل» / «بعد», divider, `<input type=range>` (44px, `direction:
  ltr` so thumb/keys match the physical قبل|بعد divider), meta line (dimensions,
  backend, seconds, size, format), «اعمال روی تصویر» and «تلاش دوباره».
  Dragging on the box with pointer events also moves the divider; keyboard users move
  the range with arrows. After apply the panel closes; reopen shows the applied state.
- While the panel is open `.attach-pv-body.up-open` shrinks the single-preview cell
  (`min(21vh, 300px)`) and stops the stage from being a flex shrinker, so the stage
  never overflows upward under the modal header and clips the action buttons.
- Options sync: `prefs.original` (default off) and `prefs.compress` are mutually
  exclusive; the menu has an «ارسال به‌صورت فایل با کیفیت اصلی (بدون فشرده‌سازی)» item
  (`data-opt="original"`) and the panel switch shares the same state (`togglePref`).
- Send: an upscaled item skips `prepImage`/compression so the enhanced bytes are
  uploaded as-is; when `original`/`!compress` is on, images go out as `kind:'file'`
  with `asFile:true` (document). Editing crop/rotate clears `_orig`/`upscaled`; deleting
  or closing revokes the original/result object URLs; cancel is called on close/cleanup.
  Escape closes the panel first (layered), then the modal.
- `index.html`: `tg/upscale.css?v=1`, `upscaler.js?v=1`, `app.js?v=321`;
  `sw.js`: `CACHE = 'vortex-v483'`, new assets in `SHELL` (worker/profile stay lazy).

## Verification
- `node --check public/upscaler.js public/upscaler-worker.js public/app.js public/sw.js`;
  `node scripts/lint-theme.js` → only the pre-existing `phase5.css:785` baseline;
  `npm test` → 167/167 pass.
- Probe: WebGPU/WebGL2/CPU backends produce correct pixel colours; cancel resolves on
  all three; `VXUpscaler.planUpscale` limits and low-device caps; worker + profile are
  cached (`200`) after first run.
- Playwright (day + night × 390 / 532 / 768): sparkles button, panel glass + 44px targets,
  2×/4× dimensions, 4× compare preview (natural 1280×960), meta line, range + pointer
  drag + keyboard on the divider, apply → `.up.on` badge, reopen applied line, revert,
  original switch ↔ menu sync, send as `kind:'file'` + `asFile:true` with upscaled name
  (upload mocked), no horizontal overflow, no console/page errors.
- Extras (day 390): cancel restores idle UI without error, corrupt file → decode error,
  low-end override disables 4× + shows banner, SW cache `vortex-v483` holds the lazy
  worker and profile, layered Escape closes panel then modal.
