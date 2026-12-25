# Identity cards + Live theme builder (Stage 10)

> Scope: opt-in public profile "کارت هویت" with QR / PNG export / share link
> (`/id/:username`), privacy-aware avatar/bio resolution, and a full theme
> builder (mode, theme, accent, glass, aurora, wallpapers, typography, radii,
> density, bubbles, animations) with 5 built-in presets, up to 12 saved
> presets, apply and reset. No new dependencies; CSP, OTP test mode,
> auth-gated `/uploads`, `?v=`-free `.tgs` and the service worker stay intact.

## Data model (`server.js`, Stage 10 block)
- Stored on `user.identity`; `identityView(u)` normalizes defaults
  (`enabled: true`, `style: 'glass'`, `accent: 'blue'`, `showSince: true`,
  `accentCustom: ''`, `updatedAt: 0`) and maps legacy `purple` → `violet`.
- `IDENTITY_ACCENTS = blue, cyan, green, pink, orange, red, ios, indigo, teal,
  amber, rose, violet, sky, lime, custom`;
  `IDENTITY_STYLES = glass, aurora, midnight, sunset`;
  `IDENTITY_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/`.
- `identityValidatePatch(body)` validates types and lengths (headline ≤ 80,
  location ≤ 60, website ≤ 160 with `http(s)://` + hostname check, accent in
  whitelist, custom accent hex, style whitelist, booleans for `enabled` /
  `showSince`), collapses control characters and whitespace on text fields.
  `accentCustom` is cleared whenever accent is not `custom`.
- `identityCardFor(viewer, target, viewerIsAdmin)` returns only public fields
  (`username, uid, displayName, avatar, bio, isPremium, isAdmin, isSelf,
  headline, location, website, accent, accentCustom, style, showSince,
  enabled, memberSince, updatedAt`). Avatar and bio are gated by the existing
  privacy tiers (`canSeeField(..., 'profilePhoto')` / `'bio'`), with self and
  admin always allowed. No phone, birthday, contacts or private fields.

## REST
- `GET /api/identity` → `{ ok, identity }` (own normalized identity).
- `PUT /api/identity` (rate limit `settingsRateOk('identity:'+username, 30,
  60000)` → 429) → validates patch, merges, saves, returns
  `{ ok, identity, me }`.
- `GET /api/identity/:username` → 404 unknown user; 403
  `{ error: 'کارت هویت این کاربر عمومی نیست', hidden: true }` when the target
  disabled the card and the viewer is neither self nor admin; otherwise
  `{ ok, card }`.
- `GET /id/:username` → 302 `/app?identity=<username>` for valid
  `[A-Za-z0-9_]{1,64}` usernames, else `/app`.

## Client — identity card (`public/identity.js`, `window.VXIdentity`)
- Surface: `openCard(username, { edit })`, `closeCard()`, `renderBuilder(body)`,
  `isOpen()`, `cardLink(username)`, `debugState()`.
- Overlay (`.vx-id-overlay`, registered in `VX_FULL_OVERLAYS`): header with
  close + share/download buttons, live glass card (`.vx-id-card` with
  `data-style` and `--vx-id-accent`), avatar/display name/badges/headline/bio/
  meta rows (location, website link with `rel="noopener noreferrer"`, member
  since via `Intl.DateTimeFormat('fa-IR')`), QR code rendered locally with
  `VXQR.encode` SVG (no network/CDN), short link `/id/<username>`, copy link,
  PNG export rendered on-device from a canvas (download event,
  `<username>-card.png`), Web Share when available, «پیام» action for other
  users (`#id-chat` → `openDM`).
- Editor (self only, `edit: true`): enabled/`#id-public` switch, headline,
  location, website, style chips, accent swatches + custom color input,
  showSince switch, live preview updates before saving, `#id-save` PUT with
  inline status (`.ok` / `.err`), save failure keeps draft.
- Privacy state: 403 renders `.vx-id-error` with «این کارت هویت عمومی نیست»
  and a close button; no card data is shown.
- Deep link: `enterApp` parses `?identity=` into `state._deepIdentity` and the
  WS ready handler opens the overlay once the socket is ready; `/id/:username`
  redirects to `/app?identity=...`.
