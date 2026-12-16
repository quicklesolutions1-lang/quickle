/**
 * Workflow engine. Runs inside the background worker.
 *
 * Each run's state (which step it's on, what it's waiting for, until when) is
 * stored in workflow_runs, so a wait of three days survives restarts: the
 * worker simply picks the run up again when its wake time comes.
 */
import { and, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import {
  CONDITION_OPS,
  NODE_LABELS,
  WORKFLOW_FIELDS,
  durationLabel,
  durationMs,
  formatPhone,
  renderTemplate,
  type Condition,
  type NodeConfig,
  type WorkflowGraph,
  type WorkflowNode,
} from "@quickle/shared";
import {
  contactPipelineEntries,
  contactTags,
  contacts,
  customFieldValues,
  messages,
  notifications,
  pipelineStages,
  tags,
  tasks,
  withOrg,
  workflowRunSteps,
  workflowRuns,
  workflowVersions,
  workflows,
  type Database,
  type OrgTx,
} from "@quickle/db";
import type { FastifyBaseLogger } from "fastify";
import { logContactEvents } from "../lib/contact-events.js";
import { writeCustomValues } from "../lib/contacts.js";
import { UserError } from "../lib/errors.js";
import { orgSchedule, skipReasonSql, windowState } from "../sms/campaigns.js";
import { queueOutbound } from "../sms/messaging.js";
import { nextNode } from "./triggers.js";

type Run = typeof workflowRuns.$inferSelect;
type Contact = typeof contacts.$inferSelect;
type Outcome = "done" | "skipped" | "waiting" | "failed";

/** Most steps one run takes in one go (a safety net; graphs can't loop). */
const MAX_STEPS_PER_PASS = 50;
/** Tries for a step that hits an unexpected error before the run fails. */
export const MAX_STEP_ATTEMPTS = 3;
/** A claimed run is left alone this long; if the worker dies, it's picked up again after. */
const LEASE_MS = 5 * 60_000;

function retryDelay(attempt: number) {
  return [60_000, 5 * 60_000, 30 * 60_000][attempt - 1] ?? 30 * 60_000;
}

const SKIP_TEXT: Record<string, string> = {
  deleted: "Not sent: the contact was deleted.",
  no_phone: "Not sent: the contact has no phone number.",
  opted_out: "Not sent: the contact opted out.",
  no_consent: "Not sent: the contact hasn't opted in or texted you first.",
};

type StepResult =
  | { outcome: "done" | "skipped"; detail: string; handle?: string }
  | { outcome: "waiting"; detail: string; waitingFor: "delay" | "reply" | "send_hours"; wakeAt: Date; waitUntil?: Date }
  | { outcome: "end"; detail: string };

interface Ctx {
  tx: OrgTx;
  orgId: string;
  run: Run;
  contact: Contact;
  graph: WorkflowGraph;
  workflow: typeof workflows.$inferSelect;
  now: Date;
}

/* ------------------------------ Conditions ------------------------------ */

async function fieldValue(tx: OrgTx, contact: Contact, field: string): Promise<string> {
  if (field.startsWith("custom:")) {
    const [row] = await tx
      .select({ value: customFieldValues.value })
      .from(customFieldValues)
      .where(and(eq(customFieldValues.contactId, contact.id), eq(customFieldValues.fieldId, field.slice(7))));
    const v = row?.value;
    return v === null || v === undefined ? "" : String(v);
  }
  return String((contact as Record<string, unknown>)[field] ?? "");
}

async function checkCondition(tx: OrgTx, contact: Contact, c: Condition): Promise<boolean> {
  switch (c.type) {
    case "has_tag":
    case "not_has_tag": {
      const [row] = await tx.select({ id: contactTags.tagId }).from(contactTags).where(and(eq(contactTags.contactId, contact.id), eq(contactTags.tagId, c.tagId)));
      return c.type === "has_tag" ? !!row : !row;
    }
    case "in_stage": {
      const [row] = await tx
        .select({ id: contactPipelineEntries.id })
        .from(contactPipelineEntries)
        .where(and(eq(contactPipelineEntries.contactId, contact.id), eq(contactPipelineEntries.stageId, c.stageId)));
      return !!row;
    }
    case "consent":
      return contact.consentStatus === c.status;
    case "texted_you":
      return !!contact.firstInboundAt;
    case "field": {
      const v = (await fieldValue(tx, contact, c.field)).trim().toLowerCase();
      const want = c.value.trim().toLowerCase();
      if (c.op === "is_empty") return v === "";
      if (c.op === "is_not_empty") return v !== "";
      if (c.op === "equals") return v === want;
      if (c.op === "not_equals") return v !== want;
      return v.includes(want);
    }
  }
}

function conditionText(c: Condition) {
  if (c.type === "field") {
    const label = c.field.startsWith("custom:") ? "Custom field" : (WORKFLOW_FIELDS as Record<string, string>)[c.field] ?? c.field;
    return `${label} ${CONDITION_OPS[c.op]}${c.op === "is_empty" || c.op === "is_not_empty" ? "" : ` "${c.value}"`}`;
  }
  return { has_tag: "Has tag", not_has_tag: "Doesn't have tag", in_stage: "In stage", consent: `Consent is ${c.type === "consent" ? c.status.replace("_", " ") : ""}`, texted_you: "Has texted you" }[c.type];
}

/* ------------------------------ Steps ------------------------------ */

async function runStep(ctx: Ctx, node: WorkflowNode): Promise<StepResult> {
  const { tx, orgId, contact, now } = ctx;
  switch (node.type) {
    case "trigger":
      return { outcome: "done", detail: "Started" };

    case "send_sms": {
      const cfg = node.config as NodeConfig<"send_sms">;
      const [check] = await tx.select({ reason: skipReasonSql }).from(contacts).where(eq(contacts.id, contact.id));
      if (check?.reason) return { outcome: "skipped", detail: SKIP_TEXT[check.reason] ?? "Not sent." };
      // Texts follow the send schedule's hours (and so quiet hours).
      const { org, schedule, timeZone } = await orgSchedule(tx, orgId);
      const w = windowState(schedule, timeZone, now);
      if (!w.openNow) {
        if (!w.nextOpenAt) return { outcome: "skipped", detail: "Not sent: every day is turned off in your send schedule." };
        return { outcome: "waiting", detail: "Waiting for your send hours", waitingFor: "send_hours", wakeAt: w.nextOpenAt };
      }
      const body = renderTemplate(cfg.body, { firstName: contact.firstName, lastName: contact.lastName, businessName: contact.businessName, myBusiness: org.name }).trim();
      try {
        await tx.transaction((inner) =>
          queueOutbound(inner, { orgId, contactId: contact.id, phoneNumberId: cfg.phoneNumberId, body, source: "workflow", userId: ctx.workflow.createdByUserId }),
        );
      } catch (error) {
        if (error instanceof UserError && error.statusCode === 409) return { outcome: "skipped", detail: SKIP_TEXT.opted_out! };
        throw error;
      }
      return { outcome: "done", detail: `Sent: "${body.length > 80 ? `${body.slice(0, 79)}…` : body}"` };
    }

    case "wait": {
      const cfg = node.config as NodeConfig<"wait">;
      return { outcome: "waiting", detail: `Waiting ${durationLabel(cfg)}`, waitingFor: "delay", wakeAt: new Date(now.getTime() + durationMs(cfg)) };
    }

    case "wait_reply": {
      const cfg = node.config as NodeConfig<"wait_reply">;
      const until = new Date(now.getTime() + durationMs(cfg));
      return { outcome: "waiting", detail: `Waiting up to ${durationLabel(cfg)} for a reply`, waitingFor: "reply", wakeAt: until, waitUntil: until };
    }

    case "if_else": {
      const cfg = node.config as NodeConfig<"if_else">;
      const results: boolean[] = [];
      for (const c of cfg.conditions) results.push(await checkCondition(tx, contact, c));
      const yes = cfg.match === "all" ? results.every(Boolean) : results.some(Boolean);
      return { outcome: "done", detail: `${yes ? "Yes" : "No"} (${cfg.conditions.map(conditionText).join(cfg.match === "all" ? " and " : " or ")})`, handle: yes ? "yes" : "no" };
    }

    case "add_tag":
    case "remove_tag": {
      const cfg = node.config as NodeConfig<"add_tag">;
      const [tag] = await tx.select().from(tags).where(eq(tags.id, cfg.tagId));
      if (!tag) return { outcome: "skipped", detail: "Skipped: that tag was deleted." };
      if (node.type === "add_tag") {
        await tx.insert(contactTags).values({ orgId, contactId: contact.id, tagId: tag.id }).onConflictDoNothing();
        await logContactEvents(tx, orgId, null, [contact.id], "contact.tagged", { tagIds: [tag.id], via: "workflow" }, { touch: false, triggers: false });
        return { outcome: "done", detail: `Added tag "${tag.name}"` };
      }
      await tx.delete(contactTags).where(and(eq(contactTags.contactId, contact.id), eq(contactTags.tagId, tag.id)));
      await logContactEvents(tx, orgId, null, [contact.id], "contact.untagged", { tagIds: [tag.id], via: "workflow" }, { touch: false, triggers: false });
      return { outcome: "done", detail: `Removed tag "${tag.name}"` };
    }

    case "update_field": {
      const cfg = node.config as NodeConfig<"update_field">;
      const value = renderTemplate(cfg.value, { firstName: contact.firstName, lastName: contact.lastName, businessName: contact.businessName });
      if (cfg.field.startsWith("custom:")) {
        await writeCustomValues(tx, orgId, contact.id, { [cfg.field.slice(7)]: value || null });
      } else {
        let v: string | null = value.trim() || null;
        if (cfg.field === "email" && v) {
          v = v.toLowerCase();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new UserError(400, `"${v}" isn't a valid email address.`);
        }
        await tx.update(contacts).set({ [cfg.field]: v }).where(eq(contacts.id, contact.id));
      }
      await logContactEvents(tx, orgId, null, [contact.id], "contact.updated", { fields: [cfg.field.startsWith("custom:") ? "custom field" : cfg.field], via: "workflow" }, { touch: false, triggers: false });
      const label = cfg.field.startsWith("custom:") ? "a custom field" : (WORKFLOW_FIELDS as Record<string, string>)[cfg.field];
      return { outcome: "done", detail: value ? `Set ${label} to "${value}"` : `Cleared ${label}` };
    }

    case "move_stage": {
      const cfg = node.config as NodeConfig<"move_stage">;
      const [stage] = await tx.select().from(pipelineStages).where(and(eq(pipelineStages.id, cfg.stageId), eq(pipelineStages.pipelineId, cfg.pipelineId)));
      if (!stage) return { outcome: "skipped", detail: "Skipped: that pipeline stage was deleted." };
      await tx
        .insert(contactPipelineEntries)
        .values({ orgId, contactId: contact.id, pipelineId: stage.pipelineId, stageId: stage.id, position: 0 })
        .onConflictDoUpdate({ target: [contactPipelineEntries.contactId, contactPipelineEntries.pipelineId], set: { stageId: stage.id, updatedAt: sql`now()` } });
      await logContactEvents(tx, orgId, null, [contact.id], "contact.stage_changed", { stage: stage.name, stageId: stage.id, pipelineId: stage.pipelineId, via: "workflow" }, { triggers: false });
      return { outcome: "done", detail: `Moved to "${stage.name}"` };
    }

    case "create_task": {
      const cfg = node.config as NodeConfig<"create_task">;
      const title = renderTemplate(cfg.title, { firstName: contact.firstName, lastName: contact.lastName, businessName: contact.businessName });
      await tx.insert(tasks).values({
        orgId,
        contactId: contact.id,
        title,
        assigneeId: ctx.workflow.createdByUserId,
        dueAt: new Date(now.getTime() + cfg.dueInDays * 86_400_000),
        priority: cfg.priority,
      });
      await logContactEvents(tx, orgId, null, [contact.id], "contact.task_created", { title, via: "workflow" }, { touch: false, triggers: false });
      return { outcome: "done", detail: `Created task "${title}"` };
    }

    case "notify": {
      const cfg = node.config as NodeConfig<"notify">;
      const body = renderTemplate(cfg.message, { firstName: contact.firstName, lastName: contact.lastName, businessName: contact.businessName });
      await tx.insert(notifications).values({ orgId, title: `${ctx.workflow.name}: ${contactName(contact)}`, body, link: `/contacts/${contact.id}` });
      return { outcome: "done", detail: "Sent you a notification" };
    }

    case "end":
      return { outcome: "end", detail: "Ended" };
  }
}

export function contactName(c: { firstName: string | null; lastName: string | null; businessName?: string | null; phone?: string | null }) {
  return [c.firstName, c.lastName].filter(Boolean).join(" ") || c.businessName || (c.phone ? formatPhone(c.phone) : "") || "Unnamed contact";
}

/* ------------------------------ Running ------------------------------ */

async function logStep(tx: OrgTx, run: Run, node: { id: string; type: string }, outcome: Outcome, detail: string) {
  // clock_timestamp: steps saved in one transaction still sort in the order they happened.
  await tx.insert(workflowRunSteps).values({ orgId: run.orgId, runId: run.id, nodeId: node.id, nodeType: node.type, outcome, detail, createdAt: sql`clock_timestamp()` });
}

async function finish(tx: OrgTx, run: Run, status: "completed" | "failed" | "cancelled", now: Date, error: string | null = null) {
  await tx
    .update(workflowRuns)
    .set({ status, nodeId: null, waitingFor: null, wakeAt: null, waitStartedAt: null, waitUntil: null, finishedAt: now, error })
    .where(eq(workflowRuns.id, run.id));
}

/** Did the contact text in after `since`? */
async function repliedSince(tx: OrgTx, contactId: string, since: Date) {
  const [row] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.contactId, contactId), eq(messages.direction, "inbound"), gt(messages.createdAt, since)))
    .limit(1);
  return !!row;
}

