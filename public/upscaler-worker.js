/* VortexGram — on-device image upscaler (Stage 2, dedicated Worker).
 *
 * Everything here happens inside the browser: no pixel is ever uploaded for
 * processing. The worker is only constructed on the first "افزایش کیفیت" click
 * (see public/upscaler.js) and its kernel profile (public/models/upscale-profile.json?v=1)
 * is fetched lazily on the first run — both are `?v=` assets, so the service
 * worker caches them cache-first after that first use.
 *
 * Algorithm: separable Lanczos-3 (a = profile.radius) resampling with
 * premultiplied alpha, processed in fixed-size tiles so peak memory stays small
 * on phones. Backends, tried in order and falling back on any failure:
 *   1. webgpu — WGSL compute shader (storage buffers, 8x8 workgroups)
 *   2. webgl  — WebGL2 fragment shader on an OffscreenCanvas (texelFetch taps)
 *   3. cpu    — typed-array JS implementation (works everywhere)
 *
 * Protocol (main -> worker):
 *   { type:'run', id, scale:2|4, prefer:'auto'|'webgpu'|'webgl'|'cpu',
 *     bitmap? (ImageBitmap, transferred) | rgba? (ArrayBuffer, transferred), width?, height? }
 *   { type:'cancel', id }
 * Worker -> main:
 *   { type:'progress', id, pct, tile, tiles, backend }
 *   { type:'done', id, backend, width, height, srcW, srcH, scale, hasAlpha, ms, buffer } (buffer transferred)
 *   { type:'cancelled', id }
 *   { type:'error', id, message, code }
 */
'use strict';

const DEFAULT_PROFILE = { name: 'vortex-lanczos3', version: 1, radius: 3, tileGpu: 512, tileCpu: 256 };
const PROFILE_URL = '/models/upscale-profile.json?v=1';
const WORKER_VERSION = 1;
const CANCELLED = { cancelled: true };

let profile = null;
const jobs = new Map();

