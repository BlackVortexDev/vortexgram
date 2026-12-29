'use strict';
/* Stage 21 item 9 — dedicated evidence for "inline keyboard under bubble".
   For day/night x 390/768 this renders a bot message with a multi-row inline
   keyboard (link + web_app icons), taps a callback button, waits for the bot
   to answer + edit the message, and taps a second callback button so the
   loading spinner is visible in the same frame. It asserts the DOM geometry
   (keyboard below bubble, icons rendered, spinner visible, edited marker +
   new markup applied) and writes screenshots + a results JSON. */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { chromium } = require(path.join(__dirname, '..', 'node_modules', 'playwright'));

const ROOT = path.resolve(__dirname, '..');
const PORT = 42171;
const PEPPER = 'test-pepper-value-that-is-at-least-32-chars-long-zzzz';
const OUT = path.join(ROOT, 'screenshots', 'stage21');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function seedDb(dir) {
  const users = [{ username: 'alice', uid: 101, displayName: 'Alice', salt: 'aa', passHash: 'x', phone: '09120000001' }];
  const db = {
    users, groups: [], messages: {}, pinned: {}, scheduled: [], renameRequests: [],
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
      BOT_KEY_PEPPER: PEPPER, BOT_PEPPER_FILE: path.join(os.tmpdir(), 'vx-stage21-ikb-pepper'),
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
async function api(base, method, p, token, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(base + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d };
}

const INITIAL_MARKUP = {
  inline_keyboard: [
    [{ text: 'تأیید سفارش', callback_data: 'order:confirm' }, { text: 'راهنمای خرید', url: 'https://example.com/docs' }],
    [{ text: 'نظرسنجی سریع', web_app: { app: 'poll' } }],
    [{ text: 'کپی کد پیگیری', copy_text: { text: 'VX-1042' } }, { text: 'لغو', callback_data: 'order:cancel' }],
  ],
};
const EDITED_MARKUP = {
  inline_keyboard: [
    [{ text: 'پیگیری سفارش', url: 'https://example.com/orders/1042' }, { text: 'نظرسنجی', web_app: { app: 'poll' } }],
    [{ text: 'بستن', callback_data: 'order:close' }, { text: 'کپی شماره', copy_text: { text: '1042' } }],
  ],
};
const STATUS_MARKUP = {
  inline_keyboard: [
    [{ text: 'بررسی وضعیت', callback_data: 'status:check' }, { text: 'سایت فروشگاه', url: 'https://example.com/shop' }],
    [{ text: 'نظرسنجی', web_app: { app: 'poll' } }],
  ],
};

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-stage21-ikb-'));
  const dbFile = seedDb(tmp);
  const child = startServer({ DB_FILE: dbFile, PORT: String(PORT) });
  const results = [];
  const rec = (name, ok, detail) => {
    results.push({ name, ok: !!ok, detail });
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''));
  };
  let browser;
  try {
    await waitForBanner(child, PORT);
    const base = 'http://127.0.0.1:' + PORT;
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const combinations = [['day', 'light', 390, 844], ['night', 'dark', 390, 844], ['day', 'light', 768, 1024], ['night', 'dark', 768, 1024]];
    for (const [theme, pref, w, h] of combinations) {
      const botName = 'ikb_' + theme + '_' + w;
      const created = await api(base, 'POST', '/api/bots', 'tokenAlice', {
        username: botName, displayName: 'Inline Bot', bio: 'نمایش کیبورد شیشه‌ای', commands: [{ name: '/start', description: 'شروع' }],
      });
      if (created.status !== 201) { rec('create bot ' + botName, false, created); continue; }
      const key = created.d.apiKey;
      const room = 'dm:alice|' + botName;

      const msgA = await api(base, 'POST', '/api/bot/sendMessage', key, {
        chatId: 'alice', text: 'سفارش جدید ثبت شد. برای ادامه یکی از گزینه‌ها را انتخاب کن.', reply_markup: INITIAL_MARKUP,
      });
      const msgB = await api(base, 'POST', '/api/bot/sendMessage', key, {
        chatId: 'alice', text: 'وضعیت ارسال مرسوله را بررسی کن.', reply_markup: STATUS_MARKUP,
      });
      if (msgA.status !== 201 || msgB.status !== 201) {
        rec('send messages ' + theme + ' ' + w, false, { a: msgA.status, b: msgB.status });
        continue;
      }
      const idA = msgA.d.messageId, idB = msgB.d.messageId;

      const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500, locale: 'fa-IR' });
      await ctx.addInitScript((o) => {
        localStorage.setItem('ft_token', o.t);
        localStorage.setItem('ft_me', JSON.stringify(o.m));
        localStorage.setItem('ft_me_ts', String(Date.now()));
        localStorage.setItem('vx_theme_pref', o.pref);
        localStorage.setItem('vx_theme', o.theme);
        localStorage.setItem('vx_theme_auto', 'off');
        localStorage.setItem('vx_pwa_dismissed', '1');
        try { navigator.serviceWorker.register = () => Promise.reject(new Error('sw')); } catch (e) {}
      }, { t: 'tokenAlice', m: { username: 'alice', uid: 101, displayName: 'Alice' }, pref, theme: theme === 'night' ? 'night' : 'day' });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e)));
      await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
      await sleep(1200);
      await page.evaluate((rid) => { try { openRoom(rid); } catch (e) {} }, room);
      await page.waitForFunction((ids) => {
        return ids.every((id) => {
          const el = document.querySelector('.msg[data-id="' + id + '"]');
          return el && el.querySelector('.vx-ikb');
        });
      }, [idA, idB], { timeout: 10000 });
      // Let lucide replace <i data-lucide> placeholders with <svg> and let any
      // chat-open transition finish so geometry is measured at rest.
      await page.waitForFunction(() => document.querySelectorAll('.vx-ikb-ico svg').length >= 4, { timeout: 6000 }).catch(() => {});
      await page.waitForFunction(() => {
        const btns = [...document.querySelectorAll('.vx-ikb-btn')];
        return btns.length >= 8 && btns.every((b) => b.getBoundingClientRect().height >= 40);
      }, { timeout: 4000 }).catch(() => {});
      await sleep(500);

      const before = await page.evaluate(({ a, b }) => {
        const info = (id) => {
          const wrap = document.querySelector('.msg[data-id="' + id + '"]');
          const bubble = wrap.querySelector(':scope > .bubble');
          const kb = wrap.querySelector(':scope > .vx-ikb');
          const br = bubble.getBoundingClientRect(), kr = kb.getBoundingClientRect();
          const rows = [...kb.querySelectorAll('.vx-ikb-row')];
          const btns = [...kb.querySelectorAll('.vx-ikb-btn')];
          return {
            rows: rows.length,
            buttons: btns.length,
            belowBubble: kr.top >= br.bottom - 1,
            kbW: Math.round(kr.width), bubbleW: Math.round(br.width),
            minH: Math.min(...btns.map((x) => Math.round(x.getBoundingClientRect().height))),
            urlIcons: [...kb.querySelectorAll('.vx-ikb-btn[data-kind="url"] .vx-ikb-ico svg')].length,
            webAppIcons: [...kb.querySelectorAll('.vx-ikb-btn[data-kind="web_app"] .vx-ikb-ico svg')].length,
            iconRightAligned: [...kb.querySelectorAll('.vx-ikb-btn[data-kind="url"]')].every((x) => {
              const i = x.querySelector('.vx-ikb-ico'); if (!i) return false;
              const ir = i.getBoundingClientRect(), xr = x.getBoundingClientRect();
              return ir.right <= xr.right + 1 && ir.left > xr.left + xr.width / 2;
            }),
          };
        };
        return { a: info(a), b: info(b), dataTheme: document.documentElement.getAttribute('data-theme'), scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth };
      }, { a: idA, b: idB });
      rec('initial multi-row keyboard under bubble with link/web_app icons (' + theme + ' ' + w + ')',
        before.a.rows >= 2 && before.b.rows >= 2 && before.a.belowBubble && before.b.belowBubble &&
        before.a.minH >= 40 && before.b.minH >= 40 && before.a.urlIcons >= 1 && before.a.webAppIcons >= 1 &&
        before.b.urlIcons >= 1 && before.b.webAppIcons >= 1 && before.a.iconRightAligned && before.b.iconRightAligned &&
        before.scrollW <= before.innerW && before.dataTheme === theme, before);

      // Tap a callback on message A -> spinner appears -> bot answers -> bot edits.
      const btnA = page.locator('.msg[data-id="' + idA + '"] .vx-ikb-btn[data-kind="callback"]').first();
      const tapResponseA = page.waitForResponse((r) => r.url().endsWith('/api/bot-callback/tap') && r.request().method() === 'POST');
      await btnA.click();
      const tapJsonA = await (await tapResponseA).json();
      const qidA = tapJsonA && tapJsonA.queryId;
      await page.waitForSelector('.msg[data-id="' + idA + '"] .vx-ikb-btn.is-busy[aria-busy="true"] .vx-ikb-spin:not([hidden])', { timeout: 4000 });
      const busyA = await page.evaluate((a) => {
        const btn = document.querySelector('.msg[data-id="' + a + '"] .vx-ikb-btn.is-busy');
        const sp = btn && btn.querySelector('.vx-ikb-spin');
        const r = sp && sp.getBoundingClientRect();
        return { busy: !!btn, aria: btn && btn.getAttribute('aria-busy'), spin: !!(sp && r && r.width >= 12 && r.height >= 12 && getComputedStyle(sp).display !== 'none'), anim: sp && getComputedStyle(sp).animationName };
      }, idA);
      rec('tap shows loading spinner on tapped callback button (' + theme + ' ' + w + ')', qidA && busyA.busy && busyA.aria === 'true' && busyA.spin && busyA.anim === 'vx-ikb-spin', busyA);

      // Bot answers the callback + edits the message (new text, edited flag, new keyboard).
      const ans = await api(base, 'POST', '/api/bot/answerCallbackQuery', key, { callback_query_id: qidA, text: 'تأیید شد' });
      const ed = await api(base, 'POST', '/api/bot/editMessageText', key, {
        roomId: room, messageId: idA, text: 'سفارش شمارهٔ ۱۰۴۲ تأیید شد ✅', reply_markup: EDITED_MARKUP,
      });
      rec('bot answer + editMessageText accepted (' + theme + ' ' + w + ')', ans.status === 200 && ed.status === 200, { ans: ans.status, ed: ed.status, edBody: ed.d });

      await page.waitForFunction((a) => {
        const wrap = document.querySelector('.msg[data-id="' + a + '"]');
        if (!wrap) return false;
        const body = wrap.querySelector('.bubble .msg-body');
        return body && body.textContent.includes('۱۰۴۲') && wrap.querySelector('.bubble .msg-ed') &&
          wrap.querySelectorAll('.vx-ikb-row').length === 2 && !wrap.querySelector('.vx-ikb-btn.is-busy');
      }, idA, { timeout: 7000 }).catch(() => {});
      await page.waitForFunction(() => document.querySelectorAll('.vx-ikb-ico svg').length >= 6, { timeout: 6000 }).catch(() => {});
      await sleep(450);

      // Tap message B's callback button and leave it pending so the loading state is captured.
      const btnB = page.locator('.msg[data-id="' + idB + '"] .vx-ikb-btn[data-kind="callback"]').first();
      const tapResponseB = page.waitForResponse((r) => r.url().endsWith('/api/bot-callback/tap') && r.request().method() === 'POST');
      await btnB.click();
      const tapJsonB = await (await tapResponseB).json();
      const qidB = tapJsonB && tapJsonB.queryId;
      await page.waitForSelector('.msg[data-id="' + idB + '"] .vx-ikb-btn.is-busy[aria-busy="true"] .vx-ikb-spin:not([hidden])', { timeout: 4000 });
      await sleep(150);

      const after = await page.evaluate(({ a, b }) => {
        const wrapA = document.querySelector('.msg[data-id="' + a + '"]');
        const wrapB = document.querySelector('.msg[data-id="' + b + '"]');
        const bubbleA = wrapA.querySelector(':scope > .bubble');
        const kbA = wrapA.querySelector(':scope > .vx-ikb');
        const bodyA = bubbleA.querySelector('.msg-body');
        const edA = bubbleA.querySelector('.msg-meta .msg-ed');
        const btnsA = [...kbA.querySelectorAll('.vx-ikb-btn')];
        const brA = bubbleA.getBoundingClientRect(), krA = kbA.getBoundingClientRect();
        const bubbleB = wrapB.querySelector(':scope > .bubble');
        const kbB = wrapB.querySelector(':scope > .vx-ikb');
        const brB = bubbleB.getBoundingClientRect(), krB = kbB.getBoundingClientRect();
        const sbtn = kbB.querySelector('.vx-ikb-btn.is-busy');
        const sp = sbtn && sbtn.querySelector('.vx-ikb-spin');
        const spr = sp && sp.getBoundingClientRect();
        const sbr = sbtn && sbtn.getBoundingClientRect();
        return {
          editedText: bodyA.textContent.replace(/\s+/g, ' ').trim(),
          editedMark: edA ? edA.textContent : '',
          aRows: kbA.querySelectorAll('.vx-ikb-row').length,
          aButtons: btnsA.length,
          aUrlIcons: kbA.querySelectorAll('.vx-ikb-btn[data-kind="url"] .vx-ikb-ico svg').length,
          aWebAppIcons: kbA.querySelectorAll('.vx-ikb-btn[data-kind="web_app"] .vx-ikb-ico svg').length,
          aBelow: krA.top >= brA.bottom - 1,
          bBelow: krB.top >= brB.bottom - 1,
          bBusy: !!(sbtn && sbtn.getAttribute('aria-busy') === 'true'),
          bSpinVisible: !!(sp && spr && spr.width >= 12 && spr.height >= 12 && spr.left >= sbr.left && spr.right <= sbr.right && getComputedStyle(sp).display !== 'none'),
          bSpinAnim: sp && getComputedStyle(sp).animationName,
          width: Math.round(krA.width), bubbleWidth: Math.round(brA.width),
          scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
          msgScrollW: (() => { const m = document.getElementById('messages'); return m ? m.scrollWidth : 0; })(),
          msgClientW: (() => { const m = document.getElementById('messages'); return m ? m.clientWidth : 0; })(),
        };
      }, { a: idA, b: idB });

      const editedOk = after.editedText.includes('سفارش شمارهٔ ۱۰۴۲ تأیید شد') && after.editedMark === 'ویرایش‌شده' &&
        after.aRows === 2 && after.aButtons === 4 && after.aUrlIcons === 1 && after.aWebAppIcons === 1;
      rec('tap -> bot edit updates bubble text, adds ویرایش‌شده and replaces keyboard (' + theme + ' ' + w + ')', editedOk, {
        editedText: after.editedText, mark: after.editedMark, rows: after.aRows, buttons: after.aButtons, urlIcons: after.aUrlIcons, webIcons: after.aWebAppIcons,
      });
      const loadingOk = !!(qidB && after.bBusy && after.bSpinVisible && after.bSpinAnim === 'vx-ikb-spin');
      rec('second message shows pending callback loading spinner (' + theme + ' ' + w + ')', loadingOk, {
        qidB, busy: after.bBusy, spinVisible: after.bSpinVisible, anim: after.bSpinAnim,
      });
      rec('keyboard stays below bubble and inside viewport with no overflow (' + theme + ' ' + w + ')',
        after.aBelow && after.bBelow && after.scrollW <= after.innerW && after.msgScrollW <= after.msgClientW + 1,
        { aBelow: after.aBelow, bBelow: after.bBelow, kbW: after.width, bubbleW: after.bubbleWidth, scrollW: after.scrollW, innerW: after.innerW, msgScrollW: after.msgScrollW, msgClientW: after.msgClientW });

      // Scroll to the latest activity, then capture the dedicated frames.
      await page.evaluate(() => { const m = document.getElementById('messages'); if (m) m.scrollTop = m.scrollHeight; });
      await sleep(250);
      const mainShot = path.join(OUT, 'item9-inline-keyboard-' + theme + '-' + w + '.png');
      await page.screenshot({ path: mainShot, animations: 'disabled' });
      const clipOf = async (id) => page.evaluate((mid) => {
        const el = document.querySelector('.msg[data-id="' + mid + '"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const x = Math.max(0, Math.floor(r.left - 6));
        const y = Math.max(0, Math.floor(r.top - 6));
        const wd = Math.min(window.innerWidth - x, Math.ceil(r.width + 12));
        const ht = Math.min(window.innerHeight - y, Math.ceil(r.height + 12));
        return { x, y, width: wd, height: ht };
      }, id);
      await sleep(150);
      const clipA = await clipOf(idA), clipB = await clipOf(idB);
      const editedShot = path.join(OUT, 'item9-inline-keyboard-edited-' + theme + '-' + w + '.png');
      const loadingShot = path.join(OUT, 'item9-inline-keyboard-loading-' + theme + '-' + w + '.png');
      if (clipA) await page.screenshot({ path: editedShot, clip: clipA, animations: 'disabled' });
      if (clipB) await page.screenshot({ path: loadingShot, clip: clipB, animations: 'disabled' });
      const shotsOk = [mainShot, editedShot, loadingShot].every((f) => fs.existsSync(f) && fs.statSync(f).size > 3000);
      rec('screenshots saved (' + theme + ' ' + w + ')', shotsOk,
        { main: path.basename(mainShot), edited: path.basename(editedShot), loading: path.basename(loadingShot), bytes: [mainShot, editedShot, loadingShot].map((f) => fs.existsSync(f) ? fs.statSync(f).size : 0) });
      rec('no page errors (' + theme + ' ' + w + ')', pageErrors.length === 0, pageErrors);
      await ctx.close();
    }
  } catch (e) {
    console.error('E2E ERROR', e);
    rec('unexpected error', false, String(e && e.stack || e));
  } finally {
    try { if (browser) await browser.close(); } catch (e) {}
    try { child.kill('SIGKILL'); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, 'item9-inline-keyboard-results.json'),
    JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length, results }, null, 2), 'utf8');
  console.log('SUMMARY', results.length - failed.length + '/' + results.length);
  process.exit(failed.length ? 1 : 0);
})();
