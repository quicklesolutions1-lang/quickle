import { z } from "zod";
import { normalizePhone } from "./phone.js";
import { isValidTimeZone } from "./schemas.js";

export const CONSENT_STATUS_LABELS = {
  none: "No consent recorded",
  opted_in: "Opted in",
  opted_out: "Opted out",
} as const;
export type ConsentStatus = keyof typeof CONSENT_STATUS_LABELS;

export const CONSENT_METHOD_LABELS = {
  web_form: "Web form",
  text_keyword: "Texted a keyword to join",
  texted_first: "Texted you first",
  verbal: "Said yes verbally",
  written: "Signed or written consent",
  other: "Other",
  stop_keyword: "Replied STOP",
  manual_opt_out: "Asked to stop (recorded by you)",
} as const;
export type ConsentMethod = keyof typeof CONSENT_METHOD_LABELS;
export const OPT_IN_METHODS = ["web_form", "text_keyword", "texted_first", "verbal", "written", "other"] as const;

export const CUSTOM_FIELD_TYPE_LABELS = {
  text: "Text",
  number: "Number",
  date: "Date",
  dropdown: "Dropdown",
  checkbox: "Checkbox",
} as const;
export type CustomFieldType = keyof typeof CUSTOM_FIELD_TYPE_LABELS;

const uuid = z.uuid();

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export const phoneInputSchema = z
  .string()
  .trim()
  .max(40)
  .transform((v, ctx) => {
    if (v === "") return null;
    const n = normalizePhone(v);
    if (!n) {
      ctx.addIssue({ code: "custom", message: "That isn't a valid phone number." });
      return z.NEVER;
    }
    return n;
  })
  .nullable()
  .optional();

export const emailInputSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .transform((v, ctx) => {
    if (v === "") return null;
    if (!z.email().safeParse(v).success) {
      ctx.addIssue({ code: "custom", message: "That isn't a valid email address." });
      return z.NEVER;
    }
    return v;
  })
  .nullable()
  .optional();

/** A custom field value as sent by the browser; checked against the field's type on the server. */
export const customFieldValueSchema = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]);

export const STANDARD_FIELDS = {
  firstName: "First name",
  lastName: "Last name",
  businessName: "Business name",
  phone: "Phone",
  email: "Email",
  website: "Website",
  address: "Address",
  city: "City",
  state: "State",
  postalCode: "ZIP / postal code",
  timeZone: "Time zone",
  source: "Source",
} as const;
export type StandardField = keyof typeof STANDARD_FIELDS;

export const contactFieldsSchema = z.object({
  firstName: optText(100),
  lastName: optText(100),
  businessName: optText(200),
  phone: phoneInputSchema,
  email: emailInputSchema,
  website: optText(300),
  address: optText(300),
  city: optText(100),
  state: optText(100),
  postalCode: optText(20),
  timeZone: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : v))
    .refine((v) => v === null || isValidTimeZone(v), "Choose a valid time zone.")
    .nullable()
    .optional(),
  source: optText(100),
  /** field id → value; null clears the value. */
  customFields: z.record(z.string(), customFieldValueSchema).optional(),
});

export const createContactSchema = contactFieldsSchema
  .extend({ tagIds: z.array(uuid).max(50).optional() })
  .refine((c) => !!(c.firstName || c.lastName || c.businessName || c.phone || c.email), {
    message: "Enter at least a name, business, phone or email.",
  });
export type CreateContactInput = z.input<typeof createContactSchema>;

export const updateContactSchema = contactFieldsSchema.partial();
export type UpdateContactInput = z.input<typeof updateContactSchema>;

/* ------------------------------ Filtering ------------------------------ */

export const CUSTOM_FILTER_OPS = ["equals", "contains", "is_empty", "is_not_empty", "greater_than", "less_than"] as const;

