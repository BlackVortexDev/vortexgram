-- VORTEXGRAM - migration 0014_card_messages (up)
-- Bots can send structured "card" messages (text/image/callback/link/webapp
-- buttons, poll, short form). The card payload is plain, server-sanitized JSON;
-- no markup is trusted and the client renders it exclusively through DOM text
-- nodes. The mini-app iframe token is never stored in the card.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS card JSONB;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_kind_check;
ALTER TABLE messages ADD CONSTRAINT messages_kind_check CHECK (kind IN (
  'text','sticker','image','gif','video','audio','voice','file','poll','checklist','album','location','contact','system','doc','card'
));

ALTER TABLE scheduled DROP CONSTRAINT IF EXISTS scheduled_kind_check;
ALTER TABLE scheduled ADD CONSTRAINT scheduled_kind_check CHECK (kind IN (
  'text','sticker','image','gif','video','audio','voice','file','poll','checklist','album','location','contact','system','doc','card'
));
