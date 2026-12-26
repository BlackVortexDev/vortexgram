# On-device smart chat (Stage 6)

> Scope: private, fully local assistant for chats — smart reply chips above
> the composer, a glass bottom sheet (summarize / suggest / tasks / ask /
> rewrite), a rebuilt «دستیار هوشمند» view with an on-device tab plus the
> existing opt-in cloud tab, and local polish / summary buttons in the feed
> composer and the docs markdown editor. All analysis runs in a dedicated Web
> Worker (`/smart-worker.js?v=1`) and no conversation text ever leaves the
> device for these features. No new dependencies, no server changes, CSP
> untouched, OTP test mode untouched.

## Local engine (`public/smart-worker.js`)
- Pure deterministic heuristic engine, no imports and no network primitives
  (enforced by `tests/smart.test.js`, which scans the source for `fetch`,
  `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `sendBeacon`,
  `import(`, `require(` and any `http(s)://` URL).
- Exposes `self.__VX_SMART_ENGINE__` for Node `vm` tests; `self.onmessage`
  expects `{ id, op, ...payload }` and always posts exactly one reply
  `{ id, ok, result }` or `{ id, ok: false, error }` (malformed payloads never
  throw inside the worker).
- Operations:
  - `suggest` — intent detection (thanks, apology, congrats, sympathy,
    how-are-you, greeting, meeting, price, location, plan, help, question,
    statement), Persian/English language detection, 2–3 short replies that
    reuse an extracted time («فردا ساعت ۵:۳۷») when present; returns `[]` after
    the user's own message or an empty list. Icon names always come from
    `public/icons.js`.
  - `summarize` — extractive scoring over messages or a plain Markdown-ish text
    (keeps newlines/headings/lists intact), up to `maxBullets` (4) bullets,
    topic frequency keys, participants, action items, dates and word count.
  - `rewrite` — modes `polish` (spacing, Persian letters/punctuation,
    half-spaces, sentence-final punctuation), `formal`, `friendly`, `short`
    (condenses long text to ≤ 120 chars with ellipsis).
  - `tasks` — action items (must/please/send/check/…), topics and date/time
    mentions.
  - `ask` — local keyword search over the conversation returning grounded
    excerpts (message text, speaker, `mine` flag) or `found: false` with a clear
    empty state.
- Limits: `MAX_TEXT = 60000`, `MAX_MESSAGES = 1000`.

## Controller (`public/smart.js`, `window.VXSmart`)
- Privacy contract documented at the top of the file; the only network request
  it can make is loading the versioned worker itself (cache-first in SW). It
  never calls `/api/ai`, `/api/ai/config` or any other API. Worker is created
  lazily on the first use (`workerStarted: false` before that, verifiable via
  `debugState()`).
- API: `init`, `destroy`, `refreshChips`, `scheduleRefresh`, `onRoomActivity`,
  `openRoomSheet` (alias `openSheet`), `closeSheet` (alias `close`),
  `renderView(wrap)`, `polish`, `rewrite`, `summarizeText`, `summarizeRoom`,
  `suggestRoom`, `tasksRoom`, `askRoom`, `debugState`.
- Reply chips `#smart-replies` are inserted right before `#composer` (in-flow,
  RTL, horizontal scroll). Shown only when the last text message is incoming,
  recent (< 30 min), the room can post, and it was not dismissed; a skeleton
  appears only if the worker takes longer than 80 ms. Tapping a chip fills the
  composer and calls the normal `sendMessage()` (haptic vibration, respects
  `prefers-reduced-motion`); the X button dismisses chips for that message
  (44 × 44 hit area); a new incoming message refreshes the row.
- Bottom sheet `#vx-smart-sheet` (`.smart-modal`, pushed to `VX_FULL_OVERLAYS`
  with `close: '_vxClose'`): focus trap, `Escape` / scrim / close button,
  body scroll lock, focus restore; privacy note «همه‌چیز داخل همین دستگاه
  پردازش می‌شود؛ متن گفتگو از مرورگر خارج نمی‌شود.»; tabs «گفتگو» and
  «بازنویسی». Actions: summarize (copy / insert into composer), suggest
  (send or insert), tasks (copy), ask form, rewrite tones (polish / formal /
  friendly / short) with «متن کادر پیام» picker and insert-into-composer. An
  optional «خلاصهٔ ابری» footer link appears only when the server
  `AI_CAP.enabled` and `aiDigestSheet` exist.
- «دستیار هوشمند» view (`renderView`): hero with privacy badge, room selector
  (current room preselected), tabs «روی دستگاه» (default: summarize, suggest,
  tasks, ask, rewrite with tone + presets) and «ابر (سرور)» which preserves
  the legacy `#ai-conv` / `#ai-input` / `#ai-send` / four `.ai-actions`
  controls gated by `AI_CAP.enabled` (note + disabled controls when off).
- `destroy()` clears timers, closes the sheet, hides chips, resets state.
- All dynamic model/user text is written with `textContent`; only static icon
  markup uses `innerHTML`.

## Wiring
- `public/app.js`:
  - `applyAiAvailability()` no longer disables `#conv-ai` or the nav `ai` item
    when server AI is off; titles become «دستیار روی دستگاه» / «دستیار (روی
    دستگاه + خلاصهٔ ابری)».
  - `ws.onopen` → `VXSmart.init()` (after `VXStories.init()`).
  - `#conv-ai` click → `VXSmart.openRoomSheet()` (legacy cloud fallback kept).
  - `openRoom`, `onNewMessage` (in current room), `sendMessage` (after
    `flySentBubble`), and `renderMessagesBatch` end call
    `VXSmart.onRoomActivity(rid)` to refresh chips.
  - `renderView('ai')` calls `VXSmart.renderView(wrap)` with the legacy markup
    preserved as fallback when the module failed to load.
- `public/feed.js`: new local «ویرایش متن» button (`#feed-smart-polish`, icon
  `sparkles`) in the feed composer tools; runs `VXSmart.polish()` on the
  textarea, replaces the value, dispatches `input`, updates the counter, shows
  a toast, and shows a busy state while working.
- `public/docs.js`: two toolbar buttons
  (`[data-cmd="smart-polish"]`, `[data-cmd="smart-summary"]`) in the markdown
  editor. Polish rewrites the current selection or the whole document (cursor
  placed at end); summary inserts a «> خلاصهٔ روی دستگاه:» block with `- `
  bullets after the selection (or at the end of the document) without
  overwriting the original text; both use `setStatus` and disable the buttons
  while busy.
- `public/tg/smart.css`: token-only Liquid Glass styling (chips, meta row,
  dismiss, sheet, tabs, actions, ask bar, results, rewrite tones, skeleton,
  empty/error states, view hero/cards/panes, cloud note, 44 px targets,
  focus-visible rings, RTL, responsive refinements at ≥ 532 px and ≥ 768 px,
  `pointer: coarse`, `prefers-reduced-motion`, `prefers-contrast: more`).
- `public/index.html`: `tg/smart.css?v=1`, `smart.js?v=1` after
  `stories.js?v=2`, bumped `app.js?v=325`, `docs.js?v=2`, `feed.js?v=3`.
- `public/sw.js`: `CACHE = 'vortex-v488'`; `SHELL` adds
  `/tg/smart.css?v=1`, `/smart.js?v=1`, `/smart-worker.js?v=1` and the bumped
  asset versions.

## Tests (`tests/smart.test.js`, added to `npm test`)
- Worker source privacy contract (no network primitives / remote URLs).
- Worker engine in Node `vm`: suggest intents for Persian/English, meeting time
  reuse, exiting chips after own message, empty messages; summarize bullets /
  topics / participants / actions / dates and text summaries; tasks; rewrite
  polish/formal/friendly/short + empty input; local Q&A hit/miss/empty/unknown
  op/malformed payloads.
- Version sync between `index.html` and `sw.js` (`vortex-v488`); client loads
  `/smart-worker.js?v=1` via `new Worker`; untrusted text never goes through
  `innerHTML`; wiring checks for app/feed/docs.
- Spawned server: `/smart-worker.js?v=1` is served as JavaScript and contains
  `__VX_SMART_ENGINE__`; CSP keeps `worker-src 'self' blob:` and `script-src
  'self'` without `unsafe-inline`; `/app` references the new assets.
- `npm test` → 177/177 pass (with `VX_PG_URL` pointing at the local Postgres).
  `node scripts/lint-theme.js` → only the pre-existing
  `public/tg/phase5.css:785 [gradient-surface] .tg-skel::after` baseline.
  `node scripts/check-repo-secrets.js` → OK.

## Verification (Playwright)
- Day × night at 390 / 532 / 768 (six runs, all green, screenshots + per-case
  JSON in `C:\Users\PC-ali\AppData\Local\Temp\opencode\vx-otp-e2e\smart-shots\`):
  - initial state: `VXSmart` present, worker lazy (`workerStarted: false`),
    nav/conv AI entry points enabled even with server AI on/off.
  - incoming DM → 3 RTL chips right above the composer, chip height 44 px,
    dismiss hit area 44 × 44, meeting chip reuses the extracted time, no
    horizontal overflow; worker started after first use.
  - sheet: RTL, focus moved inside, body scroll locked, close 44 px, action
    buttons ≥ 44 px, sheet width fits viewport (390/532/560), privacy note
    present; summarize returns 4 bullets + topics + «پردازش محلی» badge; ask
    finds matching message and shows a clear empty state on miss; rewrite
    formal converts «میخوام/میتونی»; insert puts text in the composer and
    closes the sheet; Escape closes and restores overflow; zero API requests
    from the sheet.
  - chip tap sends the suggestion (last message matches, composer clears);
    dismiss X hides chips and records `dismissedFor`.
  - «دستیار هوشمند» view: two tabs, local default, room preselected, legacy
    cloud controls preserved (`#ai-conv`, `#ai-input`, 4 action buttons),
    local summarize works, cloud pane disabled/with note when capability is
    off and enabled when the dev server has AI configured; no `/api/ai` POST
    from any local action.
  - feed composer polish: button present, textarea normalized and punctuated,
    input event/counter updated.
  - docs editor: both toolbar buttons present; polish normalizes spacing and
    keeps all content; summary appends the «خلاصهٔ روی دستگاه» block with
    bullets and keeps the original text.
  - offline proof: with `context.setOffline(true)` the sheet's tasks action
    still answers from the worker.
  - privacy proof across the whole run: zero `/api/ai` requests, zero requests
    containing the conversation text; only `/smart-worker.js?v=1` is loaded
    for local processing; zero page errors/console errors/failed requests.

## Decisions / notes
- Engine is deterministic heuristics rather than a bundled model: exact
  results, no payload, tiny footprint, works offline, and the whole privacy
  claim is verifiable.
- Cloud features are kept opt-in and untouched; when the server has no AI
  provider, the local tab and sheet are fully functional and the cloud tab
  shows an explanatory note with disabled controls.
- The server keeps its existing client-side 30-second duplicate-content guard
  for outgoing messages; verification therefore uses a unique clock per case so
  repeated chip taps are not swallowed as duplicates.
- The reply-chip row lives in the conversation flow with bottom padding equal
  to the floating composer height (68 px + safe area) so chips never sit under
  the composer on any width.

## Stage 14 item 1 — capability honesty (no neural model)
- The bundled asset `public/models/on-device-v1.json` is a **9,808-byte**
  bidirectional Persian/English phrasebook (runtime `javascript-dictionary`),
  not a neural model. The worker runs as backend `'js'`; every response
  carries `engine`, `method` and `generative: false` (`summary` /
  `translate` / `transcribe` / `suggest`).
- Feature reality: translation = phrasebook + word dictionary
  (`method: 'dictionary'`); summary = extractive heuristic; on-device
  rewrite/tasks/ask = rule/keyword heuristics; speech-to-text = **not
  available** — `transcribe` only passes through an existing caption /
  transcript sidecar and otherwise returns `unavailable: true` with an
  honest reason; quick replies = pattern-based suggestions reused from the
  incoming message.
- Removed WebGPU/WASM/neural probing and claims from `public/smart.js` and
  the AI settings UI (retitled «ابزارهای متنی روی دستگاه»). Consent dialog and
  settings card show the real byte size, engine, Cache Storage location,
  download progress, cancel, and delete (clears Cache Storage + localStorage).
- Tests: `tests/stage14-smart.test.js` (real inputs + validated outputs per
  feature, exact model bytes, Cache Storage lifecycle hooks, served asset
  length) plus updated `tests/smart.test.js` and `tests/stage13.test.js`.

## Stage 14 item 2 — quick-reply chips (80vw, smooth scroll, edge fades)
- `public/tg/smart.css`: `.smart-chip` gets `max-inline-size: min(80vw, 100%)`
  and `min-inline-size: 0`; `.smart-chip-txt` clips with ellipsis and
  `white-space: nowrap` so long replies never widen the row or clip at the edge.
- The reply row scrolls horizontally (`overflow-x: auto`, smooth behavior,
  snap + momentum); `public/smart.js` computes physical RTL-aware
  `.fade-left`/`.fade-right` classes from `scrollLeft`/`scrollWidth`.
- Edge fades use token mask gradients in `public/tg/tokens.css` only (keeps
  `smart.css` gradient-literal free); reduced motion disables smooth scroll.
- Tests: `tests/stage14-chips.test.js`.

## Stage 14 item 3 — chat toast above composer/chips, one at a time
- `public/app.js`: `isChatToastContext()` / `calcToastBottom()` /
  `syncToastOffset()` / `initToastLayout()` measure the visible
  `#smart-replies`, `#reply-bar`, `#upload-bar`, `#channel-bar` and
  `#composer`, set `--vx-toast-bottom` on `#toast` and add `.vx-toast-chat`.
  A `MutationObserver` on `#conversation`, `ResizeObserver` on `#conv-main`
  and `visualViewport` listeners keep the offset current.
- On the chat page `toast()` removes all existing toasts first (max one at a
  time); non-chat pages keep the 3-toast cap/dedupe. `public/style.css`
  applies the dynamic bottom offset and disables the transition under reduced
  motion.
- Tests: `tests/stage14-toast.test.js`.

## Stage 14 item 1 follow-up - cancel honestly, no dangling toggle
- `public/smart.js`: the on-device toggle is switched on only after the
  phrasebook download really completes and is cached; cancelling the download
  (`cancel-dl`) leaves no Cache Storage/localStorage entry and keeps the
  toggle untouched. A cancelled consent flow rejects with `cancelled: true`
  and translate / transcribe / unread-summary callers skip their error toast
  so the single `دانلود واژه‌نامه لغو شد` info toast stays visible.
- When speech-to-text is unavailable, the voice transcript card shows the
  worker's full honest reason (no speech model in this build) instead of only
  the generic fallback line.
- Assets: `smart.js?v=5`, SW `vortex-v500`; tests updated in
  `tests/smart.test.js` and `tests/stage14-smart.test.js`.
