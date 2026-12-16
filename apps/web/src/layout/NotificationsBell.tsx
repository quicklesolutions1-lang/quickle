import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { workflowsApi } from "../lib/workflows-api";
import { cn } from "../lib/cn";
import { timeAgo } from "../lib/format";
import { Popover } from "../ui";

/** Alerts from workflow "Notify me" steps. Opening the list marks them read. */
export function NotificationsBell({ className }: { className?: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { data, refetch } = useQuery({ queryKey: ["notifications"], queryFn: workflowsApi.notifications, refetchInterval: 30_000 });
  const unread = data?.unread ?? 0;

  async function onOpenChange(o: boolean) {
    setOpen(o);
    if (o) {
      const fresh = (await refetch()).data;
      if (fresh?.unread) {
        await workflowsApi.readNotifications().catch(() => undefined);
        // Keep the bold "new" rows while the list is open; only the count clears.
        qc.setQueryData(["notifications"], { ...fresh, unread: 0 });
      }
    } else {
      await qc.invalidateQueries({ queryKey: ["notifications"] });
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      align="end"
      className="w-80 p-0"
      trigger={
        <button type="button" aria-label={unread ? `Notifications, ${unread} new` : "Notifications"} className={cn("relative rounded-md p-1.5 text-ink-soft hover:bg-hover hover:text-ink", className)} data-testid="notifications">
          <Bell size={18} />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-ink px-1 text-center text-[10px] leading-4 font-semibold text-paper tabular-nums">{unread > 9 ? "9+" : unread}</span>
          )}
        </button>
      }
    >
      <p className="border-b border-line px-3 py-2 text-sm font-semibold">Notifications</p>
      {!data?.items.length ? (
        <p className="px-3 py-6 text-center text-sm text-muted">Nothing yet. Workflow "Notify me" steps show up here.</p>
      ) : (
        <ul className="max-h-96 divide-y divide-line overflow-y-auto">
          {data.items.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                disabled={!n.link}
                onClick={() => {
                  setOpen(false);
                  if (n.link) void navigate({ to: n.link as "/" });
                }}
                className="block w-full px-3 py-2 text-left enabled:hover:bg-hover"
              >
                <p className={cn("text-sm", n.readAt ? "text-ink-soft" : "font-semibold")}>{n.title}</p>
                {n.body && <p className="text-sm text-muted">{n.body}</p>}
                <p className="text-xs text-muted">{timeAgo(n.createdAt)}</p>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}