export const contactFilterSchema = z.object({
  search: z.string().trim().max(200).optional(),
  /** Contact must have every one of these tags. */
  tagIds: z.array(uuid).max(20).optional(),
  /** Contact must have none of these tags. */
  excludeTagIds: z.array(uuid).max(20).optional(),
  /** Member of this list (static or smart). */
  listId: uuid.optional(),
  consentStatus: z.enum(["none", "opted_in", "opted_out"]).optional(),
  assignedToMe: z.boolean().optional(),
  hasPhone: z.boolean().optional(),
  hasEmail: z.boolean().optional(),
  source: z.string().trim().max(100).optional(),
  pipelineId: uuid.optional(),
  stageId: uuid.optional(),
  createdFrom: z.iso.date().optional(),
  createdTo: z.iso.date().optional(),
  customFields: z
    .array(z.object({ fieldId: uuid, op: z.enum(CUSTOM_FILTER_OPS), value: z.string().max(200).optional() }))
    .max(10)
    .optional(),
  /** Show the recycle bin instead of live contacts. */
  deleted: z.boolean().optional(),
});
export type ContactFilter = z.infer<typeof contactFilterSchema>;

export const CONTACT_SORTS = {
  last_activity: "Recent activity",
  created_desc: "Newest first",
  created_asc: "Oldest first",
  name: "Name (A–Z)",
  business: "Business (A–Z)",
} as const;
export type ContactSort = keyof typeof CONTACT_SORTS;

export const PAGE_SIZE = 50;

export const listContactsSchema = z.object({
  filter: contactFilterSchema.default({}),
  sort: z.enum(Object.keys(CONTACT_SORTS) as [ContactSort, ...ContactSort[]]).default("last_activity"),
  page: z.number().int().min(1).max(100_000).default(1),
  pageSize: z.number().int().min(1).max(200).default(PAGE_SIZE),
});
export type ListContactsInput = z.input<typeof listContactsSchema>;

/* ------------------------------ Bulk actions ------------------------------ */

/** Either specific contacts, or every contact matching a filter. */
export const selectionSchema = z.union([
  z.object({ ids: z.array(uuid).min(1).max(10_000) }),
  z.object({ filter: contactFilterSchema }),
]);
export type Selection = z.infer<typeof selectionSchema>;

export const bulkActionSchema = z.object({
  selection: selectionSchema,
  action: z.discriminatedUnion("type", [
    z.object({ type: z.literal("add_tags"), tagIds: z.array(uuid).min(1).max(20) }),
    z.object({ type: z.literal("remove_tags"), tagIds: z.array(uuid).min(1).max(20) }),
    z.object({ type: z.literal("add_to_list"), listId: uuid }),
    z.object({ type: z.literal("remove_from_list"), listId: uuid }),
    z.object({ type: z.literal("assign"), toMe: z.boolean() }),
    z.object({ type: z.literal("set_field"), field: z.enum(["source", "timeZone", "city", "state"]), value: z.string().trim().max(200) }),
    z.object({ type: z.literal("set_custom_field"), fieldId: uuid, value: customFieldValueSchema }),
    z.object({ type: z.literal("set_stage"), pipelineId: uuid, stageId: uuid }),
    z.object({
      type: z.literal("record_consent"),
      method: z.enum(OPT_IN_METHODS),
      evidence: z.string().trim().min(5, "Describe where the proof of consent is.").max(1000),
      wording: z.string().trim().max(1000).optional(),
    }),
    z.object({ type: z.literal("delete") }),
    z.object({ type: z.literal("restore") }),
  ]),
});
export type BulkActionInput = z.input<typeof bulkActionSchema>;

/* ------------------------------ Other inputs ------------------------------ */

export const nameSchema = z.string().trim().min(1, "Enter a name.").max(100);

export const tagInputSchema = z.object({ name: nameSchema });
export const listInputSchema = z.object({
  name: nameSchema,
  kind: z.enum(["static", "smart"]),
  filter: contactFilterSchema.optional(),
});
export const listUpdateSchema = z.object({ name: nameSchema.optional(), filter: contactFilterSchema.optional() });

