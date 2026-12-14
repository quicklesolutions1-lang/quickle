import { z } from "zod";
import { formatPhone } from "./phone.js";

/* ------------------------------ Segments ------------------------------ */

// The GSM 03.38 basic character set. Each costs one of 160 slots.
const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
// Extension characters take two slots each.
const GSM_EXTENDED = "^{}\\[~]|€\f";
const BASIC = new Set(GSM_BASIC);
const EXTENDED = new Set(GSM_EXTENDED);

export interface SegmentInfo {
  encoding: "gsm7" | "ucs2";
  /** Characters as the phone network counts them. */
  units: number;
  segments: number;
  /** Units per segment for this message (160/153 or 70/67). */
  perSegment: number;
  /** Units left before another segment is added. */
  remaining: number;
  /** Characters that forced the longer-cost encoding, e.g. emoji or curly quotes. */
  unicodeChars: string[];
}

/** How many SMS segments a text costs. Emoji and curly quotes switch to the 70-character encoding. */
export function countSegments(text: string): SegmentInfo {
  let gsmUnits = 0;
  const unicodeChars: string[] = [];
  for (const ch of text) {
    if (BASIC.has(ch)) gsmUnits += 1;
    else if (EXTENDED.has(ch)) gsmUnits += 2;
    else if (!unicodeChars.includes(ch)) unicodeChars.push(ch);
  }
  if (unicodeChars.length === 0) {
    const single = gsmUnits <= 160;
    const perSegment = single ? 160 : 153;
    const segments = gsmUnits === 0 ? 0 : Math.ceil(gsmUnits / perSegment);
    return { encoding: "gsm7", units: gsmUnits, segments, perSegment, remaining: segments === 0 ? 160 : segments * perSegment - gsmUnits, unicodeChars };
  }
  // UCS-2 counts UTF-16 code units: most emoji take two.
  const units = text.length;
  const single = units <= 70;
  const perSegment = single ? 70 : 67;
  const segments = Math.ceil(units / perSegment);
  return { encoding: "ucs2", units, segments, perSegment, remaining: segments * perSegment - units, unicodeChars };
}

/* ------------------------------ Keywords ------------------------------ */

export const STOP_KEYWORDS = ["STOP", "STOPALL", "STOP ALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "OPT OUT", "REVOKE"] as const;
export const START_KEYWORDS = ["START", "UNSTOP", "SUBSCRIBE", "OPTIN", "OPT IN"] as const;
export const HELP_KEYWORDS = ["HELP", "INFO"] as const;

/** A whole-message keyword (case, spaces and punctuation ignored). "Stop by tomorrow" is not STOP. */
export function detectKeyword(text: string): "stop" | "start" | "help" | null {
  const t = text.trim().toUpperCase().replace(/[.!?,'"\s]+$/g, "").replace(/^[.!?,'"\s]+/g, "").replace(/\s+/g, " ");
  if ((STOP_KEYWORDS as readonly string[]).includes(t)) return "stop";
  if ((START_KEYWORDS as readonly string[]).includes(t)) return "start";
  if ((HELP_KEYWORDS as readonly string[]).includes(t)) return "help";
  return null;
}

/** How people reach you for help: your business email, else your business phone. */
export function supportContactOf(org: { businessEmail?: string | null; businessPhone?: string | null } | null | undefined) {
  if (org?.businessEmail) return org.businessEmail;
  if (org?.businessPhone) return formatPhone(org.businessPhone);
  return null;
}

/**
 * Quickle's default keyword replies. Carriers require the HELP reply to say how
 * to reach you, so it includes your business email or phone when you've added one.
 */
export function defaultKeywordReplies(business: string, supportContact?: string | null) {
  return {
    help: supportContact
      ? `${business}: For help, contact ${supportContact}. Msg & data rates may apply. Reply STOP to opt out.`
      : `${business}: Reply STOP to stop receiving texts. Msg & data rates may apply.`,
    stop: `${business}: You're unsubscribed and won't receive more texts. Reply START to resubscribe.`,
    start: `${business}: You're subscribed again. Reply STOP to stop, HELP for help. Msg & data rates may apply.`,
  };
}

/* ------------------------------ Merge fields ------------------------------ */

export const MERGE_FIELDS = {
  first_name: "First name",
  last_name: "Last name",
  full_name: "Full name",
  business_name: "Their business",
  my_business: "Your business",
} as const;
export type MergeField = keyof typeof MERGE_FIELDS;

/** Fill {{first_name}} and friends. Unknown fields stay as written; missing values become empty. */
export function renderTemplate(
  body: string,
  values: { firstName?: string | null; lastName?: string | null; businessName?: string | null; myBusiness?: string | null },
) {
  const map: Record<MergeField, string> = {
    first_name: values.firstName ?? "",
    last_name: values.lastName ?? "",
    full_name: [values.firstName, values.lastName].filter(Boolean).join(" "),
    business_name: values.businessName ?? "",
    my_business: values.myBusiness ?? "",
  };
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, key: string) => (key in map ? map[key as MergeField] : m)).replace(/[ \t]{2,}/g, " ");
}

/** Merge fields in a template that Quickle doesn't know. */
export function unknownMergeFields(body: string) {
  return [...body.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]!).filter((k) => !(k in MERGE_FIELDS));
}

