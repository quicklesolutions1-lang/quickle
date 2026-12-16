import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { EARLIEST_SEND, formatClock, LATEST_SEND, sendScheduleSchema, WEEKDAY_LABELS, WEEKDAYS, type SendSchedule, type Weekday } from "@quickle/shared";
import { campaignsApi } from "../../lib/campaigns-api";
import { formatDateTime } from "../../lib/format";
import { Alert, Button, Card, CardBody, CardHeader, ErrorState, Input, LoadingState, PageHeader, useToast } from "../../ui";

export function SendSchedulePage() {
  const qc = useQueryClient();
  const toast = useToast();
  const query = useQuery({ queryKey: ["send-schedule"], queryFn: campaignsApi.schedule });
  const [draft, setDraft] = useState<SendSchedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (query.data && !draft) setDraft(query.data.schedule);
  }, [query.data, draft]);

  if (query.isError) return <ErrorState message={query.error.message} onRetry={() => query.refetch()} />;
  if (!query.data || !draft) return <LoadingState />;
  const info = query.data;
  const set = (day: keyof SendSchedule, patch: Partial<SendSchedule[keyof SendSchedule]>) => setDraft({ ...draft, [day]: { ...draft[day], ...patch } });
  const weekly = WEEKDAYS.reduce((n, d) => n + (draft[d].enabled ? draft[d].dailyLimit : 0), 0);

  return (
    <>
      <PageHeader
        title="Send schedule"
        description={
          <>
            When campaign texts may go out, and how many per day across all campaigns. Times are in your workspace's time zone ({info.timeZone}),{" "}
            <Link to="/account" search={{ tab: "business" }} className="underline">
              set in Account
            </Link>
            . Inbox replies aren't limited.
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Weekly schedule" description={`Between ${formatClock(EARLIEST_SEND)} and ${formatClock(LATEST_SEND)} only, to respect quiet-hours rules. Texts are spread evenly through each day's window.`} />
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setError(null);
              const check = sendScheduleSchema.safeParse(draft);
              if (!check.success) {
                const issue = check.error.issues[0]!;
                return setError(`${WEEKDAY_LABELS[issue.path[0] as Weekday] ?? "Schedule"}: ${issue.message}`);
              }
              setBusy(true);
              try {
                await campaignsApi.saveSchedule(draft);
                await qc.invalidateQueries({ queryKey: ["send-schedule"] });
                await qc.invalidateQueries({ queryKey: ["campaigns"] });
                toast.success("Send schedule saved.");
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {error && (
              <div className="px-5 pb-3">
                <Alert tone="danger">{error}</Alert>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-y border-line text-left text-xs text-muted">
                    <th className="px-5 py-2 font-medium">Day</th>
                    <th className="px-2 py-2 font-medium">From</th>
                    <th className="px-2 py-2 font-medium">Until</th>
                    <th className="px-5 py-2 font-medium">Texts per day</th>
                  </tr>
                </thead>
                <tbody>
                  {WEEKDAYS.map((d) => {
                    const day = draft[d];
                    return (
                      <tr key={d} className="border-b border-line last:border-0">
                        <td className="px-5 py-2.5">
                          <label className="flex items-center gap-2 font-medium">
                            <input type="checkbox" checked={day.enabled} onChange={(e) => set(d, { enabled: e.target.checked })} />
                            {WEEKDAY_LABELS[d]}
                          </label>
                        </td>
                        <td className="px-2 py-2">
                          <Input
                            type="time"
                            aria-label={`${WEEKDAY_LABELS[d]} start`}
                            className="w-32"
                            disabled={!day.enabled}
                            value={day.start}
                            onChange={(e) => set(d, { start: e.target.value })}
                          />
                        </td>
                        <td className="px-2 py-2">
                          <Input
                            type="time"
                            aria-label={`${WEEKDAY_LABELS[d]} end`}
                            className="w-32"
                            disabled={!day.enabled}
                            value={day.end}
                            onChange={(e) => set(d, { end: e.target.value })}
                          />
                        </td>
                        <td className="px-5 py-2">
                          <Input
                            type="number"
                            aria-label={`${WEEKDAY_LABELS[d]} daily limit`}
                            className="w-28"
                            disabled={!day.enabled}
                            value={day.dailyLimit}
                            onChange={(e) => set(d, { dailyLimit: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
              <p className="text-sm text-muted">Up to {weekly.toLocaleString()} campaign texts a week.</p>
              <Button type="submit" loading={busy}>
                Save schedule
              </Button>
            </div>
          </form>
        </Card>
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title="Right now" />
            <CardBody>
              <p className="text-sm">
                {info.openNow ? (
                  <span className="font-medium text-success">Open: campaigns are sending.</span>
                ) : (
                  <>
                    <span className="font-medium">Closed.</span>{" "}
                    {info.nextOpenAt ? `Opens again ${formatDateTime(info.nextOpenAt)}.` : "No days are turned on."}
                  </>
                )}
              </p>
            </CardBody>
          </Card>
          <Alert title="Start small">
            New numbers build trust with carriers over time. Keep daily limits modest at first and raise them as your delivery rate stays high.
          </Alert>
        </div>
      </div>
    </>
  );
}
