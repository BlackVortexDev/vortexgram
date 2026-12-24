# Glass 24h stories / status (Stage 5)

> Scope: a horizontal glass story rail at the top of the chat list with own
> «+» bubble and contacts' rings, story rings on DM rows and the sidebar
> profile, a full-screen glass viewer with auto-advancing progress bars,
> hold-to-pause, swipe / tap / keyboard navigation, dynamic accent colour from
> the current image, quick reactions, DM replies, view counts, a viewers /
> reactions sheet and two-step delete for the owner, plus a composer that turns
> either a photo or a text card (rendered on a canvas with six original
> palettes) into an uploaded 24h story. Stories expire after 24 hours and are
> pruned lazily. No new dependencies, CSP untouched, OTP test mode untouched.

## Backend (`server.js`)
- KV collection `db.stories` (added to `DEFAULT_DB` / `normalizeGroups` path by
  the existing snapshot mechanism): `{ id, author, media, caption, privacy,
  createdAt, expiresAt, viewers:{user:ts}, reactions:{user:emoji} }`.
- Limits: `STORY_TTL_MS = 24h`, caption ≤ 300, reply ≤ 300, 20 active stories
  per user, 2000 total (oldest trimmed), media ≤ 12 MB enforced by the existing
  `/api/upload` pipeline. Images accept only `/uploads/<name>` (must exist on
  disk when R2 is off) or `R2_PUBLIC_BASE/...` via `feedAllowedImage`; external
  URLs are rejected.
- Privacy: `contacts` (default) or `everyone`. Visibility is strict:
  `storyVisibleTo(st, viewer)` — author always; others only if the author is
  not banned, neither side blocked (`feedBlocked` / `blocked` lists), and either
  `privacy === 'everyone'` or one side has the other in `contacts`. Admins do
  not bypass story privacy. `privacy` is never leaked in views.
- Reactions are a fixed set `['❤️','🔥','👏','😂','😮','😢','👍']`; one per
  user (same emoji toggles off, another switches); self-reactions and
  self-replies are rejected.
- Replies create a normal DM text message in `dm:<a|b>` (sorted) with
  `storyReply: true`, `from`, `time`, and content
  «پاسخ به استوری <name>: «<caption snippet>»\n<text>», broadcast as a regular
  `message` event; `canAccess` is checked.
- Rate limits per user: post 10/min, react 40/min, reply 20/min (429).
- Endpoints (all `auth`):
  - `GET /api/stories` — `{ groups, total, unviewed, serverAt }`. Groups are
    sorted own first, then groups with unviewed stories, then latest; each
    group `{ username, user: feedUserCard, stories, unviewed, latest }`.
    `storyView` exposes `{ id, media, caption, createdAt, expiresAt, own,
    viewed, views, reactCounts, myReaction }`; only the owner gets `viewers`
    (up to 60, newest first) and `reacts` (list of `{ user, emoji }`).
  - `POST /api/stories` — `{ media, caption?, privacy? }` → 201 `{ ok, story }`,
    broadcasts `stories-changed`.
  - `DELETE /api/stories/:id` — owner or admin only, broadcasts
    `stories-changed`.
  - `POST /api/stories/:id/view` — idempotent; records first view, increments
    `views`, notifies author (`story:view`); own view is a no-op.
  - `POST /api/stories/:id/react` — `{ emoji }` → `{ ok, active, myReaction,
    reactCounts }`, notifies author (`story:react`).
  - `POST /api/stories/:id/reply` — `{ text }` → `{ ok, roomId, message }`.
- WS: `stories-changed` broadcast on create/delete; `story:view` and
  `story:react` delivered to the author only via `notifyUser`.
- `storyPrune()` runs on read/write and drops expired entries (saves DB).

## Frontend
- `public/stories.js` (`window.VXStories = { init, refresh, renderRail,
  decorateChatList, openComposer, sharePost, openViewer, openFirst, close, onWS,
  destroy, debugState }`), no dependencies besides existing `avatarEl`/`toast`/
  `applyIcons`/`state`.
  - Rail `#vx-stories-rail` inserted at the top of `#cl-items` by `app.js`
    `buildChatList` via `VXStories.renderRail(wrap)`; skeleton slots while
    loading, empty hint («هنوز استوری فعالی از دوستانت نیست»), retry on error,
    own bubble (opens own viewer when a story exists, otherwise opens the
    composer) with a small «+» badge, other groups with gradient ring, count
    badge, «new» state (unseen) vs «seen», accessible labels with Persian
    digits, horizontal scroll-snap track with 44px targets.
  - `decorateChatList` adds `vx-story-ring` / `vx-story-new` to DM rows whose
    peer has active stories; `#nav-profile` gets `vx-has-story` while the user
    has an own story.
  - Viewer `#vx-story-viewer`: full-screen glass stage; progress segments per
    story driven by `requestAnimationFrame` (5s each), hold-to-pause after
    170ms pointer hold, tap/swipe left/right/up, ArrowLeft/ArrowRight,
    Space pause/resume, Escape (closes viewers sheet first, then viewer);
    `visibilitychange` auto-pause/resume; preloads the next image; image
    `is-loaded` fade with `onerror` fallback; accent colour extracted from the
    image on a 24×24 canvas (weighted average, lightened for dark images,
    cached per URL) and applied as `--vx-story-accent` / `--vx-story-accent-ink`
    on the stage; header avatar, name, verified badge, relative time; caption
    with `dir="auto"`.
  - Other controls: 7 quick reaction buttons (`aria-pressed`, counts, pop
    animation), reply form (Persian placeholder «پاسخ به <name>…», send
    disabled until non-empty, Enter submits, 300 char limit) → DM.
  - Own controls: view count button («۱ بازدید» / «هنوز بازدیدی نیست») toggles a
    glass viewers sheet (viewer avatars + relative time, reaction chips and
    list) which pauses the timer; close button / Escape closes it; two-step
    delete («حذف» → «تأیید حذف», 2.6s arm) with haptic feedback.
  - Shared-element enter animation from the tapped rail bubble (Web Animations
    API), skipped for reduced motion or `vx-liq-off`; haptics via
    `navigator.vibrate` with reduced-motion respect.
  - Composer `#vx-story-composer`: glass bottom sheet with text / photo tabs,
    text mode draws a 540×960 canvas card with linear gradient of the selected
    palette (6 palettes: ocean, dusk, amber, mint, rose, slate), decorative
    circles, wrapped RTL text with auto font-size down to 24px, author name and
    wordmark; PNG export (`toBlob('image/png')` — lossless and avoids JPEG
    scan-data runs that the upload scanner can mistake for hidden ASCII);
    photo mode with validated JPG/PNG/WebP/GIF ≤ 12 MB, objectURL preview,
    caption (300 chars); privacy segmented control (contacts / everyone);
    publish button busy state; focus trap; Escape/scrim close; restore focus.
  - `sharePost(post)`: from the feed «بیشتر» menu item «اشتراک در استوری» —
    text-only posts prefill a text card, posts with an image open the photo
    composer and fetch the image (same-origin) into the file input.
  - Live updates: `VXStories.onWS(d)` — `stories-changed` debounced refresh
    (180ms); `story:view` updates cached `views`/reacts count and refreshes the
    open viewers sheet; `story:react` updates `reactCounts` + `reacts` list,
    toasts «<name> به استوری‌ات <emoji> واکنش داد», updates open panel.
  - `destroy()` closes viewer/composer and clears refresh timer when leaving
    the view.
