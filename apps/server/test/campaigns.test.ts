import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_SEND_SCHEDULE, readSendSchedule, WEEKDAYS, type SendSchedule } from "@quickle/shared";
import { campaignRecipients, type Database } from "@quickle/db";
import { and, eq, sql } from "drizzle-orm";
import { OWNER, client, createUserWithWorkspace, freshDatabase, makeApp, signIn, signUpOwner } from "./helpers.js";
import { fakeProvider } from "../src/sms/provider.js";
import { runCampaigns, windowState } from "../src/sms/campaigns.js";

let db: Database;
let pool: { end(): Promise<void> };
let app: Awaited<ReturnType<typeof makeApp>>;
let api: ReturnType<typeof client>;
const fake = fakeProvider();

/* Monday 4 January 2027 (after "now", so campaigns launched now are due). New York time, UTC-5. */
const MON_NOON = new Date("2027-01-04T17:00:00Z");
/** Saturday 2 January 2027, 10 PM New York: outside every window used here. */
const SAT_NIGHT = new Date("2027-01-03T03:00:00Z");
const at = (base: Date, minutes: number) => new Date(base.getTime() + minutes * 60_000);

const allWeek = (start: string, end: string, dailyLimit: number): SendSchedule =>
  Object.fromEntries(WEEKDAYS.map((d) => [d, { enabled: true, start, end, dailyLimit }])) as SendSchedule;