/** Move one run forward as far as it can go right now. */
export async function advanceRun(tx: OrgTx, runId: string, now: Date) {
  const [run] = await tx.select().from(workflowRuns).where(eq(workflowRuns.id, runId)).for("update");
  if (!run || run.status !== "active") return;
  const [workflow] = await tx.select().from(workflows).where(eq(workflows.id, run.workflowId));
  if (!workflow || workflow.status !== "active") {
    // Paused: the run stays where it is. It isn't picked up while the workflow
    // is paused, and carries on (or finishes its wait) once it's turned back on.
    await tx.update(workflowRuns).set({ wakeAt: run.waitUntil ?? now }).where(eq(workflowRuns.id, run.id));
    return;
  }
  const [version] = await tx.select().from(workflowVersions).where(eq(workflowVersions.id, run.versionId));
  const graph = version!.graph as unknown as WorkflowGraph;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  let state = run;
  for (let step = 0; step < MAX_STEPS_PER_PASS; step++) {
    const [contact] = await tx.select().from(contacts).where(eq(contacts.id, state.contactId));
    if (!contact || contact.deletedAt) {
      await finish(tx, state, "cancelled", now, "The contact was deleted.");
      return;
    }
    if (!state.nodeId) {
      await finish(tx, state, "completed", now);
      return;
    }
    const node = byId.get(state.nodeId);
    if (!node) {
      await finish(tx, state, "failed", now, "This step no longer exists in the workflow.");
      return;
    }

    let result: StepResult;
    if (state.waitingFor === "delay") {
      result = { outcome: "done", detail: "Wait finished" };
    } else if (state.waitingFor === "reply") {
      if (await repliedSince(tx, contact.id, state.waitStartedAt!)) {
        result = { outcome: "done", detail: "They replied", handle: "replied" };
      } else if (state.waitUntil && now >= state.waitUntil) {
        result = { outcome: "done", detail: "No reply in time", handle: "no_reply" };
      } else {
        // Woken early but no reply yet: keep waiting.
        await tx.update(workflowRuns).set({ wakeAt: state.waitUntil }).where(eq(workflowRuns.id, state.id));
        return;
      }
    } else {
      try {
        result = await tx.transaction((inner) => runStep({ tx: inner, orgId: state.orgId, run: state, contact, graph, workflow, now }, node));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const attempts = state.attempts + 1;
        if (error instanceof UserError || attempts >= MAX_STEP_ATTEMPTS) {
          // A problem a retry won't fix (or one that kept happening): stop and say why.
          await logStep(tx, state, node, "failed", message);
          await finish(tx, state, "failed", now, `${NODE_LABELS[node.type]}: ${message}`);
          return;
        }
        await logStep(tx, state, node, "failed", `${message} Trying again soon.`);
        await tx
          .update(workflowRuns)
          .set({ attempts, waitingFor: "retry", wakeAt: new Date(now.getTime() + retryDelay(attempts)) })
          .where(eq(workflowRuns.id, state.id));
        return;
      }
    }

    if (result.outcome === "waiting") {
      await logStep(tx, state, node, "waiting", result.detail);
      await tx
        .update(workflowRuns)
        .set({ waitingFor: result.waitingFor, wakeAt: result.wakeAt, waitStartedAt: now, waitUntil: result.waitUntil ?? null, attempts: 0 })
        .where(eq(workflowRuns.id, state.id));
      return;
    }
    await logStep(tx, state, node, result.outcome === "end" ? "done" : result.outcome, result.detail);
    const next = result.outcome === "end" ? null : nextNode(graph, node.id, result.handle ?? "next");
    const [updated] = await tx
      .update(workflowRuns)
      .set({ nodeId: next, waitingFor: null, waitStartedAt: null, waitUntil: null, attempts: 0, wakeAt: now })
      .where(eq(workflowRuns.id, state.id))
      .returning();
    state = updated!;
  }
  // Safety net: carry on in the next pass.
  await tx.update(workflowRuns).set({ wakeAt: now }).where(eq(workflowRuns.id, state.id));
}

