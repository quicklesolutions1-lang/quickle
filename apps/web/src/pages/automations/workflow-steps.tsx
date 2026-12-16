/** Step settings (the side panel) and the one-line summaries shown on the canvas. */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import {
  CONDITION_OPS,
  MERGE_FIELDS,
  NODE_LABELS,
  TRIGGER_LABELS,
  WAIT_UNITS,
  WORKFLOW_FIELDS,
  durationLabel,
  type Condition,
  type MergeField,
  type NodeType,
  type Trigger,
  type TriggerKind,
} from "@quickle/shared";
import { inboxApi } from "../../lib/inbox-api";
import { Alert, Button, Checkbox, Field, Input, Select, Textarea } from "../../ui";
import { useFields, usePipelines, useTags } from "../contacts/components";
import { TemplatePicker } from "../inbox/InboxPage";
import { SegmentCounter } from "../inbox/SegmentCounter";

type Config = Record<string, unknown>;

export function useLookups() {
  const tags = useTags();
  const pipelines = usePipelines();
  const fields = useFields();
  const numbers = useQuery({ queryKey: ["numbers"], queryFn: inboxApi.numbers });
  return useMemo(() => {
    const tagName = (id: unknown) => tags.data?.find((t) => t.id === id)?.name ?? "(choose a tag)";
    const stageName = (pipelineId: unknown, stageId: unknown) => {
      const p = pipelines.data?.find((x) => x.id === pipelineId);
      if (!p) return "(choose a stage)";
      const s = p.stages.find((x) => x.id === stageId);
      return s ? `${p.name} › ${s.name}` : p.name;
    };
    const fieldName = (f: unknown) => {
      const key = String(f ?? "");
      if (key.startsWith("custom:")) return fields.data?.find((x) => x.id === key.slice(7))?.label ?? "(deleted field)";
      return (WORKFLOW_FIELDS as Record<string, string>)[key] ?? (key === "phone" ? "Phone" : key === "any" ? "Any field" : key);
    };
    return { tags: tags.data ?? [], pipelines: pipelines.data ?? [], fields: fields.data ?? [], numbers: numbers.data ?? [], tagName, stageName, fieldName };
  }, [tags.data, pipelines.data, fields.data, numbers.data]);
}
type Lookups = ReturnType<typeof useLookups>;

function conditionSummary(c: Condition, l: Lookups) {
  switch (c.type) {
    case "has_tag":
      return `has tag ${l.tagName(c.tagId)}`;
    case "not_has_tag":
      return `doesn't have tag ${l.tagName(c.tagId)}`;
    case "in_stage":
      return `is in ${l.stageName(c.pipelineId, c.stageId)}`;
    case "consent":
      return `consent is ${c.status.replace("_", " ")}`;
    case "texted_you":
      return "has texted you";
    case "field":
      return `${l.fieldName(c.field)} ${CONDITION_OPS[c.op]}${c.op === "is_empty" || c.op === "is_not_empty" ? "" : ` "${c.value}"`}`;
  }
}

export function triggerSummary(t: Trigger | null | undefined, l: Lookups) {
  if (!t) return "Choose what starts this workflow";
  switch (t.kind) {
    case "contact_created":
      return t.includeImported ? "A contact is created (including imports)" : "A contact is created";
    case "contact_updated":
      return t.field === "any" ? "A contact is updated" : `${l.fieldName(t.field)} changes`;
    case "tag_added":
      return `Tag added: ${l.tagName(t.tagId)}`;
    case "stage_changed":
      return `Moved to ${l.stageName(t.pipelineId, t.stageId)}`;
    case "message_received":
      return t.contains ? `They text something with "${t.contains}"` : "They text you";
  }
}

export function stepSummary(type: NodeType, c: Config, l: Lookups): string {
  switch (type) {
    case "trigger":
      return triggerSummary(c.trigger as Trigger | null, l);
    case "send_sms":
      return String(c.body || "Write the text");
    case "wait":
      return `Wait ${durationLabel(c as { amount: number; unit: "days" })}`;
    case "wait_reply":
      return `Up to ${durationLabel(c as { amount: number; unit: "days" })}`;
    case "if_else": {
      const conds = (c.conditions as Condition[] | undefined) ?? [];
      if (!conds.length) return "Add a condition";
      return `If ${conds.map((x) => conditionSummary(x, l)).join(c.match === "any" ? " or " : " and ")}`;
    }
    case "add_tag":
      return `Add ${l.tagName(c.tagId)}`;
    case "remove_tag":
      return `Remove ${l.tagName(c.tagId)}`;
    case "update_field":
      return c.value ? `${l.fieldName(c.field)} = "${String(c.value)}"` : `Clear ${l.fieldName(c.field)}`;
    case "move_stage":
      return `To ${l.stageName(c.pipelineId, c.stageId)}`;
    case "create_task":
      return String(c.title || "Give the task a title");
    case "notify":
      return String(c.message || "Write the notification");
    case "end":
      return "The workflow stops here";
  }
}

