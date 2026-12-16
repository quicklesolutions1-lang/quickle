import { z } from "zod";

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const RECOVERY_CODE_COUNT = 10;

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
  .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`);

export const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address.").max(254);

/** Recovery codes look like ABCDE-FGHJK. Input is forgiving about case and spaces. */
export const recoveryCodeSchema = z
  .string()
  .transform((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, ""))
  .pipe(z.string().length(10, "A recovery code has 10 letters and numbers."));

export const recoverAccountSchema = z.object({
  email: emailSchema,
  code: recoveryCodeSchema,
  newPassword: passwordSchema,
});
export type RecoverAccountInput = z.input<typeof recoverAccountSchema>;

export const regenerateRecoveryCodesSchema = z.object({
  password: z.string().min(1, "Enter your password.").max(PASSWORD_MAX_LENGTH),
});

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export function isValidTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(1, "Enter a workspace name.").max(120),
  timeZone: z.string().refine(isValidTimeZone, "Choose a valid time zone."),
  businessLegalName: optionalText(200),
  businessWebsite: optionalText(300),
  businessPhone: optionalText(40),
  businessEmail: z
    .union([z.literal(""), emailSchema])
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  businessAddress: optionalText(400),
  businessDescription: optionalText(600),
});
export type UpdateWorkspaceInput = z.input<typeof updateWorkspaceSchema>;

export const activityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.iso.datetime({ offset: true }).optional(),
});

/** Shapes returned by the API (shared by the browser and the server). */
export interface Workspace {
  id: string;
  name: string;
  slug: string;
  timeZone: string;
  businessLegalName: string | null;
  businessWebsite: string | null;
  businessPhone: string | null;
  businessEmail: string | null;
  businessAddress: string | null;
  businessDescription: string | null;
}

export interface Me {
  user: { id: string; name: string; email: string; twoFactorEnabled: boolean };
  workspace: Workspace;
  role: "owner" | "admin" | "employee";
  recoveryCodesRemaining: number;
}

export interface ActivityEntry {
  id: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  details: Record<string, unknown>;
  actorName: string | null;
  ipAddress: string | null;
  createdAt: string;
}

/** Plain-English descriptions for activity log actions. */
export const ACTIVITY_LABELS: Record<string, string> = {
  "account.created": "Owner account created",
  "auth.sign_in": "Signed in",
  "auth.sign_in_failed": "Failed sign-in attempt",
  "auth.sign_out": "Signed out",
  "auth.sign_out_everywhere": "Signed out on all devices",
  "auth.password_changed": "Password changed",
  "auth.password_recovered": "Password reset with a recovery code",
  "auth.two_factor_enabled": "Two-step login turned on",
  "auth.two_factor_disabled": "Two-step login turned off",
  "auth.recovery_codes_generated": "New recovery codes created",
  "account.profile_updated": "Profile updated",
  "workspace.updated": "Business details updated",
  "contacts.imported": "Contacts imported from CSV",
  "contacts.exported": "Contacts exported to CSV",
  "contacts.bulk_action": "Bulk change to contacts",
  "contacts.merged": "Duplicate contacts merged",
  "contact.created": "Contact created",
  "contact.updated": "Contact updated",
  "contact.form_submitted": "Sent the website form",
  "contact.deleted": "Contact deleted",
  "contact.restored": "Contact restored",
  "contact.note_added": "Note added to a contact",
  "contact.consent_opted_in": "Consent recorded",
  "contact.consent_opted_out": "Contact opted out",
  "contact.stage_changed": "Pipeline stage changed",
  "contact.task_created": "Task created",
  "contact.task_completed": "Task completed",
  "tag.created": "Tag created",
  "tag.renamed": "Tag renamed",
  "tag.deleted": "Tag deleted",
  "list.created": "List created",
  "list.updated": "List updated",
  "list.deleted": "List deleted",
  "custom_field.created": "Custom field created",
  "custom_field.updated": "Custom field updated",
  "custom_field.deleted": "Custom field deleted",
  "pipeline.created": "Pipeline created",
  "pipeline.updated": "Pipeline updated",
  "pipeline.deleted": "Pipeline deleted",
  "template.created": "Message template created",
  "template.deleted": "Message template deleted",
  "number.added": "Phone number added",
  "number.updated": "Phone number changed",
  "number.removed": "Phone number removed",
  "inbox.category_created": "Inbox category created",
  "campaign.created": "Campaign created",
  "campaign.updated": "Campaign changed",
  "campaign.launched": "Campaign started",
  "campaign.scheduled": "Campaign scheduled",
  "campaign.paused": "Campaign paused",
  "campaign.resumed": "Campaign resumed",
  "campaign.cancelled": "Campaign cancelled",
  "campaign.deleted": "Campaign deleted",
  "workflow.created": "Workflow created",
  "workflow.updated": "Workflow saved",
  "workflow.activated": "Workflow turned on",
  "workflow.paused": "Workflow paused",
  "workflow.resumed": "Workflow resumed",
  "workflow.runs_stopped": "Workflow runs stopped",
  "workflow.version_restored": "Older workflow version restored",
  "workflow.deleted": "Workflow deleted",
  "messaging.send_schedule_updated": "Weekly send schedule changed",
  "messaging.keyword_replies_updated": "Automatic STOP/HELP/START replies changed",
};
