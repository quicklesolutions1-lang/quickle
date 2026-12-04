import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, MoreHorizontal, Plus, SlidersHorizontal } from "lucide-react";
import { CUSTOM_FIELD_TYPE_LABELS, STANDARD_FIELDS, type CustomFieldDefinition, type CustomFieldType } from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, Input, LoadingState, Menu, PageHeader, Select, Textarea, useToast } from "../../ui";
import { useFields } from "./components";

export function FieldsPage() {
  const fields = useFields();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<CustomFieldDefinition | "new" | null>(null);
  const [deleting, setDeleting] = useState<CustomFieldDefinition | null>(null);

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: qk.fields }), qc.invalidateQueries({ queryKey: ["contact"] })]);
  }

  async function move(i: number, dir: -1 | 1) {
    const list = [...(fields.data ?? [])];
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j]!, list[i]!];
    try {
      await Promise.all(list.map((f, position) => (f.position === position ? null : crm.updateField(f.id, { position }))));
      await refresh();
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <>
      <PageHeader
        title="Custom fields"
        description="Extra details you want to keep for every contact, like industry or budget."
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus size={15} /> New field
          </Button>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Your fields" />
          {fields.isPending ? (
            <LoadingState />
          ) : fields.isError ? (
            <ErrorState message={fields.error.message} onRetry={() => fields.refetch()} />
          ) : !fields.data.length ? (
            <EmptyState icon={<SlidersHorizontal size={20} />} title="No custom fields yet" description="Add fields such as Industry (dropdown) or Monthly budget (number)." action={<Button onClick={() => setEditing("new")}>Add a field</Button>} />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {fields.data.map((f, i) => (
                <li key={f.id} className="flex items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-sm font-medium">
                      {f.label} <Badge>{CUSTOM_FIELD_TYPE_LABELS[f.type]}</Badge>
                    </p>
                    {f.type === "dropdown" && <p className="truncate text-xs text-muted">{f.options.join(", ")}</p>}
                  </div>
                  <Button size="sm" variant="ghost" aria-label={`Move ${f.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp size={14} />
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Move ${f.label} down`} disabled={i === fields.data.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown size={14} />
                  </Button>
                  <Menu
                    trigger={
                      <button type="button" aria-label={`Options for ${f.label}`} className="rounded p-1 text-muted hover:bg-hover hover:text-ink">
                        <MoreHorizontal size={16} />
                      </button>
                    }
                    items={[
                      { label: "Edit", onSelect: () => setEditing(f) },
                      { label: "Delete", danger: true, onSelect: () => setDeleting(f) },
                    ]}
                  />
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Standard fields" description="Every contact has these. They can't be removed." />
          <ul className="flex flex-wrap gap-1.5 border-t border-line px-5 py-4">
            {Object.values(STANDARD_FIELDS).map((label) => (
              <li key={label} className="rounded border border-line bg-canvas px-2 py-0.5 text-xs">
                {label}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <FieldDialog field={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete “${deleting?.label}”?`}
        description="The field and every value saved in it are deleted for good. Smart lists that filter on it will ignore it."
        confirmLabel="Delete field"
        danger
        onConfirm={async () => {
          if (!deleting) return;
          await crm.deleteField(deleting.id);
          await refresh();
          toast.success("Field deleted.");
        }}
      />
    </>
  );
}

function FieldDialog({ field, onClose, onSaved }: { field: CustomFieldDefinition | "new" | null; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const toast = useToast();
  const existing = field && field !== "new" ? field : null;
  const [label, setLabel] = useState("");
  const [type, setType] = useState<CustomFieldType>("text");
  const [options, setOptions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!field) return;
    setLabel(existing?.label ?? "");
    setType(existing?.type ?? "text");
    setOptions(existing?.options.join("\n") ?? "");
    setError(null);
  }, [field, existing]);

  const optionList = options.split("\n").map((o) => o.trim()).filter(Boolean);

  return (
    <Dialog
      open={!!field}
      onOpenChange={(o) => !o && onClose()}
      title={existing ? "Edit field" : "New custom field"}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="field-form" loading={busy}>
            {existing ? "Save" : "Create field"}
          </Button>
        </>
      }
    >
      <form
        id="field-form"
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            if (type === "dropdown" && !optionList.length) throw new Error("Add at least one choice for the dropdown.");
            if (existing) await crm.updateField(existing.id, { label, ...(type === "dropdown" ? { options: optionList } : {}) });
            else await crm.createField({ label, type, ...(type === "dropdown" ? { options: optionList } : {}) });
            await onSaved();
            toast.success(existing ? "Field saved." : "Field created.");
            onClose();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Label">{(p) => <Input {...p} autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Industry" />}</Field>
        <Field label="Type" hint={existing ? "The type can't change after a field is created." : undefined}>
          {(p) => (
            <Select {...p} value={type} disabled={!!existing} onChange={(e) => setType(e.target.value as CustomFieldType)}>
              {Object.entries(CUSTOM_FIELD_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {type === "dropdown" && (
          <Field label="Choices" hint="One per line.">
            {(p) => <Textarea {...p} rows={5} value={options} onChange={(e) => setOptions(e.target.value)} />}
          </Field>
        )}
      </form>
    </Dialog>
  );
}
