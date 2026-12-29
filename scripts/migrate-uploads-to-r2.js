'use strict';
/**
 * Local uploads -> S3-compatible storage (Cloudflare R2 / MinIO / s3rver).
 *
 *   DRY RUN by default (no network, no writes):
 *     node scripts/migrate-uploads-to-r2.js
 *
 *   APPLY (idempotent; existing objects are skipped via HeadObject; source files
 *   are never deleted by the migration):
 *     node scripts/migrate-uploads-to-r2.js --apply --report-json report.json
 *
 *   ORPHAN SCAN / CLEANUP (requires --db-file to know referenced uploads):
 *     node scripts/migrate-uploads-to-r2.js --db-file data/db.json
 *     node scripts/migrate-uploads-to-r2.js --apply --db-file data/db.json \
 *       --cleanup-orphans --grace-hours 24
 *
 * Options:
 *   --apply                actually upload / delete orphans (default dry-run)
 *   --uploads-dir <dir>    local uploads directory (default public/uploads)
 *   --db-file <file>       DB JSON snapshot used to resolve referenced uploads
 *   --report-json <file>   write the full JSON report to this file
 *   --cleanup-orphans      delete unreferenced objects/files older than grace
 *   --grace-hours <n>      orphan age threshold in hours (default 24)
 *   --delete-source        also remove local files after a verified upload
 *                          (off by default; migration is non-destructive)
 */
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const { createMediaStorage } = require(path.join(root, 'server', 'media-storage'));

