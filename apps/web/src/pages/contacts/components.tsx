import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus, Search, X } from "lucide-react";
import {
  CONSENT_STATUS_LABELS,
  STANDARD_FIELDS,
  type ConsentStatus,
  type ContactDetail,
  type CustomFieldDefinition,
  type StandardField,
} from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import { cn } from "../../lib/cn";
import { Alert, Badge, Button, Checkbox, Dialog, Field, Input, Popover, Select, useToast } from "../../ui";

export function ConsentBadge({ status }: { status: ConsentStatus }) {
  const tone = status === "opted_in" ? "success" : status === "opted_out" ? "danger" : "neutral";
  return <Badge tone={tone}>{CONSENT_STATUS_LABELS[status]}</Badge>;
}

export function TagChips({ tags, onRemove, max }: { tags: { id: string; name: string }[]; onRemove?: (id: string) => void; max?: number }) {
  const shown = max ? tags.slice(0, max) : tags;
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((t) => (
        <span key={t.id} className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-1.5 py-0.5 text-xs whitespace-nowrap">
          {t.name}
          {onRemove && (
            <button type="button" aria-label={`Remove tag ${t.name}`} onClick={() => onRemove(t.id)} className="text-muted hover:text-ink">
              <X size={11} />
            </button>
          )}
        </span>
      ))}
      {max && tags.length > max && <span className="text-xs text-muted">+{tags.length - max}</span>}
    </span>
  );
}

export function useTags() {
  return useQuery({ queryKey: qk.tags, queryFn: crm.tags });
}
export function useLists() {
  return useQuery({ queryKey: qk.lists, queryFn: crm.lists });
}
export function useFields() {
  return useQuery({ queryKey: qk.fields, queryFn: crm.fields });
}
export function usePipelines() {
  return useQuery({ queryKey: qk.pipelines, queryFn: crm.pipelines });
}

/** Pick one or more tags, or create a new one by typing it. */
export function TagPicker({
  value,
  onChange,
  trigger,
  allowCreate = true,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  trigger: React.ReactNode;
  allowCreate?: boolean;
}) {
  const { data: tags = [] } = useTags();
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState("");
  const filtered = tags.filter((t) => t.name.toLowerCase().includes(q.toLowerCase()));
  const exact = tags.some((t) => t.name.toLowerCase() === q.trim().toLowerCase());

  async function create() {
    try {
      const tag = await crm.createTag(q.trim());
      await qc.invalidateQueries({ queryKey: qk.tags });
      onChange([...value, tag.id]);
      setQ("");
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <Popover trigger={trigger} className="w-64 p-2">
      <div className="relative mb-2">
        <Search size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
        <Input
          autoFocus
          placeholder={allowCreate ? "Find or create a tag" : "Find a tag"}
          className="h-8 pl-8"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && allowCreate && q.trim() && !exact) {
              e.preventDefault();
              void create();
            }
          }}
        />
      </div>
      <ul className="max-h-60 overflow-y-auto">
        {filtered.map((t) => {
          const on = value.includes(t.id);
          return (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => onChange(on ? value.filter((v) => v !== t.id) : [...value, t.id])}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-hover"
              >
                <span className={cn("flex size-4 items-center justify-center rounded border", on ? "border-ink bg-ink text-paper" : "border-line-strong")}>
                  {on && <Check size={11} />}
                </span>
                <span className="flex-1 truncate">{t.name}</span>
                <span className="text-xs text-muted">{t.contactCount}</span>
              </button>
            </li>
          );
        })}
        {filtered.length === 0 && !allowCreate && <li className="px-2 py-1.5 text-sm text-muted">No tags found.</li>}
      </ul>
      {allowCreate && q.trim() && !exact && (
        <button type="button" onClick={create} className="mt-1 flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm font-medium hover:bg-hover">
          <Plus size={14} /> Create “{q.trim()}”
        </button>
      )}
    </Popover>
  );
}

/** Search contacts and pick one. */
export function ContactLookup({ onPick, placeholder = "Search contacts" }: { onPick: (c: { id: string; name: string }) => void; placeholder?: string }) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 200);
    return () => clearTimeout(t);
  }, [q]);
  const { data = [], isFetching } = useQuery({ queryKey: ["lookup", debounced], queryFn: () => crm.lookup(debounced) });
  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <Search size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
        <Input autoFocus className="pl-8" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ul className="max-h-64 overflow-y-auto rounded-md border border-line">
        {data.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onPick(c)} className="flex w-full flex-col items-start px-3 py-2 text-left hover:bg-hover">
              <span className="text-sm font-medium">{c.name}</span>
              <span className="text-xs text-muted">{[c.businessName, c.phone].filter(Boolean).join(" · ")}</span>
            </button>
          </li>
        ))}
        {data.length === 0 && <li className="px-3 py-3 text-sm text-muted">{isFetching ? "Searching…" : "No contacts found."}</li>}
      </ul>
    </div>
  );
}

