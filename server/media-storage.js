'use strict';
/* Stage 22 item 5 — abstract media storage layer.
   Drivers:
     - local: filesystem under public/uploads (development / fallback)
     - s3:    any S3-compatible object store (Cloudflare R2, MinIO, s3rver)
   Config comes from env (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY /
   R2_BUCKET, optional R2_ENDPOINT / R2_FORCE_PATH_STYLE, PUBLIC_MEDIA_BASE).
   PUBLIC_MEDIA_BASE is recorded for operator compatibility but private media is
   NEVER handed out as a public URL — downloads go through signed links. */

const fs = require('fs');
const path = require('path');
const {
  S3Client, HeadBucketCommand, HeadObjectCommand, GetObjectCommand, PutObjectCommand,
  DeleteObjectCommand, CreateMultipartUploadCommand, UploadPartCommand,
  CompleteMultipartUploadCommand, AbortMultipartUploadCommand, ListPartsCommand,
  ListObjectsV2Command,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

function envTrim(v) { return String(v == null ? '' : v).trim(); }
function boolEnv(v) { return ['1', 'true', 'yes', 'on'].includes(envTrim(v).toLowerCase()); }
function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }
function safeRel(key) {
  const rel = String(key || '').replace(/^\/+/, '').replace(/^uploads\/+/, '');
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.includes('/')) return path.basename(rel || '');
  return rel;
}
function isNotFound(e) {
  const code = String((e && (e.name || e.Code || e.code)) || '');
  const status = Number(e && e.$metadata && e.$metadata.httpStatusCode);
  return status === 404 || /NotFound|NoSuchKey|NoSuchUpload/i.test(code);
}

