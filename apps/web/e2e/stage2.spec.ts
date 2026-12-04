import { expect, test, type Page } from "@playwright/test";

/**
 * Walks through Stage 2 (Contacts and CRM): adding and editing contacts,
 * notes, consent, tasks, tags, lists, custom fields, CSV import, bulk
 * actions, pipelines and duplicate merging. The tests run in order and
 * share one account (created here if the Stage 1 tests didn't run first).
 */
test.describe.configure({ mode: "serial" });

const EMAIL = "owner@example.com";
// The Stage 1 tests end by resetting the password to this one.
const PASSWORD = "my brand new password";

async function signIn(page: Page) {
  await page.goto("/");
  // Wait for the app to settle on setup, sign-in or Home.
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

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("a contact can be created, noted, given consent and a task", async ({ page }) => {
  await page.goto("/contacts");
  await expect(page.getByRole("heading", { level: 1, name: "Contacts" })).toBeVisible();
  await page.getByRole("button", { name: "New contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Maria");
  await dialog.getByLabel("Last name").fill("Lopez");
  await dialog.getByLabel("Phone").fill("(202) 555-0101");
  await dialog.getByLabel("Email").fill("maria@example.com");
  await dialog.getByLabel("Business name").fill("Lopez Roofing");
  await dialog.getByRole("button", { name: "Create contact" }).click();

  // Lands on the profile.
  await expect(page.getByRole("heading", { level: 1, name: "Maria Lopez" })).toBeVisible();
  await expect(page.getByText("(202) 555-0101").first()).toBeVisible();
  await expect(page.getByText("No consent recorded").first()).toBeVisible();

  // Note.
  await page.getByRole("tab", { name: "notes" }).click();
  await page.getByLabel("New note").fill("Wants a quote for a new website.");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByText("Wants a quote for a new website.")).toBeVisible();

  // Consent needs the confirmation box.
  await page.getByRole("button", { name: "Record consent" }).click();
  const consent = page.getByRole("dialog");
  await consent.getByLabel("How they agreed").selectOption("written");
  await consent.getByLabel("Where the proof is").fill("Signed form in Drive, folder Consent");
  await expect(consent.getByRole("button", { name: "Save record" })).toBeDisabled();
  await consent.getByLabel(/I confirm this person agreed/).check();
  await consent.getByRole("button", { name: "Save record" }).click();
  await expect(page.getByText("Opted in").first()).toBeVisible();
  await expect(page.getByText("Proof: Signed form in Drive, folder Consent")).toBeVisible();

  // Task due yesterday shows as overdue.
  await page.getByRole("tab", { name: "tasks" }).click();
  await page.getByRole("button", { name: "New task" }).click();
  const task = page.getByRole("dialog");
  await task.getByLabel("Title").fill("Send the quote");
  const yesterday = new Date(Date.now() - 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  await task.getByLabel("Due").fill(`${yesterday.getFullYear()}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}T09:00`);
  await task.getByLabel("Priority").selectOption("high");
  await task.getByRole("button", { name: "Create task" }).click();
  await expect(page.getByText("Send the quote")).toBeVisible();

  // Timeline records it all.
  await page.getByRole("tab", { name: "timeline" }).click();
  await expect(page.getByText("Contact created")).toBeVisible();
  await expect(page.getByText("Note added")).toBeVisible();
  await expect(page.getByText("Consent recorded (opted in)")).toBeVisible();
  await expect(page.getByText("Task created: Send the quote")).toBeVisible();

  // Overdue view on the Tasks screen.
  await page.goto("/contacts/tasks");
  await page.getByRole("tab", { name: "Overdue" }).click();
  await expect(page.getByText("Send the quote")).toBeVisible();
  await page.getByRole("button", { name: "Mark “Send the quote” as done" }).click();
  await expect(page.getByText("Nothing overdue")).toBeVisible();
});

test("a duplicate phone number is refused", async ({ page }) => {
  await page.goto("/contacts");
  await page.getByRole("button", { name: "New contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Someone");
  await dialog.getByLabel("Phone").fill("202-555-0101");
  await dialog.getByRole("button", { name: "Create contact" }).click();
  await expect(dialog.getByText(/already/i)).toBeVisible();
});

test("custom fields, a list and a CSV import with an error report", async ({ page }) => {
  await page.goto("/contacts/fields");
  await page.getByRole("button", { name: "New field" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Label").fill("Industry");
  await dialog.getByLabel("Type").selectOption("dropdown");
  await dialog.getByLabel("Choices").fill("Roofing\nPlumbing\nDental");
  await dialog.getByRole("button", { name: "Create field" }).click();
  await expect(page.getByText("Roofing, Plumbing, Dental")).toBeVisible();

  await page.goto("/contacts/lists");
  await page.getByRole("button", { name: "New list" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("List name").fill("Expo leads");
  await dialog.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: "Expo leads" })).toBeVisible();

  await page.goto("/contacts/import");
  const csv = [
    "Name,Company,Mobile,E-mail,Industry,Tags",
    "Tom Baker,Baker Plumbing,202-555-0111,tom@example.com,Plumbing,expo;hot",
    "Ann Lee,Lee Dental,202-555-0112,ann@example.com,Dental,expo",
    "Bad Phone,Nowhere,12,bad@example.com,Roofing,expo",
    "Pat Kim,Kim Bakery,202-555-0113,pat@example.com,Bakery,expo",
    "Maria Again,Lopez Roofing,202-555-0101,,Roofing,expo",
    "Sam Hill,Hill Roofing,202-555-0114,sam@example.com,Roofing,",
  ].join("\n");
  await page.getByLabel("CSV file").setInputFiles({ name: "expo.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });

  // Columns are matched automatically.
  await expect(page.getByLabel("Import Name into")).toHaveValue("fullName");
  await expect(page.getByLabel("Import Mobile into")).toHaveValue("phone");
  await expect(page.getByLabel("Import E-mail into")).toHaveValue("email");
  await expect(page.getByLabel("Import Tags into")).toHaveValue("tags");
  await page.getByLabel("Import Company into").selectOption("businessName");
  await page.getByLabel("Add everyone to a list (optional)").selectOption({ label: "Expo leads" });

  await page.getByRole("button", { name: "Check file" }).click();
  // 3 good rows, 1 bad phone, 1 bad dropdown value, 1 existing (skipped).
  await expect(page.getByText("Rows with problems").locator("..")).toContainText("2");
  await expect(page.getByText("Skipped (already exist)").locator("..")).toContainText("1");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download the problem rows" }).click();
  expect((await download).suggestedFilename()).toContain("expo.csv");

  await page.getByRole("button", { name: /^Import 3 contacts$/ }).click();
  await expect(page.getByRole("heading", { name: "Import finished" })).toBeVisible();
  await page.getByRole("link", { name: "View contacts" }).click();
  await expect(page.getByRole("link", { name: "Tom Baker" })).toBeVisible();

  await page.goto("/contacts/lists");
  await expect(page.getByText("3 contacts")).toBeVisible();
});

test("filters, bulk tagging and a smart list", async ({ page }) => {
  await page.goto("/contacts");
  await page.getByLabel("Search contacts").fill("baker");
  await expect(page.getByRole("link", { name: "Tom Baker" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ann Lee" })).toHaveCount(0);
  await page.getByLabel("Search contacts").fill("");
  await expect(page.getByRole("link", { name: "Ann Lee" })).toBeVisible();

  // Select all on the page and tag them.
  await page.getByLabel("Select all on this page").check();
  await page.getByRole("button", { name: "Add tags" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Choose tags" }).click();
  await page.getByPlaceholder("Find or create a tag").fill("follow up");
  await page.getByPlaceholder("Find or create a tag").press("Enter");
  await page.keyboard.press("Escape");
  await expect(dialog.getByText("follow up")).toBeVisible();
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("status").filter({ hasText: /tag/i })).toBeVisible();

  // Filter by consent and save a smart list.
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByLabel("Consent").selectOption("opted_in");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "Maria Lopez" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Tom Baker" })).toHaveCount(0);
  await page.getByRole("button", { name: "Save as smart list" }).click();
  await page.getByRole("dialog").getByLabel("List name").fill("Ready to text");
  await page.getByRole("dialog").getByRole("button", { name: "Save smart list" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ready to text" })).toBeVisible();

  await page.goto("/contacts/lists");
  await expect(page.getByRole("link", { name: /Ready to text/ })).toBeVisible();
  await page.getByRole("link", { name: /Ready to text/ }).click();
  await expect(page.getByRole("link", { name: "Maria Lopez" })).toBeVisible();
});

test("pipelines: create, add a contact, move between stages", async ({ page }) => {
  await page.goto("/contacts/pipelines");
  await page.getByRole("button", { name: "Create a pipeline" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Sales");
  await dialog.getByRole("button", { name: "Create pipeline" }).click();
  await expect(page.getByRole("region", { name: /New lead/ })).toBeVisible();

  await page.getByRole("button", { name: "Add a contact to New lead" }).click();
  await page.getByRole("dialog").getByPlaceholder("Search contacts").fill("Ann");
  await page.getByRole("dialog").getByRole("button", { name: /Ann Lee/ }).click();
  const newLead = page.getByRole("region", { name: /New lead/ });
  await expect(newLead.getByRole("link", { name: "Ann Lee" })).toBeVisible();

  // Move with the card menu (works without a mouse).
  await newLead.getByRole("button", { name: "Move Ann Lee" }).click();
  await page.getByRole("menuitem", { name: "Move to Contacted" }).click();
  const contacted = page.getByRole("region", { name: /Contacted/ });
  await expect(contacted.getByRole("link", { name: "Ann Lee" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Contacted, 1 contacts" })).toBeVisible();

  // Drag to Interested.
  const handle = contacted.getByRole("button", { name: "Drag Ann Lee" });
  const target = page.getByRole("region", { name: /Interested/ });
  const from = (await handle.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + 20, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 10 });
  await page.mouse.up();
  await expect(target.getByRole("link", { name: "Ann Lee" })).toBeVisible();

  // The profile shows the stage and the timeline the move.
  await target.getByRole("link", { name: "Ann Lee" }).click();
  await expect(page.getByLabel("Stage in Sales")).toHaveValue(/.+/);
  await expect(page.getByText("Moved to Interested (from Contacted)")).toBeVisible();
});

test("duplicates are reviewed and merged by hand", async ({ page }) => {
  // The import added Tom Baker; add a second Tom with the same email.
  await page.goto("/contacts");
  await page.getByRole("button", { name: "New contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Thomas");
  await dialog.getByLabel("Last name").fill("Baker");
  await dialog.getByLabel("Phone").fill("202-555-0199");
  await dialog.getByLabel("Email").fill("TOM@example.com");
  await dialog.getByRole("button", { name: "Create contact" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Thomas Baker" })).toBeVisible();

  await page.goto("/contacts/duplicates");
  await expect(page.getByText("Same email")).toBeVisible();
  await page.getByRole("button", { name: "Merge 2" }).click();
  await page.getByRole("button", { name: "Merge contacts" }).click();
  await expect(page.getByText("No duplicates found")).toBeVisible();

  await page.goto("/contacts");
  await page.getByLabel("Search contacts").fill("tom@example.com");
  await expect(page.getByRole("row")).toHaveCount(2); // header + one contact
});

test("deleted contacts can be restored", async ({ page }) => {
  await page.goto("/contacts");
  await page.getByRole("link", { name: "Sam Hill" }).click();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete contact" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete contact" }).click();
  await expect(page).toHaveURL(/\/contacts$/);
  await expect(page.getByRole("link", { name: "Sam Hill" })).toHaveCount(0);

  await page.getByRole("link", { name: "Recently deleted" }).click();
  await page.getByRole("link", { name: "Sam Hill" }).click();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText("This contact is in Recently deleted")).toHaveCount(0);
});
