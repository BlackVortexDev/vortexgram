-- VORTEXGRAM - migration 0013_doc_messages (up)
-- Markdown documents (Docs editor) can be shared into chats as a "doc card"
-- message. The card carries a small JSONB snapshot (id/title/summary/owner);
-- the document body lives in the docs store and is fetched through /api/docs/:id.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS doc JSONB;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_kind_check;
ALTER TABLE messages ADD CONSTRAINT messages_kind_check CHECK (kind IN (
  'text','sticker','image','gif','video','audio','voice','file','poll','checklist','album','location','contact','system','doc'
));

ALTER TABLE scheduled DROP CONSTRAINT IF EXISTS scheduled_kind_check;
ALTER TABLE scheduled ADD CONSTRAINT scheduled_kind_check CHECK (kind IN (
  'text','sticker','image','gif','video','audio','voice','file','poll','checklist','album','location','contact','system','doc'
));
