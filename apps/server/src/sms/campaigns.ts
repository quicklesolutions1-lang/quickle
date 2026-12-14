/**
 * Campaign engine. Runs inside the background worker:
 *  1. Starts scheduled campaigns when their time comes, fixing the recipient list
 *     (and recording who is skipped and why).
 *  2. Hands texts to the outbox at a steady pace, only inside the weekly send
 *     schedule and never above the day's limit.
 * Consent is checked again for every contact right before their text is queued.
 */
import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
  readSendSchedule,
  minutesOf,
  renderTemplate,
  type AudiencePreview,
  type CampaignAudience,
  type CampaignStats,
  type SendSchedule,
  type SkipReason,
  type Weekday,
} from "@quickle/shared";
import { campaignRecipients, campaigns, contacts, organizations, withOrg, type Database, type OrgTx } from "@quickle/db";
import type { FastifyBaseLogger } from "fastify";
import { contactWhere } from "../lib/contact-filter.js";
import { UserError } from "../lib/errors.js";
import { addDays, todayIn, zonedMidnight } from "../lib/time.js";
import { queueOutbound } from "./messaging.js";

type CampaignRow = typeof campaigns.$inferSelect;

/** Most texts handed to the outbox per workspace per pass. */
const BATCH_MAX = 100;

/* ------------------------------ Who can be texted ------------------------------ */

/**
 * Why a contact can't get a campaign text, or null if they can. Bulk texts only
 * go to people who opted in or texted you first, and never to anyone who opted
 * out or is on the do-not-text list.
 */
// Column names are written out in full: drizzle leaves them unqualified in a
// single-table select, and inside the subquery they would point at the wrong table.
export const skipReasonSql = sql<SkipReason | null>`case
  when "contacts"."deleted_at" is not null then 'deleted'
  when "contacts"."phone" is null then 'no_phone'
  when "contacts"."consent_status" = 'opted_out'
    or exists (select 1 from suppressions s where s.org_id = "contacts"."org_id" and s.phone = "contacts"."phone") then 'opted_out'
  when "contacts"."consent_status" = 'opted_in' or "contacts"."first_inbound_at" is not null then null
  else 'no_consent' end`;

export function audienceWhere(tx: OrgTx, audience: CampaignAudience, userId: string) {
  return contactWhere(tx, { listId: audience.listId, tagIds: audience.tagIds, pipelineId: audience.pipelineId, stageId: audience.stageId }, userId);
}

export async function previewAudience(tx: OrgTx, audience: CampaignAudience, userId: string): Promise<AudiencePreview> {
  const where = await audienceWhere(tx, audience, userId);
  const [row] = await tx
    .select({
      total: sql<number>`count(*)::int`,
      eligible: sql<number>`count(*) filter (where (${skipReasonSql}) is null)::int`,
      noPhone: sql<number>`count(*) filter (where (${skipReasonSql}) = 'no_phone')::int`,
      optedOut: sql<number>`count(*) filter (where (${skipReasonSql}) = 'opted_out')::int`,
      noConsent: sql<number>`count(*) filter (where (${skipReasonSql}) = 'no_consent')::int`,
    })
    .from(contacts)
    .where(where);
  return {
    total: row?.total ?? 0,
    eligible: row?.eligible ?? 0,
    skipped: { no_phone: row?.noPhone ?? 0, opted_out: row?.optedOut ?? 0, no_consent: row?.noConsent ?? 0 },
  };
}

/* ------------------------------ Send schedule ------------------------------ */

const JS_DAY: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
function weekdayOf(isoDate: string): Weekday {
  return JS_DAY[new Date(`${isoDate}T12:00:00Z`).getUTCDay()]!;
}

export interface WindowState {
  openNow: boolean;
  nextOpenAt: Date | null;
  /** Today's window (only meaningful when openNow). */
  dayStart: Date;
  dailyLimit: number;
  windowMinutes: number;
}

/** Where `now` falls in the weekly schedule, in the workspace's time zone. */
export function windowState(schedule: SendSchedule, timeZone: string, now: Date): WindowState {
  const today = todayIn(timeZone, now);
  const midnight = zonedMidnight(today, timeZone);
  const minute = Math.floor((now.getTime() - midnight.getTime()) / 60_000);
  const day = schedule[weekdayOf(today)];
  const openNow = day.enabled && minute >= minutesOf(day.start) && minute < minutesOf(day.end);
  let nextOpenAt: Date | null = null;
  for (let i = 0; i < 8 && !nextOpenAt; i++) {
    const date = addDays(today, i);
    const d = schedule[weekdayOf(date)];
    if (!d.enabled) continue;
    const at = new Date(zonedMidnight(date, timeZone).getTime() + minutesOf(d.start) * 60_000);
    if (at > now) nextOpenAt = at;
  }
  return { openNow, nextOpenAt, dayStart: midnight, dailyLimit: day.dailyLimit, windowMinutes: minutesOf(day.end) - minutesOf(day.start) };
}

