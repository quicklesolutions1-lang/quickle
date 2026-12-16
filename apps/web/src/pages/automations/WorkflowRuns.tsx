import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, CircleSlash, Clock, XCircle } from "lucide-react";
import { contactDisplayName, RUN_STATUS_LABELS, WAITING_LABELS, type RunEntry, type RunStepEntry } from "@quickle/shared";
import { workflowsApi, type RunView } from "../../lib/workflows-api";
import { crm } from "../../lib/crm-api";
import { cn } from "../../lib/cn";
import { formatDateTime } from "../../lib/format";
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, ErrorState, Input, LoadingState, Pagination, Table, Td, Th, THead, Tr, useToast } from "../../ui";

const VIEWS: { key: RunView; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "In progress" },
  { key: "completed", label: "Finished" },
  { key: "failed", label: "Failed" },
  { key: "cancelled", label: "Stopped" },
];

export function RunStatusBadge({ run }: { run: Pick<RunEntry, "status" | "waitingFor"> }) {
  if (run.status === "active") return <Badge tone="solid">{run.waitingFor ? WAITING_LABELS[run.waitingFor] : RUN_STATUS_LABELS.active}</Badge>;
  return <Badge tone={run.status === "completed" ? "success" : run.status === "failed" ? "danger" : "neutral"}>{RUN_STATUS_LABELS[run.status]}</Badge>;
}