function post(msg, transfer) {
  if (transfer && transfer.length) self.postMessage(msg, transfer);
  else self.postMessage(msg);
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function clampInt(v, lo, hi, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.max(lo, Math.min(hi, n));
}

async function loadProfile() {
  try {
    const r = await fetch(PROFILE_URL, { cache: 'force-cache' });
    if (r && r.ok) {
      const p = await r.json();
      const radius = Number(p && p.radius);
      if (Number.isFinite(radius) && radius >= 2 && radius <= 4) {
        return {
          name: String((p && p.name) || DEFAULT_PROFILE.name),
          version: Number(p && p.version) || WORKER_VERSION,
          radius,
          tileGpu: clampInt(p.tileGpu, 128, 1024, DEFAULT_PROFILE.tileGpu),
          tileCpu: clampInt(p.tileCpu, 128, 512, DEFAULT_PROFILE.tileCpu),
        };
      }
    }
  } catch (e) { /* offline first run → built-in defaults */ }
  return Object.assign({}, DEFAULT_PROFILE);
}

function decodeBitmap(bitmap) {
  const w = bitmap.width, h = bitmap.height;
  if (!w || !h) throw new Error('empty bitmap');
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable in worker');
  ctx.drawImage(bitmap, 0, 0);
  const img = ctx.getImageData(0, 0, w, h);
  return { w, h, data: new Uint8ClampedArray(img.data.buffer) };
}

function lanczos(x, a) {
  const ax = Math.abs(x);
  if (ax < 1e-6) return 1;
  if (ax >= a) return 0;
  const px = Math.PI * ax;
  return (Math.sin(px) / px) * (Math.sin(px / a) / (px / a));
}

/* ─────────────────────────── CPU backend ─────────────────────────── */

async function runCPU(src, srcW, srcH, scale, out, job, tile, a) {
  const outW = srcW * scale, outH = srcH * scale;
  /* For an integer scale the fractional source position repeats every `scale`
     output pixels, so weights can be precomputed per phase. */
  const weight = [], baseOff = [];
  for (let r = 0; r < scale; r++) {
    const f = (r + 0.5) / scale - 0.5;
    const bo = Math.floor(f);
    const frac = f - bo;
    const w = new Float32Array(6);
    let sum = 0;
    for (let i = -2; i <= 3; i++) {
      const v = lanczos(i - frac, a);
      w[i + 2] = v;
      sum += v;
    }
    for (let i = 0; i < 6; i++) w[i] /= sum;
    weight.push(w);
    baseOff.push(bo);
  }
  const tilesX = Math.ceil(outW / tile), tilesY = Math.ceil(outH / tile);
  const total = tilesX * tilesY;
  let done = 0;
  let temp = null;
  const xPhase = new Int32Array(tile), xBase = new Int32Array(tile), xW = new Array(tile);

  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      if (job.cancelled) throw CANCELLED;
      const x0 = tx * tile, y0 = ty * tile;
      const tw = Math.min(tile, outW - x0), th = Math.min(tile, outH - y0);

      const bxFirst = Math.floor((x0 + 0.5) / scale - 0.5);
      const bxLast = Math.floor((x0 + tw - 1 + 0.5) / scale - 0.5);
      const sx0 = Math.max(0, bxFirst - 2), sx1 = Math.min(srcW - 1, bxLast + 3);
      const byFirst = Math.floor((y0 + 0.5) / scale - 0.5);
      const byLast = Math.floor((y0 + th - 1 + 0.5) / scale - 0.5);
      const sy0 = Math.max(0, byFirst - 2), sy1 = Math.min(srcH - 1, byLast + 3);
      const rows = sy1 - sy0 + 1;

      for (let x = 0; x < tw; x++) {
        const ox = x0 + x;
        const r = ox % scale;
        xPhase[x] = r;
        xBase[x] = (ox - r) / scale + baseOff[r];
        xW[x] = weight[r];
      }

      const need = tw * rows * 4;
      if (!temp || temp.length < need) temp = new Float32Array(need);

      /* Horizontal pass: premultiplied RGBA in 0..1 for the source rows that
         the vertical pass needs. */
      for (let sy = sy0; sy <= sy1; sy++) {
        const rowBase = sy * srcW * 4;
        const tRow = (sy - sy0) * tw * 4;
        for (let x = 0; x < tw; x++) {
          const b = xBase[x];
          const w = xW[x];
          let rv = 0, gv = 0, bv = 0, av = 0;
          for (let i = 0; i < 6; i++) {
            let sx = b + i - 2;
            if (sx < sx0) sx = sx0; else if (sx > sx1) sx = sx1;
            const p = rowBase + sx * 4;
            const al = src[p + 3] / 255;
            const ww = w[i] * al;
            rv += (src[p] / 255) * ww;
            gv += (src[p + 1] / 255) * ww;
            bv += (src[p + 2] / 255) * ww;
            av += w[i] * al;
          }
          const q = tRow + x * 4;
          temp[q] = rv; temp[q + 1] = gv; temp[q + 2] = bv; temp[q + 3] = av;
        }
      }

      /* Vertical pass + unpremultiply into the destination tile. */
      for (let y = 0; y < th; y++) {
        const oy = y0 + y;
        const r = oy % scale;
        const b = (oy - r) / scale + baseOff[r];
        const w = weight[r];
        const outRow = (oy * outW + x0) * 4;
        for (let x = 0; x < tw; x++) {
          let rv = 0, gv = 0, bv = 0, av = 0;
          for (let i = 0; i < 6; i++) {
            let sy = b + i - 2;
            if (sy < sy0) sy = sy0; else if (sy > sy1) sy = sy1;
            const q = ((sy - sy0) * tw + x) * 4;
            const ww = w[i];
            rv += temp[q] * ww;
            gv += temp[q + 1] * ww;
            bv += temp[q + 2] * ww;
            av += temp[q + 3] * ww;
          }
          const o = outRow + x * 4;
          if (av > 0.0001) {
            const inv = 255 / av;
            out[o] = rv * inv;
            out[o + 1] = gv * inv;
            out[o + 2] = bv * inv;
            out[o + 3] = av * 255;
          } else {
            out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0;
          }
        }
      }

      done++;
      post({ type: 'progress', id: job.id, pct: Math.min(99, Math.round((done / total) * 100)), tile: done, tiles: total, backend: 'cpu' });
      await tick();
    }
  }
}

