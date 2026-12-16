# Quickle

Quickle is an affordable CRM and bulk-SMS platform (a lean alternative to
GoHighLevel), built for one agency owner. It runs in the browser from one
small server, sends texts through **Telnyx**, and keeps every client's data
separated from day one.

It is built in stages. Each stage is finished, tested and approved before the
next one starts. **This repository is at Stage 5: Workflows.**

| Stage | What | Status |
|---|---|---|
| 1 | Foundation: design system, app shell, database, secure login | Done |
| 2 | Contacts and CRM | Done |
| 3 | Server, domain, Inbox and two-way SMS | Done (live) |
| 4 | Campaigns and the weekly sending schedule | Done (live) |
| 5 | Workflow engine and visual builder | **Built, in review** |
| 6 | Reports and logs | Next |
| 7 | Numbers and 10DLC registration | |
| 8 | Home dashboard | |
| 9 | Production launch | |

See [docs/FEATURES.md](docs/FEATURES.md) for the full feature checklist.

## What Stage 5 includes

- **Workflows** (Automations → Workflows): automatic follow-ups built on a
  visual canvas. Each workflow starts with one trigger, then steps connected
  top to bottom. Use the **+** under a step to add the next one, drag between
  dots to reconnect, and click a step to change it.
- **Triggers:** contact created (optionally also from CSV imports), contact
  updated (any field or one field), tag added, pipeline stage changed, text
  received (optionally containing a word). STOP, START and HELP never start
  a workflow.
- **Steps:** send a text, wait, wait for a reply (Replied / No reply paths),
  if/else (tags, stage, consent, texted you, any field), add or remove a tag,
  update a field, move to a pipeline stage, create a task, notify me (bell at
  the top of Quickle), end.
- **Safe texting:** a workflow text only goes to contacts who can get texts
  (same consent rule as campaigns) and only inside your send-schedule hours;
  outside them it waits until the window opens. Anyone else is skipped, and
  the history says why.
- **Reliable:** every contact's place in a workflow is saved in the database,
  so waits survive restarts and updates. A failed step is tried 3 times (again
  after 1 and 5 minutes), then the run stops with a clear reason. The same event never starts
  a workflow twice, and a contact is in a workflow at most once at a time.
  Changes made by a workflow never start other workflows (no loops).
- **Draft, turn on, pause, resume:** a workflow is checked before it can be
  turned on ("Before it can run" lists anything missing). Publishing saves a
  new version; contacts already in it finish on the version they started on.
  Older versions can be restored into the draft. Pause holds everyone where
  they are; resume picks up from there.
- **History:** everyone who went through a workflow, filterable by in
  progress, finished, failed and stopped, with each step, when it happened
  and any error. Stop one contact, stop everyone, or add a contact by hand.

## What Stage 4 includes

- **Campaigns** (Automations → Campaigns): pick who gets the text by list,
  tags, pipeline or pipeline stage; write it with merge fields or a saved
  template; choose the sending number; start now or schedule it.
- **Consent gate:** only contacts who opted in, or who texted you first, get a
  campaign text. Opted-out, suppressed, deleted and phone-less contacts are
  skipped. You see how many will be skipped, and why, before you send.
  Consent is checked again just before each text goes out.
- **Weekly send schedule** (Automations → Send schedule): start time, end time
  and daily limit for each weekday, in your workspace's time zone. Texts are
  spread evenly across the window. Quiet hours: never before 8 AM or after
  9 PM. The daily limit covers all campaigns together.
- **Pause, resume, cancel and delete** campaigns. A campaign pauses itself
  with a reason if its number stops working.
- **Results per campaign:** sent, delivered, failed, replies and opt-outs,
  plus a recipient list you can filter by each of those.
- **HELP reply with your contact:** the default HELP reply now includes your
  business email (or phone) from Account → Business, as 10DLC requires.

## What Stage 3 includes

- **Inbox:** every text you send and receive, one conversation per contact,
  updated every few seconds. Unread counts (also on the sidebar), star,
  archive, categories, private notes, search.
- **Two-way texting through Telnyx:** sending is queued and retried if
  Telnyx is briefly unavailable, never sent twice. Delivery status (sent,
  delivered, failed with the reason) shows under each message.
- **Webhooks:** every Telnyx event is checked against Telnyx's signature,
  saved before it's processed, and ignored if it arrives twice.
- **STOP / START / HELP:** STOP (and UNSUBSCRIBE, CANCEL, END, QUIT…) opts the
  person out, records it in their consent history, adds them to the
  do-not-text list and sends one confirmation. Nothing else is ever sent to
  them until they text START. HELP always gets an answer. The replies can
  be customised on the Numbers page.
- **Templates** with merge fields ({{first_name}}, {{business_name}}…) and a
  segment counter that warns when emoji make a text cost more.
- **Numbers:** add your Telnyx numbers (or fetch them from Telnyx), pick the
  default, turn one off.
- **Text from a contact's profile.** Someone who texts you first becomes a
  contact automatically (source "Texted in").
- **Server setup:** one script sets up the DigitalOcean server with HTTPS,
  firewall, swap, nightly backups and automatic security updates. See
  [docs/DEPLOY.md](docs/DEPLOY.md).
- **Test mode** for development: nothing is sent, and incoming texts can be
  simulated from the Numbers page.

