import { randomUUID } from "node:crypto";
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  EMPTY_GRAPH,
  NODE_LABELS,
  TRIGGER_LABELS,
  enrollSchema,
  runQuerySchema,
  validateGraph,
  workflowCreateSchema,
  workflowGraphSchema,
  workflowSaveSchema,
  type Condition,
  type GraphProblem,
  type NotificationEntry,
  type RunDetail,
  type RunEntry,
  type Trigger,
  type WorkflowDetail,
  type WorkflowGraph,
  type WorkflowSummary,
  type WorkflowVersionEntry,
} from "@quickle/shared";
import {
  contacts,
  customFieldDefinitions,
  notifications,
  phoneNumbers,
  pipelineStages,
  pipelines,
  tags,
  workflowRunSteps,
  workflowRuns,
  workflowVersions,
  workflows,
  type OrgTx,
} from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { UserError } from "../lib/errors.js";
import { idParam, inWorkspace } from "../lib/route.js";
import { contactName } from "../workflows/engine.js";
import { nextNode } from "../workflows/triggers.js";

type WorkflowRow = typeof workflows.$inferSelect;
const RUN_PAGE = 50;

const graphOf = (v: unknown) => v as WorkflowGraph;
const triggerOf = (graph: WorkflowGraph): Trigger | null =>
  ((graph.nodes.find((n) => n.type === "trigger")?.config as { trigger?: Trigger | null } | undefined)?.trigger ?? null);

async function getWorkflow(tx: OrgTx, id: string) {
  const [row] = await tx.select().from(workflows).where(eq(workflows.id, id));
  if (!row) throw new UserError(404, "That workflow doesn't exist.");
  return row;
}

/** Problems that need the database: steps pointing at deleted tags, stages, numbers or fields. */
async function referenceProblems(tx: OrgTx, graph: WorkflowGraph): Promise<GraphProblem[]> {
  const problems: GraphProblem[] = [];
  const [tagRows, stageRows, numberRows, fieldRows] = [
    await tx.select({ id: tags.id }).from(tags),
    await tx.select({ id: pipelineStages.id, pipelineId: pipelineStages.pipelineId }).from(pipelineStages),
    await tx.select({ id: phoneNumbers.id }).from(phoneNumbers),
    await tx.select({ id: customFieldDefinitions.id }).from(customFieldDefinitions),
  ];
  const pipelineIds = new Set((await tx.select({ id: pipelines.id }).from(pipelines)).map((p) => p.id));
  const tagIds = new Set(tagRows.map((t) => t.id));
  const stageOk = (pipelineId: string, stageId: string | null) => pipelineIds.has(pipelineId) && (!stageId || stageRows.some((s) => s.id === stageId && s.pipelineId === pipelineId));
  const fieldOk = (f: string) => !f.startsWith("custom:") || fieldRows.some((r) => r.id === f.slice(7));
  for (const node of graph.nodes) {
    const c = node.config as Record<string, unknown>;
    const label = NODE_LABELS[node.type];
    const add = (message: string) => problems.push({ nodeId: node.id, message: `${label}: ${message}` });
    if (node.type === "trigger") {
      const t = c.trigger as Trigger | null;
      if (t?.kind === "tag_added" && !tagIds.has(t.tagId)) add("that tag was deleted.");
      if (t?.kind === "stage_changed" && !stageOk(t.pipelineId, t.stageId)) add("that pipeline or stage was deleted.");
    }
    if ((node.type === "add_tag" || node.type === "remove_tag") && !tagIds.has(String(c.tagId))) add("that tag was deleted.");
    if (node.type === "move_stage" && !stageOk(String(c.pipelineId), String(c.stageId))) add("that pipeline or stage was deleted.");
    if (node.type === "send_sms" && c.phoneNumberId && !numberRows.some((n) => n.id === c.phoneNumberId)) add("that phone number was removed.");
    if (node.type === "update_field" && !fieldOk(String(c.field))) add("that custom field was deleted.");
    if (node.type === "if_else") {
      for (const cond of (c.conditions as Condition[] | undefined) ?? []) {
        if ((cond.type === "has_tag" || cond.type === "not_has_tag") && !tagIds.has(cond.tagId)) add("a condition uses a deleted tag.");
        if (cond.type === "in_stage" && !stageOk(cond.pipelineId, cond.stageId)) add("a condition uses a deleted stage.");
        if (cond.type === "field" && !fieldOk(cond.field)) add("a condition uses a deleted custom field.");
      }
    }
  }
  return problems;
}

