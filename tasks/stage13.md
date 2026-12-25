# Stage 13 — Story replies & viewer chrome, folder badges, viewers sheet, on-device smart chat

> Scope: five Persian-requested fixes/features, each shipped with tests and screenshots:
> 1. chat list renders «پاسخ به استوری» last messages correctly; story rail/list spacing and virtual scroll height
> 2. filter-tab empty circles removed; labels and count badges stay correct
> 3. story viewer top scrim instead of a translucent band, separated caption above a clearer glass reply bar
> 4. viewers sheet merges reactions per viewer (one row per person), summary counter at top, safe-area + 16px bottom padding
> 5. on-device smart chat: instant translation, unread summary for groups (>20), voice-message-to-text and smart quick replies — WebGPU with WASM fallback in a Web Worker, explicit model-download consent
>
> No new CSP origins, no CDN, token-only CSS, RTL/mobile first, 44px targets, reduced motion respected, OTP test mode untouched.

## 1) Chat list story-reply preview & spacing (`public/app.js`, `public/stories.js`, `public/stories.css`, `public/tg/polish.css`)
- Last-message preview shows a single-line story-reply hint for `storyReply` messages instead of the raw text.
- Story ring scoping fixed so rings don't leak into chat-list rows; `#chat-list-column` is a flex column and
  `#cl-items` fills remaining height; story rail spacing tightened.
- `tests/stories.test.js` covers preview flag/persian text and ring scoping.

## 2) Folder tabs (`public/tg/polish.css`, `public/app.js`)
- `.vx-folder .cnt[hidden] { display: none !important; }` overrides the inline-flex count rule so empty folders
  show no circle; `updateFolderCounts` hides zero counts and `renderFolderBar` marks zero counts hidden.
- `tests/stage13.test.js` (item 2) asserts the override order and hidden wiring.

## 3) Story viewer chrome (`public/stories.js`, `public/tg/tokens.css`, `public/tg/stories.css`)
- Top bar is a 132px scrim using `--tg-story-top-scrim` (no translucent band); caption has its own glass surface
  (`--tg-story-caption-bg` / `--tg-story-caption-edge`) above the reactions and reply bar.
- Reply bar is 54px with stronger glass tokens (`--tg-story-reply-bg` / `--tg-story-reply-edge`); `.vx-sg` removed
  from viewer markup; `.vx-story-other` uses an 8px gap.
- Tokens defined in dark, day and `prefers-color-scheme: light` blocks; `tests/stage13.test.js` (item 3).

## 4) Viewers sheet (`public/stories.js`, `public/tg/stories.css`)
- `buildViewersPanel` creates one row per person keyed by `username || displayName`, merges reactor reactions
  into a `.vx-story-react-badge` (with `aria-label`), and appends reactors not present in the viewers list.
- Removed the duplicate «واکنش‌ها» subsection; summary counter and reaction chips sit above the list.
- List padding `10px 10px calc(16px + env(safe-area-inset-bottom, 0px))`; `tests/stage13.test.js` (item 4).

## 5) On-device smart chat (`public/smart.js`, `public/smart-worker.js`, `public/models/on-device-v1.json`, `public/app.js`, `server.js`, `public/tg/smart.css`)
- **Local model**: `public/models/on-device-v1.json` (`vortex-ondevice-lite` v1, ~10KB, 50 phrase pairs + ~300
  fa/en word entries) served same-origin. Not in the service-worker shell; fetched only inside the consent dialog
  with `AbortController` progress/cancel, stored in `localStorage` (`vx_ondevice_model_v1` / `vx_ondevice_meta_v1`)
  and deletable. `MODEL_BYTES = 9807`.
- **Worker**: zero-network `smart-worker.js?v=2` gains `loadModel`, `translate`, `transcribe` ops alongside
  Stage 6 ops; automatic fa/en detection, phrase → word fallback, partial result flag; one reply per message.
- **Runtime**: probes WebGPU via `navigator.gpu.requestAdapter`; falls back to WASM (WebAssembly) or JS; weak
  device detection (no WebGPU, <4GB memory, <4 cores, saveData) shows a warning and a disable action in the
  consent dialog and settings card. Runtime badge shows WebGPU / WASM / JS.
- **Consent & settings**: `ai.onDevice` added to client `VX_SETTINGS_DEFAULTS` and server `SETTINGS_DEFAULTS`
  / `SETTINGS_BOOLS`, default **off**. Settings → URIDOX AI has «هوش مصنوعی روی دستگاه» switch plus a card with
  runtime, model state, download/delete/cancel actions and privacy explanation. Turning it on opens the consent
  dialog (size, engine, storage, privacy note, weak-device warning, accept/cancel/disable); cancel keeps it off.
  Model download progress uses `.smart-progress`; delete removes storage; local mirror `vx_ondevice_enabled`.
- **Translation**: long-press/context menu «ترجمه» calls `VXSmart.translateMessage`; translated text renders under
  the bubble in `.msg-local-tr` with language pair, WebGPU/WASM badge, smooth entry animation and
  «نمایش متن اصلی» toggle (`aria-pressed`). Cached per user for 30 days in `localStorage` and restored by
  `decorateMessageBubble` on room re-render. Existing server «ترجمهٔ ماشینی» secondary row kept.
- **Unread summary**: `insertUnreadDivider` keeps the captured hint while a preview-only room is waiting for full
  history; group chats with `hint.count > 20` get a glass «خلاصه‌ی پیام‌های خوانده‌نشده» button above the divider.
  Clicking opens `#vx-unread-summary` with local extractive bullets (speakers, copy/insert actions) and the
  count; text never leaves the device.
- **Voice-to-text**: voice footer gets `.voice-tr` «متن» and menu row «تبدیل به متن»; `transcribeMessage` renders
  `.msg-transcript.is-local` under the bubble from local transcript/caption sidecar, or explains when no local
  speech data is available.
- **Smart quick replies**: Stage 6 chips remain but are gated on `ai.onDevice` + downloaded model; worker loads the
  model on demand via `ensureModelInWorker`.
- **Tests**: `tests/smart.test.js` updated to `?v=2`, worker test validates `loadModel`/`translate`/`transcribe`;
  `tests/stage13.test.js` (item 5) covers model asset, worker ops, consent/UI wiring, settings default off,
  persistence keys, token-only CSS and no-network worker contract.
- **Assets**: `tg/smart.css?v=2`, `smart.js?v=2`, `/smart-worker.js?v=2`; service worker cache bumped
  `vortex-v494 → vortex-v495`.