## What Stage 2 includes

Everything lives under **Contacts**, with tabs for each part:

- **Contacts list:** search (name, business, phone, email), filters (tags,
  lists, consent, phone/email present, assigned, source, pipeline stage, date
  added, custom fields), sorting, 50 per page. Select contacts, or every
  contact matching the filters, and tag, add to a list, move to a pipeline
  stage, change a field, record consent or delete them in one go. Export any
  filtered set to CSV.
- **Contact profile:** details and custom fields, tags, lists, pipelines,
  consent history (kept for good, never edited), notes, tasks and a timeline
  of everything that happened.
- **Import:** upload a CSV (up to 50,000 rows), columns are matched
  automatically and you can change them, then "Check file" reports every
  problem row before anything is saved. Download the problem rows as a CSV.
  Existing contacts (same phone) are skipped or updated, your choice.
  Imported contacts start with no texting consent.
- **Pipelines:** as many as you like, with stages you can rename, reorder and
  delete, and a board where you drag contacts between stages.
- **Tasks:** due date, priority, linked contact; Open, Due today, Overdue,
  Upcoming and Done views.
- **Lists and tags:** regular lists, and smart lists that keep a saved filter
  and update themselves.
- **Custom fields:** text, number, date, dropdown, checkbox.
- **Duplicates:** contacts sharing an email, or the same name and business,
  are listed for review. You pick which values to keep and merge, or mark
  them as not duplicates. Nothing is merged automatically, and two contacts
  can never share a phone number.
- **Recently deleted:** deleted contacts can be restored.

## What Stage 1 includes

- **First-run setup.** The first visit creates the owner account and the
  workspace. After that, sign-up is permanently closed.
- **Secure login and logout.** Passwords are stored only as a slow one-way
  hash (scrypt). The session lives in a secure, HTTP-only cookie for up to 30
  days. "Sign out of all devices" ends every session at once.
- **Two-step login** with any authenticator app (Google Authenticator,
  1Password, Authy...).
- **Password recovery without email.** At setup you get 10 one-time recovery
  codes. Any one of them resets your password on the "Forgot password" page.
  Because you might have lost your phone too, recovery also turns two-step
  login off and signs out every device. Last resort: a command run on the
  server ([docs/RUNBOOK.md](docs/RUNBOOK.md)).
- **Brute-force protection.** Sign-in, two-step codes and recovery codes are
  rate limited; repeated wrong two-step codes lock the account for 15 minutes.
- **App shell** with all eight modules in the sidebar (Home, Inbox, Contacts,
  Automations, Reports, Numbers, Registration, Account). Modules from later
  stages show what's coming and when.
- **Account module:** profile, password, two-step login, recovery codes,
  signed-in devices, business details and time zone, and an activity log of
  every sign-in and change.
- **Design system:** colours, type, buttons, inputs, tables, dialogs, badges,
  alerts and empty, loading and error states. Open it from the user menu →
  *Design system*.
- **Database** with the first migrations and three layers of workspace
  separation (see below). The full design for every later table is in
  [docs/DATABASE.md](docs/DATABASE.md).
- **Automated tests:** 36 server tests and 7 browser tests, run on every
  change by GitHub Actions.

## How workspace separation works

Quickle has one workspace today, but every record is tagged with its
workspace so client workspaces can be added later without a rebuild.

1. **Every request** is checked on the server: who is signed in, and whether
   they belong to the workspace they are asking about.
2. **The database itself** hides other workspaces' rows. Business data is only
   read and written inside `withOrg()`, which switches to a restricted
   database role (`quickle_app`). PostgreSQL row-level security then refuses
   to show or change any other workspace's rows, even if the app code has a
   bug. That role can't read login data (passwords, sessions, two-step
   secrets) at all, and can't edit or delete the audit log.
3. **Automated tests** create two workspaces and try to read or change the
   other one's data through every endpoint and directly in the database. A
   further test fails if any future table with an `org_id` column is added
   without row-level security.

## Technology

All free and open source: TypeScript, Node.js 22, React + Vite, Tailwind CSS,
Radix UI, TanStack Router and Query, Fastify, PostgreSQL 16, Drizzle ORM,
Better Auth, Zod, Pino, Vitest and Playwright. The only paid services Quickle
will ever need are the server, the domain and Telnyx.

```
apps/
  server/   API and login system (Fastify + Better Auth)
  web/      The browser app (React)
packages/
  db/       Database schema, migrations and the withOrg() helper
  shared/   Rules and types shared by browser and server
docs/       Feature checklist, database design, runbook, 10DLC guide
```

## Running it on a development machine

You need Node.js 22, pnpm 10 and PostgreSQL 16 (or Docker).

```bash
pnpm install
docker compose -f docker-compose.dev.yml up -d   # or use your own PostgreSQL
cp .env.example .env                             # then set AUTH_SECRET
pnpm db:migrate
pnpm dev                                         # http://localhost:5173
```

Tests (server tests use a database named `quickle_test`, browser tests one
named `quickle_e2e`; both are wiped on every run):

```bash
pnpm typecheck
pnpm test        # server: login, security, workspace separation
pnpm test:e2e    # browser: clicks through the real app
```

Nothing in Stage 1 talks to Telnyx or costs money. The server, domain and
Telnyx setup come in Stage 3, after your approval.
