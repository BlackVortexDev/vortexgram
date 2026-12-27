-- VORTEXGRAM - migration 0014_card_messages (down)
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_kind_check;
ALTER TABLE messages ADD CONSTRAINT messages_kind_check CHECK (kind IN (
  'text','sticker','image','gif','video','audio','voice','file','poll','checklist','album','location','contact','system','doc'
));

ALTER TABLE scheduled DROP CONSTRAINT IF EXISTS scheduled_kind_check;
ALTER TABLE scheduled ADD CONSTRAINT scheduled_kind_check CHECK (kind IN (
  'text','sticker','image','gif','video','audio','voice','file','poll','checklist','album','location','contact','system','doc'
));

ALTER TABLE messages DROP COLUMN IF EXISTS card;

-- Card form submissions and mini-app results live outside messages; nothing
-- else depends on this column.
