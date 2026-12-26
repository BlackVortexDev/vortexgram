# Stage 15 — Spaces hardening, toasts, invite base, collaborative docs

Five independent items, each shipped with its own tests and commit.

## 1. Realistic Spaces mesh + LiveKit SFU path, TURN and connection status
- Mesh caps: 4 speakers / 8 listeners by default, with explicit capacity errors.
- When LiveKit env (`LIVEKIT_URL`/`LIVEKIT_WS_URL` + key/secret) is configured, Spaces advertise SFU transport and raised caps (12 speakers / 100 listeners).
- ICE config merges `TURN_URL`, `TURN_USER`, `TURN_PASS` into `CALLS_ICE_SERVERS`/`/api/calls/config`.
- Glass connection badge in room: `connecting` / `connected` / `weak` (and offline), driven by socket/ICE/RTC state.
- `tasks/coturn.md`: short coturn setup + env instructions.
- Tests: config/cap matrix, TURN parsing, client wiring, CSS constraints, WS capacity errors.
- Limitation: live LiveKit/TURN network path cannot be verified without real credentials; SFU transport wiring is covered structurally and by fallback when LiveKit is absent.

## 2. Spaces room UI polish
- Speaker host controls live inside the speaker card and wrap without horizontal overflow; cards grow automatically.
- «پایان اتاق» appears once; host gets a confirmation dialog and duplicate clicks are locked.
- Rail switches have explicit on/off labels and visual states in day and night themes.
- Tests: DOM/string assertions, 390/532/768 E2E overflow checks.

## 3. Global single-toast queue
- Max one toast visible on every page (including Spaces overlay); subsequent toasts queue FIFO.
- Dedupe identical live/queued messages; navigation resets stale queue.
- Position above bottom controls (composer/chips/Spaces dock) with dynamic `--vx-toast-bottom`.
- Tests: queue behavior, layout offset, no stacking selectors.

## 4. Invite links from `PUBLIC_BASE_URL`
- Server `gsBase()` prefers `PUBLIC_BASE_URL` (validated http/https), then `PUBLIC_ORIGIN`, then request host.
- Client uses shared public-base helper (`vx-public-base` meta + production fallback) for group/channel/share/member/invite links; never emits localhost when a public base is known.
- `.env.example` documents `PUBLIC_BASE_URL`.
- Tests: server invite endpoints with `PUBLIC_BASE_URL`, client helper wiring.

## 5. Collaborative Markdown docs in groups
- Real-time multi-user editing with Yjs + y-websocket protocol integrated on the existing authenticated WS server (local vendor bundle, no CDN), plus legacy line-op compatibility.
- Per-user colored cursors with display names.
- Version history with time slider and restore.
- Paragraph comments.
- Group-role based read-only/edit access; server-side validation on every doc connection and message.
- Autosave, doc card in chat, size caps, rate limits.
- Tests: two-user concurrent editing convergence, version restore, comments, role enforcement, validation/caps/rate limits, E2E.

## Verification
- `node --check` changed JS, targeted tests, `npm run lint:theme` baseline only.
- Full `npm test` with `VX_PG_URL`.
- Playwright E2E day/night x 390/532/768 with screenshots.
- `npx cap sync android` after client changes, bump asset versions + SW cache.
- Push `origin/master`, verify Render `/api/health`, report honest limitations.
