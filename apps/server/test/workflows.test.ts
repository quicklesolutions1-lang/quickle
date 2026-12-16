import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { validateGraph, type WorkflowGraph } from "@quickle/shared";
import { withOrg, type Database } from "@quickle/db";
import { OWNER, client, createUserWithWorkspace, freshDatabase, makeApp, signIn, signUpOwner } from "./helpers.js";
import { fakeProvider } from "../src/sms/provider.js";
import { runWorkflows } from "../src/workflows/engine.js";
import { startWorkflows } from "../src/workflows/triggers.js";

let db: Database;
let pool: { end(): Promise<void> };
let app: Awaited<ReturnType<typeof makeApp>>;
let api: ReturnType<typeof client>;
let orgId: string;
const fake = fakeProvider();

/** Monday 4 January 2027, noon New York: inside the default send hours (weekdays 9 to 6). */
const MON_NOON = new Date("2027-01-04T17:00:00Z");
/** Saturday 2 January 2027, 10 PM New York: outside send hours. */
const SAT_NIGHT = new Date("2027-01-03T03:00:00Z");
const later = (base: Date, minutes: number) => new Date(base.getTime() + minutes * 60_000);

const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, config, position: { x: 0, y: 0 } });
const edge = (source: string, target: string, sourceHandle = "next") => ({ id: `${source}-${sourceHandle}-${target}`, source, sourceHandle, target });
/** Trigger, then each step in a line. */
function linear(trigger: Record<string, unknown>, ...steps: ReturnType<typeof node>[]): WorkflowGraph {
  const nodes = [node("t", "trigger", { trigger }), ...steps];
  return { nodes, edges: nodes.slice(1).map((n, i) => edge(nodes[i]!.id, n.id)) } as WorkflowGraph;
}

const created: string[] = [];
async function workflow(name: string, graph: WorkflowGraph, activate = true) {
  const { id } = await api.post("/api/workflows", { name });
  created.push(id);
  await api.put(`/api/workflows/${id}`, { name, graph });
  if (activate) await api.post(`/api/workflows/${id}/activate`);
  return id as string;
}
async function runsOf(id: string) {
  return (await api.get(`/api/workflows/${id}/runs`)).runs as { id: string; status: string; waitingFor: string | null; contactName: string; error: string | null; version: number }[];
}
async function stepsOf(runId: string) {
  return (await api.get(`/api/workflow-runs/${runId}`)).steps.map((s: { label: string; outcome: string; detail: string }) => `${s.label}: ${s.outcome}: ${s.detail}`);
}
async function optIn(contactId: string) {
  await api.post(`/api/contacts/${contactId}/consent`, { status: "opted_in", method: "web_form", evidence: "Signed up on the website form" });
}
async function tagsOf(contactId: string) {
  return (await api.get(`/api/contacts/${contactId}`)).tags.map((t: { name: string }) => t.name).sort();
}

beforeAll(async () => {
  ({ db, pool } = await freshDatabase());
  app = await makeApp(db, {}, fake);
  api = client(app, await signUpOwner(app, OWNER));
  orgId = (await api.get("/api/workspace")).id;
  await api.post("/api/numbers", { number: "(202) 555-0100", label: "Main" });
});

