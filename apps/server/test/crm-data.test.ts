/** CSV import (including the 10,000-row requirement), duplicates and merge. */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@quickle/db";
import { OWNER, client, freshDatabase, makeApp, signUpOwner } from "./helpers.js";

let db: Database;
let pool: { end(): Promise<void> };
let app: Awaited<ReturnType<typeof makeApp>>;
let api: ReturnType<typeof client>;

beforeAll(async () => {
  ({ db, pool } = await freshDatabase());
  app = await makeApp(db);
  api = client(app, await signUpOwner(app, OWNER));
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

const search = (body: object = {}) => api.post("/api/contacts/search", body);

describe("CSV import", () => {
  let budget = "";
  let list = "";

  beforeAll(async () => {
    budget = (await api.post("/api/custom-fields", { label: "Budget", type: "number" })).id;
    list = (await api.post("/api/lists", { name: "Imported", kind: "static" })).id;
    await api.post("/api/contacts", { firstName: "Existing", phone: "2025550300", email: "old@example.com", city: "Austin" });
  });

  const csv = [
    "Name,Mobile,E-mail,Company,Monthly budget,Labels,Notes",
    "Ann Archer,(202) 555-0301,ann@example.com,Archer LLC,1200,\"vip, warm\",ignored",
    "Ben Brown,202.555.0302,BEN@EXAMPLE.COM,,abc,,",
    "Cy Chen,12,cy@example.com,,,,",
    "Dee Dunn,+1 202 555 0301,dee@example.com,,,,",
    "Existing Person,2025550300,,New Co,500,,",
    ",,,,,,",
    "Eli East,,not-an-email,,,,",
    "Flo Fox,,flo@example.com,Fox Inc,,cold,",
  ].join("\n");
  const mapping = ["fullName", "phone", "email", "businessName", `custom:BUDGET`, "tags", "skip"];
  const body = (extra: object = {}) => ({ csv, mapping: mapping.map((m) => (m === "custom:BUDGET" ? `custom:${budget}` : m)), ...extra });

  it("checks a file without saving anything (dry run)", async () => {
    const r = await api.post("/api/contacts/import", body({ dryRun: true }));
    expect(r.dryRun).toBe(true);
    expect(r.totalRows).toBe(7);
    expect(r.created).toBe(2);
    expect(r.failed).toBe(4);
    expect(r.skipped).toBe(1);
    expect((await search()).total).toBe(1);
  });

  it("reports each problem with its row and column", async () => {
    const r = await api.post("/api/contacts/import", body({ dryRun: true }));
    const byRow = Object.fromEntries(r.errors.map((e: any) => [e.row, e]));
    expect(byRow[3].column).toBe("Monthly budget");
    expect(byRow[3].message).toMatch(/number/);
    expect(byRow[4].column).toBe("Mobile");
    expect(byRow[4].message).toMatch(/valid phone/);
    expect(byRow[5].message).toMatch(/Same phone number as row 2/);
    expect(byRow[8].column).toBe("E-mail");
    expect(r.skippedRows[0].row).toBe(6);
  });

  it("imports the good rows, with tags, custom values, list and source", async () => {
    const vip = (await api.post("/api/tags", { name: "VIP" })).id;
    const r = await api.post("/api/contacts/import", body({ listId: list, source: "Trade show" }));
    expect(r.created).toBe(2);
    const ann = (await search({ filter: { search: "archer" } })).contacts[0];
    const detail = await api.get(`/api/contacts/${ann.id}`);
    expect(detail.firstName).toBe("Ann");
    expect(detail.lastName).toBe("Archer");
    expect(detail.phone).toBe("+12025550301");
    expect(detail.customFields[budget]).toBe(1200);
    expect(detail.tags.map((t: any) => t.name).sort()).toEqual(["VIP", "warm"]);
    expect(detail.tags.find((t: any) => t.name === "VIP").id).toBe(vip); // matched the existing tag, any case
    expect(detail.source).toBe("Trade show");
    expect(detail.lists.map((l: any) => l.id)).toEqual([list]);
    expect(detail.consentStatus).toBe("none"); // imported contacts never start as opted in
    const existing = (await search({ filter: { search: "existing" } })).contacts[0];
    expect(existing.businessName).toBeNull(); // skipped, not changed
    const timeline = await api.get(`/api/contacts/${ann.id}/timeline`);
    expect(timeline[0].action).toBe("contact.imported");
  });

  it("can update existing contacts instead of skipping, without wiping filled fields", async () => {
    const r = await api.post("/api/contacts/import", body({ onDuplicate: "update" }));
    expect(r.updated).toBe(3); // Ann and Flo (already imported) + Existing
    expect(r.created).toBe(0);
    const existing = await api.get(`/api/contacts/${(await search({ filter: { search: "2025550300" } })).contacts[0].id}`);
    expect(existing.businessName).toBe("New Co");
    expect(existing.firstName).toBe("Existing");
    expect(existing.city).toBe("Austin");
    expect(existing.customFields[budget]).toBe(500);
  });

  it("refuses a mapping that uses a field twice or has no identifying column", async () => {
    expect((await api.send("POST", "/api/contacts/import", { csv: "a,b\n1,2", mapping: ["phone", "phone"] })).statusCode).toBe(400);
    expect((await api.send("POST", "/api/contacts/import", { csv: "a,b\n1,2", mapping: ["city", "skip"] })).statusCode).toBe(400);
    expect((await api.send("POST", "/api/contacts/import", { csv: "a,b\n1,2", mapping: ["phone"] })).statusCode).toBe(400);
  });

  it("imports 10,000 rows with an error report in seconds", async () => {
    const lines = ["First,Last,Phone,Email,Budget"];
    for (let i = 0; i < 10_000; i++) {
      const bad = i % 500 === 0; // 20 rows with a broken phone number
      const n = String(i).padStart(4, "0");
      lines.push(`First${i},Last${i},${bad ? "123" : `+1 (312) 55${n.slice(0, 1)}-${n.slice(1)}${i % 10}`},user${i}@bulk.test,${i}`);
    }
    // Make phone numbers unique: 312-55X-XXXX built from i.
    const fixed = lines.map((l, idx) => (idx === 0 || (idx - 1) % 500 === 0 ? l : l.replace(/\+1 \(312\) [^,]+/, `+1312${String(5_000_000 + idx).slice(-7)}`)));
    const started = Date.now();
    const r = await api.post("/api/contacts/import", {
      csv: fixed.join("\n"),
      mapping: ["firstName", "lastName", "phone", "email", `custom:${budget}`],
    });
    const ms = Date.now() - started;
    expect(r.totalRows).toBe(10_000);
    expect(r.failed).toBe(20);
    expect(r.created).toBe(9_980);
    expect(r.errors).toHaveLength(20);
    expect(r.errors[0]).toMatchObject({ row: 2, column: "Phone" });
    expect(ms).toBeLessThan(30_000);
    const page = await search({ filter: { search: "bulk.test" }, pageSize: 50 });
    expect(page.total).toBe(9_980);
    // Export handles the full set too.
    const exp = await api.send("POST", "/api/contacts/export", { filter: { search: "bulk.test" } });
    expect(exp.headers["x-contact-count"]).toBe("9980");
  }, 60_000);
});

describe("duplicates and merge", () => {
  let a: any;
  let b: any;
  let c: any;

  beforeAll(async () => {
    a = await api.post("/api/contacts", { firstName: "Gia", lastName: "Grant", email: "gia@grant.co", city: "Denver" });
    b = await api.post("/api/contacts", { firstName: "Gia", lastName: "Grant", phone: "2025550400", email: "GIA@grant.co", businessName: "Grant Media" });
    c = await api.post("/api/contacts", { firstName: "Hal", lastName: "Hart", email: "hal@hart.co" });
    await api.post("/api/contacts", { firstName: "Hal", lastName: "Hart", email: "hal@other.co" });
  });

  it("finds contacts sharing an email or a full name", async () => {
    const groups = await api.get("/api/contacts/duplicates");
    const gia = groups.find((g: any) => g.reason === "email" && g.key === "gia@grant.co");
    expect(gia.contacts.map((x: any) => x.id).sort()).toEqual([a.id, b.id].sort());
    expect(groups.some((g: any) => g.reason === "name" && g.key.startsWith("hal hart"))).toBe(true);
  });

  it("'not duplicates' hides a group", async () => {
    const groups = await api.get("/api/contacts/duplicates");
    const hal = groups.find((g: any) => g.key.startsWith("hal hart"));
    await api.post("/api/contacts/duplicates/dismiss", { contactIds: hal.contacts.map((x: any) => x.id) });
    expect((await api.get("/api/contacts/duplicates")).some((g: any) => g.key.startsWith("hal hart"))).toBe(false);
    void c;
  });

  it("merges: keeps the chosen values and moves tags, notes, tasks, lists and consent", async () => {
    const tag = (await api.post("/api/tags", { name: "Merged tag" })).id;
    const list = (await api.post("/api/lists", { name: "Merge list", kind: "static" })).id;
    await api.post("/api/contacts/bulk", { selection: { ids: [b.id] }, action: { type: "add_tags", tagIds: [tag] } });
    await api.post("/api/contacts/bulk", { selection: { ids: [b.id] }, action: { type: "add_to_list", listId: list } });
    await api.post(`/api/contacts/${b.id}/notes`, { body: "Note on the duplicate" });
    await api.post("/api/tasks", { title: "Follow up", contactId: b.id });
    await api.post(`/api/contacts/${b.id}/consent`, { status: "opted_in", method: "verbal", evidence: "Phone call 1 Dec, recorded" });

    const merged = await api.post("/api/contacts/merge", { primaryId: a.id, otherIds: [b.id], fieldSources: { email: b.id } });
    expect(merged.id).toBe(a.id);
    expect(merged.phone).toBe("+12025550400"); // primary had none, so the duplicate's
    expect(merged.city).toBe("Denver"); // primary's
    expect(merged.businessName).toBe("Grant Media");
    expect(merged.tags.map((t: any) => t.name)).toContain("Merged tag");
    expect(merged.lists.map((l: any) => l.id)).toContain(list);
    expect(merged.consentStatus).toBe("opted_in");
    expect((await api.get(`/api/contacts/${a.id}/notes`))[0].body).toBe("Note on the duplicate");
    expect((await api.get(`/api/tasks?view=open&contactId=${a.id}`))).toHaveLength(1);
    const consent = await api.get(`/api/contacts/${a.id}/consent`);
    expect(consent[0].evidence).toContain("Phone call");
    expect((await api.send("GET", `/api/contacts/${b.id}`)).statusCode).toBe(404);
    expect((await api.get("/api/contacts/duplicates")).some((g: any) => g.key === "gia@grant.co")).toBe(false);
  });

  it("a merged contact stays opted out if any of them had opted out", async () => {
    const x = await api.post("/api/contacts", { firstName: "Ivy", lastName: "Ives", email: "ivy@ives.co" });
    const y = await api.post("/api/contacts", { firstName: "Ivy", lastName: "Ives", email: "ivy@ives.co" });
    await api.post(`/api/contacts/${x.id}/consent`, { status: "opted_in", method: "web_form", evidence: "Form entry 2 Dec" });
    await api.post(`/api/contacts/${y.id}/consent`, { status: "opted_out" });
    const merged = await api.post("/api/contacts/merge", { primaryId: x.id, otherIds: [y.id] });
    expect(merged.consentStatus).toBe("opted_out");
  });

  it("never merges automatically: the duplicates screen only suggests", async () => {
    const before = await db.execute(sql`select count(*)::int as n from contacts`);
    await api.get("/api/contacts/duplicates");
    const after = await db.execute(sql`select count(*)::int as n from contacts`);
    expect(after.rows[0]).toEqual(before.rows[0]);
  });
});