function createMediaStorage(opts) {
  opts = opts || {};
  const env = opts.env || process.env;
  const uploadDir = opts.uploadDir || path.join(__dirname, '..', 'public', 'uploads');
  const accountId = envTrim(env.R2_ACCOUNT_ID);
  const accessKeyId = envTrim(env.R2_ACCESS_KEY_ID);
  const secretAccessKey = envTrim(env.R2_SECRET_ACCESS_KEY);
  const bucket = envTrim(env.R2_BUCKET);
  const rawDriver = envTrim(env.MEDIA_STORAGE_DRIVER || env.STORAGE_DRIVER).toLowerCase();
  const credsComplete = !!(accountId && accessKeyId && secretAccessKey && bucket);
  const wantS3 = rawDriver === 's3' || rawDriver === 'r2' || (!rawDriver && credsComplete);
  const s3Enabled = wantS3 && credsComplete && rawDriver !== 'local';
  const endpoint = envTrim(env.R2_ENDPOINT || env.S3_ENDPOINT || env.STORAGE_ENDPOINT) ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const forcePathStyle = boolEnv(env.R2_FORCE_PATH_STYLE) || /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(endpoint);
  const publicMediaBase = envTrim(env.PUBLIC_MEDIA_BASE || env.R2_PUBLIC_BASE).replace(/\/+$/, '');
  const chunkMB = clamp(Number(env.VX_UPLOAD_CHUNK_MB) || 6, 5, 8);
  const chunkSize = Math.round(chunkMB * 1024 * 1024);
  const signedUrlTTL = clamp(Number(env.VX_SIGNED_URL_TTL_SEC) || 120, 1, 600);
  const presignTTL = clamp(Number(env.VX_PRESIGN_TTL_SEC) || 900, 60, 3600);

  let s3 = null;
  if (s3Enabled) {
    s3 = new S3Client({
      region: envTrim(env.R2_REGION) || 'auto',
      endpoint,
      forcePathStyle: forcePathStyle ? true : undefined,
      credentials: { accessKeyId, secretAccessKey },
    });
  }

  const mode = s3Enabled ? 's3' : 'local';
  function keyForFilename(filename) { return 'uploads/' + path.basename(String(filename || '')); }
  function localPath(key) {
    const rel = safeRel(key);
    fs.mkdirSync(uploadDir, { recursive: true });
    return path.join(uploadDir, rel);
  }

  async function verify() {
    if (!s3Enabled) return { ok: true, verified: true, mode: 'local', durable: false };
    try {
      try {
        await s3.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch (e) {
        // Some bucket-scoped tokens disallow HeadBucket but allow listing one key.
        if (!isNotFound(e) && !/AccessDenied|Forbidden|501|NotImplemented/i.test(String(e && (e.name || e.Code || e.message) || e))) throw e;
        await s3.send(new ListObjectsV2Command({ Bucket: bucket, MaxKeys: 1 }));
      }
      return { ok: true, verified: true, mode: 's3', durable: true };
    } catch (e) {
      return { ok: false, verified: false, mode: 's3', durable: false, error: String((e && (e.name || e.message)) || e).slice(0, 160) };
    }
  }

  async function putFile(filePath, key, contentType) {
    if (s3Enabled) {
      try {
        await s3.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: fs.createReadStream(filePath),
          ContentType: contentType || 'application/octet-stream',
        }));
        return { driver: 's3', key };
      } catch (e) {
        // Local fallback: ensure a copy lives at uploadDir/<basename>.
      }
    }
    const dest = localPath(key);
    if (path.resolve(dest) !== path.resolve(filePath)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(filePath, dest);
    }
    return { driver: 'local', key };
  }

  async function putBuffer(key, buffer, contentType) {
    const dest = localPath(key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buffer);
    if (s3Enabled) {
      try {
        await s3.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: buffer,
          ContentType: contentType || 'application/octet-stream',
        }));
        try { fs.unlinkSync(dest); } catch (e) {}
        return { driver: 's3', key };
      } catch (e) { /* keep local fallback */ }
    }
    return { driver: 'local', key };
  }

  async function head(key, opts) {
    opts = opts || {};
    if (s3Enabled) {
      try {
        const h = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return {
          exists: true, size: Number(h.ContentLength) || 0,
          contentType: h.ContentType || '', etag: String(h.ETag || '').replace(/"/g, ''),
          lastModified: h.LastModified ? new Date(h.LastModified).getTime() : 0, driver: 's3',
        };
      } catch (e) {
        if (!isNotFound(e)) {
          // fall through to local only on not-found; a permissions error is a real miss
          if (!/AccessDenied|Forbidden/i.test(String(e && (e.name || e.Code) || ''))) throw e;
        }
      }
    }
    // Migration/idempotency probes must only consider the remote store, otherwise
    // a local source file would mask a missing S3/R2 object as "already uploaded".
    if (opts.remoteOnly && s3Enabled) {
      return { exists: false, size: 0, contentType: '', etag: '', lastModified: 0, driver: null };
    }
    const p = localPath(key);
    try {
      const st = fs.statSync(p);
      if (st.isFile()) return { exists: true, size: st.size, contentType: '', etag: '', lastModified: st.mtimeMs, driver: 'local' };
    } catch (e) {}
    return { exists: false, size: 0, contentType: '', etag: '', lastModified: 0, driver: null };
  }

  async function getObject(key, range) {
    if (s3Enabled) {
      try {
        const cmdOpts = { Bucket: bucket, Key: key };
        if (range) cmdOpts.Range = range;
        const data = await s3.send(new GetObjectCommand(cmdOpts));
        return {
          driver: 's3',
          stream: data.Body,
          contentType: data.ContentType || '',
          contentLength: data.ContentLength != null ? Number(data.ContentLength) : null,
          contentRange: data.ContentRange || '',
          statusCode: data.ContentRange ? 206 : 200,
          etag: String(data.ETag || '').replace(/"/g, ''),
          lastModified: data.LastModified ? new Date(data.LastModified).getTime() : 0,
        };
      } catch (e) {
        if (!isNotFound(e)) {
          // If S3 errored (network), still try local fallback (failed upload may have stayed local).
        }
      }
    }
    const p = localPath(key);
    let st;
    try { st = fs.statSync(p); } catch (e) { return null; }
    if (!st.isFile()) return null;
    let start = 0, end = st.size - 1, statusCode = 200, contentRange = '';
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(String(range).trim());
      if (m) {
        if (m[1] === '' && m[2] !== '') {
          const suffix = Number(m[2]);
          start = Math.max(0, st.size - suffix);
        } else {
          start = Number(m[1]) || 0;
          if (m[2] !== '') end = Math.min(st.size - 1, Number(m[2]));
        }
        if (start > end || start >= st.size) {
          const err = new Error('range not satisfiable');
          err.code = 'RANGE_NOT_SATISFIABLE';
          err.size = st.size;
          throw err;
        }
        statusCode = 206;
        contentRange = `bytes ${start}-${end}/${st.size}`;
      }
    }
    const len = Math.max(0, end - start + 1);
    return {
      driver: 'local',
      stream: fs.createReadStream(p, { start, end }),
      contentType: '',
      contentLength: len,
      contentRange,
      statusCode,
      etag: '',
      lastModified: st.mtimeMs,
    };
  }

  async function getRangeBuffer(key, start, end) {
    const range = `bytes=${start}-${end}`;
    if (s3Enabled) {
      try {
        const data = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: range }));
        const chunks = [];
        for await (const c of data.Body) chunks.push(Buffer.from(c));
        return Buffer.concat(chunks);
      } catch (e) { /* fallback local */ }
    }
    const p = localPath(key);
    try {
      const fd = fs.openSync(p, 'r');
      const len = Math.max(0, (end - start) + 1);
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, start);
      fs.closeSync(fd);
      return buf.slice(0, n);
    } catch (e) { return null; }
  }

  async function removeObject(key) {
    let removed = false;
    if (s3Enabled) {
      try { await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })); removed = true; } catch (e) {}
    }
    try { const p = localPath(key); if (fs.existsSync(p)) { fs.unlinkSync(p); removed = true; } } catch (e) {}
    return removed;
  }

  async function presignPut(key, contentType, expiresIn) {
    if (!s3Enabled) return null;
    return getSignedUrl(s3, new PutObjectCommand({
      Bucket: bucket, Key: key, ContentType: contentType || 'application/octet-stream',
    }), { expiresIn: expiresIn || presignTTL });
  }

  async function presignGet(key, expiresIn, extra) {
    if (!s3Enabled) return null;
    const cmd = new GetObjectCommand(Object.assign({ Bucket: bucket, Key: key }, extra || {}));
    return getSignedUrl(s3, cmd, { expiresIn: expiresIn || signedUrlTTL });
  }

  async function createMultipart(key, contentType) {
    if (!s3Enabled) throw new Error('multipart requires s3 driver');
    const r = await s3.send(new CreateMultipartUploadCommand({
      Bucket: bucket, Key: key, ContentType: contentType || 'application/octet-stream',
    }));
    return r.UploadId;
  }

  async function presignUploadPart(key, uploadId, partNumber, expiresIn) {
    if (!s3Enabled) return null;
    return getSignedUrl(s3, new UploadPartCommand({
      Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber,
    }), { expiresIn: expiresIn || presignTTL });
  }

  async function completeMultipart(key, uploadId, parts) {
    if (!s3Enabled) throw new Error('multipart requires s3 driver');
    const r = await s3.send(new CompleteMultipartUploadCommand({
      Bucket: bucket, Key: key, UploadId: uploadId,
      MultipartUpload: { Parts: (parts || []).map((p) => ({ PartNumber: Number(p.PartNumber), ETag: String(p.ETag) })) },
    }));
    return r;
  }

  async function abortMultipart(key, uploadId) {
    if (!s3Enabled) return false;
    try {
      await s3.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }));
      return true;
    } catch (e) { return false; }
  }

  async function listParts(key, uploadId) {
    if (!s3Enabled) return [];
    const out = [];
    let marker;
    for (let i = 0; i < 20; i++) {
      const r = await s3.send(new ListPartsCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumberMarker: marker }));
      for (const p of (r.Parts || [])) out.push({ PartNumber: p.PartNumber, ETag: String(p.ETag || ''), Size: p.Size });
      if (!r.IsTruncated) break;
      marker = r.NextPartNumberMarker;
    }
    return out;
  }

  async function listKeys(prefix) {
    if (!s3Enabled) return [];
    const out = [];
    let token;
    for (let i = 0; i < 200; i++) {
      const r = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix || '', ContinuationToken: token, MaxKeys: 1000 }));
      for (const o of (r.Contents || [])) out.push({ key: o.Key, size: Number(o.Size) || 0, lastModified: o.LastModified ? new Date(o.LastModified).getTime() : 0 });
      if (!r.IsTruncated) break;
      token = r.NextContinuationToken;
    }
    return out;
  }

  return {
    mode, s3Enabled, s3, bucket, endpoint, forcePathStyle, uploadDir,
    publicMediaBase, chunkSize, signedUrlTTL, presignTTL,
    keyForFilename, localPath,
    verify, putFile, putBuffer, head, getObject, getRangeBuffer, removeObject,
    presignPut, presignGet, createMultipart, presignUploadPart, completeMultipart,
    abortMultipart, listParts, listKeys,
  };
}

module.exports = { createMediaStorage };
