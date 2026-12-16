/**
 * Workflows: a trigger followed by connected steps. The graph is stored as
 * nodes and edges (what the visual builder draws) and run by the server.
 */
import { z } from "zod";
import { STANDARD_FIELDS, type StandardField } from "./crm.js";
import { MESSAGE_MAX, unknownMergeFields } from "./sms.js";

const uuid = z.uuid();

/* ------------------------------ Triggers ------------------------------ */

export const TRIGGER_LABELS = {
  contact_created: "Contact created",
  contact_updated: "Contact updated",
  tag_added: "Tag added",
  stage_changed: "Pipeline stage changed",
  message_received: "Text received",
} as const;
export type TriggerKind = keyof typeof TRIGGER_LABELS;

/** Contact fields a workflow can change or check (phone stays manual). */
export const WORKFLOW_FIELDS = Object.fromEntries(Object.entries(STANDARD_FIELDS).filter(([k]) => k !== "phone")) as Record<Exclude<StandardField, "phone">, string>;
export type WorkflowField = keyof typeof WORKFLOW_FIELDS;
const standardField = z.enum(Object.keys(WORKFLOW_FIELDS) as [WorkflowField, ...WorkflowField[]]);
/** A standard field name, or "custom:<field id>". */
const fieldRef = z.union([standardField, z.string().regex(/^custom:[0-9a-f-]{36}$/)]);
export type FieldRef = z.infer<typeof fieldRef>;

export const triggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("contact_created"), includeImported: z.boolean().default(false) }),
  z.object({ kind: z.literal("contact_updated"), field: z.union([z.literal("any"), standardField, z.literal("phone")]).default("any") }),
  z.object({ kind: z.literal("tag_added"), tagId: uuid }),
  z.object({ kind: z.literal("stage_changed"), pipelineId: uuid, stageId: uuid.nullable().default(null) }),
  z.object({ kind: z.literal("message_received"), contains: z.string().trim().max(100).default("") }),
]);
export type Trigger = z.infer<typeof triggerSchema>;

/* ------------------------------ Conditions ------------------------------ */

export const CONDITION_OPS = { equals: "is", not_equals: "is not", contains: "contains", is_empty: "is empty", is_not_empty: "is not empty" } as const;

export const conditionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("has_tag"), tagId: uuid }),
  z.object({ type: z.literal("not_has_tag"), tagId: uuid }),
  z.object({ type: z.literal("in_stage"), pipelineId: uuid, stageId: uuid }),
  z.object({ type: z.literal("consent"), status: z.enum(["opted_in", "none", "opted_out"]) }),
  z.object({ type: z.literal("texted_you") }),
  z.object({
    type: z.literal("field"),
    field: fieldRef,
    op: z.enum(Object.keys(CONDITION_OPS) as [keyof typeof CONDITION_OPS, ...(keyof typeof CONDITION_OPS)[]]),
    value: z.string().max(200).default(""),
  }),
]);
export type Condition = z.infer<typeof conditionSchema>;

/* ------------------------------ Steps ------------------------------ */

