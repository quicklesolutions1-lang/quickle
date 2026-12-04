import { expect, test, type Page } from "@playwright/test";

/**
 * Stage 3 (Inbox and two-way SMS) in test mode: nothing is really sent, and
 * incoming texts are simulated from the Numbers page.
 */
test.describe.configure({ mode: "serial" });

const EMAIL = "owner@example.com";
const PASSWORD = "my brand new password";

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

async function simulate(page: Page, from: string, text: string) {
  await page.goto("/numbers");
  await page.getByLabel("From number").fill(from);
  await page.getByLabel("Text", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Simulate incoming text" }).click();
  await expect(page.getByText("Incoming text simulated").last()).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("the inbox asks for a number first; a number can be added", async ({ page }) => {
  await page.goto("/inbox");
  await expect(page.getByText("Add a phone number to start texting")).toBeVisible();
  await page.getByRole("link", { name: "Go to Numbers" }).click();
  await page.getByRole("button", { name: "Add number" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Phone number").fill("(202) 555-0100");
  await dialog.getByLabel("Label (optional)").fill("Main line");
  await dialog.getByRole("button", { name: "Add number" }).click();
  await expect(page.getByText("(202) 555-0100")).toBeVisible();
  await expect(page.getByText("Default", { exact: true })).toBeVisible();
  await expect(page.getByText("Test mode")).toBeVisible();
});

test("an incoming text shows as unread; replying sends and delivers", async ({ page }) => {
  await simulate(page, "202-555-0141", "Hi, do you build websites?");
  const nav = page.getByRole("navigation", { name: "Main" }).first();
  await expect(nav.getByLabel("1 unread")).toBeVisible();
  await nav.getByRole("link", { name: /Inbox/ }).click();
  await page.getByRole("button", { name: /\(202\) 555-0141/ }).click();
  await expect(page.getByText("Hi, do you build websites?")).toBeVisible();
  await expect(nav.getByLabel("1 unread")).toHaveCount(0);

  await page.getByLabel("Message").fill("Yes we do! When is a good time to talk?");
  await expect(page.getByText("1 segment")).toBeVisible();
  await page.getByLabel("Message").press("Enter");
  await expect(page.getByText("Yes we do! When is a good time to talk?")).toBeVisible();
  await expect(page.getByText("Delivered").last()).toBeVisible({ timeout: 10_000 });
});

test("templates fill in the contact's details", async ({ page }) => {
  await page.goto("/contacts");
  await page.getByRole("button", { name: "New contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Grace");
  await dialog.getByLabel("Business name").fill("Kim Dental");
  await dialog.getByLabel("Phone").fill("202-555-0142");
  await dialog.getByRole("button", { name: "Create contact" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Grace" })).toBeVisible();

  await page.goto("/inbox");
  await page.getByRole("button", { name: "Templates" }).click();
  await page.getByRole("button", { name: "New template" }).click();
  const t = page.getByRole("dialog");
  await t.getByLabel("Name").fill("Intro");
  await t.getByLabel("Message").fill("Hi ");
  await t.getByRole("button", { name: "First name" }).click();
  await t.getByLabel("Message").press("End");
  await t.getByLabel("Message").pressSequentially(", quick question about ");
  await t.getByRole("button", { name: "Their business" }).click();
  await expect(t.getByLabel("Message")).toHaveValue("Hi {{first_name}}, quick question about {{business_name}}");
  await t.getByRole("button", { name: "Save template" }).click();
  await expect(t.getByText("Intro")).toBeVisible();
  await page.keyboard.press("Escape");

  // Text Grace from her profile, then use the template in the thread.
  await page.goto("/contacts");
  await page.getByRole("link", { name: "Grace" }).click();
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Message").fill("Hello Grace!");
  await page.getByRole("dialog").getByRole("button", { name: "Send" }).click();
  await expect(page).toHaveURL(/\/inbox\?c=/);
  await expect(page.getByText("Hello Grace!", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Insert a template" }).click();
  await page.getByRole("button", { name: /Intro/ }).click();
  await expect(page.getByLabel("Message")).toHaveValue("Hi Grace, quick question about Kim Dental");
});

test("STOP opts the contact out and blocks replies; START undoes it", async ({ page }) => {
  await simulate(page, "202-555-0143", "STOP");
  await page.goto("/inbox");
  await page.getByRole("button", { name: /\(202\) 555-0143/ }).click();
  await expect(page.getByText(/You're unsubscribed/)).toBeVisible();
  await expect(page.getByText("This contact opted out of texts")).toBeVisible();
  await expect(page.getByLabel("Message")).toHaveCount(0);

  await page.getByRole("link", { name: "(202) 555-0143" }).click();
  await expect(page.getByText("Opted out").first()).toBeVisible();
  await expect(page.getByText("Replied STOP")).toBeVisible();

  await simulate(page, "202-555-0143", "START");
  await page.goto("/inbox");
  await page.getByRole("button", { name: /\(202\) 555-0143/ }).click();
  await expect(page.getByLabel("Message")).toBeVisible();
});

test("star, categories, notes and archive", async ({ page }) => {
  await page.goto("/inbox");
  await page.getByRole("button", { name: /\(202\) 555-0141/ }).click();
  await page.getByRole("button", { name: "Star", exact: true }).click();
  await page.getByRole("tab", { name: "Starred" }).click();
  await expect(page.getByRole("button", { name: /\(202\) 555-0141/ })).toBeVisible();
  await page.getByRole("tab", { name: "All" }).click();

  await page.getByRole("button", { name: "Categories" }).click();
  await page.getByLabel("New category").fill("Website leads");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Remove category Website leads" })).toBeVisible();

  await page.getByRole("button", { name: "Notes" }).click();
  await page.getByLabel("New note").fill("Budget around $2k");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByText("Budget around $2k")).toBeVisible();
  await page.getByRole("button", { name: "Close notes" }).click();

  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page.getByRole("button", { name: /\(202\) 555-0141/ })).toHaveCount(0);
  await page.getByRole("tab", { name: "Archived" }).click();
  await expect(page.getByRole("button", { name: /\(202\) 555-0141/ })).toBeVisible();
});
