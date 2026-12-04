/**
 * Stage 1 "done" condition: two workspaces can't see each other's data
 * through any screen or endpoint, and the database itself enforces it.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activityLogs, organizations, withOrg, type Database } from "@quickle/db";
import { audit } from "../src/lib/audit.js";
import { ORIGIN, createUserWithWorkspace, freshDatabase, get, makeApp, post, signIn, signUpOwner } from "./helpers.js";

/** Expect the database to refuse; the reason is on the underlying PostgreSQL error. */
async function expectDenied(promise: Promise<unknown>, reason: RegExp = /permission denied/) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e as { message?: string; cause?: { message?: string } },
  );
  expect(err, "expected the database to refuse").not.toBeNull();
  expect(`${err?.cause?.message ?? ""} ${err?.message ?? ""}`).toMatch(reason);
}

let db: Database;
let pool: { end(): Promise<void> };
let app: Awaited<ReturnType<typeof makeApp>>;

const A = { name: "Alice Agency", email: "alice@example.com", password: "alice long password" };
const B = { name: "Bob Business", email: "bob@example.com", password: "bob long password!" };
let orgA = "";
let orgB = "";
let cookieA = "";
let cookieB = "";

beforeAll(async () => {
  ({ db, pool } = await freshDatabase());
  app = await makeApp(db);
  await signUpOwner(app, A);
  cookieA = (await signIn(app, A.email, A.password)).cookie;
  orgA = (await get(app, "/api/me", cookieA)).json().workspace.id;
  await app.inject({
    method: "PATCH",
    url: "/api/workspace",
    payload: { name: "Workspace A", timeZone: "America/Chicago", businessLegalName: "Alpha Secret LLC" },
    headers: { cookie: cookieA, origin: ORIGIN, "content-type": "application/json" },
  });

  ({ orgId: orgB } = await createUserWithWorkspace(app, db, B, "Workspace B"));
  cookieB = (await signIn(app, B.email, B.password)).cookie;
  await app.inject({
    method: "PATCH",
    url: "/api/workspace",
    payload: { name: "Workspace B", timeZone: "America/Denver", businessLegalName: "Bravo Secret Inc" },
    headers: { cookie: cookieB, origin: ORIGIN, "content-type": "application/json" },
  });
  await audit(db, { orgId: orgB, actorUserId: null, action: "test.bravo_only_event" });
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("through the API", () => {
  it("each user sees only their own workspace", async () => {
    expect((await get(app, "/api/workspace", cookieA)).json().id).toBe(orgA);
    expect((await get(app, "/api/workspace", cookieB)).json().id).toBe(orgB);
  });

  it("asking for another workspace's data by id is refused", async () => {
    for (const url of ["/api/me", "/api/workspace", "/api/activity"]) {
      expect((await get(app, url, cookieA, { "x-quickle-workspace": orgB })).statusCode, url).toBe(403);
      expect((await get(app, url, cookieB, { "x-quickle-workspace": orgA })).statusCode, url).toBe(403);
    }
    const res = await app.inject({
      method: "PATCH",
      url: "/api/workspace",
      payload: { name: "Taken over", timeZone: "UTC" },
      headers: { cookie: cookieA, origin: ORIGIN, "content-type": "application/json", "x-quickle-workspace": orgB },
    });
    expect(res.statusCode).toBe(403);
    expect((await get(app, "/api/workspace", cookieB)).json().name).toBe("Workspace B");
  });

  it("the activity log shows only the workspace's own events", async () => {
    const a = (await get(app, "/api/activity?limit=100", cookieA)).json().entries;
    expect(a.length).toBeGreaterThan(0);
    expect(a.map((e: { action: string }) => e.action)).not.toContain("test.bravo_only_event");
    const b = (await get(app, "/api/activity?limit=100", cookieB)).json().entries;
    expect(b.map((e: { action: string }) => e.action)).toContain("test.bravo_only_event");
  });

  it("every endpoint, checked one by one, never returns the other workspace's data", async () => {
    const publicRoutes = new Set(["/api/health", "/api/setup-status", "/api/auth/*", "/api/account/recover"]);
    const routes = app.routeList.filter((r) => r.url.startsWith("/api/") && r.method !== "HEAD");
    expect(routes.length).toBeGreaterThan(5);
    const markersOfB = [orgB, "Workspace B", "Bravo Secret Inc", B.email, "test.bravo_only_event"];
    const markersOfA = [orgA, "Workspace A", "Alpha Secret LLC", A.email];

    for (const route of routes) {
      if (publicRoutes.has(route.url)) continue;
      const anon = await app.inject({
        method: route.method as "GET",
        url: route.url,
        headers: { origin: ORIGIN, "content-type": "application/json" },
        payload: route.method === "GET" ? undefined : {},
      });
      expect(anon.statusCode, `${route.method} ${route.url} without login`).toBe(401);

      if (route.method !== "GET") continue;
      const asA = await get(app, route.url, cookieA);
      const asB = await get(app, route.url, cookieB);
      for (const m of markersOfB) expect(asA.body, `${route.url} as A leaks ${m}`).not.toContain(m);
      for (const m of markersOfA) expect(asB.body, `${route.url} as B leaks ${m}`).not.toContain(m);
    }
  });
});

describe("in the database itself (row-level security)", () => {
  it("a workspace-scoped query sees only that workspace's rows", async () => {
    const orgs = await withOrg(db, orgA, (tx) => tx.select().from(organizations));
    expect(orgs.map((o) => o.id)).toEqual([orgA]);
    const logs = await withOrg(db, orgA, (tx) => tx.select().from(activityLogs));
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.every((l) => l.orgId === orgA)).toBe(true);
  });

  it("even a query that asks for the other workspace by id gets nothing", async () => {
    const rows = await withOrg(db, orgA, (tx) => tx.execute(sql`select * from organizations where id = ${orgB}`));
    expect(rows.rows).toHaveLength(0);
    const updated = await withOrg(db, orgA, (tx) =>
      tx.execute(sql`update organizations set name = 'pwned' where id = ${orgB} returning id`),
    );
    expect(updated.rows).toHaveLength(0);
  });

  it("writing a record into another workspace is rejected", async () => {
    await expect(
      withOrg(db, orgA, (tx) => tx.insert(activityLogs).values({ orgId: orgB, action: "test.cross_write" })),
    ).rejects.toThrow();
  });

  it("the app role can't read login secrets at all", async () => {
    for (const table of ["auth_users", "auth_accounts", "auth_sessions", "auth_two_factors", "auth_verifications", "recovery_codes"]) {
      await expectDenied(withOrg(db, orgA, (tx) => tx.execute(sql.raw(`select 1 from ${table} limit 1`))));
    }
  });

  it("the app role can't change or delete the audit log", async () => {
    await expectDenied(withOrg(db, orgA, (tx) => tx.execute(sql`delete from activity_logs`)));
    await expectDenied(withOrg(db, orgA, (tx) => tx.execute(sql`update activity_logs set action = 'x'`)));
  });

  it("the app role can't turn row-level security off", async () => {
    await expectDenied(withOrg(db, orgA, (tx) => tx.execute(sql`alter table organizations disable row level security`)), /must be owner/);
  });

  it("every table with an org_id column is protected (guards future migrations)", async () => {
    const { rows } = await db.execute<{ table_name: string; rls: boolean; policies: number }>(sql`
      select c.relname as table_name,
             c.relrowsecurity as rls,
             (select count(*) from pg_policies p where p.tablename = c.relname and p.policyname = 'org_isolation')::int as policies
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
      where c.relkind = 'r'
        and (c.relname = 'organizations'
             or exists (select 1 from information_schema.columns col
                        where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'org_id'))
    `);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const r of rows) {
      expect(r.rls, `${r.table_name} has row-level security on`).toBe(true);
      expect(r.policies, `${r.table_name} has an org_isolation policy`).toBe(1);
    }
  });

  it("an invalid workspace id is refused before reaching the database", async () => {
    await expect(withOrg(db, "'; drop table organizations; --", async () => 1)).rejects.toThrow(/invalid organization id/);
  });
});
