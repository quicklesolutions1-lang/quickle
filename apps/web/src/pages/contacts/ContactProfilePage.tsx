import { useState } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, MessageSquare, MoreHorizontal, Pencil, Plus, Send, ShieldCheck, Trash2, X } from "lucide-react";
import { inboxApi } from "../../lib/inbox-api";
import { SegmentCounter } from "../inbox/SegmentCounter";
import {
  CONSENT_METHOD_LABELS,
  CONTACT_EVENT_LABELS,
  OPT_IN_METHODS,
  STANDARD_FIELDS,
  contactDisplayName,
  formatPhone,
  type ConsentInput,
  type ContactDetail,
  type StandardField,
  type TaskView,
  type TimelineEntry,
} from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import { cn } from "../../lib/cn";
import { formatDateTime, timeAgo } from "../../lib/format";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  Dialog,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Menu,
  Select,
  Textarea,
  useToast,
} from "../../ui";
import { ConsentBadge, ContactFormDialog, TagChips, TagPicker, useFields, useLists, usePipelines } from "./components";
import { TaskFormDialog, TaskList } from "./TasksPage";

const DETAIL_FIELDS: StandardField[] = ["phone", "email", "businessName", "website", "address", "city", "state", "postalCode", "source"];

export function ContactProfilePage() {
  const { contactId } = useParams({ from: "/app/contacts/$contactId" });
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const query = useQuery({ queryKey: qk.contact(contactId), queryFn: () => crm.contact(contactId) });
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);

  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState title="Contact not found" message={query.error.message} onRetry={() => query.refetch()} />;
  const c = query.data;

  async function refresh(next?: ContactDetail) {
    if (next) qc.setQueryData(qk.contact(contactId), next);
    await Promise.all([
      qc.invalidateQueries({ queryKey: qk.contact(contactId) }),
      qc.invalidateQueries({ queryKey: ["timeline", contactId] }),
      qc.invalidateQueries({ queryKey: ["consent", contactId] }),
      qc.invalidateQueries({ queryKey: qk.contacts }),
      qc.invalidateQueries({ queryKey: qk.tags }),
      qc.invalidateQueries({ queryKey: qk.lists }),
      qc.invalidateQueries({ queryKey: qk.pipelines }),
    ]);
  }

  async function bulk(action: Parameters<typeof crm.bulk>[0]["action"], msg: string) {
    try {
      await crm.bulk({ selection: { ids: [contactId] }, action });
      await refresh();
      toast.success(msg);
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <>
      <Link to="/contacts" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft size={15} /> Contacts
      </Link>

      {c.deletedAt && (
        <div className="mb-4">
          <Alert tone="warning" title="This contact is in Recently deleted">
            <span className="flex flex-wrap items-center gap-3">
              It won't show up in lists or campaigns.
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  try {
                    await refresh(await crm.restoreContact(c.id));
                    toast.success("Contact restored.");
                  } catch (err) {
                    toast.error(err);
                  }
                }}
              >
                Restore
              </Button>
            </span>
          </Alert>
        </div>
      )}

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <div aria-hidden className="flex size-12 items-center justify-center rounded-full bg-ink text-base font-semibold text-paper">
            {initials(c)}
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{contactDisplayName(c)}</h1>
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-muted">
              {c.businessName && c.firstName && <span>{c.businessName}</span>}
              {c.phone && <span>{formatPhone(c.phone)}</span>}
              <ConsentBadge status={c.consentStatus} />
            </p>
          </div>
        </div>
        {!c.deletedAt && (
          <div className="flex gap-2">
            {c.phone && <TextButton contact={c} />}
            <Button variant="secondary" onClick={() => setEditing(true)}>
              <Pencil size={14} /> Edit
            </Button>
            <Menu
              trigger={
                <Button variant="secondary" aria-label="More actions">
                  <MoreHorizontal size={16} />
                </Button>
              }
              items={[
                {
                  label: c.assignedToMe ? "Unassign from me" : "Assign to me",
                  onSelect: () => bulk({ type: "assign", toMe: !c.assignedToMe }, c.assignedToMe ? "Unassigned." : "Assigned to you."),
                },
                "separator",
                { label: "Delete contact", danger: true, onSelect: () => setDeleting(true) },
              ]}
            />
          </div>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <div className="flex flex-col gap-6">
          <DetailsCard contact={c} />
          <OrganizeCard contact={c} onChanged={refresh} bulk={bulk} />
        </div>
        <div className="flex flex-col gap-6">
          <ConsentCard contact={c} onRecord={() => setConsentOpen(true)} />
          <ActivityTabs contact={c} />
        </div>
      </div>

      <ContactFormDialog open={editing} onOpenChange={setEditing} contact={c} onSaved={(saved) => void refresh(saved).then(() => toast.success("Contact saved."))} />
      <ConsentDialog open={consentOpen} onOpenChange={setConsentOpen} contact={c} onSaved={(saved) => void refresh(saved)} />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this contact?"
        description="It moves to Recently deleted, where you can restore it."
        confirmLabel="Delete contact"
        danger
        onConfirm={async () => {
          await crm.deleteContact(c.id);
          await refresh();
          toast.success("Contact deleted.");
          await navigate({ to: "/contacts" });
        }}
      />
    </>
  );
}

