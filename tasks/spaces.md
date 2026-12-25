# Live audio Spaces (Stage 9)

> Scope: group audio rooms ("اتاق‌های صوتی زنده") built on the existing app
> WebSocket — public lobby with create/edit/end, host / speakers / listeners,
> hand raise with host approve/reject, step down, per-mic + mute-all, floating
> reactions, kick, WebRTC audio mesh with an analyser-driven speaking ring, and
> an optional VIP background-music player shared in sync by reusing the
> `call:media` relay with room key `space:<id>`. No new dependencies; CSP,
> OTP test mode, auth-gated `/uploads`, `?v=`-free `.tgs` and the service worker
> remain intact.

## Data model (`server.js`, `SPACES` block)
- In-memory `spaceRooms: Map<spId, space>`; a room ends when the host leaves,
  disconnects, calls `space-end` or `POST /api/spaces/:id/end`, and is removed
  from the map (no persistence needed for live rooms).
- `space = { id, host, title, topic, createdAt, endedAt, vipMusic, mutedAll,
  members: Map<username, { username, role, muted, handRaised, joinedAt }>,
  kicked: Set<username> }`.
- Constants: `SPACES_MAX_ACTIVE = 50`, `SPACES_MAX_MEMBERS = 200`,
  `SPACES_MAX_SPEAKERS = 12`, `SPACE_TITLE_MAX = 80`, `SPACE_TOPIC_MAX = 200`;
  `SPACE_REACTION_SET = { ❤️, 🔥, 👏, 😂, 🎉, 🙌, 💜, ✨ }`.
- Helpers: `spacePublic` / `spaceListPublic` (member cards via
  `spaceUserCard` with profile-photo privacy), `spaceBroadcastState`
  (`space-state` to members), `spaceBroadcastList` (`spaces-updated` to all
  online users), `spaceDeliverMediaSync` (late joiners get the current
  `call:media` state), `spaceStopMedia` (clears room media + broadcasts stop).
- `spaceOnDisconnect(username)` runs in `ws.on('close')`: the host ends the
  room with `host-left`, other members are removed and the state is refreshed.

## REST
- `GET /api/spaces` → `{ spaces: [ { id, title, topic, host, hostName,
  hostAvatar, vipMusic, speakersCount, listenersCount, memberCount,
  speakerCards, createdAt } ], vip, maxSpeakers, maxMembers }`.
- `POST /api/spaces { title, topic?, vipMusic? }` → creates a room; one live
  room per host (409 with `spaceId` of the existing room); `vipMusic` requires
  the VIP tier (`callMediaIsVip`, 403 otherwise); validates title, rate limit
  8/min.
- `GET /api/spaces/:id` → `{ space, joined, vip }` (404 when ended).
- `POST /api/spaces/:id/end` → host only; ends the room (`reason: 'ended'`).