/* ─────────────────────────── WebGL2 backend ─────────────────────────── */

const GL_VS = '#version 300 es\n'
  + 'void main() {\n'
  + '  vec2 p = vec2(float((gl_VertexID & 1) << 1), float(gl_VertexID & 2));\n'
  + '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n'
  + '}\n';

const GL_FS = '#version 300 es\n'
  + 'precision highp float;\n'
  + 'precision highp int;\n'
  + 'uniform sampler2D uSrc;\n'
  + 'uniform ivec2 uSrcSize;\n'
  + 'uniform ivec2 uOrigin;\n'
  + 'uniform float uScale;\n'
  + 'uniform float uRadius;\n'
  + 'out vec4 outColor;\n'
  + 'float lanczos(float x, float a) {\n'
  + '  float ax = abs(x);\n'
  + '  if (ax < 1e-5) return 1.0;\n'
  + '  if (ax >= a) return 0.0;\n'
  + '  float px = 3.14159265359 * ax;\n'
  + '  return (sin(px) / px) * (sin(px / a) / (px / a));\n'
  + '}\n'
  + 'vec4 srcPremul(ivec2 p) {\n'
  + '  ivec2 c = clamp(p, ivec2(0), uSrcSize - ivec2(1));\n'
  + '  vec4 t = texelFetch(uSrc, c, 0);\n'
  + '  return vec4(t.rgb * t.a, t.a);\n'
  + '}\n'
  + 'vec4 upscaleAt(ivec2 o) {\n'
  + '  vec2 f = (vec2(o) + vec2(0.5)) / uScale - vec2(0.5);\n'
  + '  ivec2 b = ivec2(floor(f.x), floor(f.y));\n'
  + '  vec2 d = f - vec2(float(b.x), float(b.y));\n'
  + '  vec4 acc = vec4(0.0);\n'
  + '  float wsum = 0.0;\n'
  + '  for (int j = -2; j <= 3; j++) {\n'
  + '    float wy = lanczos(float(j) - d.y, uRadius);\n'
  + '    vec4 row = vec4(0.0);\n'
  + '    float rw = 0.0;\n'
  + '    for (int i = -2; i <= 3; i++) {\n'
  + '      float wx = lanczos(float(i) - d.x, uRadius);\n'
  + '      row += srcPremul(b + ivec2(i, j)) * wx;\n'
  + '      rw += wx;\n'
  + '    }\n'
  + '    acc += (row / rw) * wy;\n'
  + '    wsum += wy;\n'
  + '  }\n'
  + '  acc /= wsum;\n'
  + '  float a = acc.a;\n'
  + '  vec3 rgb = a > 0.0001 ? acc.rgb / a : vec3(0.0);\n'
  + '  return vec4(clamp(rgb, 0.0, 1.0), clamp(a, 0.0, 1.0));\n'
  + '}\n'
  + 'void main() {\n'
  + '  ivec2 o = uOrigin + ivec2(gl_FragCoord.xy);\n'
  + '  outColor = upscaleAt(o);\n'
  + '}\n';

function compileGL(gl, type, srcText) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, srcText);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'shader compile failed';
    gl.deleteShader(sh);
    throw new Error('webgl shader: ' + log);
  }
  return sh;
}