beforeAll(async () => {
  ({ db, pool } = await freshDatabase());
  app = await makeApp(db, {}, fake);
  api = client(app, await signUpOwner(app, OWNER));
  await api.post("/api/numbers", { number: "(202) 555-0100", label: "Main" });
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

async function optIn(contactId: string) {
  await api.post(`/api/contacts/${contactId}/consent`, { status: "opted_in", method: "web_form", evidence: "Signed up on the website form" });
}

/** Everyone a test campaign can reach, plus people it must skip. */
async function audience(tagName: string, prefix: string) {
  const tag = await api.post("/api/tags", { name: tagName });
  const mk = (firstName: string, phone: string | null) => api.post("/api/contacts", { firstName, businessName: `${firstName} Roofing`, ...(phone ? { phone } : {}), tagIds: [tag.id] });
  const opted = await mk("Olivia", `${prefix}01`);
  const opted2 = await mk("Omar", `${prefix}02`);
  const cold = await mk("Carl", `${prefix}03`);
  const noPhone = await mk("Nina", null);
  const stopped = await mk("Sam", `${prefix}05`);
  await optIn(opted.id);
  await optIn(opted2.id);
  await optIn(stopped.id);
  await api.post(`/api/contacts/${stopped.id}/consent`, { status: "opted_out", method: "manual_opt_out", evidence: "Asked on the phone not to be texted" });
  return { tag, opted, opted2, cold, noPhone, stopped };
}

describe("send schedule", () => {
  it("defaults to weekdays 9 to 6 and refuses quiet hours", async () => {
    const s = await api.get("/api/send-schedule");
    expect(s.schedule).toEqual(DEFAULT_SEND_SCHEDULE);
    const bad = { ...DEFAULT_SEND_SCHEDULE, mon: { enabled: true, start: "07:00", end: "18:00", dailyLimit: 100 } };
    expect((await api.send("PUT", "/api/send-schedule", bad)).statusCode).toBe(400);
    const late = { ...DEFAULT_SEND_SCHEDULE, mon: { enabled: true, start: "09:00", end: "22:00", dailyLimit: 100 } };
    expect((await api.send("PUT", "/api/send-schedule", late)).statusCode).toBe(400);
    const backwards = { ...DEFAULT_SEND_SCHEDULE, mon: { enabled: true, start: "15:00", end: "10:00", dailyLimit: 100 } };
    expect((await api.send("PUT", "/api/send-schedule", backwards)).statusCode).toBe(400);
  });

  it("knows when the window is open and when it opens next", () => {
    const sched = readSendSchedule(DEFAULT_SEND_SCHEDULE);
    expect(windowState(sched, "America/New_York", MON_NOON).openNow).toBe(true);
    // Friday 7 PM New York: closed; weekend off, so Monday 9 AM is next.
    const friEvening = windowState(sched, "America/New_York", new Date("2027-01-09T00:00:00Z"));
    expect(friEvening.openNow).toBe(false);
    expect(friEvening.nextOpenAt?.toISOString()).toBe("2027-01-11T14:00:00.000Z");
  });
});

describe("campaigns", () => {
  it("previews who gets it and who is skipped, by reason", async () => {
    const { tag } = await audience("preview", "202-555-02");
    const p = await api.post("/api/campaigns/preview", { audience: { tagIds: [tag.id] } });
    expect(p).toEqual({ total: 5, eligible: 2, skipped: { no_phone: 1, opted_out: 1, no_consent: 1 } });
    expect((await api.send("POST", "/api/campaigns/preview", { audience: {} })).statusCode).toBe(400);
  });

  it("someone who texted first counts as eligible", async () => {
    const tag = await api.post("/api/tags", { name: "texted" });
    const c = await api.post("/api/contacts", { firstName: "Tess", phone: "202-555-0399", tagIds: [tag.id] });
    expect((await api.post("/api/campaigns/preview", { audience: { tagIds: [tag.id] } })).eligible).toBe(0);
    await db.execute(sql`update contacts set first_inbound_at = now() where id = ${c.id}`);
    expect((await api.post("/api/campaigns/preview", { audience: { tagIds: [tag.id] } })).eligible).toBe(1);
  });

  it("sends only to consenting contacts, with merge fields, inside the schedule", async () => {
    await api.put("/api/send-schedule", allWeek("09:00", "18:00", 1000));
    const people = await audience("launch", "202-555-04");
    const { id } = await api.post("/api/campaigns", {
      name: "December offer",
      body: "Hi {{first_name}}, {{my_business}} here. Free roof check for {{business_name}}?",
      audience: { tagIds: [people.tag.id] },
    });
    let c = await api.get(`/api/campaigns/${id}`);
    expect(c).toMatchObject({ status: "draft", audienceLabel: "Tag: launch", fromNumber: "+12025550100" });

    await api.post(`/api/campaigns/${id}/launch`, {});
    expect((await api.get(`/api/campaigns/${id}`)).status).toBe("scheduled");

    // Saturday 10 PM New York: outside the window, so it starts but sends nothing.
    expect(await runCampaigns(db, SAT_NIGHT)).toBe(0);
    c = await api.get(`/api/campaigns/${id}`);
    expect(c.status).toBe("sending");
    expect(c.stats).toMatchObject({ recipients: 5, skipped: 3, waiting: 2, sent: 0 });

    // Monday noon: both consenting contacts get it.
    const before = fake.outbox.length;
    expect(await runCampaigns(db, MON_NOON)).toBe(2);
    await app.messaging.runOnce();
    const sent = fake.outbox.slice(before).map((m) => [m.to, m.text]).sort();
    expect(sent).toEqual([
      ["+12025550401", "Hi Olivia, My workspace here. Free roof check for Olivia Roofing?"],
      ["+12025550402", "Hi Omar, My workspace here. Free roof check for Omar Roofing?"],
    ]);
    expect(sent.some(([to]) => to === "+12025550403" || to === "+12025550405")).toBe(false);

    await runCampaigns(db, at(MON_NOON, 1));
    c = await api.get(`/api/campaigns/${id}`);
    expect(c.status).toBe("completed");
    expect(c.stats).toMatchObject({ recipients: 5, skipped: 3, waiting: 0, sent: 2, delivered: 2, failed: 0 });

    const skipped = await api.get(`/api/campaigns/${id}/recipients?status=skipped`);
    expect(skipped.recipients.map((r: { name: string; detail: string }) => [r.name, r.detail]).sort()).toEqual([
      ["Carl", "no_consent"],
      ["Nina", "no_phone"],
      ["Sam", "opted_out"],
    ]);
    const delivered = await api.get(`/api/campaigns/${id}/recipients?status=delivered`);
    expect(delivered.total).toBe(2);
    // A finished campaign can't be edited or deleted.
    expect((await api.send("PATCH", `/api/campaigns/${id}`, { name: "x" })).statusCode).toBe(409);
    expect((await api.send("DELETE", `/api/campaigns/${id}`)).statusCode).toBe(409);
  });

  it("checks consent again right before sending", async () => {
    await api.put("/api/send-schedule", allWeek("09:00", "18:00", 1000));
    const people = await audience("recheck", "202-555-05");
    const { id } = await api.post("/api/campaigns", { name: "Recheck", body: "Hello {{first_name}}", audience: { tagIds: [people.tag.id] } });
    await api.post(`/api/campaigns/${id}/launch`, {});
    await runCampaigns(db, SAT_NIGHT); // starts, window closed
    // Omar replies STOP elsewhere before the window opens.
    await api.post(`/api/contacts/${people.opted2.id}/consent`, { status: "opted_out", method: "manual_opt_out", evidence: "Asked not to be texted" });
    const before = fake.outbox.length;
    await runCampaigns(db, at(MON_NOON, 10));
    await app.messaging.runOnce();
    expect(fake.outbox.slice(before).map((m) => m.to)).toEqual(["+12025550501"]);
    const c = await api.get(`/api/campaigns/${id}`);
    expect(c.stats).toMatchObject({ sent: 1, skipped: 4 });
  });

  it("spreads sends out and stops at the daily limit", async () => {
    // 3 a day over a 9-hour window: one per minute at most, three per day.
    await api.put("/api/send-schedule", allWeek("09:00", "18:00", 3));
    const tag = await api.post("/api/tags", { name: "pace" });
    for (let i = 0; i < 5; i++) {
      const c = await api.post("/api/contacts", { firstName: `P${i}`, phone: `202-555-06${10 + i}`, tagIds: [tag.id] });
      await optIn(c.id);
    }
    const { id } = await api.post("/api/campaigns", { name: "Pace", body: "Hi", audience: { tagIds: [tag.id] } });
    await api.post(`/api/campaigns/${id}/launch`, {});
    const tue = new Date("2027-01-05T15:00:00Z"); // Tuesday 10 AM New York
    expect(await runCampaigns(db, tue)).toBe(1);
    expect(await runCampaigns(db, at(tue, 0.5))).toBe(0); // same minute
    expect(await runCampaigns(db, at(tue, 2))).toBe(1);
    expect(await runCampaigns(db, at(tue, 4))).toBe(1);
    expect(await runCampaigns(db, at(tue, 6))).toBe(0); // daily limit reached
    const c = await api.get(`/api/campaigns/${id}`);
    expect(c.stats).toMatchObject({ sent: 3, waiting: 2 });
    // Wednesday: the rest go out.
    const wed = new Date("2027-01-06T15:00:00Z");
    expect(await runCampaigns(db, wed)).toBe(1);
    expect((await api.get(`/api/campaigns/${id}`)).status).toBe("sending");
    expect(await runCampaigns(db, at(wed, 2))).toBe(1);
    expect((await api.get(`/api/campaigns/${id}`)).status).toBe("completed");
  });

  it("can be scheduled, paused, resumed and cancelled", async () => {
    await api.put("/api/send-schedule", allWeek("09:00", "18:00", 1000));
    const people = await audience("control", "202-555-07");
    const { id } = await api.post("/api/campaigns", { name: "Later", body: "Hi", audience: { tagIds: [people.tag.id] } });
    expect((await api.send("POST", `/api/campaigns/${id}/launch`, { scheduledAt: "2020-01-01T00:00:00Z" })).statusCode).toBe(400);
    await api.post(`/api/campaigns/${id}/launch`, { scheduledAt: "2099-01-05T15:00:00Z" });
    expect(await runCampaigns(db, MON_NOON)).toBe(0); // not due yet
    expect((await api.get(`/api/campaigns/${id}`)).status).toBe("scheduled");
    await db.execute(sql`update campaigns set scheduled_at = ${SAT_NIGHT.toISOString()} where id = ${id}`);

    // Pause before anything goes out by pausing right after it starts.
    await runCampaigns(db, SAT_NIGHT);
    expect((await api.get(`/api/campaigns/${id}`)).status).toBe("sending");
    await api.post(`/api/campaigns/${id}/pause`, {});
    expect(await runCampaigns(db, at(MON_NOON, 20))).toBe(0);
    await api.post(`/api/campaigns/${id}/resume`, {});
    await api.post(`/api/campaigns/${id}/cancel`, {});
    expect(await runCampaigns(db, at(MON_NOON, 21))).toBe(0);
    const c = await api.get(`/api/campaigns/${id}`);
    expect(c.status).toBe("cancelled");
    expect(c.stats.waiting).toBe(0);
  });

  it("won't start when nobody can be texted, and refuses unknown fields", async () => {
    const tag = await api.post("/api/tags", { name: "cold only" });
    await api.post("/api/contacts", { firstName: "Cold", phone: "202-555-0801", tagIds: [tag.id] });
    const { id } = await api.post("/api/campaigns", { name: "Cold", body: "Hi", audience: { tagIds: [tag.id] } });
    const res = await api.send("POST", `/api/campaigns/${id}/launch`, {});
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/opt in or text you first/);
    expect((await api.send("POST", "/api/campaigns", { name: "Bad", body: "Hi {{nickname}}", audience: { tagIds: [tag.id] } })).statusCode).toBe(400);
    expect((await api.send("DELETE", `/api/campaigns/${id}`)).statusCode).toBe(200);
  });

  it("counts replies and opt-outs after the campaign text", async () => {
    await api.put("/api/send-schedule", allWeek("09:00", "18:00", 1000));
    const people = await audience("results", "202-555-09");
    const { id } = await api.post("/api/campaigns", { name: "Results", body: "Hi", audience: { tagIds: [people.tag.id] } });
    await api.post(`/api/campaigns/${id}/launch`, {});
    await runCampaigns(db, at(MON_NOON, 30));
    await app.messaging.runOnce();
    // Pretend the texts went out an hour ago, then Olivia replies and Omar opts out.
    await db
      .update(campaignRecipients)
      .set({ queuedAt: new Date(Date.now() - 3600_000) })
      .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.status, "queued")));
    await api.post("/api/dev/inbound", { from: "202-555-0901", text: "Yes please, call me" });
    await api.post("/api/dev/inbound", { from: "202-555-0902", text: "STOP" });
    await app.messaging.runOnce();
    const c = await api.get(`/api/campaigns/${id}`);
    expect(c.stats).toMatchObject({ sent: 2, replied: 2, optedOut: 1 });
    expect((await api.get(`/api/campaigns/${id}/recipients?status=opted_out`)).recipients[0].name).toBe("Omar");
  });

  it("keeps workspaces apart", async () => {
    const other = { name: "Other", email: "other-campaigns@example.com", password: "another strong password" };
    await createUserWithWorkspace(app, db, other, "Other agency");
    const otherApi = client(app, (await signIn(app, other.email, other.password)).cookie);
    const mine = await api.get("/api/campaigns");
    expect(mine.length).toBeGreaterThan(0);
    expect(await otherApi.get("/api/campaigns")).toEqual([]);
    expect((await otherApi.send("GET", `/api/campaigns/${mine[0].id}`)).statusCode).toBe(404);
    expect((await otherApi.send("POST", `/api/campaigns/${mine[0].id}/cancel`, {})).statusCode).toBe(404);
  });
});

describe("HELP reply", () => {
  it("includes the business email or phone once it's set", async () => {
    let r = await api.get("/api/messaging/keyword-replies");
    expect(r.supportContact).toBeNull();
    const ws = await api.get("/api/workspace");
    await api.patch("/api/workspace", { name: ws.name, timeZone: ws.timeZone, businessEmail: "help@quicklemarketing.com" });
    r = await api.get("/api/messaging/keyword-replies");
    expect(r.supportContact).toBe("help@quicklemarketing.com");
    expect(r.defaults.help).toMatch(/For help, contact help@quicklemarketing\.com\. Msg & data rates may apply\. Reply STOP to opt out\./);
  });
});
