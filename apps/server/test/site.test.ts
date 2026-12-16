import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Database } from "@quickle/db";
import { OWNER, client, freshDatabase, makeApp, signUpOwner } from "./helpers.js";
import { fakeProvider } from "../src/sms/provider.js";

let db: Database;
let pool: { end(): Promise<void> };
let app: Awaited<ReturnType<typeof makeApp>>;
let api: ReturnType<typeof client>;

beforeAll(async () => {
  ({ db, pool } = await freshDatabase());
  app = await makeApp(db, {}, fakeProvider());
  api = client(app, await signUpOwner(app, OWNER));
  const w = await api.get("/api/workspace");
  await api.send("PATCH", "/api/workspace", {
    name: w.name,
    timeZone: w.timeZone,
    businessLegalName: "Bencic Marketing LLC",
    businessEmail: "hello@example.com",
    businessPhone: "(202) 555-0177",
    businessAddress: "1 Main St\nHolmdel, NJ 07733",
    businessDescription: "We help roofers <get> more jobs.",
  });
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

const page = (url: string) => app.inject({ method: "GET", url });
const submit = (fields: Record<string, string>, ip = "203.0.113.9") =>
  app.inject({
    method: "POST",
    url: "/site/contact",
    payload: new URLSearchParams(fields).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "TestBrowser/1.0" },
    remoteAddress: ip,
  });

async function contactByPhone(phone: string) {
  const { rows } = await db.execute<{ id: string; first_name: string | null; last_name: string | null; consent_status: string; source: string | null; email: string | null }>(
    sql`select id, first_name, last_name, consent_status, source, email from contacts where phone = ${phone}`,
  );
  return rows[0];
}

describe("public website", () => {
  it("shows the business details, escaped, on every page", async () => {
    const home = await page("/site/");
    expect(home.statusCode).toBe(200);
    expect(home.headers["content-type"]).toContain("text/html");
    expect(home.body).toContain("Bencic Marketing LLC");
    expect(home.body).toContain("We help roofers &lt;get&gt; more jobs.");
    expect(home.body).not.toContain("<get>");
    expect(home.body).toContain("hello@example.com");
    expect(home.body).toContain("(202) 555-0177");
    const css = await page("/site/style.css");
    expect(css.headers["content-type"]).toContain("text/css");
  });

  it("has the privacy and SMS terms wording carriers check for", async () => {
    const privacy = (await page("/site/privacy")).body;
    expect(privacy).toContain("Information will not be sold or shared with third parties for promotional or marketing purposes.");
    expect(privacy).toContain("All the above categories exclude text messaging originator opt-in data and consent; this information will not be shared with any third parties.");
    const terms = (await page("/site/terms")).body;
    for (const text of ["Message frequency may vary", "Message and data rates may apply", "STOP", "HELP", "hello@example.com", "not liable"]) {
      expect(terms).toContain(text);
    }
  });

  it("has an optional, unticked SMS box on the form", async () => {
    const form = (await page("/site/contact")).body;
    const box = form.match(/<input type="checkbox" name="smsConsent"[^>]*>/)?.[0];
    expect(box).toBeDefined();
    expect(box).not.toContain("checked");
    expect(box).not.toContain("required");
    expect(form).toContain("Consent is not a condition of purchase.");
    expect(form).toContain('href="/terms"');
    expect(form).toContain('href="/privacy"');
  });

  it("saves a lead without texting consent when the box is left unticked", async () => {
    const res = await submit({ firstName: "Lena", lastName: "Lead", phone: "(202) 555-0131", email: "Lena@Example.com", message: "Need more roof jobs" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Thanks, we got it");
    expect(res.body).not.toContain("subscribed");
    const c = await contactByPhone("+12025550131");
    expect(c).toMatchObject({ first_name: "Lena", consent_status: "none", source: "Website form", email: "lena@example.com" });
    const notes = await db.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${c!.id}`);
    expect(notes.rows[0]?.body).toContain("Need more roof jobs");
    const msgs = await db.execute(sql`select 1 from messages where contact_id = ${c!.id}`);
    expect(msgs.rows).toHaveLength(0);
  });

  it("records consent with proof and texts a confirmation when the box is ticked", async () => {
    await api.post("/api/numbers", { number: "(202) 555-0100", label: "Main" });
    const res = await submit({ firstName: "Olga", phone: "202-555-0132", smsConsent: "yes" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("You're subscribed");
    const c = await contactByPhone("+12025550132");
    expect(c?.consent_status).toBe("opted_in");
    const { rows } = await db.execute<{ method: string; wording: string; evidence: string }>(
      sql`select method, wording, evidence from consent_records where contact_id = ${c!.id}`,
    );
    expect(rows[0]?.method).toBe("web_form");
    expect(rows[0]?.wording).toContain("Bencic Marketing LLC");
    expect(rows[0]?.evidence).toContain("203.0.113.9");
    expect(rows[0]?.evidence).toContain("TestBrowser/1.0");
    const msgs = await db.execute<{ body: string; source: string }>(sql`select body, source from messages where contact_id = ${c!.id}`);
    expect(msgs.rows[0]?.source).toBe("auto_reply");
    expect(msgs.rows[0]?.body).toContain("Reply HELP for help, STOP to opt out");
  });

  it("re-subscribes someone who opted out, and never overwrites saved details", async () => {
    const existing = await api.post("/api/contacts", { firstName: "Real", lastName: "Name", phone: "(202) 555-0133" });
    await api.post(`/api/contacts/${existing.id}/consent`, { status: "opted_out", method: "manual_opt_out", evidence: "Asked not to be texted" });
    await submit({ firstName: "Fake", lastName: "Other", email: "real@example.com", phone: "2025550133", smsConsent: "yes" });
    const c = await contactByPhone("+12025550133");
    expect(c).toMatchObject({ id: existing.id, first_name: "Real", last_name: "Name", email: "real@example.com", consent_status: "opted_in" });
    const sup = await db.execute(sql`select 1 from suppressions where phone = '+12025550133'`);
    expect(sup.rows).toHaveLength(0);
  });

  it("explains mistakes and keeps what was typed", async () => {
    const noContact = await submit({ firstName: "Ann" });
    expect(noContact.statusCode).toBe(400);
    expect(noContact.body).toContain("phone number or an email");
    expect(noContact.body).toContain('value="Ann"');
    const badPhone = await submit({ firstName: "Ann", phone: "12" });
    expect(badPhone.body).toContain("look right");
    const textsWithoutPhone = await submit({ firstName: "Ann", email: "ann@example.com", smsConsent: "yes" });
    expect(textsWithoutPhone.body).toContain("enter your mobile phone number");
    expect(textsWithoutPhone.body).toMatch(/name="smsConsent" value="yes" checked/);
    const injected = await submit({ firstName: '"><script>x</script>' });
    expect(injected.body).not.toContain("<script>x</script>");
  });

  it("quietly ignores bots that fill the hidden field", async () => {
    const res = await submit({ firstName: "Bot", phone: "2025550134", website: "spam.example" });
    expect(res.statusCode).toBe(200);
    expect(await contactByPhone("+12025550134")).toBeUndefined();
  });

  it("does not need a signed-in session or the app's origin", async () => {
    const res = await submit({ firstName: "Paul", email: "paul@example.com" });
    expect(res.statusCode).toBe(200);
  });
});