/** The right input for a custom field's type. */
export function CustomFieldInput({
  def,
  value,
  onChange,
  id,
}: {
  def: CustomFieldDefinition;
  value: string | number | boolean | null | undefined;
  onChange: (v: string | boolean | null) => void;
  id?: string;
}) {
  switch (def.type) {
    case "checkbox":
      return <Checkbox id={id} label="Yes" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case "dropdown":
      return (
        <Select id={id} value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">—</option>
          {def.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Select>
      );
    case "date":
      return <Input id={id} type="date" value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value || null)} />;
    case "number":
      return <Input id={id} inputMode="decimal" value={value === null || value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value || null)} />;
    default:
      return <Input id={id} value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value || null)} />;
  }
}

const FORM_FIELDS: StandardField[] = ["firstName", "lastName", "businessName", "phone", "email", "website", "address", "city", "state", "postalCode", "source"];

/** Create or edit a contact: standard fields plus every custom field. */
export function ContactFormDialog({
  open,
  onOpenChange,
  contact,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  contact?: ContactDetail;
  onSaved: (c: ContactDetail) => void;
}) {
  const { data: defs = [] } = useFields();
  const initial = useMemo(() => {
    const f: Record<string, string> = {};
    for (const k of FORM_FIELDS) f[k] = (contact?.[k] as string | null) ?? "";
    return f;
  }, [contact]);
  const [form, setForm] = useState(initial);
  const [custom, setCustom] = useState<Record<string, string | number | boolean | null>>(contact?.customFields ?? {});
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: tags = [] } = useTags();

  useEffect(() => {
    if (open) {
      setForm(initial);
      setCustom(contact?.customFields ?? {});
      setTagIds([]);
      setError(null);
    }
  }, [open, initial, contact]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const customFields: Record<string, string | number | boolean | null> = {};
      for (const d of defs) {
        const before = contact?.customFields[d.id];
        const now = custom[d.id];
        if ((now ?? null) !== (before ?? null)) customFields[d.id] = now ?? null;
      }
      const saved = contact
        ? await crm.updateContact(contact.id, { ...form, customFields })
        : await crm.createContact({ ...form, customFields, tagIds });
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const input = (k: StandardField, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={STANDARD_FIELDS[k]}>{(p) => <Input {...p} {...props} value={form[k]} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />}</Field>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={contact ? "Edit contact" : "New contact"}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="contact-form" loading={busy}>
            {contact ? "Save changes" : "Create contact"}
          </Button>
        </>
      }
    >
      <form id="contact-form" onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          {input("firstName", { autoFocus: true })}
          {input("lastName")}
          {input("phone", { type: "tel", placeholder: "(555) 555-0100" })}
          {input("email", { type: "email" })}
          {input("businessName")}
          {input("website", { placeholder: "https://" })}
        </div>
        <details className="rounded-md border border-line px-4 py-3" open={!!(contact?.address || contact?.city)}>
          <summary className="cursor-pointer text-sm font-medium">Address and source</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">{input("address")}</div>
            {input("city")}
            {input("state")}
            {input("postalCode")}
            {input("source", { placeholder: contact ? "" : "Added by hand" })}
          </div>
        </details>
        {defs.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            {defs.map((d) => (
              <Field key={d.id} label={d.label}>
                {(p) => <CustomFieldInput id={p.id} def={d} value={custom[d.id]} onChange={(v) => setCustom((c) => ({ ...c, [d.id]: v }))} />}
              </Field>
            ))}
          </div>
        )}
        {!contact && (
          <div className="flex flex-wrap items-center gap-2">
            <TagChips tags={tags.filter((t) => tagIds.includes(t.id))} onRemove={(id) => setTagIds((ids) => ids.filter((x) => x !== id))} />
            <TagPicker value={tagIds} onChange={setTagIds} trigger={<Button variant="ghost" size="sm"><Plus size={14} /> Add tags</Button>} />
          </div>
        )}
      </form>
    </Dialog>
  );
}
