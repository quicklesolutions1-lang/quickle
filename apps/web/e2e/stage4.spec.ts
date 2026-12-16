import { expect, test, type Page } from "@playwright/test";

/**
 * Stage 4 (Campaigns) in test mode: texts are simulated, and the real
 * background sender runs. The workspace's time zone is set so that it is
 * midday there, inside the send schedule, whenever the test runs.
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

test("set up: a number, midday time zone, an open schedule and a tagged audience", async ({ page }) => {
  await call(page, "POST", "/api/numbers", { number: "(202) 555-0100" }); // may already exist
  const ws = (await call(page, "GET", "/api/workspace")).body;
  const offset = 12 - new Date().getUTCHours(); // hours ahead of UTC that make it noon
  const timeZone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
  expect((await call(page, "PATCH", "/api/workspace", { name: ws.name, timeZone })).status).toBe(200);
  const day = { enabled: true, start: "08:00", end: "21:00", dailyLimit: 1000 };
  const schedule = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, day]));
  expect((await call(page, "PUT", "/api/send-schedule", schedule)).status).toBe(200);

  const tag = (await call(page, "POST", "/api/tags", { name: "january" })).body;
  for (const [firstName, phone, consent] of [
    ["Olivia", "202-555-0911", true],
    ["Omar", "202-555-0912", true],
    ["Carl", "202-555-0913", false],
  ] as const) {
    const c = (await call(page, "POST", "/api/contacts", { firstName, lastName: "Stone", phone, tagIds: [tag.id] })).body;
    if (consent) await call(page, "POST", `/api/contacts/${c.id}/consent`, { status: "opted_in", method: "web_form", evidence: "Website form signup" });
  }
});

test("a campaign shows who is skipped, then texts only consenting contacts", async ({ page }) => {
  await page.goto("/automations");
  await expect(page.getByRole("heading", { level: 1, name: "Campaigns" })).toBeVisible();
  await page.getByRole("link", { name: "New campaign" }).first().click();
  await page.getByLabel("Campaign name").fill("January check-in");
  await page.getByRole("button", { name: "Choose tags" }).click();
  await page.getByRole("button", { name: "january" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("eligible-count")).toHaveText("2");
  await expect(page.getByText("1 will be skipped")).toBeVisible();
  await expect(page.getByText("No consent yet")).toBeVisible();

  await page.getByLabel("Message").fill("Hi ");
  await page.getByRole("button", { name: "First name" }).click();
  await page.getByLabel("Message").press("End");
  await page.getByLabel("Message").pressSequentially(", happy new year!");
  await expect(page.getByLabel("Message")).toHaveValue("Hi {{first_name}}, happy new year!");
  await page.getByRole("button", { name: "Review and send" }).click();
  const dialog = page.getByRole("dialog", { name: "Ready to send?" });
  await expect(dialog.getByText("2 people will get this text")).toBeVisible();
  await dialog.getByRole("button", { name: "Start sending" }).click();

  await expect(page.getByRole("heading", { level: 1, name: /January check-in/ })).toBeVisible();
  await expect(page.getByText("Every eligible contact got this text.")).toBeVisible({ timeout: 20_000 });
  const results = page.getByRole("region", { name: "Results" });
  await expect(results.getByText("Delivered", { exact: true }).locator("..")).toContainText("2", { timeout: 15_000 });

  await page.getByRole("tab", { name: "Skipped" }).click();
  await expect(page.getByRole("link", { name: "Carl Stone" })).toBeVisible();
  await expect(page.getByText("No consent yet")).toBeVisible();

  // The text is in Olivia's conversation, with her name filled in.
  await page.goto("/inbox");
  await page.getByRole("button", { name: /Olivia Stone/ }).first().click();
  await expect(page.getByText("Hi Olivia, happy new year!")).toBeVisible();
});

test("the send schedule refuses quiet hours and saves changes", async ({ page }) => {
  await page.goto("/automations/schedule");
  await expect(page.getByRole("heading", { level: 1, name: "Send schedule" })).toBeVisible();
  await page.getByLabel("Monday start").fill("07:00");
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.getByText(/8:00 AM or later/)).toBeVisible();
  await page.getByLabel("Monday start").fill("09:30");
  await page.getByLabel("Sunday daily limit").fill("50");
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.getByText("Send schedule saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Monday start")).toHaveValue("09:30");
  await expect(page.getByLabel("Sunday daily limit")).toHaveValue("50");
});

test("a draft can be saved and deleted", async ({ page }) => {
  await page.goto("/automations/campaigns/new");
  await page.getByLabel("Campaign name").fill("Maybe later");
  await page.getByRole("button", { name: "Choose tags" }).click();
  await page.getByRole("button", { name: "january" }).click();
  await page.keyboard.press("Escape");
  await page.getByLabel("Message").fill("Hello");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Maybe later/ })).toBeVisible();
  await expect(page.getByText("Not sent yet")).toBeVisible();
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Campaigns" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Maybe later" })).toHaveCount(0);
});
