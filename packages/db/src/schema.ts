/**
 * Quickle database schema.
 *
 * Stage 1 creates the account, login and audit tables. The full design for
 * every later module is documented in docs/DATABASE.md; each stage adds its
 * own tables by migration, following the same rules:
 *
 *  - random UUID ids
 *  - every business record carries a required org_id
 *  - row-level security (see migrations/0001_security.sql) hides every other
 *    organization's rows from the restricted "quickle_app" database role
 *
 * Tables whose names start with auth_ belong to the login system (Better
 * Auth). Business code never reads them: the quickle_app role has no access.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  pgTable,
  text,
  primaryKey,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/* ------------------------------------------------------------------ */
/* Login system (Better Auth). Property names must match Better Auth. */
/* ------------------------------------------------------------------ */

export const authUsers = pgTable("auth_users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  twoFactorEnabled: boolean("two_factor_enabled").default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("auth_sessions_user_id_idx").on(t.userId)],
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    /** Slow one-way hash (scrypt); never the password itself. */
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("auth_accounts_user_id_idx").on(t.userId)],
);

export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("auth_verifications_identifier_idx").on(t.identifier)],
);

export const authTwoFactors = pgTable(
  "auth_two_factors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Encrypted with AUTH_SECRET by Better Auth. */
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(true),
    failedVerificationCount: integer("failed_verification_count").default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (t) => [
    index("auth_two_factors_user_id_idx").on(t.userId),
    index("auth_two_factors_secret_idx").on(t.secret),
  ],
);

/**
 * One-time recovery codes for resetting a forgotten password without email.
 * Only a SHA-256 hash of each code is stored.
 */
export const recoveryCodes = pgTable(
  "recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("recovery_codes_user_id_idx").on(t.userId)],
);

/* ------------------------------------------------------------------ */
/* Accounts                                                           */
/* ------------------------------------------------------------------ */

/** A workspace ("organization"). Quickle starts with one: Vincent's agency. */
export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  status: text("status", { enum: ["active", "suspended"] }).notNull().default("active"),
  timeZone: text("time_zone").notNull().default("America/New_York"),
  businessLegalName: text("business_legal_name"),
  businessWebsite: text("business_website"),
  businessPhone: text("business_phone"),
  businessEmail: text("business_email"),
  businessAddress: text("business_address"),
  /** A sentence or two about what the business does, shown on the public website. */
  businessDescription: text("business_description"),
  /** Automatic replies to HELP, STOP and START texts. Empty = Quickle's default wording. */
  smsHelpReply: text("sms_help_reply"),
  smsStopReply: text("sms_stop_reply"),
  smsStartReply: text("sms_start_reply"),
  /** Weekly campaign sending windows and daily limits. Null = Quickle's default. */
  sendSchedule: jsonb("send_schedule").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Which login belongs to which workspace. Single user today: role is always owner. */
export const organizationMembers = pgTable(
  "organization_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["owner", "admin", "employee"] }).notNull().default("owner"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("organization_members_org_user_uq").on(t.orgId, t.userId),
    index("organization_members_user_idx").on(t.userId),
  ],
);

/* ------------------------------------------------------------------ */
/* Logs                                                               */
/* ------------------------------------------------------------------ */

/** Audit and activity trail: who did what, to which record, when. */
export const activityLogs = pgTable(
  "activity_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    actorUserId: uuid("actor_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    ipAddress: inet("ip_address"),
    createdAt: createdAt(),
  },
  (t) => [
    index("activity_logs_org_created_idx").on(t.orgId, t.createdAt.desc()),
    index("activity_logs_entity_idx").on(t.orgId, t.entityType, t.entityId, t.createdAt.desc()),
  ],
);

/* ------------------------------------------------------------------ */
/* CRM (Stage 2)                                                      */
/*                                                                    */
/* Links between records use (id, org_id) pairs, so the database      */
/* itself rejects a record in one workspace pointing at another's.    */
/* ------------------------------------------------------------------ */

