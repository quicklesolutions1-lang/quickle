import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Megaphone, Plus } from "lucide-react";
import { CAMPAIGN_STATUS_LABELS, type CampaignStatus, type CampaignSummary } from "@quickle/shared";
import { campaignsApi } from "../../lib/campaigns-api";
import { formatDateTime } from "../../lib/format";
import { Badge, Card, EmptyState, ErrorState, LoadingState, PageHeader, Table, Td, Th, THead, Tr } from "../../ui";

const TONES: Record<CampaignStatus, "neutral" | "solid" | "success" | "warning" | "danger"> = {
  draft: "neutral",
  scheduled: "warning",
  sending: "solid",
  paused: "warning",
  completed: "success",
  cancelled: "neutral",
};

export const LINK_BUTTON = "inline-flex h-9 items-center gap-1.5 rounded-md bg-ink px-4 text-sm font-medium text-paper hover:bg-ink-soft";

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  return <Badge tone={TONES[status]}>{CAMPAIGN_STATUS_LABELS[status]}</Badge>;
}

export function pct(part: number, whole: number) {
  return whole ? `${Math.round((part / whole) * 100)}%` : "–";
}

function when(c: CampaignSummary) {
  if (c.status === "scheduled" && c.scheduledAt) return `Starts ${formatDateTime(c.scheduledAt)}`;
  if (c.completedAt) return `Finished ${formatDateTime(c.completedAt)}`;
  if (c.startedAt) return `Started ${formatDateTime(c.startedAt)}`;
  return `Created ${formatDateTime(c.createdAt)}`;
}

export function CampaignsPage() {
  const list = useQuery({ queryKey: ["campaigns"], queryFn: campaignsApi.list, refetchInterval: 10_000 });
  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Text a list, tag or pipeline stage at once. Only contacts who opted in or texted you first get it, inside your send schedule."
        actions={
          <Link to="/automations/campaigns/new" className={LINK_BUTTON}>
            <Plus size={15} /> New campaign
          </Link>
        }
      />
      <Card>
        {list.isPending ? (
          <LoadingState />
        ) : list.isError ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : !list.data.length ? (
          <EmptyState
            icon={<Megaphone size={20} />}
            title="No campaigns yet"
            description="Write one message, pick who gets it, and Quickle sends it at a safe pace."
            action={
              <Link to="/automations/campaigns/new" className={LINK_BUTTON}>
                <Plus size={15} /> New campaign
              </Link>
            }
          />
        ) : (
          <Table>
            <THead>
              <tr>
              <Th>Campaign</Th>
              <Th>Status</Th>
              <Th className="text-right">Sent</Th>
              <Th className="hidden text-right md:table-cell">Delivered</Th>
              <Th className="hidden text-right md:table-cell">Replied</Th>
              <Th className="hidden text-right lg:table-cell">Opted out</Th>
              </tr>
            </THead>
            <tbody>
              {list.data.map((c) => (
                <Tr key={c.id}>
                  <Td>
                    <Link to="/automations/campaigns/$campaignId" params={{ campaignId: c.id }} className="font-medium hover:underline">
                      {c.name}
                    </Link>
                    <p className="text-xs text-muted">
                      {c.audienceLabel} · {when(c)}
                    </p>
                  </Td>
                  <Td>
                    <CampaignStatusBadge status={c.status} />
                  </Td>
                  <Td className="text-right tabular-nums">
                    {c.stats.sent.toLocaleString()}
                    {c.stats.waiting > 0 && <span className="block text-xs text-muted">{c.stats.waiting.toLocaleString()} waiting</span>}
                  </Td>
                  <Td className="hidden text-right tabular-nums md:table-cell">{pct(c.stats.delivered, c.stats.sent)}</Td>
                  <Td className="hidden text-right tabular-nums md:table-cell">{c.stats.replied.toLocaleString()}</Td>
                  <Td className="hidden text-right tabular-nums lg:table-cell">{c.stats.optedOut.toLocaleString()}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
