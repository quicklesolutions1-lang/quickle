import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ArrowLeft, CheckCircle2, MessageCircle, Pause, Pencil, Play, Trash2, X } from "lucide-react";
import { formatPhone, SKIP_REASON_LABELS, type CampaignDetail, type RecipientView, type SkipReason } from "@quickle/shared";
import { campaignsApi } from "../../lib/campaigns-api";
import { formatDateTime } from "../../lib/format";
import { cn } from "../../lib/cn";
import { Alert, Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, ErrorState, LoadingState, Pagination, Table, Td, Th, THead, Tr, useToast } from "../../ui";
import { CampaignStatusBadge, pct } from "./CampaignsPage";

const VIEWS: { key: RecipientView; label: string }[] = [
  { key: "all", label: "Everyone" },
  { key: "delivered", label: "Delivered" },
  { key: "failed", label: "Failed" },
  { key: "replied", label: "Replied" },
  { key: "opted_out", label: "Opted out" },
  { key: "waiting", label: "Waiting" },
  { key: "skipped", label: "Skipped" },
];

const STATUS_TEXT = { waiting: "Waiting", sent: "Sent", delivered: "Delivered", failed: "Failed", skipped: "Skipped", cancelled: "Cancelled" } as const;

/** Keep refreshing while texts are going out or their delivery reports are still coming in. */
function live(c: CampaignDetail | undefined) {
  if (!c) return false;
  if (c.status === "sending" || c.status === "scheduled") return true;
  const inFlight = c.stats.sent > c.stats.delivered + c.stats.failed;
  return inFlight && !!c.completedAt && Date.now() - new Date(c.completedAt).getTime() < 86_400_000;
}

function Stat({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <div className="rounded-lg border border-line bg-paper px-4 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value.toLocaleString()}</p>
      {sub && <p className="text-xs text-muted">{sub}</p>}
    </div>
  );
}

