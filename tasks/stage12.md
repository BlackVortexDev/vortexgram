# Stage 12 — Toast polish, public card SSR + OG PNG, card editor chrome, production links, Stories+ 

> Scope: six follow-up refinements after Stage 11 (`1b267f7`):
> 1. toast de-duplication / navigation clearing / safe-area + keyboard placement
> 2. `/id/:username` SSR card rebuilt to match the in-app glass identity card (`@username` always shown)
> 3. server-rendered 1200×630 OG PNG per public card, used in `og:image` / `twitter:image`
> 4. card editor header as three independent glass pills + sticky bottom glass bar («ذخیره / انصراف»)
> 5. shared card links always use the production domain, never localhost
> 6. Stories enhancements: gradient ring for new stories, video stories, text/photo/video composer,
>    audience selection (everyone/contacts/specific people) enforced server-side, owner-only viewer stats
>
> No new CSP origins, no CDN, no CSS gradients (token-only theme lint), RTL/mobile first, 44px targets,
> reduced-motion respected, OTP test mode untouched.

## 1) Toasts (`public/app.js`, `public/style.css`, `public/tg/glass.css`)
- Root cause of duplicate «کارت هویت ذخیره شد»: the editor inline status repeated the exact toast text.
  Status now shows a short `ذخیره شد ✓` while the toast carries the full message.
- `toast()` de-duplicates identical trimmed messages already on screen, tags each node with
  `data-toast-msg`, and caps the stack at 3.
- `clearToasts()` (exported as `window.clearToasts`) empties `#toast`; wired into `switchNav`,
  `openRoom`, `openOwnProfile`, `vxOverlayOpen`, `vxOverlayClose` so a toast from the previous screen
  never lingers over the next one.
- Bottom offset respects bottom nav / safe-area (`env(safe-area-inset-bottom)`) and lifts above the
  mobile keyboard via `--keyboard-h` (`body.keyboard-open #toast` and `body.has-bottom-nav.keyboard-open`).
- `tests/toasts.test.js` (added to `package.json` test script) asserts dedupe/cap, clear wiring and CSS rules.

## 2) SSR `/id/:username` (`server.js`, `public/tg/identity-public.css`)
- `identityPublicPage` renders the same visual language as the in-app card:
  - `<body>` carries `--vx-pub-accent` / ink so the page background is accent-tinted (token mix, day & night).
  - `.vx-pub-stage` with soft orbs, multi-layer `.vx-pub-card` (edge border + specular `.vx-pub-sheen`
    highlight), avatar initial/photo, display name, **`@username` always under the name**, headline/bio,
    since pill, QR tile (`qr.js` SVG) and footer CTA.
  - Soft entrance animation (disabled under `prefers-reduced-motion`).
- Public/missing responses remain byte-identical for anti-enumeration; missing/private card uses a generic
  cover and a username-independent page/OG URL.
- CSP for `/id/*` stays script-free (`<style>` inline allowed via hash/nonce path unchanged), no new origins.

## 3) Server-side OG PNG (`server.js`, `package.json`)
- `@napi-rs/canvas@^1.2.1` added to dependencies; `Vazirmatn-var.woff2` is registered so Persian text renders.
- `GET /id/:username/og.png` returns a 1200×630 PNG with name, `@username`, headline, QR and accent.
  - Only for cards that are public (`enabled` and not banned/hidden); private/missing/invalid usernames
    receive the same generic public PNG.
  - Cached in-process (`identityOgCache`, max 200), `ETag` + `304`, `Cache-Control` (~5 min/10 min, generic 60s).
  - Rate limited to 120 requests/min per IP.
  - Linked from `identityPublicHead` as `og:image` and `twitter:image` (absolute production URLs).
- `tests/identity.test.js` covers PNG signature/dimensions, ETag/cache headers, generic cover for
  private/missing and the rate limit.

## 4) Card editor chrome (`public/identity.js`, `public/tg/identity.css`)
- Header `.vx-id-top` contains three independent glass pills: back (`chevron-right`), title pill
  (`#vx-id-title`, «کارت هویت من» / «کارت هویت») and share pill (`#id-share-top`, 44×44) that copies the card link.