async function problemsOf(tx: OrgTx, graph: WorkflowGraph) {
  const basic = validateGraph(graph);
  return basic.length ? basic : referenceProblems(tx, graph);
}

async function triggerLabels(tx: OrgTx, triggers: (Trigger | null)[]) {
  const tagIds = triggers.flatMap((t) => (t?.kind === "tag_added" ? [t.tagId] : []));
  const stageIds = triggers.flatMap((t) => (t?.kind === "stage_changed" && t.stageId ? [t.stageId] : []));
  const pipelineIds = triggers.flatMap((t) => (t?.kind === "stage_changed" ? [t.pipelineId] : []));
  const tagRows = tagIds.length ? await tx.select({ id: tags.id, name: tags.name }).from(tags).where(inArray(tags.id, tagIds)) : [];
  const stageRows = stageIds.length ? await tx.select({ id: pipelineStages.id, name: pipelineStages.name }).from(pipelineStages).where(inArray(pipelineStages.id, stageIds)) : [];
  const pipeRows = pipelineIds.length ? await tx.select({ id: pipelines.id, name: pipelines.name }).from(pipelines).where(inArray(pipelines.id, pipelineIds)) : [];
  return triggers.map((t) => {
    if (!t) return "No trigger yet";
    const base = TRIGGER_LABELS[t.kind];
    if (t.kind === "tag_added") return `${base}: ${tagRows.find((r) => r.id === t.tagId)?.name ?? "(deleted tag)"}`;
    if (t.kind === "stage_changed") {
      const p = pipeRows.find((r) => r.id === t.pipelineId)?.name ?? "(deleted)";
      return t.stageId ? `${base}: ${p} › ${stageRows.find((r) => r.id === t.stageId)?.name ?? "(deleted)"}` : `${base}: ${p}`;
    }
    if (t.kind === "message_received" && t.contains) return `${base} containing "${t.contains}"`;
    if (t.kind === "contact_updated" && t.field !== "any") return `${base}: ${t.field}`;
    if (t.kind === "contact_created" && t.includeImported) return `${base} (including imports)`;
    return base;
  });
}

