# VortexGram Bot API — Compatibility Table (Phase 3 / Stage 20)

VortexGram exposes a Telegram-style Bot API facade plus native JSON routes.
This document is the honest reference for what works, how it differs from
Telegram Bot API, and what is intentionally not supported.

## Base URLs and authentication

| Style | Endpoint | Auth |
| --- | --- | --- |
| Telegram-compatible facade | `POST /bot<TOKEN>/<method>` | Token in path (`vxk_<keyId>_<secret>`) |
| Native JSON API | `POST /api/bot/<method>` (some methods also `GET`) | `Authorization: Bearer <TOKEN>` |
| File download | `GET /file/bot<TOKEN>/<file_path>` | Token in path |
| Inline mode (browser client) | `/api/inline-query`, `/api/inline-query/:id`, `/api/inline-query/:id/choose` | Logged-in user session |

* Tokens are created in the bot manager and shown once. Only an HMAC hash and
  key id are stored server-side.
* Facade responses always use `{ "ok": true, "result": ... }` on success and
  `{ "ok": false, "error_code": N, "description": "..." }` on errors.
  Rate-limit errors also include `parameters.retry_after`.
* Unknown facade methods return HTTP 404 with `ok:false, error_code:404`.
* A bot token only works for rooms the bot is a member of (DM with a human user
  or a group/channel where the bot is a member/admin). Negative numeric chat
  ids (Telegram channels/supergroups) are not supported; pass `@username`,
  `dm:user|bot`, `group:<id>`, or a positive numeric uid of a human user.

## Methods

| Method | Facade `/bot<TOKEN>/...` | Native `/api/bot/...` | Notes |
| --- | --- | --- | --- |
| `getMe` | Yes (GET/POST) | `GET /api/bot/getMe` | Includes `supports_inline_queries: true` |
| `getUpdates` | Yes | `/api/bot/getUpdates` | Queue polling, no long-poll `timeout`; `offset`/`limit` supported |
| `setWebhook` | Yes | `/api/bot/set-webhook` | HTTPS-only; optional `secret_token`; SSRF-checked |
| `deleteWebhook` | Yes | `/api/bot/deleteWebhook` | `drop_pending_updates:true` clears the queue |
| `getWebhookInfo` | Yes | `/api/bot/getWebhookInfo` | Reports URL and pending update count |
| `sendMessage` | Yes | `/api/bot/sendMessage` | HTML / MarkdownV2 / Markdown formatting, reply keyboards, inline keyboards, `disable_notification` |
| `editMessageText` | Yes | `/api/bot/editMessageText` | Text bot messages owned by the bot; re-parses formatting |
| `editMessageReplyMarkup` | Yes | `/api/bot/editMessageReplyMarkup` | Updates/clears inline or reply markup |
| `deleteMessage` | Yes | `/api/bot/deleteMessage` | Bot's own messages |
| `answerCallbackQuery` | Yes | `/api/bot/answerCallbackQuery` | Shows a toast/alert to the user who tapped |
| `sendChatAction` | Yes | `/api/bot/sendChatAction` | Typing indicator broadcast |
| `setMyCommands` / `getMyCommands` / `deleteMyCommands` | Yes | `/api/bot/...` | Scopes: `default`, `all_private_chats`, `all_group_chats`, `chat:<roomId>` |
| `setChatMenuButton` | Yes | `/api/bot/setChatMenuButton` | `default`, `commands`, or bundled `web_app` |
| `sendPhoto` | Yes | `/api/bot/sendPhoto` | `photo` as multipart file, `http(s)://` URL or `data:` URL; max 5 MB |
| `sendVideo` | Yes | `/api/bot/sendVideo` | multipart file, `http(s)`/`data:`; MP4/WebM/OGG; max 20 MB |
| `sendAudio` | Yes | `/api/bot/sendAudio` | multipart file, `http(s)`/`data:`; MP3/WAV/OGG/M4A; max 10 MB |
| `sendVoice` | Yes | `/api/bot/sendVoice` | multipart file, `http(s)`/`data:`; OGG/MP3/WAV/M4A; max 10 MB |
| `sendAnimation` | Yes | `/api/bot/sendAnimation` | multipart file, GIF/MP4/WebM; max 20 MB |
| `sendDocument` | Yes | `/api/bot/sendDocument` | multipart file, PDF/ZIP/TXT/images/audio/video; max 20 MB |
| `sendMediaGroup` | Yes | `/api/bot/sendMediaGroup` | 2–10 photos/videos as multipart files referenced with `attach://<field_name>` or URLs/`data:`; photos max 8 MB, videos max 16 MB; stored as one album message (facade returns a one-item array) |
| `sendPoll` | Yes | `/api/bot/sendPoll` | Regular or `type:"quiz"` with `correct_option_id` |
| `sendLocation` | Yes | `/api/bot/sendLocation` | `latitude`, `longitude`, optional `label` |
| `sendContact` | Yes | `/api/bot/sendContact` | `phone_number`, `first_name`, optional `last_name`, `username` |
| `forwardMessage` | Yes | `/api/bot/forwardMessage` | Copies a message from a bot-accessible chat with `fwdFrom` attribution |
| `copyMessage` | Yes | `/api/bot/copyMessage` | Copies without forward attribution; optional new `reply_markup` |
| `pinChatMessage` / `unpinChatMessage` | Yes | `/api/bot/...` | Updates `pinned` list and broadcasts `pinned-updated` |
| `getFile` | Yes | `/api/bot/getFile` | Returns `file_id`, `file_size`, `file_path`; download via `/file/bot<TOKEN>/<file_path>` |
| `answerInlineQuery` | Yes | `/api/bot/answerInlineQuery` | Up to 50 `article` results; `input_message_content`, formatting, inline keyboards, HTTPS `thumbnail_url` |