function initials(c: ContactDetail) {
  const name = contactDisplayName(c);
  const parts = name.replace(/[^\p{L}\s]/gu, "").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "#";
}

function DetailsCard({ contact: c }: { contact: ContactDetail }) {
  const { data: defs = [] } = useFields();
  const rows: [string, React.ReactNode][] = [];
  for (const k of DETAIL_FIELDS) {
    const v = c[k] as string | null;
    if (!v) continue;
    rows.push([
      STANDARD_FIELDS[k],
      k === "phone" ? formatPhone(v) : k === "email" ? <a href={`mailto:${v}`} className="hover:underline">{v}</a> : k === "website" ? <a href={/^https?:/.test(v) ? v : `https://${v}`} target="_blank" rel="noreferrer noopener" className="hover:underline">{v}</a> : v,
    ]);
  }
  for (const d of defs) {
    const v = c.customFields[d.id];
    if (v === undefined || v === null || v === "") continue;
    rows.push([d.label, d.type === "checkbox" ? (v ? "Yes" : "No") : String(v)]);
  }
  rows.push(["Assigned", c.assignedToMe ? "You" : "Nobody"]);
  rows.push(["Added", formatDateTime(c.createdAt)]);
  return (
    <Card>
      <CardHeader title="Details" />
      <dl className="divide-y divide-line">
        {rows.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 px-5 py-2.5 text-sm">
            <dt className="text-muted">{label}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function OrganizeCard({
  contact: c,
  onChanged,
  bulk,
}: {
  contact: ContactDetail;
  onChanged: () => Promise<unknown>;
  bulk: (action: Parameters<typeof crm.bulk>[0]["action"], msg: string) => Promise<void>;
}) {
  const { data: lists = [] } = useLists();
  const { data: pipelines = [] } = usePipelines();
  const toast = useToast();
  const tagIds = c.tags.map((t) => t.id);
  const staticLists = lists.filter((l) => l.kind === "static" && !c.lists.some((m) => m.id === l.id));
  const freePipelines = pipelines.filter((p) => !c.pipelines.some((e) => e.pipelineId === p.id));
  const disabled = !!c.deletedAt;

  return (
    <Card>
      <CardHeader title="Tags, lists and pipelines" />
      <div className="flex flex-col gap-5 px-5 py-4">
        <section>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Tags</h3>
          <div className="flex flex-wrap items-center gap-2">
            <TagChips tags={c.tags} onRemove={disabled ? undefined : (id) => void bulk({ type: "remove_tags", tagIds: [id] }, "Tag removed.")} />
            {!disabled && (
              <TagPicker
                value={tagIds}
                onChange={(ids) => {
                  const added = ids.filter((i) => !tagIds.includes(i));
                  const removed = tagIds.filter((i) => !ids.includes(i));
                  if (added.length) void bulk({ type: "add_tags", tagIds: added }, "Tag added.");
                  if (removed.length) void bulk({ type: "remove_tags", tagIds: removed }, "Tag removed.");
                }}
                trigger={
                  <Button size="sm" variant="ghost">
                    <Plus size={13} /> Tag
                  </Button>
                }
              />
            )}
          </div>
        </section>

        <section>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Lists</h3>
          <ul className="flex flex-col gap-1">
            {c.lists.map((l) => {
              const kind = lists.find((x) => x.id === l.id)?.kind;
              return (
                <li key={l.id} className="flex items-center justify-between gap-2 text-sm">
                  <Link to="/contacts" search={{ listId: l.id }} className="hover:underline">
                    {l.name}
                  </Link>
                  {kind === "smart" ? (
                    <Badge>Smart</Badge>
                  ) : (
                    !disabled && (
                      <button type="button" aria-label={`Remove from ${l.name}`} className="rounded p-1 text-muted hover:bg-hover hover:text-ink" onClick={() => void bulk({ type: "remove_from_list", listId: l.id }, "Removed from the list.")}>
                        <X size={13} />
                      </button>
                    )
                  )}
                </li>
              );
            })}
            {!c.lists.length && <li className="text-sm text-muted">Not in any list.</li>}
          </ul>
          {!disabled && staticLists.length > 0 && (
            <Select
              aria-label="Add to a list"
              className="mt-2 h-8 text-xs"
              value=""
              onChange={(e) => e.target.value && void bulk({ type: "add_to_list", listId: e.target.value }, "Added to the list.")}
            >
              <option value="">Add to a list…</option>
              {staticLists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Pipelines</h3>
          <ul className="flex flex-col gap-2">
            {c.pipelines.map((e) => {
              const p = pipelines.find((x) => x.id === e.pipelineId);
              return (
                <li key={e.entryId} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{e.pipelineName}</span>
                  <Select
                    aria-label={`Stage in ${e.pipelineName}`}
                    className="h-8 w-40 text-xs"
                    disabled={disabled}
                    value={e.stageId}
                    onChange={async (ev) => {
                      try {
                        await crm.moveEntry(e.entryId, ev.target.value, null);
                        await onChanged();
                        toast.success("Stage changed.");
                      } catch (err) {
                        toast.error(err);
                      }
                    }}
                  >
                    {(p?.stages ?? [{ id: e.stageId, name: e.stageName }]).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                  {!disabled && (
                    <button
                      type="button"
                      aria-label={`Remove from ${e.pipelineName}`}
                      className="rounded p-1 text-muted hover:bg-hover hover:text-ink"
                      onClick={async () => {
                        try {
                          await crm.removeEntry(e.entryId);
                          await onChanged();
                          toast.success("Removed from the pipeline.");
                        } catch (err) {
                          toast.error(err);
                        }
                      }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </li>
              );
            })}
            {!c.pipelines.length && <li className="text-sm text-muted">Not in a pipeline.</li>}
          </ul>
          {!disabled && freePipelines.length > 0 && (
            <Select
              aria-label="Add to a pipeline"
              className="mt-2 h-8 text-xs"
              value=""
              onChange={async (e) => {
                const p = freePipelines.find((x) => x.id === e.target.value);
                const first = p?.stages[0];
                if (!first) return;
                try {
                  await crm.addToPipeline(c.id, first.id);
                  await onChanged();
                  toast.success(`Added to ${p.name}.`);
                } catch (err) {
                  toast.error(err);
                }
              }}
            >
              <option value="">Add to a pipeline…</option>
              {freePipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
        </section>
      </div>
    </Card>
  );
}

function ConsentCard({ contact: c, onRecord }: { contact: ContactDetail; onRecord: () => void }) {
  const query = useQuery({ queryKey: ["consent", c.id], queryFn: () => crm.consent(c.id) });
  const [showAll, setShowAll] = useState(false);
  const history = query.data ?? [];
  const shown = showAll ? history : history.slice(0, 2);
  return (
    <Card>
      <CardHeader
        title="Texting consent"
        description={
          c.consentStatus === "opted_in"
            ? "This contact can receive campaign texts."
            : c.consentStatus === "opted_out"
              ? "This contact asked not to be texted. Campaigns will always skip them."
              : "No consent on file. Campaigns will skip this contact until they opt in or text you first."
        }
        action={
          !c.deletedAt && (
            <Button size="sm" variant="secondary" onClick={onRecord}>
              <ShieldCheck size={14} /> Record consent
            </Button>
          )
        }
      />
      {history.length > 0 && (
        <ul className="divide-y divide-line border-t border-line">
          {shown.map((h) => (
            <li key={h.id} className="px-5 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={h.status === "opted_in" ? "success" : "danger"}>{h.status === "opted_in" ? "Opted in" : "Opted out"}</Badge>
                <span>{CONSENT_METHOD_LABELS[h.method]}</span>
                <span className="text-muted">· {formatDateTime(h.recordedAt)}</span>
              </div>
              {(h.evidence || h.wording || h.source) && (
                <dl className="mt-1.5 grid gap-0.5 text-xs text-muted">
                  {h.source && <div>Where: {h.source}</div>}
                  {h.wording && <div>Wording shown: “{h.wording}”</div>}
                  {h.evidence && <div>Proof: {h.evidence}</div>}
                </dl>
              )}
            </li>
          ))}
        </ul>
      )}
      {history.length > 2 && (
        <div className="border-t border-line px-5 py-2">
          <button type="button" className="text-sm text-muted hover:text-ink" onClick={() => setShowAll((s) => !s)}>
            {showAll ? "Show less" : `Show all ${history.length} records`}
          </button>
        </div>
      )}
    </Card>
  );
}

function ConsentDialog({ open, onOpenChange, contact, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; contact: ContactDetail; onSaved: (c: ContactDetail) => void }) {
  const toast = useToast();
  const [status, setStatus] = useState<"opted_in" | "opted_out">("opted_in");
  const [method, setMethod] = useState<(typeof OPT_IN_METHODS)[number]>("verbal");
  const [source, setSource] = useState("");
  const [wording, setWording] = useState("");
  const [evidence, setEvidence] = useState("");
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const input: ConsentInput =
        status === "opted_in"
          ? { status, method, source: source || undefined, wording: wording || undefined, evidence }
          : { status, evidence: evidence || undefined };
      const saved = await crm.recordConsent(contact.id, input);
      onSaved(saved);
      toast.success(status === "opted_in" ? "Consent recorded." : "Opt-out recorded.");
      onOpenChange(false);
      setEvidence("");
      setWording("");
      setSource("");
      setSure(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Record texting consent"
      description="Every record is kept for good, so you can prove consent to carriers later."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={status === "opted_in" && !sure}>
            Save record
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="grid grid-cols-2 gap-2">
          {(["opted_in", "opted_out"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => setStatus(s)}
              className={cn("rounded-md border px-3 py-2 text-sm font-medium", status === s ? "border-ink bg-ink text-paper" : "border-line-strong hover:bg-hover")}
            >
              {s === "opted_in" ? "Agreed to texts" : "Asked to stop"}
            </button>
          ))}
        </div>
        {status === "opted_in" ? (
          <>
            <Field label="How they agreed">
              {(p) => (
                <Select {...p} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
                  {OPT_IN_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {CONSENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Where (optional)" hint="For example: website contact form, in-person at the expo.">
              {(p) => <Input {...p} value={source} onChange={(e) => setSource(e.target.value)} />}
            </Field>
            <Field label="What they agreed to (optional)">{(p) => <Textarea {...p} value={wording} onChange={(e) => setWording(e.target.value)} placeholder="I agree to receive marketing texts from…" />}</Field>
            <Field label="Where the proof is" hint="For example: screenshot saved in Google Drive, folder “Consent”.">
              {(p) => <Input {...p} value={evidence} onChange={(e) => setEvidence(e.target.value)} />}
            </Field>
            <Checkbox label="I confirm this person agreed to receive texts from me" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          </>
        ) : (
          <Field label="Note (optional)">{(p) => <Input {...p} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Asked by phone on…" />}</Field>
        )}
      </div>
    </Dialog>
  );
}

type Tab = "timeline" | "notes" | "tasks";

function ActivityTabs({ contact }: { contact: ContactDetail }) {
  const [tab, setTab] = useState<Tab>("timeline");
  return (
    <Card>
      <div role="tablist" aria-label="Contact activity" className="flex gap-1 border-b border-line px-3">
        {(["timeline", "notes", "tasks"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn("-mb-px border-b-2 px-3 py-3 text-sm font-medium capitalize", tab === t ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink")}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === "timeline" && <Timeline contactId={contact.id} />}
      {tab === "notes" && <Notes contactId={contact.id} disabled={!!contact.deletedAt} />}
      {tab === "tasks" && <ContactTasks contact={contact} />}
    </Card>
  );
}

function describeEvent(e: TimelineEntry) {
  const d = e.details as Record<string, unknown>;
  const label = CONTACT_EVENT_LABELS[e.action] ?? e.action;
  if (e.action === "contact.stage_changed" && d.stage) return `Moved to ${String(d.stage)}${d.from ? ` (from ${String(d.from)})` : ""}`;
  if ((e.action === "contact.task_created" || e.action === "contact.task_completed") && d.title) return `${label}: ${String(d.title)}`;
  if (e.action === "contact.updated" && Array.isArray(d.fields) && d.fields.length) {
    const names = [...new Set((d.fields as string[]).map((f) => STANDARD_FIELDS[f as StandardField] ?? f))];
    return `Updated ${names.join(", ")}`;
  }
  if (e.action === "contact.merged" && Array.isArray(d.merged)) return `Merged with ${(d.merged as string[]).join(", ")}`;
  if (e.action === "contact.assigned") return d.toMe ? "Assigned to you" : "Unassigned";
  return label;
}

function Timeline({ contactId }: { contactId: string }) {
  const query = useQuery({ queryKey: ["timeline", contactId], queryFn: () => crm.timeline(contactId) });
  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState message={query.error.message} onRetry={() => query.refetch()} />;
  if (!query.data.length) return <p className="px-5 py-8 text-center text-sm text-muted">No activity yet.</p>;
  return (
    <ol className="px-5 py-4">
      {query.data.map((e, i) => (
        <li key={e.id} className="relative flex gap-3 pb-4 last:pb-0">
          {i < query.data.length - 1 && <span aria-hidden className="absolute top-3 left-[5px] h-full w-px bg-line" />}
          <span aria-hidden className="relative mt-1.5 size-[11px] shrink-0 rounded-full border-2 border-paper bg-ink-soft ring-1 ring-line-strong" />
          <div className="min-w-0 flex-1">
            <p className="text-sm">{describeEvent(e)}</p>
            <p className="text-xs text-muted" title={formatDateTime(e.createdAt)}>
              {timeAgo(e.createdAt)}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Notes({ contactId, disabled }: { contactId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const query = useQuery({ queryKey: ["notes", contactId], queryFn: () => crm.notes(contactId) });
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: ["notes", contactId] }), qc.invalidateQueries({ queryKey: ["timeline", contactId] })]);
  }

  return (
    <div className="flex flex-col">
      {!disabled && (
        <form
          className="flex flex-col gap-2 border-b border-line px-5 py-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!body.trim()) return;
            setBusy(true);
            try {
              await crm.addNote(contactId, body);
              setBody("");
              await refresh();
            } catch (err) {
              toast.error(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Textarea aria-label="New note" placeholder="Write a note…" value={body} onChange={(e) => setBody(e.target.value)} />
          <Button type="submit" size="sm" className="self-end" loading={busy} disabled={!body.trim()}>
            Add note
          </Button>
        </form>
      )}
      {query.isPending ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState message={query.error.message} />
      ) : !query.data.length ? (
        <p className="px-5 py-8 text-center text-sm text-muted">No notes yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {query.data.map((n) => (
            <li key={n.id} className="group px-5 py-3">
              {editingId === n.id ? (
                <div className="flex flex-col gap-2">
                  <Textarea aria-label="Edit note" value={editText} onChange={(e) => setEditText(e.target.value)} />
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setEditingId(null)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      onClick={async () => {
                        try {
                          await crm.updateNote(n.id, editText);
                          setEditingId(null);
                          await refresh();
                        } catch (err) {
                          toast.error(err);
                        }
                      }}
                    >
                      Save
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-sm whitespace-pre-wrap">{n.body}</p>
                  <div className="mt-1 flex items-center gap-2 text-xs text-muted">
                    <span>{formatDateTime(n.createdAt)}{n.updatedAt !== n.createdAt && " · edited"}</span>
                    {!disabled && (
                      <span className="ml-auto flex gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                        <button
                          type="button"
                          aria-label="Edit note"
                          className="rounded p-1 hover:bg-hover hover:text-ink"
                          onClick={() => {
                            setEditingId(n.id);
                            setEditText(n.body);
                          }}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          aria-label="Delete note"
                          className="rounded p-1 hover:bg-hover hover:text-danger"
                          onClick={async () => {
                            try {
                              await crm.deleteNote(n.id);
                              await refresh();
                            } catch (err) {
                              toast.error(err);
                            }
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </span>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ContactTasks({ contact }: { contact: ContactDetail }) {
  const [view, setView] = useState<TaskView>("open");
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-3">
        <Select aria-label="Which tasks" className="h-8 w-auto text-xs" value={view} onChange={(e) => setView(e.target.value as TaskView)}>
          <option value="open">Open</option>
          <option value="done">Done</option>
        </Select>
        {!contact.deletedAt && (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus size={13} /> New task
          </Button>
        )}
      </div>
      <TaskList view={view} contactId={contact.id} showContact={false} />
      <TaskFormDialog open={creating} onOpenChange={setCreating} contact={{ id: contact.id, name: contactDisplayName(contact) }} />
    </div>
  );
}

/** Open this contact's conversation, or write them a first text. */
function TextButton({ contact }: { contact: ContactDetail }) {
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const optedOut = contact.consentStatus === "opted_out";
  return (
    <>
      <Button
        disabled={optedOut}
        title={optedOut ? "This contact opted out of texts" : undefined}
        onClick={async () => {
          try {
            const existing = await inboxApi.contactConversations(contact.id);
            if (existing[0]) await navigate({ to: "/inbox", search: { c: existing[0].id } });
            else setOpen(true);
          } catch (err) {
            toast.error(err);
          }
        }}
      >
        <MessageSquare size={14} /> Text
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={`Text ${contactDisplayName(contact)}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={busy}
              disabled={!text.trim()}
              onClick={async () => {
                setBusy(true);
                try {
                  const { conversationId } = await inboxApi.start(contact.id, text.trim());
                  await qc.invalidateQueries({ queryKey: ["inbox"] });
                  await navigate({ to: "/inbox", search: { c: conversationId } });
                } catch (err) {
                  toast.error(err);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Send size={14} /> Send
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2">
          {contact.consentStatus === "none" && (
            <Alert tone="info">One-to-one texts are fine. Bulk campaigns will still skip this contact until they opt in or text you first.</Alert>
          )}
          <Textarea aria-label="Message" autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="text-right">
            <SegmentCounter text={text} />
          </div>
        </div>
      </Dialog>
    </>
  );
}
