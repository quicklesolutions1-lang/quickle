import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyCheck } from "lucide-react";
import { STANDARD_FIELDS, contactDisplayName, formatPhone, type ContactDetail, type DuplicateGroup, type StandardField } from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import { formatDate } from "../../lib/format";
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, LoadingState, PageHeader, useToast } from "../../ui";
import { ConsentBadge, TagChips } from "./components";

const MERGE_FIELDS: StandardField[] = ["firstName", "lastName", "businessName", "phone", "email", "website", "address", "city", "state", "postalCode", "source"];

export function DuplicatesPage() {
  const query = useQuery({ queryKey: ["duplicates"], queryFn: crm.duplicates });
  return (
    <>
      <PageHeader
        title="Possible duplicates"
        description="Contacts that share an email address, or the same name and business. Nothing is merged unless you choose to."
      />
      {query.isPending ? (
        <LoadingState label="Looking for duplicates…" />
      ) : query.isError ? (
        <ErrorState message={query.error.message} onRetry={() => query.refetch()} />
      ) : !query.data.length ? (
        <Card>
          <EmptyState icon={<CopyCheck size={20} />} title="No duplicates found" description="Two contacts can never share a phone number. Contacts with the same email or name will show up here." />
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          <p className="text-sm text-muted">
            {query.data.length.toLocaleString()} group{query.data.length === 1 ? "" : "s"} to review.
          </p>
          {query.data.map((g) => (
            <GroupCard key={g.contacts.map((c) => c.id).join(",")} group={g} />
          ))}
        </div>
      )}
    </>
  );
}

function value(c: ContactDetail, f: StandardField) {
  const v = c[f] as string | null;
  if (!v) return null;
  return f === "phone" ? formatPhone(v) : v;
}

function GroupCard({ group }: { group: DuplicateGroup }) {
  const qc = useQueryClient();
  const toast = useToast();
  const cs = group.contacts;
  const [primaryId, setPrimaryId] = useState(cs[0]!.id);
  const [sources, setSources] = useState<Partial<Record<StandardField, string>>>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  // Only fields where the contacts disagree need a choice.
  const differing = MERGE_FIELDS.filter((f) => new Set(cs.map((c) => (c[f] as string | null) ?? "")).size > 1);
  const chosen = (f: StandardField) => {
    if (sources[f]) return sources[f]!;
    const primary = cs.find((c) => c.id === primaryId)!;
    if (primary[f]) return primary.id;
    return cs.find((c) => c[f])?.id ?? primary.id;
  };
  const anyOptedOut = cs.some((c) => c.consentStatus === "opted_out");

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: ["duplicates"] }), qc.invalidateQueries({ queryKey: qk.contacts }), qc.invalidateQueries({ queryKey: qk.tags })]);
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="flex items-center gap-2 text-sm">
          <Badge>{group.reason === "email" ? "Same email" : "Same name"}</Badge>
          <span className="text-muted">{group.key}</span>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await crm.dismissDuplicates(cs.map((c) => c.id));
                await refresh();
                toast.success("Marked as not duplicates.");
              } catch (err) {
                toast.error(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            Not duplicates
          </Button>
          <Button size="sm" onClick={() => setConfirming(true)}>
            Merge {cs.length}
          </Button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line">
              <th className="w-36 px-5 py-2 text-left text-xs font-medium text-muted" scope="col">
                Keep
              </th>
              {cs.map((c) => (
                <th key={c.id} scope="col" className="min-w-52 px-3 py-2 text-left align-top font-normal">
                  <label className="flex cursor-pointer items-start gap-2">
                    <input type="radio" name={`primary-${cs[0]!.id}`} className="mt-1 accent-ink" checked={primaryId === c.id} onChange={() => setPrimaryId(c.id)} />
                    <span>
                      <Link to="/contacts/$contactId" params={{ contactId: c.id }} className="font-medium hover:underline">
                        {contactDisplayName(c)}
                      </Link>
                      <span className="block text-xs text-muted">Added {formatDate(c.createdAt)}</span>
                    </span>
                  </label>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {differing.map((f) => (
              <tr key={f} className="border-b border-line">
                <th scope="row" className="px-5 py-2 text-left text-xs font-medium text-muted">
                  {STANDARD_FIELDS[f]}
                </th>
                {cs.map((c) => {
                  const v = value(c, f);
                  return (
                    <td key={c.id} className="px-3 py-2">
                      {v ? (
                        <label className="flex cursor-pointer items-center gap-2">
                          <input type="radio" name={`${cs[0]!.id}-${f}`} className="accent-ink" checked={chosen(f) === c.id} onChange={() => setSources((s) => ({ ...s, [f]: c.id }))} />
                          <span className="break-all">{v}</span>
                        </label>
                      ) : (
                        <span className="text-subtle">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr className="border-b border-line">
              <th scope="row" className="px-5 py-2 text-left text-xs font-medium text-muted">
                Consent
              </th>
              {cs.map((c) => (
                <td key={c.id} className="px-3 py-2">
                  <ConsentBadge status={c.consentStatus} />
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" className="px-5 py-2 text-left text-xs font-medium text-muted">
                Tags
              </th>
              {cs.map((c) => (
                <td key={c.id} className="px-3 py-2">
                  {c.tags.length ? <TagChips tags={c.tags} max={4} /> : <span className="text-subtle">—</span>}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Merge ${cs.length} contacts into one?`}
        description="The values you picked are kept. Tags, lists, notes, tasks, pipelines and consent history are combined. This can't be undone."
        confirmLabel="Merge contacts"
        onConfirm={async () => {
          const fieldSources: Record<string, string> = {};
          for (const f of differing) fieldSources[f] = chosen(f);
          await crm.merge(
            primaryId,
            cs.filter((c) => c.id !== primaryId).map((c) => c.id),
            fieldSources,
          );
          await refresh();
          toast.success("Contacts merged.");
        }}
      >
        {anyOptedOut && <p className="text-sm">One of these contacts opted out of texts, so the merged contact stays opted out.</p>}
      </ConfirmDialog>
    </Card>
  );
}
