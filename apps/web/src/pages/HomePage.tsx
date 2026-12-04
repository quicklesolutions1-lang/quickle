import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Circle } from "lucide-react";
import { CURRENT_STAGE, MODULES } from "@quickle/shared";
import { api } from "../lib/api";
import { meQuery } from "../lib/query";
import { Badge, Card, CardBody, CardHeader, LoadingState, PageHeader } from "../ui";

export function HomePage() {
  const { data: me } = useQuery({ ...meQuery, queryFn: api.me });
  if (!me) return <LoadingState />;

  const firstName = me.user.name.split(" ")[0];
  const steps = [
    { done: me.recoveryCodesRemaining > 0, label: "Save your recovery codes", to: "/account", tab: "security" as const },
    { done: me.user.twoFactorEnabled, label: "Turn on two-step login", to: "/account", tab: "security" as const },
    { done: !!(me.workspace.businessLegalName && me.workspace.businessWebsite && me.workspace.businessPhone), label: "Add your business details", to: "/account", tab: "business" as const },
  ];

  return (
    <>
      <PageHeader title={`Welcome, ${firstName}`} description={`${me.workspace.name} · ${me.workspace.timeZone.replace(/_/g, " ")}`} />

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[1fr_1.4fr]">
        <Card>
          <CardHeader title="Secure your account" description="A few minutes now keeps your data safe." />
          <CardBody className="flex flex-col gap-1 p-2">
            {steps.map((s) => (
              <Link
                key={s.label}
                to={s.to}
                search={{ tab: s.tab }}
                className="flex items-center gap-3 rounded-md px-3 py-2.5 hover:bg-hover"
              >
                {s.done ? <CheckCircle2 size={18} className="text-success" /> : <Circle size={18} className="text-subtle" />}
                <span className={s.done ? "text-muted line-through" : "font-medium"}>{s.label}</span>
              </Link>
            ))}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Build plan" description="Each module is finished, tested and approved by you before the next starts." />
          <ul className="divide-y divide-line">
            {[...MODULES]
              .sort((a, b) => a.stage - b.stage)
              .map((m) => (
                <li key={m.key} className="flex items-center justify-between gap-4 px-5 py-3">
                  <div className="min-w-0">
                    <p className="font-medium">{m.label}</p>
                    <p className="truncate text-xs text-muted">{m.summary}</p>
                  </div>
                  {m.stage <= CURRENT_STAGE ? <Badge tone="success">Ready</Badge> : <Badge>Stage {m.stage}</Badge>}
                </li>
              ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