/** Everyone who has gone through the workflow, newest first. */
export function RunsPanel({ workflowId }: { workflowId: string }) {
  const [view, setView] = useState<RunView>("all");
  const [page, setPage] = useState(1);
  const [openRun, setOpenRun] = useState<string | null>(null);
  const runs = useQuery({
    queryKey: ["workflow-runs", workflowId, view, page],
    queryFn: () => workflowsApi.runs(workflowId, view, page),
    refetchInterval: 15_000,
  });

  return (
    <Card>
      <CardHeader title="History" description="Each row is one contact going through this workflow. Click a row to see every step." />
      <div className="flex gap-1 overflow-x-auto border-b border-line px-4" role="tablist" aria-label="Filter history">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            role="tab"
            aria-selected={view === v.key}
            onClick={() => {
              setView(v.key);
              setPage(1);
            }}
            className={cn("-mb-px border-b-2 px-2.5 py-2 text-sm whitespace-nowrap", view === v.key ? "border-ink font-medium text-ink" : "border-transparent text-muted hover:text-ink")}
          >
            {v.label}
          </button>
        ))}
      </div>
      {runs.isPending ? (
        <LoadingState />
      ) : runs.isError ? (
        <ErrorState message={runs.error.message} onRetry={() => runs.refetch()} />
      ) : !runs.data.runs.length ? (
        <p className="px-5 py-8 text-center text-sm text-muted">{view === "all" ? "Nobody has gone through this workflow yet." : "Nobody here."}</p>
      ) : (
        <>
          <Table>
            <THead>
              <tr>
                <Th>Contact</Th>
                <Th>Status</Th>
                <Th className="hidden md:table-cell">Step</Th>
                <Th className="hidden sm:table-cell">Started</Th>
              </tr>
            </THead>
            <tbody>
              {runs.data.runs.map((r) => (
                <Tr key={r.id}>
                  <Td>
                    <button type="button" onClick={() => setOpenRun(r.id)} className="text-left font-medium hover:underline">
                      {r.contactName}
                    </button>
                    <p className="text-xs text-muted">Version {r.version}</p>
                  </Td>
                  <Td>
                    <RunStatusBadge run={r} />
                    {r.status === "active" && r.waitingFor && r.wakeAt && <p className="mt-0.5 text-xs text-muted">Until {formatDateTime(r.wakeAt)}</p>}
                    {r.error && <p className="mt-0.5 max-w-xs text-xs text-danger">{r.error}</p>}
                  </Td>
                  <Td className="hidden text-sm md:table-cell">{r.currentStep ?? "–"}</Td>
                  <Td className="hidden text-sm text-muted sm:table-cell">{formatDateTime(r.startedAt)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <Pagination page={page} pageSize={runs.data.pageSize} total={runs.data.total} onPage={setPage} />
        </>
      )}
      <RunDialog runId={openRun} onClose={() => setOpenRun(null)} />
    </Card>
  );
}

const OUTCOME_ICON: Record<RunStepEntry["outcome"], { icon: typeof CheckCircle2; className: string; label: string }> = {
  done: { icon: CheckCircle2, className: "text-success", label: "Done" },
  skipped: { icon: CircleSlash, className: "text-muted", label: "Skipped" },
  waiting: { icon: Clock, className: "text-muted", label: "Waiting" },
  failed: { icon: XCircle, className: "text-danger", label: "Failed" },
};

function RunDialog({ runId, onClose }: { runId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [confirmStop, setConfirmStop] = useState(false);
  const run = useQuery({ queryKey: ["workflow-run", runId], queryFn: () => workflowsApi.run(runId!), enabled: !!runId });
  const data = run.data;

  return (
    <>
      <Dialog
        open={!!runId}
        onOpenChange={(o) => !o && onClose()}
        size="lg"
        title={data ? data.contactName : "Run"}
        description={data ? `Started ${formatDateTime(data.startedAt)} on version ${data.version}` : undefined}
        footer={
          data && data.status === "active" ? (
            <Button variant="danger" onClick={() => setConfirmStop(true)}>
              Stop for this contact
            </Button>
          ) : undefined
        }
      >
        {run.isPending ? (
          <LoadingState />
        ) : run.isError ? (
          <ErrorState message={run.error.message} onRetry={() => run.refetch()} />
        ) : data ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <RunStatusBadge run={data} />
              {data.status === "active" && data.waitingFor && data.wakeAt && <span className="text-sm text-muted">until {formatDateTime(data.wakeAt)}</span>}
              {data.finishedAt && <span className="text-sm text-muted">Ended {formatDateTime(data.finishedAt)}</span>}
              <Link to="/contacts/$contactId" params={{ contactId: data.contactId }} className="ml-auto text-sm font-medium hover:underline">
                Open contact
              </Link>
            </div>
            {data.error && (
              <Alert tone="danger" title="Why it stopped">
                {data.error}
              </Alert>
            )}
            <ol className="space-y-0" aria-label="Steps">
              {data.steps.map((s, i) => {
                const o = OUTCOME_ICON[s.outcome];
                const Icon = o.icon;
                return (
                  <li key={s.id} className="flex gap-3">
                    <div className="flex flex-col items-center">
                      <Icon size={16} className={cn("mt-0.5 shrink-0", o.className)} aria-label={o.label} />
                      {i < data.steps.length - 1 && <span className="my-1 w-px flex-1 bg-line" />}
                    </div>
                    <div className="pb-3">
                      <p className="text-sm font-medium">{s.label}</p>
                      {s.detail && <p className={cn("text-sm", s.outcome === "failed" ? "text-danger" : "text-muted")}>{s.detail}</p>}
                      <p className="text-xs text-muted">{formatDateTime(s.createdAt)}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="Stop for this contact?"
        description="They leave the workflow now and get no more steps. This can't be undone, but you can add them again later."
        confirmLabel="Stop"
        danger
        onConfirm={async () => {
          await workflowsApi.stopRun(runId!);
          await Promise.all([qc.invalidateQueries({ queryKey: ["workflow-runs"] }), qc.invalidateQueries({ queryKey: ["workflow-run", runId] }), qc.invalidateQueries({ queryKey: ["workflow"] })]);
          toast.success("Stopped for this contact.");
          setConfirmStop(false);
        }}
      />
    </>
  );
}

/** Every published version. Restoring copies it into the draft; nothing changes for contacts until you publish. */
export function VersionsPanel({ workflowId, onRestored }: { workflowId: string; onRestored: () => Promise<void> | void }) {
  const toast = useToast();
  const [restoring, setRestoring] = useState<{ id: string; version: number } | null>(null);
  const versions = useQuery({ queryKey: ["workflow-versions", workflowId], queryFn: () => workflowsApi.versions(workflowId) });

  return (
    <Card>
      <CardHeader
        title="Versions"
        description="A new version is saved each time you turn the workflow on or publish changes. Contacts already in the workflow finish on the version they started on."
      />
      {versions.isPending ? (
        <LoadingState />
      ) : versions.isError ? (
        <ErrorState message={versions.error.message} onRetry={() => versions.refetch()} />
      ) : !versions.data.length ? (
        <p className="px-5 py-8 text-center text-sm text-muted">No versions yet. The first one is saved when you turn the workflow on.</p>
      ) : (
        <Table>
          <THead>
            <tr>
              <Th>Version</Th>
              <Th className="hidden sm:table-cell">Published</Th>
              <Th>Contacts</Th>
              <Th className="w-0" />
            </tr>
          </THead>
          <tbody>
            {versions.data.map((v) => (
              <Tr key={v.id}>
                <Td>
                  <span className="font-medium">Version {v.version}</span> {v.current && <Badge tone="success">Live</Badge>}
                </Td>
                <Td className="hidden text-sm text-muted sm:table-cell">{formatDateTime(v.createdAt)}</Td>
                <Td className="text-sm">{v.runs}</Td>
                <Td>
                  <Button variant="secondary" size="sm" onClick={() => setRestoring({ id: v.id, version: v.version })}>
                    Restore
                  </Button>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      <ConfirmDialog
        open={!!restoring}
        onOpenChange={(o) => !o && setRestoring(null)}
        title={`Restore version ${restoring?.version ?? ""}?`}
        description="Its steps replace your current draft. Nothing changes for contacts until you publish."
        confirmLabel="Restore"
        onConfirm={async () => {
          await workflowsApi.restore(workflowId, restoring!.id);
          toast.success(`Version ${restoring!.version} is now your draft.`);
          setRestoring(null);
          await onRestored();
        }}
      />
    </Card>
  );
}

/** Put one contact into the workflow by hand, starting at the first step. */
export function EnrollDialog({ open, onOpenChange, workflowId }: { open: boolean; onOpenChange: (o: boolean) => void; workflowId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const results = useQuery({
    queryKey: ["enroll-search", search],
    queryFn: () => crm.search({ filter: search.trim() ? { search: search.trim() } : {}, page: 1, pageSize: 8 }),
    enabled: open,
  });
  const enroll = useMutation({
    mutationFn: (contactId: string) => workflowsApi.enroll(workflowId, contactId),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ["workflow-runs", workflowId] }), qc.invalidateQueries({ queryKey: ["workflow", workflowId] })]);
      toast.success("Added. They start at the first step now.");
      close(false);
    },
    onError: (e) => setError(e.message),
  });
  const close = (o: boolean) => {
    if (!o) {
      setSearch("");
      setError(null);
    }
    onOpenChange(o);
  };

  return (
    <Dialog open={open} onOpenChange={close} title="Add a contact now" description="They start at the first step after the trigger, even if the trigger didn't happen for them. Texts still only go to contacts who can get them.">
      <div className="space-y-3">
        <Input autoFocus placeholder="Search by name, phone or email" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search contacts" />
        {error && <Alert tone="danger">{error}</Alert>}
        {results.isPending ? (
          <LoadingState />
        ) : results.isError ? (
          <ErrorState message={results.error.message} />
        ) : !results.data.contacts.length ? (
          <p className="py-4 text-center text-sm text-muted">No contacts found.</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line">
            {results.data.contacts.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{contactDisplayName(c)}</p>
                  <p className="truncate text-xs text-muted">{c.phone ?? c.email ?? ""}</p>
                </div>
                <Button size="sm" variant="secondary" disabled={enroll.isPending} onClick={() => enroll.mutate(c.id)}>
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
