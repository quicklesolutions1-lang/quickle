import { expect, test, type Page } from "@playwright/test";

/**
 * Stage 5 (Workflows) in test mode: texts are simulated and the real
 * background worker runs the workflow engine every couple of seconds.
 */
test.describe.configure({ mode: "serial" });

const EMAIL = "owner@example.com";
const PASSWORD = "my brand new password";
const ORIGIN = "http://localhost:5173";

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  if (page.url().endsWith("/setup")) {
    await page.getByLabel("Your name").fill("Vincent Test");
    await page.getByLabel("Business name").fill("Test Agency LLC");
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Confirm password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByLabel(/saved my recovery codes/).check();
    await page.getByRole("button", { name: "Continue to Quickle" }).click();
  } else if (page.url().endsWith("/login")) {
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
  }
  await page.waitForURL((u) => !/\/(login|setup)/.test(u.pathname));
}

async function call(page: Page, method: string, url: string, data?: unknown) {
  const res = await page.request.fetch(url, { method, data, headers: { origin: ORIGIN } });
  return { status: res.status(), body: res.headers()["content-type"]?.includes("json") ? await res.json() : null };
}

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

let tagId = "";

test("set up: a number, midday time zone, an open schedule and a tag", async ({ page }) => {
  await call(page, "POST", "/api/numbers", { number: "(202) 555-0100" }); // may already exist
  const ws = (await call(page, "GET", "/api/workspace")).body;
  const offset = 12 - new Date().getUTCHours();
  const timeZone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
  expect((await call(page, "PATCH", "/api/workspace", { name: ws.name, timeZone })).status).toBe(200);
  const day = { enabled: true, start: "08:00", end: "21:00", dailyLimit: 1000 };
  expect((await call(page, "PUT", "/api/send-schedule", Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, day])))).status).toBe(200);
  const tags = (await call(page, "GET", "/api/tags")).body as { id: string; name: string }[];
  tagId = tags.find((t) => t.name === "hot lead")?.id ?? (await call(page, "POST", "/api/tags", { name: "hot lead" })).body.id;
});

test("build a workflow on the canvas, turn it on, and watch a contact go through it", async ({ page }) => {
  await page.goto("/automations/workflows");
  await expect(page.getByRole("heading", { level: 1, name: "Workflows" })).toBeVisible();
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByLabel("Name").fill("Hot lead follow-up");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByLabel("Workflow name")).toHaveValue("Hot lead follow-up");

  // Nothing chosen yet, so it can't run.
  await expect(page.getByTestId("workflow-checks")).toContainText("Before it can run");

  // Trigger: when the "hot lead" tag is added.
  await page.getByRole("button", { name: "Edit the trigger" }).click();
  await page.getByLabel("Start this workflow when").selectOption({ label: "Tag added" });
  await page.getByTestId("step-settings").getByLabel("Tag").selectOption({ label: "hot lead" });

  // Step 1: a text.
  await page.getByRole("button", { name: "Add a step after Trigger" }).click();
  await page.getByRole("button", { name: "Send a text" }).click();
  await page.getByTestId("step-settings").getByLabel("Text").fill("Hi {{first_name}}, thanks for your interest!");

  // Step 2: notify me.
  await page.getByRole("button", { name: "Add a step after Send a text" }).click();
  await page.getByRole("button", { name: "Notify me" }).click();
  await page.getByTestId("step-settings").getByLabel("Notification").fill("Call {{first_name}} today");

  await expect(page.getByTestId("workflow-checks")).toContainText("Ready to run");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Workflow is on.")).toBeVisible();
  await expect(page.getByText("Version 1")).toBeVisible();

  // A consenting contact gets the tag: the workflow starts for them.
  const c = (await call(page, "POST", "/api/contacts", { firstName: "Hannah", lastName: "Lee", phone: "202-555-0931" })).body;
  await call(page, "POST", `/api/contacts/${c.id}/consent`, { status: "opted_in", method: "web_form", evidence: "Website form signup" });
  expect((await call(page, "POST", "/api/contacts/bulk", { selection: { ids: [c.id] }, action: { type: "add_tags", tagIds: [tagId] } })).status).toBe(200);

  await page.getByRole("tab", { name: /History/ }).click();
  await expect(async () => {
    await page.getByRole("tab", { name: "Finished" }).click();
    await expect(page.getByRole("button", { name: "Hannah Lee" })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });

  await page.getByRole("button", { name: "Hannah Lee" }).click();
  const steps = page.getByRole("list", { name: "Steps" });
  await expect(steps).toContainText("Send a text");
  await expect(steps).toContainText("Notify me");
  await page.keyboard.press("Escape");

  // The notification is under the bell.
  await page.getByTestId("notifications").first().click();
  await expect(page.getByText("Hot lead follow-up: Hannah Lee")).toBeVisible();
  await expect(page.getByText("Call Hannah today")).toBeVisible();
  await page.keyboard.press("Escape");

  // The text went out.
  const convs = (await call(page, "GET", "/api/inbox/conversations?view=all")).body;
  expect(JSON.stringify(convs)).toContain("thanks for your interest");
});

test("the list shows the workflow; pausing and versions work", async ({ page }) => {
  await page.goto("/automations/workflows");
  const row = page.getByRole("row", { name: /Hot lead follow-up/ });
  await expect(row).toContainText("Active");
  await row.getByRole("link", { name: "Hot lead follow-up" }).click();

  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText(/Paused: nobody new starts/)).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("Running again.")).toBeVisible();

  await page.getByRole("tab", { name: "Versions" }).click();
  await expect(page.getByRole("row", { name: /Version 1/ })).toContainText("Live");
});
