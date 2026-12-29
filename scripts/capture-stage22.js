'use strict';
/* Stage 22 evidence capture.
   Run: node scripts/capture-stage22.js
   Covers day/night × 390/532/768 for each new item and writes PNGs plus a
   results JSON into screenshots/stage22/. */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { chromium } = require(path.join(__dirname, '..', 'node_modules', 'playwright'));

const ROOT = path.resolve(__dirname, '..');
const PORT = 42173;
const PEPPER = 'test-pepper-value-that-is-at-least-32-chars-long-zzzz';
const OUT = path.join(ROOT, 'screenshots', 'stage22');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NOW = Date.now();
const UPLOAD_DIR = path.join(ROOT, 'public', 'uploads');
const IMG_SMALL = '/uploads/vx-stage22-small.png';
const IMG_LARGE = '/uploads/vx-stage22-large.png';
const IMG_ALBUM = ['/uploads/vx-stage22-a1.png', '/uploads/vx-stage22-a2.png', '/uploads/vx-stage22-a3.png'];
const IMG_AVATAR = '/uploads/vx-stage22-avatar.png';

// Minimal RGBA PNG writer so evidence does not depend on external fixtures.
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function writePng(file, w, h, fn) {
  const zlib = require('zlib');
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const off = y * (w * 4 + 1);
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fn(x, y, w, h);
      raw[off + 1 + x * 4] = r; raw[off + 2 + x * 4] = g; raw[off + 3 + x * 4] = b; raw[off + 4 + x * 4] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(file, png);
}
function writeEvidenceImages() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  writePng(path.join(UPLOAD_DIR, 'vx-stage22-small.png'), 64, 64, (x, y) => [40 + x * 2, 120 + y * 2, 220, 255]);
  writePng(path.join(UPLOAD_DIR, 'vx-stage22-large.png'), 240, 160, (x, y) => [210 - y * 0.5, 90 + x, 160 + y, 255]);
  writePng(path.join(UPLOAD_DIR, 'vx-stage22-a1.png'), 200, 200, (x, y) => [230, 90 + x * 0.5, 80 + y * 0.4, 255]);
  writePng(path.join(UPLOAD_DIR, 'vx-stage22-a2.png'), 200, 200, (x, y) => [60 + y * 0.5, 170, 220 - x * 0.4, 255]);
  writePng(path.join(UPLOAD_DIR, 'vx-stage22-a3.png'), 200, 200, (x, y) => [120 + x * 0.4, 70 + y * 0.5, 200, 255]);
  writePng(path.join(UPLOAD_DIR, 'vx-stage22-avatar.png'), 64, 64, (x, y) => [230, 100 + (x + y), 90 + x, 255]);
}
function cleanupEvidenceImages() {
  for (const p of [IMG_SMALL, IMG_LARGE, ...IMG_ALBUM, IMG_AVATAR]) {
    try { fs.unlinkSync(path.join(ROOT, 'public', p.replace(/^\//, ''))); } catch (e) {}
  }
}

function seedDb(dir) {
  const users = [
    { username: 'alice', uid: 101, displayName: 'Alice', salt: 'aa', passHash: 'x', phone: '09120000001' },
    { username: 'bob', uid: 102, displayName: 'Bob', salt: 'bb', passHash: 'x', phone: '09120000002', avatar: IMG_AVATAR },
  ];
  const msgs = [
    { id: 'wp1', roomId: 'dm:alice|bob', from: 'bob', fromName: 'Bob', kind: 'text', content: 'سلام! پس‌زمینه جدید چت رو دیدی؟', time: NOW - 900000, reactions: {}, silent: false },
    { id: 'wp2', roomId: 'dm:alice|bob', from: 'alice', fromName: 'Alice', kind: 'text', content: 'آره، شیشه‌ای و نرمه! هدر و نوار پیام هم شفاف شدن.', time: NOW - 840000, reactions: {}, silent: false },
    { id: 'wp3', roomId: 'dm:alice|bob', from: 'bob', fromName: 'Bob', kind: 'text', content: 'می‌تونم رنگ ساده یا عکس خودم رو هم بذارم؟', time: NOW - 780000, reactions: {}, silent: false },
    { id: 'wp4', roomId: 'dm:alice|bob', from: 'alice', fromName: 'Alice', kind: 'text', content: 'بله! از تنظیمات > پس‌زمینه چت پیش‌نمایش زنده داره.', time: NOW - 720000, reactions: {}, silent: false },
    { id: 'img-s', roomId: 'dm:alice|bob', from: 'bob', fromName: 'Bob', kind: 'image', url: IMG_SMALL, src: IMG_SMALL, size: 153600, content: '', time: NOW - 660000, reactions: {}, silent: false },
    { id: 'img-l', roomId: 'dm:alice|bob', from: 'alice', fromName: 'Alice', kind: 'image', url: IMG_LARGE, src: IMG_LARGE, size: 1572864, content: '', time: NOW - 600000, reactions: {}, silent: false },
    { id: 'img-alb', roomId: 'dm:alice|bob', from: 'bob', fromName: 'Bob', kind: 'album', album: IMG_ALBUM, sizes: [2202009, 2202009, 2202009], content: '', time: NOW - 540000, reactions: {}, silent: false },
  ];
  const db = {
    users, groups: [], messages: { 'dm:alice|bob': msgs }, pinned: {}, scheduled: [], renameRequests: [],
    messageDeletions: [], botApiKeys: [],
    sessions: { tokenAlice: { username: 'alice', exp: Date.now() + 7200000 } },
  };
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, JSON.stringify(db));
  return file;
}
function startServer(env) {
  return spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env, DATABASE_URL: '', NODE_ENV: 'development', GROQ_API_KEYS_STR: '',
      BOT_KEY_PEPPER: PEPPER, BOT_PEPPER_FILE: path.join(os.tmpdir(), 'vx-stage22-pepper'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function waitForBanner(child, port) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server boot timeout')), 20000);
    let acc = '';
    child.stdout.on('data', (d) => {
      acc += d.toString();
      if (acc.includes('vortexgram on http://localhost:' + port)) { clearTimeout(to); resolve(); }
    });
    child.stderr.on('data', (d) => { acc += d.toString(); });
    child.on('exit', (c) => reject(new Error('server exited early ' + c + '\n' + acc)));
    child.on('error', (e) => reject(e));
  });
}

const RESULTS = [];
function rec(name, ok, detail) {
  RESULTS.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''));
}

