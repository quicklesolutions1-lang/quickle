import { useState } from "react";
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { inboxApi } from "../lib/inbox-api";
import { DropdownMenu } from "radix-ui";
import { BarChart3, ChevronsUpDown, FileCheck2, Home, LogOut, Menu, MessageSquare, Palette, Phone, Settings, Users, Workflow, X } from "lucide-react";
import { MODULES, type ModuleKey } from "@quickle/shared";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { meQuery } from "../lib/query";
import { Logo } from "./Logo";
import { NotificationsBell } from "./NotificationsBell";

const ICONS: Record<ModuleKey, typeof Home> = {
  home: Home,
  inbox: MessageSquare,
  contacts: Users,
  automations: Workflow,
  reports: BarChart3,
  numbers: Phone,
  registration: FileCheck2,
  account: Settings,
};

export function AppShell() {
  const { data: me } = useQuery({ ...meQuery, queryFn: api.me });
  const { data: counts } = useQuery({ queryKey: ["inbox", "counts"], queryFn: inboxApi.counts, refetchInterval: 10_000 });
  const unread = counts?.unreadConversations ?? 0;
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const qc = useQueryClient();

  async function signOut() {
    await api.signOut().catch(() => undefined);
    qc.clear();
    await navigate({ to: "/login" });
  }

  const sidebar = (
    <nav aria-label="Main" className="flex h-full flex-col">
      <div className="flex h-14 items-center justify-between px-4">
        <Logo />
        <NotificationsBell className="hidden lg:block" />
        <button type="button" className="rounded-md p-1.5 hover:bg-hover lg:hidden" aria-label="Close menu" onClick={() => setMobileOpen(false)}>
          <X size={18} />
        </button>
      </div>

      <div className="mx-3 mb-3 rounded-md border border-line bg-canvas px-3 py-2">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Workspace</p>
        <p className="truncate font-medium" data-testid="workspace-name">
          {me?.workspace.name ?? "…"}
        </p>
      </div>

      <ul className="flex flex-1 flex-col gap-0.5 px-3">
        {MODULES.map((m) => {
          const Icon = ICONS[m.key];
          const active = m.path === "/" ? pathname === "/" : pathname.startsWith(m.path);
          return (
            <li key={m.key}>
              <Link
                to={m.path}
                onClick={() => setMobileOpen(false)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm font-medium transition-colors",
                  active ? "bg-ink text-paper" : "text-ink-soft hover:bg-hover hover:text-ink",
                )}
              >
                <Icon size={17} strokeWidth={active ? 2.2 : 1.8} />
                <span className="flex-1">{m.label}</span>
                {m.key === "inbox" && unread > 0 && (
                  <span aria-label={`${unread} unread`} className={cn("min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold tabular-nums", active ? "bg-paper text-ink" : "bg-ink text-paper")}>
                    {unread > 99 ? "99+" : unread}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>

      <div className="border-t border-line p-3">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-hover"
            data-testid="user-menu"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink text-xs font-semibold text-paper">
              {initials(me?.user.name)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{me?.user.name}</span>
              <span className="block truncate text-xs text-muted">{me?.user.email}</span>
            </span>
            <ChevronsUpDown size={14} className="text-muted" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content side="top" align="start" sideOffset={6} className="q-in z-50 min-w-56 rounded-md border border-line bg-paper p-1 shadow-pop">
              <DropdownMenu.Item asChild>
                <Link to="/account" className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-hover">
                  <Settings size={15} /> Account settings
                </Link>
              </DropdownMenu.Item>
              <DropdownMenu.Item asChild>
                <Link to="/design-system" className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-hover">
                  <Palette size={15} /> Design system
                </Link>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-line" />
              <DropdownMenu.Item
                onSelect={signOut}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-hover"
              >
                <LogOut size={15} /> Sign out
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </nav>
  );

  return (
    <div className="min-h-dvh lg:pl-60">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 hidden w-60 border-r border-line bg-paper lg:block">{sidebar}</aside>

      {/* Mobile sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setMobileOpen(false)} />
          <aside className="q-in absolute inset-y-0 left-0 w-64 border-r border-line bg-paper">{sidebar}</aside>
        </div>
      )}

      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-paper/90 px-4 backdrop-blur lg:hidden">
        <button type="button" className="rounded-md p-1.5 hover:bg-hover" aria-label="Open menu" onClick={() => setMobileOpen(true)}>
          <Menu size={20} />
        </button>
        <Logo />
        <NotificationsBell className="ml-auto" />
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-10">
        <Outlet />
      </main>
    </div>
  );
}

function initials(name?: string) {
  if (!name) return "";
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase();
}