export async function orgSchedule(tx: OrgTx, orgId: string) {
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
  return { org: org!, schedule: readSendSchedule(org?.sendSchedule), timeZone: org?.timeZone ?? "America/New_York" };
}

/* ------------------------------ Starting ------------------------------ */

/** Fix the recipient list: everyone in the audience, with skips recorded. */
async function startCampaign(tx: OrgTx, campaign: CampaignRow, now: Date) {
  const where = await audienceWhere(tx, campaign.audience as CampaignAudience, campaign.createdByUserId ?? "00000000-0000-0000-0000-000000000000");
  const rows = await tx.select({ id: contacts.id, reason: skipReasonSql }).from(contacts).where(where);
  for (let i = 0; i < rows.length; i += 1000) {
    await tx
      .insert(campaignRecipients)
      .values(
        rows.slice(i, i + 1000).map((r) => ({
          orgId: campaign.orgId,
          campaignId: campaign.id,
          contactId: r.id,
          status: r.reason ? ("skipped" as const) : ("pending" as const),
          skipReason: r.reason,
        })),
      )
      .onConflictDoNothing();
  }
  await tx.update(campaigns).set({ status: "sending", startedAt: now }).where(eq(campaigns.id, campaign.id));
}

/* ------------------------------ Sending ------------------------------ */

/** Hand the next texts to the outbox for one workspace. Returns how many were queued. */
async function sendForOrg(tx: OrgTx, orgId: string, now: Date): Promise<number> {
  const { org, schedule, timeZone } = await orgSchedule(tx, orgId);
  const w = windowState(schedule, timeZone, now);
  if (!w.openNow) return 0;

  // Pace: the day's limit spread evenly over the day's window.
  const perMinute = Math.max(1, Math.ceil(w.dailyLimit / Math.max(1, w.windowMinutes)));
  const [counts] = await tx
    .select({
      today: sql<number>`count(*) filter (where ${campaignRecipients.queuedAt} >= ${w.dayStart.toISOString()})::int`,
      lastMinute: sql<number>`count(*) filter (where ${campaignRecipients.queuedAt} > ${new Date(now.getTime() - 60_000).toISOString()})::int`,
    })
    .from(campaignRecipients)
    .where(and(gte(campaignRecipients.queuedAt, w.dayStart), lte(campaignRecipients.queuedAt, now)));
  const allow = Math.min(w.dailyLimit - (counts?.today ?? 0), perMinute - (counts?.lastMinute ?? 0), BATCH_MAX);
  if (allow <= 0) return 0;

  const due = await tx
    .select({ r: campaignRecipients, c: campaigns })
    .from(campaignRecipients)
    .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
    .where(and(eq(campaigns.status, "sending"), eq(campaignRecipients.status, "pending")))
    .orderBy(asc(campaigns.startedAt), asc(campaignRecipients.createdAt), asc(campaignRecipients.id))
    .limit(allow)
    .for("update", { of: campaignRecipients, skipLocked: true });

  let queued = 0;
  const paused = new Set<string>();
  for (const { r, c } of due) {
    if (paused.has(c.id)) continue;
    // Check consent again: it may have changed since the campaign started.
    const [contact] = await tx.select({ row: contacts, reason: skipReasonSql }).from(contacts).where(eq(contacts.id, r.contactId));
    if (!contact || contact.reason) {
      await tx.update(campaignRecipients).set({ status: "skipped", skipReason: contact?.reason ?? "deleted" }).where(eq(campaignRecipients.id, r.id));
      continue;
    }
    const body = renderTemplate(c.body, {
      firstName: contact.row.firstName,
      lastName: contact.row.lastName,
      businessName: contact.row.businessName,
      myBusiness: org.name,
    }).trim();
    try {
      const message = await tx.transaction((inner) =>
        queueOutbound(inner, { orgId, contactId: r.contactId, phoneNumberId: c.phoneNumberId, body, source: "campaign", userId: c.createdByUserId }),
      );
      await tx.update(campaignRecipients).set({ status: "queued", messageId: message.id, queuedAt: now }).where(eq(campaignRecipients.id, r.id));
      queued++;
    } catch (error) {
      if (error instanceof UserError && error.statusCode === 409) {
        await tx.update(campaignRecipients).set({ status: "skipped", skipReason: "opted_out" }).where(eq(campaignRecipients.id, r.id));
      } else if (error instanceof UserError) {
        // A problem with the sending number: stop and tell the user, keep the rest waiting.
        paused.add(c.id);
        await tx.update(campaigns).set({ status: "paused", pausedReason: error.message }).where(eq(campaigns.id, c.id));
      } else {
        throw error;
      }
    }
  }
  return queued;
}

