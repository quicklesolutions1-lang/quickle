import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, Workflow } from "lucide-react";
import { WORKFLOW_STATUS_LABELS, type WorkflowStatus } from "@quickle/shared";
import { workflowsApi } from "../../lib/workflows-api";
import { timeAgo } from "../../lib/format";
import { Alert, Badge, Button, Card, Dialog, EmptyState, ErrorState, Field, Input, LoadingState, PageHeader, Table, Td, Th, THead, Tr } from "../../ui";

const TONES: Record<WorkflowStatus, "neutral" | "success" | "warning"> = { draft: "neutral", active: "success", paused: "warning" };

export function WorkflowStatusBadge({ status }: { status: WorkflowStatus }) {
  return <Badge tone={TONES[status]}>{WORKFLOW_STATUS_LABELS[status]}</Badge>;
}

export function WorkflowsPage() {
  const list = useQuery({ queryKey: ["workflows"], queryFn: workflowsApi.list, refetchInterval: 10_000 });
  const [creating, setCreating] = useState(false);
  const newButton = (
    <Button onClick={() => setCreating(true)}>
      <Plus size={15} /> New workflow
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Workflows"
        description="Automatic follow-ups that run on the server around the clock: when something happens, Quickle texts, waits, checks and updates for you."
        actions={newButton}
      />
      <Card>
        {list.isPending ? (
          <LoadingState />
        ) : list.isError ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : !list.data.length ? (
          <EmptyState
            icon={<Workflow size={20} />}
            title="No workflows yet"
            description="For example: when someone texts you, wait 10 minutes, then send a follow-up and notify you if they reply."
            action={newButton}
          />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Workflow</Th>
                <Th>Status</Th>
                <Th className="text-right">In progress</Th>
                <Th className="hidden text-right md:table-cell">Finished</Th>
                <Th className="hidden text-right md:table-cell">Failed</Th>
                <Th className="hidden text-right lg:table-cell">Changed</Th>
              </tr>
            </THead>
            <tbody>
              {list.data.map((w) => (
                <Tr key={w.id}>
                  <Td>
                    <Link to="/automations/workflows/$workflowId" params={{ workflowId: w.id }} className="font-medium hover:underline">
                      {w.name}
                    </Link>
                    <p className="text-xs text-muted">
                      {w.triggerLabel}
                      {w.status !== "draft" && w.hasDraftChanges ? " · unpublished changes" : ""}
                    </p>
                  </Td>
                  <Td>
                    <WorkflowStatusBadge status={w.status} />
                  </Td>
                  <Td className="text-right tabular-nums">{w.counts.active}</Td>
                  <Td className="hidden text-right tabular-nums md:table-cell">{w.counts.completed}</Td>
                  <Td className={`hidden text-right tabular-nums md:table-cell ${w.counts.failed ? "text-danger" : ""}`}>{w.counts.failed}</Td>
                  <Td className="hidden text-right text-muted lg:table-cell">{timeAgo(w.updatedAt)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <NewWorkflowDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

function NewWorkflowDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { id } = await workflowsApi.create(name);
      onOpenChange(false);
      await navigate({ to: "/automations/workflows/$workflowId", params: { workflowId: id } });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New workflow" description="Give it a name you'll recognise. You'll choose the trigger and steps next.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Name">{(p) => <Input {...p} autoFocus maxLength={100} placeholder="New lead follow-up" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