const orgId = () =>
  uuid("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });

/** A same-workspace link: (column, org_id) must match (id, org_id) in the target table. */
function sameOrg(name: string, columns: [AnyPgColumn, AnyPgColumn], target: [AnyPgColumn, AnyPgColumn]) {
  return foreignKey({ name, columns, foreignColumns: target });
}

export const CONSENT_STATUSES = ["none", "opted_in", "opted_out"] as const;

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    businessName: text("business_name"),
    /** E.164, e.g. +15550100199. */
    phone: text("phone"),
    /** Always stored lower-case. */
    email: text("email"),
    website: text("website"),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    postalCode: text("postal_code"),
    timeZone: text("time_zone"),
    source: text("source"),
    assignedUserId: uuid("assigned_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    /** Cached from consent_records; the history there is the source of truth. */
    consentStatus: text("consent_status", { enum: CONSENT_STATUSES }).notNull().default("none"),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** When this contact first texted you. Texting first allows conversational replies. */
    firstInboundAt: timestamp("first_inbound_at", { withTimezone: true }),
  },
  (t) => [
    unique("contacts_id_org_uq").on(t.id, t.orgId),
    uniqueIndex("contacts_org_phone_uq").on(t.orgId, t.phone).where(sql`${t.phone} is not null and ${t.deletedAt} is null`),
    index("contacts_org_email_idx").on(t.orgId, t.email),
    index("contacts_org_last_activity_idx").on(t.orgId, t.lastActivityAt.desc()),
    index("contacts_org_created_idx").on(t.orgId, t.createdAt.desc()),
  ],
);

export const contactNotes = pgTable(
  "contact_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    contactId: uuid("contact_id").notNull(),
    body: text("body").notNull(),
    authorUserId: uuid("author_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("contact_notes_contact_idx").on(t.orgId, t.contactId, t.createdAt.desc()),
    sameOrg("contact_notes_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
  ],
);

export const CUSTOM_FIELD_TYPES = ["text", "number", "date", "dropdown", "checkbox"] as const;

export const customFieldDefinitions = pgTable(
  "custom_field_definitions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: text("type", { enum: CUSTOM_FIELD_TYPES }).notNull(),
    /** Choices for dropdown fields. */
    options: jsonb("options").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("custom_field_definitions_id_org_uq").on(t.id, t.orgId), uniqueIndex("custom_field_definitions_org_key_uq").on(t.orgId, t.key)],
);

export const customFieldValues = pgTable(
  "custom_field_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    contactId: uuid("contact_id").notNull(),
    fieldId: uuid("field_id").notNull(),
    /** Text, number, ISO date (YYYY-MM-DD) or boolean, checked against the field type. */
    value: jsonb("value").$type<string | number | boolean>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("custom_field_values_contact_field_uq").on(t.contactId, t.fieldId),
    index("custom_field_values_org_field_idx").on(t.orgId, t.fieldId),
    sameOrg("custom_field_values_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
    sameOrg("custom_field_values_field_fk", [t.fieldId, t.orgId], [customFieldDefinitions.id, customFieldDefinitions.orgId]).onDelete("cascade"),
  ],
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("tags_id_org_uq").on(t.id, t.orgId), uniqueIndex("tags_org_name_uq").on(t.orgId, sql`lower(${t.name})`)],
);

