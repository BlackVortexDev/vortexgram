# Docs / Markdown editor (Stage 1)

> Scope: a full-screen Markdown "Docs" workspace (similar to a light word processor)
> with a floating glass toolbar, write / live-preview / two-column modes, slash menu,
> keyboard shortcuts, autosave + local drafts, RTL/LTR auto-direction per block, and
> "send to chat" as a document card that opens in a sanitized reader (copy, Markdown
> download, print/PDF, edit for the owner). Existing screens, OTP test mode and CSP
> stay untouched.

## Server
- `db.docs` KV store (`{ id: { id, owner, title, markdown, summary, createdAt, updatedAt } }`)
  normalised in `DEFAULT_DB` / `normalizeGroups`-style loader.
- `GET /api/docs` → `{ docs: [{ id, owner, title, summary, createdAt, updatedAt }] }`
  (own docs, newest first). `POST /api/docs` `{ title, markdown }` → `{ ok, doc }`.
  `GET /api/docs/:id` → `{ doc }` (owner, admin, or recipient of a `kind:'doc'`
  message in a room they can access). `PUT /api/docs/:id` → `{ ok, doc }` (owner only).
  `DELETE /api/docs/:id` → `{ ok }` (owner only).
- Limits: `DOC_MD_MAX = 100000`, `DOC_TITLE_MAX = 120`; write rate limit
  `doc-write:<user>` 60/min; restricted accounts get `403`; errors are `{ error }`.
- WS `message` accepts `kind:'doc'` with `doc:{ id }`; the server verifies
  `stored.owner === username` and stores a snapshot `doc:{ id, title, summary, owner }`
  with `content = title`. Broadcast carries the message to chat clients.
- Migration `0013_doc_messages`: adds `messages.doc JSONB`, extends
  `messages_kind_check` / `scheduled_kind_check` with `'doc'` (up + down).
  `server/db/repositories.js` round-trips the `doc` column.

## Client (`public/docs.js` + `public/tg/docs.css`)
- Nav entry «نوشته‌ها» (`docs`, `file-text`) in the tools group; `renderView` mounts
  `VXDocs.renderList(wrap)`. List page: new button, search, offline banner, local drafts
  section, skeleton loading, empty / error / retry / no-results states, row menu
  (read, edit, send to chat, copy text, delete with confirm).
- Editor and reader are body-level full-screen overlays `.vx-docs-overlay` registered in
  `VX_FULL_OVERLAYS` (`_vxClose`), so Escape / back gesture / browser Back close them.
  Only one overlay at a time; focus trap on Tab.
- Editor chrome: three glass pills (back, title input, send) + mode segment
  (write / preview / split, split hidden below 860px) + autosave status + horizontally
  scrollable glass toolbar (H2, B, I, list, checklist, quote, code, link, table, image)
  with 44px targets. Slash menu «/» (12 block commands, arrow keys + Enter/Escape,
  caret anchored via a mirror div). Shortcuts: Ctrl/Cmd+B/I/K/S; Enter in title focuses
  the body.
- Autosave: debounce ~900ms, serialized queue with revision counter, draft mirrored to
  `localStorage` (`vx_doc_draft_<user>_<id>` / `vx_doc_draft_new_<user>`); recovery bar
  can restore the server version; offline falls back to the local draft and retries on
  `online`; list cached in `vx_docs_cache_<user>` for offline reading of the index.
- Image insertion uploads through `POST /api/upload` (field `file`, bearer token) and
  inserts `![alt](/uploads/…)`; only image/* ≤ 10 MB.
- Send picker lists `allRoomIds()` (current room first), disables channels where
  `roomCanPost` is false; flushes the save first and sends `kind:'doc'` over the WS.
  Chat bubbles render `VXDocs.card(m)` — a real `<button type="button" class="doc-card">`
  so the mobile tap handler does not open the message menu.
- Rendering: vendored `marked@18.4.2` + `dompurify@3.5.2` (with LICENSE files). Raw HTML
  is escaped in a custom renderer, DOMPurify sanitizes with an allow-list, then the DOM
  is post-processed: links → `target=_blank rel="noopener noreferrer nofollow"`, images
  only `https://` / `/uploads/` / `data:image/` with `loading=lazy decoding=async`,
  checkboxes forced `disabled`, tables wrapped in `.vx-md-table[dir=ltr]`, `<pre>`
  `dir=ltr`, `dir="auto"` only on innermost blocks (so a Persian `<li><p>` or
  `<blockquote><p>` resolves RTL).
- Reader: glass top pill + meta (author, time) + markdown sheet + floating glass
  readbar (copy, Markdown download `.md`, PDF via `window.print()` with `@media print`
  that shows only the reader sheet in `Canvas/CanvasText/LinkText`, edit for the owner).
  XSS / raw HTML never executes.
- Solid defaults chosen: split mode is desktop-only (≥860px) and falls back to write
  below that; the PDF export uses the browser print dialog (Save as PDF) instead of
  bundling a PDF library; deleting a doc keeps already-sent chat cards (they show
  «سند پیدا نشد» in the reader); chat cards shown to other users fetch the doc through
  `GET /api/docs/:id` with the existing membership check.
- `index.html` loads `tg/docs.css?v=1` after `tg/liquid-glass.css`, vendors + `docs.js`
  after `ConfirmModal.js`, and bumps `app.js?v=320`; `sw.js` CACHE → `vortex-v482`
  with the new assets in `SHELL`.

## Verification
- `node --check public/docs.js public/app.js public/sw.js`; `npm test` (167/167 pass,
  including migrations up/down + `tests/security.test.js` SW asset sync);
  `node scripts/lint-theme.js` shows only the pre-existing `phase5.css:785` baseline.
- Playwright (day + night × 390 / 532 / 768): nav item, list page glass + 44px targets,
  editor chrome, Ctrl+B/Ctrl+I, slash menu keyboard pick, live preview sanitization
  (no `<script>`/`onerror`/`javascript:` links, table wrap, lazy images, disabled
  checkboxes, RTL block direction), autosave via API, send picker → chat doc card →
  reader (copy toast, Markdown download, Escape close), no horizontal overflow, no
  console/page errors, SW cache `vortex-v482`.
