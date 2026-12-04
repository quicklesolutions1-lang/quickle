import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

/**
 * Walks through Stage 1 the way you would: first-run setup, recovery codes,
 * every module in the sidebar, two-step login, sign out, and password
 * recovery. The tests run in order and share one account.
 */
test.describe.configure({ mode: "serial" });

const OWNER = { name: "Vincent Test", business: "Test Agency LLC", email: "owner@example.com", password: "a long test password" };
let codes: string[] = [];
let totpSecret = "";

function totp(base32: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of base32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

async function signIn(page: Page, password = OWNER.password, expectSuccess = true) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  if (expectSuccess) await page.waitForURL((u) => !u.pathname.endsWith("/login"));
}

test("first visit leads to setup and creates the owner account", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("Your name").fill(OWNER.name);
  await page.getByLabel("Business name").fill(OWNER.business);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password", { exact: true }).fill(OWNER.password);
  await page.getByLabel("Confirm password").fill(OWNER.password);
  await page.getByRole("button", { name: "Create account" }).click();

  const list = page.getByTestId("recovery-codes");
  await expect(list.locator("li")).toHaveCount(10);
  codes = await list.locator("li").allInnerTexts();

  const cont = page.getByRole("button", { name: "Continue to Quickle" });
  await expect(cont).toBeDisabled();
  await page.getByLabel(/saved my recovery codes/).check();
  await cont.click();
  await expect(page.getByRole("heading", { name: "Welcome, Vincent" })).toBeVisible();
  await expect(page.getByTestId("workspace-name").first()).toHaveText(OWNER.business);
});

test("setup is closed once the owner exists", async ({ page }) => {
  await page.goto("/setup");
  await expect(page).toHaveURL(/\/login$/);
});

test("every module is reachable from the sidebar", async ({ page }) => {
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Main" }).first();
  for (const [label, heading] of [
    ["Inbox", "Inbox"],
    ["Contacts", "Contacts"],
    ["Automations", "Automations"],
    ["Reports", "Reports"],
    ["Numbers", "Numbers"],
    ["Registration", "Registration"],
    ["Account", "Account"],
    ["Home", "Welcome, Vincent"],
  ]) {
    await nav.getByRole("link", { name: label }).click();
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
});

test("business details can be saved", async ({ page }) => {
  await signIn(page);
  await page.goto("/account?tab=business");
  await page.getByLabel("Website").fill("https://example.com");
  await page.getByLabel("Business phone").fill("+1 555 010 0199");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByText("Business details saved.")).toBeVisible();
});

test("two-step login can be turned on and is then required", async ({ page }) => {
  await signIn(page);
  await page.goto("/account?tab=security");
  await page.getByRole("button", { name: /Turn on two-step login/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Password").fill(OWNER.password);
  await dialog.getByRole("button", { name: "Continue" }).click();
  totpSecret = (await page.getByTestId("totp-secret").innerText()).trim();
  await dialog.getByLabel("6-digit code").fill(totp(totpSecret));
  await dialog.getByRole("button", { name: "Verify and turn on" }).click();
  await expect(page.getByText("On", { exact: true })).toBeVisible();

  // Sign out from the user menu.
  await page.getByTestId("user-menu").first().click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Password alone is not enough.
  await signIn(page);
  await expect(page).toHaveURL(/\/login\/two-step$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);

  await signIn(page);
  await page.getByLabel("Code").fill(totp(totpSecret));
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("heading", { name: "Welcome, Vincent" })).toBeVisible();
});

test("a recovery code resets a forgotten password", async ({ page }) => {
  const newPassword = "my brand new password";
  await page.goto("/login");
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Recovery code").fill(codes[0]!);
  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Confirm new password").fill(newPassword);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByText("You can sign in with your new password.")).toBeVisible();

  await signIn(page, OWNER.password, false);
  await expect(page.getByText("That email and password don't match.")).toBeVisible();
  await signIn(page, newPassword);
  await expect(page.getByRole("heading", { name: "Welcome, Vincent" })).toBeVisible();

  await page.goto("/account?tab=activity");
  await expect(page.getByText("Password reset with a recovery code")).toBeVisible();
  await expect(page.getByText("Two-step login turned on")).toBeVisible();
});

test("signed-out visitors can't open app pages", async ({ page }) => {
  for (const path of ["/", "/inbox", "/account", "/design-system"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
});