/**
 * One pass of the engine across all workspaces: claim runs whose wake time
 * has come (system lookup), then move each forward inside its workspace.
 */
export async function runWorkflows(db: Database, now: Date = new Date(), log?: FastifyBaseLogger): Promise<number> {
  let done = 0;
  for (let batch = 0; batch < 20; batch++) {
    const claimed = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: workflowRuns.id, orgId: workflowRuns.orgId })
        .from(workflowRuns)
        .innerJoin(workflows, eq(workflows.id, workflowRuns.workflowId))
        .where(and(eq(workflowRuns.status, "active"), lte(workflowRuns.wakeAt, now), eq(workflows.status, "active")))
        .orderBy(asc(workflowRuns.wakeAt))
        .limit(50)
        .for("update", { of: workflowRuns, skipLocked: true });
      if (rows.length) {
        await tx
          .update(workflowRuns)
          .set({ wakeAt: new Date(now.getTime() + LEASE_MS) })
          .where(inArray(workflowRuns.id, rows.map((r) => r.id)));
      }
      return rows;
    });
    if (!claimed.length) break;
    for (const { id, orgId } of claimed) {
      try {
        await withOrg(db, orgId, (tx) => advanceRun(tx, id, now));
        done++;
      } catch (error) {
        if (!log) throw error;
        log.error({ err: error, runId: id }, "workflow run failed");
      }
    }
  }
  return done;
}

/** A text came in: wake any run waiting for this contact's reply. */
export async function wakeReplyWaiters(tx: OrgTx, contactId: string, now = new Date()) {
  await tx
    .update(workflowRuns)
    .set({ wakeAt: now })
    .where(and(eq(workflowRuns.contactId, contactId), eq(workflowRuns.status, "active"), eq(workflowRuns.waitingFor, "reply")));
}
