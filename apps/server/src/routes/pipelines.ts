import type { FastifyInstance } from "fastify";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  addToPipelineSchema,
  contactDisplayName,
  deleteStageSchema,
  moveEntrySchema,
  pipelineInputSchema,
  reorderSchema,
  stageInputSchema,
  type BoardCard,
  type PipelineSummary,
} from "@quickle/shared";
import { contactPipelineEntries, contacts, pipelineStages, pipelines, type OrgTx } from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { contactWhere } from "../lib/contact-filter.js";
import { logContactEvents } from "../lib/contact-events.js";
import { getContactRow, tagsFor } from "../lib/contacts.js";
import { UserError } from "../lib/errors.js";
import { idParam, inWorkspace } from "../lib/route.js";

const BOARD_LIMIT = 5000;

async function summaries(tx: OrgTx): Promise<PipelineSummary[]> {
  const ps = await tx.select().from(pipelines).orderBy(asc(pipelines.position), asc(pipelines.createdAt));
  const stages = await tx
    .select({
      id: pipelineStages.id,
      pipelineId: pipelineStages.pipelineId,
      name: pipelineStages.name,
      position: pipelineStages.position,
      count: sql<number>`(select count(*)::int from ${contactPipelineEntries} e join ${contacts} c on c.id = e.contact_id where e.stage_id = pipeline_stages.id and c.deleted_at is null)`,
    })
    .from(pipelineStages)
    .orderBy(asc(pipelineStages.position), asc(pipelineStages.createdAt));
  return ps.map((p) => ({
    id: p.id,
    name: p.name,
    position: p.position,
    stages: stages.filter((st) => st.pipelineId === p.id).map(({ pipelineId: _p, ...rest }) => rest),
  }));
}

async function getStage(tx: OrgTx, id: string) {
  const [stage] = await tx.select().from(pipelineStages).where(eq(pipelineStages.id, id));
  if (!stage) throw new UserError(404, "That stage doesn't exist.");
  return stage;
}

/** Rewrite the order of cards in one column. */
async function setPositions(tx: OrgTx, ids: string[]) {
  if (!ids.length) return;
  await tx.execute(sql`
    update contact_pipeline_entries e set position = v.pos
    from unnest(${sql`array[${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}]`}, ${sql`array[${sql.join(ids.map((_, i) => sql`${i}::int`), sql`, `)}]`}) as v(id, pos)
    where e.id = v.id`);
}

async function columnIds(tx: OrgTx, stageId: string) {
  const rows = await tx
    .select({ id: contactPipelineEntries.id })
    .from(contactPipelineEntries)
    .where(eq(contactPipelineEntries.stageId, stageId))
    .orderBy(asc(contactPipelineEntries.position), asc(contactPipelineEntries.createdAt));
  return rows.map((r) => r.id);
}