async function runWebGL(src, srcW, srcH, scale, out, job, tile, a) {
  const outW = srcW * scale, outH = srcH * scale;
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl2', {
    antialias: false, depth: false, stencil: false, alpha: true,
    premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('webgl2 unavailable');
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0;
  if (maxTex && (srcW > maxTex || srcH > maxTex)) throw new Error('source larger than MAX_TEXTURE_SIZE');

  let vs = null, fs = null, prog = null, srcTex = null, outTex = null, fbo = null;
  try {
    vs = compileGL(gl, gl.VERTEX_SHADER, GL_VS);
    fs = compileGL(gl, gl.FRAGMENT_SHADER, GL_FS);
    prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('webgl link: ' + (gl.getProgramInfoLog(prog) || 'failed'));
    gl.useProgram(prog);

    const loc = (n) => gl.getUniformLocation(prog, n);
    gl.uniform1i(loc('uSrc'), 0);
    gl.uniform2i(loc('uSrcSize'), srcW, srcH);
    gl.uniform1f(loc('uScale'), scale);
    gl.uniform1f(loc('uRadius'), a);

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.DITHER);

    srcTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, srcW, srcH, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);

    outTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, outTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tile, tile, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('webgl framebuffer incomplete');
    gl.activeTexture(gl.TEXTURE0);

    const tilesX = Math.ceil(outW / tile), tilesY = Math.ceil(outH / tile);
    const total = tilesX * tilesY;
    let done = 0;
    const tileBuf = new Uint8Array(tile * tile * 4);
    const uOrigin = loc('uOrigin');

    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        if (job.cancelled) throw CANCELLED;
        const x0 = tx * tile, y0 = ty * tile;
        const tw = Math.min(tile, outW - x0), th = Math.min(tile, outH - y0);
        gl.viewport(0, 0, tw, th);
        gl.uniform2i(uOrigin, x0, y0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const rowBytes = tw * 4;
        gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, tileBuf);
        if (tw === outW) {
          out.set(tileBuf.subarray(0, rowBytes * th), y0 * outW * 4);
        } else {
          for (let y = 0; y < th; y++) {
            const srcOff = y * rowBytes;
            out.set(tileBuf.subarray(srcOff, srcOff + rowBytes), ((y0 + y) * outW + x0) * 4);
          }
        }
        done++;
        post({ type: 'progress', id: job.id, pct: Math.min(99, Math.round((done / total) * 100)), tile: done, tiles: total, backend: 'webgl' });
        await tick();
      }
    }
  } finally {
    try { if (fbo) gl.deleteFramebuffer(fbo); } catch (e) {}
    try { if (outTex) gl.deleteTexture(outTex); } catch (e) {}
    try { if (srcTex) gl.deleteTexture(srcTex); } catch (e) {}
    try { if (prog) gl.deleteProgram(prog); } catch (e) {}
    try { if (vs) gl.deleteShader(vs); } catch (e) {}
    try { if (fs) gl.deleteShader(fs); } catch (e) {}
    try { const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); } catch (e) {}
  }
}

/* ─────────────────────────── WebGPU backend ─────────────────────────── */

const WGSL = `
struct Params {
  srcW: u32, srcH: u32, outW: u32, outH: u32,
  tileX: u32, tileY: u32, tileW: u32, tileH: u32,
  scale: f32, radius: f32, pad0: f32, pad1: f32,
};
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;

fn lanczosW(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1e-5) { return 1.0; }
  if (ax >= P.radius) { return 0.0; }
  let px = 3.14159265359 * ax;
  return (sin(px) / px) * (sin(px / P.radius) / (px / P.radius));
}

fn srcPremul(ix: i32, iy: i32) -> vec4<f32> {
  let cx = clamp(ix, 0, i32(P.srcW) - 1);
  let cy = clamp(iy, 0, i32(P.srcH) - 1);
  let v = src[u32(cy) * P.srcW + u32(cx)];
  let r = f32(v & 255u) / 255.0;
  let g = f32((v >> 8u) & 255u) / 255.0;
  let b = f32((v >> 16u) & 255u) / 255.0;
  let a = f32((v >> 24u) & 255u) / 255.0;
  return vec4<f32>(r * a, g * a, b * a, a);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let lx = gid.x;
  let ly = gid.y;
  if (lx >= P.tileW || ly >= P.tileH) { return; }
  let ox = i32(P.tileX + lx);
  let oy = i32(P.tileY + ly);
  let fx = (f32(ox) + 0.5) / P.scale - 0.5;
  let fy = (f32(oy) + 0.5) / P.scale - 0.5;
  let bx = i32(floor(fx));
  let by = i32(floor(fy));
  let dx = fx - f32(bx);
  let dy = fy - f32(by);
  var acc = vec4<f32>(0.0);
  var wsum = 0.0;
  for (var j: i32 = -2; j <= 3; j = j + 1) {
    let wy = lanczosW(f32(j) - dy);
    var row = vec4<f32>(0.0);
    var rw = 0.0;
    for (var i: i32 = -2; i <= 3; i = i + 1) {
      let wx = lanczosW(f32(i) - dx);
      row = row + srcPremul(bx + i, by + j) * wx;
      rw = rw + wx;
    }
    acc = acc + (row / rw) * wy;
    wsum = wsum + wy;
  }
  acc = acc / wsum;
  let a = clamp(acc.a, 0.0, 1.0);
  let inv = select(0.0, 1.0 / max(acc.a, 1e-6), acc.a > 0.0001);
  let rgb = clamp(vec3<f32>(acc.r, acc.g, acc.b) * inv, vec3<f32>(0.0), vec3<f32>(1.0));
  let r8 = u32(round(rgb.x * 255.0));
  let g8 = u32(round(rgb.y * 255.0));
  let b8 = u32(round(rgb.z * 255.0));
  let a8 = u32(round(a * 255.0));
  dst[ly * P.tileW + lx] = r8 | (g8 << 8u) | (b8 << 16u) | (a8 << 24u);
}
`;

