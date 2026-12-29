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
function seedDb(dir) {
  const users = [
    { username: 'alice', uid: 101, displayName: 'Alice', salt: 'aa', passHash: 'x', phone: '09120000001' },
    { username: 'bob', uid: 102, displayName: 'Bob', salt: 'bb', passHash: 'x', phone: '09120000002' },
  ];
  const msgs = [
    { id: 'wp1', roomId: 'dm:alice|bob', from: 'bob', fromName: 'Bob', kind: 'text', content: 'سلام! پس‌زمینه جدید چت رو دیدی؟', time: NOW - 900000, reactions: {}, silent: false },
    { id: 'wp2', roomId: 'dm:alice|bob', from: 'alice', fromName: 'Alice', kind: 'text', content: 'آره، شیشه‌ای و نرمه! هدر و نوار پیام هم شفاف شدن.', time: NOW - 840000, reactions: {}, silent: false },
    { id: 'wp3', roomId: 'dm:alice|bob', from: 'bob', fromName: 'Bob', kind: 'text', content: 'می‌تونم رنگ ساده یا عکس خودم رو هم بذارم؟', time: NOW - 780000, reactions: {}, silent: false },
    { id: 'wp4', roomId: 'dm:alice|bob', from: 'alice', fromName: 'Alice', kind: 'text', content: 'بله! از تنظیمات > پس‌زمینه چت پیش‌نمایش زنده داره.', time: NOW - 720000, reactions: {}, silent: false },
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

async function newPage(browser, { theme, pref, w, h }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500, locale: 'fa-IR' });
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

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-stage22-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  let browser;
  try {
    await waitForBanner(child, PORT);
    const base = 'http://127.0.0.1:' + PORT;
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    await captureItem2(browser, base);
  } catch (e) {
    console.error('E2E ERROR', e);
    rec('unexpected error', false, String(e && e.stack || e));
  } finally {
    try { if (browser) await browser.close(); } catch (e) {}
    try { child.kill('SIGKILL'); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
  const failed = RESULTS.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, 'results.json'),
    JSON.stringify({ total: RESULTS.length, passed: RESULTS.length - failed.length, failed: failed.length, results: RESULTS }, null, 2), 'utf8');
  console.log('SUMMARY', RESULTS.length - failed.length + '/' + RESULTS.length);
  process.exit(failed.length ? 1 : 0);
})();