export const contactTags = pgTable(
  "contact_tags",
  {
    orgId: orgId(),
    contactId: uuid("contact_id").notNull(),
    tagId: uuid("tag_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "contact_tags_pk", columns: [t.contactId, t.tagId] }),
    index("contact_tags_tag_idx").on(t.orgId, t.tagId),
    sameOrg("contact_tags_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
    sameOrg("contact_tags_tag_fk", [t.tagId, t.orgId], [tags.id, tags.orgId]).onDelete("cascade"),
  ],
);

export const lists = pgTable(
  "lists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["static", "smart"] }).notNull(),
    /** For smart lists: the saved contact filter. */
    filter: jsonb("filter").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("lists_id_org_uq").on(t.id, t.orgId), uniqueIndex("lists_org_name_uq").on(t.orgId, sql`lower(${t.name})`)],
);

export const listMembers = pgTable(
  "list_members",
  {
    orgId: orgId(),
    listId: uuid("list_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "list_members_pk", columns: [t.listId, t.contactId] }),
    index("list_members_contact_idx").on(t.orgId, t.contactId),
    sameOrg("list_members_list_fk", [t.listId, t.orgId], [lists.id, lists.orgId]).onDelete("cascade"),
    sameOrg("list_members_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
  ],
);

export const pipelines = pgTable(
  "pipelines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("pipelines_id_org_uq").on(t.id, t.orgId)],
);

export const pipelineStages = pgTable(
  "pipeline_stages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    pipelineId: uuid("pipeline_id").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("pipeline_stages_id_org_uq").on(t.id, t.orgId),
    unique("pipeline_stages_id_pipeline_uq").on(t.id, t.pipelineId),
    index("pipeline_stages_pipeline_idx").on(t.pipelineId, t.position),
    sameOrg("pipeline_stages_pipeline_fk", [t.pipelineId, t.orgId], [pipelines.id, pipelines.orgId]).onDelete("cascade"),
  ],
);

export const contactPipelineEntries = pgTable(
  "contact_pipeline_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    contactId: uuid("contact_id").notNull(),
    pipelineId: uuid("pipeline_id").notNull(),
    stageId: uuid("stage_id").notNull(),
    /** Order of the card inside its stage column. */
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("contact_pipeline_entries_contact_pipeline_uq").on(t.contactId, t.pipelineId),
    index("contact_pipeline_entries_stage_idx").on(t.stageId, t.position),
    sameOrg("contact_pipeline_entries_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
    sameOrg("contact_pipeline_entries_pipeline_fk", [t.pipelineId, t.orgId], [pipelines.id, pipelines.orgId]).onDelete("cascade"),
    // The stage must belong to the same pipeline.
    foreignKey({ name: "contact_pipeline_entries_stage_fk", columns: [t.stageId, t.pipelineId], foreignColumns: [pipelineStages.id, pipelineStages.pipelineId] }),
  ],
);

export const TASK_PRIORITIES = ["low", "normal", "high"] as const;

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    contactId: uuid("contact_id"),
    title: text("title").notNull(),
    description: text("description"),
    assigneeId: uuid("assignee_id").references(() => authUsers.id, { onDelete: "set null" }),
    dueAt: timestamp("due_at", { withTimezone: true }),
    priority: text("priority", { enum: TASK_PRIORITIES }).notNull().default("normal"),
    status: text("status", { enum: ["open", "done"] }).notNull().default("open"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("tasks_org_assignee_status_due_idx").on(t.orgId, t.assigneeId, t.status, t.dueAt),
    index("tasks_contact_idx").on(t.orgId, t.contactId),
    sameOrg("tasks_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
  ],
);

export const CONSENT_METHODS = ["web_form", "text_keyword", "texted_first", "verbal", "written", "other", "stop_keyword", "manual_opt_out"] as const;

/** Append-only consent history. contacts.consent_status caches the latest entry. */
export const consentRecords = pgTable(
  "consent_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    contactId: uuid("contact_id").notNull(),
    status: text("status", { enum: ["opted_in", "opted_out"] }).notNull(),
    method: text("method", { enum: CONSENT_METHODS }).notNull(),
    source: text("source"),
    /** The consent wording the person agreed to, if any. */
    wording: text("wording"),
    /** Where the proof is: a form URL, a note, a file name. */
    evidence: text("evidence"),
    recordedByUserId: uuid("recorded_by_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("consent_records_contact_idx").on(t.orgId, t.contactId, t.recordedAt.desc()),
    sameOrg("consent_records_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
  ],
);

/** Pairs you marked "not duplicates", so the review screen stops suggesting them. */
export const duplicateDismissals = pgTable(
  "duplicate_dismissals",
  {
    orgId: orgId(),
    contactA: uuid("contact_a").notNull(),
    contactB: uuid("contact_b").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "duplicate_dismissals_pk", columns: [t.contactA, t.contactB] }),
    sameOrg("duplicate_dismissals_a_fk", [t.contactA, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
    sameOrg("duplicate_dismissals_b_fk", [t.contactB, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
  ],
);

/* ------------------------------------------------------------------ */
/* Stage 3: numbers, inbox, messages, templates, suppressions          */
/* ------------------------------------------------------------------ */

/** Telnyx phone numbers this workspace sends from. */
export const phoneNumbers = pgTable(
  "phone_numbers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    /** E.164. A number belongs to one workspace only. */
    number: text("number").notNull().unique(),
    label: text("label"),
    telnyxNumberId: text("telnyx_number_id"),
    messagingProfileId: text("messaging_profile_id"),
    status: text("status", { enum: ["active", "inactive"] }).notNull().default("active"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("phone_numbers_id_org_uq").on(t.id, t.orgId), index("phone_numbers_org_idx").on(t.orgId)],
);

/** One thread per contact per number. */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    contactId: uuid("contact_id").notNull(),
    phoneNumberId: uuid("phone_number_id").notNull(),
    unreadCount: integer("unread_count").notNull().default(0),
    starred: boolean("starred").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    assignedUserId: uuid("assigned_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessagePreview: text("last_message_preview"),
    lastDirection: text("last_direction", { enum: ["inbound", "outbound"] }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("conversations_id_org_uq").on(t.id, t.orgId),
    unique("conversations_contact_number_uq").on(t.orgId, t.contactId, t.phoneNumberId),
    index("conversations_org_last_idx").on(t.orgId, t.lastMessageAt.desc()),
    sameOrg("conversations_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
    sameOrg("conversations_number_fk", [t.phoneNumberId, t.orgId], [phoneNumbers.id, phoneNumbers.orgId]).onDelete("cascade"),
  ],
);

export const conversationCategories = pgTable(
  "conversation_categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    name: text("name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique("conversation_categories_id_org_uq").on(t.id, t.orgId), uniqueIndex("conversation_categories_name_uq").on(t.orgId, sql`lower(${t.name})`)],
);

export const conversationCategoryLinks = pgTable(
  "conversation_category_links",
  {
    orgId: orgId(),
    conversationId: uuid("conversation_id").notNull(),
    categoryId: uuid("category_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "conversation_category_links_pk", columns: [t.conversationId, t.categoryId] }),
    sameOrg("conversation_category_links_conv_fk", [t.conversationId, t.orgId], [conversations.id, conversations.orgId]).onDelete("cascade"),
    sameOrg("conversation_category_links_cat_fk", [t.categoryId, t.orgId], [conversationCategories.id, conversationCategories.orgId]).onDelete("cascade"),
  ],
);

/** Internal notes, kept apart from messages so a note can never be sent. */
export const conversationNotes = pgTable(
  "conversation_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    conversationId: uuid("conversation_id").notNull(),
    body: text("body").notNull(),
    authorUserId: uuid("author_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("conversation_notes_conv_idx").on(t.orgId, t.conversationId),
    sameOrg("conversation_notes_conv_fk", [t.conversationId, t.orgId], [conversations.id, conversations.orgId]).onDelete("cascade"),
  ],
);

export const messageTemplates = pgTable(
  "message_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    name: text("name").notNull(),
    body: text("body").notNull(),
    category: text("category"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("message_templates_name_uq").on(t.orgId, sql`lower(${t.name})`)],
);

export const MESSAGE_STATUSES = ["queued", "sending", "sent", "delivered", "delivery_unconfirmed", "failed", "received", "blocked"] as const;

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    conversationId: uuid("conversation_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    phoneNumberId: uuid("phone_number_id").notNull(),
    direction: text("direction", { enum: ["inbound", "outbound"] }).notNull(),
    fromNumber: text("from_number").notNull(),
    toNumber: text("to_number").notNull(),
    body: text("body").notNull(),
    segments: integer("segments").notNull().default(1),
    encoding: text("encoding", { enum: ["gsm7", "ucs2"] }).notNull().default("gsm7"),
    status: text("status", { enum: MESSAGE_STATUSES }).notNull(),
    /** Where an outbound message came from. */
    source: text("source", { enum: ["inbox", "auto_reply", "campaign", "workflow", "inbound"] }).notNull(),
    telnyxMessageId: text("telnyx_message_id").unique(),
    idempotencyKey: text("idempotency_key").unique(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    costAmount: text("cost_amount"),
    costCurrency: text("cost_currency"),
    sentByUserId: uuid("sent_by_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("messages_id_org_uq").on(t.id, t.orgId),
    index("messages_conversation_idx").on(t.orgId, t.conversationId, t.createdAt),
    index("messages_outbox_idx").on(t.status, t.nextAttemptAt).where(sql`${t.status} = 'queued'`),
    sameOrg("messages_conversation_fk", [t.conversationId, t.orgId], [conversations.id, conversations.orgId]).onDelete("cascade"),
    sameOrg("messages_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
    sameOrg("messages_number_fk", [t.phoneNumberId, t.orgId], [phoneNumbers.id, phoneNumbers.orgId]).onDelete("cascade"),
  ],
);

/** Every status update Telnyx sent for a message. Append-only. */
export const messageEvents = pgTable(
  "message_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    messageId: uuid("message_id").notNull(),
    status: text("status").notNull(),
    detail: jsonb("detail").notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("message_events_message_idx").on(t.orgId, t.messageId, t.occurredAt),
    sameOrg("message_events_message_fk", [t.messageId, t.orgId], [messages.id, messages.orgId]).onDelete("cascade"),
  ],
);

/**
 * Raw copy of every Telnyx webhook, saved before processing. A system table:
 * the workspace isn't known until the event is read, so the app role has no access.
 */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    telnyxEventId: text("telnyx_event_id").notNull().unique(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
  },
  (t) => [index("webhook_events_pending_idx").on(t.receivedAt).where(sql`${t.processedAt} is null`)],
);

/** Do-not-text list. Nothing but a STOP confirmation is ever sent to these numbers. */
export const suppressions = pgTable(
  "suppressions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    phone: text("phone").notNull(),
    reason: text("reason", { enum: ["stop", "manual", "carrier"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique("suppressions_org_phone_uq").on(t.orgId, t.phone)],
);

/* ------------------------------------------------------------------ */
/* Stage 4: campaigns                                                  */
/* ------------------------------------------------------------------ */

export const CAMPAIGN_STATUSES = ["draft", "scheduled", "sending", "paused", "completed", "cancelled"] as const;

/** A bulk text to a list, tag or pipeline stage. Only consenting contacts get it. */
export const campaigns = pgTable(
  "campaigns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    name: text("name").notNull(),
    body: text("body").notNull(),
    /** Who it goes to: a contact filter limited to a list, tags and/or a pipeline stage. */
    audience: jsonb("audience").$type<Record<string, unknown>>().notNull(),
    /** Number it's sent from. Null = the workspace's default number. */
    phoneNumberId: uuid("phone_number_id"),
    status: text("status", { enum: CAMPAIGN_STATUSES }).notNull().default("draft"),
    /** Why sending stopped by itself (for example the number was turned off). */
    pausedReason: text("paused_reason"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("campaigns_id_org_uq").on(t.id, t.orgId),
    index("campaigns_org_created_idx").on(t.orgId, t.createdAt.desc()),
    index("campaigns_due_idx").on(t.status, t.scheduledAt),
    sameOrg("campaigns_number_fk", [t.phoneNumberId, t.orgId], [phoneNumbers.id, phoneNumbers.orgId]).onDelete("set null"),
  ],
);

export const RECIPIENT_STATUSES = ["pending", "queued", "skipped", "cancelled"] as const;

/** Everyone a campaign was meant for, fixed when it starts: who got it and who was skipped and why. */
export const campaignRecipients = pgTable(
  "campaign_recipients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    campaignId: uuid("campaign_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    status: text("status", { enum: RECIPIENT_STATUSES }).notNull(),
    skipReason: text("skip_reason", { enum: ["no_phone", "opted_out", "no_consent", "deleted"] }),
    messageId: uuid("message_id"),
    queuedAt: timestamp("queued_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("campaign_recipients_campaign_contact_uq").on(t.campaignId, t.contactId),
    index("campaign_recipients_status_idx").on(t.campaignId, t.status),
    index("campaign_recipients_queued_idx").on(t.orgId, t.queuedAt),
    sameOrg("campaign_recipients_campaign_fk", [t.campaignId, t.orgId], [campaigns.id, campaigns.orgId]).onDelete("cascade"),
    sameOrg("campaign_recipients_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
    sameOrg("campaign_recipients_message_fk", [t.messageId, t.orgId], [messages.id, messages.orgId]).onDelete("set null"),
  ],
);

/* ------------------------------------------------------------------ */
/* Stage 5: workflows                                                  */
/* ------------------------------------------------------------------ */

export const WORKFLOW_STATUSES = ["draft", "active", "paused"] as const;

/** A workflow: the draft you edit, and the published version that runs. */
export const workflows = pgTable(
  "workflows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    name: text("name").notNull(),
    status: text("status", { enum: WORKFLOW_STATUSES }).notNull().default("draft"),
    /** The graph being edited. Runs use a published version, never the draft. */
    draft: jsonb("draft").$type<Record<string, unknown>>().notNull(),
    /** Copied from the published version, so new events find matching workflows quickly. */
    triggerKind: text("trigger_kind"),
    currentVersionId: uuid("current_version_id"),
    createdByUserId: uuid("created_by_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("workflows_id_org_uq").on(t.id, t.orgId),
    index("workflows_org_trigger_idx").on(t.orgId, t.status, t.triggerKind),
  ],
);

/** Every published graph, kept so running contacts finish on the version they started. */
export const workflowVersions = pgTable(
  "workflow_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    workflowId: uuid("workflow_id").notNull(),
    version: integer("version").notNull(),
    graph: jsonb("graph").$type<Record<string, unknown>>().notNull(),
    publishedByUserId: uuid("published_by_user_id").references(() => authUsers.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("workflow_versions_id_org_uq").on(t.id, t.orgId),
    uniqueIndex("workflow_versions_workflow_version_uq").on(t.workflowId, t.version),
    sameOrg("workflow_versions_workflow_fk", [t.workflowId, t.orgId], [workflows.id, workflows.orgId]).onDelete("cascade"),
  ],
);

export const RUN_STATUSES = ["active", "completed", "failed", "cancelled"] as const;
export const WAITING_FOR = ["delay", "reply", "send_hours", "retry"] as const;

/** One contact going through one workflow version. State lives here, so waits survive restarts. */
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    workflowId: uuid("workflow_id").notNull(),
    versionId: uuid("version_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    status: text("status", { enum: RUN_STATUSES }).notNull().default("active"),
    /** The step to run next (or the one being waited on). Null = finished. */
    nodeId: text("node_id"),
    waitingFor: text("waiting_for", { enum: WAITING_FOR }),
    /** When the worker should look at this run again. */
    wakeAt: timestamp("wake_at", { withTimezone: true }),
    /** For wait-for-reply: when waiting started and when it gives up. */
    waitStartedAt: timestamp("wait_started_at", { withTimezone: true }),
    waitUntil: timestamp("wait_until", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    /** What started it, so the same event can't start it twice. */
    eventKey: text("event_key").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("workflow_runs_id_org_uq").on(t.id, t.orgId),
    uniqueIndex("workflow_runs_event_uq").on(t.workflowId, t.eventKey),
    // A contact is in a workflow at most once at a time.
    uniqueIndex("workflow_runs_one_active_uq").on(t.workflowId, t.contactId).where(sql`${t.status} = 'active'`),
    index("workflow_runs_due_idx").on(t.wakeAt).where(sql`${t.status} = 'active'`),
    index("workflow_runs_list_idx").on(t.workflowId, t.startedAt.desc()),
    index("workflow_runs_contact_idx").on(t.orgId, t.contactId, t.status),
    sameOrg("workflow_runs_workflow_fk", [t.workflowId, t.orgId], [workflows.id, workflows.orgId]).onDelete("cascade"),
    sameOrg("workflow_runs_version_fk", [t.versionId, t.orgId], [workflowVersions.id, workflowVersions.orgId]).onDelete("cascade"),
    sameOrg("workflow_runs_contact_fk", [t.contactId, t.orgId], [contacts.id, contacts.orgId]).onDelete("cascade"),
  ],
);

/** What each run did, step by step (the execution history). Insert-only. */
export const workflowRunSteps = pgTable(
  "workflow_run_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    runId: uuid("run_id").notNull(),
    nodeId: text("node_id").notNull(),
    nodeType: text("node_type").notNull(),
    outcome: text("outcome", { enum: ["done", "skipped", "waiting", "failed"] }).notNull(),
    detail: text("detail"),
    createdAt: createdAt(),
  },
  (t) => [
    index("workflow_run_steps_run_idx").on(t.runId, t.createdAt),
    sameOrg("workflow_run_steps_run_fk", [t.runId, t.orgId], [workflowRuns.id, workflowRuns.orgId]).onDelete("cascade"),
  ],
);

/** In-app notices (from "Notify me" steps). */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    link: text("link"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_org_created_idx").on(t.orgId, t.createdAt.desc())],
);

export const authSchema = {
  user: authUsers,
  session: authSessions,
  account: authAccounts,
  verification: authVerifications,
  twoFactor: authTwoFactors,
};
