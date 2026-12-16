# Quickle database design

PostgreSQL 16. This is the full design for the whole product, fixed now so
nothing needs rebuilding later. Each stage adds its own tables by migration
(`packages/db/migrations`), following the rules below.

## Rules every table follows

- **IDs:** random UUIDs, so record numbers can't be guessed.
- **Ownership:** every business record has a required `org_id`. Links between
  records include `org_id` too, so a record in one workspace can't point at a
  record in another.
- **Timestamps:** `created_at`, `updated_at`; `deleted_at` where records can be
  restored (purged after 30 days).
- **Row-level security:** every table with `org_id` has RLS enabled, an
  `org_isolation` policy using `app_current_org()`, and grants to the
  `quickle_app` role for only the commands it needs. A test enforces this.
- **Indexes:** `org_id` first, then what each screen sorts or filters by.
- **Migrations:** numbered SQL files in Git, applied automatically on start-up,
  never hand-edited in production.

## Tables

Stage column: when the table is created. **1**, **2** and **3** exist now.

| Stage | Area | Table | Purpose and key fields | Uniqueness / main indexes |
|---|---|---|---|---|
| 1 | Login | auth_users | Person who signs in: name, email, two_factor_enabled. (Plays the role of `user_profiles` in the original design.) | unique email |
| 1 | Login | auth_accounts | Password hash (scrypt) | user_id |
| 1 | Login | auth_sessions | Signed-in sessions; token, expiry, IP, browser | unique token |
| 1 | Login | auth_two_factors | Encrypted authenticator secret | user_id |
| 1 | Login | auth_verifications | Short-lived login-system tokens | identifier |
| 1 | Login | recovery_codes | Keyed hash of each one-time recovery code, used_at | unique code_hash |
| 1 | Accounts | organizations | Workspace: name, slug, status, time zone, business details. Later: send speed, daily cap, quiet hours | unique slug |
| 1 | Accounts | organization_members | Membership and role (owner today) | unique (org_id, user_id) |
| later | Accounts | invitations | One-time invite links (only if team members are approved) | unique token hash |
| 1 | Logs | activity_logs | Audit trail: who, what, which record, when, IP. Append-only for the app | (org_id, created_at) |
| 8 | Logs | notifications | In-app notices | (user_id, read_at) |
| 2 | CRM | contacts | Names, business name, phone (E.164), email, source, assignee, last activity, cached consent status | unique (org_id, phone); email; full-text name |
| 2 | CRM | contact_notes | Internal notes on a contact | (org_id, contact_id) |
| 2 | CRM | custom_field_definitions / custom_field_values | Field definitions by type; one validated value per contact per field | unique (org_id, key); unique (contact_id, field_id) |
| 2 | CRM | tags / contact_tags | Labels and who carries them | unique (org_id, name); unique (contact_id, tag_id) |
| 2 | CRM | lists / list_members | Static lists, or smart lists with a stored filter | unique (list_id, contact_id) |
| 2 | CRM | pipelines / pipeline_stages / contact_pipeline_entries | Pipelines, ordered stages, each contact's stage | unique (contact_id, pipeline_id) |
| 2 | CRM | tasks | Title, contact, assignee, due date, priority, status | (org_id, assignee_id, status, due_at) |
| 2 | CRM | duplicate_dismissals | Pairs of contacts you marked as "not duplicates" | unique (org_id, contact_a, contact_b) |
| 3 | Inbox | conversations | One thread per contact per number: unread, starred, archived, last message time | unique (org_id, contact_id, phone_number_id) |
| 3 | Inbox | conversation_categories / conversation_category_links | Categories and which conversations carry them | unique (org_id, name) |
| 3 | Inbox | conversation_assignments | History of assignment changes | (conversation_id, created_at) |
| 3 | Inbox | conversation_notes | Internal notes, stored apart from messages so a note can never be sent | (conversation_id) |
| 3 | Inbox | message_templates | Name, body with merge fields, category | unique (org_id, name) |
| 3 | Inbox | messages | Direction, body, segments, status, Telnyx ID, error code, cost, source, idempotency key | unique Telnyx ID; unique idempotency key |
| 3 | Inbox | message_events | Every status update from Telnyx, with event time | (message_id, occurred_at) |
| 3 | Telnyx | webhook_events | Raw copy of every webhook, saved before processing | unique Telnyx event ID |
| 3 | Telnyx | phone_numbers | Number, type, Telnyx IDs, workspace, status | unique number |
| 2 | Compliance | consent_records | Append-only consent history: status, method, source, wording, evidence, time | (org_id, contact_id, recorded_at) |
| 3 | Compliance | suppressions | Do-not-text list: phone, reason (STOP, manual, carrier) | unique (org_id, phone) |
| 4 | Automations | campaigns / campaign_recipients | Campaign settings and counts; one row per recipient with eligibility and send status | unique (campaign_id, contact_id) |
| 4 | Automations | send_schedules | Weekly schedule: start, end, daily limit per weekday | unique (org_id, weekday) |
| 5 | Automations | workflows / workflow_versions | Workflow and each saved version (active versions read-only) | unique (workflow_id, version) |
| 5 | Automations | workflow_runs / workflow_steps | One contact in one pinned version; log of each step | unique (workflow_id, trigger key); (state, wake_at) |
| 7 | Telnyx | messaging_registrations | 10DLC record: business details, use case, opt-in description, Telnyx IDs, status. Tax ID encrypted | (org_id, status) |
| later | Compliance | opt_in_forms | Hosted consent form (deferred, D6) | unique slug |

