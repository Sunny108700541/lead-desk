-- Makes POST /api/leads idempotent: one lead per form submission_id.
-- Existing duplicates (from double taps before this fix) would block the unique index.
-- Keep every lead. The earliest lead keeps the submission_id; later copies get a
-- suffix with their own id, so the original value is still readable.
UPDATE leads
SET submission_id = submission_id || ':dup:' || id
WHERE submission_id IS NOT NULL
  AND id > (SELECT MIN(first.id) FROM leads AS first WHERE first.submission_id = leads.submission_id);

-- NULLs are distinct in a SQLite unique index, so leads without a submission_id are unaffected.
CREATE UNIQUE INDEX idx_leads_submission_id ON leads (submission_id);
