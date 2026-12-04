-- Stage 3 (Inbox and two-way SMS): workspace separation for every new table.
-- Same rules as before: RLS on, an org_isolation policy, minimal grants.
-- message_events is append-only for the app. webhook_events has no org_id
-- and no grants: only the system role reads raw webhooks.
--> statement-breakpoint
ALTER TABLE phone_numbers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON phone_numbers
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON conversations
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE conversation_categories ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON conversation_categories
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE conversation_category_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON conversation_category_links
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE conversation_notes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON conversation_notes
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE message_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON message_templates
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON messages
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE suppressions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON suppressions
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE message_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON message_events
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON phone_numbers TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON conversations TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON conversation_categories TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON conversation_category_links TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON conversation_notes TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON message_templates TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON messages TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON suppressions TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON message_events TO quickle_app;
--> statement-breakpoint
REVOKE ALL ON webhook_events FROM quickle_app;
