-- VORTEXGRAM - migration 0016_bot_phase3 (down)
ALTER TABLE messages DROP COLUMN IF EXISTS contact;
ALTER TABLE messages DROP COLUMN IF EXISTS geo;
ALTER TABLE messages DROP COLUMN IF EXISTS entities;
