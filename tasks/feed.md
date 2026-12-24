# Twitter-style feed tab (Stage 3)

> Scope: a new **فید** destination in the drawer with two tabs «برای شما» /
> «دنبال‌شده‌ها», short posts (≤ 500 characters, optional uploaded image and
> attached Markdown doc from stage 1), like / reply / repost / bookmark with
> counters, clean glass post cards (avatar, display name, verified badge, relative
> time), windowed virtual list with infinite scroll, pull-to-refresh, floating
> write button, thread view, profiles with follow/unfollow, report / block / mute /
> delete, and server-side rate limits. No new dependencies, CSP untouched.

## Backend (`server.js`)
- KV-backed collections on the existing JSON/Postgres snapshot:
  `feedPosts`, `feedLikes`, `feedBookmarks`, `feedReposts`, `feedFollows`,
  `feedBlocks`, `feedMutes` (added to `DEFAULT_DB` and `normalizeGroups`).
- Constraints: `FEED_TEXT_MAX = 500`, `FEED_PAGE_MAX = 30`; images only accept
  `/uploads/<name>` or `R2_PUBLIC_BASE/...` (no external URLs / traversal);
  attached doc must exist and pass `canReadDoc` (the snapshot stored on the post
  has only `id/owner/title/summary/updatedAt`, no markdown body). `canReadDoc`
  also grants read access to a doc that is attached to a visible feed post, so
  recipients can open the stage-1 reader.
- Endpoints (all `auth`):
  - `GET /api/feed?tab=foryou|following&limit=&cursor=` — root posts only,
    newest first, cursor `createdAt.id`, muted/blocked authors filtered.
  - `GET /api/feed/posts/:id` — `{ root, replies, focus, parent }`.
  - `POST /api/feed/posts` — `{ text, image?, docId?, replyTo? }`, rate 12/min,
    rejects restricted users and blocked pairs.
  - `DELETE /api/feed/posts/:id` — author or admin; removes the whole reply tree
    and its likes/bookmarks/reposts.
  - `POST /api/feed/posts/:id/{like,bookmark,repost}` — toggles, returns
    `{ ok, active, count, liked|bookmarked|reposted }`, rate 120/min.
  - `POST /api/feed/posts/:id/report` — stores a `db.reports` row with
    `type:'feed', postId`, rate 10/min; cannot report own post.
  - `POST /api/feed/users/:username/{follow,block,mute}` — toggles; block also
    cuts follow edges in both directions.
  - `GET /api/feed/users/:username` — flattened profile
    `{ user, isSelf, isBlocked, isMuted, isFollowing, counts, posts }`.
  - Admin `/api/admin/reports/:id/delete-message` understands feed reports and
    removes the post tree before clearing the report.

## Frontend
- `public/feed.js` (`window.VXFeed = { render, destroy }`), mounted from
  `renderView('feed', …)` in `app.js`; `switchNav` and `renderView` destroy the
  feed when leaving (scroll/touch/ResizeObserver cleanup + rAF cancel).
  - Shell: two-tab glass switcher (ArrowLeft/ArrowRight keyboard), refresh
    button, offline banner (`online`/`offline` listeners), pull-to-refresh on
    touch (synthetic touch works too), FAB «نوشتن» (hidden inside sub-pages).
  - Virtual list: per-post measured heights cached in a Map, top/bottom spacer
    (`feed-vpad`), overscan 560px, ResizeObserver re-measures as images/fonts
    load, sentinel for loading / retry / «به پایان فید رسیدی», next page fetched
    near the bottom, per-tab scroll/state preserved when switching tabs.
  - Post card: avatar button, name + verified badge (`badge-check`), handle,
    relative time («هم‌اکنون»/«۳ دقیقه پیش»/…), more button menu via `VXMenu`
    (profile, copy link, mute, block, report, delete), text with `dir="auto"`
    via `textContent`, lazy image (`loading="lazy"`, click → glass lightbox with
    Escape), attached doc card → `VXDocs.openReader(id)`, action row
    (reply/repost/like/bookmark with `aria-pressed`).
  - Composer sheet: `maxlength=500` + «n / ۵۰۰» counter, Ctrl/Cmd+Enter send,
    hidden file input uploads to `/api/upload` with the bearer token, doc picker
    fetches `GET /api/docs` and attaches `docId`, reply preview for replies,
    focus trap + Escape/scrim close, offline guard.
  - Thread page and profile page with back buttons; follow/unfollow, mute,
    block/unblock inline with loading/error toasts; empty/loading/error states.
  - All user text is inserted with `textContent`; icons come from existing
    lucide set; no raw user HTML.
- `public/tg/feed.css`: token-only Liquid Glass (`.feed-page`, cards/sheets with
  `backdrop-filter: blur(18–24px)`, `--tg-glass-shadow`, inset edges), 44px
  targets, visible focus rings, RTL spacing, `prefers-reduced-motion`, no
  horizontal overflow at 390/532/768.
- `index.html`: `tg/feed.css?v=1`, `feed.js?v=1`, `app.js?v=322`;
  `sw.js`: `CACHE = 'vortex-v484'`, feed assets added to `SHELL`.
- `app.js`: `NAV` / `NAV_GROUPS` include `{ id: 'feed', label: 'فید', icon: 'globe' }`.

## Tests (`tests/feed.test.js`, added to `npm test`)
- Auth required; pagination limit/cursor/order/no duplicates/invalid cursor;
  empty, 501-char, external/javascript/traversal image, restricted user; 500-char
  accepted; private doc attach denied then allowed for owner, shared read after
  attach, snapshot has no markdown; like/bookmark/repost toggles + counts +
  viewer flags; threads (root/replies/focus/parent, nested rootId); delete
  permissions + cascade; follow/following tab/profile shape; mute hides from
  feed but keeps profile; symmetric block filters feed, removes follow, blocks
  follow/actions, unblock restores; report + admin removal cascade; own profile;
  12 posts/min rate limit → 429 on the 13th.
- `npm test` → 168/168 pass. `node scripts/lint-theme.js` → only the
  pre-existing `phase5.css:785` baseline.

## Verification (Playwright)
- Day × night at 390 / 532 / 768 (six runs, all green):
  nav item + icon, feed tabs roles and keyboard ArrowLeft switch, glass
  card/tabs/sheets (`blur(18px)` / `blur(24px)`), ≥44px tabs/refresh/FAB/buttons,
  virtual window renders fewer than loaded posts and top spacer grows after
  scrolling, infinite scroll requests page 2 and shows end sentinel, like/
  repost/bookmark toggles change count both ways, thread opens from post time,
  reply composer shows preview and appends reply, profile follow/unfollow,
  mute/unmute, block → empty state → unblock, composer counter/maxlength,
  publish → appears at top → delete via menu + confirm modal, report sheet
  (4 reasons) completes, pull-to-refresh via synthetic touch requests the feed
  again, offline banner toggles, no horizontal overflow, zero console/page errors.
- Day 390 extras: image upload preview (bearer FormData), doc picker + chip,
  new post renders lazy image + doc card, lightbox open/Escape, doc reader opens
  from the feed card, deleted post disappears.