- Sticky bottom glass bar `#id-bottombar` holds «ذخیره» (`#id-save`) and «انصراف» (`#id-cancel`);
  cancel discards unsaved edits and closes the overlay; both are 44px targets and sit above safe-area.
- Bar lifts with the mobile keyboard through `--keyboard-h` (`bottom: calc(... + var(--keyboard-h, 0px))`).
- `tests/identity.test.js` static assertions plus E2E checks (pills, bottom bar, keyboard offset, cancel discards).

## 5) Production card links (`server.js`, `public/identity.js`)
- `identityPublicBaseUrl(req)` priority: `PUBLIC_BASE_URL` → `PUBLIC_ORIGIN` → request proto/host.
- `/app` injects `<meta name="vx-public-base">` with that base.
- Client `publicBase()` reads the meta, rejects localhost/127.0.0.1/::1/0.0.0.0/.localhost, and falls back
  to `https://vortexgram.onrender.com`; `cardLink()` builds `<base>/id/<username>`.
- SSR canonical / OG URLs use the same production base; tests set `PUBLIC_BASE_URL` and verify both.

## 6) Stories (`server.js`, `public/stories.js`, `public/tg/stories.css`)
- Backend:
  - `STORY_PRIVACY` now includes `'selected'`; `POST /api/stories` accepts `kind` (`image` | `video`)
    and `audience` (usernames, capped) and stores them.
  - `storyVisibleTo` enforces `selected` audience server-side (owner always sees; others only if listed,
    not blocked, not banned). Admin does not bypass.
  - `kind: 'video'` validated by media extension; video stories accepted via the existing upload pipeline.
  - Owner-only fields (`views`, `audience`, `viewers`, `reacts`) are omitted for non-owners;
    `POST /view` returns `{ ok, added }` to non-owners.
- Frontend:
  - Story rail above the chat list: own compose/ring bubble, others' gradient ring drawn as inline SVG
    using theme tokens (`gradientRingSvg`), unseen state for new stories.
  - Composer has three tabs: text (gradient canvas palettes), photo, and short video (up to 30 MB);
    audience chooser (everyone / contacts / specific people) loads `/api/user/:me/contacts` for the
    specific picker and blocks publish until at least one person is chosen.
  - Full-screen viewer: per-segment progress bar, tap left/right, hold-to-pause, quick emoji reply
    (existing reactions toolbar), 24h expiry; video stories render `<video data-st="vid">` with
    play/pause sync, duration from metadata, autoplay fallback muted, and auto-advance on end.
  - Viewer counter / viewers sheet shown only to the owner; story accent variables cleared when a video
    story is rendered.
- `tests/stories.test.js` covers selected-audience visibility, video kind validation, owner-only viewer
  stats and client static/version assertions.

## Assets / SW
- `public/index.html` + `public/sw.js`: SW cache `vortex-v494`.
- Bumped: `style.css?v=231`, `tg/glass.css?v=19`, `tg/stories.css?v=3`, `tg/identity.css?v=2`,
  `tg/identity-public.css?v=2`, `app.js?v=331`, `stories.js?v=3`, `identity.js?v=3`.
- `tests/smart.test.js` expects `stories.js?v=3`; `tests/stories.test.js` checks both assets + SHELL.

## Verification
- `node --check` on changed client/server JS; `node scripts/lint-theme.js` → only pre-existing
  `public/tg/phase5.css:785` violation; `check-repo-secrets` and `test-logger` pass.
- Full `npm test` with `VX_PG_URL=postgresql://postgres:postgres@127.0.0.1:55432/postgres?sslmode=disable`.
- Playwright E2E (`identity-verify.js`) day/night × 390/532/768: SSR glass card + `@username` + OG meta/PNG,
  editor pills/bottom bar/keyboard offset, single save toast, navigation clears toasts, production card link,
  cancel discards unsaved edits.
- Stories E2E: rail ring, composer modes + audience picker, viewer video/progress/hold/reply, owner-only views.
- `npx cap sync android` after asset bumps.