function parseArgs(argv) {
  const args = { apply: false, cleanupOrphans: false, deleteSource: false, graceHours: 24, uploadsDir: path.join(root, 'public', 'uploads'), dbFile: '', reportJson: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--cleanup-orphans') args.cleanupOrphans = true;
    else if (a === '--delete-source') args.deleteSource = true;
    else if (a === '--uploads-dir') args.uploadsDir = path.resolve(String(argv[++i] || ''));
    else if (a === '--db-file') args.dbFile = path.resolve(String(argv[++i] || ''));
    else if (a === '--report-json') args.reportJson = path.resolve(String(argv[++i] || ''));
    else if (a === '--grace-hours') {
      const n = Number(argv[++i]);
      args.graceHours = Number.isFinite(n) && n >= 0 ? n : 24;
    } else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

function collectReferencedFiles(db) {
  const refs = new Set();
  const seen = new Set();
  function addStr(s) {
    if (typeof s !== 'string' || s.length > 4000) return;
    const re = /\/uploads\/([A-Za-z0-9._-]{1,120})(?:[?#]|$)/g;
    let m;
    while ((m = re.exec(s))) refs.add(m[1]);
  }
  function walk(v, depth) {
    if (v == null || depth > 12) return;
    if (typeof v === 'string') { addStr(v); return; }
    if (typeof v !== 'object') return;
    if (seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    // Explicit single-filename fields used by media records / call media / reports.
    for (const k of ['filename', 'file']) {
      if (typeof v[k] === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(v[k])) refs.add(v[k]);
    }
    for (const [k, val] of Object.entries(v)) {
      if (k === 'uploadFlags' || k === 'reports') {
        if (val && typeof val === 'object') {
          for (const key of Object.keys(val)) {
            if (/^[A-Za-z0-9._-]{1,120}$/.test(key)) refs.add(key);
          }
        }
      }
      walk(val, depth + 1);
    }
  }
  walk(db, 0);
  return refs;
}

function readExpectedMime(filename) {
  const ext = path.extname(filename).toLowerCase();
  const map = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.weba': 'audio/webm',
    '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.mka': 'audio/x-matroska',
    '.pdf': 'application/pdf', '.zip': 'application/zip', '.txt': 'text/plain',
  };
  return map[ext] || 'application/octet-stream';
}

async function runMigration(opts) {
  const args = Object.assign({
    apply: false, cleanupOrphans: false, deleteSource: false, graceHours: 24,
    uploadsDir: path.join(root, 'public', 'uploads'), dbFile: '', reportJson: '',
  }, opts || {});
  const report = {
    dryRun: !args.apply,
    uploadsDir: args.uploadsDir,
    scanned: 0, bytes: 0, uploaded: 0, skipped: 0, errors: [],
    sourceUntouched: true,
    orphanScan: false, orphans: [], deletedOrphans: [],
    dbFile: args.dbFile || null,
  };
  if (!fs.existsSync(args.uploadsDir)) {
    report.errors.push('uploads dir not found: ' + args.uploadsDir);
    return report;
  }
  const files = fs.readdirSync(args.uploadsDir)
    .filter((f) => { try { return fs.statSync(path.join(args.uploadsDir, f)).isFile(); } catch (e) { return false; } })
    .sort();
  report.scanned = files.length;
  let bytes = 0;
  for (const f of files) { try { bytes += fs.statSync(path.join(args.uploadsDir, f)).size; } catch (e) {} }
  report.bytes = bytes;

  let refs = null;
  const dbFile = args.dbFile || String(process.env.DB_FILE || '').trim();
  if (dbFile) {
    try {
      const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
      refs = collectReferencedFiles(db);
      report.orphanScan = true;
      report.referencedCount = refs.size;
      report.dbFile = dbFile;
    } catch (e) {
      report.errors.push('db file unreadable: ' + (e && e.message));
    }
  }

  if (!args.apply) {
    report.plannedUploads = files.length;
    if (refs) {
      const cutoff = Date.now() - Math.max(0, Number(args.graceHours) || 0) * 3600 * 1000;
      report.orphans = files.filter((f) => !refs.has(f) && fs.statSync(path.join(args.uploadsDir, f)).mtimeMs <= cutoff);
    }
    return report;
  }

  const env = process.env;
  const storage = createMediaStorage({ uploadDir: args.uploadsDir, env });
  if (storage.mode !== 's3') {
    report.errors.push('R2/S3 env missing (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET)');
    return report;
  }

  for (const f of files) {
    const key = storage.keyForFilename(f);
    const full = path.join(args.uploadsDir, f);
    try {
      const head = await storage.head(key, { remoteOnly: true });
      if (head && head.exists) {
        report.skipped++;
        if (args.deleteSource) {
          try { fs.unlinkSync(full); } catch (e) {}
        }
        continue;
      }
      const res = await storage.putFile(full, key, readExpectedMime(f));
      if (res && res.driver === 's3') {
        report.uploaded++;
        if (args.deleteSource) {
          // putFile already unlinks/moves the file only when safe; verify before counting.
          if (fs.existsSync(full)) { try { fs.unlinkSync(full); } catch (e) {} }
        }
      } else {
        report.errors.push(f + ': upload fell back to local storage');
      }
    } catch (e) {
      report.errors.push(f + ': ' + ((e && e.message) || String(e)));
    }
  }

  report.sourceUntouched = files.every((f) => fs.existsSync(path.join(args.uploadsDir, f)));

  if (args.cleanupOrphans && refs) {
    const cutoff = Date.now() - Math.max(0, Number(args.graceHours) || 0) * 3600 * 1000;
    // Local orphans.
    for (const f of files) {
      if (refs.has(f)) continue;
      let st;
      try { st = fs.statSync(path.join(args.uploadsDir, f)); } catch (e) { continue; }
      if (st.mtimeMs > cutoff) continue;
      report.orphans.push(f);
      try {
        fs.unlinkSync(path.join(args.uploadsDir, f));
        report.deletedOrphans.push('local:' + f);
      } catch (e) { report.errors.push('orphan delete ' + f + ': ' + e.message); }
    }
    // Remote orphans under uploads/ (only when DB file was provided).
    try {
      const remote = await storage.listKeys('uploads/');
      for (const o of remote) {
        const f = path.basename(String(o.key || ''));
        if (!f || refs.has(f)) continue;
        if (o.lastModified && o.lastModified > cutoff) continue;
        report.orphans.push(f);
        try {
          await storage.removeObject(o.key);
          report.deletedOrphans.push('remote:' + f);
        } catch (e) { report.errors.push('remote orphan delete ' + f + ': ' + e.message); }
      }
    } catch (e) {
      report.errors.push('remote orphan scan failed: ' + ((e && e.message) || String(e)));
    }
  }

  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/migrate-uploads-to-r2.js [--apply] [--uploads-dir DIR] [--db-file FILE] [--report-json FILE] [--cleanup-orphans] [--grace-hours N] [--delete-source]');
    process.exit(0);
  }
  const report = await runMigration(args);
  console.log('[r2-migrate] files:', report.scanned, 'bytes:', report.bytes);
  console.log('[r2-migrate] report:', JSON.stringify(report));
  if (!report.dryRun) console.log('[r2-migrate] source untouched:', report.sourceUntouched);
  else console.log('[r2-migrate] DRY RUN — no uploads. Re-run with --apply and R2_* env set.');
  if (args.reportJson) {
    try { fs.writeFileSync(args.reportJson, JSON.stringify(report, null, 2), 'utf8'); } catch (e) { report.errors.push('report write failed: ' + e.message); }
  }
  if (report.errors.length) process.exitCode = 1;
}

module.exports = { parseArgs, collectReferencedFiles, runMigration, readExpectedMime };

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