- `public/tg/stories.css`: token-only Liquid Glass styles (rail, rings, viewer,
  bars, reactions, reply, viewers sheet, composer, toast-safe sheets), 44px
  targets, focus-visible rings, RTL, responsive refinements at ≤ 532px and
  ≥ 768px, `prefers-reduced-motion` overrides; no colour literals / CSS
  gradients (card gradients are painted on the canvas).
- `public/feed.js`: «اشتراک در استوری» item in `openMoreMenu`.
- `public/app.js`: hooks in `buildChatList` (`renderRail`, `decorateChatList`),
  `VXStories.init()` in the `ready` handler, and `case` handlers for
  `stories-changed` / `story:view` / `story:react` in `handleWS`.
- `public/index.html`: `tg/stories.css?v=2`, `stories.js?v=2`, `app.js?v=324`,
  `feed.js?v=2`; `public/sw.js`: `CACHE = 'vortex-v487'`, shell entries for
  `stories.css` / `stories.js` (v2).

## Tests (`tests/stories.test.js`, added to `npm test`)
- Spawned server with temp `db.json`: auth required on all endpoints; expired
  story pruned from listing and DB; validation of external URL, missing upload,
  bad privacy, long caption, unknown emoji, self reaction/reply, empty reply,
  long reply; privacy matrix (`contacts` visible only to contacts, `everyone`
  visible to non-contacts, blocked user gets 404 on view/reply and never sees
  it); dedup views, `story:view` notification, viewers list owner-only, views
  count; reaction toggle and switch with `story:react` notifications; reply
  creates DM with `storyReply` content and broadcasts `message` to the owner;
  delete permissions (owner/admin only, second delete 404); posting rate limit
  429 on 11th; `stories-changed` broadcast on new story.
- `npm test` → 170/170 pass (with `VX_PG_URL` pointing at the local Postgres).
  `node scripts/lint-theme.js` → only the pre-existing
  `phase5.css:785` baseline. `node scripts/check-repo-secrets.js` OK.

## Verification (Playwright)
- Day × night at 390 / 532 / 768 (six runs, all green):
  rail is RTL, own compose bubble present, empty hint, 44px+ targets, no
  horizontal overflow; composer opens with glass blur (`blur(26px)`), RTL,
  540×960 canvas, 6 palette swatches ≥ 44px, privacy toggle (aria-pressed),
  canvas actually painted (center/corner pixel comparison), publish → own
  viewer with glass stage, loaded image, 1 progress segment animating
  (transform scaleX), no overflow; B receives live `stories-changed`, rail shows
  A's ring with `is-new`, count badge «۱», 68×84px bubble; B opens viewer,
  controls swapped (other vs own), 7 reaction buttons ≥ 44px, reply input/send
  ≥ 44px, Space pauses/resumes the timer, reaction toggles `aria-pressed` and
  count «۱», reply sends and clears input, DM row gets story ring; A opens own
  story, sees «۱ بازدید», viewers sheet shows B's view, reaction chip «❤️ ۱»
  and reaction row, sheet closed via its close button / Escape, two-step delete
  («armed» then confirm), own story disappears from rail and B's rail live
  removes it, viewer advances/closes cleanly; zero page errors and zero failed
  requests (PNG story cards no longer trip the upload scanner).
- Day 390 extras: photo composer (photo empty state, picker ≥ 44px, file input
  upload, preview, caption «عکس آزمایشی», publish → viewer shows caption and
  loaded image, accent CSS var set), `VXStories.sharePost` prefills text card
  and counter, `prefers-reduced-motion` neutralises transitions, cleanup via
  API.
- Screenshots + per-case JSON in
  `C:\Users\PC-ali\AppData\Local\Temp\opencode\vx-otp-e2e\stories-shots\`.
