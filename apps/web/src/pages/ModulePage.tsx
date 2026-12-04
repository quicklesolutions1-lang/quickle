import { Hammer } from "lucide-react";
import { MODULES, type ModuleKey } from "@quickle/shared";
import { Badge, Card, EmptyState, PageHeader } from "../ui";

/** Placeholder for modules built in later stages. */
export function ModulePage({ moduleKey }: { moduleKey: ModuleKey }) {
  const m = MODULES.find((x) => x.key === moduleKey)!;
  return (
    <>
      <PageHeader title={m.label} description={m.summary} actions={<Badge>Stage {m.stage}</Badge>} />
      <Card>
        <EmptyState
          icon={<Hammer size={20} />}
          title={`${m.label} is built in Stage ${m.stage}`}
          description="The foundation (sign-in, security and the workspace) is in place. This module gets built, tested and shown to you for approval in its own stage."
        />
      </Card>
    </>
  );
}
