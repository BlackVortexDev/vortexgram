'use strict';
// Stage 22 item 2 — chat wallpapers, glass chrome and adaptive blur.
// Static contract for the wallpaper stylesheet/settings UI + runtime tests for
// design.js (wallpaper modes, blur adaptation after an FPS sample, restore).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'tg', 'wallpaper.css'), 'utf8');
const DESIGN = fs.readFileSync(path.join(ROOT, 'public', 'design.js'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');

function makeEnv(store) {
  store = store || {};
  const listeners = {};
  function makeClassList(owner) {
    return {
      _set: new Set(),
      add(c) { this._set.add(c); owner._attrs['.' + c] = '1'; },
      remove(c) { this._set.delete(c); delete owner._attrs['.' + c]; },
      toggle(c, on) { if (on === undefined ? !this._set.has(c) : on) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    };
  }
  const root = {
    _attrs: {},
    style: {
      _props: {},
      setProperty(k, v) { this._props[k] = v; },
      removeProperty(k) { delete this._props[k]; },
      getPropertyValue(k) { return this._props[k] || ''; },
    },
    setAttribute(k, v) { this._attrs[k] = String(v); },
    removeAttribute(k) { delete this._attrs[k]; },
    getAttribute(k) { return this._attrs[k] === undefined ? null : this._attrs[k]; },
  };
  root.classList = makeClassList(root);
  const meta = { _content: '', setAttribute(k, v) { if (k === 'content') this._content = v; }, getAttribute() { return this._content; } };
  const el = () => ({
    style: { setProperty() {}, removeProperty() {} },
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {}, getAttribute() { return null; }, appendChild() {}, insertBefore() {},
    id: '', innerHTML: '', textContent: '',
  });
  const sandbox = {
    document: {
      documentElement: root,
      body: { insertBefore() {}, appendChild() {}, firstChild: null },
      readyState: 'complete', hidden: false,
      createElement: el,
      getElementById(id) { return id === 'vx-aurora' ? { id: 'vx-aurora' } : null; },
      querySelector(sel) { return sel.indexOf('theme-color') >= 0 ? meta : null; },
      addEventListener() {},
    },
    window: {
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      matchMedia(q) { return { matches: false, media: q, addEventListener() {}, removeEventListener() {} }; },
      dispatchEvent() { return true; },
    },
    localStorage: {
      getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem(k, v) { store[k] = String(v); },
      removeItem(k) { delete store[k]; },
    },
    navigator: { deviceMemory: 8, hardwareConcurrency: 8, connection: {} },
    matchMedia(q) { return { matches: false, media: q, addEventListener() {}, removeEventListener() {} }; },
    setTimeout: () => 0,
    requestAnimationFrame: () => 0,
    CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
    console,
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(DESIGN, sandbox, { filename: 'design.js' });
  return { api: sandbox.window.VXDesign, root, store };
}

test('stage22 item 2: wallpaper stylesheet defines theme-token default, presets, solid, custom and subtle noise', () => {
  assert.match(INDEX, /tg\/wallpaper\.css\?v=\d+/, 'index loads the wallpaper stylesheet');
  assert.match(CSS, /\[data-wallpaper="none"\]\s*\{[\s\S]*?--wall-image:[\s\S]*?radial-gradient/,
    'default wallpaper is a soft multicolour radial stack');
  for (const id of ['grad-ocean', 'grad-sunset', 'grad-aurora', 'grad-forest', 'pattern-dots', 'pattern-grid', 'pattern-bubbles']) {
    assert.match(CSS, new RegExp('\\[data-wallpaper="' + id + '"\\]\\s*\\{[\\s\\S]*?--wall-image:'), 'preset ' + id + ' defines --wall-image');
  }
  assert.match(CSS, /\[data-wallpaper="solid"\][\s\S]*?--wall-solid:\s*var\(--chat-solid/, 'solid mode uses the picked colour');
  assert.match(CSS, /\[data-wallpaper="custom"\][\s\S]*?--wall-image:\s*var\(--chat-bg-img/, 'custom mode uses the uploaded image');
  assert.match(CSS, /--wall-noise:\s*url\("data:image\/svg\+xml,[^"]*feTurbulence/, 'subtle SVG noise layer');
  assert.match(CSS, /#conversation::after,\s*\.wp-preview::before,\s*\.wp-swatch::before\s*\{[\s\S]*?background-image:\s*var\(--wall-noise, none\),\s*var\(--wall-image, none\)/,
    'wallpaper layer paints noise + selected image');
  // No raw colour literals anywhere in the new stylesheet (tokens only).
  const code = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(code), 'no colour literals in wallpaper.css');
  // Gradients are only stored in custom properties; painted rules use var(...).
  const decls = [...code.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)];
  for (const [, prop, val] of decls) {
    if (/gradient\(/.test(val)) assert.ok(prop.startsWith('--'), 'gradient only in custom property, found ' + prop);
  }
});

test('stage22 item 2: glass header/composer/popups become translucent over wallpapers', () => {
  assert.match(CSS, /html\[data-wallpaper\] \.conv-head,\s*html\[data-wallpaper\] \.composer\s*\{[\s\S]*?background:\s*color-mix\(in srgb, var\(--surface-solid\) 58%, transparent\)/,
    'header and composer use translucent surface fill');
  assert.match(CSS, /backdrop-filter:\s*blur\(var\(--wall-glass-blur, 24px\)\)\s*saturate\(180%\)/, 'header/composer keep glass blur');
  assert.match(CSS, /html\[data-wallpaper\] \.tg-panel-new[\s\S]*?\.vx-tg-dialog\s*\{[\s\S]*?color-mix\(in srgb, var\(--surface-solid\) 70%, transparent\)/,
    'popups and dialogs are glassy too');
  assert.match(CSS, /html\[data-wall-perf="low"\] #conversation::after\s*\{\s*background-image:\s*var\(--wall-image, none\)/, 'low FPS drops the noise layer');
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?#conversation::after/, 'reduced motion disables wallpaper transitions');
});

test('stage22 item 2: settings page offers presets, solid colour, image upload, preview, blur and FPS check', () => {
  for (const needle of [
    'WP_PRESETS', 'wp-preview', 'wp-preset-grid', 'wp-solid-color', 'wp-solid-apply',
    'wp-image-input', 'wp-image-pick', 'wp-image-remove', 'wp-image-preview',
    'wp-blur', 'wp-bright', 'wp-measure', 'wp-perf-note', 'measurePerformance',
    'wpReadImageFile', 'wpApplyWallpaperMode', 'wpUpdatePreview', 'VXRefreshWallpaperPreview',
  ]) assert.ok(APP.includes(needle), 'settings UI includes ' + needle);
  assert.match(APP, /id="wp-preview"[\s\S]*?aria-label="/, 'preview has an accessible label');
  assert.match(APP, /id="wp-presets"[\s\S]*?role="radiogroup"/, 'presets are an accessible radiogroup');
  assert.match(APP, /id="wp-solid-color"[^>]*aria-label=/, 'color input has aria-label');
  assert.match(APP, /type="file" id="wp-image-input"[^>]*accept="image\//, 'image input accepts images');
  assert.match(APP, /wpReadImageFile[\s\S]*?canvas[\s\S]*?toDataURL\('image\/jpeg'/, 'uploaded image is resized/compressed');
  assert.match(APP, /localStorage\.setItem\('vx_bgimg'/, 'image persists locally');
  assert.match(APP, /localStorage\.setItem\('vx_bg',/, 'solid colour persists locally');
  assert.match(APP, /--chat-solid[\s\S]*?--chat-bg-img/, 'applyBackground writes solid + image CSS variables');
  assert.match(APP, /if \(res && res\.reduced\) toast\(/, 'FPS drop feedback shown in settings');
});

test('stage22 item 2: design runtime supports solid/custom and lowers blur when FPS drops', () => {
  const { api, root, store } = makeEnv({});
  // No wallpaper by default = new soft multicolour default layer.
  assert.strictEqual(root.getAttribute('data-wallpaper'), 'none');
  assert.strictEqual(root.getAttribute('data-wall-perf'), 'high');

  api.setWallpaper('solid');
  assert.strictEqual(root.getAttribute('data-wallpaper'), 'solid');
  assert.strictEqual(store.vx_wallpaper, 'solid');
  store.vx_bg = '#336699';
  api.syncWallpaper();
  assert.strictEqual(root.getAttribute('data-wallpaper'), 'solid');

  api.setWallpaper('custom');
  assert.strictEqual(root.getAttribute('data-wallpaper'), 'none', 'custom without an image falls back to default');
  store.vx_bgimg = 'data:image/png;base64,AAAA';
  api.syncWallpaper();
  assert.strictEqual(root.getAttribute('data-wallpaper'), 'custom');

  // High-end sample keeps the user's blur.
  api.setWallpaper('grad-ocean');
  api.setWallBlur(24);
  assert.strictEqual(root.style._props['--wall-blur'], '24px');
  let res = api.applyPerfSample(60);
  assert.strictEqual(res.reduced, false);
  assert.strictEqual(api.effectiveWallBlur, 24);
  assert.strictEqual(root.getAttribute('data-wall-perf'), 'high');

  // Low FPS sample clamps effective blur to 2px and targets glass blur 10px.
  res = api.applyPerfSample(24);
  assert.strictEqual(res.reduced, true);
  assert.strictEqual(api.wallPerf.fps, 24);
  assert.strictEqual(api.wallPerf.low, true);
  assert.strictEqual(root.getAttribute('data-wall-perf'), 'low');
  assert.strictEqual(api.effectiveWallBlur, 2);
  assert.strictEqual(root.style._props['--wall-blur'], '2px');
  assert.strictEqual(root.style._props['--wall-glass-blur'], '10px');
  // User preference is preserved so a healthy sample restores it.
  assert.strictEqual(api.wallBlur, 24);
  res = api.applyPerfSample(59);
  assert.strictEqual(res.reduced, false);
  assert.strictEqual(api.effectiveWallBlur, 24);
  assert.strictEqual(root.style._props['--wall-blur'], '24px');
  assert.strictEqual(root.style._props['--wall-glass-blur'], '24px');

  // Promise API accepts a deterministic sample too.
  return api.measurePerformance({ sampleFps: 20 }).then((r) => {
    assert.strictEqual(r.reduced, true);
    assert.strictEqual(api.wallPerf.fps, 20);
  });
});

test('stage22 item 2: VXDesign.set and settings compatibility are wired for the settings UI', () => {
  const { api, root } = makeEnv({});
  api.set('wallpaper', 'grad-sunset');
  assert.strictEqual(api.wallpaper, 'grad-sunset');
  api.set('wallBlur', 18);
  assert.strictEqual(api.wallBlur, 18);
  assert.strictEqual(root.style._props['--wall-blur'], '18px');
  api.set('wallBright', 0.8);
  assert.strictEqual(api.wallBright, 0.8);
  api.set('wallMotion', false);
  assert.strictEqual(api.wallMotion, false);
  const s = api.settings;
  assert.strictEqual(s.wallpaper, 'grad-sunset');
  assert.strictEqual(s.wallBlur, 18);
  assert.strictEqual(s.wallBright, 0.8);
});
