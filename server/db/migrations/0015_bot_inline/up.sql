-- VORTEXGRAM - migration 0015_bot_inline (up)
-- Bots can send text messages with a Telegram-style inline keyboard
-- (reply_markup = { inline_keyboard: [...] }) and later edit / delete them.
-- reply_markup is stored server-side only; callback_data is stripped in the
-- per-viewer projection (server.js publicInlineMarkup) and never leaves the
-- server. bot_msg_id is a short monotonic id bots can use to address a message
-- in edit/delete calls without knowing the internal UUID.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_markup JSONB;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS bot_msg_id BIGINT;

CREATE INDEX IF NOT EXISTS idx_messages_bot_msg_id
  ON messages (bot_msg_id) WHERE bot_msg_id IS NOT NULL;
