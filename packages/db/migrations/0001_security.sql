-- Organization separation (row-level security).
--
-- Every business-data query runs inside withOrg(), which sets app.org_id and
-- switches to the restricted quickle_app role. For that role, PostgreSQL
-- itself hides rows that belong to any other organization and rejects writes
-- into them. quickle_app has no access at all to the login tables (auth_*,
-- recovery_codes), so business code can never read password hashes,
-- sessions or two-step secrets.
--
-- The table owner (the role that runs migrations and the login system)
-- is not subject to these policies; only quickle_app is.
--
-- Rule for every future migration: a table with an org_id column must
--   1. ENABLE row level security,
--   2. have an "org_isolation" policy using app_current_org(),
--   3. grant quickle_app only the commands it needs.
-- The automated test "every org_id table is protected" enforces this.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quickle_app') THEN
    CREATE ROLE quickle_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
GRANT quickle_app TO CURRENT_USER;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO quickle_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_current_org() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
--> statement-breakpoint

-- organizations: an organization can see and edit only itself.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON organizations
  USING (id = app_current_org())
  WITH CHECK (id = app_current_org());
--> statement-breakpoint
GRANT SELECT, UPDATE ON organizations TO quickle_app;
--> statement-breakpoint

-- organization_members
ALTER TABLE organization_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON organization_members
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
GRANT SELECT ON organization_members TO quickle_app;
--> statement-breakpoint

-- activity_logs: append-only for the app (no UPDATE or DELETE).
ALTER TABLE activity_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY org_isolation ON activity_logs
  USING (org_id = app_current_org())
  WITH CHECK (org_id = app_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON activity_logs TO quickle_app;