- User text is only written with `textContent` / DOM APIs; haptics via
  `navigator.vibrate`; RTL-first Persian UI; 44px touch targets; reduced
  motion honored.

## Client — live theme builder (`public/identity.js` + `VXDesign`)
- Rendered in Settings → «تم‌ساز» (`SETCATS['theme-builder']`, appearance row
  `settingsNavigate('theme-builder', null)`).
- Controls: mode (system/dark/light), theme (night/day/cyber/matrix/…), accent
  swatches, glass toggle, aurora toggle, wallpaper, animations, wall motion,
  reduce-glass, UI radius, bubble radius, bubble style, density, font, text
  scale. Every control calls the existing `VXDesign` setters
  (`setPref`, `setTheme`, `setAccent`, `setGlass`, `setAurora`, `setWallpaper`,
  `setBubbleRadius`, etc.) so changes apply live and persist in the existing
  `vx_*` localStorage keys.
- Built-in presets: `aurora-night` (شب شفق), `day-calm` (روز آرام),
  `neon-cyber` (نئون سایبر), `matrix-green` (ماتریکس), `sunset-warm` (غروب
  گرم) — each applies a full `VXDesign` snapshot.
- Saved presets in `localStorage.vx_theme_presets` (max 12, `{ id, name,
  when, snap }`), with name input `#tb-save-name`, save `#tb-save`, apply
  `[data-tb-apply-saved]`, delete `[data-tb-delete]` (confirmed via
  `uConfirm`), and reset `[data-tb="reset"]` (confirmed) → `VXDesign.reset()`
  + `applyAppearance()`.
- Preview card reflects current mode/accent/glass/wallpaper; all controls are
  token-styled and ≥44px.

## Styles (`public/tg/identity.css`)
- Token-only (`--tg-lg-*`, `--tg-glass-*`, `--tg-accent*`, `--tg-text`,
  `--tg-surface*`, radius/spacing/type tokens); no colour literals, gradients
  or coloured box-shadows (theme lint reports only the pre-existing
  `public/tg/phase5.css:785` baseline).
- Covers overlay/shell/top bar, identity card styles (glass/aurora/midnight/
  sunset), QR block, editor inputs/switches/chips/swatches, error state, theme
  builder page/hero/preview/sections/chips/swatches/switches/preset cards/
  saved list, `html.vx-liq-off` opaque fallback, reduced-motion rules, and
  390/532/768 responsive layout.

## Wiring / versions
- `public/app.js`: `SETCATS['theme-builder']`, `renderSettingsPage` branch
  calling `VXIdentity.renderBuilder(body)`, appearance page «تم‌ساز» row,
  own profile `.prof-acts [data-act="identity"]` + own profile menu entry,
  other-profile `[data-act="identity"]` button, deep-link `_deepIdentity`
  parse/open, `VX_FULL_OVERLAYS` entry `.vx-id-overlay`.
- `public/tg/user-info.js`: quick action `identity` («کارت هویت») in the user
  info panel for self and others, dispatching `VXIdentity.openCard(username,
  { edit: isSelf })`.
- `public/index.html`: `app.js?v=329`, `identity.js?v=1`,
  `tg/identity.css?v=1`, `tg/user-info.js?v=83`.
- `public/sw.js`: `CACHE = 'vortex-v492'`, `SHELL` includes
  `/tg/identity.css?v=1`, `/identity.js?v=1`, `/app.js?v=329`,
  `/tg/user-info.js?v=83`.
- `tests/identity.test.js` (added to `npm test`) covers REST validation and
  errors, `purple`→`violet`, control-char collapsing, custom hex store/clear,
  persistence, privacy tiers (avatar/bio), `showSince`/`memberSince`, opt-out
  403 hidden vs self/admin 200, unknown 404, `/id/:username` redirect, client
  wiring (settings category, profile buttons, user-info action, deep link,
  overlay), version sync, CSS token constraints and served CSP.
- E2E Playwright verify (two users, day/night × 390/532/768) passed 6/6:
  editor live preview + save, QR SVG, copy link, PNG download, read-only card
  for another user, `/id/:username` deep link, opt-out 403 hidden error +
  re-enable, theme builder controls/presets/save/apply/delete/reset, no
  overflow, 44px targets, RTL, no console/page errors.
