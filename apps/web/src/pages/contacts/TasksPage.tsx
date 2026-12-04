import { useEffect, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle, ListTodo, Plus, Trash2 } from "lucide-react";
import { TASK_VIEWS, type TaskEntry, type TaskView } from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import { cn } from "../../lib/cn";
import { formatDateTime, toLocalInput } from "../../lib/format";
import { Alert, Badge, Button, Card, Dialog, EmptyState, ErrorState, Field, Input, LoadingState, PageHeader, Select, Textarea, useToast } from "../../ui";
import { ContactLookup } from "./components";

const PRIORITY_LABELS = { low: "Low", normal: "Normal", high: "High" } as const;

export function TasksPage() {
  const [view, setView] = useState<TaskView>("open");
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title="Tasks"
        description="Follow-ups and to-dos, with due dates and priority."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus size={15} /> New task
          </Button>
        }
      />
      <div role="tablist" aria-label="Task views" className="mb-4 flex flex-wrap gap-1">
        {(Object.keys(TASK_VIEWS) as TaskView[]).map((v) => (
          <button
            key={v}
            role="tab"
            aria-selected={view === v}
            onClick={() => setView(v)}
            className={cn("rounded-md px-3 py-1.5 text-sm font-medium", view === v ? "bg-ink text-paper" : "text-muted hover:bg-hover hover:text-ink")}
          >
            {TASK_VIEWS[v]}
          </button>
        ))}
      </div>
      <Card>
        <TaskList view={view} />
      </Card>
      <TaskFormDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

/** Tasks for a view, optionally for one contact. */
export function TaskList({ view, contactId, showContact = true }: { view: TaskView; contactId?: string; showContact?: boolean }) {
  const query = useQuery({ queryKey: [...qk.tasks, view, contactId ?? null], queryFn: () => crm.tasks(view, contactId) });
  const [editing, setEditing] = useState<TaskEntry | null>(null);
  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState message={query.error.message} onRetry={() => query.refetch()} />;
  if (!query.data.length)
    return (
      <EmptyState
        icon={<ListTodo size={20} />}
        title={view === "overdue" ? "Nothing overdue" : view === "done" ? "No finished tasks yet" : "No tasks here"}
        description={view === "overdue" ? "You're all caught up." : "Tasks you create will show up here."}
      />
    );
  return (
    <>
      <ul className="divide-y divide-line">
        {query.data.map((t) => (
          <TaskRow key={t.id} task={t} showContact={showContact} onEdit={() => setEditing(t)} />
        ))}
      </ul>
      <TaskFormDialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)} task={editing ?? undefined} />
    </>
  );
}

function TaskRow({ task, showContact, onEdit }: { task: TaskEntry; showContact: boolean; onEdit: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const overdue = task.status === "open" && task.dueAt && new Date(task.dueAt) < new Date();
  async function toggle() {
    try {
      await crm.updateTask(task.id, { status: task.status === "done" ? "open" : "done" });
      await qc.invalidateQueries({ queryKey: qk.tasks });
      if (task.contactId) await qc.invalidateQueries({ queryKey: ["timeline", task.contactId] });
    } catch (err) {
      toast.error(err);
    }
  }
  async function remove() {
    try {
      await crm.deleteTask(task.id);
      await qc.invalidateQueries({ queryKey: qk.tasks });
      toast.success("Task deleted.");
    } catch (err) {
      toast.error(err);
    }
  }
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <button
        type="button"
        onClick={toggle}
        aria-label={task.status === "done" ? `Mark “${task.title}” as not done` : `Mark “${task.title}” as done`}
        className="mt-0.5 text-muted hover:text-ink"
      >
        {task.status === "done" ? <CheckCircle2 size={18} className="text-success" /> : <Circle size={18} />}
      </button>
      <button type="button" onClick={onEdit} className="min-w-0 flex-1 text-left">
        <span className={cn("block text-sm font-medium", task.status === "done" && "text-muted line-through")}>{task.title}</span>
        {task.description && <span className="mt-0.5 block truncate text-xs text-muted">{task.description}</span>}
        <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
          {task.dueAt && <span className={cn(overdue && "font-medium text-danger")}>{overdue ? "Overdue · " : "Due "}{formatDateTime(task.dueAt)}</span>}
          {task.priority !== "normal" && <Badge tone={task.priority === "high" ? "warning" : "neutral"}>{PRIORITY_LABELS[task.priority]} priority</Badge>}
        </span>
      </button>
      {showContact && task.contactId && (
        <Link to="/contacts/$contactId" params={{ contactId: task.contactId }} className="hidden max-w-48 truncate text-sm text-muted hover:text-ink hover:underline sm:block">
          {task.contactName}
        </Link>
      )}
      <button type="button" onClick={remove} aria-label={`Delete task “${task.title}”`} className="rounded p-1 text-muted hover:bg-hover hover:text-danger">
        <Trash2 size={15} />
      </button>
    </li>
  );
}

export function TaskFormDialog({
  open,
  onOpenChange,
  task,
  contact,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  task?: TaskEntry;
  /** Fixed contact (from the profile page). */
  contact?: { id: string; name: string };
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState<TaskEntry["priority"]>("normal");
  const [linked, setLinked] = useState<{ id: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(task?.title ?? "");
    setDescription(task?.description ?? "");
    setDue(toLocalInput(task?.dueAt ?? null));
    setPriority(task?.priority ?? "normal");
    setLinked(contact ?? (task?.contactId ? { id: task.contactId, name: task.contactName ?? "Contact" } : null));
    setPicking(false);
    setError(null);
  }, [open, task, contact]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = {
        title,
        description: description.trim() || null,
        dueAt: due ? new Date(due).toISOString() : null,
        priority,
        contactId: linked?.id ?? null,
      };
      if (task) await crm.updateTask(task.id, body);
      else await crm.createTask(body);
      await qc.invalidateQueries({ queryKey: qk.tasks });
      if (linked) await qc.invalidateQueries({ queryKey: ["timeline", linked.id] });
      toast.success(task ? "Task saved." : "Task created.");
      onOpenChange(false);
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
      title={task ? "Edit task" : "New task"}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="task-form" loading={busy}>
            {task ? "Save" : "Create task"}
          </Button>
        </>
      }
    >
      <form id="task-form" onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Title">{(p) => <Input {...p} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Call back about the quote" />}</Field>
        <Field label="Details (optional)">{(p) => <Textarea {...p} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Due">{(p) => <Input {...p} type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
          <Field label="Priority">
            {(p) => (
              <Select {...p} value={priority} onChange={(e) => setPriority(e.target.value as TaskEntry["priority"])}>
                {Object.entries(PRIORITY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {!contact && (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Contact (optional)</span>
            {linked && !picking ? (
              <div className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-sm">
                {linked.name}
                <span className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setPicking(true)}>
                    Change
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setLinked(null)}>
                    Remove
                  </Button>
                </span>
              </div>
            ) : picking ? (
              <ContactLookup
                onPick={(c) => {
                  setLinked(c);
                  setPicking(false);
                }}
              />
            ) : (
              <Button variant="secondary" className="self-start" onClick={() => setPicking(true)}>
                Link a contact
              </Button>
            )}
          </div>
        )}
      </form>
    </Dialog>
  );
}
