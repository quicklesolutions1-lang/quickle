import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { cn } from "../../lib/cn";

const TABS = [
  { to: "/automations", label: "Campaigns", match: (p: string) => p === "/automations" || p.startsWith("/automations/campaigns") },
  { to: "/automations/schedule", label: "Send schedule", match: (p: string) => p.startsWith("/automations/schedule") },
] as const;

export function AutomationsLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (
    <>
      <nav aria-label="Automations sections" className="-mt-2 mb-6 flex gap-1 overflow-x-auto border-b border-line">
        {TABS.map((t) => {
          const active = t.match(pathname);
          return (
            <Link
              key={t.to}
              to={t.to}
              aria-current={active ? "page" : undefined}
              className={cn("-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap", active ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink")}
            >
              {t.label}
            </Link>
          );
        })}
        <span className="-mb-px border-b-2 border-transparent px-3 py-2 text-sm whitespace-nowrap text-subtle" title="The visual workflow builder comes in Stage 5.">
          Workflows · Stage 5
        </span>
      </nav>
      <Outlet />
    </>
  );
}
