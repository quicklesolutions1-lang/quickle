-- Stage 2 (Contacts and CRM): workspace separation for every new table.
-- Same rules as 0001_security.sql: RLS on, an org_isolation policy, and only
-- the grants the app needs. consent_records is append-only for the app.
--> statement-breakpoint
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON contacts
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE contact_notes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON contact_notes
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE custom_field_definitions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON custom_field_definitions
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE custom_field_values ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON custom_field_values
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE tags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON tags
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE contact_tags ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON contact_tags
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE lists ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON lists
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE list_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON list_members
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE pipelines ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON pipelines
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE pipeline_stages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON pipeline_stages
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE contact_pipeline_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON contact_pipeline_entries
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON tasks
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE duplicate_dismissals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON duplicate_dismissals
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE consent_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON consent_records
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON contacts TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON contact_notes TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON custom_field_definitions TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON custom_field_values TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON tags TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON contact_tags TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON lists TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON list_members TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON pipelines TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON pipeline_stages TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON contact_pipeline_entries TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON tasks TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON duplicate_dismissals TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON consent_records TO quickle_app;
--> statement-breakpoint
-- Fast "contains" search over names, business, email and phone.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX contacts_search_trgm_idx ON contacts USING gin (
  (lower(coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(business_name, '') || ' ' || coalesce(email, '') || ' ' || coalesce(phone, ''))) gin_trgm_ops
);