export const customFieldInputSchema = z.object({
  label: z.string().trim().min(1, "Enter a label.").max(80),
  type: z.enum(["text", "number", "date", "dropdown", "checkbox"]),
  options: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
});
export const customFieldUpdateSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  options: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  position: z.number().int().min(0).optional(),
});

export const noteInputSchema = z.object({ body: z.string().trim().min(1, "Write something first.").max(10_000) });

export const consentInputSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("opted_in"),
    method: z.enum(OPT_IN_METHODS),
    source: z.string().trim().max(200).optional(),
    wording: z.string().trim().max(1000).optional(),
    evidence: z.string().trim().min(5, "Describe where the proof of consent is.").max(1000),
  }),
  z.object({
    status: z.literal("opted_out"),
    evidence: z.string().trim().max(1000).optional(),
  }),
]);
export type ConsentInput = z.input<typeof consentInputSchema>;

export const pipelineInputSchema = z.object({
  name: nameSchema,
  stages: z.array(nameSchema).min(1, "Add at least one stage.").max(30).optional(),
});
export const stageInputSchema = z.object({ name: nameSchema });
export const reorderSchema = z.object({ ids: z.array(uuid).min(1).max(100) });
export const deleteStageSchema = z.object({ moveToStageId: uuid.optional() });

export const moveEntrySchema = z.object({
  stageId: uuid,
  /** Put the card before this one; omit to put it at the end of the column. */
  beforeEntryId: uuid.nullable().optional(),
});
export const addToPipelineSchema = z.object({ contactId: uuid, stageId: uuid });

export const taskInputSchema = z.object({
  title: z.string().trim().min(1, "Enter a title.").max(300),
  description: z.string().trim().max(5000).nullable().optional(),
  contactId: uuid.nullable().optional(),
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  assignToMe: z.boolean().optional(),
});
export const taskUpdateSchema = taskInputSchema.partial().extend({ status: z.enum(["open", "done"]).optional() });
export const TASK_VIEWS = { open: "Open", due_today: "Due today", overdue: "Overdue", upcoming: "Upcoming", done: "Done" } as const;
export type TaskView = keyof typeof TASK_VIEWS;
export const taskQuerySchema = z.object({
  view: z.enum(["open", "due_today", "overdue", "upcoming", "done"]).default("open"),
  contactId: uuid.optional(),
  /** The viewer's time zone, for "today". */
  timeZone: z.string().refine(isValidTimeZone).optional(),
});

/* ------------------------------ Import ------------------------------ */

export const IMPORT_MAX_ROWS = 50_000;
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;

/** What a CSV column maps to: a standard field, a custom field, tags, or nothing. */
export const importTargetSchema = z.union([
  z.enum(Object.keys(STANDARD_FIELDS) as [StandardField, ...StandardField[]]),
  z.literal("fullName"),
  z.literal("tags"),
  z.literal("skip"),
  z.string().regex(/^custom:[0-9a-f-]{36}$/),
]);
export type ImportTarget = z.infer<typeof importTargetSchema>;

export const importSchema = z.object({
  csv: z.string().min(1, "The file is empty.").max(IMPORT_MAX_BYTES, "The file is larger than 20 MB."),
  /** One target per column, in column order. */
  mapping: z.array(importTargetSchema).min(1).max(200),
  /** Existing contact with the same phone (or email): skip the row, or update the contact. */
  onDuplicate: z.enum(["skip", "update"]).default("skip"),
  tagIds: z.array(uuid).max(20).default([]),
  listId: uuid.nullable().optional(),
  source: z.string().trim().max(100).optional(),
  /** Check the file and report problems without saving anything. */
  dryRun: z.boolean().default(false),
});
export type ImportInput = z.input<typeof importSchema>;

export const mergeSchema = z.object({
  primaryId: uuid,
  otherIds: z.array(uuid).min(1).max(20),
  /** For each standard field, which contact's value to keep. Defaults to primary, then the first non-empty. */
  fieldSources: z.record(z.string(), uuid).optional(),
});
export const dismissDuplicateSchema = z.object({ contactIds: z.array(uuid).min(2).max(20) });

/* ------------------------------ Output shapes ------------------------------ */

