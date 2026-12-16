-- Stage 5 (Workflows): workspace separation for the new tables.
-- Same rules as before: RLS on, an org_isolation policy, minimal grants.
-- Run steps are insert-only for the app (the execution history can't be edited).
--> statement-breakpoint
ALTER TABLE workflows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON workflows USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE workflow_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON workflow_versions USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE workflow_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON workflow_runs USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE workflow_run_steps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON workflow_run_steps USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON notifications USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON workflows TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON workflow_versions TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_runs TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON workflow_run_steps TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON notifications TO quickle_app;