Native routes accept both camelCase and Telegram snake_case field names where
relevant (`roomId`/`chatId`/`chat_id`, `reply_markup`/`replyMarkup`,
`parse_mode`/`parseMode`, `message_id`/`messageId`).

## Formatting

`parse_mode` is case-sensitive: `HTML`, `MarkdownV2`, or `Markdown`. Plain text
is used when omitted. The server never stores raw markup: it parses the input
into plain text plus entity offsets, and the browser renders entities with DOM
APIs only (no `innerHTML`).

| Feature | HTML | MarkdownV2 | Markdown (legacy) |
| --- | --- | --- | --- |
| Bold | `<b>`, `<strong>` | `*text*` | `*text*` |
| Italic | `<i>`, `<em>` | `_text_` | `_text_` |
| Underline | `<u>`, `<ins>` | `__text__` | — |
| Strikethrough | `<s>`, `<strike>`, `<del>` | `~text~` | — |
| Spoiler | `<tg-spoiler>`, `<span class="tg-spoiler">` | `\|\|text\|\|` | — |
| Inline code | `<code>` | `` `code` `` | `` `code` `` |
| Code block | `<pre><code class="language-js">…</code></pre>` | ```` ```js\n…\n``` ```` | ```` ```…``` ```` |
| Quote | `<blockquote>…</blockquote>` | `> line` | — |
| Expandable quote | `<blockquote expandable>…</blockquote>` | `**>text\|\|` | — |
| Link | `<a href="https://…">text</a>` | `[text](https://…)` | `[text](https://…)` |