Texts are sent from an outbox: a `messages` row with status `queued` is
picked up by the background sender (`FOR UPDATE SKIP LOCKED`), so no extra
job-queue software is needed. Later stages schedule work the same way
(`campaign_recipients`, `workflow_runs.wake_at`).

## Database roles

| Role | Used for | Can do |
|---|---|---|
| Owner (the `DATABASE_URL` user) | Migrations, the login system, system lookups (e.g. "which workspace does this user belong to?") | Everything |
| `quickle_app` (no login) | Every business-data query, via `withOrg()` | Only its own workspace's rows, only the commands granted; no access to login tables |

## Stage 2 notes

- Contacts are soft-deleted (`deleted_at`); the unique phone rule only counts
  contacts that aren't deleted.
- Search uses a trigram index (`pg_trgm`) over name, business, email and phone.
- `consent_records` and `activity_logs` are insert-only for `quickle_app`:
  history can be added to but never changed.
- Contact timeline events are `activity_logs` rows with `entity_type = 'contact'`.

## Stage 3 notes

- `phone_numbers.number` is unique across all workspaces: one number, one workspace.
- `webhook_events` has no `org_id` and no grants to `quickle_app`: raw
  webhooks are read only by the system, which then files each one into the
  right workspace (found from the number that was texted, or the message id).
- `messages.idempotency_key` is sent to Telnyx, so a retried send can never
  go out twice. `messages.telnyx_message_id` is unique, so a repeated
  inbound webhook can't create a second message.
- `message_events` is insert-only for the app.
- `suppressions` is kept in step with consent: opting out (STOP, carrier
  opt-out error or by hand) adds the number; opting in removes it.
- `contacts.first_inbound_at` records when someone first texted you.
- `organizations.sms_help_reply / sms_stop_reply / sms_start_reply` hold
  custom automatic replies (empty = default wording).

## Stage 4 notes

- `campaign_recipients` is filled once when a campaign starts: everyone in the
  audience gets a row, and anyone who can't be texted is stored as `skipped`
  with a reason (`no_phone`, `opted_out`, `no_consent`, `deleted`). Consent is
  checked again right before each text; a contact who opts out in between is
  skipped then.
- Eligible = opted in, or texted you first (`first_inbound_at`), and not opted
  out, not on `suppressions`.
- Each sent recipient points at its `messages` row (`message_id`), which is
  where delivered/failed comes from. Replies and opt-outs are counted from
  later inbound messages and consent records.
- `organizations.send_schedule` (JSON) holds the weekly schedule; empty means
  the default (weekdays 9 AM to 6 PM, 200 a day, weekends off).
- Foreign keys between campaign tables use `(org_id, id)` pairs, so a row can
  never point into another workspace.

## Stage 5 notes

- `workflows` holds the editable draft (`draft` JSON graph) and points at the
  live `workflow_versions` row (`current_version_id`). Turning on or
  publishing copies the draft into a new, never-edited version.
- `workflow_runs` is one contact going through one version: the step it is on
  (`node_id`), what it waits for (`waiting_for`: delay, reply, send_hours,
  retry) and when to look again (`wake_at`). The worker picks due runs with
  `FOR UPDATE SKIP LOCKED`, so a run is never handled twice at once.
- Duplicate protection: unique `(workflow_id, event_key)`, and at most one
  `active` run per contact per workflow (partial unique index).
- `workflow_run_steps` is insert-only: the history shown in the app.
- `notifications` holds "Notify me" alerts for the bell.
- All five tables have row-level security (`org_isolation`) like the rest.
