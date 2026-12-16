import { and, eq, isNull, sql } from "drizzle-orm";
import { countSegments, defaultKeywordReplies, detectKeyword, normalizePhone, supportContactOf } from "@quickle/shared";
import {
  contacts,
  conversations,
  messageEvents,
  messages,
  organizations,
  phoneNumbers,
  suppressions,
  webhookEvents,
  withOrg,
  type Database,
  type OrgTx,
} from "@quickle/db";
import { UserError } from "../lib/errors.js";
import { logContactEvents } from "../lib/contact-events.js";
import { recordConsent } from "../routes/contacts.js";
import { wakeReplyWaiters } from "../workflows/engine.js";
import { startWorkflows } from "../workflows/triggers.js";

type MessageRow = typeof messages.$inferSelect;

export async function ensureConversation(tx: OrgTx, orgId: string, contactId: string, phoneNumberId: string) {
  const [row] = await tx
    .insert(conversations)
    .values({ orgId, contactId, phoneNumberId })
    .onConflictDoUpdate({ target: [conversations.orgId, conversations.contactId, conversations.phoneNumberId], set: { updatedAt: sql`now()` } })
    .returning();
  return row!;
}

export async function defaultNumber(tx: OrgTx) {
  const rows = await tx.select().from(phoneNumbers).where(eq(phoneNumbers.status, "active")).orderBy(sql`${phoneNumbers.isDefault} desc`, phoneNumbers.createdAt).limit(1);
  return rows[0] ?? null;
}

export async function isSuppressed(tx: OrgTx, phone: string) {
  const [row] = await tx.select({ id: suppressions.id }).from(suppressions).where(eq(suppressions.phone, phone));
  return !!row;
}

function preview(body: string) {
  return body.length > 140 ? `${body.slice(0, 139)}…` : body;
}

/**
 * Put a text in the outbox. The background sender delivers it to Telnyx.
 * Refuses numbers on the do-not-text list unless `allowSuppressed` (only for
 * the STOP confirmation and HELP replies, which carriers require).
 */
export async function queueOutbound(
  tx: OrgTx,
  input: {
    orgId: string;
    contactId: string;
    phoneNumberId?: string | null;
    body: string;
    source: MessageRow["source"];
    userId: string | null;
    allowSuppressed?: boolean;
  },
) {
  const [contact] = await tx.select().from(contacts).where(eq(contacts.id, input.contactId));
  if (!contact || contact.deletedAt) throw new UserError(404, "That contact doesn't exist.");
  if (!contact.phone) throw new UserError(400, "This contact has no phone number.");
  const number = input.phoneNumberId
    ? (await tx.select().from(phoneNumbers).where(eq(phoneNumbers.id, input.phoneNumberId)))[0]
    : await defaultNumber(tx);
  if (!number) throw new UserError(400, "Add a phone number on the Numbers page before sending texts.");
  if (number.status !== "active") throw new UserError(400, "That number is turned off. Turn it on in Numbers first.");
  if (!input.allowSuppressed && (contact.consentStatus === "opted_out" || (await isSuppressed(tx, contact.phone)))) {
    throw new UserError(409, "This contact opted out of texts. Quickle won't text them unless they reply START.");
  }
  const seg = countSegments(input.body);
  const conversation = await ensureConversation(tx, input.orgId, contact.id, number.id);
  const id = crypto.randomUUID();
  const [message] = await tx
    .insert(messages)
    .values({
      id,
      orgId: input.orgId,
      conversationId: conversation.id,
      contactId: contact.id,
      phoneNumberId: number.id,
      direction: "outbound",
      fromNumber: number.number,
      toNumber: contact.phone,
      body: input.body,
      segments: Math.max(1, seg.segments),
      encoding: seg.encoding,
      status: "queued",
      source: input.source,
      idempotencyKey: id,
      sentByUserId: input.userId,
      nextAttemptAt: sql`now()`,
    })
    .returning();
  await tx
    .update(conversations)
    .set({ lastMessageAt: sql`now()`, lastMessagePreview: preview(input.body), lastDirection: "outbound", archivedAt: null })
    .where(eq(conversations.id, conversation.id));
  await tx.update(contacts).set({ lastActivityAt: sql`now()` }).where(eq(contacts.id, contact.id));
  return message!;
}

