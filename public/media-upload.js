'use strict';
/* Stage 22 item 5 — direct-to-object-storage media uploads.
   - Server issues short-lived presigned PUT URLs (single) or multipart upload
     sessions (large files, 5–8 MB chunks; default 6 MB).
   - Magic bytes are read in the browser and checked by the server BEFORE
     signing, then checked again on the stored object after upload.
   - Progress, cancel and resume (localStorage + server ListParts) are supported.
   - When the server has no S3/R2 configured (mode: 'local') or is temporarily
     unreachable, the old authenticated /api/upload path is used as fallback.
   This file only handles transport; the server owns validation, quotas and
   private access control. */
(function () {
  var CHUNK_MIN = 5 * 1024 * 1024;
  var CHUNK_MAX = 8 * 1024 * 1024;
  var DEFAULT_CHUNK = 6 * 1024 * 1024;
  var SESSION_PREFIX = 'vx-media-upload:';

  function cleanMime(m) { return String(m || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream'; }
  function cancelledError() {
    var e = new Error('cancelled');
    e.code = 'cancelled';
    e.cancelled = true;
    return e;
  }
  function netError(message, status, data) {
    var e = new Error(message || 'network error');
    e.code = 'network';
    e.status = status || 0;
    e.data = data || null;
    return e;
  }
  function apiError(message, status, data) {
    var e = new Error(message || 'upload failed');
    e.code = 'api';
    e.status = status || 0;
    e.data = data || null;
    return e;
  }

  function bytesToBase64(buf) {
    var bytes = new Uint8Array(buf || new ArrayBuffer(0));
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    try { return btoa(bin); } catch (e) { return ''; }
  }
  function readMagic(file) {
    if (!file || typeof file.slice !== 'function') return Promise.resolve('');
    var slice = file.slice(0, 16);
    if (typeof slice.arrayBuffer === 'function') {
      return slice.arrayBuffer().then(bytesToBase64).catch(function () { return ''; });
    }
    return new Promise(function (resolve) {
      try {
        var fr = new FileReader();
        fr.onload = function () { resolve(bytesToBase64(fr.result)); };
        fr.onerror = function () { resolve(''); };
        fr.readAsArrayBuffer(slice);
      } catch (e) { resolve(''); }
    });
  }

  function storageKey(name, file, mime, roomId) {
    var fingerprint = [name || '', file.size || 0, file.lastModified || 0, mime || '', roomId || ''].join('|');
    return SESSION_PREFIX + fingerprint;
  }
  function loadSession(key) {
    try {
      var raw = window.localStorage.getItem(key);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : null;
    } catch (e) { return null; }
  }
  function saveSession(key, data) {
    try { window.localStorage.setItem(key, JSON.stringify(data)); } catch (e) {}
  }
  function clearSession(key) {
    if (!key) return;
    try { window.localStorage.removeItem(key); } catch (e) {}
  }

  function apiJson(method, url, token, body) {
    var headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
    var opts = { method: method, headers: headers, credentials: 'same-origin' };
    if (body !== undefined && body !== null) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function (res) {
      return res.text().then(function (txt) {
        var data = {};
        try { data = txt ? JSON.parse(txt) : {}; } catch (e) { data = { error: txt.slice(0, 160) }; }
        if (!res.ok) {
          var err = apiError(data.error || ('HTTP ' + res.status), res.status, data);
          throw err;
        }
        return data;
      });
    }, function (e) { throw netError((e && e.message) || 'network error', 0, null); });
  }

  function legacyUpload(file, name, opts, onProgress, control) {
    return new Promise(function (resolve, reject) {
      if (!file || !file.size) return reject(apiError('empty file', 400));
      var fd = new FormData();
      fd.append('file', file, name || file.name || 'file');
      if (opts.roomId) fd.append('roomId', opts.roomId);
      var xhr = new XMLHttpRequest();
      control.abort = function () { try { xhr.abort(); } catch (e) {} };
      xhr.open('POST', '/api/upload');
      if (opts.token) xhr.setRequestHeader('Authorization', 'Bearer ' + opts.token);
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) {
          var frac = e.total ? (e.loaded / e.total) : 0;
          onProgress(frac, { percent: frac * 100, loaded: e.loaded, total: e.total, mode: 'fallback' });
        }
      };
      xhr.onload = function () {
        var d = {};
        try { d = JSON.parse(xhr.responseText || '{}'); } catch (e) { d = {}; }
        if (!xhr.status || xhr.status >= 400 || !d.url) {
          return reject(apiError(d.error || 'upload failed', xhr.status || 0, d));
        }
        var u = String(d.url);
        var selfAbs = location.origin + '/uploads/';
        if (u.indexOf(selfAbs) === 0) u = u.slice(location.origin.length);
        resolve({
          url: u, size: d.size || file.size, mime: d.mime || cleanMime(file.type),
          kind: d.kind, name: d.name || name || 'file', storage: 'local', fallback: true,
        });
      };
      xhr.onerror = function () { reject(netError('upload network error', 0)); };
      xhr.onabort = function () { reject(cancelledError()); };
      xhr.send(fd);
    });
  }

  function xhrPut(url, body, headers, onProgress, control) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      control.abort = function () { try { xhr.abort(); } catch (e) {} };
      xhr.open('PUT', url, true);
      Object.keys(headers || {}).forEach(function (k) {
        if (headers[k] !== undefined && headers[k] !== null) xhr.setRequestHeader(k, headers[k]);
      });
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) onProgress(e.loaded, e.total);
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve({ status: xhr.status, etag: xhr.getResponseHeader('ETag') || '' });
        } else {
          reject(apiError('storage upload failed (' + xhr.status + ')', xhr.status));
        }
      };
      xhr.onerror = function () { reject(netError('storage network error', 0)); };
      xhr.onabort = function () { reject(cancelledError()); };
      try { xhr.send(body); } catch (e) { reject(netError(e && e.message, 0)); }
    });
  }

  function deleteControlRef(control) {
    if (control && control.abort) { try { control.abort(); } catch (e) {} }
  }

  function upload(opts) {
    opts = opts || {};
    var file = opts.file || opts.blob;
    var name = opts.name || (file && file.name) || 'file';
    var mime = cleanMime(opts.mime || (file && file.type) || 'application/octet-stream');
    var token = opts.token || '';
    var roomId = opts.roomId || '';
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};
    var allowFallback = opts.fallback !== false;
    var control = {
      cancelled: false, abort: null, mediaId: null, uploadId: null, mode: null, sessionKey: null,
      async cancel() {
        if (control.cancelled) return;
        control.cancelled = true;
        deleteControlRef(control);
        if (control.sessionKey) clearSession(control.sessionKey);
        if (control.mediaId && control.mode && control.mode !== 'local') {
          try {
            await apiJson('POST', '/api/media/upload/cancel', token, {
              mediaId: control.mediaId, uploadId: control.uploadId || undefined,
            });
          } catch (e) {}
        }
      },
    };
    if (opts.signal) {
      try {
        if (opts.signal.aborted) control.cancelled = true;
        else opts.signal.addEventListener('abort', function () { control.cancel(); }, { once: true });
      } catch (e) {}
    }

    async function run() {
      if (!file || !file.size) throw apiError('empty file', 400);
      if (control.cancelled) throw cancelledError();
      var key = storageKey(name, file, mime, roomId);
      var init = null;
      var resumed = false;

      // Resume a previous multipart session if the server still knows it.
      var saved = loadSession(key);
      if (saved && saved.mediaId && saved.mode === 'multipart' && saved.size === file.size) {
        try {
          var st = await apiJson('GET', '/api/media/upload/status?mediaId=' + encodeURIComponent(saved.mediaId), token, null);
          if (st && st.ok && st.mode === 'multipart' && st.size === file.size) {
            // Prefer the server's ListParts, but never lose parts the client
            // already uploaded if ListParts is unsupported/hidden.
            var mergedParts = {};
            (Array.isArray(saved.parts) ? saved.parts : []).forEach(function (p) {
              if (p && p.PartNumber >= 1 && p.ETag) mergedParts[p.PartNumber] = p;
            });
            if (Array.isArray(saved.parts) === false && saved.parts && typeof saved.parts === 'object') {
              Object.keys(saved.parts).forEach(function (k) {
                var p = saved.parts[k];
                if (p && p.PartNumber >= 1 && p.ETag) mergedParts[p.PartNumber] = p;
              });
            }
            (Array.isArray(st.parts) ? st.parts : []).forEach(function (p) {
              if (p && p.PartNumber >= 1 && p.ETag) mergedParts[p.PartNumber] = p;
            });
            init = {
              ok: true, mode: 'multipart', mediaId: st.mediaId, key: st.key, filename: st.filename,
              uploadId: st.uploadId, partSize: st.partSize, totalParts: st.totalParts,
              parts: Object.keys(mergedParts).map(function (k) { return mergedParts[k]; }), resumed: true,
            };
            resumed = true;
          }
        } catch (e) {
          if (e && e.status === 404) clearSession(key);
          else if (e && e.code === 'network' && allowFallback) {
            // Server unreachable: legacy upload has the same network fate, let it try.
            return legacyUpload(file, name, opts, onProgress, control);
          }
        }
        if (!resumed) clearSession(key);
      }

      if (!init) {
        if (control.cancelled) throw cancelledError();
        var magic = await readMagic(file);
        try {
          init = await apiJson('POST', '/api/media/upload/init', token, {
            mime: mime, size: file.size, filename: name, roomId: roomId, magic: magic,
          });
        } catch (e) {
          if (e && e.code === 'network' && allowFallback) {
            return legacyUpload(file, name, opts, onProgress, control);
          }
          if (e && e.status >= 500 && allowFallback) {
            return legacyUpload(file, name, opts, onProgress, control);
          }
          throw e;
        }
      }

      if (!init || init.mode === 'local' || init.fallback) {
        return legacyUpload(file, name, opts, onProgress, control);
      }
      if (init.mode !== 'single' && init.mode !== 'multipart') {
        throw apiError('unsupported upload mode', 500, init);
      }

      control.mediaId = init.mediaId;
      control.mode = init.mode;
      control.uploadId = init.uploadId || null;
      control.sessionKey = key;

      if (init.mode === 'single') {
        saveSession(key, {
          mediaId: init.mediaId, mode: 'single', size: file.size, mime: mime, roomId: roomId,
          key: init.key, filename: init.filename,
        });
        try {
          var buf = await file.arrayBuffer();
          if (control.cancelled) throw cancelledError();
          await xhrPut(init.uploadUrl, buf, Object.assign({}, init.headers || { 'Content-Type': mime }), function (loaded, total) {
            var frac = total ? Math.min(1, loaded / total) : 0;
            onProgress(frac, { percent: frac * 100, loaded: loaded, total: total, mode: 'single' });
          }, control);
          if (control.cancelled) throw cancelledError();
          var done = await apiJson('POST', '/api/media/upload/complete', token, {
            mediaId: init.mediaId, key: init.key, filename: init.filename, mime: mime, size: file.size,
          });
          clearSession(key);
          return Object.assign({ storage: 's3' }, done);
        } catch (e) {
          if (e && (e.code === 'cancelled' || control.cancelled)) {
            clearSession(key);
            await control.cancel();
            throw cancelledError();
          }
          if (e && e.code === 'network' && allowFallback) {
            try { await apiJson('POST', '/api/media/upload/cancel', token, { mediaId: init.mediaId }); } catch (e2) {}
            clearSession(key);
            return legacyUpload(file, name, opts, onProgress, control);
          }
          throw e;
        }
      }

      // ---- multipart (large file) ----
      var partSize = Number(init.partSize) || DEFAULT_CHUNK;
      var totalParts = Number(init.totalParts) || Math.ceil(file.size / partSize);
      var uploadId = init.uploadId;
      var parts = {};
      (Array.isArray(init.parts) ? init.parts : []).forEach(function (p) {
        if (p && p.PartNumber >= 1 && p.ETag) {
          parts[p.PartNumber] = { PartNumber: Number(p.PartNumber), ETag: String(p.ETag), Size: Number(p.Size) || 0 };
        }
      });
      saveSession(key, {
        mediaId: init.mediaId, mode: 'multipart', size: file.size, mime: mime, roomId: roomId,
        key: init.key, filename: init.filename, uploadId: uploadId, partSize: partSize,
        totalParts: totalParts, parts: parts,
      });
      var completedBytes = 0;
      Object.keys(parts).forEach(function (pn) {
        var idx = Number(pn) - 1;
        completedBytes += parts[pn].Size || Math.max(0, Math.min(partSize, file.size - idx * partSize));
      });

      async function uploadPartOnce(partNumber) {
        var presign = await apiJson('POST', '/api/media/upload/part', token, {
          mediaId: init.mediaId, uploadId: uploadId, partNumber: partNumber,
        });
        if (!presign || !presign.url) throw apiError('part presign failed', 502, presign);
        var start = (partNumber - 1) * partSize;
        var end = Math.min(file.size, start + partSize);
        var chunk = await file.slice(start, end).arrayBuffer();
        if (control.cancelled) throw cancelledError();
        var put = await xhrPut(presign.url, chunk, {}, function (loaded, total) {
          var overall = completedBytes + Math.min(loaded, end - start);
          var frac = file.size ? Math.min(1, overall / file.size) : 0;
          onProgress(frac, {
            percent: frac * 100, loaded: overall, total: file.size,
            mode: 'multipart', partNumber: partNumber, totalParts: totalParts,
          });
        }, control);
        var etag = put.etag;
        if (!etag) {
          // Some CORS policies hide ETag; ask the server (ListParts) instead.
          try {
            var st2 = await apiJson('GET', '/api/media/upload/status?mediaId=' + encodeURIComponent(init.mediaId), token, null);
            var found = (st2.parts || []).find(function (p) { return Number(p.PartNumber) === Number(partNumber); });
            if (found && found.ETag) etag = found.ETag;
          } catch (e) {}
        }
        if (!etag) throw apiError('missing part ETag', 502);
        var rec = { PartNumber: partNumber, ETag: String(etag), Size: end - start };
        parts[partNumber] = rec;
        completedBytes += rec.Size;
        saveSession(key, {
          mediaId: init.mediaId, mode: 'multipart', size: file.size, mime: mime, roomId: roomId,
          key: init.key, filename: init.filename, uploadId: uploadId, partSize: partSize,
          totalParts: totalParts, parts: parts,
        });
      }

      try {
        for (var pn = 1; pn <= totalParts; pn++) {
          if (control.cancelled) throw cancelledError();
          if (parts[pn]) continue;
          var attempts = 0;
          for (;;) {
            attempts++;
            try { await uploadPartOnce(pn); break; }
            catch (pe) {
              if (pe && (pe.code === 'cancelled' || control.cancelled)) throw cancelledError();
              if (pe && pe.status === 400 && attempts >= 1) throw pe;
              if (attempts >= 3 || (pe && pe.status >= 400 && pe.status < 500)) throw pe;
              await new Promise(function (r) { setTimeout(r, 250 * attempts); });
            }
          }
        }
        if (control.cancelled) throw cancelledError();
        var partList = Object.keys(parts).map(function (k) { return parts[k]; })
          .filter(function (p) { return p && p.PartNumber && p.ETag; })
          .sort(function (a, b) { return a.PartNumber - b.PartNumber; })
          .map(function (p) { return { PartNumber: p.PartNumber, ETag: p.ETag }; });
        if (partList.length !== totalParts) throw apiError('incomplete parts', 400);
        var final = await apiJson('POST', '/api/media/upload/complete', token, {
          mediaId: init.mediaId, key: init.key, filename: init.filename, mime: mime, size: file.size,
          parts: partList,
        });
        clearSession(key);
        return Object.assign({ storage: 's3' }, final);
      } catch (e) {
        if (e && (e.code === 'cancelled' || control.cancelled)) {
          clearSession(key);
          await control.cancel();
          throw cancelledError();
        }
        // Network interruptions keep the session so a retry resumes completed parts.
        if (e && e.code === 'network') {
          e.resumable = true;
          throw e;
        }
        clearSession(key);
        throw e;
      }
    }

    var promise = run();
    promise.cancel = function () { return control.cancel(); };
    promise.control = control;
    if (typeof opts.onControl === 'function') {
      try { opts.onControl({ cancel: function () { return control.cancel(); }, control: control }); } catch (e) {}
    }
    return promise;
  }

  window.VXMediaUpload = {
    upload: upload,
    legacyUpload: legacyUpload,
    cleanupLegacyXhr: deleteControlRef,
    config: { chunkMin: CHUNK_MIN, chunkMax: CHUNK_MAX, defaultChunk: DEFAULT_CHUNK },
    _internal: { storageKey: storageKey, readMagic: readMagic, cleanMime: cleanMime },
  };
})();