async function summaries(tx: OrgTx, rows: WorkflowRow[]): Promise<WorkflowSummary[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const counts = await tx
    .select({
      id: workflowRuns.workflowId,
      active: sql<number>`count(*) filter (where ${workflowRuns.status} = 'active')::int`,
      completed: sql<number>`count(*) filter (where ${workflowRuns.status} = 'completed')::int`,
      failed: sql<number>`count(*) filter (where ${workflowRuns.status} = 'failed')::int`,
    })
    .from(workflowRuns)
    .where(inArray(workflowRuns.workflowId, ids))
    .groupBy(workflowRuns.workflowId);
  const versionIds = rows.map((r) => r.currentVersionId).filter((v): v is string => !!v);
  const versions = versionIds.length ? await tx.select().from(workflowVersions).where(inArray(workflowVersions.id, versionIds)) : [];
  const triggers = rows.map((r) => triggerOf(graphOf(r.draft)));
  const labels = await triggerLabels(tx, triggers);
  return rows.map((r, i) => {
    const v = versions.find((x) => x.id === r.currentVersionId);
    const c = counts.find((x) => x.id === r.id);
    return {
      id: r.id,
      name: r.name,
      status: r.status,
      trigger: triggers[i] ?? null,
      triggerLabel: labels[i]!,
      version: v?.version ?? null,
      hasDraftChanges: !v || JSON.stringify(v.graph) !== JSON.stringify(r.draft),
      counts: { active: c?.active ?? 0, completed: c?.completed ?? 0, failed: c?.failed ?? 0 },
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

/** Validate the draft and make it the running version. */
async function publish(tx: OrgTx, row: WorkflowRow, userId: string) {
  const graph = graphOf(row.draft);
  const problems = await problemsOf(tx, graph);
  if (problems.length) throw new UserError(400, `Fix this first: ${problems[0]!.message}`);
  const current = row.currentVersionId ? (await tx.select().from(workflowVersions).where(eq(workflowVersions.id, row.currentVersionId)))[0] : null;
  if (current && JSON.stringify(current.graph) === JSON.stringify(graph)) return current;
  const [{ n }] = (await tx.select({ n: sql<number>`coalesce(max(${workflowVersions.version}), 0)::int` }).from(workflowVersions).where(eq(workflowVersions.workflowId, row.id))) as [{ n: number }];
  const [version] = await tx
    .insert(workflowVersions)
    .values({ orgId: row.orgId, workflowId: row.id, version: n + 1, graph: graph as unknown as Record<string, unknown>, publishedByUserId: userId })
    .returning();
  await tx.update(workflows).set({ currentVersionId: version!.id, triggerKind: triggerOf(graph)?.kind ?? null }).where(eq(workflows.id, row.id));
  return version!;
}

function toRunEntry(r: typeof workflowRuns.$inferSelect, c: typeof contacts.$inferSelect | null, version: number, graph: WorkflowGraph | null): RunEntry {
  const node = r.nodeId && graph ? graph.nodes.find((n) => n.id === r.nodeId) : null;
  return {
    id: r.id,
    contactId: r.contactId,
    contactName: c ? contactName(c) : "Deleted contact",
    status: r.status,
    waitingFor: r.status === "active" ? r.waitingFor : null,
    wakeAt: r.status === "active" ? (r.waitingFor === "reply" ? r.waitUntil : r.wakeAt)?.toISOString() ?? null : null,
    currentStep: node ? NODE_LABELS[node.type] : null,
    version,
    error: r.error,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}

export async function workflowRoutes(app: FastifyInstance) {
  app.get("/api/workflows", async (req): Promise<WorkflowSummary[]> =>
    inWorkspace(app, req, async (tx) => summaries(tx, await tx.select().from(workflows).orderBy(desc(workflows.updatedAt)).limit(500))),
  );

  app.post("/api/workflows", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const { name } = workflowCreateSchema.parse(req.body);
      const [row] = await tx
        .insert(workflows)
        .values({ orgId: s.orgId, name, draft: EMPTY_GRAPH as unknown as Record<string, unknown>, createdByUserId: s.userId })
        .returning();
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "workflow.created", entityType: "workflow", entityId: row!.id, details: { name } });
      reply.code(201);
      return { id: row!.id };
    }),
  );

  app.get("/api/workflows/:id", async (req): Promise<WorkflowDetail> =>
    inWorkspace(app, req, async (tx) => {
      const row = await getWorkflow(tx, idParam(req));
      const [summary] = await summaries(tx, [row]);
      const graph = graphOf(row.draft);
      return { ...summary!, graph, problems: await problemsOf(tx, graph) };
    }),
  );

  /** Save the draft. A running workflow keeps using its published version until you publish again. */
  app.put("/api/workflows/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getWorkflow(tx, idParam(req));
      const input = workflowSaveSchema.parse(req.body);
      await tx.update(workflows).set({ name: input.name, draft: input.graph as unknown as Record<string, unknown> }).where(eq(workflows.id, row.id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "workflow.updated", entityType: "workflow", entityId: row.id, details: { name: input.name } });
      return { problems: await problemsOf(tx, input.graph) };
    }),
  );

  app.post("/api/workflows/:id/validate", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const graph = workflowGraphSchema.parse((req.body as { graph?: unknown } | null)?.graph);
      return { problems: await problemsOf(tx, graph) };
    }),
  );

  /** Turn on (or publish changes to) a workflow. */
  app.post("/api/workflows/:id/activate", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getWorkflow(tx, idParam(req));
      const version = await publish(tx, row, s.userId);
      await tx.update(workflows).set({ status: "active" }).where(eq(workflows.id, row.id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "workflow.activated", entityType: "workflow", entityId: row.id, details: { name: row.name, version: version.version } });
      app.messaging.kick();
      return { ok: true, version: version.version };
    }),
  );

  app.post("/api/workflows/:id/pause", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getWorkflow(tx, idParam(req));
      if (row.status !== "active") throw new UserError(409, "Only a running workflow can be paused.");
      await tx.update(workflows).set({ status: "paused" }).where(eq(workflows.id, row.id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "workflow.paused", entityType: "workflow", entityId: row.id, details: { name: row.name } });
      return { ok: true };
    }),
  );

  /** Turn back on with the same version (contacts part-way through carry on). */
  app.post("/api/workflows/:id/resume", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getWorkflow(tx, idParam(req));
      if (row.status !== "paused" || !row.currentVersionId) throw new UserError(409, "Only a paused workflow can be resumed.");
      await tx.update(workflows).set({ status: "active" }).where(eq(workflows.id, row.id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "workflow.resumed", entityType: "workflow", entityId: row.id, details: { name: row.name } });
      app.messaging.kick();
      return { ok: true };
    }),
  );

  /** Stop everyone currently going through the workflow. */
  app.post("/api/workflows/:id/stop-runs", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getWorkflow(tx, idParam(req));
      const stopped = await tx
        .update(workflowRuns)
        .set({ status: "cancelled", nodeId: null, waitingFor: null, wakeAt: null, finishedAt: sql`now()`, error: "Stopped by you." })
        .where(and(eq(workflowRuns.workflowId, row.id), eq(workflowRuns.status, "active")))
        .returning({ id: workflowRuns.id });
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "workflow.runs_stopped", entityType: "workflow", entityId: row.id, details: { name: row.name, count: stopped.length } });
      return { stopped: stopped.length };
    }),
  );

  app.delete("/api/workflows/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getWorkflow(tx, idParam(req));
      if (row.status === "active") throw new UserError(409, "Pause the workflow before deleting it.");
      const [{ active }] = (await tx.select({ active: count() }).from(workflowRuns).where(and(eq(workflowRuns.workflowId, row.id), eq(workflowRuns.status, "active")))) as [{ active: number }];
      if (active > 0) throw new UserError(409, `${active} ${active === 1 ? "contact is" : "contacts are"} still part-way through. Stop them first.`);
      await tx.delete(workflows).where(eq(workflows.id, row.id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "workflow.deleted", entityType: "workflow", entityId: row.id, details: { name: row.name } });
      return { ok: true };
    }),
  );

  /** Put one contact through the workflow now (for trying it out, or by hand). */
  app.post("/api/workflows/:id/enroll", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getWorkflow(tx, idParam(req));
      const { contactId } = enrollSchema.parse(req.body);
      if (row.status !== "active" || !row.currentVersionId) throw new UserError(409, "Turn the workflow on first.");
      const [contact] = await tx.select().from(contacts).where(and(eq(contacts.id, contactId), isNull(contacts.deletedAt)));
      if (!contact) throw new UserError(404, "That contact doesn't exist.");
      const [version] = await tx.select().from(workflowVersions).where(eq(workflowVersions.id, row.currentVersionId));
      const graph = graphOf(version!.graph);
      const trigger = graph.nodes.find((n) => n.type === "trigger")!;
      const [run] = await tx
        .insert(workflowRuns)
        .values({ orgId: s.orgId, workflowId: row.id, versionId: version!.id, contactId, nodeId: nextNode(graph, trigger.id), wakeAt: new Date(), eventKey: `manual:${randomUUID()}` })
        .onConflictDoNothing()
        .returning();
      if (!run) throw new UserError(409, `${contactName(contact)} is already part-way through this workflow.`);
      await tx.insert(workflowRunSteps).values({ orgId: s.orgId, runId: run.id, nodeId: trigger.id, nodeType: "trigger", outcome: "done", detail: "Added by you" });
      app.messaging.kick();
      return { runId: run.id };
    }),
  );

  app.get("/api/workflows/:id/versions", async (req): Promise<WorkflowVersionEntry[]> =>
    inWorkspace(app, req, async (tx) => {
      const row = await getWorkflow(tx, idParam(req));
      const rows = await tx
        .select({ v: workflowVersions, runs: sql<number>`(select count(*)::int from workflow_runs r where r.version_id = "workflow_versions"."id")` })
        .from(workflowVersions)
        .where(eq(workflowVersions.workflowId, row.id))
        .orderBy(desc(workflowVersions.version));
      return rows.map(({ v, runs }) => ({ id: v.id, version: v.version, createdAt: v.createdAt.toISOString(), current: v.id === row.currentVersionId, runs }));
    }),
  );

  /** Copy an older version back into the editor (it runs once you publish it). */
  app.post("/api/workflows/:id/versions/:versionId/restore", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const row = await getWorkflow(tx, idParam(req));
      const [v] = await tx.select().from(workflowVersions).where(and(eq(workflowVersions.id, idParam(req, "versionId")), eq(workflowVersions.workflowId, row.id)));
      if (!v) throw new UserError(404, "That version doesn't exist.");
      await tx.update(workflows).set({ draft: v.graph }).where(eq(workflows.id, row.id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "workflow.version_restored", entityType: "workflow", entityId: row.id, details: { name: row.name, version: v.version } });
      return { ok: true };
    }),
  );

  app.get("/api/workflows/:id/runs", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const row = await getWorkflow(tx, idParam(req));
      const q = runQuerySchema.parse(req.query);
      const where = and(eq(workflowRuns.workflowId, row.id), q.status === "all" ? undefined : eq(workflowRuns.status, q.status));
      const rows = await tx
        .select({ r: workflowRuns, c: contacts, v: workflowVersions })
        .from(workflowRuns)
        .leftJoin(contacts, eq(contacts.id, workflowRuns.contactId))
        .innerJoin(workflowVersions, eq(workflowVersions.id, workflowRuns.versionId))
        .where(where)
        .orderBy(desc(workflowRuns.startedAt), desc(workflowRuns.id))
        .limit(RUN_PAGE)
        .offset((q.page - 1) * RUN_PAGE);
      const [total] = await tx.select({ n: count() }).from(workflowRuns).where(where);
      return {
        runs: rows.map(({ r, c, v }) => toRunEntry(r, c, v.version, graphOf(v.graph))),
        total: total?.n ?? 0,
        pageSize: RUN_PAGE,
      };
    }),
  );

  app.get("/api/workflow-runs/:id", async (req): Promise<RunDetail> =>
    inWorkspace(app, req, async (tx) => {
      const [row] = await tx
        .select({ r: workflowRuns, c: contacts, v: workflowVersions, w: workflows })
        .from(workflowRuns)
        .leftJoin(contacts, eq(contacts.id, workflowRuns.contactId))
        .innerJoin(workflowVersions, eq(workflowVersions.id, workflowRuns.versionId))
        .innerJoin(workflows, eq(workflows.id, workflowRuns.workflowId))
        .where(eq(workflowRuns.id, idParam(req)));
      if (!row) throw new UserError(404, "That run doesn't exist.");
      const graph = graphOf(row.v.graph);
      const steps = await tx.select().from(workflowRunSteps).where(eq(workflowRunSteps.runId, row.r.id)).orderBy(workflowRunSteps.createdAt, workflowRunSteps.id);
      return {
        ...toRunEntry(row.r, row.c, row.v.version, graph),
        workflowId: row.w.id,
        workflowName: row.w.name,
        steps: steps.map((st) => ({
          id: st.id,
          nodeId: st.nodeId,
          label: NODE_LABELS[st.nodeType as keyof typeof NODE_LABELS] ?? st.nodeType,
          outcome: st.outcome,
          detail: st.detail,
          createdAt: st.createdAt.toISOString(),
        })),
      };
    }),
  );

  app.post("/api/workflow-runs/:id/stop", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const [run] = await tx
        .update(workflowRuns)
        .set({ status: "cancelled", nodeId: null, waitingFor: null, wakeAt: null, finishedAt: sql`now()`, error: "Stopped by you." })
        .where(and(eq(workflowRuns.id, idParam(req)), eq(workflowRuns.status, "active")))
        .returning({ id: workflowRuns.id });
      if (!run) throw new UserError(409, "This run has already finished.");
      return { ok: true };
    }),
  );

  /* ------------------------------ Notifications ------------------------------ */

  app.get("/api/notifications", async (req): Promise<{ unread: number; items: NotificationEntry[] }> =>
    inWorkspace(app, req, async (tx) => {
      const rows = await tx.select().from(notifications).orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(30);
      const [unread] = await tx.select({ n: count() }).from(notifications).where(isNull(notifications.readAt));
      return {
        unread: unread?.n ?? 0,
        items: rows.map((n) => ({ id: n.id, title: n.title, body: n.body, link: n.link, readAt: n.readAt?.toISOString() ?? null, createdAt: n.createdAt.toISOString() })),
      };
    }),
  );

  app.post("/api/notifications/read", async (req) =>
    inWorkspace(app, req, async (tx) => {
      await tx.update(notifications).set({ readAt: sql`now()` }).where(isNull(notifications.readAt));
      return { ok: true };
    }),
  );
}