async function runWebGPU(src, srcW, srcH, scale, out, job, tile, a) {
  if (!navigator.gpu) throw new Error('webgpu unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('webgpu adapter unavailable');
  const device = await adapter.requestDevice();
  let srcBuf = null, dstBuf = null, stageBuf = null, uniBuf = null;
  try {
    const outW = srcW * scale, outH = srcH * scale;
    if (srcW * srcH * 4 > 128 * 1024 * 1024) throw new Error('webgpu source buffer too large');
    const module = device.createShaderModule({ code: WGSL });

    device.pushErrorScope('validation');
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const scopeErr = await device.popErrorScope();
    if (scopeErr) throw new Error('webgpu pipeline: ' + scopeErr.message);

    const srcBytes = srcW * srcH * 4;
    srcBuf = device.createBuffer({ size: srcBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const packed = new Uint8Array(srcBytes);
    packed.set(src.subarray ? src.subarray(0, srcBytes) : new Uint8Array(src, 0, srcBytes));
    device.queue.writeBuffer(srcBuf, 0, packed);

    const tileBytes = tile * tile * 4;
    dstBuf = device.createBuffer({ size: tileBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    stageBuf = device.createBuffer({ size: tileBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    uniBuf = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniBuf } },
        { binding: 1, resource: { buffer: srcBuf } },
        { binding: 2, resource: { buffer: dstBuf } },
      ],
    });

    const uniBufMem = new ArrayBuffer(48);
    const u32 = new Uint32Array(uniBufMem);
    const f32 = new Float32Array(uniBufMem);
    u32[0] = srcW; u32[1] = srcH; u32[2] = outW; u32[3] = outH;
    f32[8] = scale; f32[9] = a;

    const tilesX = Math.ceil(outW / tile), tilesY = Math.ceil(outH / tile);
    const total = tilesX * tilesY;
    let done = 0;

    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        if (job.cancelled) throw CANCELLED;
        const x0 = tx * tile, y0 = ty * tile;
        const tw = Math.min(tile, outW - x0), th = Math.min(tile, outH - y0);
        u32[4] = x0; u32[5] = y0; u32[6] = tw; u32[7] = th;
        device.queue.writeBuffer(uniBuf, 0, uniBufMem);
        const bytes = tw * th * 4;
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(Math.ceil(tw / 8), Math.ceil(th / 8));
        pass.end();
        enc.copyBufferToBuffer(dstBuf, 0, stageBuf, 0, bytes);
        device.queue.submit([enc.finish()]);
        await stageBuf.mapAsync(GPUMapMode.READ, 0, bytes);
        const mapped = new Uint8Array(stageBuf.getMappedRange(0, bytes));
        const rowBytes = tw * 4;
        if (tw === outW) {
          out.set(mapped, y0 * outW * 4);
        } else {
          for (let y = 0; y < th; y++) {
            out.set(mapped.subarray(y * rowBytes, y * rowBytes + rowBytes), ((y0 + y) * outW + x0) * 4);
          }
        }
        stageBuf.unmap();
        done++;
        post({ type: 'progress', id: job.id, pct: Math.min(99, Math.round((done / total) * 100)), tile: done, tiles: total, backend: 'webgpu' });
        await tick();
      }
    }
  } finally {
    try { device.destroy(); } catch (e) {}
  }
}