## WebSocket frames (`spaceHandleWS` dispatched before call-media signaling)
- Client → server: `space-join { spaceId }` (idempotent; kicked users
  rejected; late joiners receive state + current VIP media sync), `space-leave
  { spaceId }`, `space-hand { spaceId, up, username? }` (host may also lower a
  listener's hand by `username`), `space-invite-speaker { spaceId, username,
  on }` (host promotes/demotes; promote respects `SPACES_MAX_SPEAKERS`, clears
  the raised hand and emits `space-promoted`; demote emits `space-demoted`),
  `space-stepdown { spaceId }`, `space-mic { spaceId, on }` (speakers/host
  only; blocked while `mutedAll` for non-hosts), `space-mute-all { spaceId,
  muted }` (host only; mutes speakers, lifting does not force-unmute),
  `space-update { spaceId, title?, topic?, vipMusic? }` (host only; disabling
  `vipMusic` stops room media), `space-end { spaceId }` (host only),
  `space-kick { spaceId, username }` (host only; adds to `kicked`, notifies
  `space-kicked`), `space-react { spaceId, emoji }` (validated against
  `SPACE_REACTION_SET`, relayed to others as `space-react { from, name, emoji,
  at }`), `space-rtc { spaceId, to, data }` (member-to-member relay, max 24 KB
  payload, self targets dropped).
- Server → client: `space-state`, `spaces-updated`, `space-error`,
  `space-ended { reason: 'ended'|'host-left', by, title }`, `space-promoted`,
  `space-demoted`, `space-kicked`, `space-react`, `space-rtc { from, data }`.

## VIP music inside a Space (reuses `call:media`)
- `callMediaRoomUsers` returns `spaceMediaUsers(room)` for `space:` rooms and
  `callMediaNormalizeAudience` forces `{ audience: 'all', users: [] }`, so the
  whole room hears the host's music and only members can read/write it.
- Access checks in `GET /api/call-media/state` and the `call:media` WS handler
  accept `canAccess(...) || spaceCanAccess(...)`. Only VIP hosts can load /
  play / pause / seek / stop; non-VIP listeners receive `call:media` sync
  frames (`state + serverAt`) and `call:media` stop when `vipMusic` is turned
  off or the room ends.
- On `space-join`, `spaceDeliverMediaSync` sends the current state so late
  joiners join the playback at the right position.

## Client (`public/spaces.js`, `window.VXSpaces`)
- API: `renderList(wrap)`, `openRoom(id)`, `close()`, `isOpen()`,
  `onSocketMessage(d)`, `onSocketOpen()`, `onSocketClose()`, `onSignal(d)`,
  `debugState()`.
- Lobby (`renderList`): header + «ساخت اتاق» button, active room cards (live
  pill, host, topic, speaker avatars, listener/speaker counts, VIP music chip),
  skeleton loading, empty state, error + retry, refresh via
  `spaces-updated`. Create sheet (`.vx-spaces-sheet`) with title/topic and a
  VIP-music toggle only for VIP (locked row + «موسیقی پس‌زمینه ویژهٔ VIP» for
  non-VIP); 409 opens the host's existing room; Escape/scrim close, 44px
  targets, focus management.
- Room overlay (`.vx-spaces-overlay`, registered in `VX_FULL_OVERLAYS` with
  `_vxClose`): header (back, title, live dot, timer, member count, edit/end
  for host), topic, stage cards (`.vx-space-card`, avatar, speaking ring,
  host/speaker badge, mic-off badge, host demote/kick buttons), «درخواست‌های
  صحبت» queue for the host (approve `space-invite-speaker on:true` / reject
  `space-hand up:false`), listeners chips with hand badge and host kick,
  dock (hand raise / mic / step-down / reactions / mute-all / end / leave),
  floating reactions layer (`.vx-space-fx-layer`, auto-cleanup, reduced-motion
  fallback), edit sheet, offline banner, loading skeleton.
- WebRTC mesh: each speaker publishes with a `pub`-channel offer to every
  member; receivers answer on the `sub` channel. `getUserMedia({ audio: {
  echoCancellation, noiseSuppression, autoGainControl }})` is acquired only
  for hosts/speakers, tracks are toggled by `effectiveMuted()` and released on
  step-down/demotion/leave. Remote streams play through hidden `<audio>`
  elements plus an `AnalyserNode` (`createMediaStreamSource` +
  `createAnalyser`) that drives the `.is-speaking` ring. Stale `pub`/`sub`
  peers and received audio are cleaned up on leave, kick, demote and step-down;
  ICE servers come from `/api/calls/config` (`CALL.iceServers`).
- VIP music panel: host picker lists `kind === 'audio'` items from
  `GET /api/call-media`; controls send `call:media` frames with room
  `space:<id>` (`load`, `play`, `pause`, `seek`, `stop`, `audience: 'all'`).
  Listeners sync from `state.position + elapsed` using `serverAt`, have their
  own persisted volume (`localStorage vx_space_media_volume`), see the track
  title / playing status / «پخش توسط …», and get a «شنیدن موسیقی» unlock
  button if autoplay was blocked. Non-VIP listeners see the VIP lock chip and
  cannot control playback.
- Haptics via `navigator.vibrate`; user text is always written with
  `textContent` / DOM APIs, Persian RTL-first UI.

## Styles (`public/tg/spaces.css`)
- Token-only (`--tg-lg-*`, `--tg-sheet-bg`, `--tg-accent*`, `--tg-success`,
  `--tg-destructive`, `--tg-glass-shadow`, radius/type/spacing tokens); no
  colour literals, gradients or coloured shadows.
- Covers lobby page/cards/skeleton/empty, overlay + stage cards + speaking
  ring, queue rows, listener chips, VIP music panel + picker + progress +
  volume, in-flow reaction bar and FX layer, dock buttons, sheets and toggles,
  reduced-motion rules, and the `html.vx-liq-off` opaque fallback. All touch
  targets are at least 44px.

## Wiring / versions
- `public/app.js`: `NAV` entry `{ id: 'spaces', label: 'اتاق‌های صوتی زنده',
  icon: 'mic' }` (in `NAV_GROUPS` and `_NAV_IDS`), `renderView` hook
  `VXSpaces.renderList(wrap)`, `VX_FULL_OVERLAYS` entry
  `.vx-spaces-overlay`, WS forwarding `/^spaces?-/.test(d.type)` →
  `VXSpaces.onSocketMessage(d)` (covers `space-*` and `spaces-updated`),
  `call:media` / `call:media-error` routing to `VXSpaces.onSignal(d)` when
  `d.room` starts with `space:`, plus `onSocketOpen` / `onSocketClose` hooks.
- `public/index.html`: `tg/spaces.css?v=1`, `spaces.js?v=1`, `app.js?v=328`.
- `public/sw.js`: `CACHE = 'vortex-v491'`, `SHELL` includes
  `/tg/spaces.css?v=1`, `/spaces.js?v=1`, `/app.js?v=328`.
- `tests/spaces.test.js` (added to `npm test`) covers REST/WS contract,
  permissions, VIP gate, hand approve/reject, promote/demote, mic/mute-all,
  step-down, reactions, RTC relay limits, VIP media in `space:<id>` (forced
  audience `all`, access, sync on join, stop on `vipMusic:false`), kick, host
  leave/REST end/disconnect cleanup, plus client wiring, version sync, theme
  constraints and CSP. E2E Playwright verify (two users: VIP host + non-VIP
  listener, day/night × 390/532/768) passed 6/6.
