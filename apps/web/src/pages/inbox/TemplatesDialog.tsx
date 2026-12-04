import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { MERGE_FIELDS, unknownMergeFields, type MergeField, type TemplateSummary } from "@quickle/shared";
import { inboxApi } from "../../lib/inbox-api";
import { Alert, Button, Dialog, Field, Input, Textarea, useToast } from "../../ui";
import { SegmentCounter } from "./SegmentCounter";

/** List, create, edit and delete message templates. */
export function TemplatesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const templates = useQuery({ queryKey: ["templates"], queryFn: inboxApi.templates, enabled: open });
  const [editing, setEditing] = useState<TemplateSummary | "new" | null>(null);

  useEffect(() => {
    if (!open) setEditing(null);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={editing ? (editing === "new" ? "New template" : "Edit template") : "Templates"} size="lg">
      {editing ? (
        <TemplateForm
          template={editing === "new" ? undefined : editing}
          onDone={async () => {
            await qc.invalidateQueries({ queryKey: ["templates"] });
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">Saved messages you can drop into any conversation. Merge fields like {"{{first_name}}"} are filled in for each contact.</p>
          <ul className="divide-y divide-line rounded-md border border-line">
            {templates.data?.map((t) => (
              <li key={t.id} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {t.name}
                    {t.category && <span className="ml-2 text-xs font-normal text-muted">{t.category}</span>}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-sm text-muted">{t.body}</p>
                </div>
                <Button size="sm" variant="ghost" aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}>
                  <Pencil size={14} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete ${t.name}`}
                  onClick={async () => {
                    try {
                      await inboxApi.deleteTemplate(t.id);
                      await qc.invalidateQueries({ queryKey: ["templates"] });
                      toast.success("Template deleted.");
                    } catch (err) {
                      toast.error(err);
                    }
                  }}
                >
                  <Trash2 size={14} />
                </Button>
              </li>
            ))}
            {templates.data?.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted">No templates yet.</li>}
          </ul>
          <Button className="self-start" onClick={() => setEditing("new")}>
            <Plus size={14} /> New template
          </Button>
        </div>
      )}
    </Dialog>
  );
}

function TemplateForm({ template, onDone, onCancel }: { template?: TemplateSummary; onDone: () => Promise<void>; onCancel: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(template?.name ?? "");
  const [body, setBody] = useState(template?.body ?? "");
  const [category, setCategory] = useState(template?.category ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  const unknown = unknownMergeFields(body);

  function insert(field: MergeField) {
    const el = area.current;
    const token = `{{${field}}}`;
    if (!el) return setBody((b) => b + token);
    const start = el.selectionStart;
    const next = body.slice(0, start) + token + body.slice(el.selectionEnd);
    caret.current = start + token.length;
    setBody(next);
  }

  // Put the cursor after the inserted field as soon as React has rendered the
  // new text (before the browser handles any more typing).
  useLayoutEffect(() => {
    const el = area.current;
    if (el && caret.current !== null) {
      el.focus();
      el.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [body]);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const input = { name, body, category: category.trim() || null };
          if (template) await inboxApi.updateTemplate(template.id, input);
          else await inboxApi.createTemplate(input);
          toast.success("Template saved.");
          await onDone();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">{(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Follow-up after call" />}</Field>
        <Field label="Category (optional)">{(p) => <Input {...p} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Sales" />}</Field>
      </div>
      <Field label="Message">{(p) => <Textarea {...p} ref={area} rows={5} value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
      <div className="-mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted">Insert:</span>
        {(Object.keys(MERGE_FIELDS) as MergeField[]).map((f) => (
          <button key={f} type="button" className="rounded border border-line px-1.5 py-0.5 text-xs hover:bg-hover" onClick={() => insert(f)}>
            {MERGE_FIELDS[f]}
          </button>
        ))}
        <span className="flex-1" />
        <SegmentCounter text={body} />
      </div>
      {unknown.length > 0 && <Alert tone="warning">Quickle doesn't know {unknown.map((u) => `{{${u}}}`).join(", ")}. It will be sent exactly as written.</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Back
        </Button>
        <Button type="submit" loading={busy}>
          Save template
        </Button>
      </div>
    </form>
  );
}