export async function pipelineRoutes(app: FastifyInstance) {
  app.get("/api/pipelines", async (req) => inWorkspace(app, req, (tx) => summaries(tx)));

  app.post("/api/pipelines", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const input = pipelineInputSchema.parse(req.body);
      const existing = await tx.select({ n: sql<number>`count(*)::int` }).from(pipelines);
      const [p] = await tx.insert(pipelines).values({ orgId: s.orgId, name: input.name, position: existing[0]?.n ?? 0 }).returning();
      const names = input.stages ?? ["New lead", "Contacted", "Interested", "Proposal sent", "Won", "Lost"];
      await tx.insert(pipelineStages).values(names.map((name, position) => ({ orgId: s.orgId, pipelineId: p!.id, name, position })));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "pipeline.created", entityType: "pipeline", entityId: p!.id, details: { name: input.name } });
      reply.code(201);
      return { id: p!.id };
    }),
  );

  app.patch("/api/pipelines/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const { name } = stageInputSchema.parse(req.body);
      const updated = await tx.update(pipelines).set({ name }).where(eq(pipelines.id, idParam(req))).returning();
      if (!updated.length) throw new UserError(404, "That pipeline doesn't exist.");
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "pipeline.updated", entityType: "pipeline", entityId: idParam(req), details: { name } });
      return { ok: true };
    }),
  );

  app.delete("/api/pipelines/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const deleted = await tx.delete(pipelines).where(eq(pipelines.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That pipeline doesn't exist.");
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "pipeline.deleted", entityType: "pipeline", entityId: idParam(req), details: { name: deleted[0]!.name } });
      return { ok: true };
    }),
  );

  /* ------------------------------ Stages ------------------------------ */

  app.post("/api/pipelines/:id/stages", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const pipelineId = idParam(req);
      const { name } = stageInputSchema.parse(req.body);
      const [p] = await tx.select().from(pipelines).where(eq(pipelines.id, pipelineId));
      if (!p) throw new UserError(404, "That pipeline doesn't exist.");
      const [max] = await tx.select({ n: sql<number>`coalesce(max(${pipelineStages.position}) + 1, 0)::int` }).from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId));
      const [stage] = await tx.insert(pipelineStages).values({ orgId: s.orgId, pipelineId, name, position: max?.n ?? 0 }).returning();
      reply.code(201);
      return { id: stage!.id };
    }),
  );

  app.post("/api/pipelines/:id/stages/reorder", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const pipelineId = idParam(req);
      const { ids } = reorderSchema.parse(req.body);
      const current = await tx.select({ id: pipelineStages.id }).from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId));
      if (current.length !== ids.length || !current.every((c) => ids.includes(c.id))) throw new UserError(400, "The stage list changed. Reload and try again.");
      for (const [position, id] of ids.entries()) await tx.update(pipelineStages).set({ position }).where(eq(pipelineStages.id, id));
      return { ok: true };
    }),
  );

  app.patch("/api/stages/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const { name } = stageInputSchema.parse(req.body);
      const updated = await tx.update(pipelineStages).set({ name }).where(eq(pipelineStages.id, idParam(req))).returning();
      if (!updated.length) throw new UserError(404, "That stage doesn't exist.");
      return { ok: true };
    }),
  );

  /** Delete a stage. Contacts in it must be moved to another stage of the same pipeline. */
  app.delete("/api/stages/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const stage = await getStage(tx, idParam(req));
      const { moveToStageId } = deleteStageSchema.parse(req.body ?? {});
      const siblings = await tx.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, stage.pipelineId));
      if (siblings.length <= 1) throw new UserError(400, "A pipeline needs at least one stage.");
      const entries = await tx.select({ id: contactPipelineEntries.id, contactId: contactPipelineEntries.contactId }).from(contactPipelineEntries).where(eq(contactPipelineEntries.stageId, stage.id));
      if (entries.length) {
        const target = siblings.find((st) => st.id === moveToStageId && st.id !== stage.id);
        if (!target) throw new UserError(400, "Choose where to move the contacts in this stage.");
        const start = (await columnIds(tx, target.id)).length;
        for (const [i, e] of entries.entries()) {
          await tx.update(contactPipelineEntries).set({ stageId: target.id, position: start + i }).where(eq(contactPipelineEntries.id, e.id));
        }
        await logContactEvents(tx, s.orgId, s.userId, entries.map((e) => e.contactId), "contact.stage_changed", { stage: target.name, from: stage.name, stageId: target.id, pipelineId: target.pipelineId });
      }
      await tx.delete(pipelineStages).where(eq(pipelineStages.id, stage.id));
      return { ok: true };
    }),
  );

  /* ------------------------------ Board ------------------------------ */

  app.get("/api/pipelines/:id/board", async (req): Promise<{ cards: BoardCard[]; truncated: boolean }> =>
    inWorkspace(app, req, async (tx, s) => {
      const pipelineId = idParam(req);
      const q = req.query as Record<string, string | undefined>;
      const where = await contactWhere(
        tx,
        { search: q.search?.slice(0, 200) || undefined, assignedToMe: q.assignedToMe === "true" ? true : undefined, pipelineId },
        s.userId,
      );
      const rows = await tx
        .select({ entry: contactPipelineEntries, contact: contacts })
        .from(contactPipelineEntries)
        .innerJoin(contacts, eq(contacts.id, contactPipelineEntries.contactId))
        .where(and(eq(contactPipelineEntries.pipelineId, pipelineId), where))
        .orderBy(asc(contactPipelineEntries.position), asc(contactPipelineEntries.createdAt))
        .limit(BOARD_LIMIT + 1);
      const tagMap = await tagsFor(tx, rows.map((r) => r.contact.id));
      return {
        truncated: rows.length > BOARD_LIMIT,
        cards: rows.slice(0, BOARD_LIMIT).map(({ entry, contact }) => ({
          entryId: entry.id,
          contactId: contact.id,
          stageId: entry.stageId,
          position: entry.position,
          name: contactDisplayName(contact),
          businessName: contact.businessName,
          phone: contact.phone,
          assignedToMe: contact.assignedUserId === s.userId,
          tags: tagMap.get(contact.id) ?? [],
        })),
      };
    }),
  );

  /** Put a contact into a pipeline (or move them if they're already in it). */
  app.post("/api/pipeline-entries", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const { contactId, stageId } = addToPipelineSchema.parse(req.body);
      await getContactRow(tx, contactId);
      const stage = await getStage(tx, stageId);
      const position = (await columnIds(tx, stage.id)).length;
      const [entry] = await tx
        .insert(contactPipelineEntries)
        .values({ orgId: s.orgId, contactId, pipelineId: stage.pipelineId, stageId: stage.id, position })
        .onConflictDoUpdate({ target: [contactPipelineEntries.contactId, contactPipelineEntries.pipelineId], set: { stageId: stage.id, position, updatedAt: sql`now()` } })
        .returning();
      await logContactEvents(tx, s.orgId, s.userId, [contactId], "contact.stage_changed", { stage: stage.name, stageId: stage.id, pipelineId: stage.pipelineId });
      reply.code(201);
      return { id: entry!.id };
    }),
  );

  /** Drag and drop: move a card to a stage, before another card or at the end. */
  app.patch("/api/pipeline-entries/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const { stageId, beforeEntryId } = moveEntrySchema.parse(req.body);
      const [entry] = await tx.select().from(contactPipelineEntries).where(eq(contactPipelineEntries.id, id));
      if (!entry) throw new UserError(404, "That card doesn't exist.");
      const stage = await getStage(tx, stageId);
      if (stage.pipelineId !== entry.pipelineId) throw new UserError(400, "Cards can only move within their own pipeline.");
      const changedStage = entry.stageId !== stage.id;
      if (changedStage) await tx.update(contactPipelineEntries).set({ stageId: stage.id }).where(eq(contactPipelineEntries.id, id));
      const ids = (await columnIds(tx, stage.id)).filter((x) => x !== id);
      const at = beforeEntryId ? ids.indexOf(beforeEntryId) : -1;
      ids.splice(at === -1 ? ids.length : at, 0, id);
      await setPositions(tx, ids);
      if (changedStage) {
        await setPositions(tx, await columnIds(tx, entry.stageId));
        const [from] = await tx.select({ name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.id, entry.stageId));
        await logContactEvents(tx, s.orgId, s.userId, [entry.contactId], "contact.stage_changed", { stage: stage.name, from: from?.name, stageId: stage.id, pipelineId: stage.pipelineId });
      }
      return { ok: true };
    }),
  );

  app.delete("/api/pipeline-entries/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const deleted = await tx.delete(contactPipelineEntries).where(eq(contactPipelineEntries.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That card doesn't exist.");
      await logContactEvents(tx, s.orgId, s.userId, [deleted[0]!.contactId], "contact.pipeline_removed", {}, { touch: false });
      return { ok: true };
    }),
  );

}