/** Mark campaigns with nobody left to text as completed. */
async function completeFinished(tx: OrgTx, now: Date) {
  await tx
    .update(campaigns)
    .set({ status: "completed", completedAt: now })
    .where(
      and(
        eq(campaigns.status, "sending"),
        sql`not exists (select 1 from campaign_recipients r where r.campaign_id = ${campaigns.id} and r.status = 'pending')`,
      ),
    );
}

/**
 * One pass of the campaign engine across all workspaces. System lookups find
 * which workspaces have work; everything else runs inside that workspace.
 */
export async function runCampaigns(db: Database, now: Date = new Date(), log?: FastifyBaseLogger): Promise<number> {
  const dueToStart = await db
    .select({ id: campaigns.id, orgId: campaigns.orgId })
    .from(campaigns)
    .where(and(eq(campaigns.status, "scheduled"), lte(campaigns.scheduledAt, now)));
  for (const { id, orgId } of dueToStart) {
    await withOrg(db, orgId, async (tx) => {
      const [claimed] = await tx
        .update(campaigns)
        .set({ status: "sending" })
        .where(and(eq(campaigns.id, id), eq(campaigns.status, "scheduled")))
        .returning();
      if (claimed) await startCampaign(tx, claimed, now);
    });
  }

  const active = await db.selectDistinct({ orgId: campaigns.orgId }).from(campaigns).where(eq(campaigns.status, "sending"));
  let queued = 0;
  for (const { orgId } of active) {
    try {
      queued += await withOrg(db, orgId, async (tx) => {
        const n = await sendForOrg(tx, orgId, now);
        await completeFinished(tx, now);
        return n;
      });
    } catch (error) {
      if (!log) throw error;
      log.error({ err: error, orgId }, "campaign pass failed");
    }
  }
  return queued;
}

/* ------------------------------ Results ------------------------------ */

const EMPTY: CampaignStats = { recipients: 0, skipped: 0, waiting: 0, sent: 0, delivered: 0, failed: 0, replied: 0, optedOut: 0 };

/** "Replied" = texted you after their campaign text; "opted out" = opted out after it. */
export const repliedSql = sql<boolean>`("campaign_recipients"."queued_at" is not null and exists (
  select 1 from messages im where im.contact_id = "campaign_recipients"."contact_id" and im.direction = 'inbound' and im.created_at > "campaign_recipients"."queued_at"))`;
export const optedOutSql = sql<boolean>`("campaign_recipients"."queued_at" is not null and exists (
  select 1 from consent_records cr where cr.contact_id = "campaign_recipients"."contact_id" and cr.status = 'opted_out' and cr.recorded_at > "campaign_recipients"."queued_at"))`;

export async function campaignStats(tx: OrgTx, ids: string[]): Promise<Map<string, CampaignStats>> {
  const out = new Map<string, CampaignStats>(ids.map((id) => [id, { ...EMPTY }]));
  if (!ids.length) return out;
  const rows = await tx
    .select({
      id: campaignRecipients.campaignId,
      recipients: sql<number>`count(*)::int`,
      skipped: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'skipped')::int`,
      waiting: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'pending')::int`,
      sent: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'queued')::int`,
      delivered: sql<number>`count(*) filter (where m.status = 'delivered')::int`,
      failed: sql<number>`count(*) filter (where m.status = 'failed')::int`,
      replied: sql<number>`count(*) filter (where ${repliedSql})::int`,
      optedOut: sql<number>`count(*) filter (where ${optedOutSql})::int`,
    })
    .from(campaignRecipients)
    .leftJoin(sql`messages m`, sql`m.id = ${campaignRecipients.messageId}`)
    .where(inArray(campaignRecipients.campaignId, ids))
    .groupBy(campaignRecipients.campaignId);
  for (const r of rows) {
    const { id, ...stats } = r;
    out.set(id, stats);
  }
  return out;
}