/* ------------------------------ Webhooks ------------------------------ */

interface TelnyxPayload {
  id: string;
  direction?: string;
  text?: string;
  parts?: number;
  from?: { phone_number?: string };
  to?: { phone_number?: string; status?: string }[];
  cost?: { amount?: string | null; currency?: string | null } | null;
  errors?: { code?: string; title?: string; detail?: string }[];
}

const STATUS_MAP: Record<string, MessageRow["status"]> = {
  queued: "sending",
  sending: "sending",
  sent: "sent",
  delivered: "delivered",
  delivery_unconfirmed: "delivery_unconfirmed",
  delivery_failed: "failed",
  sending_failed: "failed",
  expired: "failed",
};
// A later webhook never moves a message backwards (they can arrive out of order).
const RANK: Record<string, number> = { queued: 0, sending: 1, sent: 2, delivery_unconfirmed: 3, delivered: 4, failed: 4 };

/** Telnyx's "this person replied STOP" error: never text them again. */
const OPTED_OUT_CODES = new Set(["40300"]);

export class RetryLater extends Error {}

/**
 * Process one stored webhook. Safe to run twice: inbound messages are keyed
 * by Telnyx's message id and status updates never go backwards.
 */
export async function processWebhook(db: Database, event: typeof webhookEvents.$inferSelect, onQueued: () => void) {
  const payload = (event.payload as { data?: { payload?: TelnyxPayload; occurred_at?: string } }).data?.payload;
  if (!payload) return;
  const occurredAt = event.occurredAt ?? new Date();

  if (event.eventType === "message.received") {
    const to = normalizePhone(payload.to?.[0]?.phone_number ?? "");
    const from = normalizePhone(payload.from?.phone_number ?? "");
    if (!to || !from) throw new Error("Inbound message without a valid to/from number");
    // System lookup: which workspace owns the number that was texted?
    const [number] = await db.select().from(phoneNumbers).where(eq(phoneNumbers.number, to));
    if (!number) throw new Error(`Inbound text to ${to}, which isn't a number in Quickle`);
    await withOrg(db, number.orgId, async (tx) => {
      const [existing] = await tx.select({ id: messages.id }).from(messages).where(eq(messages.telnyxMessageId, payload.id));
      if (existing) return; // duplicate delivery
      let [contact] = await tx.select().from(contacts).where(and(eq(contacts.phone, from), isNull(contacts.deletedAt)));
      if (!contact) {
        [contact] = await tx.insert(contacts).values({ orgId: number.orgId, phone: from, source: "Texted in", firstInboundAt: occurredAt }).returning();
        await logContactEvents(tx, number.orgId, null, [contact!.id], "contact.created", { via: "text" });
      } else if (!contact.firstInboundAt) {
        await tx.update(contacts).set({ firstInboundAt: occurredAt }).where(eq(contacts.id, contact.id));
      }
      const text = payload.text ?? "";
      const conversation = await ensureConversation(tx, number.orgId, contact!.id, number.id);
      const seg = countSegments(text);
      await tx.insert(messages).values({
        orgId: number.orgId,
        conversationId: conversation.id,
        contactId: contact!.id,
        phoneNumberId: number.id,
        direction: "inbound",
        fromNumber: from,
        toNumber: to,
        body: text,
        segments: payload.parts ?? Math.max(1, seg.segments),
        encoding: seg.encoding,
        status: "received",
        source: "inbound",
        telnyxMessageId: payload.id,
        createdAt: occurredAt,
      });
      await tx
        .update(conversations)
        .set({
          unreadCount: sql`${conversations.unreadCount} + 1`,
          lastMessageAt: occurredAt,
          lastMessagePreview: preview(text),
          lastDirection: "inbound",
          archivedAt: null,
        })
        .where(eq(conversations.id, conversation.id));
      await tx.update(contacts).set({ lastActivityAt: sql`now()` }).where(eq(contacts.id, contact!.id));

      // Carrier-required keywords.
      const keyword = detectKeyword(text);
      // Any reply ends a "wait for a reply" step (STOP included: the run then won't text them).
      await wakeReplyWaiters(tx, contact!.id, occurredAt > new Date() ? occurredAt : new Date());
      if (!keyword) {
        await startWorkflows(tx, number.orgId, { kind: "message_received", contactIds: [contact!.id], data: { text }, key: `msg:${payload.id}`, detail: `They texted: "${text.slice(0, 60)}"` });
        return;
      }
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, number.orgId));
      const defaults = defaultKeywordReplies(org?.name ?? "Us", supportContactOf(org));
      const proof = `Texted "${text.trim().slice(0, 40)}" to ${to} on ${occurredAt.toISOString()}`;
      if (keyword === "stop") {
        if (contact!.consentStatus !== "opted_out") {
          await recordConsent(tx, number.orgId, null, [contact!.id], { status: "opted_out", method: "stop_keyword", evidence: proof });
        } else {
          await tx.insert(suppressions).values({ orgId: number.orgId, phone: from, reason: "stop" }).onConflictDoNothing();
        }
        await queueOutbound(tx, { orgId: number.orgId, contactId: contact!.id, phoneNumberId: number.id, body: org?.smsStopReply || defaults.stop, source: "auto_reply", userId: null, allowSuppressed: true });
      } else if (keyword === "start") {
        await recordConsent(tx, number.orgId, null, [contact!.id], { status: "opted_in", method: "text_keyword", source: "Text message", wording: null, evidence: proof });
        await queueOutbound(tx, { orgId: number.orgId, contactId: contact!.id, phoneNumberId: number.id, body: org?.smsStartReply || defaults.start, source: "auto_reply", userId: null });
      } else {
        await queueOutbound(tx, { orgId: number.orgId, contactId: contact!.id, phoneNumberId: number.id, body: org?.smsHelpReply || defaults.help, source: "auto_reply", userId: null, allowSuppressed: true });
      }
      onQueued();
    });
    return;
  }

  if (event.eventType === "message.sent" || event.eventType === "message.finalized") {
    // System lookup: which workspace sent this message?
    const [found] = await db.select({ id: messages.id, orgId: messages.orgId }).from(messages).where(eq(messages.telnyxMessageId, payload.id));
    if (!found) throw new RetryLater("Status update for a message Quickle hasn't saved yet");
    const raw = payload.to?.[0]?.status ?? "";
    const status = STATUS_MAP[raw];
    await withOrg(db, found.orgId, async (tx) => {
      const err = payload.errors?.[0];
      await tx.insert(messageEvents).values({
        orgId: found.orgId,
        messageId: found.id,
        status: raw || event.eventType,
        detail: err ? { code: err.code, title: err.title } : {},
        occurredAt,
      });
      if (!status) return;
      const [msg] = await tx.select().from(messages).where(eq(messages.id, found.id));
      if (!msg || (RANK[status] ?? 0) < (RANK[msg.status] ?? 0)) return;
      await tx
        .update(messages)
        .set({
          status,
          deliveredAt: status === "delivered" ? occurredAt : msg.deliveredAt,
          errorCode: err?.code ?? msg.errorCode,
          errorMessage: status === "failed" ? (err?.detail || err?.title || "The carrier didn't deliver this text.") : msg.errorMessage,
          costAmount: payload.cost?.amount ?? msg.costAmount,
          costCurrency: payload.cost?.currency ?? msg.costCurrency,
        })
        .where(eq(messages.id, found.id));
      if (err?.code && OPTED_OUT_CODES.has(err.code)) {
        await tx.insert(suppressions).values({ orgId: found.orgId, phone: msg.toNumber, reason: "carrier" }).onConflictDoNothing();
      }
    });
  }
  // Other event types are stored but need no action.
}
