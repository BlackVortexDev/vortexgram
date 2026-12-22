# Liquid Glass chrome (iOS 26) — floating headers, bars, menus, modals

> Scope: restyle every header/top bar (chat list, chat room, contacts, settings + subpages,
> own profile, group/user/bot info panels, form sheets), floating bottom bars (tab bar,
> composer), menus and modals as iOS 26 "Liquid Glass" pills. OTP test mode and all
> permanent decisions stay untouched.

## Recipe (single source of truth: `public/tg/tokens.css` → `public/tg/liquid-glass.css`)
- Header container: `pointer-events: none`, children `pointer-events: auto`; floating
  (`position: absolute/fixed`) over scrolling content.
- Pills: 44px tall, `border-radius: 999px`, 10px gaps, 12px side/top inset (+ safe-area),
  press `scale(.96)`, `backdrop-filter: blur(18px) saturate(180%)` (+ `-webkit-`),
  light bg `rgba(235,235,240,.55)` / dark `rgba(60,60,67,.5)`,
  inset edge `rgba(255,255,255,.45)` light / `.15` dark,
  outer shadow `0 4px 14px rgba(0,0,0,.18)`.
- Three pills per header: leading circle (back/menu chevron pointing right in RTL + round
  unread badge: black bg/white text light, white bg/black text dark), center name pill
  (17px / 600 + blue verified check), trailing circle avatar or actions pill.
- Content clearance: ~76px + `env(safe-area-inset-top)`; content scrolls under glass.
- Bottom bar / composer / menus / modals reuse the same glass material.

## Files
- `public/tg/tokens.css`: append `--tg-lg-*` tokens for dark + day/light/ios (+ auto media),
  refresh `--tg-glass-bg/border/blur/sat/shadow` to the spec values.
- `public/tg/liquid-glass.css` (new, loaded last): shared `.glass-pill` / `.glass-header`
  recipe + overrides for `.cl-head`, `.conv-head`, `#view-host > .view-head`, `.prof-bar`,
  `.vx-info-topbar`, `.vx-form-toolbar` / `.gm-topbar`, `.vx-pill`, `.composer*`, `.vx-menu`,
  and modal/sheet surfaces (`.modal`, `.modal-box`, `.u-pop-box`, `.ai-sheet-box`,
  `.gm-sheet-card`, `.vx-palette-box`, `.emoji-pop`, `.tg-dialog`, `.tg-sheet`, …).
- `public/index.html`: link new CSS after `polish.css`; add glass classes; room header
  becomes three independent pills + verified check + unread badge; add unread badge to
  chat-list menu button.
- `public/app.js`: `renderRoomHeader` keeps `#conv-name` span + verified check + unread;
  `renderView` adds `.glass-header`/`.glass-pill`, badge, trailing avatar circle;
  `renderOwnProfile` adds glass classes + badge; `syncGlassUnread()` synced from
  `syncPillBadge`, `renderRoomHeader`, `renderView`, `renderOwnProfile`, `updateBottomNav`.
- `public/icons.js`: add the missing `badge-check` lucide path (fixes existing
  `I('badge-check')` calls in group/user info hero badges).
- `public/tg/group-info.js`, `tg/user-info.js`, `tg/bot-info.js`: restructure topbars into
  leading circle + center glass name pill (with verified check) + trailing actions pill.
- `public/sw.js`: bump `CACHE` and register `liquid-glass.css` + bumped asset versions.
- `tests/`: keep security regexes green (do not edit `liquid.css`), extend UI checks.

## Checks
1. `node --check public/*.js public/tg/*.js` (changed scripts) and boot server.
2. `node scripts/lint-theme.js` → no new violations (baseline: 1 pre-existing).
3. `npm test` green.
4. Playwright day + night at 390 / 532 / 768: chat list, room (content under glass),
   contacts, settings + general subpage, own profile, group/user/bot info, menu, modal,
   palette, composer, tab bar. Assert pill geometry (44px, 10px gaps, 12px inset), RTL
   order/chevron direction, pointer-events pass-through, settings header aligned with
   `.set-search` at 12px, unread badge colors, verified check color, no console errors,
   no horizontal overflow.
5. `npx cap sync android`, commit (force-add changed android assets), push, verify Render
   `/api/health` commit + swVersion.
