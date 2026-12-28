-- VORTEXGRAM - migration 0016_bot_phase3 (up)
-- Telegram-style bot formatting + structured message payloads (Stage 20 phase 3).
-- entities: allow-listed text styling ranges parsed from HTML / MarkdownV2 /
--   Markdown by server/bot-format.js, rendered DOM-only on the client.
-- geo / contact: persisted location and contact payloads. The runtime has
--   accepted these message kinds since migration 0012, but the snapshot
--   repository never wrote the JSON payloads, so they vanished after a reload.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS entities JSONB;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS geo JSONB;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS contact JSONB;
