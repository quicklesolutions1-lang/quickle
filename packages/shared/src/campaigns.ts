import { z } from "zod";
import { MESSAGE_MAX } from "./sms.js";

/* ------------------------------ Weekly send schedule ------------------------------ */

/** Monday first, the way the schedule is shown. */
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

/**
 * Campaign texts only go out between these times (the workspace's time zone).
 * Texting outside 8 AM to 9 PM breaks the quiet-hours rules many US states have.
 */
export const EARLIEST_SEND = "08:00";
export const LATEST_SEND = "21:00";
export const DAILY_LIMIT_MAX = 10_000;

export interface DaySchedule {
  enabled: boolean;
  /** "HH:MM", 24-hour. */
  start: string;
  end: string;
  /** Campaign texts per day, across all campaigns. */
  dailyLimit: number;
}
export type SendSchedule = Record<Weekday, DaySchedule>;

export const DEFAULT_SEND_SCHEDULE: SendSchedule = {
  mon: { enabled: true, start: "09:00", end: "18:00", dailyLimit: 200 },
  tue: { enabled: true, start: "09:00", end: "18:00", dailyLimit: 200 },
  wed: { enabled: true, start: "09:00", end: "18:00", dailyLimit: 200 },
  thu: { enabled: true, start: "09:00", end: "18:00", dailyLimit: 200 },
  fri: { enabled: true, start: "09:00", end: "18:00", dailyLimit: 200 },
  sat: { enabled: false, start: "10:00", end: "14:00", dailyLimit: 100 },
  sun: { enabled: false, start: "10:00", end: "14:00", dailyLimit: 100 },
};

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.");

const dayScheduleSchema = z
  .object({
    enabled: z.boolean(),
    start: hhmm,
    end: hhmm,
    dailyLimit: z.number().int().min(1, "Allow at least 1 text a day.").max(DAILY_LIMIT_MAX, `Keep it at ${DAILY_LIMIT_MAX.toLocaleString()} or fewer.`),
  })
  .refine((d) => d.start < d.end, { message: "The end time must be after the start time.", path: ["end"] })
  .refine((d) => d.start >= EARLIEST_SEND, { message: "Start at 8:00 AM or later (quiet hours).", path: ["start"] })
  .refine((d) => d.end <= LATEST_SEND, { message: "End by 9:00 PM (quiet hours).", path: ["end"] });

export const sendScheduleSchema = z.object(Object.fromEntries(WEEKDAYS.map((d) => [d, dayScheduleSchema])) as Record<Weekday, typeof dayScheduleSchema>);

/** A stored schedule, filled in with defaults for anything missing or invalid. */
export function readSendSchedule(raw: unknown): SendSchedule {
  const out = { ...DEFAULT_SEND_SCHEDULE };
  if (raw && typeof raw === "object") {
    for (const d of WEEKDAYS) {
      const parsed = dayScheduleSchema.safeParse((raw as Record<string, unknown>)[d]);
      if (parsed.success) out[d] = parsed.data;
    }
  }
  return out;
}

export function minutesOf(time: string) {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

/** "09:00" → "9:00 AM". */
export function formatClock(time: string) {
  const [h, m] = time.split(":").map(Number) as [number, number];
  const suffix = h >= 12 ? "PM" : "AM";
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${suffix}`;
}

/* ------------------------------ Campaigns ------------------------------ */

export const CAMPAIGN_STATUS_LABELS = {
  draft: "Draft",
  scheduled: "Scheduled",
  sending: "Sending",
  paused: "Paused",
  completed: "Completed",
  cancelled: "Cancelled",
} as const;
export type CampaignStatus = keyof typeof CAMPAIGN_STATUS_LABELS;

export const SKIP_REASON_LABELS = {
  no_phone: "No phone number",
  opted_out: "Opted out",
  no_consent: "No consent yet",
  deleted: "Contact deleted",
} as const;
export type SkipReason = keyof typeof SKIP_REASON_LABELS;

const uuid = z.uuid();

/** Who a campaign goes to. Pick a list, tags and/or a pipeline stage; contacts must match all of them. */
export const campaignAudienceSchema = z
  .object({
    listId: uuid.optional(),
    tagIds: z.array(uuid).max(20).optional(),
    pipelineId: uuid.optional(),
    stageId: uuid.optional(),
  })
  .refine((a) => !!(a.listId || a.tagIds?.length || a.stageId || a.pipelineId), { message: "Choose a list, a tag or a pipeline stage." });
export type CampaignAudience = z.infer<typeof campaignAudienceSchema>;

export const campaignInputSchema = z.object({
  name: z.string().trim().min(1, "Give the campaign a name.").max(120),
  body: z.string().trim().min(1, "Write the message.").max(MESSAGE_MAX, `Keep it under ${MESSAGE_MAX} characters.`),
  audience: campaignAudienceSchema,
  phoneNumberId: uuid.nullable().optional(),
});
export type CampaignInput = z.infer<typeof campaignInputSchema>;

export const campaignLaunchSchema = z.object({
  /** Null or missing: start now (within the send schedule). */
  scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
});

export const recipientQuerySchema = z.object({
  status: z.enum(["all", "sent", "delivered", "failed", "waiting", "skipped", "replied", "opted_out"]).default("all"),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});
export type RecipientView = z.infer<typeof recipientQuerySchema>["status"];

export interface AudiencePreview {
  /** Contacts matching the audience. */
  total: number;
  /** Who will get the text. */
  eligible: number;
  skipped: Record<Exclude<SkipReason, "deleted">, number>;
}

export interface CampaignStats {
  recipients: number;
  skipped: number;
  /** Not sent yet: waiting for the send schedule. */
  waiting: number;
  sent: number;
  delivered: number;
  failed: number;
  replied: number;
  optedOut: number;
}

export interface CampaignSummary {
  id: string;
  name: string;
  body: string;
  status: CampaignStatus;
  audience: CampaignAudience;
  /** Plain description, e.g. "List: Roofers · Tag: hot". */
  audienceLabel: string;
  phoneNumberId: string | null;
  fromNumber: string | null;
  pausedReason: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  stats: CampaignStats;
}

export interface CampaignDetail extends CampaignSummary {
  /** Is the send schedule open right now, and when it opens next (ISO), in the workspace's time zone. */
  window: { openNow: boolean; nextOpenAt: string | null; timeZone: string };
}

export interface RecipientEntry {
  id: string;
  contactId: string;
  name: string;
  phone: string | null;
  status: "waiting" | "sent" | "delivered" | "failed" | "skipped" | "cancelled";
  detail: string | null;
  replied: boolean;
  optedOut: boolean;
  at: string | null;
}