/* ------------------------------ Editors ------------------------------ */

function TagSelect({ value, onChange, l, label = "Tag" }: { value: unknown; onChange: (id: string) => void; l: Lookups; label?: string }) {
  return (
    <Field label={label} hint={!l.tags.length ? "Create tags on the Contacts page first." : undefined}>
      {(p) => (
        <Select {...p} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose a tag</option>
          {l.tags.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function StageSelect({ pipelineId, stageId, onChange, l, anyStage }: { pipelineId: unknown; stageId: unknown; onChange: (pipelineId: string, stageId: string | null) => void; l: Lookups; anyStage?: boolean }) {
  const pipeline = l.pipelines.find((p) => p.id === pipelineId);
  return (
    <>
      <Field label="Pipeline" hint={!l.pipelines.length ? "Create a pipeline on the Contacts page first." : undefined}>
        {(p) => (
          <Select {...p} value={String(pipelineId ?? "")} onChange={(e) => onChange(e.target.value, anyStage ? null : "")}>
            <option value="">Choose a pipeline</option>
            {l.pipelines.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {pipeline && (
        <Field label="Stage">
          {(p) => (
            <Select {...p} value={String(stageId ?? "")} onChange={(e) => onChange(pipeline.id, e.target.value || (anyStage ? null : ""))}>
              <option value="">{anyStage ? "Any stage" : "Choose a stage"}</option>
              {pipeline.stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </>
  );
}

function FieldSelect({ value, onChange, l, label = "Field", extra }: { value: unknown; onChange: (f: string) => void; l: Lookups; label?: string; extra?: [string, string][] }) {
  return (
    <Field label={label}>
      {(p) => (
        <Select {...p} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
          {extra?.map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
          {Object.entries(WORKFLOW_FIELDS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
          {l.fields.map((f) => (
            <option key={f.id} value={`custom:${f.id}`}>
              {f.label}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function Duration({ c, set, label }: { c: Config; set: (patch: Config) => void; label: string }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={label}>{(p) => <Input {...p} type="number" min={1} max={365} value={String(c.amount ?? 1)} onChange={(e) => set({ amount: Math.max(1, Math.min(365, Number(e.target.value) || 1)) })} />}</Field>
      <Field label="Unit">
        {(p) => (
          <Select {...p} value={String(c.unit ?? "days")} onChange={(e) => set({ unit: e.target.value })}>
            {Object.keys(WAIT_UNITS).map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </div>
  );
}

function MergeButtons({ onInsert }: { onInsert: (token: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="text-xs text-muted">Insert:</span>
      {(Object.keys(MERGE_FIELDS) as MergeField[]).map((f) => (
        <button key={f} type="button" className="rounded border border-line px-1.5 py-0.5 text-xs hover:bg-hover" onClick={() => onInsert(`{{${f}}}`)}>
          {MERGE_FIELDS[f]}
        </button>
      ))}
    </div>
  );
}

const TRIGGER_DEFAULTS: Record<TriggerKind, Trigger> = {
  contact_created: { kind: "contact_created", includeImported: false },
  contact_updated: { kind: "contact_updated", field: "any" },
  tag_added: { kind: "tag_added", tagId: "" },
  stage_changed: { kind: "stage_changed", pipelineId: "", stageId: null },
  message_received: { kind: "message_received", contains: "" },
};

function TriggerEditor({ c, set, l }: { c: Config; set: (patch: Config) => void; l: Lookups }) {
  const t = (c.trigger as Trigger | null) ?? null;
  const setT = (patch: Partial<Trigger>) => set({ trigger: { ...t, ...patch } });
  return (
    <>
      <Field label="Start this workflow when">
        {(p) => (
          <Select {...p} value={t?.kind ?? ""} onChange={(e) => set({ trigger: e.target.value ? TRIGGER_DEFAULTS[e.target.value as TriggerKind] : null })}>
            <option value="">Choose a trigger</option>
            {Object.entries(TRIGGER_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {t?.kind === "contact_created" && (
        <Checkbox
          label="Also when contacts are imported from a CSV file"
          checked={t.includeImported}
          onChange={(e) => setT({ includeImported: e.target.checked } as Partial<Trigger>)}
        />
      )}
      {t?.kind === "contact_updated" && <FieldSelect label="Which field" value={t.field} l={l} extra={[["any", "Any field"], ["phone", "Phone"]]} onChange={(f) => setT({ field: f } as Partial<Trigger>)} />}
      {t?.kind === "tag_added" && <TagSelect value={t.tagId} l={l} onChange={(tagId) => setT({ tagId } as Partial<Trigger>)} />}
      {t?.kind === "stage_changed" && <StageSelect anyStage pipelineId={t.pipelineId} stageId={t.stageId} l={l} onChange={(pipelineId, stageId) => setT({ pipelineId, stageId } as Partial<Trigger>)} />}
      {t?.kind === "message_received" && (
        <Field label="Only if the text contains (optional)" hint="Leave empty for any text. STOP, START and HELP texts never start workflows.">
          {(p) => <Input {...p} maxLength={100} value={t.contains} onChange={(e) => setT({ contains: e.target.value } as Partial<Trigger>)} />}
        </Field>
      )}
      {t?.kind === "contact_created" && !t.includeImported && <p className="text-xs text-muted">Contacts you add, people who text you for the first time, and website form sign-ups.</p>}
      <p className="text-xs text-muted">Changes a workflow makes never start another workflow, and a contact is only in a workflow once at a time.</p>
    </>
  );
}

const CONDITION_TYPES: Record<Condition["type"], string> = {
  has_tag: "Has tag",
  not_has_tag: "Doesn't have tag",
  in_stage: "Is in pipeline stage",
  consent: "Consent status",
  texted_you: "Has texted you",
  field: "Contact field",
};
const CONDITION_DEFAULTS: Record<Condition["type"], Condition> = {
  has_tag: { type: "has_tag", tagId: "" },
  not_has_tag: { type: "not_has_tag", tagId: "" },
  in_stage: { type: "in_stage", pipelineId: "", stageId: "" },
  consent: { type: "consent", status: "opted_in" },
  texted_you: { type: "texted_you" },
  field: { type: "field", field: "source", op: "equals", value: "" },
};

function ConditionsEditor({ c, set, l }: { c: Config; set: (patch: Config) => void; l: Lookups }) {
  const conds = (c.conditions as Condition[] | undefined) ?? [];
  const update = (i: number, next: Condition) => set({ conditions: conds.map((x, j) => (j === i ? next : x)) });
  return (
    <>
      <Field label="Go down the Yes path when">
        {(p) => (
          <Select {...p} value={String(c.match ?? "all")} onChange={(e) => set({ match: e.target.value })}>
            <option value="all">All of these are true</option>
            <option value="any">Any of these is true</option>
          </Select>
        )}
      </Field>
      {conds.map((cond, i) => (
        <div key={i} className="flex flex-col gap-3 rounded-md border border-line p-3">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Field label={`Condition ${i + 1}`}>
                {(p) => (
                  <Select {...p} value={cond.type} onChange={(e) => update(i, CONDITION_DEFAULTS[e.target.value as Condition["type"]])}>
                    {Object.entries(CONDITION_TYPES).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <Button variant="ghost" size="sm" aria-label={`Remove condition ${i + 1}`} onClick={() => set({ conditions: conds.filter((_, j) => j !== i) })}>
              <Trash2 size={14} />
            </Button>
          </div>
          {(cond.type === "has_tag" || cond.type === "not_has_tag") && <TagSelect value={cond.tagId} l={l} onChange={(tagId) => update(i, { ...cond, tagId })} />}
          {cond.type === "in_stage" && <StageSelect pipelineId={cond.pipelineId} stageId={cond.stageId} l={l} onChange={(pipelineId, stageId) => update(i, { ...cond, pipelineId, stageId: stageId ?? "" })} />}
          {cond.type === "consent" && (
            <Field label="Is">
              {(p) => (
                <Select {...p} value={cond.status} onChange={(e) => update(i, { ...cond, status: e.target.value as "opted_in" })}>
                  <option value="opted_in">Opted in</option>
                  <option value="none">No consent yet</option>
                  <option value="opted_out">Opted out</option>
                </Select>
              )}
            </Field>
          )}
          {cond.type === "field" && (
            <>
              <FieldSelect value={cond.field} l={l} onChange={(field) => update(i, { ...cond, field: field as typeof cond.field })} />
              <div className="grid grid-cols-2 gap-3">
                <Field label="Check">
                  {(p) => (
                    <Select {...p} value={cond.op} onChange={(e) => update(i, { ...cond, op: e.target.value as typeof cond.op })}>
                      {Object.entries(CONDITION_OPS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                {cond.op !== "is_empty" && cond.op !== "is_not_empty" && <Field label="Value">{(p) => <Input {...p} maxLength={200} value={cond.value} onChange={(e) => update(i, { ...cond, value: e.target.value })} />}</Field>}
              </div>
            </>
          )}
        </div>
      ))}
      {conds.length < 10 && (
        <Button variant="secondary" size="sm" onClick={() => set({ conditions: [...conds, CONDITION_DEFAULTS.has_tag] })}>
          <Plus size={14} /> Add a condition
        </Button>
      )}
    </>
  );
}

export function StepEditor({ type, config, onChange }: { type: NodeType; config: Config; onChange: (c: Config) => void }) {
  const l = useLookups();
  const set = (patch: Config) => onChange({ ...config, ...patch });
  switch (type) {
    case "trigger":
      return <TriggerEditor c={config} set={set} l={l} />;
    case "send_sms": {
      const body = String(config.body ?? "");
      return (
        <>
          <Field label="Text">{(p) => <Textarea {...p} rows={5} maxLength={1600} value={body} onChange={(e) => set({ body: e.target.value })} />}</Field>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <MergeButtons onInsert={(tok) => set({ body: `${body}${body && !body.endsWith(" ") ? " " : ""}${tok}` })} />
            <TemplatePicker onPick={(b) => set({ body: b })} />
          </div>
          <SegmentCounter text={body} />
          <Field label="Send from">
            {(p) => (
              <Select {...p} value={String(config.phoneNumberId ?? "")} onChange={(e) => set({ phoneNumberId: e.target.value || null })}>
                <option value="">Your default number</option>
                {l.numbers.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label ? `${n.label} · ` : ""}
                    {n.number}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Alert tone="info">Only sent to contacts who opted in or texted you first, and only during your send hours (it waits for them).</Alert>
        </>
      );
    }
    case "wait":
      return <Duration c={config} set={set} label="Wait for" />;
    case "wait_reply":
      return (
        <>
          <Duration c={config} set={set} label="Wait up to" />
          <p className="text-xs text-muted">If they text you within this time, the workflow follows the Replied path straight away. Otherwise it follows No reply.</p>
        </>
      );
    case "if_else":
      return <ConditionsEditor c={config} set={set} l={l} />;
    case "add_tag":
    case "remove_tag":
      return <TagSelect value={config.tagId} l={l} onChange={(tagId) => set({ tagId })} />;
    case "update_field":
      return (
        <>
          <FieldSelect value={config.field} l={l} onChange={(field) => set({ field })} />
          <Field label="New value" hint="Leave empty to clear the field. Merge fields like {{first_name}} work here.">
            {(p) => <Input {...p} maxLength={500} value={String(config.value ?? "")} onChange={(e) => set({ value: e.target.value })} />}
          </Field>
        </>
      );
    case "move_stage":
      return <StageSelect pipelineId={config.pipelineId} stageId={config.stageId} l={l} onChange={(pipelineId, stageId) => set({ pipelineId, stageId: stageId ?? "" })} />;
    case "create_task":
      return (
        <>
          <Field label="Task">{(p) => <Input {...p} maxLength={200} placeholder="Call {{first_name}}" value={String(config.title ?? "")} onChange={(e) => set({ title: e.target.value })} />}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Due in (days)">{(p) => <Input {...p} type="number" min={0} max={365} value={String(config.dueInDays ?? 1)} onChange={(e) => set({ dueInDays: Math.max(0, Math.min(365, Number(e.target.value) || 0)) })} />}</Field>
            <Field label="Priority">
              {(p) => (
                <Select {...p} value={String(config.priority ?? "normal")} onChange={(e) => set({ priority: e.target.value })}>
                  <option value="low">Low</option>
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                </Select>
              )}
            </Field>
          </div>
        </>
      );
    case "notify":
      return (
        <>
          <Field label="Notification" hint="Shows under the bell at the top of Quickle.">
            {(p) => <Textarea {...p} rows={3} maxLength={500} placeholder="{{first_name}} replied. Call them back." value={String(config.message ?? "")} onChange={(e) => set({ message: e.target.value })} />}
          </Field>
          <MergeButtons onInsert={(tok) => set({ message: `${String(config.message ?? "")}${tok}` })} />
        </>
      );
    case "end":
      return <p className="text-sm text-muted">The contact leaves the workflow here. A path with nothing after it ends the same way.</p>;
  }
}

export { NODE_LABELS };
