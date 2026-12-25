# Identity cards hardening (Stage 11)

> Scope: privacy-by-default identity cards, Unicode sanitization for user text,
> anti-enumeration responses, a 60/min rate limit on card reads, and a
> lightweight SSR Liquid Glass public card page at `/id/:username` with
> OpenGraph/Twitter metadata. No new dependencies; CSP (`script-src 'self'`),
> OTP test mode, auth-gated `/uploads`, `?v=`-free `.tgs`, and the service
> worker stay intact.

## 1) Private by default
- `identityView(u)` now returns `enabled: src.enabled === true`. Legacy users
  without `user.identity`, and users who never explicitly opted in, stay
  private. The old `enabled !== false` default was removed.
- `public/identity.js` follows the same rule everywhere (`fieldsFromCard`,
  `draftFromCard`, `previewData`, `buildEditor`, `saveIdentity`, PNG export
  state, `renderLoaded`). Editor switch `#id-public` («نمایش عمومی کارت») is
  off by default and its hint explains: «کارت به‌صورت پیش‌فرض خصوصی است؛ با
  روشن کردن این گزینه لینک عمومی کارت برای همه نمایش داده می‌شود.» Own card
  shows «پیش‌نمایش · خصوصی» until explicitly enabled.

## 2) Unicode sanitization
- Added `sanitizeUserLine(v)` in `server.js`:
  - strips format/bidi characters `U+200B–U+200F`, `U+202A–U+202E`,
    `U+2066–U+2069`, `U+FEFF`;
  - removes C0/C1 control characters (`U+0000–U+001F`, `U+007F–U+009F`);
  - collapses whitespace and trims.
- Used by `identityView` (`headline`, `location`, `website`),
  `identityValidatePatch`’s `cleanLine` and website validation, identity
  `displayName` output, and every `displayName` write path: `POST
  /api/register`, `POST /api/complete-register`, `POST /api/rename`, `POST
  /api/admin/displayname`, `POST /api/admin/requests/:id` (approval),
  `PATCH /api/user/me`.

## 3) Anti-enumeration
- `GET /api/identity/:username` returns one identical response for a missing
  user and a private/disabled card viewed by a non-self/non-admin:
  `404 { error: 'کارت هویت پیدا نشد' }`. No `hidden` flag or differing message
  leaks card existence; owner and admin still see their own/any card.
- Client `showError` no longer distinguishes private cards; it shows the
  generic «کارت هویت پیدا نشد».

## 4) Rate limit
- `GET /api/identity/:username` is capped at 60 requests/minute per
  authenticated user + IP via `authRateOk('identity-get:<user>:<ip>', 60,
  60000)`; the 61st request gets `429` with `Retry-After: 60`. Separate users
  or separate IPs keep separate buckets.

## 5) SSR public page `/id/:username`
- Replaced the 302 redirect with a server-rendered HTML page for publicly
  enabled cards (no login, no client script).
- Renders only public fields: display name, headline, accent colour (token
  custom property + top bar/orb), server-side QR SVG for the canonical card
  URL, and «باز کردن در Vortexgram» linking to `/app?identity=<username>`;
  membership date/location/website/avatar/bio are not included.
- `identityQrMarkup()` uses `public/qr.js` via a new CommonJS export
  (`module.exports = VXQR_API`), keeping the browser `window.VXQR` API intact.
- `identityPublicHead()` emits `<title>`, description, `og:title`,
  `og:description`, `og:type`, `og:url`, `og:site_name`, `og:image`,
  `twitter:card`, `twitter:title`, `twitter:description`, `twitter:image`,
  robots `noindex, nofollow`; all user text is HTML-escaped. Base URL comes
  from `PUBLIC_ORIGIN` or the request host/proto.
- Missing, invalid, and private usernames return the same `404` HTML page
  (`identityMissingPage()`).
- Security headers on `/id/`: `Cache-Control: no-store`,
  `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `X-Robots-Tag: noindex, nofollow`; global strict
  CSP remains unchanged.
- New `public/tg/identity-public.css`: token-only (`--tg-*`, `--tg-lg-*`),
  no colour literals/gradients/coloured shadows, RTL logical properties,
  mobile-first with 390/532/768 breakpoints, ≥44px button, reduced-motion and
  `html.vx-liq-off` fallback; follows OS light/dark via `tg/tokens.css`.

## Deep-link race fix
- `public/app.js` (`case 'ready'`): `/id/:username` → `/app?identity=...` could
  open the WS before `identity.js` finished parsing, dropping the deep link.
  The handler now retries opening `VXIdentity.openCard` after
  `DOMContentLoaded`/polling until `VXIdentity` exists.

## Versions / assets
- `public/index.html`: `app.js?v=330`, `identity.js?v=2`, `qr.js?v=7`.
- `public/sw.js`: `CACHE = 'vortex-v493'`; `SHELL` updated with
  `/app.js?v=330`, `/identity.js?v=2`, `/qr.js?v=7`,
  `/tg/identity-public.css?v=1`.
- `npx cap sync android`; force-added
  `android/app/src/main/assets/public/tg/identity-public.css` and updated
  Android copies of changed assets (`app.js`, `identity.js`, `index.html`,
  `sw.js`, `qr.js`).

## Tests & verification
- `tests/identity.test.js` (run via `npm test`) updated/expanded:
  private default (fresh + legacy users), validation errors, persistence,
  every Unicode range (U+200B–U+200F, U+202A–U+202E, U+2066–U+2069, U+FEFF,
  C0, DEL/C1) on headline/location/website and `displayName` write paths,
  identical 404 for private vs missing API, 60/min rate limit + bucket
  isolation (429 on 61st), SSR `/id/` content/meta/QR/no-leak/no-script,
  identical private/missing/invalid SSR 404 body, security headers and CSP,
  client/server wiring, no-literal/gradient CSS checks, version sync.
- `node scripts/lint-theme.js`: only pre-existing baseline
  `public/tg/phase5.css:785`.
- `npm test` (with `VX_PG_URL` embedded Postgres): 186/186 pass.
- Playwright E2E (two users, day/night × 390/532/768): 6/6 pass. Covers
  default-private editor toggle + explanation, explicit opt-in, save/QR/copy/
  PNG export, read-only card for another user, script-free SSR `/id/` page
  (name/headline/QR/button/no private fields), in-app deep-link overlay,
  disabled/missing API + SSR identical 404, generic error UI, re-enable,
  theme builder controls/presets/reset, OS light/dark rendering, no overflow,
  44px targets, RTL, no console/page errors.