export function CampaignDetailPage() {
  const { campaignId } = useParams({ from: "/app/automations/campaigns/$campaignId" });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const campaign = useQuery({
    queryKey: ["campaigns", campaignId],
    queryFn: () => campaignsApi.get(campaignId),
    refetchInterval: (q) => (live(q.state.data) ? 5000 : false),
  });
  const [view, setView] = useState<RecipientView>("all");
  const [page, setPage] = useState(1);
  const recipients = useQuery({
    queryKey: ["campaigns", campaignId, "recipients", view, page],
    queryFn: () => campaignsApi.recipients(campaignId, view, page),
    enabled: !!campaign.data && campaign.data.status !== "draft" && campaign.data.status !== "scheduled",
    refetchInterval: live(campaign.data) ? 5000 : false,
  });
  const [confirm, setConfirm] = useState<"cancel" | "delete" | null>(null);

  async function act(fn: () => Promise<unknown>, msg: string) {
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["campaigns"] });
      toast.success(msg);
    } catch (err) {
      toast.error(err);
    }
  }

  if (campaign.isPending) return <LoadingState />;
  if (campaign.isError) return <ErrorState message={campaign.error.message} onRetry={() => campaign.refetch()} />;
  const c = campaign.data;
  const s = c.stats;
  const editable = c.status === "draft" || c.status === "scheduled";

  return (
    <>
      <Link to="/automations" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft size={14} /> Campaigns
      </Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-3 text-2xl font-semibold tracking-tight">
            {c.name} <CampaignStatusBadge status={c.status} />
          </h1>
          <p className="mt-1 text-sm text-muted">
            {c.audienceLabel}
            {c.fromNumber && ` · From ${formatPhone(c.fromNumber)}`}
            {c.status === "scheduled" && c.scheduledAt && ` · Starts ${formatDateTime(c.scheduledAt)}`}
            {c.startedAt && ` · Started ${formatDateTime(c.startedAt)}`}
            {c.completedAt && ` · ${c.status === "cancelled" ? "Cancelled" : "Finished"} ${formatDateTime(c.completedAt)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {editable && (
            <Link to="/automations/campaigns/$campaignId/edit" params={{ campaignId: c.id }} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong px-3 text-sm font-medium hover:bg-hover">
              <Pencil size={14} /> {c.status === "draft" ? "Edit and send" : "Edit"}
            </Link>
          )}
          {c.status === "sending" && (
            <Button variant="secondary" onClick={() => act(() => campaignsApi.pause(c.id), "Campaign paused.")}>
              <Pause size={15} /> Pause
            </Button>
          )}
          {c.status === "paused" && (
            <Button onClick={() => act(() => campaignsApi.resume(c.id), "Campaign resumed.")}>
              <Play size={15} /> Resume
            </Button>
          )}
          {(c.status === "scheduled" || c.status === "sending" || c.status === "paused") && (
            <Button variant="secondary" onClick={() => setConfirm("cancel")}>
              <X size={15} /> Cancel campaign
            </Button>
          )}
          {(c.status === "draft" || c.status === "cancelled") && (
            <Button variant="secondary" onClick={() => setConfirm("delete")}>
              <Trash2 size={15} /> Delete
            </Button>
          )}
        </div>
      </div>

      {c.status === "paused" && c.pausedReason && <div className="mb-6"><Alert tone="warning" title="Sending stopped by itself">{c.pausedReason} Fix it, then press Resume.</Alert></div>}
      {c.status === "sending" && !c.window.openNow && (
        <div className="mb-6">
          <Alert title="Waiting for your send schedule">
            Texts are paused outside your send schedule{c.window.nextOpenAt ? ` and start again ${formatDateTime(c.window.nextOpenAt)}` : ""}.{" "}
            <Link to="/automations/schedule" className="underline">
              Change the schedule
            </Link>
          </Alert>
        </div>
      )}
      {c.status === "completed" && (
        <div className="mb-6">
          <Alert tone="success" title="Finished">
            Every eligible contact got this text.
          </Alert>
        </div>
      )}

      {c.status !== "draft" && c.status !== "scheduled" && (
        <section aria-label="Results" className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Sent" value={s.sent} sub={s.waiting ? `${s.waiting.toLocaleString()} waiting` : undefined} />
          <Stat label="Delivered" value={s.delivered} sub={pct(s.delivered, s.sent)} />
          <Stat label="Failed" value={s.failed} sub={pct(s.failed, s.sent)} />
          <Stat label="Replied" value={s.replied} sub={pct(s.replied, s.sent)} />
          <Stat label="Opted out" value={s.optedOut} sub={pct(s.optedOut, s.sent)} />
          <Stat label="Skipped" value={s.skipped} sub="No consent, opted out or no phone" />
          <Stat label="In audience" value={s.recipients} />
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)]">
        <Card>
          <CardHeader title="Message" />
          <CardBody>
            <p className="rounded-lg bg-hover px-3.5 py-2.5 text-sm whitespace-pre-wrap">{c.body}</p>
            <p className="mt-2 text-xs text-muted">Fields like {"{{first_name}}"} are filled in for each person.</p>
          </CardBody>
        </Card>

        {c.status === "draft" || c.status === "scheduled" ? (
          <Card>
            <EmptyState
              icon={<MessageCircle size={20} />}
              title={c.status === "draft" ? "Not sent yet" : "Scheduled"}
              description={c.status === "draft" ? "Open the campaign to review who gets it and send it." : "The recipient list is fixed when the campaign starts, so new contacts who qualify by then are included."}
            />
          </Card>
        ) : (
          <Card>
            <CardHeader title="Recipients" />
            <div className="flex gap-1 overflow-x-auto border-b border-line px-4" role="tablist" aria-label="Filter recipients">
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
            {recipients.isPending ? (
              <LoadingState />
            ) : recipients.isError ? (
              <ErrorState message={recipients.error.message} onRetry={() => recipients.refetch()} />
            ) : !recipients.data.recipients.length ? (
              <p className="px-5 py-8 text-center text-sm text-muted">Nobody here.</p>
            ) : (
              <>
                <Table>
                  <THead>
                    <tr>
                    <Th>Contact</Th>
                    <Th>Status</Th>
                    <Th className="hidden sm:table-cell">When</Th>
                    </tr>
                  </THead>
                  <tbody>
                    {recipients.data.recipients.map((r) => (
                      <Tr key={r.id}>
                        <Td>
                          <Link to="/contacts/$contactId" params={{ contactId: r.contactId }} className="font-medium hover:underline">
                            {r.name}
                          </Link>
                          <p className="text-xs text-muted">{formatPhone(r.phone) || "No phone"}</p>
                        </Td>
                        <Td>
                          <span className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={r.status === "delivered" ? "success" : r.status === "failed" ? "danger" : "neutral"}>{STATUS_TEXT[r.status]}</Badge>
                            {r.replied && (
                              <Badge tone="solid">
                                <CheckCircle2 size={11} /> Replied
                              </Badge>
                            )}
                            {r.optedOut && <Badge tone="warning">Opted out</Badge>}
                          </span>
                          {r.detail && <p className="mt-0.5 text-xs text-muted">{r.status === "skipped" ? SKIP_REASON_LABELS[r.detail as SkipReason] : r.detail}</p>}
                        </Td>
                        <Td className="hidden text-sm text-muted sm:table-cell">{r.at ? formatDateTime(r.at) : "–"}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
                <Pagination page={page} pageSize={recipients.data.pageSize} total={recipients.data.total} onPage={setPage} />
              </>
            )}
          </Card>
        )}
      </div>

      <ConfirmDialog
        open={confirm === "cancel"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Cancel this campaign?"
        description="Nobody else gets it. Texts already sent stay sent, and the results are kept."
        confirmLabel="Cancel campaign"
        danger
        onConfirm={async () => {
          await campaignsApi.cancel(c.id);
          await qc.invalidateQueries({ queryKey: ["campaigns"] });
          toast.success("Campaign cancelled.");
        }}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Delete this campaign?"
        description="It's removed for good."
        confirmLabel="Delete"
        danger
        onConfirm={async () => {
          await campaignsApi.remove(c.id);
          await qc.invalidateQueries({ queryKey: ["campaigns"] });
          toast.success("Campaign deleted.");
          await navigate({ to: "/automations" });
        }}
      />
    </>
  );
}
