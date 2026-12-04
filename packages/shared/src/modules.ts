/** The latest stage that has been built. */
export const CURRENT_STAGE = 3;

/** The eight Quickle modules, in sidebar order, and the stage each is built in. */
export const MODULES = [
  { key: "home", label: "Home", path: "/", stage: 8, summary: "Your day at a glance: unread conversations, sends, replies, running campaigns and workflows, tasks due." },
  { key: "inbox", label: "Inbox", path: "/inbox", stage: 3, summary: "Two-way texting with live updates, delivery status, templates, notes, stars and categories." },
  { key: "contacts", label: "Contacts", path: "/contacts", stage: 2, summary: "Your CRM: contacts, tags, notes, custom fields, lists, tasks, pipelines, CSV import and export." },
  { key: "automations", label: "Automations", path: "/automations", stage: 4, summary: "Campaigns (Stage 4) and the visual workflow builder (Stage 5), running on the server around the clock." },
  { key: "reports", label: "Reports", path: "/reports", stage: 6, summary: "Sent, delivered, failed, reply and opt-out rates, costs, charts over time, and searchable logs." },
  { key: "numbers", label: "Numbers", path: "/numbers", stage: 3, summary: "Search, buy, assign and release Telnyx numbers, with prices and confirmations." },
  { key: "registration", label: "Registration", path: "/registration", stage: 7, summary: "Your 10DLC brand and campaign records, submission and status from Telnyx." },
  { key: "account", label: "Account", path: "/account", stage: 1, summary: "Your profile, password, two-step login, recovery codes, business details and activity log." },
] as const;

export type ModuleKey = (typeof MODULES)[number]["key"];