/* ─────────────────────────── dispatcher ─────────────────────────── */

async function handleRun(msg) {
  const id = msg.id;
  const job = { id, cancelled: false };
  jobs.set(id, job);
  const t0 = performance.now();
  let bitmap = msg.bitmap || null;
  try {
    if (!profile) profile = await loadProfile();
    if (job.cancelled) throw CANCELLED;

    let srcW, srcH, src;
    if (bitmap) {
      let dec;
      try { dec = decodeBitmap(bitmap); }
      catch (e) { post({ type: 'error', id, message: 'decode failed', code: 'decode' }); return; }
      finally { try { bitmap.close(); } catch (e) {} bitmap = null; }
      srcW = dec.w; srcH = dec.h; src = dec.data;
    } else if (msg.rgba) {
      srcW = msg.width | 0; srcH = msg.height | 0;
      src = msg.rgba instanceof Uint8ClampedArray ? msg.rgba : new Uint8ClampedArray(msg.rgba);
      if (!srcW || !srcH || src.length !== srcW * srcH * 4) throw new Error('bad input buffer');
    } else {
      throw new Error('no input');
    }
    if (job.cancelled) throw CANCELLED;

    const scale = msg.scale === 4 ? 4 : 2;
    const outW = srcW * scale, outH = srcH * scale;
    let hasAlpha = false;
    for (let i = 3; i < src.length; i += 4) {
      if (src[i] < 250) { hasAlpha = true; break; }
    }
    const out = new Uint8ClampedArray(outW * outH * 4);
    const prefer = msg.prefer || 'auto';
    let order = ['webgpu', 'webgl', 'cpu'];
    if (prefer !== 'auto') order = [prefer].concat(order.filter((b) => b !== prefer));

    let used = '', lastErr = null;
    for (const backend of order) {
      if (job.cancelled) throw CANCELLED;
      try {
        if (backend === 'webgpu') await runWebGPU(src, srcW, srcH, scale, out, job, profile.tileGpu, profile.radius);
        else if (backend === 'webgl') await runWebGL(src, srcW, srcH, scale, out, job, profile.tileGpu, profile.radius);
        else await runCPU(src, srcW, srcH, scale, out, job, profile.tileCpu, profile.radius);
        used = backend;
        lastErr = null;
        break;
      } catch (e) {
        if (e === CANCELLED || job.cancelled) throw CANCELLED;
        lastErr = e;
        out.fill(0);
      }
    }
    if (!used) throw lastErr || new Error('no backend succeeded');
    if (job.cancelled) throw CANCELLED;

    const buffer = out.buffer;
    post({
      type: 'done', id, backend: used, width: outW, height: outH, srcW, srcH, scale,
      hasAlpha, ms: Math.round(performance.now() - t0), buffer,
    }, [buffer]);
  } catch (e) {
    if (e === CANCELLED || job.cancelled) post({ type: 'cancelled', id });
    else post({ type: 'error', id, message: (e && e.message) ? e.message : String(e), code: (e && e.code) || 'fail' });
  } finally {
    try { if (bitmap && bitmap.close) bitmap.close(); } catch (e) {}
    jobs.delete(id);
  }
}

self.onmessage = (e) => {
  const m = e.data || {};
  if (m.type === 'run') { handleRun(m); return; }
  if (m.type === 'cancel') {
    const job = jobs.get(m.id);
    if (job) job.cancelled = true;
  }
};