Limits: 4,096 characters text, 1,024 characters caption, 100 entities, nesting
depth 16, links `http`/`https` only. HTML is allow-listed (no `script`, `style`,
event attributes or unknown tags). MarkdownV2 reserved characters
(`_ * [ ] ( ) ~ \` > # + - = | { } . !`) must be escaped with `\` outside
formatting constructs.

Client behavior: spoilers reveal on click/Enter/Space; code blocks show a
language label and a 40px copy button (clipboard with fallback); expandable
quotes render as `<details><summary>`; links open in a new tab with
`rel="noopener noreferrer nofollow"`.

## Media ingestion and security

* Bots pass media in one of three ways:
  1. **`multipart/form-data` upload** (Stage 21): the file is placed in the
     method's media field (`photo`, `video`, `audio`, `voice`, `animation`,
     `document`). `sendMediaGroup` uploads files under arbitrary field names
     and references them from the `media` JSON array as
     `{"type":"photo","media":"attach://<field_name>"}`. Standard Bot API
     libraries such as grammY and python-telegram-bot work unchanged. Plain
     `application/x-www-form-urlencoded` bodies are also accepted.
  2. an `http(s)://` URL, or
  3. a `data:<mime>;base64,...` URL.
  Multipart uploads are parsed after token authentication, capped per file
  (20 MB hard limit; each method's media cap still applies) and held in memory
  under a short-lived, bot-bound token that the native handler consumes once;
  the client-supplied filename is never used as a filesystem path. Final files
  are written to `/uploads/bot-<timestamp>-<random>.<ext>` with names generated
  entirely server-side. Remote URLs are fetched through the SSRF-safe fetcher
  (DNS-pinned, private and loopback destinations refused, redirects
  re-validated). Uploaded bytes are sniffed by magic bytes (not by declared
  MIME/extension or the multipart Content-Type) and must match the method's
  allowed family. Files are re-hosted under `/uploads/` (or durable R2 storage
  when configured); external URLs are never hotlinked or stored in messages.
  Oversized multipart bodies return HTTP 413; unsupported magic bytes return
  HTTP 400.
* Captions accept the same formatting modes and are limited to 1,024 chars.
* File download requires the owning bot's token; files registered by another
  bot return 404.

## Inline mode

1. The client detects `@bot_username <query>` in the composer when the bot is in
   the current chat and calls `POST /api/inline-query`.
2. The server validates room access and bot membership, stores a short-lived
   query (pending for 15 seconds, answered results kept for 5 minutes) and
   enqueues an `inline_query` update for the bot (queue + webhook).
3. The bot calls `answerInlineQuery` (native or facade). Only `article` results
   with `input_message_content` are accepted. Results are rendered in the
   Liquid-Glass `#inline-pop` popup with keyboard navigation.
4. Choosing a result (`POST /api/inline-query/:id/choose`) re-checks owner, room
   access and bot membership, then sends the selected text (with parsed
   entities and optional inline keyboard) as a bot message in the chat.

Only the user who issued the query can read or choose it. Expired queries return
an error/expired status. Result thumbnails must be HTTPS/HTTP public URLs.

## Webhooks

* `setWebhook` / `PATCH /api/bots/:username` with `webhookUrl` accept only
  `https://` public URLs (private/loopback addresses rejected).
* `secret_token` is optional, 1–256 chars from `[A-Za-z0-9_-]`, and is sent on
  every delivery as `X-Telegram-Bot-Api-Secret-Token`.
* Every delivery also carries `X-Vortex-Signature: sha256=<HMAC>` using the
  bot's per-webhook signing secret (`webhookSecret`) and
  `X-Vortex-Event: <update type>`.
* Delivery failures fall back to the update queue; `getUpdates` remains
  available for polling bots (updates are queued regardless of webhook state).
* Webhook delivery uses the SSRF-safe fetcher (HTTPS, DNS-pinned, no private
  destinations).

## Rate limits and size caps

| Scope | Limit |
| --- | --- |
| Facade global | 30 requests/second per bot (all methods) → HTTP 429 + `retry_after` |
| Facade sends per chat | 1 message/second per bot per chat → HTTP 429 + `retry_after` |
| Native `sendMessage` / edit / delete / answerCallback | 120/minute per bot |
| Native media sends (photo/video/audio/voice/animation/document/album) | 60/minute per bot |
| Native poll/location/contact/pin/forward/copy | 60/minute per bot |
| Native `getUpdates` | 120/minute per bot |
| Native `getFile` | 120/minute per bot; file download 600/minute per bot |
| `answerInlineQuery` | 120/minute per bot |
| Client inline query create | 30/10 seconds per user; poll 600/minute; choose 60/minute |
| Media size | photo 5 MB; video/animation/document 20 MB; audio/voice 10 MB; album photo 8 MB, video 16 MB, 2–10 items |
| Text / caption | 4,096 / 1,024 characters; max 100 entities |
| Inline results | max 50 article results per answer |

Native routes keep the existing per-minute budgets for backwards
compatibility; the Telegram-compatible facade enforces the stricter
30/s global and 1/s per-chat limits.

## Not supported (honest list)

* Long polling via `getUpdates?timeout=...` (returns immediately; webhooks are
  supported).
* Reusing a previously uploaded Telegram/VortexGram `file_id` as the input
  media source of a send method (a `file_id` returned by `sendPhoto`/`getFile`
  cannot be passed back as `photo`/`document`); send bytes via
  `multipart/form-data` (including `attach://` in `sendMediaGroup`), an
  `http(s)://` URL, or a `data:` URL.
* Inline result types other than `article` (`photo`, `gif`, `mpeg4`, `video`,
  `audio`, `voice`, `document`, `location`, `venue`, `contact`, `game`, `sticker`,
  `Cached*`) and inline query pagination via `next_offset` (accepted/echoed but
  the client does not request additional pages).
* `sendSticker`, `sendVideoNote`, `sendDice`, `sendVenue`, `sendGame`,
  `sendInvoice`, payments, Telegram Passport, `getChat`, `getChatMember`,
  `banChatMember`, `restrictChatMember`, `getUserProfilePhotos`, `getStickerSet`,
  and other methods absent from the table above.
* Telegram channels/supergroups addressed by negative numeric chat ids; group
  attachments only via the existing VortexGram routes unless a bot has a
  positive user uid or room id.
* Multi-message albums in facade results (VortexGram stores one album message;
  `sendMediaGroup` returns a single-element array).
* Editing media captions (`editMessageCaption` / `editMessageMedia`); only text
  messages can be edited.
* Bot-side contact sharing with phone numbers restricted by user privacy: the
  stored message keeps the bot-provided contact fields, while profile cards for
  real users still respect VortexGram's privacy projection.