afterEach(async () => {
  // Leave nothing running into the next test.
  for (const id of created.splice(0)) {
    await api.send("POST", `/api/workflows/${id}/pause`);
    await api.send("POST", `/api/workflows/${id}/stop-runs`);
  }
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("checking a workflow", () => {
  it("lists what's missing before it can be turned on", async () => {
    const problems = (g: unknown) => validateGraph(g as WorkflowGraph).map((p) => p.message);
    expect(problems({ nodes: [node("t", "trigger", { trigger: null })], edges: [] })).toEqual(["Choose what starts this workflow.", "Add at least one step after the trigger."]);
    const loop = { nodes: [node("t", "trigger", { trigger: { kind: "contact_created" } }), node("a", "wait", { amount: 1, unit: "days" }), node("b", "wait", { amount: 1, unit: "days" })], edges: [edge("t", "a"), edge("a", "b"), edge("b", "a")] };
    expect(problems(loop)).toContain("The steps go round in a loop. Connect them so the workflow always moves forward.");
    const loose = { nodes: [node("t", "trigger", { trigger: { kind: "contact_created" } }), node("a", "end"), node("b", "notify", { message: "hi" })], edges: [edge("t", "a")] };
    expect(problems(loose)).toEqual(["Notify me isn't connected to the trigger."]);
    const badText = linear({ kind: "contact_created" }, node("s", "send_sms", { body: "Hi {{nickname}}" }));
    expect(problems(badText)).toEqual(["Send a text: Quickle doesn't know {{nickname}}."]);
    const noTag = linear({ kind: "contact_created" }, node("a", "add_tag", {}));
    expect(problems(noTag)).toEqual(["Add a tag: choose a tag."]);

    const id = await workflow("Unfinished", { nodes: [node("t", "trigger", { trigger: null })], edges: [] } as WorkflowGraph, false);
    const res = await api.send("POST", `/api/workflows/${id}/activate`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("Choose what starts this workflow.");
    expect((await api.get(`/api/workflows/${id}`)).status).toBe("draft");
  });

  it("catches steps that point at deleted tags", async () => {
    const tag = await api.post("/api/tags", { name: "temporary" });
    const id = await workflow("Uses a tag", linear({ kind: "contact_created" }, node("a", "add_tag", { tagId: tag.id })), false);
    expect((await api.get(`/api/workflows/${id}`)).problems).toEqual([]);
    await api.del(`/api/tags/${tag.id}`);
    expect((await api.get(`/api/workflows/${id}`)).problems.map((p: { message: string }) => p.message)).toEqual(["Add a tag: that tag was deleted."]);
  });
});

describe("running", () => {
  it("texts only consenting contacts, waits, branches and acts, step by step", async () => {
    const hot = await api.post("/api/tags", { name: "hot lead" });
    const followed = await api.post("/api/tags", { name: "followed up" });
    const graph = {
      nodes: [
        node("t", "trigger", { trigger: { kind: "tag_added", tagId: hot.id } }),
        node("s", "send_sms", { body: "Hi {{first_name}}, thanks for your interest!", phoneNumberId: null }),
        node("w", "wait", { amount: 2, unit: "days" }),
        node("if", "if_else", { match: "all", conditions: [{ type: "consent", status: "opted_in" }] }),
        node("yes", "add_tag", { tagId: followed.id }),
        node("task", "create_task", { title: "Call {{first_name}}", dueInDays: 1, priority: "high" }),
        node("no", "notify", { message: "{{first_name}} never opted in" }),
      ],
      edges: [edge("t", "s"), edge("s", "w"), edge("w", "if"), edge("if", "yes", "yes"), edge("yes", "task"), edge("if", "no", "no")],
    } as WorkflowGraph;
    const id = await workflow("Hot lead follow-up", graph);
    expect((await api.get(`/api/workflows/${id}`)).triggerLabel).toBe("Tag added: hot lead");

    const ada = await api.post("/api/contacts", { firstName: "Ada", phone: "202-555-0111" });
    const cole = await api.post("/api/contacts", { firstName: "Cole", phone: "202-555-0112" });
    await optIn(ada.id);
    await api.post("/api/contacts/bulk", { selection: { ids: [ada.id, cole.id] }, action: { type: "add_tags", tagIds: [hot.id] } });

    const before = fake.outbox.length;
    await runWorkflows(db, MON_NOON);
    await app.messaging.runOnce();
    expect(fake.outbox.slice(before).map((m) => [m.to, m.text])).toEqual([["+12025550111", "Hi Ada, thanks for your interest!"]]);
    let runs = await runsOf(id);
    expect(runs.map((r) => [r.contactName, r.status, r.waitingFor]).sort()).toEqual([
      ["Ada", "active", "delay"],
      ["Cole", "active", "delay"],
    ]);

    // A day later nothing has moved; after two days both carry on.
    await runWorkflows(db, later(MON_NOON, 24 * 60));
    expect((await runsOf(id)).every((r) => r.waitingFor === "delay")).toBe(true);
    await runWorkflows(db, later(MON_NOON, 2 * 24 * 60 + 1));
    runs = await runsOf(id);
    expect(runs.every((r) => r.status === "completed")).toBe(true);

    expect(await tagsOf(ada.id)).toEqual(["followed up", "hot lead"]);
    expect(await tagsOf(cole.id)).toEqual(["hot lead"]);
    const tasks = await api.get("/api/tasks?view=open");
    expect((tasks.tasks ?? tasks).some((t: { title: string; priority: string }) => t.title === "Call Ada" && t.priority === "high")).toBe(true);
    const notes = await api.get("/api/notifications");
    expect(notes.items[0]).toMatchObject({ title: "Hot lead follow-up: Cole", body: "Cole never opted in", readAt: null });
    expect(notes.unread).toBeGreaterThan(0);

    const ada0 = runs.find((r) => r.contactName === "Ada")!;
    expect(await stepsOf(ada0.id)).toEqual([
      "Trigger: done: Tag added",
      'Send a text: done: Sent: "Hi Ada, thanks for your interest!"',
      "Wait: waiting: Waiting 2 days",
      "Wait: done: Wait finished",
      "If / else: done: Yes (Consent is opted in)",
      'Add a tag: done: Added tag "followed up"',
      'Create a task: done: Created task "Call Ada"',
    ]);
    const cole0 = runs.find((r) => r.contactName === "Cole")!;
    expect((await stepsOf(cole0.id))[1]).toBe("Send a text: skipped: Not sent: the contact hasn't opted in or texted you first.");
  });

  it("waits for send hours before texting", async () => {
    const id = await workflow("Welcome", linear({ kind: "contact_created" }, node("s", "send_sms", { body: "Welcome!" })));
    const c = await api.post("/api/contacts", { firstName: "Night", phone: "202-555-0121" });
    await db.execute(sql`update contacts set first_inbound_at = now() where id = ${c.id}`);
    await runWorkflows(db, SAT_NIGHT);
    let [run] = await runsOf(id);
    expect(run).toMatchObject({ status: "active", waitingFor: "send_hours" });
    const before = fake.outbox.length;
    // Monday 9 AM New York is the next open time.
    await runWorkflows(db, new Date("2027-01-04T14:00:30Z"));
    await app.messaging.runOnce();
    [run] = await runsOf(id);
    expect(run!.status).toBe("completed");
    expect(fake.outbox.slice(before).map((m) => m.text)).toEqual(["Welcome!"]);
  });

  it("keeps waits across a restart", async () => {
    const tag = await api.post("/api/tags", { name: "after restart" });
    const id = await workflow("Long wait", linear({ kind: "contact_created" }, node("w", "wait", { amount: 3, unit: "days" }), node("a", "add_tag", { tagId: tag.id })));
    const c = await api.post("/api/contacts", { firstName: "Patient" });
    await runWorkflows(db, MON_NOON);
    // A brand-new server process (a deploy or a crash) picks the run up from the database.
    await app.close();
    app = await makeApp(db, {}, fake);
    api = client(app, await signIn(app, OWNER.email, OWNER.password).then((r) => r.cookie));
    await runWorkflows(db, later(MON_NOON, 3 * 24 * 60 - 5));
    expect(await tagsOf(c.id)).toEqual([]);
    await runWorkflows(db, later(MON_NOON, 3 * 24 * 60 + 1));
    expect(await tagsOf(c.id)).toEqual(["after restart"]);
    expect((await runsOf(id))[0]!.status).toBe("completed");
  });

  it("branches on a reply, or on no reply in time", async () => {
    const replied = await api.post("/api/tags", { name: "replied" });
    const silent = await api.post("/api/tags", { name: "silent" });
    const graph = {
      nodes: [
        node("t", "trigger", { trigger: { kind: "contact_created", includeImported: false } }),
        node("r", "wait_reply", { amount: 1, unit: "days" }),
        node("y", "add_tag", { tagId: replied.id }),
        node("n", "add_tag", { tagId: silent.id }),
      ],
      edges: [edge("t", "r"), edge("r", "y", "replied"), edge("r", "n", "no_reply")],
    } as WorkflowGraph;
    await workflow("Reply check", graph);
    const talker = await api.post("/api/contacts", { firstName: "Talker", phone: "202-555-0131" });
    const quiet = await api.post("/api/contacts", { firstName: "Quiet", phone: "202-555-0132" });
    await runWorkflows(db, new Date());
    await api.post("/api/dev/inbound", { from: "+12025550131", text: "Yes, interested" });
    await runWorkflows(db, new Date());
    expect(await tagsOf(talker.id)).toEqual(["replied"]);
    expect(await tagsOf(quiet.id)).toEqual([]);
    await runWorkflows(db, later(new Date(), 24 * 60 + 1));
    expect(await tagsOf(quiet.id)).toEqual(["silent"]);
  });

  it("starts on an incoming text, and the same event never starts it twice", async () => {
    const tag = await api.post("/api/tags", { name: "asked price" });
    const id = await workflow("Price question", linear({ kind: "message_received", contains: "price" }, node("a", "add_tag", { tagId: tag.id })));
    await api.post("/api/dev/inbound", { from: "+12025550141", text: "hello" });
    expect(await runsOf(id)).toHaveLength(0);
    await api.post("/api/dev/inbound", { from: "+12025550141", text: "What's the PRICE?" });
    const runs = await runsOf(id);
    expect(runs).toHaveLength(1);
    const contactId = (await db.execute<{ id: string }>(sql`select id from contacts where phone = '+12025550141'`)).rows[0]!.id;
    // The same event delivered again: no second run.
    await runWorkflows(db, new Date());
    const again = await withOrg(db, orgId, (tx) => startWorkflows(tx, orgId, { kind: "message_received", contactIds: [contactId], data: { text: "price" }, key: "msg:dup-1" }));
    const twice = await withOrg(db, orgId, (tx) => startWorkflows(tx, orgId, { kind: "message_received", contactIds: [contactId], data: { text: "price" }, key: "msg:dup-1" }));
    expect([again, twice]).toEqual([1, 0]);
    expect(await tagsOf(contactId)).toEqual(["asked price"]);
  });

  it("keeps a contact in a workflow only once at a time, and workflow changes don't start other workflows", async () => {
    const first = await api.post("/api/tags", { name: "first" });
    const second = await api.post("/api/tags", { name: "second" });
    const a = await workflow("Adds second", linear({ kind: "tag_added", tagId: first.id }, node("a", "add_tag", { tagId: second.id }), node("w", "wait", { amount: 1, unit: "days" })));
    const b = await workflow("Listens for second", linear({ kind: "tag_added", tagId: second.id }, node("e", "end")));
    const c = await api.post("/api/contacts", { firstName: "Once" });
    const tagIt = () => api.post("/api/contacts/bulk", { selection: { ids: [c.id] }, action: { type: "add_tags", tagIds: [first.id] } });
    await tagIt();
    await tagIt();
    await runWorkflows(db, MON_NOON);
    expect(await runsOf(a)).toHaveLength(1);
    expect(await tagsOf(c.id)).toEqual(["first", "second"]);
    expect(await runsOf(b)).toHaveLength(0);
  });

  it("finishes running contacts on their version; new ones get the new version", async () => {
    const v1tag = await api.post("/api/tags", { name: "v1" });
    const v2tag = await api.post("/api/tags", { name: "v2" });
    const graph = (tagId: string) => linear({ kind: "contact_created" }, node("w", "wait", { amount: 1, unit: "hours" }), node("a", "add_tag", { tagId }));
    const id = await workflow("Versioned", graph(v1tag.id));
    const early = await api.post("/api/contacts", { firstName: "Early" });
    await runWorkflows(db, MON_NOON);
    await api.put(`/api/workflows/${id}`, { name: "Versioned", graph: graph(v2tag.id) });
    expect((await api.get(`/api/workflows/${id}`)).hasDraftChanges).toBe(true);
    expect((await api.post(`/api/workflows/${id}/activate`)).version).toBe(2);
    const late = await api.post("/api/contacts", { firstName: "Late" });
    await runWorkflows(db, MON_NOON);
    await runWorkflows(db, later(MON_NOON, 61));
    expect(await tagsOf(early.id)).toEqual(["v1"]);
    expect(await tagsOf(late.id)).toEqual(["v2"]);
    const versions = await api.get(`/api/workflows/${id}/versions`);
    expect(versions.map((v: { version: number; current: boolean; runs: number }) => [v.version, v.current, v.runs])).toEqual([
      [2, true, 1],
      [1, false, 1],
    ]);
    // An old version can be brought back into the editor.
    await api.post(`/api/workflows/${id}/versions/${versions[1].id}/restore`);
    expect(JSON.stringify((await api.get(`/api/workflows/${id}`)).graph)).toContain(v1tag.id);
  });

  it("holds runs while paused and carries on when resumed", async () => {
    const tag = await api.post("/api/tags", { name: "after pause" });
    const id = await workflow("Pausable", linear({ kind: "contact_created" }, node("w", "wait", { amount: 1, unit: "hours" }), node("a", "add_tag", { tagId: tag.id })));
    const c = await api.post("/api/contacts", { firstName: "Paula" });
    await runWorkflows(db, MON_NOON);
    await api.post(`/api/workflows/${id}/pause`);
    // New contacts don't start while paused, and waiting ones don't move.
    const skipped = await api.post("/api/contacts", { firstName: "Skipped" });
    await runWorkflows(db, later(MON_NOON, 120));
    expect(await tagsOf(c.id)).toEqual([]);
    expect((await runsOf(id)).map((r) => r.contactName)).toEqual(["Paula"]);
    await api.post(`/api/workflows/${id}/resume`);
    await runWorkflows(db, later(MON_NOON, 121));
    expect(await tagsOf(c.id)).toEqual(["after pause"]);
    expect(await tagsOf(skipped.id)).toEqual([]);
  });

  it("updates fields and stages, and fails clearly when a step can't work", async () => {
    const field = await api.post("/api/custom-fields", { label: "Roof type", type: "text" });
    const pipe = await api.post("/api/pipelines", { name: "Sales", stages: ["New", "Quoted"] });
    const pipeline = (await api.get("/api/pipelines")).find((p: { id: string }) => p.id === (pipe.id ?? pipe.pipeline?.id)) ?? (await api.get("/api/pipelines"))[0];
    const quoted = pipeline.stages.find((s: { name: string }) => s.name === "Quoted");
    const id = await workflow(
      "Qualify",
      linear(
        { kind: "contact_created" },
        node("f1", "update_field", { field: "source", value: "Workflow" }),
        node("f2", "update_field", { field: `custom:${field.id}`, value: "Metal" }),
        node("m", "move_stage", { pipelineId: pipeline.id, stageId: quoted.id }),
        node("s", "send_sms", { body: "Hi" }),
      ),
    );
    const c = await api.post("/api/contacts", { firstName: "Field", phone: "202-555-0151" });
    await optIn(c.id);
    // The only number is turned off: the text can't go out, and the run says why.
    const numbers = await api.get("/api/numbers");
    await api.patch(`/api/numbers/${numbers[0].id}`, { status: "inactive" });
    await runWorkflows(db, MON_NOON);
    await api.patch(`/api/numbers/${numbers[0].id}`, { status: "active" });
    const detail = await api.get(`/api/contacts/${c.id}`);
    expect(detail.source).toBe("Workflow");
    expect(JSON.stringify(detail)).toContain("Metal");
    const [run] = await runsOf(id);
    expect(run).toMatchObject({ status: "failed" });
    expect(run!.error).toContain("Send a text: Add a phone number");
    const entries = await db.execute<{ stage_id: string }>(sql`select stage_id from contact_pipeline_entries where contact_id = ${c.id}`);
    expect(entries.rows[0]?.stage_id).toBe(quoted.id);
  });

  it("can put one contact through by hand, stop runs, and only delete when nothing is running", async () => {
    const id = await workflow("By hand", linear({ kind: "tag_added", tagId: (await api.post("/api/tags", { name: "never used" })).id }, node("w", "wait", { amount: 1, unit: "days" })));
    const c = await api.post("/api/contacts", { firstName: "Manual" });
    await api.post(`/api/workflows/${id}/enroll`, { contactId: c.id });
    expect((await api.send("POST", `/api/workflows/${id}/enroll`, { contactId: c.id })).statusCode).toBe(409);
    await runWorkflows(db, MON_NOON);
    expect((await api.send("DELETE", `/api/workflows/${id}`)).statusCode).toBe(409);
    await api.post(`/api/workflows/${id}/pause`);
    expect((await api.send("DELETE", `/api/workflows/${id}`)).json().error).toContain("still part-way through");
    expect((await api.post(`/api/workflows/${id}/stop-runs`)).stopped).toBe(1);
    expect((await runsOf(id))[0]).toMatchObject({ status: "cancelled", error: "Stopped by you." });
    await api.del(`/api/workflows/${id}`);
    created.splice(created.indexOf(id), 1);
  });

  it("keeps workspaces apart", async () => {
    const id = await workflow("Private", linear({ kind: "contact_created" }, node("e", "end")));
    await createUserWithWorkspace(app, db, { name: "Other", email: "other-wf@example.com", password: "another long password" }, "Other");
    const other = client(app, (await signIn(app, "other-wf@example.com", "another long password")).cookie);
    expect(await other.get("/api/workflows")).toEqual([]);
    expect((await other.send("GET", `/api/workflows/${id}`)).statusCode).toBe(404);
    expect((await other.get("/api/notifications")).items).toEqual([]);
    // Their new contact doesn't start our workflow.
    await other.post("/api/contacts", { firstName: "Theirs" });
    expect(await runsOf(id)).toHaveLength(0);
  });
});