/* ------------------------------ Inputs ------------------------------ */

export const MESSAGE_MAX = 1600;
const uuid = z.uuid();

export const sendMessageSchema = z.object({
  body: z.string().trim().min(1, "Write a message first.").max(MESSAGE_MAX, `Keep it under ${MESSAGE_MAX} characters.`),
});
export const startConversationSchema = z.object({
  contactId: uuid,
  phoneNumberId: uuid.optional(),
  body: z.string().trim().min(1, "Write a message first.").max(MESSAGE_MAX),
});
export const conversationUpdateSchema = z.object({
  starred: z.boolean().optional(),
  archived: z.boolean().optional(),
  read: z.boolean().optional(),
  categoryIds: z.array(uuid).max(20).optional(),
});
export const INBOX_VIEWS = { all: "All", unread: "Unread", starred: "Starred", archived: "Archived" } as const;
export type InboxView = keyof typeof INBOX_VIEWS;
export const conversationQuerySchema = z.object({
  view: z.enum(["all", "unread", "starred", "archived"]).default("all"),
  categoryId: uuid.optional(),
  phoneNumberId: uuid.optional(),
  search: z.string().trim().max(200).optional(),
  cursor: z.string().max(100).optional(),
});
export const templateInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(100),
  body: z.string().trim().min(1, "Write the message.").max(MESSAGE_MAX),
  category: z.string().trim().max(60).nullable().optional(),
});
export const phoneNumberInputSchema = z.object({
  number: z.string().trim().min(1, "Enter the number."),
  label: z.string().trim().max(60).nullable().optional(),
});
export const phoneNumberUpdateSchema = z.object({
  label: z.string().trim().max(60).nullable().optional(),
  isDefault: z.literal(true).optional(),
  status: z.enum(["active", "inactive"]).optional(),
});
export const keywordRepliesSchema = z.object({
  help: z.string().trim().max(320).nullable(),
  stop: z.string().trim().max(320).nullable(),
  start: z.string().trim().max(320).nullable(),
});

/* ------------------------------ Outputs ------------------------------ */

export type MessageStatus = "queued" | "sending" | "sent" | "delivered" | "delivery_unconfirmed" | "failed" | "received" | "blocked";

export const MESSAGE_STATUS_LABELS: Record<MessageStatus, string> = {
  queued: "Sending…",
  sending: "Sending…",
  sent: "Sent",
  delivered: "Delivered",
  delivery_unconfirmed: "Sent (not confirmed)",
  failed: "Failed",
  received: "Received",
  blocked: "Not sent",
};

export interface PhoneNumberSummary {
  id: string;
  number: string;
  label: string | null;
  status: "active" | "inactive";
  isDefault: boolean;
  telnyxNumberId: string | null;
  conversationCount: number;
}

export interface ConversationSummary {
  id: string;
  contactId: string;
  contactName: string;
  contactPhone: string | null;
  consentStatus: "none" | "opted_in" | "opted_out";
  suppressed: boolean;
  phoneNumber: string;
  phoneNumberId: string;
  unreadCount: number;
  starred: boolean;
  archived: boolean;
  lastMessageAt: string;
  lastMessagePreview: string | null;
  lastDirection: "inbound" | "outbound" | null;
  categories: { id: string; name: string }[];
}

export interface MessageEntry {
  id: string;
  direction: "inbound" | "outbound";
  body: string;
  status: MessageStatus;
  segments: number;
  source: string;
  errorMessage: string | null;
  sentByName: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface ConversationNote {
  id: string;
  body: string;
  authorName: string | null;
  createdAt: string;
}

export interface TemplateSummary {
  id: string;
  name: string;
  body: string;
  category: string | null;
  updatedAt: string;
}

export interface MessagingStatus {
  provider: "telnyx" | "fake";
  apiKeySet: boolean;
  webhookKeySet: boolean;
  webhookUrl: string;
  numbers: number;
}
