/** Campaigns (bulk texts) and the weekly send schedule. */
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  campaignAudienceSchema,
  campaignInputSchema,
  campaignLaunchSchema,
  contactDisplayName,
  readSendSchedule,
  recipientQuerySchema,
  sendScheduleSchema,
  unknownMergeFields,
  type CampaignAudience,
  type CampaignDetail,
  type CampaignStats,
  type CampaignSummary,
  type RecipientEntry,
  type SendSchedule,
} from "@quickle/shared";
import {
  campaignRecipients,
  campaigns,
  contacts,
  lists,
  messages,
  organizations,
  phoneNumbers,
  pipelineStages,
  pipelines,
  tags,
  type OrgTx,
} from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { UserError } from "../lib/errors.js";
import { idParam, inWorkspace } from "../lib/route.js";
import { campaignStats, optedOutSql, orgSchedule, previewAudience, repliedSql, windowState } from "../sms/campaigns.js";
import { defaultNumber } from "../sms/messaging.js";

type CampaignRow = typeof campaigns.$inferSelect;

const RECIPIENT_PAGE = 50;

/** "List: Roofers · Tags: hot, follow up · Stage: Sales › New lead". */
async function audienceLabels(tx: OrgTx, rows: CampaignRow[]) {
  const audiences = rows.map((r) => r.audience as CampaignAudience);
  const listIds = [...new Set(audiences.flatMap((a) => (a.listId ? [a.listId] : [])))];
  const tagIds = [...new Set(audiences.flatMap((a) => a.tagIds ?? []))];
  const stageIds = [...new Set(audiences.flatMap((a) => (a.stageId ? [a.stageId] : [])))];
  const pipelineIds = [...new Set(audiences.flatMap((a) => (a.pipelineId ? [a.pipelineId] : [])))];
  // One query at a time: a transaction holds a single connection.
  const listRows = listIds.length ? await tx.select({ id: lists.id, name: lists.name }).from(lists).where(inArray(lists.id, listIds)) : [];
  const tagRows = tagIds.length ? await tx.select({ id: tags.id, name: tags.name }).from(tags).where(inArray(tags.id, tagIds)) : [];
  const stageRows = stageIds.length
      ? await tx
          .select({ id: pipelineStages.id, name: pipelineStages.name, pipeline: pipelines.name })
          .from(pipelineStages)
          .innerJoin(pipelines, eq(pipelines.id, pipelineStages.pipelineId))
          .where(inArray(pipelineStages.id, stageIds))
      : [];
  const pipelineRows = pipelineIds.length ? await tx.select({ id: pipelines.id, name: pipelines.name }).from(pipelines).where(inArray(pipelines.id, pipelineIds)) : [];
  const name = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name ?? "(deleted)";
  return audiences.map((a) => {
    const parts: string[] = [];
    if (a.listId) parts.push(`List: ${name(listRows, a.listId)}`);
    if (a.tagIds?.length) parts.push(`${a.tagIds.length > 1 ? "Tags" : "Tag"}: ${a.tagIds.map((t) => name(tagRows, t)).join(", ")}`);
    if (a.stageId) {
      const st = stageRows.find((x) => x.id === a.stageId);
      parts.push(st ? `Stage: ${st.pipeline} › ${st.name}` : "Stage: (deleted)");
    } else if (a.pipelineId) parts.push(`Pipeline: ${name(pipelineRows, a.pipelineId)}`);
    return parts.join(" · ");
  });
}

async function summaries(tx: OrgTx, rows: CampaignRow[]): Promise<CampaignSummary[]> {
  const labels = await audienceLabels(tx, rows);
  const stats = await campaignStats(tx, rows.map((r) => r.id));
  const numbers = await tx.select({ id: phoneNumbers.id, number: phoneNumbers.number }).from(phoneNumbers);
  const fallback = await defaultNumber(tx);
  return rows.map((r, i) => ({
    id: r.id,
    name: r.name,
    body: r.body,
    status: r.status,
    audience: r.audience as CampaignAudience,
    audienceLabel: labels[i]!,
    phoneNumberId: r.phoneNumberId,
    fromNumber: (r.phoneNumberId ? numbers.find((n) => n.id === r.phoneNumberId)?.number : fallback?.number) ?? null,
    pausedReason: r.pausedReason,
    scheduledAt: r.scheduledAt?.toISOString() ?? null,
    startedAt: r.startedAt?.toISOString() ?? null,
    completedAt: r.completedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    stats: stats.get(r.id) as CampaignStats,
  }));
}

async function getCampaign(tx: OrgTx, id: string) {
  const [row] = await tx.select().from(campaigns).where(eq(campaigns.id, id));
  if (!row) throw new UserError(404, "That campaign doesn't exist.");
  return row;
}

