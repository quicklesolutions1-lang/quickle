/**
 * Starting workflows. Called in the same transaction as the change that
 * triggers them (a new contact, a tag, a stage move, a text coming in), so a
 * workflow starts exactly when the change is saved, and never if it is rolled back.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { NODE_LABELS, type Trigger, type TriggerKind, type WorkflowGraph } from "@quickle/shared";
import { workflowRunSteps, workflowRuns, workflowVersions, workflows, type OrgTx } from "@quickle/db";

export interface TriggerEvent {
  kind: TriggerKind;
  contactIds: string[];
  /** Details used to match a workflow's trigger settings. */
  data: { imported?: boolean; fields?: string[]; tagIds?: string[]; pipelineId?: string; stageId?: string; text?: string };
  /** Unique per event, so the same event can never start a workflow twice. */
  key?: string;
  /** Human words for the run history, e.g. "Tag added". */
  detail?: string;
}

/** Which activity-log actions start workflows. */
export function eventFromAction(action: string, contactIds: string[], details: Record<string, unknown>): TriggerEvent | null {
  switch (action) {
    case "contact.created":
      return { kind: "contact_created", contactIds, data: { imported: false }, detail: details.via === "text" ? "Created when they texted in" : details.via === "website" ? "Created from the website form" : "Contact created" };
    case "contact.imported":
      return { kind: "contact_created", contactIds, data: { imported: true }, detail: "Created by a CSV import" };
    case "contact.updated":
      return { kind: "contact_updated", contactIds, data: { fields: Array.isArray(details.fields) ? (details.fields as string[]) : [] }, detail: "Contact updated" };
    case "contact.tagged":
      return { kind: "tag_added", contactIds, data: { tagIds: Array.isArray(details.tagIds) ? (details.tagIds as string[]) : [] }, detail: "Tag added" };
    case "contact.stage_changed":
      if (typeof details.stageId !== "string" || typeof details.pipelineId !== "string") return null;
      return { kind: "stage_changed", contactIds, data: { stageId: details.stageId, pipelineId: details.pipelineId }, detail: `Moved to ${String(details.stage ?? "a new stage")}` };
    default:
      return null;
  }
}

function matches(trigger: Trigger, data: TriggerEvent["data"]) {
  switch (trigger.kind) {
    case "contact_created":
      return trigger.includeImported || !data.imported;
    case "contact_updated":
      return trigger.field === "any" || (data.fields ?? []).includes(trigger.field);
    case "tag_added":
      return (data.tagIds ?? []).includes(trigger.tagId);
    case "stage_changed":
      return data.pipelineId === trigger.pipelineId && (!trigger.stageId || data.stageId === trigger.stageId);
    case "message_received":
      return !trigger.contains || (data.text ?? "").toLowerCase().includes(trigger.contains.toLowerCase());
  }
}

/** The step after the trigger, or null if none is connected. */
export function nextNode(graph: WorkflowGraph, nodeId: string, handle = "next") {
  return graph.edges.find((e) => e.source === nodeId && e.sourceHandle === handle)?.target ?? null;
}

/** Start every active workflow whose trigger matches. Returns how many runs started. */
export async function startWorkflows(tx: OrgTx, orgId: string, event: TriggerEvent, now = new Date()): Promise<number> {
  if (!event.contactIds.length) return 0;
  const active = await tx
    .select({ id: workflows.id, versionId: workflows.currentVersionId })
    .from(workflows)
    .where(and(eq(workflows.status, "active"), eq(workflows.triggerKind, event.kind)));
  if (!active.length) return 0;
  const versions = await tx
    .select()
    .from(workflowVersions)
    .where(inArray(workflowVersions.id, active.map((w) => w.versionId).filter((v): v is string => !!v)));
  const key = event.key ?? `event:${randomUUID()}`;
  let started = 0;
  for (const wf of active) {
    const version = versions.find((v) => v.id === wf.versionId);
    if (!version) continue;
    const graph = version.graph as unknown as WorkflowGraph;
    const triggerNode = graph.nodes.find((n) => n.type === "trigger");
    const trigger = (triggerNode?.config as { trigger?: Trigger } | undefined)?.trigger;
    if (!triggerNode || !trigger || !matches(trigger, event.data)) continue;
    const first = nextNode(graph, triggerNode.id);
    for (let i = 0; i < event.contactIds.length; i += 1000) {
      const chunk = event.contactIds.slice(i, i + 1000);
      const runs = await tx
        .insert(workflowRuns)
        .values(
          chunk.map((contactId) => ({
            orgId,
            workflowId: wf.id,
            versionId: version.id,
            contactId,
            nodeId: first,
            wakeAt: now,
            eventKey: `${key}:${contactId}`,
          })),
        )
        // Already running for this contact, or this event already started it: skip.
        .onConflictDoNothing()
        .returning({ id: workflowRuns.id });
      if (runs.length) {
        await tx.insert(workflowRunSteps).values(
          runs.map((r) => ({ orgId, runId: r.id, nodeId: triggerNode.id, nodeType: "trigger", outcome: "done" as const, detail: event.detail ?? NODE_LABELS.trigger })),
        );
      }
      started += runs.length;
    }
  }
  return started;
}
