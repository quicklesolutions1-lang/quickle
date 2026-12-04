import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { cn } from "../../lib/cn";

const TABS = [
  { to: "/contacts", label: "Contacts", exact: true },
  { to: "/contacts/pipelines", label: "Pipelines" },
  { to: "/contacts/tasks", label: "Tasks" },
  { to: "/contacts/lists", label: "Lists & tags" },
  { to: "/contacts/fields", label: "Custom fields" },
  { to: "/contacts/import", label: "Import" },
  { to: "/contacts/duplicates", label: "Duplicates" },
] as const;

export function ContactsLayout() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const onProfile = /^\/contacts\/[0-9a-f-]{36}$/.test(pathname);
  return (
    <>
      {!onProfile && (
        <nav aria-label="Contacts sections" className="-mt-2 mb-6 flex gap-1 overflow-x-auto border-b border-line">
          {TABS.map((t) => {
            const active = "exact" in t ? pathname === t.to : pathname.startsWith(t.to);
            return (
              <Link
                key={t.to}
                to={t.to}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap",
                  active ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink",
                )}
              >
                {t.label}
              </Link>
            );
          })}
        </nav>
      )}
      <Outlet />
    </>
  );
}
