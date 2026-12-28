-- VORTEXGRAM - migration 0015_bot_inline (down)
DROP INDEX IF EXISTS idx_messages_bot_msg_id;
ALTER TABLE messages DROP COLUMN IF EXISTS bot_msg_id;
ALTER TABLE messages DROP COLUMN IF EXISTS reply_markup;
