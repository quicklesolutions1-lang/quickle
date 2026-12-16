import { generateKeyPairSync, sign } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countSegments, detectKeyword, renderTemplate, unknownMergeFields } from "@quickle/shared";
import { webhookEvents, type Database } from "@quickle/db";
import { eq, sql } from "drizzle-orm";
import { OWNER, client, createUserWithWorkspace, freshDatabase, makeApp, signIn, signUpOwner, testEnv } from "./helpers.js";
import { fakeProvider, SendError, telnyxProvider } from "../src/sms/provider.js";

/* A real Ed25519 key pair stands in for Telnyx's signing key. */
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const rawPublic = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");

let db: Database;
let pool: { end(): Promise<void> };
let app: Awaited<ReturnType<typeof makeApp>>;
let api: ReturnType<typeof client>;
const fake = fakeProvider();

beforeAll(async () => {
  ({ db, pool } = await freshDatabase());
  // Sends go to the fake outbox; webhook signatures are checked for real.
  const real = telnyxProvider(testEnv({ TELNYX_PUBLIC_KEY: rawPublic }));
  const provider = Object.assign(fake, { verifyWebhook: real.verifyWebhook });
  app = await makeApp(db, {}, provider);
  api = client(app, await signUpOwner(app, OWNER));
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

let seq = 0;
function webhookBody(type: string, payload: Record<string, unknown>, eventId = `evt-${++seq}`) {
  return JSON.stringify({ data: { id: eventId, event_type: type, occurred_at: new Date().toISOString(), record_type: "event", payload }, meta: { attempt: 1 } });
}

async function deliver(body: string, opts: { timestamp?: number; badSignature?: boolean } = {}) {
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const sig = sign(null, Buffer.from(`${ts}|${opts.badSignature ? body + " " : body}`), privateKey).toString("base64");
  const res = await app.inject({
    method: "POST",
    url: "/api/webhooks/telnyx",
    payload: body,
    headers: { "content-type": "application/json", "telnyx-signature-ed25519": sig, "telnyx-timestamp": ts },
  });
  await app.messaging.runOnce();
  return res;
}

const OUR = "+12025550100";
const inbound = (from: string, text: string, id = `in-${++seq}`) => webhookBody("message.received", { id, direction: "inbound", text, from: { phone_number: from }, to: [{ phone_number: OUR }] });

describe("segment counting and keywords", () => {
  it("counts plain text in 160/153 character segments", () => {
    expect(countSegments("Hello").segments).toBe(1);
    expect(countSegments("a".repeat(160)).segments).toBe(1);
    expect(countSegments("a".repeat(161)).segments).toBe(2);
    expect(countSegments("a".repeat(306)).segments).toBe(2);
    expect(countSegments("a".repeat(307)).segments).toBe(3);
    expect(countSegments("{}").units).toBe(4);
  });

  it("emoji and curly quotes switch to 70/67 character segments", () => {
    const s = countSegments("Hi 😀");
    expect(s.encoding).toBe("ucs2");
    expect(s.unicodeChars).toContain("😀");
    expect(countSegments("’".repeat(70)).segments).toBe(1);
    expect(countSegments("’".repeat(71)).segments).toBe(2);
  });

  it("recognizes STOP, START and HELP only as the whole message", () => {
    expect(detectKeyword(" stop ")).toBe("stop");
    expect(detectKeyword("Unsubscribe.")).toBe("stop");
    expect(detectKeyword("STOP ALL")).toBe("stop");
    expect(detectKeyword("start")).toBe("start");
    expect(detectKeyword("Help?")).toBe("help");
    expect(detectKeyword("Stop by tomorrow")).toBeNull();
    expect(detectKeyword("can you help me")).toBeNull();
  });

  it("fills merge fields and flags unknown ones", () => {
    expect(renderTemplate("Hi {{first_name}}, from {{ my_business }}", { firstName: "Ana", myBusiness: "Acme" })).toBe("Hi Ana, from Acme");
    expect(renderTemplate("Hi {{first_name}} there", {})).toBe("Hi there");
    expect(unknownMergeFields("Hi {{first_name}} {{nickname}}")).toEqual(["nickname"]);
  });
});

describe("Telnyx keys", () => {
  it("a badly pasted public key doesn't stop Quickle from starting; quoted keys still work", () => {
    const bad = telnyxProvider(testEnv({ TELNYX_PUBLIC_KEY: "not a key" }));
    expect(bad.webhookKeyValid).toBe(false);
    expect(bad.verifyWebhook("{}", "c2ln", "1")).toBe(false);
    const quoted = telnyxProvider(testEnv({ TELNYX_PUBLIC_KEY: ` "${rawPublic}" ` }));
    expect(quoted.webhookKeyValid).toBe(true);
  });
});

describe("numbers", () => {
  it("can't send before a number is added", async () => {
    const c = await api.post("/api/contacts", { firstName: "Early", phone: "202-555-0170" });
    const res = await api.send("POST", "/api/inbox/conversations", { contactId: c.id, body: "hello" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/Numbers page/);
  });

  it("adds numbers; the first is the default; duplicates are refused", async () => {
    await api.post("/api/numbers", { number: "(202) 555-0100", label: "Main" });
    await api.post("/api/numbers", { number: "202-555-0109" });
    const list = await api.get("/api/numbers");
    expect(list.map((n: { number: string; isDefault: boolean }) => [n.number, n.isDefault])).toEqual([
      [OUR, true],
      ["+12025550109", false],
    ]);
    expect((await api.send("POST", "/api/numbers", { number: "2025550100" })).statusCode).toBe(409);
    await api.patch(`/api/numbers/${list[1].id}`, { isDefault: true });
    expect((await api.get("/api/numbers"))[0].number).toBe("+12025550109");
    await api.patch(`/api/numbers/${list[0].id}`, { isDefault: true });
    expect((await api.del(`/api/numbers/${list[1].id}`)).ok).toBe(true);
  });
});

describe("sending", () => {
  let contactId = "";
  let conversationId = "";

  it("queues a text, sends it once and shows it delivered", async () => {
    const c = await api.post("/api/contacts", { firstName: "Rita", lastName: "Moreno", phone: "202-555-0171" });
    contactId = c.id;
    const before = fake.outbox.length;
    ({ conversationId } = await api.post("/api/inbox/conversations", { contactId, body: "Hi Rita, it's Vincent." }));
    let msgs = await api.get(`/api/inbox/conversations/${conversationId}/messages`);
    expect(msgs[0].status).toBe("queued");
    await app.messaging.runOnce();
    await app.messaging.runOnce();
    expect(fake.outbox.length).toBe(before + 1);
    expect(fake.outbox.at(-1)).toMatchObject({ from: OUR, to: "+12025550171", text: "Hi Rita, it's Vincent." });
    msgs = await api.get(`/api/inbox/conversations/${conversationId}/messages`);
    expect(msgs[0].status).toBe("delivered");
    const conv = await api.get(`/api/inbox/conversations/${conversationId}`);
    expect(conv.lastMessagePreview).toBe("Hi Rita, it's Vincent.");
    expect(conv.lastDirection).toBe("outbound");
  });

  it("retries a temporary failure and gives up on a permanent one", async () => {
    fake.failNext = new SendError("Telnyx is busy", "429", true);
    await api.post(`/api/inbox/conversations/${conversationId}/messages`, { body: "Retry me" });
    await app.messaging.runOnce();
    let msgs = await api.get(`/api/inbox/conversations/${conversationId}/messages`);
    expect(msgs.at(-1)).toMatchObject({ body: "Retry me", status: "queued", errorMessage: "Telnyx is busy" });

    fake.failNext = new SendError("Invalid destination number", "40013", false);
    await api.post(`/api/inbox/conversations/${conversationId}/messages`, { body: "Doomed" });
    await app.messaging.runOnce();
    msgs = await api.get(`/api/inbox/conversations/${conversationId}/messages`);
    expect(msgs.at(-1)).toMatchObject({ body: "Doomed", status: "failed", errorMessage: "Invalid destination number" });
  });
});

describe("webhooks", () => {
  it("refuses a bad signature, an old timestamp and non-events", async () => {
    expect((await deliver(inbound("+12025550172", "hi"), { badSignature: true })).statusCode).toBe(401);
    expect((await deliver(inbound("+12025550172", "hi"), { timestamp: Math.floor(Date.now() / 1000) - 600 })).statusCode).toBe(401);
    const noHeaders = await app.inject({ method: "POST", url: "/api/webhooks/telnyx", payload: inbound("+12025550172", "hi"), headers: { "content-type": "application/json" } });
    expect(noHeaders.statusCode).toBe(401);
    expect((await deliver(JSON.stringify({ hello: "world" }))).statusCode).toBe(400);
    expect((await api.get("/api/inbox/conversations")).conversations.some((c: { contactPhone: string }) => c.contactPhone === "+12025550172")).toBe(false);
  });

  it("an inbound text creates the contact and an unread conversation; repeats are ignored", async () => {
    const body = inbound("+12025550173", "Is this still available?", "in-dup-1");
    expect((await deliver(body)).statusCode).toBe(200);
    expect((await deliver(body)).statusCode).toBe(200); // same event again
    expect((await deliver(inbound("+12025550173", "Is this still available?", "in-dup-1"))).statusCode).toBe(200); // same message, new event id
    const list = (await api.get("/api/inbox/conversations?view=unread")).conversations;
    const conv = list.find((c: { contactPhone: string }) => c.contactPhone === "+12025550173");
    expect(conv).toMatchObject({ unreadCount: 1, lastDirection: "inbound", lastMessagePreview: "Is this still available?", consentStatus: "none" });
    const msgs = await api.get(`/api/inbox/conversations/${conv.id}/messages`);
    expect(msgs).toHaveLength(1);
    const contact = await api.get(`/api/contacts/${conv.contactId}`);
    expect(contact.source).toBe("Texted in");
    expect(conv.contactName).toBe("(202) 555-0173");
    expect((await api.get("/api/inbox/counts")).unreadConversations).toBeGreaterThanOrEqual(1);

    await api.patch(`/api/inbox/conversations/${conv.id}`, { read: true, starred: true });
    const after = await api.get(`/api/inbox/conversations/${conv.id}`);
    expect(after).toMatchObject({ unreadCount: 0, starred: true });
  });

  it("a text to a number Quickle doesn't have is kept but not filed anywhere", async () => {
    const body = webhookBody("message.received", { id: "in-stranger", text: "hi", from: { phone_number: "+12025550174" }, to: [{ phone_number: "+12025550199" }] }, "evt-stranger");
    expect((await deliver(body)).statusCode).toBe(200);
    const [row] = await db.select().from(webhookEvents).where(eq(webhookEvents.telnyxEventId, "evt-stranger"));
    expect(row!.processedAt).toBeNull();
    expect(row!.error).toMatch(/isn't a number in Quickle/);
  });

  it("delivery updates arrive in any order and never go backwards", async () => {
    const c = await api.post("/api/contacts", { firstName: "Order", phone: "202-555-0175" });
    const { conversationId } = await api.post("/api/inbox/conversations", { contactId: c.id, body: "status test" });
    await app.messaging.runOnce();
    const msg = (await api.get(`/api/inbox/conversations/${conversationId}/messages`))[0];
    // The fake provider marks it delivered; a late "sent" must not undo that.
    const [row] = (await db.execute<{ telnyx_message_id: string }>(sql`select telnyx_message_id from messages where id = ${msg.id}`)).rows;
    await deliver(webhookBody("message.sent", { id: row!.telnyx_message_id, to: [{ phone_number: "+12025550175", status: "sent" }] }));
    expect((await api.get(`/api/inbox/conversations/${conversationId}/messages`))[0].status).toBe("delivered");

    // A status for a message not saved yet waits and is retried later.
    await deliver(webhookBody("message.finalized", { id: "not-yet", to: [{ phone_number: "+12025550175", status: "delivered" }] }, "evt-early"));
    const [early] = await db.select().from(webhookEvents).where(eq(webhookEvents.telnyxEventId, "evt-early"));
    expect(early!.processedAt).toBeNull();
  });

  it("a carrier opt-out error puts the number on the do-not-text list", async () => {
    const c = await api.post("/api/contacts", { firstName: "Carrier", phone: "202-555-0176" });
    const { conversationId } = await api.post("/api/inbox/conversations", { contactId: c.id, body: "hello" });
    await app.messaging.runOnce();
    const msg = (await api.get(`/api/inbox/conversations/${conversationId}/messages`))[0];
    const [row] = (await db.execute<{ telnyx_message_id: string }>(sql`select telnyx_message_id from messages where id = ${msg.id}`)).rows;
    await db.execute(sql`update messages set status = 'sent' where id = ${msg.id}`);
    await deliver(
      webhookBody("message.finalized", { id: row!.telnyx_message_id, to: [{ phone_number: "+12025550176", status: "delivery_failed" }], errors: [{ code: "40300", title: "Blocked due to STOP message" }] }),
    );
    const after = (await api.get(`/api/inbox/conversations/${conversationId}/messages`))[0];
    expect(after.status).toBe("failed");
    expect(after.errorMessage).toMatch(/STOP/);
    const conv = await api.get(`/api/inbox/conversations/${conversationId}`);
    expect(conv.suppressed).toBe(true);
    expect((await api.send("POST", `/api/inbox/conversations/${conversationId}/messages`, { body: "again?" })).statusCode).toBe(409);
  });
});

describe("STOP, START and HELP", () => {
  const FROM = "+12025550177";
  let conv: { id: string; contactId: string };

  it("STOP opts the contact out, records it and sends one confirmation", async () => {
    await deliver(inbound(FROM, "Hello"));
    conv = (await api.get("/api/inbox/conversations")).conversations.find((c: { contactPhone: string }) => c.contactPhone === FROM);
    const sent = fake.outbox.length;
    await deliver(inbound(FROM, "STOP"));
    await app.messaging.runOnce();
    expect(fake.outbox.length).toBe(sent + 1);
    expect(fake.outbox.at(-1)!.text).toMatch(/unsubscribed/i);
    expect(fake.outbox.at(-1)!.text).toMatch(/Reply START/);

    const contact = await api.get(`/api/contacts/${conv.contactId}`);
    expect(contact.consentStatus).toBe("opted_out");
    const history = await api.get(`/api/contacts/${conv.contactId}/consent`);
    expect(history[0]).toMatchObject({ status: "opted_out", method: "stop_keyword" });
    expect(history[0].evidence).toMatch(/Texted "STOP"/);

    const res = await api.send("POST", `/api/inbox/conversations/${conv.id}/messages`, { body: "Are you sure?" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/opted out/);
    expect((await api.get(`/api/inbox/conversations/${conv.id}`)).suppressed).toBe(true);
  });

  it("HELP is answered even after STOP", async () => {
    const sent = fake.outbox.length;
    await deliver(inbound(FROM, "help"));
    await app.messaging.runOnce();
    expect(fake.outbox.length).toBe(sent + 1);
    expect(fake.outbox.at(-1)!.text).toMatch(/Reply STOP/);
  });

  it("START opts back in and texting works again", async () => {
    await deliver(inbound(FROM, "Start"));
    await app.messaging.runOnce();
    expect(fake.outbox.at(-1)!.text).toMatch(/subscribed again/);
    const contact = await api.get(`/api/contacts/${conv.contactId}`);
    expect(contact.consentStatus).toBe("opted_in");
    expect((await api.get(`/api/contacts/${conv.contactId}/consent`))[0]).toMatchObject({ status: "opted_in", method: "text_keyword" });
    expect((await api.send("POST", `/api/inbox/conversations/${conv.id}/messages`, { body: "Welcome back" })).statusCode).toBe(201);
  });

  it("a manual opt-out also blocks texting", async () => {
    await api.post(`/api/contacts/${conv.contactId}/consent`, { status: "opted_out", evidence: "Asked by phone" });
    expect((await api.send("POST", `/api/inbox/conversations/${conv.id}/messages`, { body: "x" })).statusCode).toBe(409);
  });

  it("custom keyword replies must still mention STOP", async () => {
    expect((await api.send("PUT", "/api/messaging/keyword-replies", { help: "Call us any time", stop: null, start: null })).statusCode).toBe(400);
    await api.put("/api/messaging/keyword-replies", { help: "Acme help line: 555-0100. Reply STOP to opt out.", stop: null, start: null });
    await deliver(inbound("+12025550178", "HELP"));
    await app.messaging.runOnce();
    expect(fake.outbox.at(-1)!.text).toBe("Acme help line: 555-0100. Reply STOP to opt out.");
  });
});

describe("inbox organization", () => {
  it("categories, archive, notes and search", async () => {
    const list = (await api.get("/api/inbox/conversations")).conversations;
    const conv = list[0];
    const cat = await api.post("/api/inbox/categories", { name: "Hot leads" });
    expect((await api.send("POST", "/api/inbox/categories", { name: "hot LEADS" })).statusCode).toBe(409);
    await api.patch(`/api/inbox/conversations/${conv.id}`, { categoryIds: [cat.id] });
    const inCat = (await api.get(`/api/inbox/conversations?categoryId=${cat.id}`)).conversations;
    expect(inCat.map((c: { id: string }) => c.id)).toEqual([conv.id]);
    expect(inCat[0].categories[0].name).toBe("Hot leads");
    expect((await api.get("/api/inbox/categories"))[0]).toMatchObject({ name: "Hot leads", count: 1 });
    expect((await api.get("/api/numbers"))[0].conversationCount).toBeGreaterThan(3);

    await api.patch(`/api/inbox/conversations/${conv.id}`, { archived: true });
    expect((await api.get("/api/inbox/conversations")).conversations.some((c: { id: string }) => c.id === conv.id)).toBe(false);
    expect((await api.get("/api/inbox/conversations?view=archived")).conversations[0].id).toBe(conv.id);

    await api.post(`/api/inbox/conversations/${conv.id}/notes`, { body: "Call after 5pm" });
    expect((await api.get(`/api/inbox/conversations/${conv.id}/notes`))[0].body).toBe("Call after 5pm");

    expect((await api.get("/api/inbox/conversations?search=Rita")).conversations[0].contactName).toBe("Rita Moreno");
    expect((await api.get("/api/inbox/conversations?search=0171")).conversations[0].contactName).toBe("Rita Moreno");
  });

  it("templates: create, rename, unique names, delete", async () => {
    const t = await api.post("/api/templates", { name: "Intro", body: "Hi {{first_name}}, this is {{my_business}}." });
    expect((await api.send("POST", "/api/templates", { name: "intro", body: "x" })).statusCode).toBe(409);
    await api.patch(`/api/templates/${t.id}`, { name: "Intro v2" });
    expect((await api.get("/api/templates"))[0].name).toBe("Intro v2");
    await api.del(`/api/templates/${t.id}`);
    expect(await api.get("/api/templates")).toEqual([]);
  });
});

describe("workspace separation for the inbox", () => {
  it("another workspace sees none of this and can't touch it", async () => {
    const B = { name: "Bee", email: "bee@example.com", password: "bee password 123" };
    await createUserWithWorkspace(app, db, B, "Workspace B");
    const apiB = client(app, (await signIn(app, B.email, B.password)).cookie);
    const aConv = (await api.get("/api/inbox/conversations?view=archived")).conversations[0];
    const aTemplate = await api.post("/api/templates", { name: "Alpha only", body: "secret alpha template" });
    const aNumber = (await api.get("/api/numbers"))[0];

    expect((await apiB.get("/api/inbox/conversations")).conversations).toEqual([]);
    expect(await apiB.get("/api/templates")).toEqual([]);
    expect(await apiB.get("/api/numbers")).toEqual([]);
    expect(await apiB.get("/api/inbox/categories")).toEqual([]);
    for (const [method, url, body] of [
      ["GET", `/api/inbox/conversations/${aConv.id}`],
      ["GET", `/api/inbox/conversations/${aConv.id}/messages`],
      ["POST", `/api/inbox/conversations/${aConv.id}/messages`, { body: "hijack" }],
      ["PATCH", `/api/inbox/conversations/${aConv.id}`, { starred: true }],
      ["POST", `/api/inbox/conversations/${aConv.id}/notes`, { body: "x" }],
      ["POST", "/api/inbox/conversations", { contactId: aConv.contactId, body: "x" }],
      ["PATCH", `/api/templates/${aTemplate.id}`, { name: "Hacked" }],
      ["DELETE", `/api/templates/${aTemplate.id}`],
      ["PATCH", `/api/numbers/${aNumber.id}`, { label: "Hacked" }],
      ["DELETE", `/api/numbers/${aNumber.id}`],
    ] as const) {
      const res = await apiB.send(method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBeGreaterThanOrEqual(400);
      expect(res.statusCode, `${method} ${url}`).toBeLessThan(500);
    }
    // B can't claim A's number either (numbers are unique across Quickle).
    expect((await apiB.send("POST", "/api/numbers", { number: OUR })).statusCode).toBe(409);
    expect((await api.get(`/api/inbox/conversations/${aConv.id}`)).starred).toBe(aConv.starred);
  });
});
