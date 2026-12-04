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

describe("contacts", () => {
  let id = "";

  it("creates a contact and cleans up the phone number", async () => {
    const c = await api.post("/api/contacts", { firstName: "Ada", lastName: "Lovelace", phone: "(202) 555-0199", email: " ADA@Example.com ", businessName: "Engines Inc" });
    id = c.id;
    expect(c.phone).toBe("+12025550199");
    expect(c.email).toBe("ada@example.com");
    expect(c.consentStatus).toBe("none");
  });

  it("rejects bad input with a plain message", async () => {
    const bad = await api.send("POST", "/api/contacts", { phone: "12" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/valid phone/);
    const empty = await api.send("POST", "/api/contacts", { firstName: "  " });
    expect(empty.statusCode).toBe(400);
  });

  it("refuses a second contact with the same phone number", async () => {
    const res = await api.send("POST", "/api/contacts", { firstName: "Copy", phone: "+1 202 555 0199" });
    expect(res.statusCode).toBe(409);
  });

  it("updates fields and records it on the timeline", async () => {
    const c = await api.patch(`/api/contacts/${id}`, { city: "London", lastName: "King" });
    expect(c.city).toBe("London");
    expect(c.lastName).toBe("King");
    const timeline = await api.get(`/api/contacts/${id}/timeline`);
    expect(timeline.map((t: { action: string }) => t.action)).toEqual(expect.arrayContaining(["contact.created", "contact.updated"]));
  });

  it("deletes into Recently deleted and restores", async () => {
    await api.del(`/api/contacts/${id}`);
    expect((await search()).total).toBe(0);
    expect((await search({ filter: { deleted: true } })).total).toBe(1);
    await api.post(`/api/contacts/${id}/restore`);
    expect((await search()).total).toBe(1);
  });

  it("notes", async () => {
    await api.post(`/api/contacts/${id}/notes`, { body: "Met at the conference." });
    const notes = await api.get(`/api/contacts/${id}/notes`);
    expect(notes[0].body).toBe("Met at the conference.");
    await api.patch(`/api/notes/${notes[0].id}`, { body: "Edited" });
    expect((await api.get(`/api/contacts/${id}/notes`))[0].body).toBe("Edited");
    await api.del(`/api/notes/${notes[0].id}`);
    expect(await api.get(`/api/contacts/${id}/notes`)).toHaveLength(0);
  });

  it("consent: opting in needs evidence, history is kept, opt-out wins", async () => {
    expect((await api.send("POST", `/api/contacts/${id}/consent`, { status: "opted_in", method: "web_form", evidence: "" })).statusCode).toBe(400);
    let c = await api.post(`/api/contacts/${id}/consent`, { status: "opted_in", method: "web_form", evidence: "Form on example.com/join, 3 Dec", wording: "Yes, text me" });
    expect(c.consentStatus).toBe("opted_in");
    c = await api.post(`/api/contacts/${id}/consent`, { status: "opted_out" });
    expect(c.consentStatus).toBe("opted_out");
    const history = await api.get(`/api/contacts/${id}/consent`);
    expect(history.map((h: { status: string }) => h.status)).toEqual(["opted_out", "opted_in"]);
    expect(history[1].evidence).toContain("example.com");
  });
});

describe("search, filters, sorting and pages", () => {
  let vip = "";
  let cold = "";
  let fieldId = "";

  beforeAll(async () => {
    vip = (await api.post("/api/tags", { name: "VIP" })).id;
    cold = (await api.post("/api/tags", { name: "Cold" })).id;
    fieldId = (await api.post("/api/custom-fields", { label: "Monthly budget", type: "number" })).id;
    const people = [
      { firstName: "Bob", lastName: "Baker", phone: "2025550101", businessName: "Bakery Co", source: "Referral", tagIds: [vip], customFields: { [fieldId]: 5000 } },
      { firstName: "Cara", lastName: "Cole", phone: "2025550102", email: "cara@cole.dev", tagIds: [vip, cold], customFields: { [fieldId]: 900 } },
      { firstName: "Dan", lastName: "Diaz", email: "dan@diaz.dev", source: "Referral", tagIds: [cold] },
      { businessName: "Zeta Plumbing", phone: "2025550104" },
    ];
    for (const p of people) await api.post("/api/contacts", p);
  });

  it("finds by name, business, email or partial phone", async () => {
    expect((await search({ filter: { search: "bak" } })).contacts.map((c: any) => c.firstName)).toEqual(["Bob"]);
    expect((await search({ filter: { search: "zeta" } })).total).toBe(1);
    expect((await search({ filter: { search: "cole.dev" } })).total).toBe(1);
    expect((await search({ filter: { search: "555-0102" } })).contacts[0].firstName).toBe("Cara");
    expect((await search({ filter: { search: "bob baker" } })).total).toBe(1);
    expect((await search({ filter: { search: "100%" } })).total).toBe(0);
  });

  it("filters by tags (all of), excluded tags, source, phone/email", async () => {
    expect((await search({ filter: { tagIds: [vip] } })).total).toBe(2);
    expect((await search({ filter: { tagIds: [vip, cold] } })).total).toBe(1);
    expect((await search({ filter: { tagIds: [vip], excludeTagIds: [cold] } })).contacts[0].firstName).toBe("Bob");
    expect((await search({ filter: { source: "referral" } })).total).toBe(2);
    expect((await search({ filter: { hasPhone: false } })).contacts.map((c: any) => c.firstName)).toEqual(["Dan"]);
    expect((await search({ filter: { hasEmail: true } })).total).toBe(3);
  });

  it("filters by custom field values", async () => {
    const res = await search({ filter: { customFields: [{ fieldId, op: "greater_than", value: "1000" }] } });
    expect(res.contacts.map((c: any) => c.firstName)).toEqual(["Bob"]);
    expect((await search({ filter: { customFields: [{ fieldId, op: "is_empty" }] } })).total).toBe(3);
  });

  it("sorts and pages", async () => {
    const byName = await search({ sort: "name" });
    expect(byName.contacts.map((c: any) => c.firstName ?? c.businessName).slice(0, 4)).toEqual(["Ada", "Bob", "Cara", "Dan"]);
    const p1 = await search({ sort: "created_asc", pageSize: 2, page: 1 });
    const p2 = await search({ sort: "created_asc", pageSize: 2, page: 2 });
    expect(p1.total).toBe(5);
    expect(p1.contacts).toHaveLength(2);
    expect(p2.contacts[0].id).not.toBe(p1.contacts[1].id);
  });

  it("static and smart lists", async () => {
    const stat = (await api.post("/api/lists", { name: "Hot leads", kind: "static" })).id;
    const all = await search({ filter: { search: "dan" } });
    await api.post("/api/contacts/bulk", { selection: { ids: [all.contacts[0].id] }, action: { type: "add_to_list", listId: stat } });
    expect((await search({ filter: { listId: stat } })).total).toBe(1);

    const smart = (await api.post("/api/lists", { name: "VIPs", kind: "smart", filter: { tagIds: [vip] } })).id;
    expect((await search({ filter: { listId: smart } })).total).toBe(2);
    // A new contact with the tag joins automatically.
    await api.post("/api/contacts", { firstName: "Eve", tagIds: [vip] });
    expect((await search({ filter: { listId: smart } })).total).toBe(3);
    const lists = await api.get("/api/lists");
    expect(lists.find((l: any) => l.id === smart).contactCount).toBe(3);

    expect((await api.send("POST", "/api/lists", { name: "Nested", kind: "smart", filter: { listId: smart } })).statusCode).toBe(400);
    expect((await api.send("POST", "/api/contacts/bulk", { selection: { ids: [all.contacts[0].id] }, action: { type: "add_to_list", listId: smart } })).statusCode).toBe(400);
    expect((await api.send("POST", "/api/lists", { name: "hot LEADS", kind: "static" })).statusCode).toBe(409);
  });
});

describe("custom fields", () => {
  it("checks values against the field type", async () => {
    const date = (await api.post("/api/custom-fields", { label: "Renewal date", type: "date" })).id;
    const plan = (await api.post("/api/custom-fields", { label: "Plan", type: "dropdown", options: ["Basic", "Pro"] })).id;
    const active = (await api.post("/api/custom-fields", { label: "Active client", type: "checkbox" })).id;
    expect((await api.send("POST", "/api/custom-fields", { label: "Empty", type: "dropdown", options: [] })).statusCode).toBe(400);

    const c = await api.post("/api/contacts", { firstName: "Fay", customFields: { [date]: "12/31/2026", [plan]: "pro", [active]: true } });
    expect(c.customFields[date]).toBe("2026-12-31");
    expect(c.customFields[plan]).toBe("Pro");
    expect(c.customFields[active]).toBe(true);

    expect((await api.send("PATCH", `/api/contacts/${c.id}`, { customFields: { [date]: "31/31/2026" } })).statusCode).toBe(400);
    expect((await api.send("PATCH", `/api/contacts/${c.id}`, { customFields: { [plan]: "Gold" } })).statusCode).toBe(400);
    const cleared = await api.patch(`/api/contacts/${c.id}`, { customFields: { [plan]: null } });
    expect(cleared.customFields[plan]).toBeUndefined();
  });
});

describe("bulk actions", () => {
  it("tags everyone matching a filter, then removes the tag", async () => {
    const tag = (await api.post("/api/tags", { name: "Q1 outreach" })).id;
    const res = await api.post("/api/contacts/bulk", { selection: { filter: { source: "Referral" } }, action: { type: "add_tags", tagIds: [tag] } });
    expect(res.affected).toBe(2);
    expect((await search({ filter: { tagIds: [tag] } })).total).toBe(2);
    await api.post("/api/contacts/bulk", { selection: { filter: { tagIds: [tag] } }, action: { type: "remove_tags", tagIds: [tag] } });
    expect((await search({ filter: { tagIds: [tag] } })).total).toBe(0);
    const tags = await api.get("/api/tags");
    expect(tags.find((t: any) => t.id === tag).contactCount).toBe(0);
  });

  it("records consent in bulk only with evidence", async () => {
    const sel = { filter: { source: "Referral" } };
    expect((await api.send("POST", "/api/contacts/bulk", { selection: sel, action: { type: "record_consent", method: "written", evidence: "" } })).statusCode).toBe(400);
    const res = await api.post("/api/contacts/bulk", { selection: sel, action: { type: "record_consent", method: "written", evidence: "Signed forms in Drive / Consent 2026" } });
    expect(res.affected).toBe(2);
    expect((await search({ filter: { consentStatus: "opted_in" } })).total).toBe(2);
  });

  it("assigns, deletes and restores in bulk", async () => {
    await api.post("/api/contacts/bulk", { selection: { filter: {} }, action: { type: "assign", toMe: true } });
    expect((await search({ filter: { assignedToMe: false } })).total).toBe(0);
    const before = (await search()).total;
    await api.post("/api/contacts/bulk", { selection: { filter: { search: "zeta" } }, action: { type: "delete" } });
    expect((await search()).total).toBe(before - 1);
    await api.post("/api/contacts/bulk", { selection: { filter: { search: "zeta" } }, action: { type: "restore" } });
    expect((await search()).total).toBe(before);
  });
});

describe("pipelines", () => {
  let pipeline: any;
  let a = "";
  let b = "";

  it("creates a pipeline with default stages", async () => {
    const id = (await api.post("/api/pipelines", { name: "Sales" })).id;
    pipeline = (await api.get("/api/pipelines")).find((p: any) => p.id === id);
    expect(pipeline.stages.map((s: any) => s.name)).toEqual(["New lead", "Contacted", "Interested", "Proposal sent", "Won", "Lost"]);
  });

  it("adds contacts, moves cards and keeps counts", async () => {
    const people = (await search({ sort: "name" })).contacts;
    a = people[0].id;
    b = people[1].id;
    const [s0, s1] = pipeline.stages;
    const ea = (await api.post("/api/pipeline-entries", { contactId: a, stageId: s0.id })).id;
    const eb = (await api.post("/api/pipeline-entries", { contactId: b, stageId: s0.id })).id;
    // Drag b above a.
    await api.patch(`/api/pipeline-entries/${eb}`, { stageId: s0.id, beforeEntryId: ea });
    let board = await api.get(`/api/pipelines/${pipeline.id}/board`);
    expect(board.cards.filter((c: any) => c.stageId === s0.id).map((c: any) => c.entryId)).toEqual([eb, ea]);
    // Drag a to the next stage.
    await api.patch(`/api/pipeline-entries/${ea}`, { stageId: s1.id });
    board = await api.get(`/api/pipelines/${pipeline.id}/board`);
    expect(board.cards.find((c: any) => c.entryId === ea).stageId).toBe(s1.id);
    const counts = (await api.get("/api/pipelines")).find((p: any) => p.id === pipeline.id).stages;
    expect(counts[0].count).toBe(1);
    expect(counts[1].count).toBe(1);
    expect((await search({ filter: { stageId: s1.id } })).contacts[0].id).toBe(a);
    const timeline = await api.get(`/api/contacts/${a}/timeline`);
    expect(timeline[0].action).toBe("contact.stage_changed");
    expect(timeline[0].details.stage).toBe("Contacted");
  });

  it("deleting a stage with contacts requires moving them", async () => {
    const [, s1, s2] = pipeline.stages;
    expect((await api.send("DELETE", `/api/stages/${s1.id}`, {})).statusCode).toBe(400);
    await api.del(`/api/stages/${s1.id}`, { moveToStageId: s2.id });
    const after = (await api.get("/api/pipelines")).find((p: any) => p.id === pipeline.id);
    expect(after.stages).toHaveLength(5);
    expect(after.stages.find((s: any) => s.id === s2.id).count).toBe(1);
  });

  it("renames and reorders stages", async () => {
    const p = (await api.get("/api/pipelines")).find((x: any) => x.id === pipeline.id);
    const ids = p.stages.map((s: any) => s.id).reverse();
    await api.post(`/api/pipelines/${p.id}/stages/reorder`, { ids });
    await api.patch(`/api/stages/${ids[0]}`, { name: "Closed" });
    const q = (await api.get("/api/pipelines")).find((x: any) => x.id === pipeline.id);
    expect(q.stages[0].id).toBe(ids[0]);
    expect(q.stages[0].name).toBe("Closed");
  });
});

describe("tasks", () => {
  it("sorts tasks into open, overdue, due today and done", async () => {
    const contact = (await search()).contacts[0];
    const yesterday = new Date(Date.now() - 36 * 3600_000).toISOString();
    const later = new Date(Date.now() + 5 * 24 * 3600_000).toISOString();
    const t1 = (await api.post("/api/tasks", { title: "Call back", contactId: contact.id, dueAt: yesterday, priority: "high" })).id;
    await api.post("/api/tasks", { title: "Send proposal", dueAt: later });
    expect((await api.get("/api/tasks?view=overdue&timeZone=UTC")).map((t: any) => t.title)).toEqual(["Call back"]);
    expect((await api.get("/api/tasks?view=upcoming&timeZone=UTC")).map((t: any) => t.title)).toEqual(["Send proposal"]);
    expect(await api.get("/api/tasks?view=open")).toHaveLength(2);
    await api.patch(`/api/tasks/${t1}`, { status: "done" });
    const done = await api.get("/api/tasks?view=done");
    expect(done[0].title).toBe("Call back");
    expect(done[0].contactName).toBeTruthy();
    expect((await api.get(`/api/tasks?view=done&contactId=${contact.id}`))).toHaveLength(1);
    const timeline = await api.get(`/api/contacts/${contact.id}/timeline`);
    expect(timeline.map((x: any) => x.action)).toContain("contact.task_completed");
  });
});

describe("export", () => {
  it("exports matching contacts as CSV, protecting against spreadsheet formulas", async () => {
    await api.post("/api/contacts", { firstName: "=HYPERLINK(\"http://evil\")", phone: "2025550777" });
    const res = await api.send("POST", "/api/contacts/export", { filter: {} });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.body).toContain("First name,Last name");
    expect(res.body).toContain("'=HYPERLINK");
    expect(res.body).toContain("+12025550777");
    expect(res.body).toContain("Monthly budget");
  });
});
