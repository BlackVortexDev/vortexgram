# Live collaborative documents (Stage 8)

> Scope: turn the existing markdown docs feature into a real-time multiplayer
> editor - line-based operational sync over the existing WebSocket, presence
> with avatars and "typing" activity, remote caret markers, owner-managed
> collaborators (search users, add, remove), read-only enforcement for revoked
> users and a shared-with-me list. Everything stays on-device friendly: the
> editor, preview, autosave drafts, slash menu and markdown rendering are the
> existing `public/docs.js` implementation; only the persistence path changes
> while a live session is joined. No new dependencies; CSP, OTP test mode,
> auth-gated `/uploads`, `?v=`-free `.tgs` and the service worker remain intact.

## Data model (`server.js`)
- `doc = { id, owner, title, markdown, lines: [{ id, text }], collaborators:
  [username], rev, createdAt, updatedAt }`. `lines` is the source of truth for
  live editing; `markdown` is kept as `lines.map(l => l.text).join('\n')` for
  backward compatibility (cards, search, REST readers, older clients).
- `DOC_TITLE_MAX = 120`, `DOC_LINES_MAX = 2000`, `DOC_MD_MAX = 100000`,
  `DOC_COLLAB_MAX = 20`, at most 200 ops per WS frame.
- `canEditDoc(doc, username)` is `owner === username || collaborators
  .includes(username)`. `docPublic(doc, withBody, viewer)` exposes `rev`,
  `collaborators`, `canEdit`, `isOwner` and (when `withBody`) `lines`.
- `docSubs`: `Map<docId, Map<ws, { username, canEdit, cursor }>>` tracks live
  subscribers; cleaned up on `ws.on('close')` with a presence broadcast.
- `scheduleDocSave()` debounces persistence (350 ms) instead of writing on
  every op.

## REST
- `GET /api/docs` returns docs owned by or shared with the caller
  (`sharedWithMe: true` for others' docs), sorted by `updatedAt`.
- `POST /api/docs` creates with `rev: 1`, normalized `lines` derived from
  `markdown` (or explicit `lines`). `PUT /api/docs/:id` allows owner and
  collaborators; broadcasts `doc-reload` so connected editors stay in sync.
  `DELETE /api/docs/:id` stays owner-only and broadcasts `doc-deleted`.
- `PUT /api/docs/:id/collab` (owner only, `{ usernames }`): validates users
  (unknown usernames or the owner are rejected with 400), stores the list,
  kicks removed sockets with `doc-revoked`, sends `doc-role` to remaining
  collaborators, broadcasts `doc-members` and fresh presence.
- `POST /api/share` accepts a doc card when `canEditDoc` is true.

## WebSocket frames
- Client → server: `doc-join { docId }`, `doc-leave { docId }`,
  `doc-op { docId, opId, ops }` (or a single `op`), `doc-cursor { docId,
  lineId, offset }`. Rate limits: `doc-join` 60/min, `doc-op` 900/min.
- Ops: `title { title }` (trimmed, max 120, fallback «بدون عنوان»),
  `line-set { id, text }` (unknown ids ignored, text ≤ 40000),
  `line-insert { afterId, id, text }` (enforced `DOC_LINES_MAX`),
  `line-delete { id }` (deleting the last line clears it instead of removing).
  Only users with `canEditDoc` can send ops; admin watchers without edit
  rights stay read-only.
- Server → client: `doc-snapshot { docId, title, markdown, lines, rev, owner,
  collaborators, canEdit, updatedAt, summary }`, `doc-ack { opId, ok, rev,
  error }`, `doc-op { docId, by, name, ops, rev, title, markdown, summary }`
  (broadcast to other subscribers), `doc-presence { docId, users: [{ username,
  displayName, avatar, canEdit, cursor }] }`, `doc-reload`, `doc-error`,
  `doc-revoked`, `doc-role { canEdit, collaborators }`, `doc-members`,
  `doc-deleted`.

## Client (`public/docs.js`)
- `window.VXDocCollab` API: `attachCollab`, `reconcileLines`,
  `applyRemoteOps`, `onSocketMessage`, `onSocketOpen`, `onSocketClose`,
  `openCollabSheet`, `debugState`, `leave`.
- Editor keeps a mirror `ed.col.lines`; local input diffs the textarea against
  the mirror (common prefix/suffix trim → `line-set` / `line-insert` /
  `line-delete` ops) and sends them with a unique `opId`; acks resolve pending
  ops and flip the status to «ذخیره شد». REST autosave/drafts are bypassed
  while joined; if the socket is down the existing `PUT /api/docs/:id` path
  acts as fallback.
- On reconnect (`onSocketOpen`) the editor re-joins; `doc-snapshot` keeps any
  dirty local draft (`ed.rev > ed.savedRev`) and pushes it as ops on top of
  the snapshot, otherwise the snapshot replaces the textarea while preserving
  the caret (line id + offset anchor).
- Remote ops are applied to the mirror and the textarea with caret restoration,
  update `ed.server.markdown`, refresh the preview and update the doc cache.
  Remote titles update live unless the local title input has focus.
- Presence bar (`.vx-docs-livebar`): green pulse dot, stacked avatars of the
  other online users, «X آنلاین», and «… در حال ویرایش» based on recent ops
  (activity map decays after 2.6 s). Remote carets are absolutely positioned
  overlays inside `.vx-doc-cursors` using `ed.ui.caretCoords` with a label
  chip, colored per user via `.is-c0..c2` tokens. Cursor frames are throttled
  to ~180 ms.
- Share sheet (owner only, button `[data-act="share"]`): searchable user list
  backed by `GET /api/users/search` (debounced 220 ms) merged with
  `state.users`, current owner + collaborators, add/remove via
  `PUT /api/docs/:id/collab`, 44px targets, focus trap, Escape and scrim close
  (registered as `ed.picker`).
- `doc-revoked` switches the editor to read-only (disabled title, readOnly
  textarea, hidden toolbar, «فقط خواندنی» status) and shows a toast;
  `doc-deleted` closes the editor with a toast. `doc-role` toggles edit rights
  live. The reader shows the edit button when `docData.canEdit`; the docs list
  shows «مشترک با من» for shared docs and hides delete for non-owners.
- All dynamic user/document text uses DOM APIs / `textContent`; icons go
  through `icn` / `iconNode`. Persian UI strings, RTL-first.

## Styles (`public/tg/docs.css`, `COLLAB` block)
- Tokens only (`--tg-lg-*`, `--tg-accent*`, `--tg-success`,
  `--tg-destructive`, `--tg-glass-shadow`, spacing/radius/type tokens); no
  colour literals, gradients or coloured shadows.
- Livebar, stacked avatar chips, pulse dot (reduced-motion safe), remote caret
  + label, collaborative sheet (`.vx-docs-collab-sheet`), search field (44px),
  rows, section headers, 44px remove button, hover/press states.

## Wiring / versions
- `public/app.js`: forwards `doc-*` WS frames to
  `VXDocCollab.onSocketMessage`, calls `onSocketOpen` on the `ready` frame
  (after reconnects) and `onSocketClose` in `ws.onclose`.
- `public/index.html`: `tg/docs.css?v=2`, `docs.js?v=3`, `app.js?v=327`.
- `public/sw.js`: `CACHE = 'vortex-v490'`, `SHELL` matches the bumped asset
  versions.
- `tests/docs-collab.test.js` covers the REST + WS contract (create, rev,
  membership rules, live line ops/ack/broadcast, presence, cursor, REST
  reload, revoke, delete, persistence) and client wiring/version sync/CSP
  surface. Added to `npm test`.
