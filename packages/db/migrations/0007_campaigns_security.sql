-- Stage 4 (Campaigns): workspace separation for the new tables.
-- Same rules as before: RLS on, an org_isolation policy, minimal grants.
--> statement-breakpoint
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON campaigns
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
ALTER TABLE campaign_recipients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON campaign_recipients
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON campaigns TO quickle_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON campaign_recipients TO quickle_app;