async function newPage(browser, { theme, pref, w, h }, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: opts.touch || w < 500, hasTouch: opts.touch || w < 500, locale: 'fa-IR' });
  await ctx.addInitScript((o) => {
    localStorage.setItem('ft_token', 'tokenAlice');
    localStorage.setItem('ft_me', JSON.stringify({ username: 'alice', uid: 101, displayName: 'Alice' }));
    localStorage.setItem('ft_me_ts', String(Date.now()));
    localStorage.setItem('vx_theme_pref', o.pref);
    localStorage.setItem('vx_theme', o.theme);
    localStorage.setItem('vx_theme_auto', 'off');
    localStorage.setItem('vx_pwa_dismissed', '1');
    try { navigator.serviceWorker.register = () => Promise.reject(new Error('sw')); } catch (e) {}
  }, { pref, theme: theme === 'night' ? 'night' : 'day' });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  return { ctx, page, pageErrors };
}

const COMBOS = [['day', 'light', 390, 844], ['night', 'dark', 390, 844], ['day', 'light', 532, 844], ['night', 'dark', 532, 844], ['day', 'light', 768, 1024], ['night', 'dark', 768, 1024]];

async function captureItem2(browser, base) {
  for (const [theme, pref, w, h] of COMBOS) {
    const { ctx, page, pageErrors } = await newPage(browser, { theme, pref, w, h });
    try {
      await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
      await sleep(1100);
      await page.evaluate(() => { try { openRoom('dm:alice|bob'); } catch (e) {} });
      await page.waitForSelector('.msg[data-id="wp4"]', { timeout: 10000 });
      await sleep(500);
      const info = await page.evaluate(() => {
        const conv = document.getElementById('conversation');
        const after = conv ? getComputedStyle(conv, '::after') : null;
        const pill = document.querySelector('.conv-title-pill');
        const acts = document.querySelector('.conv-head .head-actions');
        const comp = document.querySelector('.composer');
        const ps = pill ? getComputedStyle(pill) : null;
        const as = acts ? getComputedStyle(acts) : null;
        const cs = comp ? getComputedStyle(comp) : null;
        return {
          dataTheme: document.documentElement.getAttribute('data-theme'),
          dataWallpaper: document.documentElement.getAttribute('data-wallpaper'),
          dataPerf: document.documentElement.getAttribute('data-wall-perf'),
          afterBg: after ? after.backgroundImage : '',
          afterNoise: after ? after.backgroundImage.includes('svg') || after.backgroundImage.includes('data:image') : false,
          afterFilter: after ? after.filter : '',
          afterPosition: after ? after.position : '',
          pillBg: ps ? ps.backgroundColor : '',
          pillBackdrop: ps ? (ps.backdropFilter || ps.webkitBackdropFilter || '') : '',
          actsBg: as ? as.backgroundColor : '',
          actsBackdrop: as ? (as.backdropFilter || as.webkitBackdropFilter || '') : '',
          compBg: cs ? cs.backgroundColor : '',
          compBackdrop: cs ? (cs.backdropFilter || cs.webkitBackdropFilter || '') : '',
          scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
          msgs: document.querySelectorAll('.msg').length,
        };
      });
      const isTranslucent = (c) => /rgba\([^)]*,\s*0?\.[0-9]+\)/.test(c) || /color\(/.test(c) || /rgba\([^)]*,\s*0\.[0-9]+/.test(c);
      const glassOk = /blur\(/.test(info.pillBackdrop) && /blur\(/.test(info.actsBackdrop) && /blur\(/.test(info.compBackdrop) &&
        isTranslucent(info.pillBg) && isTranslucent(info.actsBg) && isTranslucent(info.compBg);
      const wallOk = !!info.afterBg && info.afterBg !== 'none' && info.afterPosition === 'absolute' && info.dataWallpaper === 'none';
      rec(`item2 default soft wallpaper + glassy chrome (${theme} ${w})`,
        wallOk && glassOk && info.msgs >= 4 && info.scrollW <= info.innerW && info.dataTheme === theme,
        { dataTheme: info.dataTheme, dataWallpaper: info.dataWallpaper, afterBg: info.afterBg.slice(0, 90), afterFilter: info.afterFilter, pillBg: info.pillBg, pillBackdrop: info.pillBackdrop, actsBg: info.actsBg, actsBackdrop: info.actsBackdrop, compBg: info.compBg, compBackdrop: info.compBackdrop, scrollW: info.scrollW, innerW: info.innerW });

      await page.screenshot({ path: path.join(OUT, `item2-wallpaper-${theme}-${w}.png`), animations: 'disabled' });

      // Open the wallpaper settings page and verify the live preview + controls.
      await page.evaluate(() => { try { settingsNavigate('general', 'wallpaper'); } catch (e) {} });
      await page.waitForSelector('#wp-preview .wp-pv-bubble', { timeout: 6000 });
      await sleep(350);
      const sInfo = await page.evaluate(() => {
        const pv = document.getElementById('wp-preview');
        const pvAfter = pv ? getComputedStyle(pv, '::before') : null;
        const sw = document.querySelector('.wp-preset .wp-swatch');
        const swAfter = sw ? getComputedStyle(sw, '::before') : null;
        const controls = ['wp-solid-color', 'wp-image-input', 'wp-image-pick', 'wp-blur', 'wp-bright', 'wp-measure', 'wp-perf-note']
          .every((id) => !!document.getElementById(id));
        const presets = document.querySelectorAll('#wp-presets .wp-preset').length;
        const minTarget = Math.min(...[...document.querySelectorAll('.wp-preset, .wp-btn')].map((e) => Math.round(e.getBoundingClientRect().height)));
        return {
          pvWall: pv ? pv.getAttribute('data-wallpaper') : null,
          pvBg: pvAfter ? pvAfter.backgroundImage : '',
          swBg: swAfter ? swAfter.backgroundImage : '',
          controls, presets, minTarget,
          scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
          bodyScrollW: document.body.scrollWidth,
        };
      });
      rec(`item2 settings preview/presets/solid/image/blur/FPS controls (${theme} ${w})`,
        sInfo.pvWall === 'none' && sInfo.pvBg && sInfo.pvBg !== 'none' && sInfo.controls && sInfo.presets >= 8 &&
        sInfo.minTarget >= 40 && sInfo.scrollW <= sInfo.innerW,
        sInfo);

      await page.screenshot({ path: path.join(OUT, `item2-wallpaper-settings-${theme}-${w}.png`), animations: 'disabled' });

      // Prove solid colour and custom image modes update the live preview.
      await page.evaluate(() => {
        const color = document.getElementById('wp-solid-color');
        color.value = '#1f8a70';
        document.getElementById('wp-solid-apply').click();
      });
      await sleep(150);
      const solidInfo = await page.evaluate(() => {
        const pv = document.getElementById('wp-preview');
        return pv ? {
          solidMode: pv.getAttribute('data-wallpaper'),
          solidBg: getComputedStyle(pv, '::before').backgroundColor,
          htmlMode: document.documentElement.getAttribute('data-wallpaper'),
          chatSolid: document.documentElement.style.getPropertyValue('--chat-solid'),
        } : null;
      });
      // Exercise the real image picker flow with a tiny PNG on disk.
      const pngPath = path.join(os.tmpdir(), 'vx-stage22-wp.png');
      fs.writeFileSync(pngPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64'));
      await page.setInputFiles('#wp-image-input', pngPath);
      await page.waitForFunction(() => document.documentElement.getAttribute('data-wallpaper') === 'custom', null, { timeout: 6000 }).catch(() => {});
      await sleep(200);
      const customInfo = await page.evaluate(() => {
        const pv = document.getElementById('wp-preview');
        const imgPrev = document.getElementById('wp-image-preview');
        return {
          customMode: pv ? pv.getAttribute('data-wallpaper') : null,
          customBg: pv ? getComputedStyle(pv, '::before').backgroundImage.slice(0, 90) : '',
          imgPrevVisible: imgPrev ? imgPrev.classList.contains('has-image') : false,
          htmlMode: document.documentElement.getAttribute('data-wallpaper'),
          customPreview: document.documentElement.style.getPropertyValue('--chat-bg-img').slice(0, 34),
        };
      });
      const modes = { ...solidInfo, ...customInfo };
      rec(`item2 solid colour and custom image modes apply (${theme} ${w})`,
        modes.solidMode === 'solid' && modes.htmlMode === 'custom' && modes.customMode === 'custom' &&
        modes.imgPrevVisible && modes.customBg.includes('url(') && modes.chatSolid === '#1f8a70',
        modes);
      await page.evaluate(() => { try { localStorage.removeItem('vx_bgimg'); localStorage.removeItem('vx_bg'); VXDesign.setWallpaper('none'); applyBackground(); } catch (e) {} });

      // Low-FPS adaptation is observable in the settings note and CSS state.
      if (theme === 'night' && w === 390) {
        const low = await page.evaluate(async () => {
          VXDesign.setWallpaper('grad-ocean');
          VXDesign.setWallBlur(20);
          await VXDesign.measurePerformance({ sampleFps: 22 });
          if (window.VXRefreshWallpaperPreview) window.VXRefreshWallpaperPreview();
          await new Promise((r) => setTimeout(r, 120));
          const conv = document.getElementById('conversation');
          const note = document.getElementById('wp-perf-note');
          return {
            perf: VXDesign.wallPerf,
            htmlPerf: document.documentElement.getAttribute('data-wall-perf'),
            effBlur: VXDesign.effectiveWallBlur,
            cssBlur: conv ? getComputedStyle(conv, '::after').filter : '',
            note: note ? note.textContent : '',
            noteLow: note ? note.classList.contains('is-low') : false,
          };
        });
        rec(`item2 low FPS drops blur and explains it (${theme} ${w})`,
          low.htmlPerf === 'low' && low.effBlur === 2 && low.noteLow && /FPS/.test(low.note), low);
        await page.screenshot({ path: path.join(OUT, `item2-wallpaper-lowfps-${theme}-${w}.png`), animations: 'disabled' });
      }
      rec(`item2 no page errors (${theme} ${w})`, pageErrors.length === 0, pageErrors);
    } catch (e) {
      rec(`item2 capture failed (${theme} ${w})`, false, String(e && e.stack || e));
    }
    await ctx.close();
  }
}

async function captureItem3(browser, base) {
  for (const [theme, pref, w, h] of COMBOS) {
    const { ctx, page, pageErrors } = await newPage(browser, { theme, pref, w, h });
    try {
      await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
      await sleep(1100);
      await page.evaluate(() => { try { openRoom('dm:alice|bob'); } catch (e) {} });
      await page.waitForSelector('.msg[data-id="img-s"]', { timeout: 10000 });
      await page.waitForFunction(() => {
        const ids = ['img-s', 'img-l'];
        return ids.every((id) => {
          const el = document.querySelector('.msg[data-id="' + id + '"]');
          return el && el.querySelector('.dl-ready') && el.querySelector('.dl-size');
        }) && document.querySelectorAll('.msg[data-id="img-alb"] .album-item .dl-ready .dl-size').length >= 3;
      }, null, { timeout: 10000 }).catch(() => {});
      await sleep(450);
      const info = await page.evaluate(() => {
        const measure = (holder) => {
          const h = holder.getBoundingClientRect();
          const b = holder.querySelector('.dl-size');
          if (!b) return null;
          const br = b.getBoundingClientRect();
          const cs = getComputedStyle(b);
          return {
            holderW: Math.round(h.width), holderH: Math.round(h.height),
            badgeW: Math.round(br.width), badgeH: Math.round(br.height),
            leftGap: Math.round(br.left - h.left), rightGap: Math.round(h.right - br.right),
            topGap: Math.round(br.top - h.top), bottomGap: Math.round(h.bottom - br.bottom),
            inside: br.left >= h.left - 0.5 && br.right <= h.right + 0.5 && br.top >= h.top - 0.5 && br.bottom <= h.bottom + 0.5,
            text: b.textContent, title: b.title, aria: b.getAttribute('aria-label'),
            font: parseFloat(cs.fontSize), compactClass: b.classList.contains('is-compact'),
            smallHolder: holder.classList.contains('is-small-media'),
          };
        };
        const s = document.querySelector('.msg[data-id="img-s"] .media');
        const l = document.querySelector('.msg[data-id="img-l"] .media');
        const album = [...document.querySelectorAll('.msg[data-id="img-alb"] .album-item')].map(measure);
        return {
          small: s ? measure(s) : null,
          large: l ? measure(l) : null,
          album,
          scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
          msgScrollW: document.getElementById('messages') ? document.getElementById('messages').scrollWidth : 0,
          msgClientW: document.getElementById('messages') ? document.getElementById('messages').clientWidth : 0,
        };
      });
      const small = info.small, large = info.large;
      const smallOk = !!small && small.holderW < 140 && small.smallHolder && small.compactClass && small.inside &&
        small.leftGap >= 0 && small.bottomGap >= 0 && small.font <= 9.5 && /KB|MB|GB/.test(small.text) && !/کیلوبایت|مگابایت/.test(small.text) &&
        small.title.includes('کیلوبایت') && small.aria.includes('کیلوبایت');
      const largeOk = !!large && large.holderW >= 140 && !large.compactClass && large.inside && /مگابایت/.test(large.text);
      const albumTiny = (info.album || []).filter((x) => x && x.holderW < 140);
      const albumOk = (info.album || []).length >= 3 && (info.album || []).every((x) => x && x.inside) &&
        albumTiny.length >= 1 && albumTiny.every((x) => x.compactClass && x.font <= 9.5 && /KB|MB|GB/.test(x.text));
      rec(`item3 small image badge compact + fully inside frame (${theme} ${w})`,
        smallOk && largeOk && albumOk && info.scrollW <= info.innerW && info.msgScrollW <= info.msgClientW + 1,
        { small, large, albumTinyCount: albumTiny.length, album: info.album, scrollW: info.scrollW, innerW: info.innerW, msgScrollW: info.msgScrollW, msgClientW: info.msgClientW });

      await page.evaluate(() => { const m = document.getElementById('messages'); if (m) m.scrollTop = m.scrollHeight; });
      await sleep(250);
      await page.screenshot({ path: path.join(OUT, `item3-size-badge-${theme}-${w}.png`), animations: 'disabled' });
      const clip = await page.evaluate(() => {
        const el = document.querySelector('.msg[data-id="img-s"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const x = Math.max(0, Math.floor(r.left - 6)), y = Math.max(0, Math.floor(r.top - 6));
        return { x, y, width: Math.min(window.innerWidth - x, Math.ceil(r.width + 12)), height: Math.min(window.innerHeight - y, Math.ceil(r.height + 12)) };
      });
      if (clip) await page.screenshot({ path: path.join(OUT, `item3-small-badge-${theme}-${w}.png`), clip, animations: 'disabled' });
      rec(`item3 no page errors (${theme} ${w})`, pageErrors.length === 0, pageErrors);
    } catch (e) {
      rec(`item3 capture failed (${theme} ${w})`, false, String(e && e.stack || e));
    }
    await ctx.close();
  }
}

async function captureItem4(browser, base) {
  for (const [theme, pref, w, h] of COMBOS) {
    const { ctx, page, pageErrors } = await newPage(browser, { theme, pref, w, h }, { touch: true });
    const cdp = await ctx.newCDPSession(page);
    const touch = async (type, points) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map((p, i) => ({ x: Math.round(p.x), y: Math.round(p.y), id: p.id || i + 1, radiusX: 8, radiusY: 8, force: 1 })),
      });
    };
    try {
      await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
      await sleep(1100);
      await page.evaluate(() => { try { openRoom('dm:alice|bob'); } catch (e) {} });
      await page.waitForSelector('.msg[data-id="img-alb"]', { timeout: 10000 });
      await sleep(400);
      await page.evaluate(() => openViewer('/uploads/vx-stage22-a1.png', 'image', '/uploads/vx-stage22-a1.png'));
      await page.waitForSelector('.lightbox .lightbox-img', { timeout: 6000 });
      await page.waitForFunction(() => {
        const im = document.querySelector('.lightbox-img');
        const v = document.querySelector('.lightbox');
        return im && im.complete && im.naturalWidth > 0 && Number(getComputedStyle(im).opacity) > 0.9 && v && v.dataset.preloadedNext === '1' &&
          document.querySelectorAll('.lightbox-thumb img[src^="blob:"]').length >= 3;
      }, null, { timeout: 10000 }).catch(() => {});
      await sleep(300);
      const info = await page.evaluate(() => {
        const v = document.querySelector('.lightbox');
        const img = document.querySelector('.lightbox-img');
        const stage = document.querySelector('.lightbox-stage');
        const av = document.querySelector('.lightbox-header .lb-av');
        const cs = getComputedStyle(img);
        const ir = img.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        const avs = av ? getComputedStyle(av) : null;
        return {
          exists: !!v,
          objectFit: cs.objectFit,
          imgW: Math.round(ir.width), imgH: Math.round(ir.height),
          stageW: Math.round(sr.width), stageH: Math.round(sr.height),
          naturalW: img.naturalWidth, naturalH: img.naturalHeight,
          loaded: img.complete && img.naturalWidth > 0,
          preloadedNext: v && v.dataset.preloadedNext === '1',
          counter: (document.querySelector('.lb-counter') || {}).textContent || '',
          thumbs: document.querySelectorAll('.lightbox-thumb').length,
          activeThumb: (document.querySelector('.lightbox-thumb.active') || { getAttribute: () => null }).getAttribute('data-idx'),
          sender: (document.querySelector('.lb-sender') || {}).textContent || '',
          avHidden: av ? av.hidden : null,
          avHasImg: av ? av.classList.contains('has-img') : false,
          avBg: av ? (av.style.backgroundImage || '') : '',
          avDisplay: avs ? avs.display : '',
          avW: av ? Math.round(av.getBoundingClientRect().width) : 0,
          zoom: v ? v.dataset.zoomed || '' : '',
          scale: v ? v.dataset.scale || '' : '',
          scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
        };
      });
      const startIdx = Number(info.activeThumb);
      const fitOk = info.exists && info.objectFit === 'contain' && info.loaded &&
        Math.abs(info.imgW - info.stageW) <= 2 && Math.abs(info.imgH - info.stageH) <= 2 &&
        info.stageW === w;
      const avOk = !!info.sender && info.avHasImg && !info.avHidden && /url\(/.test(info.avBg) && info.avDisplay !== 'none' && info.avW >= 30;
      const albumOk = info.thumbs >= 3 && Number.isFinite(startIdx) && info.counter.length > 0;
      rec(`item4 viewer contain fit + album preload + sender avatar (${theme} ${w})`,
        fitOk && avOk && albumOk && info.preloadedNext && info.scrollW <= info.innerW, info);
      await page.screenshot({ path: path.join(OUT, `item4-viewer-${theme}-${w}.png`), animations: 'disabled' });

      const cx = Math.round(w / 2), cy = Math.round(h / 2);
      await touch('touchStart', [{ x: cx, y: cy, id: 1 }]);
      await touch('touchEnd', []);
      await sleep(80);
      await touch('touchStart', [{ x: cx, y: cy, id: 1 }]);
      await touch('touchEnd', []);
      await sleep(250);
      const dbl = await page.evaluate(() => {
        const v = document.querySelector('.lightbox');
        const img = document.querySelector('.lightbox-img');
        return { zoomed: v ? v.dataset.zoomed || '' : '', scale: Number((v && v.dataset.scale) || 0), transform: img ? img.style.transform : '' };
      });
      rec(`item4 double-tap zoom (${theme} ${w})`, dbl.zoomed === '1' && dbl.scale >= 2.2 && /scale\(2\.5\)/.test(dbl.transform), dbl);
      if (w === 390) await page.screenshot({ path: path.join(OUT, `item4-viewer-zoomed-${theme}-${w}.png`), animations: 'disabled' });

      await touch('touchStart', [{ x: cx, y: cy, id: 1 }]);
      await touch('touchEnd', []);
      await sleep(80);
      await touch('touchStart', [{ x: cx, y: cy, id: 1 }]);
      await touch('touchEnd', []);
      await sleep(220);
      const reset = await page.evaluate(() => {
        const v = document.querySelector('.lightbox');
        return { zoomed: v ? v.dataset.zoomed || '' : '', scale: Number((v && v.dataset.scale) || 0) };
      });
      rec(`item4 double-tap resets zoom (${theme} ${w})`, reset.zoomed === '0' && Math.abs(reset.scale - 1) < 0.05, reset);

      const py = Math.round(h * 0.55);
      await touch('touchStart', [{ x: cx - 36, y: py, id: 1 }, { x: cx + 36, y: py, id: 2 }]);
      await touch('touchMove', [{ x: cx - 100, y: py, id: 1 }, { x: cx + 100, y: py, id: 2 }]);
      await sleep(120);
      await touch('touchEnd', []);
      await sleep(150);
      const pinch = await page.evaluate(() => {
        const v = document.querySelector('.lightbox');
        return { zoomed: v ? v.dataset.zoomed || '' : '', scale: Number((v && v.dataset.scale) || 0) };
      });
      rec(`item4 pinch zoom scales image (${theme} ${w})`, pinch.zoomed === '1' && pinch.scale >= 1.6, pinch);

      await touch('touchStart', [{ x: cx - 100, y: py, id: 1 }, { x: cx + 100, y: py, id: 2 }]);
      await touch('touchMove', [{ x: cx - 20, y: py, id: 1 }, { x: cx + 20, y: py, id: 2 }]);
      await sleep(80);
      await touch('touchEnd', []);
      await sleep(120);
      const pinchReset = await page.evaluate(() => {
        const v = document.querySelector('.lightbox');
        return { scale: Number((v && v.dataset.scale) || 0), zoomed: v ? v.dataset.zoomed || '' : '' };
      });
      if (pinchReset.scale > 1.05) {
        await touch('touchStart', [{ x: cx, y: cy, id: 1 }]); await touch('touchEnd', []); await sleep(60);
        await touch('touchStart', [{ x: cx, y: cy, id: 1 }]); await touch('touchEnd', []); await sleep(200);
      }
      rec(`item4 pinch back resets to 1x (${theme} ${w})`, pinchReset.scale <= 1.25, pinchReset);

      const sy = Math.round(h * 0.55);
      await touch('touchStart', [{ x: Math.round(w * 0.82), y: sy, id: 1 }]);
      for (let k = 1; k <= 4; k++) {
        await touch('touchMove', [{ x: Math.round(w * (0.82 - 0.16 * k)), y: sy, id: 1 }]);
        await sleep(20);
      }
      await touch('touchEnd', []);
      await page.waitForFunction((want) => {
        const a = document.querySelector('.lightbox-thumb.active');
        return a && Number(a.getAttribute('data-idx')) === want;
      }, startIdx + 1, { timeout: 4000 }).catch(() => {});
      await page.waitForFunction(() => {
        const im = document.querySelector('.lightbox-img');
        const v = document.querySelector('.lightbox');
        return im && im.complete && im.naturalWidth > 0 && v && v.dataset.preloadedNext === '1';
      }, null, { timeout: 4000 }).catch(() => {});
      await sleep(250);
      const swiped = await page.evaluate(() => {
        const v = document.querySelector('.lightbox');
        const im = document.querySelector('.lightbox-img');
        return {
          activeIdx: (document.querySelector('.lightbox-thumb.active') || { getAttribute: () => null }).getAttribute('data-idx'),
          counter: (document.querySelector('.lb-counter') || {}).textContent || '',
          preloadedNext: v && v.dataset.preloadedNext === '1',
          loaded: !!(im && im.complete && im.naturalWidth > 0),
          zoomed: v ? v.dataset.zoomed || '' : '',
        };
      });
      rec(`item4 horizontal swipe advances album photo (${theme} ${w})`,
        Number(swiped.activeIdx) === startIdx + 1 && swiped.loaded && swiped.zoomed === '0' && swiped.preloadedNext, swiped);
      if (w === 390) await page.screenshot({ path: path.join(OUT, `item4-viewer-swiped-${theme}-${w}.png`), animations: 'disabled' });

      const noSender = await page.evaluate(async () => {
        const v = document.querySelector('.lightbox'); if (v && v._vxClose) v._vxClose();
        openLightbox([{ url: '/uploads/vx-stage22-small.png', src: '/uploads/vx-stage22-small.png' }], 0, {});
        await new Promise((r) => setTimeout(r, 180));
        const av = document.querySelector('.lightbox .lb-av');
        return av ? { hidden: av.hidden, display: getComputedStyle(av).display, text: av.textContent } : null;
      });
      rec(`item4 empty avatar circle hidden when no sender (${theme} ${w})`,
        noSender && noSender.hidden && noSender.display === 'none' && noSender.text === '', noSender);

      await page.evaluate(() => {
        const v = document.querySelector('.lightbox'); if (v && v._vxClose) v._vxClose();
        openViewer('/uploads/vx-stage22-a1.png', 'image', '/uploads/vx-stage22-a1.png');
      });
      await page.waitForSelector('.lightbox-img', { timeout: 4000 });
      await page.waitForFunction(() => { const im = document.querySelector('.lightbox-img'); return im && im.complete && im.naturalWidth > 0; }, null, { timeout: 6000 }).catch(() => {});
      await sleep(250);
      const startY = Math.round(h * 0.3), endY = Math.round(h * 0.78);
      await touch('touchStart', [{ x: cx, y: startY, id: 1 }]);
      for (let k = 1; k <= 5; k++) {
        await touch('touchMove', [{ x: cx + 4, y: Math.round(startY + (endY - startY) * k / 5), id: 1 }]);
        await sleep(25);
      }
      const during = await page.evaluate(() => {
        const v = document.querySelector('.lightbox');
        const img = document.querySelector('.lightbox-img');
        return { gesture: v ? v.dataset.gesture || '' : '', ty: Number((v && v.dataset.ty) || 0), dragging: !!(v && v.classList.contains('dragging-down')), opacity: img ? getComputedStyle(img).opacity : '' };
      });
      await touch('touchEnd', []);
      await page.waitForFunction(() => !document.querySelector('.lightbox'), null, { timeout: 3000 }).catch(() => {});
      await sleep(200);
      const afterDrag = await page.evaluate(() => ({
        open: !!document.querySelector('.lightbox'),
        bodyOverflow: document.body.style.overflow,
        scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
      }));
      rec(`item4 drag down follows finger then closes (${theme} ${w})`,
        during.gesture === 'swipe-y' && during.dragging && during.ty > 100 && Number(during.opacity) < 1 &&
        !afterDrag.open && afterDrag.bodyOverflow !== 'hidden' && afterDrag.scrollW <= afterDrag.innerW,
        { during, afterDrag });
      rec(`item4 no page errors (${theme} ${w})`, pageErrors.length === 0, pageErrors);
    } catch (e) {
      rec(`item4 capture failed (${theme} ${w})`, false, String(e && e.stack || e));
    }
    await ctx.close();
  }
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-stage22-'));
  writeEvidenceImages();
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  let browser;
  try {
    await waitForBanner(child, PORT);
    const base = 'http://127.0.0.1:' + PORT;
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    await captureItem2(browser, base);
    await captureItem3(browser, base);
    await captureItem4(browser, base);
  } catch (e) {
    console.error('E2E ERROR', e);
    rec('unexpected error', false, String(e && e.stack || e));
  } finally {
    try { if (browser) await browser.close(); } catch (e) {}
    try { child.kill('SIGKILL'); } catch (e) {}
    try { cleanupEvidenceImages(); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
  const failed = RESULTS.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, 'results.json'),
    JSON.stringify({ total: RESULTS.length, passed: RESULTS.length - failed.length, failed: failed.length, results: RESULTS }, null, 2), 'utf8');
  console.log('SUMMARY', RESULTS.length - failed.length + '/' + RESULTS.length);
  process.exit(failed.length ? 1 : 0);
})();