export interface TagSummary {
  id: string;
  name: string;
  contactCount: number;
}

export interface ContactSummary {
  id: string;
  firstName: string | null;
  lastName: string | null;
  businessName: string | null;
  phone: string | null;
  email: string | null;
  source: string | null;
  consentStatus: ConsentStatus;
  assignedToMe: boolean;
  tags: { id: string; name: string }[];
  lastActivityAt: string;
  createdAt: string;
  deletedAt: string | null;
}

export interface ContactPage {
  contacts: ContactSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CustomFieldDefinition {
  id: string;
  key: string;
  label: string;
  type: CustomFieldType;
  options: string[];
  position: number;
}

export interface ContactDetail extends ContactSummary {
  website: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  timeZone: string | null;
  customFields: Record<string, string | number | boolean>;
  lists: { id: string; name: string }[];
  pipelines: { entryId: string; pipelineId: string; pipelineName: string; stageId: string; stageName: string }[];
  updatedAt: string;
}

export interface NoteEntry {
  id: string;
  body: string;
  authorName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConsentEntry {
  id: string;
  status: "opted_in" | "opted_out";
  method: ConsentMethod;
  source: string | null;
  wording: string | null;
  evidence: string | null;
  recordedByName: string | null;
  recordedAt: string;
}

export interface TimelineEntry {
  id: string;
  action: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface ListSummary {
  id: string;
  name: string;
  kind: "static" | "smart";
  filter: ContactFilter | null;
  contactCount: number;
  createdAt: string;
}

export interface PipelineStage {
  id: string;
  name: string;
  position: number;
  count: number;
}

export interface PipelineSummary {
  id: string;
  name: string;
  position: number;
  stages: PipelineStage[];
}

export interface BoardCard {
  entryId: string;
  contactId: string;
  stageId: string;
  position: number;
  name: string;
  businessName: string | null;
  phone: string | null;
  assignedToMe: boolean;
  tags: { id: string; name: string }[];
}

export interface TaskEntry {
  id: string;
  title: string;
  description: string | null;
  contactId: string | null;
  contactName: string | null;
  dueAt: string | null;
  priority: "low" | "normal" | "high";
  status: "open" | "done";
  assignedToMe: boolean;
  completedAt: string | null;
  createdAt: string;
}

export interface ImportRowError {
  /** 1-based row number in the file, counting the header as row 1. */
  row: number;
  column: string | null;
  message: string;
}

export interface ImportResult {
  dryRun: boolean;
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: ImportRowError[];
  /** Rows skipped because the contact already exists (with onDuplicate = skip). */
  skippedRows: { row: number; reason: string }[];
}

export interface DuplicateGroup {
  reason: "email" | "phone" | "name";
  key: string;
  contacts: ContactDetail[];
}

/** Display name for a contact: "First Last", else business, else phone, else email. */
export function contactDisplayName(c: { firstName: string | null; lastName: string | null; businessName: string | null; phone: string | null; email: string | null }) {
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ").trim();
  return name || c.businessName || c.phone || c.email || "Unnamed contact";
}

/** Plain-English labels for contact timeline events. */
export const CONTACT_EVENT_LABELS: Record<string, string> = {
  "contact.created": "Contact created",
  "contact.imported": "Imported from CSV",
  "contact.updated": "Details updated",
  "contact.deleted": "Moved to Recently deleted",
  "contact.restored": "Restored",
  "contact.merged": "Merged with a duplicate",
  "contact.tagged": "Tags added",
  "contact.untagged": "Tags removed",
  "contact.list_added": "Added to a list",
  "contact.list_removed": "Removed from a list",
  "contact.stage_changed": "Pipeline stage changed",
  "contact.pipeline_removed": "Removed from a pipeline",
  "contact.note_added": "Note added",
  "contact.task_created": "Task created",
  "contact.task_completed": "Task completed",
  "contact.consent_opted_in": "Consent recorded (opted in)",
  "contact.consent_opted_out": "Opted out",
  "contact.assigned": "Assignment changed",
};
