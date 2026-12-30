/* =========================================================================
   VortexGram — Stage 23 Phase 3 video editor.
   Glass, theme-aware full-screen editor:
     • thumbnail timeline trim with draggable handles
     • mute / original audio
     • cover frame selection
     • on-device WebCodecs compression (VP9/VP8 + Opus, minimal WebM muxer)
       with an honest MediaRecorder fallback when WebCodecs is unavailable
     • 480p / 720p / 1080p / original presets with real size estimates
     • cancellable progress overlay
   Public API: window.VXVideoEditor.open(file, onDone, opts)
     onDone(blob, filename, meta)
     opts = { startTool?: 'trim'|'sound'|'cover'|'quality', onCancel?: fn }
   ========================================================================= */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.VXVideoEditor) return;

  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function fa(v) { return String(v).replace(/[0-9]/g, function (d) { return FA[+d]; }); }
  function even(n) { var v = Math.max(2, Math.round(n)); return v % 2 ? v + 1 : v; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function fmtTime(s, tenth) {
    s = Math.max(0, Number(s) || 0);
    var total = tenth ? Math.floor(s * 10 + 1e-6) : Math.floor(s);
    var m = Math.floor(total / (tenth ? 10 : 1) / 60);
    var sec = tenth ? (total % 600) / 10 : total % 60;
    if (!tenth) return fa(m) + ':' + fa(String(sec).padStart(2, '0'));
    var whole = Math.floor(sec);
    var frac = Math.round((sec - whole) * 10);
    if (frac === 10) { whole++; frac = 0; }
    if (whole === 60) { m++; whole = 0; }
    return fa(m) + ':' + fa(String(whole).padStart(2, '0')) + '٫' + fa(frac);
  }
  function fmtBytes(n) {
    if (!(n >= 0)) return '—';
    if (n < 1024) return fa(Math.max(1, Math.round(n))) + ' بایت';
    if (n < 1024 * 1024) return fa(Math.round(n / 1024)) + ' کیلوبایت';
    return fa((n / (1024 * 1024)).toFixed(1).replace('.', '٫')) + ' مگابایت';
  }

  var PRESETS = [
    { id: '480', label: '۴۸۰p', short: 480, vbr: 1100000, abr: 96000 },
    { id: '720', label: '۷۲۰p', short: 720, vbr: 2400000, abr: 128000 },
    { id: '1080', label: '۱۰۸۰p', short: 1080, vbr: 4800000, abr: 160000 },
    { id: 'orig', label: 'اصلی', short: 0, vbr: 0, abr: 128000 }
  ];
  var TOOLS = [
    { id: 'trim', label: 'برش', icon: 'scissors' },
    { id: 'sound', label: 'صدا', icon: 'volume-2' },
    { id: 'cover', label: 'کاور', icon: 'image' },
    { id: 'quality', label: 'کیفیت', icon: 'minimize-2' }
  ];

  function icon(name) {
    try { if (typeof ic === 'function') return ic(name); } catch (e) {}
    return '';
  }
  function syncIcons(root) {
    try { if (typeof applyIcons === 'function') applyIcons(root); } catch (e) {}
  }
  function cancelledError() {
    var e = new Error('cancelled'); e.code = 'cancelled'; return e;
  }

  function capabilities() {
    var hasVE = typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
    var hasMR = typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream;
    return { webcodecs: hasVE, mediaRecorder: hasMR, audioEncoder: typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined' };
  }

  async function pickCodec(w, h, bitrate, fps) {
    if (!capabilities().webcodecs) return null;
    var list = [
      { codec: 'vp09.00.10.08', cid: 'V_VP9' },
      { codec: 'vp8', cid: 'V_VP8' }
    ];
    for (var i = 0; i < list.length; i++) {
      try {
        var r = await VideoEncoder.isConfigSupported({ codec: list[i].codec, width: w, height: h, bitrate: Math.round(bitrate), framerate: fps });
        if (r && r.supported) return list[i];
      } catch (e) {}
    }
    return null;
  }

  function outSize(srcW, srcH, presetId) {
    srcW = Math.max(2, srcW || 640); srcH = Math.max(2, srcH || 360);
    if (presetId === 'orig') return { w: even(srcW), h: even(srcH) };
    var short = Math.min(srcW, srcH);
    var target = Number(presetId) || short;
    var scale = Math.min(1, target / short);
    return { w: even(Math.max(2, srcW * scale)), h: even(Math.max(2, srcH * scale)) };
  }

  function estimate(preset, st, meta) {
    var dur = Math.max(0.05, st.end - st.start);
    var full = st.start <= 0.02 && st.end >= (meta.dur || 0) - 0.02;
    var passthrough = preset.id === 'orig' && full && !st.muted;
    var out = outSize(meta.w, meta.h, preset.id);
    if (passthrough) {
      return { bytes: meta.size || 0, exact: true, w: out.w, h: out.h, passthrough: true, vbr: 0, abr: 0 };
    }
    var vbr;
    if (preset.id === 'orig') {
      var srcBps = ((meta.size || 0) * 8) / Math.max(0.1, meta.dur || dur);
      vbr = clamp(Math.round(srcBps * 0.82), 400000, 8000000);
    } else {
      var nominal = preset.id === '480' ? 960 * 540 : (preset.id === '1080' ? 1920 * 1080 : 1280 * 720);
      var factor = clamp((out.w * out.h) / nominal, 0.55, 1.25);
      vbr = Math.round(preset.vbr * factor);
    }
    var abr = st.muted ? 0 : preset.abr;
    var bytes = Math.max(1024, Math.round(((vbr + abr) * dur) / 8));
    return { bytes: bytes, exact: false, w: out.w, h: out.h, passthrough: false, vbr: vbr, abr: abr };
  }

  async function hasAudioHint(file) {
    try {
      var head = await file.slice(0, Math.min(file.size || 0, 512 * 1024)).arrayBuffer();
      var s = new TextDecoder('latin1').decode(head);
      return /soun|mp4a|OpusHead|A_OPUS|A_VORBIS|vorbis|SoundHandler/.test(s);
    } catch (e) { return true; }
  }

  function seekVideo(v, t, timeout) {
    return new Promise(function (resolve) {
      if (!isFinite(t)) { resolve(); return; }
      var done = false;
      var fin = function () {
        if (done) return; done = true;
        clearTimeout(to);
        v.removeEventListener('seeked', fin);
        resolve();
      };
      var to = setTimeout(fin, timeout || 1500);
      v.addEventListener('seeked', fin);
      try { v.currentTime = Math.max(0, t); } catch (e) { fin(); }
    });
  }

  async function extractThumbs(url, dur, count) {
    var out = [];
    var v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', '');
    v.src = url;
    try {
      await new Promise(function (res) {
        var done = false;
        var fin = function () { if (done) return; done = true; clearTimeout(to); res(); };
        var to = setTimeout(fin, 4000);
        v.addEventListener('loadeddata', fin, { once: true });
        v.addEventListener('loadedmetadata', fin, { once: true });
        v.addEventListener('error', fin, { once: true });
      });
      var sw = v.videoWidth || 320, sh = v.videoHeight || 180;
      var th = 128, tw = Math.max(2, Math.round((sw / Math.max(1, sh)) * th));
      var c = document.createElement('canvas'); c.width = tw; c.height = th;
      var cx = c.getContext('2d');
      for (var i = 0; i < count; i++) {
        var t = dur * ((i + 0.5) / count);
        await seekVideo(v, t, 1200);
        try { cx.drawImage(v, 0, 0, tw, th); } catch (e) {}
        var u = '';
        try { u = c.toDataURL('image/jpeg', 0.72); } catch (e) {}
        out.push({ t: t, url: u });
      }
    } catch (e) {}
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
    return out;
  }

  async function captureFrame(url, t, maxW) {
    var v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', '');
    v.src = url;
    try {
      await new Promise(function (res) {
        var done = false;
        var fin = function () { if (done) return; done = true; clearTimeout(to); res(); };
        var to = setTimeout(fin, 3000);
        v.addEventListener('loadeddata', fin, { once: true });
        v.addEventListener('loadedmetadata', fin, { once: true });
        v.addEventListener('error', fin, { once: true });
      });
      await seekVideo(v, t, 1200);
      var sw = v.videoWidth || 640, sh = v.videoHeight || 360;
      var scale = Math.min(1, (maxW || 640) / Math.max(1, sw));
      var c = document.createElement('canvas');
      c.width = Math.max(2, Math.round(sw * scale)); c.height = Math.max(2, Math.round(sh * scale));
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.84);
    } catch (e) { return ''; }
    finally { try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {} }
  }

  /* ---------------- minimal WebM (Matroska) muxer ---------------- */
  var ID = {
    EBML: [0x1A, 0x45, 0xDF, 0xA3],
    EBMLVersion: [0x42, 0x86], EBMLReadVersion: [0x42, 0xF7], EBMLMaxIDLength: [0x42, 0xF2],
    EBMLMaxSizeLength: [0x42, 0xF3], DocType: [0x42, 0x82], DocTypeVersion: [0x42, 0x87], DocTypeReadVersion: [0x42, 0x85],
    Segment: [0x18, 0x53, 0x80, 0x67],
    Info: [0x15, 0x49, 0xA9, 0x66], TimecodeScale: [0x2A, 0xD7, 0xB1], Duration: [0x44, 0x89],
    MuxingApp: [0x4D, 0x80], WritingApp: [0x57, 0x41],
    Tracks: [0x16, 0x54, 0xAE, 0x6B], TrackEntry: [0xAE], TrackNumber: [0xD7], TrackUID: [0x73, 0xC5],
    TrackType: [0x83], FlagLacing: [0x9C], CodecID: [0x86], CodecPrivate: [0x63, 0xA2],
    Video: [0xE0], PixelWidth: [0xB0], PixelHeight: [0xBA],
    Audio: [0xE1], SamplingFrequency: [0xB5], Channels: [0x9F],
    Cluster: [0x1F, 0x43, 0xB6, 0x75], Timecode: [0xE7], SimpleBlock: [0xA3]
  };
  function concat(parts) {
    var len = 0, i;
    for (i = 0; i < parts.length; i++) len += parts[i].length;
    var out = new Uint8Array(len), off = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
    return out;
  }
  function ebmlSize(n) {
    var len = 1;
    while (len < 8 && n >= Math.pow(2, 7 * len) - 1) len++;
    var b = new Uint8Array(len);
    var v = n;
    for (var i = len - 1; i >= 0; i--) { b[i] = v % 256; v = Math.floor(v / 256); }
    b[0] |= (1 << (8 - len));
    return b;
  }
  function el(id, payload) {
    return concat([new Uint8Array(id), ebmlSize(payload.length), payload]);
  }
  function uintBytes(n, fixed) {
    n = Math.max(0, Math.round(n));
    var a = [];
    do { a.unshift(n % 256); n = Math.floor(n / 256); } while (n > 0);
    if (fixed) while (a.length < fixed) a.unshift(0);
    return new Uint8Array(a);
  }
  function uintEl(id, n) { return el(id, uintBytes(n)); }
  function strEl(id, s) { return el(id, new TextEncoder().encode(String(s))); }
  function floatEl(id, v) {
    var b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, Number(v) || 0, false);
    return el(id, b);
  }
  function opusHead(channels, sampleRate) {
    var b = new Uint8Array(19);
    b.set([0x4F, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0);
    b[8] = 1; b[9] = channels;
    b[10] = 0x38; b[11] = 0x01; // pre-skip 312
    b[12] = sampleRate & 0xff; b[13] = (sampleRate >> 8) & 0xff; b[14] = (sampleRate >> 16) & 0xff; b[15] = (sampleRate >> 24) & 0xff;
    b[16] = 0; b[17] = 0; b[18] = 0;
    return b;
  }
  function muxWebM(opts) {
    var width = opts.width, height = opts.height;
    var chunks = opts.chunks || [];
    var blocks = [];
    var i;
    for (i = 0; i < chunks.length; i++) {
      var c = chunks[i];
      blocks.push({ track: 1, timeMs: Math.max(0, c.timestampUs / 1000), key: !!c.keyframe, data: c.data });
    }
    var audio = opts.audio;
    if (audio && audio.chunks && audio.chunks.length) {
      for (i = 0; i < audio.chunks.length; i++) {
        var ac = audio.chunks[i];
        blocks.push({ track: 2, timeMs: Math.max(0, ac.timestampUs / 1000), key: true, data: ac.data });
      }
    }
    blocks.sort(function (a, b) { return a.timeMs - b.timeMs || a.track - b.track; });

    var clusters = [], cur = null;
    for (i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var t = b.timeMs;
      if (!cur || (b.track === 1 && b.key) || t - cur.start > 30000) {
        cur = { start: Math.round(t), blocks: [] };
        clusters.push(cur);
      }
      var rel = Math.round(t - cur.start);
      if (rel > 32767) { cur = { start: Math.round(t), blocks: [] }; clusters.push(cur); rel = 0; }
      if (rel < -32768) rel = -32768;
      var hdr = new Uint8Array([b.track === 1 ? 0x81 : 0x82, (rel >> 8) & 0xff, rel & 0xff, b.key ? 0x80 : 0x00]);
      cur.blocks.push(el(ID.SimpleBlock, concat([hdr, b.data])));
    }
    var clusterEls = clusters.map(function (cl) {
      return el(ID.Cluster, concat([uintEl(ID.Timecode, cl.start)].concat(cl.blocks)));
    });

    var ebmlPayload = concat([
      uintEl(ID.EBMLVersion, 1), uintEl(ID.EBMLReadVersion, 1),
      uintEl(ID.EBMLMaxIDLength, 4), uintEl(ID.EBMLMaxSizeLength, 8),
      strEl(ID.DocType, 'webm'), uintEl(ID.DocTypeVersion, 4), uintEl(ID.DocTypeReadVersion, 2)
    ]);
    var ebml = el(ID.EBML, ebmlPayload);

    var info = el(ID.Info, concat([
      uintEl(ID.TimecodeScale, 1000000),
      floatEl(ID.Duration, Math.max(1, opts.durationMs || 0)),
      strEl(ID.MuxingApp, 'VortexGram'), strEl(ID.WritingApp, 'VortexGram')
    ]));

    var videoTrack = el(ID.TrackEntry, concat([
      uintEl(ID.TrackNumber, 1), uintEl(ID.TrackUID, 1), uintEl(ID.TrackType, 1), uintEl(ID.FlagLacing, 0),
      strEl(ID.CodecID, opts.videoCodecId || 'V_VP9'),
      el(ID.Video, concat([uintEl(ID.PixelWidth, width), uintEl(ID.PixelHeight, height)]))
    ]));
    var trackParts = [videoTrack];
    if (audio && audio.chunks && audio.chunks.length) {
      var priv = audio.description && audio.description.length ? audio.description : opusHead(audio.channels || 2, audio.sampleRate || 48000);
      trackParts.push(el(ID.TrackEntry, concat([
        uintEl(ID.TrackNumber, 2), uintEl(ID.TrackUID, 2), uintEl(ID.TrackType, 2), uintEl(ID.FlagLacing, 0),
        strEl(ID.CodecID, 'A_OPUS'), el(ID.CodecPrivate, priv),
        el(ID.Audio, concat([floatEl(ID.SamplingFrequency, audio.sampleRate || 48000), uintEl(ID.Channels, audio.channels || 2)]))
      ])));
    }
    var tracks = el(ID.Tracks, concat(trackParts));
    var segment = el(ID.Segment, concat([info, tracks].concat(clusterEls)));
    var out = concat([ebml, segment]);
    return new Blob([out], { type: 'video/webm' });
  }

  /* ---------------- WebCodecs audio encoding (Opus) ---------------- */
  async function encodeAudio(url, start, end, abr, isCancelled) {
    if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return { error: 'unsupported' };
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return { error: 'unsupported' };
    var ab;
    try { ab = await (await fetch(url)).arrayBuffer(); } catch (e) { return { error: 'fetch' }; }
    var ac = null, decoded = null;
    try {
      ac = new AC();
      decoded = await ac.decodeAudioData(ab.slice(0));
    } catch (e) {
      try { if (ac) await ac.close(); } catch (er) {}
      return { error: 'decode' };
    }
    try { await ac.close(); } catch (e) {}
    if (isCancelled && isCancelled()) return { cancelled: true };
    var channels = Math.min(2, Math.max(1, decoded.numberOfChannels || 1));
    var sr = 48000;
    var clip = Math.max(0.05, end - start);
    var buf = decoded;
    try {
      var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (OAC) {
        var frames = Math.max(1, Math.ceil(clip * sr));
        var off = new OAC(channels, frames, sr);
        var src = off.createBufferSource();
        src.buffer = decoded;
        src.connect(off.destination);
        var offset = clamp(start, 0, Math.max(0, decoded.duration - 0.01));
        src.start(0, offset, Math.min(clip, Math.max(0.01, decoded.duration - offset)));
        buf = await off.startRendering();
      }
    } catch (e) { return { error: 'resample' }; }
    var cfg = { codec: 'opus', sampleRate: sr, numberOfChannels: channels, bitrate: Math.round(abr) };
    try {
      var sup = await AudioEncoder.isConfigSupported(cfg);
      if (sup && sup.supported === false) return { error: 'unsupported' };
    } catch (e) { return { error: 'unsupported' }; }
    var chunks = [], description = null, encErr = null;
    var enc = new AudioEncoder({
      output: function (chunk, meta) {
        if (meta && meta.decoderConfig && meta.decoderConfig.description && !description) {
          try { description = new Uint8Array(meta.decoderConfig.description.slice(0)); } catch (e) {}
        }
        var data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        chunks.push({ data: data, timestampUs: Math.max(0, chunk.timestamp), durationUs: chunk.duration || 0 });
      },
      error: function (e) { encErr = e; }
    });
    try { enc.configure(cfg); } catch (e) { return { error: 'unsupported' }; }
    var CH = Math.round(sr / 2);
    var len = buf.length;
    for (var pos = 0; pos < len; pos += CH) {
      if (isCancelled && isCancelled()) { try { enc.close(); } catch (e) {} return { cancelled: true }; }
      if (encErr) break;
      var n = Math.min(CH, len - pos);
      var planar = new Float32Array(n * channels);
      for (var ch = 0; ch < channels; ch++) {
        var cd = buf.getChannelData(Math.min(ch, buf.numberOfChannels - 1));
        planar.set(cd.subarray(pos, pos + n), ch * n);
      }
      var ad;
      try {
        ad = new AudioData({
          format: 'f32-planar', sampleRate: sr, numberOfFrames: n, numberOfChannels: channels,
          timestamp: Math.round((pos / sr) * 1e6), data: planar
        });
      } catch (e) { encErr = e; break; }
      try { enc.encode(ad); } catch (e) { encErr = e; }
      try { ad.close(); } catch (e) {}
      if (enc.encodeQueueSize > 8) await sleep(5);
    }
    try { await enc.flush(); } catch (e) { encErr = encErr || e; }
    try { enc.close(); } catch (e) {}
    if (encErr || !chunks.length) return { error: 'encode' };
    return { chunks: chunks, description: description, channels: channels, sampleRate: sr };
  }

  /* ---------------- WebCodecs video path ---------------- */
  async function encodeWebCodecs(o) {
    var dur = Math.max(0.05, o.end - o.start);
    var audio = null;
    if (!o.muted && o.audioHint) {
      audio = await encodeAudio(o.url, o.start, o.end, o.abr, o.isCancelled);
      if (audio && audio.cancelled) throw cancelledError();
      if (!audio || audio.error) {
        var ae = new Error('audio-fallback'); ae.code = 'audio-fallback'; throw ae;
      }
    }
    var v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', '');
    v.src = o.url;
    try {
      await new Promise(function (res, rej) {
        if (v.readyState >= 1 && v.videoWidth) return res();
        var done = false;
        var ok = function () { if (done) return; done = true; cleanup(); res(); };
        var bad = function () { if (done) return; done = true; cleanup(); rej(new Error('video-load')); };
        var cleanup = function () { v.removeEventListener('loadedmetadata', ok); v.removeEventListener('error', bad); clearTimeout(to); };
        var to = setTimeout(bad, 9000);
        v.addEventListener('loadedmetadata', ok); v.addEventListener('error', bad);
      });
      await seekVideo(v, o.start);
      var canvas = document.createElement('canvas');
      canvas.width = o.outW; canvas.height = o.outH;
      var ctx = canvas.getContext('2d', { alpha: false });
      var chunks = [], encErr = null;
      var encoder = new VideoEncoder({
        output: function (chunk) {
          if (!chunk.byteLength) return;
          var data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          chunks.push({ data: data, timestampUs: Math.max(0, chunk.timestamp), durationUs: chunk.duration || 0, keyframe: chunk.type === 'key' });
        },
        error: function (e) { encErr = e; }
      });
      try {
        encoder.configure({ codec: o.codecInfo.codec, width: o.outW, height: o.outH, bitrate: Math.round(o.vbr), framerate: o.fps, latencyMode: 'quality' });
      } catch (e) {
        var ce = new Error('codec-config'); ce.code = 'webcodecs-unsupported'; throw ce;
      }
      var totalFrames = Math.max(1, Math.round(dur * o.fps));
      var frameUs = Math.round(1e6 / o.fps);
      var keyEvery = Math.max(1, Math.round(o.fps * 2));
      try {
        for (var i = 0; i < totalFrames; i++) {
          if (o.isCancelled && o.isCancelled()) throw cancelledError();
          if (encErr) throw encErr;
          if (i > 0) {
            var t = Math.min(o.end - 0.001, o.start + i / o.fps);
            await seekVideo(v, t);
          }
          if (o.isCancelled && o.isCancelled()) throw cancelledError();
          try { ctx.drawImage(v, 0, 0, o.outW, o.outH); } catch (e) { throw e; }
          var frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameUs), duration: frameUs });
          try { encoder.encode(frame, { keyFrame: i === 0 || i % keyEvery === 0 }); }
          finally { try { frame.close(); } catch (e) {} }
          while (encoder.encodeQueueSize > 8 && !encErr) {
            if (o.isCancelled && o.isCancelled()) throw cancelledError();
            await sleep(4);
          }
          if (o.onProgress) o.onProgress(((i + 1) / totalFrames) * 0.92, { phase: 'video', frame: i + 1, totalFrames: totalFrames });
        }
        try { await encoder.flush(); } catch (e) { encErr = encErr || e; }
      } finally {
        try { encoder.close(); } catch (e) {}
      }
      if (encErr) throw encErr;
      if (!chunks.length) throw new Error('no-frames');
      if (o.isCancelled && o.isCancelled()) throw cancelledError();
      var blob = muxWebM({
        width: o.outW, height: o.outH, videoCodecId: o.codecInfo.cid, chunks: chunks,
        audio: audio ? { chunks: audio.chunks, description: audio.description, channels: audio.channels, sampleRate: audio.sampleRate } : null,
        durationMs: dur * 1000
      });
      if (o.onProgress) o.onProgress(1, { phase: 'done' });
      return { blob: blob, engine: 'webcodecs', codec: o.codecInfo.codec, hasAudio: !!audio, audioDropped: false };
    } finally {
      try { v.pause(); } catch (e) {}
      try { v.removeAttribute('src'); v.load(); } catch (e) {}
    }
  }

  /* ---------------- MediaRecorder honest fallback ---------------- */
  async function encodeMediaRecorder(o) {
    if (!window.MediaRecorder) { var ne = new Error('unsupported'); ne.code = 'unsupported'; throw ne; }
    var v = document.createElement('video');
    v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', '');
    v.src = o.url;
    v.muted = true;
    try {
      await new Promise(function (res, rej) {
        if (v.readyState >= 2) return res();
        var done = false;
        var ok = function () { if (done) return; done = true; cleanup(); res(); };
        var bad = function () { if (done) return; done = true; cleanup(); rej(new Error('video-load')); };
        var cleanup = function () { v.removeEventListener('loadeddata', ok); v.removeEventListener('error', bad); clearTimeout(to); };
        var to = setTimeout(bad, 9000);
        v.addEventListener('loadeddata', ok); v.addEventListener('error', bad);
      });
      await seekVideo(v, o.start);
      var canvas = document.createElement('canvas');
      canvas.width = o.outW; canvas.height = o.outH;
      var ctx = canvas.getContext('2d');
      var cstream = canvas.captureStream(o.fps);
      var ac = null, dest = null, muteAudio = true;
      if (!o.muted && o.audioHint && (window.AudioContext || window.webkitAudioContext)) {
        try {
          var AC = window.AudioContext || window.webkitAudioContext;
          ac = new AC();
          try { ac.resume(); } catch (er) {}
          var src = ac.createMediaElementSource(v);
          dest = ac.createMediaStreamDestination();
          src.connect(dest);
          v.muted = false;
          muteAudio = false;
        } catch (e) { ac = null; dest = null; v.muted = true; muteAudio = true; }
      }
      var tracks = cstream.getVideoTracks();
      if (dest) tracks = tracks.concat(dest.stream.getAudioTracks());
      var mixed = new MediaStream(tracks);
      var mime = 'video/webm';
      try {
        if (MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')) mime = 'video/webm;codecs=vp9,opus';
        else if (MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')) mime = 'video/webm;codecs=vp8,opus';
      } catch (e) {}
      var rec;
      try {
        rec = new MediaRecorder(mixed, { mimeType: mime, videoBitsPerSecond: Math.round(o.vbr), audioBitsPerSecond: Math.round(o.abr) });
      } catch (e) { var re = new Error('recorder-init'); re.code = 'recorder-init'; throw re; }
      var parts = [], recErr = null;
      rec.ondataavailable = function (e) { if (e.data && e.data.size) parts.push(e.data); };
      rec.onerror = function (e) { recErr = (e && e.error) || new Error('recorder-error'); };
      var stopped = new Promise(function (resolve) { rec.onstop = function () { resolve(); }; });
      var dur = Math.max(0.05, o.end - o.start);
      var raf = 0, cancelled = false;
      try {
        await v.play();
        rec.start(200);
        var draw = function () {
          if (cancelled) return;
          if (v.currentTime >= o.end - 0.01 || v.ended) { try { if (rec.state !== 'inactive') rec.stop(); } catch (e) {} return; }
          try { ctx.drawImage(v, 0, 0, o.outW, o.outH); } catch (e) {}
          if (o.onProgress) o.onProgress(clamp((v.currentTime - o.start) / dur, 0, 1) * 0.95, { phase: 'video' });
          raf = requestAnimationFrame(draw);
        };
        raf = requestAnimationFrame(draw);
        var watch = setInterval(function () {
          if (o.isCancelled && o.isCancelled() && !cancelled) {
            cancelled = true;
            try { if (rec.state !== 'inactive') rec.stop(); } catch (e) {}
          }
        }, 60);
        var safety = setTimeout(function () { try { if (rec.state !== 'inactive') rec.stop(); } catch (e) {} }, Math.max(3500, (dur + 4) * 1000));
        await stopped;
        clearInterval(watch); clearTimeout(safety); cancelAnimationFrame(raf);
        if ((o.isCancelled && o.isCancelled()) || cancelled) throw cancelledError();
        if (recErr) throw recErr;
        var blob = new Blob(parts, { type: 'video/webm' });
        if (!blob.size) throw new Error('empty-recording');
        if (o.onProgress) o.onProgress(1, { phase: 'done' });
        return { blob: blob, engine: 'mediarecorder', codec: mime, hasAudio: !muteAudio, audioDropped: !o.muted && o.audioHint && muteAudio };
      } finally {
        try { if (rec && rec.state !== 'inactive') rec.stop(); } catch (e) {}
        if (ac) { try { ac.close(); } catch (e) {} }
        try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
      }
    } catch (e) {
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch (er) {}
      throw e;
    }
  }

  /* ---------------- main editor ---------------- */
  async function open(file, onDone, opts) {
    opts = opts || {};
    if (!file || !/^video\//.test(String(file.type || '').toLowerCase())) {
      try { if (typeof toast === 'function') toast('فایل ویدیویی معتبر نیست', 'error'); } catch (e) {}
      return null;
    }
    if (typeof onDone !== 'function') onDone = function () {};
    var url = URL.createObjectURL(file);
    var caps = capabilities();
    var meta = { w: 640, h: 360, dur: 0, size: file.size || 0, name: file.name || 'video.mp4' };
    var state = {
      start: 0, end: 0, muted: false, coverTime: null, coverPoster: null,
      quality: '720', tool: null
    };
    var audioHint = true;
    var thumbs = [];
    var exporting = false, activeAbort = null, closed = false;
    var mainVideo = null;
    var raf = 0;

    var ov = document.createElement('div');
    ov.className = 'vde-ov';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'ویرایش ویدیو');
    ov.dir = 'rtl';
    ov.innerHTML = ''
      + '<div class="vde-modal">'
      +   '<div class="vde-top">'
      +     '<button type="button" class="vde-ib" id="vde-close" aria-label="بستن ویرایشگر">' + icon('x') + '</button>'
      +     '<div class="vde-top-ttl"><i data-lucide="film" class="icon"></i><span>ویرایش ویدیو</span><small id="vde-sub"></small></div>'
      +     '<button type="button" class="vde-ib vde-send" id="vde-ok" aria-label="خروجی و ارسال" title="خروجی و ارسال">' + icon('check') + '</button>'
      +   '</div>'
      +   '<div class="vde-stage">'
      +     '<div class="vde-vwrap">'
      +       '<video id="vde-video" playsinline preload="metadata"></video>'
      +       '<div class="vde-loading" id="vde-loading"><span>در حال بارگذاری ویدیو…</span></div>'
      +       '<div class="vde-coverbadge" id="vde-coverbadge" hidden></div>'
      +     '</div>'
      +     '<div class="vde-stagebar">'
      +       '<button type="button" class="vde-round" id="vde-play" aria-label="پخش">' + icon('play') + '</button>'
      +       '<span class="vde-time" id="vde-time">۰:۰۰ / ۰:۰۰</span>'
      +       '<button type="button" class="vde-round" id="vde-mutequick" aria-label="قطع صدا" aria-pressed="false">' + icon('volume-2') + '</button>'
      +     '</div>'
      +   '</div>'
      +   '<div class="vde-dock">'
      +     '<div class="vde-rail" id="vde-rail" role="toolbar" aria-label="ابزارهای ویرایش ویدیو"></div>'
      +     '<div class="vde-panel" id="vde-panel" hidden></div>'
      +   '</div>'
      + '</div>'
      + '<div class="vde-prog" id="vde-prog" hidden>'
      +   '<div class="vde-prog-card" role="status" aria-live="polite">'
      +     '<b id="vde-prog-title">فشرده‌سازی روی دستگاه</b>'
      +     '<small id="vde-prog-sub"></small>'
      +     '<div class="vde-prog-track"><i id="vde-prog-fill"></i></div>'
      +     '<span id="vde-prog-pct">۰٪</span>'
      +     '<div class="vde-prog-row"><span id="vde-prog-note"></span><button type="button" class="vde-cancel" id="vde-prog-cancel">لغو</button></div>'
      +   '</div>'
      + '</div>'
      + '<div class="vde-toast" id="vde-toast" role="status" aria-live="polite" hidden></div>';
    document.body.appendChild(ov);
    syncIcons(ov);

    var $id = function (id) { return ov.querySelector('#' + id); };
    var topClose = $id('vde-close'), okBtn = $id('vde-ok');
    var subEl = $id('vde-sub'), loadingEl = $id('vde-loading');
    var coverBadge = $id('vde-coverbadge');
    var playBtn = $id('vde-play'), timeEl = $id('vde-time'), muteQuick = $id('vde-mutequick');
    var rail = $id('vde-rail'), panel = $id('vde-panel');
    var prog = $id('vde-prog'), progSub = $id('vde-prog-sub'), progFill = $id('vde-prog-fill');
    var progPct = $id('vde-prog-pct'), progNote = $id('vde-prog-note'), progCancel = $id('vde-prog-cancel');
    var toastEl = $id('vde-toast');
    var toastTimer = null;
    function showToast(msg) {
      if (!toastEl) return;
      toastEl.textContent = msg || '';
      toastEl.hidden = !msg;
      try { clearTimeout(toastTimer); } catch (e) {}
      if (msg) toastTimer = setTimeout(function () { if (toastEl) toastEl.hidden = true; }, 2600);
    }

    mainVideo = $id('vde-video');
    mainVideo.playsInline = true;
    mainVideo.setAttribute('playsinline', '');
    mainVideo.preload = 'metadata';
    mainVideo.src = url;
    mainVideo.muted = state.muted;

    function updateSub() {
      if (!subEl) return;
      var dur = Math.max(0, state.end - state.start);
      var parts = [fa(meta.w) + '×' + fa(meta.h), fmtTime(dur) + ' ثانیه'];
      if (Math.abs(dur - meta.dur) > 0.05) parts.push('از ' + fmtTime(meta.dur));
      if (state.muted) parts.push('بی‌صدا');
      subEl.textContent = parts.join(' · ');
    }
    function updateTime() {
      if (!timeEl || !mainVideo) return;
      var cur = mainVideo.currentTime || 0;
      timeEl.textContent = fmtTime(cur) + ' / ' + fmtTime(state.end);
    }
    function updatePlayhead() {
      var ph = ov.querySelector('.vde-playhead');
      if (!ph || !meta.dur) return;
      var cur = mainVideo.currentTime || 0;
      ph.style.left = clamp(cur / meta.dur, 0, 1) * 100 + '%';
    }
    function setPlayingIcon() {
      if (!playBtn) return;
      var playing = !mainVideo.paused && !mainVideo.ended;
      playBtn.innerHTML = icon(playing ? 'pause' : 'play');
      playBtn.setAttribute('aria-label', playing ? 'توقف' : 'پخش');
      syncIcons(playBtn);
    }
    function updateMuteUi() {
      if (muteQuick) {
        muteQuick.innerHTML = icon(state.muted ? 'volume-x' : 'volume-2');
        muteQuick.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
        muteQuick.setAttribute('aria-label', state.muted ? 'بازگردانی صدا' : 'قطع صدا');
        muteQuick.classList.toggle('is-muted', !!state.muted);
        syncIcons(muteQuick);
      }
      if (mainVideo) mainVideo.muted = !!state.muted;
      updateSub();
      var tgl = ov.querySelector('#vde-muted-toggle');
      if (tgl) {
        tgl.checked = !!state.muted;
        var sw = tgl.closest('.vde-toggle');
        if (sw) sw.classList.toggle('on', !!state.muted);
      }
      var note = ov.querySelector('#vde-sound-state');
      if (note) note.textContent = state.muted ? 'صدا در خروجی حذف می‌شود' : 'صدای اصلی حفظ می‌شود';
      if (state.tool === 'quality') renderQuality();
    }
    function stopPlaying() {
      try { mainVideo.pause(); } catch (e) {}
      cancelAnimationFrame(raf);
      setPlayingIcon();
      updatePlayhead();
      updateTime();
    }
    function startPlayback() {
      if (!state.end || meta.dur <= 0) return;
      if (mainVideo.currentTime < state.start - 0.02 || mainVideo.currentTime >= state.end - 0.03) {
        try { mainVideo.currentTime = state.start; } catch (e) {}
      }
      mainVideo.play().then(function () { setPlayingIcon(); tick(); }).catch(function () { setPlayingIcon(); });
    }
    function tick() {
      if (closed) return;
      updatePlayhead();
      updateTime();
      if (!mainVideo.paused && !mainVideo.ended) {
        if (mainVideo.currentTime >= state.end - 0.02) {
          try { mainVideo.pause(); mainVideo.currentTime = state.end; } catch (e) {}
          setPlayingIcon();
          updateTime();
          updatePlayhead();
          return;
        }
        raf = requestAnimationFrame(tick);
      } else {
        setPlayingIcon();
      }
    }
    mainVideo.addEventListener('play', function () { setPlayingIcon(); tick(); });
    mainVideo.addEventListener('pause', function () { setPlayingIcon(); updateTime(); updatePlayhead(); });
    mainVideo.addEventListener('timeupdate', function () { updateTime(); updatePlayhead(); });
    mainVideo.addEventListener('loadedmetadata', function () {
      meta.w = mainVideo.videoWidth || meta.w;
      meta.h = mainVideo.videoHeight || meta.h;
      meta.dur = (isFinite(mainVideo.duration) && mainVideo.duration > 0) ? mainVideo.duration : 1;
      state.start = 0; state.end = meta.dur;
      if (loadingEl) loadingEl.hidden = true;
      updateSub(); updateTime(); updatePlayhead();
      if (state.tool === 'trim' || state.tool === 'cover' || state.tool === 'quality') openPanel(state.tool);
      if (!thumbs.length) {
        extractThumbs(url, meta.dur, 10).then(function (arr) {
          if (closed) return;
          thumbs = arr;
          var p = ov.querySelector('.vde-tl, .vde-coverstrip');
          if (p) {
            if (state.tool === 'trim') openPanel('trim');
            else if (state.tool === 'cover') openPanel('cover');
          }
        });
      }
      if (opts.startTool) openPanel(opts.startTool);
    });
    mainVideo.addEventListener('error', function () {
      if (loadingEl) loadingEl.hidden = true;
      showToast('خواندن ویدیو ناموفق بود');
    });
    mainVideo.addEventListener('click', function () {
      if (mainVideo.paused) startPlayback(); else stopPlaying();
    });
    playBtn.onclick = function () { if (mainVideo.paused) startPlayback(); else stopPlaying(); };
    muteQuick.onclick = function () { state.muted = !state.muted; updateMuteUi(); };

    /* ---------- rail ---------- */
    function renderRail() {
      rail.innerHTML = '';
      TOOLS.forEach(function (t) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'vde-tool' + (state.tool === t.id ? ' active' : '');
        b.dataset.tool = t.id;
        var iconName = t.id === 'sound' && state.muted ? 'volume-x' : t.icon;
        b.innerHTML = icon(iconName) + '<span>' + t.label + '</span>';
        b.setAttribute('aria-pressed', state.tool === t.id ? 'true' : 'false');
        b.onclick = function () {
          if (state.tool === t.id) closePanel(); else openPanel(t.id);
        };
        rail.appendChild(b);
      });
      syncIcons(rail);
    }
    function closePanel() {
      state.tool = null;
      panel.hidden = true;
      panel.innerHTML = '';
      panel.className = 'vde-panel';
      renderRail();
      updateSub();
    }
    function openPanel(tool) {
      if (exporting) return;
      if (!['trim', 'sound', 'cover', 'quality'].includes(tool)) { closePanel(); return; }
      state.tool = tool;
      stopPlaying();
      renderRail();
      panel.hidden = false;
      panel.className = 'vde-panel vde-panel-' + tool;
      panel.setAttribute('data-panel', tool);
      if (tool === 'trim') renderTrim();
      else if (tool === 'sound') renderSound();
      else if (tool === 'cover') renderCover();
      else if (tool === 'quality') renderQuality();
      updateSub();
    }

    /* ---------- trim panel ---------- */
    function renderTrim() {
      panel.innerHTML = '';
      if (!(meta.dur > 0)) { panel.textContent = 'در حال بارگذاری ویدیو…'; panel.className = 'vde-panel vde-panel-trim vde-loading-panel'; return; }
      var head = document.createElement('div');
      head.className = 'vde-row vde-between';
      var title = document.createElement('b'); title.className = 'vde-ptitle'; title.textContent = 'بازه نمایش';
      var durBadge = document.createElement('span'); durBadge.className = 'vde-val'; durBadge.id = 'vde-trim-dur';
      head.appendChild(title); head.appendChild(durBadge);

      var tl = document.createElement('div');
      tl.className = 'vde-tl';
      tl.setAttribute('role', 'group');
      tl.setAttribute('aria-label', 'تایم‌لاین برش ویدیو');
      var cells = document.createElement('div'); cells.className = 'vde-tl-cells';
      var n = Math.max(6, thumbs.length || 8);
      for (var i = 0; i < n; i++) {
        var cell = document.createElement('i');
        cell.className = 'vde-tl-cell';
        var th = thumbs.length ? thumbs[Math.min(thumbs.length - 1, Math.round(i * (thumbs.length - 1) / (n - 1)))] : null;
        if (th && th.url) cell.style.backgroundImage = 'url("' + th.url.replace(/"/g, '%22') + '")';
        cells.appendChild(cell);
      }
      var dimL = document.createElement('div'); dimL.className = 'vde-dim vde-dim-l';
      var dimR = document.createElement('div'); dimR.className = 'vde-dim vde-dim-r';
      var sel = document.createElement('div'); sel.className = 'vde-sel';
      var hL = document.createElement('button'); hL.type = 'button'; hL.className = 'vde-handle vde-handle-l'; hL.dataset.h = 'start';
      hL.setAttribute('aria-label', 'دستگیره شروع برش'); hL.innerHTML = '<span></span>';
      var hR = document.createElement('button'); hR.type = 'button'; hR.className = 'vde-handle vde-handle-r'; hR.dataset.h = 'end';
      hR.setAttribute('aria-label', 'دستگیره پایان برش'); hR.innerHTML = '<span></span>';
      var ph = document.createElement('div'); ph.className = 'vde-playhead';
      tl.appendChild(cells); tl.appendChild(dimL); tl.appendChild(dimR); tl.appendChild(sel); tl.appendChild(hL); tl.appendChild(hR); tl.appendChild(ph);

      var times = document.createElement('div');
      times.className = 'vde-row vde-between vde-times';
      var stLbl = document.createElement('span'); stLbl.id = 'vde-trim-start';
      var enLbl = document.createElement('span'); enLbl.id = 'vde-trim-end';
      times.appendChild(stLbl); times.appendChild(enLbl);

      var actions = document.createElement('div');
      actions.className = 'vde-row vde-btns';
      var reset = document.createElement('button'); reset.type = 'button'; reset.className = 'vde-btn'; reset.id = 'vde-trim-reset'; reset.textContent = 'بازنشانی بازه';
      var apply = document.createElement('button'); apply.type = 'button'; apply.className = 'vde-btn primary'; apply.id = 'vde-trim-apply'; apply.innerHTML = icon('check') + '<span>اعمال برش</span>';
      actions.appendChild(reset); actions.appendChild(apply);
      panel.appendChild(head); panel.appendChild(tl); panel.appendChild(times); panel.appendChild(actions);
      syncIcons(apply);

      var minLen = Math.min(Math.max(0.2, meta.dur * 0.03), 0.5);
      function sync() {
        var dur = Math.max(0, state.end - state.start);
        durBadge.textContent = fmtTime(dur, true) + ' ثانیه';
        stLbl.textContent = 'شروع ' + fmtTime(state.start, true);
        enLbl.textContent = 'پایان ' + fmtTime(state.end, true);
        hL.style.left = (state.start / meta.dur) * 100 + '%';
        hR.style.left = (state.end / meta.dur) * 100 + '%';
        hL.style.transform = 'none';
        hR.style.transform = 'translateX(-100%)';
        sel.style.left = (state.start / meta.dur) * 100 + '%';
        sel.style.width = ((state.end - state.start) / meta.dur) * 100 + '%';
        dimL.style.width = (state.start / meta.dur) * 100 + '%';
        dimR.style.width = ((meta.dur - state.end) / meta.dur) * 100 + '%';
        hL.setAttribute('aria-valuemin', '0');
        hL.setAttribute('aria-valuemax', String(Math.round(meta.dur * 10) / 10));
        hL.setAttribute('aria-valuenow', String(Math.round(state.start * 10) / 10));
        hR.setAttribute('aria-valuenow', String(Math.round(state.end * 10) / 10));
        updateSub();
        if (state.tool === 'trim') updatePlayhead();
      }
      var drag = null;
      function timeFromX(clientX) {
        var r = tl.getBoundingClientRect();
        return clamp((clientX - r.left) / Math.max(1, r.width), 0, 1) * meta.dur;
      }
      function onMove(e) {
        if (!drag) return;
        e.preventDefault();
        var t = timeFromX(e.clientX - (drag.offset || 0));
        if (drag.kind === 'start') {
          state.start = clamp(t, 0, state.end - minLen);
          try { mainVideo.currentTime = state.start; } catch (er) {}
        } else if (drag.kind === 'end') {
          state.end = clamp(t, state.start + minLen, meta.dur);
          try { mainVideo.currentTime = state.end; } catch (er) {}
        } else if (drag.kind === 'sel') {
          var len = drag.len;
          var s = clamp(t - drag.offset, 0, meta.dur - len);
          state.start = s; state.end = s + len;
          try { mainVideo.currentTime = state.start; } catch (er) {}
        } else if (drag.kind === 'seek') {
          try { mainVideo.currentTime = clamp(t, state.start, state.end); } catch (er) {}
        }
        sync(); updateTime(); updatePlayhead();
      }
      function onUp(e) {
        if (!drag) return;
        drag = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      }
      function beginDrag(kind, e, seekOffset) {
        e.preventDefault(); e.stopPropagation();
        stopPlaying();
        var rect0 = tl.getBoundingClientRect();
        var off = seekOffset != null ? seekOffset : 0;
        if (kind === 'start') off = e.clientX - (rect0.left + (state.start / meta.dur) * rect0.width);
        else if (kind === 'end') off = e.clientX - (rect0.left + (state.end / meta.dur) * rect0.width);
        drag = { kind: kind, offset: off, len: state.end - state.start };
        window.addEventListener('pointermove', onMove, { passive: false });
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      }
      hL.addEventListener('pointerdown', function (e) { beginDrag('start', e); });
      hR.addEventListener('pointerdown', function (e) { beginDrag('end', e); });
      sel.addEventListener('pointerdown', function (e) {
        var t = timeFromX(e.clientX);
        beginDrag('sel', e, t - state.start);
      });
      tl.addEventListener('pointerdown', function (e) {
        if (e.target.closest('.vde-handle') || e.target.closest('.vde-sel')) return;
        beginDrag('seek', e);
        onMove(e);
      });
      hL.addEventListener('keydown', function (e) {
        var step = e.shiftKey ? 0.5 : 0.1;
        if (e.key === 'ArrowLeft') { state.start = clamp(state.start - step, 0, state.end - minLen); sync(); try { mainVideo.currentTime = state.start; } catch (er) {} e.preventDefault(); }
        else if (e.key === 'ArrowRight') { state.start = clamp(state.start + step, 0, state.end - minLen); sync(); try { mainVideo.currentTime = state.start; } catch (er) {} e.preventDefault(); }
      });
      hR.addEventListener('keydown', function (e) {
        var step = e.shiftKey ? 0.5 : 0.1;
        if (e.key === 'ArrowLeft') { state.end = clamp(state.end - step, state.start + minLen, meta.dur); sync(); try { mainVideo.currentTime = state.end; } catch (er) {} e.preventDefault(); }
        else if (e.key === 'ArrowRight') { state.end = clamp(state.end + step, state.start + minLen, meta.dur); sync(); try { mainVideo.currentTime = state.end; } catch (er) {} e.preventDefault(); }
      });
      reset.onclick = function () {
        stopPlaying();
        state.start = 0; state.end = meta.dur;
        sync();
        try { mainVideo.currentTime = 0; } catch (e) {}
        updateTime(); updatePlayhead();
      };
      apply.onclick = function () { stopPlaying(); closePanel(); };
      sync();
    }

    /* ---------- sound panel ---------- */
    function renderSound() {
      panel.innerHTML = '';
      var label = document.createElement('label');
      label.className = 'vde-toggle' + (state.muted ? ' on' : '');
      label.innerHTML = '<span class="vde-toggle-txt"><b>قطع کامل صدا</b><small id="vde-sound-state"></small></span>'
        + '<input type="checkbox" id="vde-muted-toggle"' + (state.muted ? ' checked' : '') + '><i aria-hidden="true"></i>';
      var cb = label.querySelector('input');
      cb.onchange = function () { state.muted = !!cb.checked; updateMuteUi(); };
      var note = document.createElement('p');
      note.className = 'vde-note';
      note.innerHTML = icon('info') + '<span>' + (caps.audioEncoder || caps.mediaRecorder
        ? 'صدای اصلی در خروجی نگه داشته می‌شود؛ با قطع صدا، آهنگ ویدیو به‌طور کامل حذف می‌شود.'
        : 'این مرورگر امکان پردازش صدا را ندارد؛ خروجی بی‌صدا خواهد بود.') + '</span>';
      panel.appendChild(label); panel.appendChild(note);
      syncIcons(note);
      var st = panel.querySelector('#vde-sound-state');
      if (st) st.textContent = state.muted ? 'صدا در خروجی حذف می‌شود' : 'صدای اصلی حفظ می‌شود';
    }

    /* ---------- cover panel ---------- */
    function renderCover() {
      panel.innerHTML = '';
      var head = document.createElement('div');
      head.className = 'vde-row vde-between';
      var title = document.createElement('b'); title.className = 'vde-ptitle'; title.textContent = 'انتخاب کاور';
      var val = document.createElement('span'); val.className = 'vde-val'; val.id = 'vde-cover-time';
      val.textContent = state.coverTime != null ? fmtTime(state.coverTime) : 'خودکار (فریم اول)';
      head.appendChild(title); head.appendChild(val);
      var strip = document.createElement('div');
      strip.className = 'vde-coverstrip';
      strip.setAttribute('role', 'listbox');
      strip.setAttribute('aria-label', 'فریم‌های کاور');
      if (!thumbs.length) {
        var sk = document.createElement('div'); sk.className = 'vde-cover-empty'; sk.textContent = 'در حال ساخت فریم‌ها…';
        strip.appendChild(sk);
      } else {
        thumbs.forEach(function (th, idx) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'vde-cover' + (state.coverTime != null && Math.abs(th.t - state.coverTime) < 0.05 ? ' active' : '');
          b.dataset.t = String(th.t);
          b.setAttribute('role', 'option');
          b.setAttribute('aria-selected', b.classList.contains('active') ? 'true' : 'false');
          b.setAttribute('aria-label', 'کاور در ' + fmtTime(th.t));
          var im = document.createElement('img'); im.alt = ''; im.src = th.url || ''; b.appendChild(im);
          var sm = document.createElement('small'); sm.textContent = fmtTime(th.t, true) + ''; b.appendChild(sm);
          b.onclick = function () {
            state.coverTime = th.t;
            state.coverPoster = th.url || null;
            stopPlaying();
            try { mainVideo.currentTime = th.t; } catch (e) {}
            updateTime(); updatePlayhead();
            updateCoverBadge();
            renderCover();
            captureFrame(url, th.t, 640).then(function (d) {
              if (closed) return;
              if (state.coverTime != null && Math.abs(state.coverTime - th.t) < 0.05 && d) state.coverPoster = d;
            });
          };
          strip.appendChild(b);
        });
      }
      var row = document.createElement('div');
      row.className = 'vde-row vde-btns';
      var cur = document.createElement('button');
      cur.type = 'button'; cur.className = 'vde-btn'; cur.id = 'vde-cover-current';
      cur.innerHTML = icon('camera') + '<span>گرفتن از زمان فعلی</span>';
      cur.onclick = function () {
        stopPlaying();
        var t = mainVideo.currentTime || 0;
        state.coverTime = t;
        try {
          var sw = mainVideo.videoWidth || meta.w, sh = mainVideo.videoHeight || meta.h;
          var sc = Math.min(1, 640 / Math.max(1, sw));
          var c = document.createElement('canvas'); c.width = Math.max(2, Math.round(sw * sc)); c.height = Math.max(2, Math.round(sh * sc));
          c.getContext('2d').drawImage(mainVideo, 0, 0, c.width, c.height);
          state.coverPoster = c.toDataURL('image/jpeg', 0.84);
        } catch (e) {}
        updateCoverBadge(); renderCover();
      };
      row.appendChild(cur);
      var note = document.createElement('p');
      note.className = 'vde-note';
      note.innerHTML = icon('info') + '<span>کاور انتخاب‌شده در پیش‌نمایش ارسال نمایش داده می‌شود؛ داخل فایل ویدیو جاسازی نمی‌شود.</span>';
      panel.appendChild(head); panel.appendChild(strip); panel.appendChild(row); panel.appendChild(note);
      syncIcons(panel);
    }
    function updateCoverBadge() {
      if (!coverBadge) return;
      if (state.coverTime == null) { coverBadge.hidden = true; coverBadge.innerHTML = ''; return; }
      coverBadge.hidden = false;
      coverBadge.innerHTML = '';
      if (state.coverPoster) {
        var im = document.createElement('img'); im.alt = ''; im.src = state.coverPoster; coverBadge.appendChild(im);
      }
      var sp = document.createElement('span'); sp.textContent = 'کاور ' + fmtTime(state.coverTime, true); coverBadge.appendChild(sp);
    }

    /* ---------- quality panel ---------- */
    function engineLabel() {
      if (caps.webcodecs) return 'WebCodecs (روی دستگاه)';
      if (caps.mediaRecorder) return 'ضبط مرورگر (جایگزین صادق)';
      return 'پشتیبانی نمی‌شود';
    }
    function renderQuality() {
      panel.innerHTML = '';
      if (!(meta.dur > 0)) { panel.textContent = 'در حال بارگذاری ویدیو…'; panel.className = 'vde-panel vde-panel-quality vde-loading-panel'; return; }
      var head = document.createElement('div');
      head.className = 'vde-row vde-between';
      var title = document.createElement('b'); title.className = 'vde-ptitle'; title.textContent = 'کیفیت خروجی';
      var eng = document.createElement('span'); eng.className = 'vde-val'; eng.id = 'vde-engine'; eng.textContent = engineLabel();
      head.appendChild(title); head.appendChild(eng);
      var list = document.createElement('div');
      list.className = 'vde-quals';
      PRESETS.forEach(function (p) {
        var est = estimate(p, state, meta);
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'vde-quality' + (state.quality === p.id ? ' active' : '');
        b.dataset.q = p.id;
        b.setAttribute('aria-pressed', state.quality === p.id ? 'true' : 'false');
        var clamped = p.id !== 'orig' && (est.w < meta.w || est.h < meta.h) && Math.max(est.w, est.h) < p.short;
        var srcShort = Math.min(meta.w, meta.h);
        var noUpscale = p.id !== 'orig' && Number(p.id) > srcShort;
        var desc = p.id === 'orig'
          ? (est.passthrough ? 'فایل اصلی بدون تغییر' : 'اندازه اصلی منبع · بازکدگذاری')
          : fa(est.w) + '×' + fa(est.h) + ' · ' + (noUpscale ? 'بدون بزرگ‌نمایی' : 'ویدیو + صدا');
        var sizeTxt = (est.exact ? '' : '~') + fmtBytes(est.bytes);
        b.innerHTML = '<span class="vde-qdot"></span>'
          + '<span class="vde-qmeta"><b>' + p.label + '</b><small>' + desc + '</small></span>'
          + '<span class="vde-qsize">' + sizeTxt + '</span>';
        b.onclick = function () {
          state.quality = p.id;
          updateSub();
          renderQuality();
        };
        list.appendChild(b);
      });
      var note = document.createElement('p');
      note.className = 'vde-note';
      note.innerHTML = icon('shield') + '<span>فشرده‌سازی کاملاً روی دستگاه انجام می‌شود. اگر WebCodecs در دسترس یا سازگار نباشد، ضبط مرورگر به‌کار می‌رود و در گزارش خروجی صادقانه اعلام می‌شود.</span>';
      var big = document.createElement('button');
      big.type = 'button'; big.className = 'vde-bigbtn'; big.id = 'vde-export-btn';
      var preset = PRESETS.filter(function (p) { return p.id === state.quality; })[0] || PRESETS[1];
      var estNow = estimate(preset, state, meta);
      big.innerHTML = icon('check') + '<span>' + (estNow.passthrough ? 'خروجی اصلی' : 'خروجی و ارسال') + '</span>';
      big.onclick = function () { runExport(); };
      panel.appendChild(head); panel.appendChild(list); panel.appendChild(note); panel.appendChild(big);
      syncIcons(panel);
    }

    /* ---------- export ---------- */
    function showProg(sub, note) {
      prog.hidden = false;
      progCancel.disabled = false;
      progSub.textContent = sub || '';
      progNote.textContent = note || '';
      progFill.style.width = '0%';
      progPct.textContent = '۰٪';
    }
    function hideProg() { prog.hidden = true; }
    function setProgress(frac, info) {
      var pct = clamp(frac, 0, 1);
      progFill.style.width = Math.round(pct * 100) + '%';
      progPct.textContent = fa(Math.round(pct * 100)) + '٪';
      if (info && info.phase === 'video' && info.frame && info.totalFrames) {
        progNote.textContent = 'فریم ' + fa(info.frame) + ' از ' + fa(info.totalFrames);
      } else if (pct >= 1) {
        progNote.textContent = 'تکمیل شد';
      }
    }
    function finishExport(blob, nm, metaOut) {
      if (closed) return;
      closed = true;
      try { activeAbort = null; } catch (e) {}
      document.removeEventListener('keydown', onKey, true);
      try { mainVideo.pause(); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
      ov.remove();
      try { document.body.classList.remove('vde-open'); } catch (e) {}
      try { onDone(blob, nm, metaOut); } catch (e) { console.error(e); }
    }
    function close() {
      if (exporting) return;
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      try { mainVideo.pause(); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
      ov.remove();
      try { document.body.classList.remove('vde-open'); } catch (e) {}
      if (typeof opts.onCancel === 'function') { try { opts.onCancel(); } catch (e) {} }
    }
    async function runExport() {
      if (exporting || closed) return;
      if (!(meta.dur > 0)) { showToast('ویدیو هنوز آماده نیست'); return; }
      try { await audioHintReady; } catch (e) {}
      var preset = PRESETS.filter(function (p) { return p.id === state.quality; })[0] || PRESETS[1];
      var est = estimate(preset, state, meta);
      if (est.passthrough) {
        var base0 = String(meta.name || 'video').replace(/\.[^.]+$/, '');
        var ext0 = (String(meta.name || '').match(/\.([A-Za-z0-9]+)$/) || ['', 'mp4'])[1].toLowerCase();
        var nm0 = base0 + '-edited.' + ext0;
        var meta0 = {
          quality: 'orig', width: meta.w, height: meta.h, duration: meta.dur,
          trimStart: 0, trimEnd: meta.dur, muted: false,
          coverTime: state.coverTime, coverPoster: state.coverPoster || null,
          engine: 'passthrough', codec: null, fallbackReason: '', asFile: false, estimated: false,
          originalSize: file.size, outputSize: file.size, mime: file.type || 'video/mp4'
        };
        finishExport(file, nm0, meta0);
        return;
      }
      stopPlaying();
      exporting = true;
      activeAbort = { cancelled: false };
      var abort = activeAbort;
      var isCancelled = function () { return !!(abort && abort.cancelled); };
      okBtn.disabled = true; topClose.disabled = true;
      var dur = Math.max(0.05, state.end - state.start);
      var fps = dur > 60 ? 15 : (dur > 30 ? 20 : 24);
      var common = {
        url: url, start: state.start, end: state.end, outW: est.w, outH: est.h,
        vbr: est.vbr || preset.vbr, abr: preset.abr, muted: !!state.muted,
        audioHint: audioHint, fps: fps, isCancelled: isCancelled,
        onProgress: function (p, info) { setProgress(p, info); }
      };
      var engineName = caps.webcodecs ? 'WebCodecs' : (caps.mediaRecorder ? 'ضبط مرورگر (جایگزین)' : 'ناموجود');
      showProg(engineName + ' · ' + preset.label + ' · ' + fa(est.w) + '×' + fa(est.h), 'در حال آماده‌سازی…');
      var t0 = Date.now();
      try {
        var result = null;
        var fallbackReason = '';
        if (caps.webcodecs) {
          try {
            var codecInfo = await pickCodec(est.w, est.h, common.vbr, fps);
            if (!codecInfo) { var ce = new Error('codec'); ce.code = 'webcodecs-unsupported'; throw ce; }
            result = await encodeWebCodecs(Object.assign({}, common, { codecInfo: codecInfo }));
          } catch (e) {
            if (e && e.code === 'cancelled') throw e;
            if (isCancelled()) throw cancelledError();
            if (caps.mediaRecorder) {
              fallbackReason = (e && (e.code || e.message)) || 'webcodecs-failed';
              result = null;
            } else throw e;
          }
        }
        if (!result) {
          if (!caps.mediaRecorder) { var ne = new Error('unsupported'); ne.code = 'unsupported'; throw ne; }
          if (isCancelled()) throw cancelledError();
          showProg('ضبط مرورگر (جایگزین صادق) · ' + preset.label, 'در حال آماده‌سازی…');
          result = await encodeMediaRecorder(common);
          result.fallbackReason = fallbackReason || 'webcodecs-unavailable';
        }
        if (isCancelled()) throw cancelledError();
        var base = String(meta.name || 'video').replace(/\.[^.]+$/, '');
        var nm = base + '-edited.webm';
        var finalMeta = {
          quality: state.quality, width: est.w, height: est.h, duration: dur,
          trimStart: state.start, trimEnd: state.end, muted: !!state.muted,
          coverTime: state.coverTime, coverPoster: state.coverPoster || null,
          engine: result.engine, codec: result.codec || null, fallbackReason: result.fallbackReason || '',
          hasAudio: !!result.hasAudio, audioDropped: !!result.audioDropped,
          asFile: false, estimated: false, originalSize: file.size, outputSize: result.blob.size,
          mime: 'video/webm', elapsedMs: Date.now() - t0
        };
        setProgress(1, { phase: 'done' });
        exporting = false; activeAbort = null;
        finishExport(result.blob, nm, finalMeta);
      } catch (e) {
        exporting = false; activeAbort = null;
        okBtn.disabled = false; topClose.disabled = false;
        hideProg();
        if (e && e.code === 'cancelled') {
          showToast('لغو شد');
          if (state.tool === 'quality') renderQuality();
          return;
        }
        var msg = (e && e.code === 'unsupported') ? 'مرورگر از WebCodecs و ضبط ویدیو پشتیبانی نمی‌کند'
          : (e && e.message ? ('فشرده‌سازی ناموفق بود — ' + e.message) : 'فشرده‌سازی ناموفق بود');
        showToast(msg);
        if (typeof toast === 'function') { try { toast(msg, 'error'); } catch (er) {} }
      }
    }
    progCancel.onclick = function () {
      if (activeAbort) activeAbort.cancelled = true;
      progNote.textContent = 'در حال لغو…';
      progCancel.disabled = true;
    };

    /* ---------- global keys ---------- */
    function onKey(e) {
      if (closed) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (exporting) { if (activeAbort) activeAbort.cancelled = true; return; }
        if (state.tool) closePanel(); else close();
      }
    }
    document.addEventListener('keydown', onKey, true);
    document.body.classList.add('vde-open');
    topClose.onclick = function () { if (!exporting) close(); };
    okBtn.onclick = function () { runExport(); };
    ov.addEventListener('mousedown', function (e) { if (e.target === ov && !exporting) close(); });
    ov.addEventListener('pointerdown', function (e) { if (e.target === ov && !exporting) close(); });

    renderRail();
    updateMuteUi();
    updateSub();

    var audioHintReady = hasAudioHint(file).then(function (h) {
      audioHint = !!h;
      if (state.tool === 'sound') renderSound();
      if (state.tool === 'quality') renderQuality();
    });

    /* Wait briefly for metadata so the caller's await gives a ready editor;
       the DOM is already interactive and metadata handler finishes setup. */
    try {
      if (opts.startTool) openPanel(opts.startTool);
    } catch (e) {}
    return { close: close };
  }

  window.VXVideoEditor = {
    open: open,
    capabilities: capabilities,
    presets: PRESETS,
    estimate: estimate,
    outSize: outSize,
    muxWebM: muxWebM
  };
})();