export const WAIT_UNITS = { minutes: "minutes", hours: "hours", days: "days" } as const;
const duration = {
  amount: z.number().int().min(1, "Wait at least 1.").max(365, "Wait at most 365."),
  unit: z.enum(["minutes", "hours", "days"]),
};
export function durationMs(d: { amount: number; unit: keyof typeof WAIT_UNITS }) {
  return d.amount * { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[d.unit];
}
export function durationLabel(d: { amount: number; unit: keyof typeof WAIT_UNITS }) {
  return `${d.amount} ${d.amount === 1 ? d.unit.slice(0, -1) : d.unit}`;
}

export const nodeConfigSchemas = {
  trigger: z.object({ trigger: triggerSchema.nullable() }),
  send_sms: z.object({ body: z.string().trim().min(1, "Write the text.").max(MESSAGE_MAX), phoneNumberId: uuid.nullable().default(null) }),
  wait: z.object(duration),
  wait_reply: z.object(duration),
  if_else: z.object({ match: z.enum(["all", "any"]).default("all"), conditions: z.array(conditionSchema).min(1, "Add a condition.").max(10) }),
  add_tag: z.object({ tagId: uuid }),
  remove_tag: z.object({ tagId: uuid }),
  update_field: z.object({ field: fieldRef, value: z.string().trim().max(500) }),
  move_stage: z.object({ pipelineId: uuid, stageId: uuid }),
  create_task: z.object({ title: z.string().trim().min(1, "Give the task a title.").max(200), dueInDays: z.number().int().min(0).max(365), priority: z.enum(["low", "normal", "high"]) }),
  notify: z.object({ message: z.string().trim().min(1, "Write the notification.").max(500) }),
  end: z.object({}),
} as const;
export type NodeType = keyof typeof nodeConfigSchemas;
export type NodeConfig<T extends NodeType> = z.infer<(typeof nodeConfigSchemas)[T]>;

export const NODE_LABELS: Record<NodeType, string> = {
  trigger: "Trigger",
  send_sms: "Send a text",
  wait: "Wait",
  wait_reply: "Wait for a reply",
  if_else: "If / else",
  add_tag: "Add a tag",
  remove_tag: "Remove a tag",
  update_field: "Update a field",
  move_stage: "Move pipeline stage",
  create_task: "Create a task",
  notify: "Notify me",
  end: "End",
};

/** The steps you can add, in menu order. */
export const ACTION_TYPES = ["send_sms", "wait", "wait_reply", "if_else", "add_tag", "remove_tag", "update_field", "move_stage", "create_task", "notify", "end"] as const satisfies readonly NodeType[];

/** Exits a step has; a step with one exit uses "next". */
export const NODE_HANDLES: Record<NodeType, readonly string[]> = {
  trigger: ["next"],
  send_sms: ["next"],
  wait: ["next"],
  wait_reply: ["replied", "no_reply"],
  if_else: ["yes", "no"],
  add_tag: ["next"],
  remove_tag: ["next"],
  update_field: ["next"],
  move_stage: ["next"],
  create_task: ["next"],
  notify: ["next"],
  end: [],
};
export const HANDLE_LABELS: Record<string, string> = { next: "", yes: "Yes", no: "No", replied: "Replied", no_reply: "No reply" };

export const DEFAULT_CONFIGS: { [T in NodeType]: unknown } = {
  trigger: { trigger: null },
  send_sms: { body: "", phoneNumberId: null },
  wait: { amount: 1, unit: "days" },
  wait_reply: { amount: 1, unit: "days" },
  if_else: { match: "all", conditions: [] },
  add_tag: { tagId: "" },
  remove_tag: { tagId: "" },
  update_field: { field: "source", value: "" },
  move_stage: { pipelineId: "", stageId: "" },
  create_task: { title: "", dueInDays: 1, priority: "normal" },
  notify: { message: "" },
  end: {},
};

/* ------------------------------ Graph ------------------------------ */

const nodeTypes = Object.keys(nodeConfigSchemas) as [NodeType, ...NodeType[]];
export const workflowNodeSchema = z.object({
  id: z.string().min(1).max(40),
  type: z.enum(nodeTypes),
  /** Checked per type by validateGraph; drafts may be incomplete. */
  config: z.record(z.string(), z.unknown()),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
});
export const workflowEdgeSchema = z.object({
  id: z.string().min(1).max(100),
  source: z.string().min(1).max(40),
  sourceHandle: z.string().min(1).max(20),
  target: z.string().min(1).max(40),
});
export const workflowGraphSchema = z.object({
  nodes: z.array(workflowNodeSchema).min(1).max(200),
  edges: z.array(workflowEdgeSchema).max(400),
});
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;
export type WorkflowEdge = z.infer<typeof workflowEdgeSchema>;
export type WorkflowGraph = z.infer<typeof workflowGraphSchema>;

export const EMPTY_GRAPH: WorkflowGraph = { nodes: [{ id: "trigger", type: "trigger", config: { trigger: null }, position: { x: 0, y: 0 } }], edges: [] };

export interface GraphProblem {
  nodeId: string | null;
  message: string;
}

/** Everything wrong with a graph that would stop it from running. Empty = ready. */
export function validateGraph(graph: WorkflowGraph): GraphProblem[] {
  const problems: GraphProblem[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  if (byId.size !== graph.nodes.length) problems.push({ nodeId: null, message: "Two steps share the same id." });
  const triggers = graph.nodes.filter((n) => n.type === "trigger");
  if (triggers.length !== 1) problems.push({ nodeId: null, message: "A workflow needs exactly one trigger." });

  for (const node of graph.nodes) {
    const parsed = nodeConfigSchemas[node.type].safeParse(node.config);
    if (!parsed.success) {
      problems.push({ nodeId: node.id, message: `${NODE_LABELS[node.type]}: ${friendlyIssue(parsed.error.issues[0])}` });
      continue;
    }
    if (node.type === "trigger" && !(parsed.data as NodeConfig<"trigger">).trigger) problems.push({ nodeId: node.id, message: "Choose what starts this workflow." });
    if (node.type === "send_sms") {
      const unknown = unknownMergeFields((parsed.data as NodeConfig<"send_sms">).body);
      if (unknown.length) problems.push({ nodeId: node.id, message: `Send a text: Quickle doesn't know {{${unknown[0]}}}.` });
    }
  }

  const out = new Map<string, WorkflowEdge[]>();
  for (const e of graph.edges) {
    const source = byId.get(e.source);
    const target = byId.get(e.target);
    if (!source || !target) {
      problems.push({ nodeId: null, message: "A connection points to a step that no longer exists." });
      continue;
    }
    if (!NODE_HANDLES[source.type].includes(e.sourceHandle)) problems.push({ nodeId: source.id, message: `${NODE_LABELS[source.type]}: a connection leaves from the wrong place.` });
    if (target.type === "trigger") problems.push({ nodeId: source.id, message: "Nothing can connect back into the trigger." });
    const list = out.get(e.source) ?? [];
    if (list.some((x) => x.sourceHandle === e.sourceHandle)) problems.push({ nodeId: source.id, message: `${NODE_LABELS[source.type]}: one exit can only lead to one next step.` });
    list.push(e);
    out.set(e.source, list);
  }

  // Loops would run forever; every step must be reachable from the trigger.
  const trigger = triggers[0];
  if (trigger) {
    const state = new Map<string, "visiting" | "done">();
    let loop = false;
    const visit = (id: string) => {
      if (state.get(id) === "done") return;
      if (state.get(id) === "visiting") {
        loop = true;
        return;
      }
      state.set(id, "visiting");
      for (const e of out.get(id) ?? []) if (byId.has(e.target)) visit(e.target);
      state.set(id, "done");
    };
    visit(trigger.id);
    if (loop) problems.push({ nodeId: null, message: "The steps go round in a loop. Connect them so the workflow always moves forward." });
    for (const n of graph.nodes) if (!state.has(n.id)) problems.push({ nodeId: n.id, message: `${NODE_LABELS[n.type]} isn't connected to the trigger.` });
    if (!(out.get(trigger.id) ?? []).length) problems.push({ nodeId: trigger.id, message: "Add at least one step after the trigger." });
  }
  return problems;
}

function friendlyIssue(issue: z.core.$ZodIssue | undefined) {
  if (!issue) return "something is missing.";
  const field = issue.path[0];
  if (issue.code === "invalid_format" || (issue.code === "invalid_type" && issue.input === undefined) || (issue.code === "invalid_union" && field)) {
    return { tagId: "choose a tag.", pipelineId: "choose a pipeline.", stageId: "choose a stage.", field: "choose a field.", trigger: "choose a trigger." }[String(field)] ?? issue.message;
  }
  return issue.message;
}

/* ------------------------------ API shapes ------------------------------ */

export const WORKFLOW_STATUS_LABELS = { draft: "Draft", active: "Active", paused: "Paused" } as const;
export type WorkflowStatus = keyof typeof WORKFLOW_STATUS_LABELS;
export const RUN_STATUS_LABELS = { active: "Running", completed: "Finished", failed: "Failed", cancelled: "Stopped" } as const;
export type RunStatus = keyof typeof RUN_STATUS_LABELS;
export const WAITING_LABELS = { delay: "Waiting", reply: "Waiting for a reply", send_hours: "Waiting for send hours", retry: "Retrying soon" } as const;
export type WaitingFor = keyof typeof WAITING_LABELS;

export const workflowCreateSchema = z.object({ name: z.string().trim().min(1, "Give the workflow a name.").max(100) });
export const workflowSaveSchema = z.object({ name: z.string().trim().min(1, "Give the workflow a name.").max(100), graph: workflowGraphSchema });
export const runQuerySchema = z.object({
  status: z.enum(["all", "active", "completed", "failed", "cancelled"]).default("all"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export const enrollSchema = z.object({ contactId: uuid });

export interface WorkflowSummary {
  id: string;
  name: string;
  status: WorkflowStatus;
  trigger: Trigger | null;
  triggerLabel: string;
  version: number | null;
  hasDraftChanges: boolean;
  counts: { active: number; completed: number; failed: number };
  updatedAt: string;
}
export interface WorkflowDetail extends WorkflowSummary {
  graph: WorkflowGraph;
  problems: GraphProblem[];
}
export interface WorkflowVersionEntry {
  id: string;
  version: number;
  createdAt: string;
  current: boolean;
  runs: number;
}
export interface RunEntry {
  id: string;
  contactId: string;
  contactName: string;
  status: RunStatus;
  waitingFor: WaitingFor | null;
  wakeAt: string | null;
  currentStep: string | null;
  version: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}
export interface RunStepEntry {
  id: string;
  nodeId: string;
  label: string;
  outcome: "done" | "skipped" | "waiting" | "failed";
  detail: string | null;
  createdAt: string;
}
export interface RunDetail extends RunEntry {
  workflowId: string;
  workflowName: string;
  steps: RunStepEntry[];
}
export interface NotificationEntry {
  id: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}
