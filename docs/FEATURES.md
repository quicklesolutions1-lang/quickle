# Quickle feature checklist

`[x]` built and tested · `[ ]` not built yet. Each stage's items are approved
by Vincent before the next stage starts. Scope is the eight approved modules
only (decision D12); anything else needs approval first.

## Stage 1: Foundation
- [x] Repository, README, this checklist
- [x] Design system: colours, type, buttons, inputs, selects, checkboxes, tables, dialogs, badges, alerts, empty, loading and error states
- [x] App shell: sidebar with all eight modules, workspace name, user menu, works on phones
- [x] Database design for the full product ([DATABASE.md](DATABASE.md)); first migrations
- [x] Row-level security and the restricted `quickle_app` database role
- [x] First-run owner setup; sign-up closed afterwards
- [x] Login, logout, sign out of all devices
- [x] Two-step login (authenticator app)
- [x] 10 one-time recovery codes; password reset with a code; server-side last-resort reset
- [x] Brute-force protection on sign-in, two-step codes and recovery
- [x] Cross-site request protection, security headers, plain error messages with a reference code, secrets kept out of logs
- [x] Account: profile, password, two-step login, recovery codes, business details and time zone, activity log
- [x] Automated tests, including two-workspace separation through every endpoint
- [x] GitHub Actions runs every test on each change
- [x] 10DLC preparation guide ([10DLC-GUIDE.md](10DLC-GUIDE.md))

## Stage 2: Contacts and CRM
- [x] Contact list: search, filters, sorting, pagination
- [x] Contact profile: standard and custom fields, tags, lists, notes, tasks, consent history, timeline
- [x] CSV import with column mapping, row-by-row validation and error report; CSV export
- [x] Bulk tag, assign and edit
- [x] Duplicate detection by phone and email, review-and-merge (never automatic)
- [x] Pipelines with editable stages and drag-and-drop Kanban
- [x] Static and smart lists; tasks with due dates, priority and overdue view
- [x] Custom fields: text, number, date, dropdown, checkbox
- [x] Imported contacts start as "no consent recorded"
- [x] Consent history (append-only) and opt-in records with proof
- [x] 10,000-row import tested (with an error report), plus browser tests for every screen

## Stage 3: Server, Inbox and two-way SMS
- [x] Server setup script: HTTPS (Caddy), firewall, nightly backups, auto security updates ([DEPLOY.md](DEPLOY.md))
- [x] Live on DigitalOcean with your domain
- [x] Telnyx sending, receiving, delivery status; signed webhooks with duplicate guard
- [x] Live inbox: filters, unread counts, categories, star, archive, notes
- [x] Message templates with merge fields; segment counter
- [x] STOP / START / HELP handling, suppression list, consent records
- [x] Basic number assignment
- [x] Text a contact from their profile
- [x] Test mode: nothing is sent; incoming texts can be simulated

## Stage 4: Campaigns
- [x] Audience from lists, tags, pipelines or stages; eligibility report (consent-gated)
- [x] Templates and merge fields; preview of the message
- [x] Scheduling in your workspace's time zone
- [x] Weekly sending schedule: start, end and daily limit per weekday, editable; quiet hours 8 AM to 9 PM
- [x] Pause, resume, cancel; live results (sent, delivered, failed, replies, opt-outs)
- [x] Default HELP reply includes your support contact (10DLC)
- [ ] Test send to your own phone and duplicate a campaign (small follow-ups, not in this stage)

## Website for 10DLC (added 16 Dec 2026)
- [x] Public site at your root domain: home, contact form, privacy policy, SMS terms (wording from Account → Business)
- [x] Optional, unticked SMS opt-in box; consent saved with wording, time, IP and browser; confirmation text sent
- [x] Form entries become contacts (source "Website form"), messages saved as notes; spam honeypot and rate limit

## Stage 5: Workflows
- [x] Triggers: contact created, contact updated, tag added, pipeline stage changed, text received
- [x] Steps: send a text (consent-gated, send hours), wait, wait for a reply, if/else, add/remove tag, update field, move stage, create task, notify me, end
- [x] Engine: state saved in the database (survives restarts), retries with limits, duplicate-event protection, one run per contact at a time, no trigger loops
- [x] Versions: contacts stay on the version they started; restore an old version into the draft
- [x] Turn on (checked first), pause, resume, stop runs, add a contact by hand, delete
- [x] Visual drag-and-drop builder; run history with each step and error details; notification bell

## Stage 6: Reports and logs
- [ ] Sent, delivered, failed, received, reply, opt-out and cost metrics with written formulas
- [ ] Charts over time; campaign and workflow reports; searchable logs; CSV export

## Stage 7: Numbers and Registration
- [ ] Search, buy, assign, release numbers with price and confirmation
- [ ] 10DLC brand and campaign records, submission and status sync

## Stage 8: Home dashboard
- [ ] Activity, statistics, conversations, workflows, tasks; quick actions

## Stage 9: Production launch
- [ ] Full end-to-end and security pass, backup-restore drill, monitoring, go-live
