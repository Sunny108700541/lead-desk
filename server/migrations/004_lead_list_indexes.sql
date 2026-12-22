-- Speeds up GET /api/leads.
-- notes.lead_id: counting notes per lead (also used by the lead detail page).
-- leads.created_at: ORDER BY created_at DESC, and the daily digest / stats date ranges.
-- leads.team, owner_id: the member access filter.
CREATE INDEX IF NOT EXISTS idx_notes_lead_id ON notes (lead_id);
CREATE INDEX IF NOT EXISTS idx_leads_created_at ON leads (created_at);
CREATE INDEX IF NOT EXISTS idx_leads_team_owner ON leads (team, owner_id);
