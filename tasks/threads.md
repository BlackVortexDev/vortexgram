# Threaded replies + live reaction activity (Stage 7)

> Scope: real reply threads on top of the existing reply/quote system - a glass
> thread panel (side sheet ≥768px, bottom sheet on phones) with the root
> message, live replies, reactions, a dedicated composer, thread-scoped typing,
> focus trap / Escape / back-button and focus restore, plus live reaction
> feedback for reactions from other users (activity pill + bubble ripple +
> haptic). Replies stay ordinary room messages (`replyTo` + server-derived
> `threadRootId`), so history sync, delete/edit, hiddenFor, reactions and
> search keep working unchanged. No new dependencies; CSP, OTP test mode and
> `?v=`-free `.tgs` requests untouched.

## Server (`server.js`)
- `threadRootOf(arr, m)` derives the thread root from `replyTo.id` only (walks
  nested replies to the top-level root). A client-supplied `threadRootId` is
  never trusted; replies to messages in another room are dropped.
- Every message accepted through WS gets `threadRootId` when it is a reply, so
  clients can group nested replies consistently.
- `threadRepliesIn(arr, rootId)` returns replies in order (including nested
  replies mapped to the root) and skips `hiddenFor` for the requesting user.
- `threadSummaryFor(roomId, rootId)` computes `{ rootId, count, participants,
  lastReplyFrom, lastReplyName, lastReplyAt }` and broadcasts
  `{ type: 'thread-updated', roomId, ...summary }` after a reply is stored and
  after a message is deleted (count drops live).
- `GET /api/thread/:msgId?roomId=` (auth): checks `canAccess(roomId, user)`,
  finds the message in the room, resolves the top-level root (asking for a
  reply id returns its root), returns
  `{ rootId, root: enrichMsg(root), replies: [...], count }`; 401 without token,
  403 for non-members, 404 unknown message / root not in the given room.
- `typing` frames pass `threadRootId` through only when it references an
  existing message in the same room; otherwise it is stripped.
- Existing `/api/reactions` broadcast (`message-updated` with
  `message.reactions`) is reused for live reaction updates.

## Client module (`public/threads.js`, `window.VXThreads`)
- API: `init`, `open(rid, rootId, opener?)`, `close`, `isOpen`,
  `onRoomChange`, `onMessage`, `onMessageUpdated`, `onMessageEdited`,
  `onMessageDeleted`, `onThreadUpdated`, `onTyping`, `onReactionsChanged`,
  `refresh`, `debugState`.
- Panel: `<aside class="vx-thread-panel">` role `dialog` + `aria-modal`,
  header (title, live reply/participant subtitle, close 44×44), root card
  with Jump-to-chat + Reply actions, separator, reply list (`role="log"`,
  `aria-live="polite"`), typing indicator, composer (`textarea` + 44×44 send
  button), status note. Empty / loading skeleton / error + retry states.
- Opens from: reply-count chip `.msg-rc` (shows count), message action rail
  `[data-a="thread"]`, and context-menu item «پاسخ در رشته». Passing the
  opener lets focus return to the exact button; fallback focuses the message
  row (`tabindex="-1"`) when the opener is not visible/focusable.
- Replies are sent as normal WS `message` frames with `replyTo` to the root;
  optimistic clearing, duplicate-send lock, note on offline. Loading uses
  `GET /api/thread/:msgId`, live updates use the existing WS events.
- Thread typing: sends `{ type:'typing', roomId, threadRootId, on }` throttled
  every 1.8s, clears on send/close; respects `chat.showTyping`; incoming typing
  is filtered by `threadRootId` and auto-expires after 4.2s.
- Keyboard/a11y: focus trap, `Escape` closes, pushes `{ sel: '.vx-thread-panel',
  close: '_vxClose' }` into `VX_FULL_OVERLAYS` so the back button closes it;
  body scroll locked while open and restored on close; reduced motion and
  `navigator.vibrate` haptics respected.
- Live reactions: `updateMessage` diffs previous vs next `reactions`; new
  reactions from others show a glass activity pill (`نام واکنش داد` + emoji)
  in a fixed bottom layer and pulse the bubble (`vx-live-reacting`). Reaction
  chips inside the panel are tappable (`toggleReaction`) and re-synced from the
  live room message.
- All dynamic text is written with `textContent`; only static icon names go
  through the existing `ic()` helper.

## Styles (`public/tg/threads.css`)
- Tokens only (`--tg-*`); no colour literals, gradients or coloured shadows
  (same rules as `scripts/lint-theme.js`). Liquid Glass surface with fallback
  when `backdrop-filter` is unsupported or `vx-liq-off` is set.
- RTL-first, 44px targets (close, send, input, root actions, reaction chips on
  coarse pointers), desktop side panel 380px docked to inline-end, mobile
  bottom sheet `min(88dvh, 760px)` with grab handle, reduced-motion and
  high-contrast variants.

## Wiring (`public/app.js`, `public/index.html`, `public/sw.js`)
- `replyCountMap` / `applyReplyBadge` group by `threadRootId || replyTo.id`,
  render the chip as a keyboard-accessible button opening `VXThreads`.
- `updateMessage` snapshots reactions before updating and forwards the diff
  to `VXThreads.onReactionsChanged`.
- WS handler forwards `message`, `message-updated`, `message-edited`,
  `message-deleted`, `typing` and handles `thread-updated` (refreshes reply
  badges + calls `onThreadUpdated`).
- `openRoom` notifies `VXThreads.onRoomChange`; WS ready calls
  `VXThreads.init()`.
- Versions: `app.js?v=326`, `threads.js?v=1`, `tg/threads.css?v=1`,
  SW `CACHE = 'vortex-v489'`.

## Tests
- `tests/threads.test.js` (unit/integration): spawned server + JSON DB + WS:
  auth/access on `/api/thread`, root derivation for direct and nested replies,
  cross-room reply injection dropped, client `threadRootId` ignored,
  `thread-updated` summaries (count/participants/lastReply), `hiddenFor`
  filtering, delete updates, thread typing passthrough + fake root stripped,
  reaction broadcast, CSP (`script-src 'self'`, `worker-src 'self' blob:`)
  and asset/version wiring. Added to `package.json` `scripts.test`.
- `tests/smart.test.js`: version assertions relaxed to "at least Stage 6" and
  index/SW `app.js` version sync so later stages can bump assets.
- Full `npm test` with embedded Postgres: 179/179 pass.
- `node scripts/lint-theme.js`: only the allowed baseline
  `public/tg/phase5.css:785 [gradient-surface] .tg-skel::after`.
- Playwright E2E (`threads-verify.js`): 6/6 OK — day/night × 390/532/768:
  panel opens from action rail and reply chip, empty state, live reply over
  WS between two users, nested reply quote, live reaction pill + chip update,
  reaction tap syncs both panels, thread typing + clear on send, delete
  updates both open panels live, Escape restores scroll and focus (message row
  fallback), `vxCloseFullOverlay()` closes the panel, no document overflow,
  44px targets, RTL, no console errors.

## Deliberate choices / limits
- Replies are intentionally kept in the main room message stream (same as
  before) so no data migration is needed; the thread panel filters and groups
  them, while the room still shows each reply with its quote.
- `threadRootId` is server-derived only; old stored replies without it still
  group via `replyTo.id`.
- Reaction activity is shown only for the currently open room and only for
  reactions added by other users; the first render after load never triggers it.