function checkBody(body: string) {
  const unknown = unknownMergeFields(body);
  if (unknown.length) throw new UserError(400, `Quickle doesn't know the field {{${unknown[0]}}}. Use the field buttons to insert one.`);
}

async function checkNumber(tx: OrgTx, phoneNumberId: string | null | undefined) {
  if (!phoneNumberId) return;
  const [n] = await tx.select().from(phoneNumbers).where(eq(phoneNumbers.id, phoneNumberId));
  if (!n) throw new UserError(400, "That number doesn't exist.");
}

export async function campaignRoutes(app: FastifyInstance) {
  app.get("/api/campaigns", async (req): Promise<CampaignSummary[]> =>
    inWorkspace(app, req, async (tx) => summaries(tx, await tx.select().from(campaigns).orderBy(desc(campaigns.createdAt)).limit(500))),
  );

  app.post("/api/campaigns/preview", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const audience = campaignAudienceSchema.parse((req.body as { audience?: unknown } | null)?.audience);
      return previewAudience(tx, audience, s.userId);
    }),
  );

  app.post("/api/campaigns", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const input = campaignInputSchema.parse(req.body);
      checkBody(input.body);
      await checkNumber(tx, input.phoneNumberId);
      const [row] = await tx
        .insert(campaigns)
        .values({ orgId: s.orgId, name: input.name, body: input.body, audience: input.audience, phoneNumberId: input.phoneNumberId ?? null, createdByUserId: s.userId })
        .returning();
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "campaign.created", entityType: "campaign", entityId: row!.id, details: { name: input.name } });
      reply.code(201);
      return { id: row!.id };
    }),
  );

  app.get("/api/campaigns/:id", async (req): Promise<CampaignDetail> =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getCampaign(tx, idParam(req));
      const [summary] = await summaries(tx, [row]);
      const { schedule, timeZone } = await orgSchedule(tx, s.orgId);
      const w = windowState(schedule, timeZone, new Date());
      return { ...summary!, window: { openNow: w.openNow, nextOpenAt: w.nextOpenAt?.toISOString() ?? null, timeZone } };
    }),
  );

  app.patch("/api/campaigns/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getCampaign(tx, idParam(req));
      if (row.status !== "draft" && row.status !== "scheduled") throw new UserError(409, "A campaign can't be changed once it has started.");
      const input = campaignInputSchema.partial().parse(req.body);
      if (input.body) checkBody(input.body);
      await checkNumber(tx, input.phoneNumberId);
      await tx.update(campaigns).set(input).where(eq(campaigns.id, row.id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "campaign.updated", entityType: "campaign", entityId: row.id, details: { name: input.name ?? row.name } });
      return { ok: true };
    }),
  );

  app.delete("/api/campaigns/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getCampaign(tx, idParam(req));
      if (row.status === "sending" || row.status === "paused") throw new UserError(409, "Cancel the campaign before deleting it.");
      if (row.status === "completed") throw new UserError(409, "Finished campaigns are kept for your results.");
      await tx.delete(campaigns).where(eq(campaigns.id, row.id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "campaign.deleted", entityType: "campaign", entityId: row.id, details: { name: row.name } });
      return { ok: true };
    }),
  );

  app.post("/api/campaigns/:id/launch", async (req) => {
    const result = await inWorkspace(app, req, async (tx, s) => {
      const row = await getCampaign(tx, idParam(req));
      if (row.status !== "draft" && row.status !== "scheduled") throw new UserError(409, "This campaign has already started.");
      const { scheduledAt } = campaignLaunchSchema.parse(req.body ?? {});
      const at = scheduledAt ? new Date(scheduledAt) : new Date();
      if (scheduledAt && at.getTime() < Date.now() - 60_000) throw new UserError(400, "Pick a time in the future.");
      checkBody(row.body);
      const number = row.phoneNumberId ? (await tx.select().from(phoneNumbers).where(eq(phoneNumbers.id, row.phoneNumberId)))[0] : await defaultNumber(tx);
      if (!number) throw new UserError(400, "Add a phone number on the Numbers page before sending.");
      if (number.status !== "active") throw new UserError(400, "That number is turned off. Turn it on in Numbers first.");
      const preview = await previewAudience(tx, row.audience as CampaignAudience, s.userId);
      if (!preview.eligible) throw new UserError(400, "Nobody in this audience can be texted yet. Contacts need to opt in or text you first.");
      await tx.update(campaigns).set({ status: "scheduled", scheduledAt: at, pausedReason: null }).where(eq(campaigns.id, row.id));
      await auditTx(tx, {
        orgId: s.orgId,
        actorUserId: s.userId,
        action: scheduledAt ? "campaign.scheduled" : "campaign.launched",
        entityType: "campaign",
        entityId: row.id,
        details: { name: row.name, eligible: preview.eligible, scheduledAt: at.toISOString() },
      });
      return { ok: true, startsNow: !scheduledAt };
    });
    if (result.startsNow) app.messaging.kick(true);
    return { ok: true };
  });

  async function setStatus(req: Parameters<typeof idParam>[0], from: CampaignRow["status"][], to: CampaignRow["status"], action: string, error: string) {
    return inWorkspace(app, req, async (tx, s) => {
      const row = await getCampaign(tx, idParam(req));
      if (!from.includes(row.status)) throw new UserError(409, error);
      await tx
        .update(campaigns)
        .set({ status: to, pausedReason: null, ...(to === "cancelled" ? { completedAt: new Date() } : {}) })
        .where(eq(campaigns.id, row.id));
      if (to === "cancelled") {
        await tx.update(campaignRecipients).set({ status: "cancelled" }).where(and(eq(campaignRecipients.campaignId, row.id), eq(campaignRecipients.status, "pending")));
      }
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action, entityType: "campaign", entityId: row.id, details: { name: row.name } });
      return { ok: true };
    });
  }

  app.post("/api/campaigns/:id/pause", async (req) => setStatus(req, ["sending"], "paused", "campaign.paused", "Only a sending campaign can be paused."));
  app.post("/api/campaigns/:id/resume", async (req) => {
    const r = await setStatus(req, ["paused"], "sending", "campaign.resumed", "Only a paused campaign can be resumed.");
    app.messaging.kick(true);
    return r;
  });
  app.post("/api/campaigns/:id/cancel", async (req) =>
    setStatus(req, ["scheduled", "sending", "paused"], "cancelled", "campaign.cancelled", "This campaign can't be cancelled."),
  );

  app.get("/api/campaigns/:id/recipients", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const row = await getCampaign(tx, idParam(req));
      const q = recipientQuerySchema.parse(req.query);
      const conds: SQL[] = [eq(campaignRecipients.campaignId, row.id)];
      if (q.status === "waiting") conds.push(eq(campaignRecipients.status, "pending"));
      if (q.status === "skipped") conds.push(eq(campaignRecipients.status, "skipped"));
      if (q.status === "sent") conds.push(eq(campaignRecipients.status, "queued"));
      if (q.status === "delivered") conds.push(eq(messages.status, "delivered"));
      if (q.status === "failed") conds.push(eq(messages.status, "failed"));
      if (q.status === "replied") conds.push(repliedSql);
      if (q.status === "opted_out") conds.push(optedOutSql);
      const where = and(...conds);
      const rows = await tx
          .select({ r: campaignRecipients, c: contacts, m: messages, replied: repliedSql, optedOut: optedOutSql })
          .from(campaignRecipients)
          .innerJoin(contacts, eq(contacts.id, campaignRecipients.contactId))
          .leftJoin(messages, eq(messages.id, campaignRecipients.messageId))
          .where(where)
          .orderBy(asc(campaignRecipients.createdAt), sql`lower(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, ''))`, asc(campaignRecipients.id))
          .limit(RECIPIENT_PAGE)
          .offset((q.page - 1) * RECIPIENT_PAGE);
      const [count] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(campaignRecipients)
          .leftJoin(messages, eq(messages.id, campaignRecipients.messageId))
          .where(where);
      const recipients: RecipientEntry[] = rows.map(({ r, c, m, replied, optedOut }) => {
        let status: RecipientEntry["status"];
        let detail: string | null = null;
        if (r.status === "skipped") status = "skipped";
        else if (r.status === "cancelled") status = "cancelled";
        else if (r.status === "pending") status = "waiting";
        else if (m?.status === "delivered") status = "delivered";
        else if (m?.status === "failed") {
          status = "failed";
          detail = m.errorMessage;
        } else status = "sent";
        if (r.status === "skipped") detail = r.skipReason;
        return {
          id: r.id,
          contactId: c.id,
          name: contactDisplayName(c),
          phone: c.phone,
          status,
          detail,
          replied: !!replied,
          optedOut: !!optedOut,
          at: (m?.deliveredAt ?? m?.sentAt ?? r.queuedAt)?.toISOString() ?? null,
        };
      });
      return { recipients, total: count?.n ?? 0, pageSize: RECIPIENT_PAGE };
    }),
  );

  /* ------------------------------ Weekly send schedule ------------------------------ */

  app.get("/api/send-schedule", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const { schedule, timeZone } = await orgSchedule(tx, s.orgId);
      const w = windowState(schedule, timeZone, new Date());
      return { schedule, timeZone, openNow: w.openNow, nextOpenAt: w.nextOpenAt?.toISOString() ?? null };
    }),
  );

  app.put("/api/send-schedule", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const schedule: SendSchedule = sendScheduleSchema.parse(req.body);
      await tx.update(organizations).set({ sendSchedule: schedule as unknown as Record<string, unknown> }).where(eq(organizations.id, s.orgId));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "messaging.send_schedule_updated" });
      return { ok: true, schedule: readSendSchedule(schedule) };
    }),
  );
}
