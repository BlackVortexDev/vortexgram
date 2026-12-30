# Chat refresh — Stage 24 static design board

Open `index.html` in a browser to see the design contract used before implementing
`public/tg/stage24.css` and `public/stage24.js`.

Scope: Section 2 (chat list) and Section 3 (conversation) only, plus the
brand/PWA install surface (Section 1) and quality checks (Section 4).

Key decisions:

- **Grid & radii:** 8px spacing grid, sheet 28 / tile 12 / button 999.
- **Type scale:** 11 / 13 / 17, Vazirmatn.
- **Accent:** one accent (`--tg-accent` = `#0a84ff` in day), unread badge uses it;
  muted unread badges fall back to slate grey.
- **Glass:** translucent tokens (`--tg-glass-bg`, `--tg-glass-border`) over the
  app wallpaper so the colour moves through surfaces; backdrop blur 18–22px.
  Glass only on top-level chrome (header, search, tabs, install chip, composer,
  day separator, long-press menu), never on every row.
- **Chat list row (RTL):** avatar right (online dot, group/bot badge), name +
  pin/mute flags, last message preview (media icon + "شما:" prefix), smart time
  left (today clock / «دیروز» / compact date), unread badge below time.
- **Conversation:** grouped runs with 2px inside / 8px between, tail on last
  bubble only, fixed per-sender name colour, ticks + «ویرایش‌شده» + time beside
  text, sticky glass day separators, unread divider with jump control, FAB with
  counter, reply/swipe, composer send/mic morph, draft/reply/edit bars.
- **Motion:** spring 220–320ms, disabled under `prefers-reduced-motion`.
- **Virtualization:** lists above 140 rows render a window of 74px rows plus
  three buffer rows above/below.
- **No new CSP origins or CDNs;** all icons are Lucide via existing `ic()`.

Audit screenshots live under `screenshots/stage24/` (gitignored):
`before/`, `after1/` … `after9/`, with `metrics-*.json` per tag.
