-- Repairs 003_notes_content.sql, which used `WHERE content IS NOT NULL` and so copied nothing.
-- Fill `content` from `body` only where it is still empty. Notes that already have
-- `content` (written by the current app, possibly edited) are left alone.
UPDATE notes SET content = body WHERE content IS NULL;
