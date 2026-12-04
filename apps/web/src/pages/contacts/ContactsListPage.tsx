import { useEffect, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Download, Filter, ListPlus, Plus, Search, Users, X } from "lucide-react";
import {
  CONSENT_METHOD_LABELS,
  CONSENT_STATUS_LABELS,
  CONTACT_SORTS,
  CUSTOM_FILTER_OPS,
  OPT_IN_METHODS,
  PAGE_SIZE,
  contactDisplayName,
  formatPhone,
  type BulkActionInput,
  type ContactFilter,
  type ContactSort,
  type Selection,
} from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,

  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Menu,
  PageHeader,
  Pagination,
  Popover,
  Select,
  Table,
  Td,
  Textarea,
  Th,
  THead,
  Tr,
  useToast,
} from "../../ui";
import { ConsentBadge, ContactFormDialog, TagChips, TagPicker, useFields, useLists, usePipelines, useTags } from "./components";

const OP_LABELS: Record<(typeof CUSTOM_FILTER_OPS)[number], string> = {
  equals: "is",
  contains: "contains",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  greater_than: "is more than / after",
  less_than: "is less than / before",
};

function countFilters(f: ContactFilter) {
  return Object.entries(f).filter(([k, v]) => k !== "search" && k !== "deleted" && v !== undefined && !(Array.isArray(v) && v.length === 0)).length;
}

export function ContactsListPage() {
  const params = useSearch({ from: "/app/contacts/" });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();

  const [searchText, setSearchText] = useState("");
  const [filter, setFilter] = useState<ContactFilter>(() => ({
    listId: params.listId,
    tagIds: params.tagId ? [params.tagId] : undefined,
    deleted: params.deleted || undefined,
  }));
  const [sort, setSort] = useState<ContactSort>("last_activity");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setFilter((f) => ({ ...f, listId: params.listId, tagIds: params.tagId ? [params.tagId] : f.tagIds, deleted: params.deleted || undefined }));
  }, [params.listId, params.tagId, params.deleted]);

  useEffect(() => {
    const t = setTimeout(() => setFilter((f) => ({ ...f, search: searchText.trim() || undefined })), 250);
    return () => clearTimeout(t);
  }, [searchText]);

  useEffect(() => {
    setPage(1);
    setSelected(new Set());
    setAllMatching(false);
  }, [filter, sort]);

  const query = useQuery({
    queryKey: [...qk.contacts, "search", filter, sort, page],
    queryFn: () => crm.search({ filter, sort, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  const { data: lists = [] } = useLists();
  const activeList = lists.find((l) => l.id === filter.listId);

  const rows = query.data?.contacts ?? [];
  const total = query.data?.total ?? 0;
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const selection: Selection | null = allMatching ? { filter } : selected.size ? { ids: [...selected] } : null;
  const selectedCount = allMatching ? total : selected.size;

  function toggleAll() {
    setAllMatching(false);
    setSelected((s) => {
      const next = new Set(s);
      if (allOnPage) rows.forEach((r) => next.delete(r.id));
      else rows.forEach((r) => next.add(r.id));
      return next;
    });
  }

  async function refreshAll() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: qk.contacts }),
      qc.invalidateQueries({ queryKey: qk.tags }),
      qc.invalidateQueries({ queryKey: qk.lists }),
      qc.invalidateQueries({ queryKey: qk.pipelines }),
    ]);
  }

  return (
    <>
      <PageHeader
        title={filter.deleted ? "Recently deleted" : activeList ? activeList.name : "Contacts"}
        description={
          filter.deleted
            ? "Deleted contacts can be restored. They are removed for good after 30 days (from Stage 3)."
            : activeList
              ? activeList.kind === "smart"
                ? "Smart list: contacts join and leave automatically as they match its filter."
                : "List: contacts you added by hand or by import."
              : "Everyone in your CRM."
        }
        actions={
          <>
            <Button
              variant="secondary"
              onClick={async () => {
                try {
                  const n = await crm.exportCsv(filter);
                  toast.success(`Exported ${n.toLocaleString()} contact${n === 1 ? "" : "s"}.`);
                } catch (err) {
                  toast.error(err);
                }
              }}
            >
              <Download size={15} /> Export
            </Button>
            {!filter.deleted && (
              <Button onClick={() => setCreating(true)}>
                <Plus size={15} /> New contact
              </Button>
            )}
          </>
        }
      />

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <div className="relative min-w-56 flex-1">
            <Search size={15} className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
            <Input aria-label="Search contacts" placeholder="Search name, business, phone or email" className="pl-9" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
          </div>
          <FilterPopover filter={filter} onChange={setFilter} />
          <Select aria-label="Sort" className="w-auto" value={sort} onChange={(e) => setSort(e.target.value as ContactSort)}>
            {Object.entries(CONTACT_SORTS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
          <SaveSmartListButton filter={filter} disabled={countFilters(filter) === 0 && !filter.search} />
        </div>

        <ActiveFilters filter={filter} onChange={setFilter} onClearList={() => navigate({ to: "/contacts", search: {} })} />

        {selectedCount > 0 && selection && (
          <BulkBar
            count={selectedCount}
            selection={selection}
            deletedView={!!filter.deleted}
            listId={activeList?.kind === "static" ? activeList.id : undefined}
            canSelectAll={!allMatching && allOnPage && total > rows.length}
            total={total}
            onSelectAll={() => setAllMatching(true)}
            onClear={() => {
              setSelected(new Set());
              setAllMatching(false);
            }}
            onDone={async (msg) => {
              setSelected(new Set());
              setAllMatching(false);
              await refreshAll();
              toast.success(msg);
            }}
          />
        )}

        {query.isPending ? (
          <LoadingState label="Loading contacts…" />
        ) : query.isError ? (
          <ErrorState message={query.error.message} onRetry={() => query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Users size={20} />}
            title={filter.deleted ? "Nothing in Recently deleted" : countFilters(filter) || filter.search ? "No contacts match" : "No contacts yet"}
            description={filter.deleted ? undefined : countFilters(filter) || filter.search ? "Try a different search or remove a filter." : "Add your first contact, or import a spreadsheet."}
            action={
              !filter.deleted && !countFilters(filter) && !filter.search ? (
                <div className="flex gap-2">
                  <Button onClick={() => setCreating(true)}>
                    <Plus size={15} /> New contact
                  </Button>
                  <Link to="/contacts/import" className="inline-flex h-9 items-center rounded-md border border-line-strong px-4 text-sm font-medium hover:bg-hover">
                    Import CSV
                  </Link>
                </div>
              ) : undefined
            }
          />
        ) : (
          <>
            <Table>
              <THead>
                <tr>
                  <Th className="w-10 pr-0">
                    <input type="checkbox" aria-label="Select all on this page" className="size-4 accent-ink" checked={allOnPage} onChange={toggleAll} />
                  </Th>
                  <Th>Name</Th>
                  <Th>Phone</Th>
                  <Th className="hidden md:table-cell">Email</Th>
                  <Th className="hidden lg:table-cell">Tags</Th>
                  <Th>Consent</Th>
                  <Th className="hidden xl:table-cell">Last activity</Th>
                </tr>
              </THead>
              <tbody className={query.isFetching ? "opacity-60" : undefined}>
                {rows.map((c) => (
                  <Tr key={c.id}>
                    <Td className="w-10 pr-0">
                      <input
                        type="checkbox"
                        aria-label={`Select ${contactDisplayName(c)}`}
                        className="size-4 accent-ink"
                        checked={allMatching || selected.has(c.id)}
                        onChange={() => {
                          setAllMatching(false);
                          setSelected((s) => {
                            const next = new Set(s);
                            if (next.has(c.id)) next.delete(c.id);
                            else next.add(c.id);
                            return next;
                          });
                        }}
                      />
                    </Td>
                    <Td>
                      <Link to="/contacts/$contactId" params={{ contactId: c.id }} className="font-medium hover:underline">
                        {contactDisplayName(c)}
                      </Link>
                      {c.businessName && (c.firstName || c.lastName) && <div className="text-xs text-muted">{c.businessName}</div>}
                    </Td>
                    <Td className="whitespace-nowrap">{formatPhone(c.phone) || <span className="text-subtle">—</span>}</Td>
                    <Td className="hidden max-w-56 truncate md:table-cell">{c.email ?? <span className="text-subtle">—</span>}</Td>
                    <Td className="hidden lg:table-cell">
                      <TagChips tags={c.tags} max={3} />
                    </Td>
                    <Td>
                      <ConsentBadge status={c.consentStatus} />
                    </Td>
                    <Td className="hidden whitespace-nowrap text-muted xl:table-cell">{new Date(c.lastActivityAt).toLocaleDateString()}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            <div className="border-t border-line">
              <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />
            </div>
          </>
        )}
      </Card>

      {!filter.deleted && (
        <p className="mt-4 text-sm text-muted">
          <Link to="/contacts" search={{ deleted: true }} className="underline underline-offset-4 hover:text-ink">
            Recently deleted
          </Link>
        </p>
      )}

      <ContactFormDialog
        open={creating}
        onOpenChange={setCreating}
        onSaved={async (c) => {
          await refreshAll();
          toast.success(`${contactDisplayName(c)} added.`);
          await navigate({ to: "/contacts/$contactId", params: { contactId: c.id } });
        }}
      />
    </>
  );
}

/* ------------------------------ Filters ------------------------------ */

function FilterPopover({ filter, onChange }: { filter: ContactFilter; onChange: (f: ContactFilter) => void }) {
  const { data: tags = [] } = useTags();
  const { data: lists = [] } = useLists();
  const { data: defs = [] } = useFields();
  const { data: pipelines = [] } = usePipelines();
  const { data: sources = [] } = useQuery({ queryKey: ["sources"], queryFn: crm.sources });
  const n = countFilters(filter);
  const set = (patch: Partial<ContactFilter>) => onChange({ ...filter, ...patch });
  const bool = (v: string) => (v === "" ? undefined : v === "yes");
  const custom = filter.customFields ?? [];
  const stages = pipelines.flatMap((p) => p.stages.map((s) => ({ ...s, label: `${p.name}: ${s.name}` })));

  return (
    <Popover
      align="end"
      className="w-[min(26rem,calc(100vw-2rem))]"
      trigger={
        <Button variant="secondary">
          <Filter size={15} /> Filters {n > 0 && <Badge tone="solid">{n}</Badge>}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <p className="font-semibold">Filters</p>
          {n > 0 && (
            <button type="button" className="text-xs text-muted underline" onClick={() => onChange({ search: filter.search, deleted: filter.deleted })}>
              Clear all
            </button>
          )}
        </div>
        <Field label="Has all of these tags">
          {() => (
            <div className="flex flex-wrap items-center gap-1.5">
              <TagChips tags={tags.filter((t) => filter.tagIds?.includes(t.id))} onRemove={(id) => set({ tagIds: filter.tagIds?.filter((x) => x !== id) })} />
              <TagPicker allowCreate={false} value={filter.tagIds ?? []} onChange={(ids) => set({ tagIds: ids })} trigger={<Button variant="ghost" size="sm"><Plus size={13} /> Tag</Button>} />
            </div>
          )}
        </Field>
        <Field label="Doesn't have these tags">
          {() => (
            <div className="flex flex-wrap items-center gap-1.5">
              <TagChips tags={tags.filter((t) => filter.excludeTagIds?.includes(t.id))} onRemove={(id) => set({ excludeTagIds: filter.excludeTagIds?.filter((x) => x !== id) })} />
              <TagPicker allowCreate={false} value={filter.excludeTagIds ?? []} onChange={(ids) => set({ excludeTagIds: ids })} trigger={<Button variant="ghost" size="sm"><Plus size={13} /> Tag</Button>} />
            </div>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="List">
            {(p) => (
              <Select {...p} value={filter.listId ?? ""} onChange={(e) => set({ listId: e.target.value || undefined })}>
                <option value="">Any</option>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Consent">
            {(p) => (
              <Select {...p} value={filter.consentStatus ?? ""} onChange={(e) => set({ consentStatus: (e.target.value || undefined) as ContactFilter["consentStatus"] })}>
                <option value="">Any</option>
                {Object.entries(CONSENT_STATUS_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Has phone">
            {(p) => (
              <Select {...p} value={filter.hasPhone === undefined ? "" : filter.hasPhone ? "yes" : "no"} onChange={(e) => set({ hasPhone: bool(e.target.value) })}>
                <option value="">Any</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </Select>
            )}
          </Field>
          <Field label="Has email">
            {(p) => (
              <Select {...p} value={filter.hasEmail === undefined ? "" : filter.hasEmail ? "yes" : "no"} onChange={(e) => set({ hasEmail: bool(e.target.value) })}>
                <option value="">Any</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </Select>
            )}
          </Field>
          <Field label="Assigned">
            {(p) => (
              <Select {...p} value={filter.assignedToMe === undefined ? "" : filter.assignedToMe ? "yes" : "no"} onChange={(e) => set({ assignedToMe: bool(e.target.value) })}>
                <option value="">Anyone or no one</option>
                <option value="yes">To me</option>
                <option value="no">Unassigned</option>
              </Select>
            )}
          </Field>
          <Field label="Source">
            {(p) => (
              <Select {...p} value={filter.source ?? ""} onChange={(e) => set({ source: e.target.value || undefined })}>
                <option value="">Any</option>
                {sources.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="col-span-2">
            <Field label="Pipeline stage">
              {(p) => (
                <Select {...p} value={filter.stageId ?? ""} onChange={(e) => set({ stageId: e.target.value || undefined })}>
                  <option value="">Any</option>
                  {stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Added from">{(p) => <Input {...p} type="date" value={filter.createdFrom ?? ""} onChange={(e) => set({ createdFrom: e.target.value || undefined })} />}</Field>
          <Field label="Added to">{(p) => <Input {...p} type="date" value={filter.createdTo ?? ""} onChange={(e) => set({ createdTo: e.target.value || undefined })} />}</Field>
        </div>
        {defs.length > 0 && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">Custom fields</p>
            {custom.map((c, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <Select aria-label="Field" value={c.fieldId} onChange={(e) => set({ customFields: custom.map((x, j) => (j === i ? { ...x, fieldId: e.target.value } : x)) })}>
                  {defs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </Select>
                <Select aria-label="Condition" value={c.op} onChange={(e) => set({ customFields: custom.map((x, j) => (j === i ? { ...x, op: e.target.value as typeof c.op } : x)) })}>
                  {CUSTOM_FILTER_OPS.map((op) => (
                    <option key={op} value={op}>
                      {OP_LABELS[op]}
                    </option>
                  ))}
                </Select>
                {c.op !== "is_empty" && c.op !== "is_not_empty" && (
                  <Input aria-label="Value" value={c.value ?? ""} onChange={(e) => set({ customFields: custom.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                )}
                <button type="button" aria-label="Remove condition" className="text-muted hover:text-ink" onClick={() => set({ customFields: custom.filter((_, j) => j !== i) })}>
                  <X size={14} />
                </button>
              </div>
            ))}
            <div>
              <Button variant="ghost" size="sm" onClick={() => set({ customFields: [...custom, { fieldId: defs[0]!.id, op: "equals", value: "" }] })}>
                <Plus size={13} /> Add condition
              </Button>
            </div>
          </div>
        )}
      </div>
    </Popover>
  );
}

function ActiveFilters({ filter, onChange, onClearList }: { filter: ContactFilter; onChange: (f: ContactFilter) => void; onClearList: () => void }) {
  const { data: tags = [] } = useTags();
  const { data: lists = [] } = useLists();
  const { data: pipelines = [] } = usePipelines();
  const chips: { label: string; clear: () => void }[] = [];
  const name = (id: string) => tags.find((t) => t.id === id)?.name ?? "tag";
  for (const id of filter.tagIds ?? []) chips.push({ label: `Tag: ${name(id)}`, clear: () => onChange({ ...filter, tagIds: filter.tagIds?.filter((x) => x !== id) }) });
  for (const id of filter.excludeTagIds ?? []) chips.push({ label: `Not tagged: ${name(id)}`, clear: () => onChange({ ...filter, excludeTagIds: filter.excludeTagIds?.filter((x) => x !== id) }) });
  if (filter.listId) chips.push({ label: `List: ${lists.find((l) => l.id === filter.listId)?.name ?? "…"}`, clear: () => { onChange({ ...filter, listId: undefined }); onClearList(); } });
  if (filter.consentStatus) chips.push({ label: CONSENT_STATUS_LABELS[filter.consentStatus], clear: () => onChange({ ...filter, consentStatus: undefined }) });
  if (filter.hasPhone !== undefined) chips.push({ label: filter.hasPhone ? "Has phone" : "No phone", clear: () => onChange({ ...filter, hasPhone: undefined }) });
  if (filter.hasEmail !== undefined) chips.push({ label: filter.hasEmail ? "Has email" : "No email", clear: () => onChange({ ...filter, hasEmail: undefined }) });
  if (filter.assignedToMe !== undefined) chips.push({ label: filter.assignedToMe ? "Assigned to me" : "Unassigned", clear: () => onChange({ ...filter, assignedToMe: undefined }) });
  if (filter.source) chips.push({ label: `Source: ${filter.source}`, clear: () => onChange({ ...filter, source: undefined }) });
  if (filter.stageId) {
    const st = pipelines.flatMap((p) => p.stages.map((s) => ({ ...s, p: p.name }))).find((s) => s.id === filter.stageId);
    chips.push({ label: `Stage: ${st ? `${st.p}: ${st.name}` : "…"}`, clear: () => onChange({ ...filter, stageId: undefined }) });
  }
  if (filter.createdFrom || filter.createdTo) chips.push({ label: `Added ${filter.createdFrom ?? "…"} to ${filter.createdTo ?? "…"}`, clear: () => onChange({ ...filter, createdFrom: undefined, createdTo: undefined }) });
  if (filter.customFields?.length) chips.push({ label: `${filter.customFields.length} custom field condition${filter.customFields.length > 1 ? "s" : ""}`, clear: () => onChange({ ...filter, customFields: undefined }) });
  if (!chips.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 border-b border-line px-4 py-2.5">
      {chips.map((c) => (
        <span key={c.label} className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas py-0.5 pr-1 pl-2.5 text-xs">
          {c.label}
          <button type="button" aria-label={`Remove filter ${c.label}`} onClick={c.clear} className="rounded-full p-0.5 text-muted hover:bg-hover hover:text-ink">
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}

function SaveSmartListButton({ filter, disabled }: { filter: ContactFilter; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { data: lists = [] } = useLists();
  const basedOnSmart = lists.find((l) => l.id === filter.listId)?.kind === "smart";
  return (
    <>
      <Button variant="ghost" disabled={disabled || basedOnSmart || !!filter.deleted} onClick={() => setOpen(true)} title="Save these filters as a smart list">
        <ListPlus size={15} /> <span className="hidden sm:inline">Save as smart list</span>
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Save as a smart list"
        description="A smart list keeps these filters. Contacts join and leave it automatically as they start or stop matching."
        confirmLabel="Save smart list"
        onConfirm={async () => {
          const { deleted: _d, ...rest } = filter;
          const res = await crm.createList({ name, kind: "smart", filter: rest });
          await qc.invalidateQueries({ queryKey: qk.lists });
          toast.success(`Smart list “${name}” saved.`);
          setName("");
          await navigate({ to: "/contacts", search: { listId: res.id } });
        }}
      >
        <Field label="List name">{(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      </ConfirmDialog>
    </>
  );
}

/* ------------------------------ Bulk actions ------------------------------ */

type BulkKind = "add_tags" | "remove_tags" | "add_to_list" | "set_stage" | "set_field" | "record_consent" | "delete";

function BulkBar({
  count,
  selection,
  deletedView,
  listId,
  canSelectAll,
  total,
  onSelectAll,
  onClear,
  onDone,
}: {
  count: number;
  selection: Selection;
  deletedView: boolean;
  listId?: string;
  canSelectAll: boolean;
  total: number;
  onSelectAll: () => void;
  onClear: () => void;
  onDone: (message: string) => Promise<void>;
}) {
  const [dialog, setDialog] = useState<BulkKind | null>(null);
  const toast = useToast();
  const people = `${count.toLocaleString()} contact${count === 1 ? "" : "s"}`;

  async function run(action: BulkActionInput["action"], message: (n: number) => string) {
    const res = await crm.bulk({ selection, action });
    await onDone(message(res.affected) + (res.skipped ? ` ${res.skipped} skipped because their phone number is now used by another contact.` : ""));
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-hover/60 px-4 py-2.5" data-testid="bulk-bar">
      <span className="text-sm font-medium">{people} selected</span>
      {canSelectAll && (
        <button type="button" className="text-sm underline underline-offset-4" onClick={onSelectAll}>
          Select all {total.toLocaleString()} matching
        </button>
      )}
      <button type="button" className="text-sm text-muted underline underline-offset-4" onClick={onClear}>
        Clear
      </button>
      <div className="ml-auto flex flex-wrap gap-2">
        {deletedView ? (
          <Button size="sm" onClick={() => run({ type: "restore" }, (n) => `${n} restored.`).catch(toast.error)}>
            Restore
          </Button>
        ) : (
          <>
            <Button size="sm" variant="secondary" onClick={() => setDialog("add_tags")}>
              Add tags
            </Button>
            <Menu
              trigger={
                <Button size="sm" variant="secondary">
                  More <ChevronDown size={13} />
                </Button>
              }
              items={[
                { label: "Remove tags", onSelect: () => setDialog("remove_tags") },
                { label: "Add to list", onSelect: () => setDialog("add_to_list") },
                ...(listId ? [{ label: "Remove from this list", onSelect: () => run({ type: "remove_from_list", listId }, (n) => `${n} removed from the list.`).catch(toast.error) }] : []),
                { label: "Move to pipeline stage", onSelect: () => setDialog("set_stage") },
                { label: "Assign to me", onSelect: () => run({ type: "assign", toMe: true }, (n) => `${n} assigned to you.`).catch(toast.error) },
                { label: "Unassign", onSelect: () => run({ type: "assign", toMe: false }, (n) => `${n} unassigned.`).catch(toast.error) },
                { label: "Change a field", onSelect: () => setDialog("set_field") },
                { label: "Record consent", onSelect: () => setDialog("record_consent") },
                "separator",
                { label: "Delete", danger: true, onSelect: () => setDialog("delete") },
              ]}
            />
          </>
        )}
      </div>

      <BulkTagsDialog
        open={dialog === "add_tags" || dialog === "remove_tags"}
        remove={dialog === "remove_tags"}
        people={people}
        onClose={() => setDialog(null)}
        onApply={(tagIds) =>
          run({ type: dialog === "remove_tags" ? "remove_tags" : "add_tags", tagIds }, (n) => `Tags ${dialog === "remove_tags" ? "removed from" : "added to"} ${n} contact${n === 1 ? "" : "s"}.`)
        }
      />
      <BulkListDialog open={dialog === "add_to_list"} people={people} onClose={() => setDialog(null)} onApply={(listId) => run({ type: "add_to_list", listId }, (n) => `${n} added to the list.`)} />
      <BulkStageDialog open={dialog === "set_stage"} people={people} onClose={() => setDialog(null)} onApply={(pipelineId, stageId) => run({ type: "set_stage", pipelineId, stageId }, (n) => `${n} moved.`)} />
      <BulkFieldDialog open={dialog === "set_field"} people={people} onClose={() => setDialog(null)} onApply={(action) => run(action, (n) => `${n} updated.`)} />
      <BulkConsentDialog open={dialog === "record_consent"} people={people} onClose={() => setDialog(null)} onApply={(action) => run(action, (n) => `Consent recorded for ${n}.`)} />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(o) => !o && setDialog(null)}
        danger
        title={`Delete ${people}?`}
        description="They move to Recently deleted, where you can restore them."
        confirmLabel="Delete"
        onConfirm={() => run({ type: "delete" }, (n) => `${n} moved to Recently deleted.`)}
      />
    </div>
  );
}

function ApplyDialog({ open, onClose, title, description, children, onApply, disabled, label = "Apply" }: { open: boolean; onClose: () => void; title: string; description?: string; children: React.ReactNode; onApply: () => Promise<unknown>; disabled?: boolean; label?: string }) {
  return (
    <ConfirmDialog open={open} onOpenChange={(o) => !o && onClose()} title={title} description={description} confirmLabel={label} onConfirm={async () => { if (disabled) throw new Error("Choose an option first."); await onApply(); }}>
      {children}
    </ConfirmDialog>
  );
}

function BulkTagsDialog({ open, remove, people, onClose, onApply }: { open: boolean; remove: boolean; people: string; onClose: () => void; onApply: (ids: string[]) => Promise<unknown> }) {
  const [ids, setIds] = useState<string[]>([]);
  const { data: tags = [] } = useTags();
  useEffect(() => setIds([]), [open]);
  return (
    <ApplyDialog open={open} onClose={onClose} title={remove ? `Remove tags from ${people}` : `Add tags to ${people}`} disabled={!ids.length} onApply={() => onApply(ids)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <TagChips tags={tags.filter((t) => ids.includes(t.id))} onRemove={(id) => setIds(ids.filter((x) => x !== id))} />
        <TagPicker allowCreate={!remove} value={ids} onChange={setIds} trigger={<Button variant="secondary" size="sm"><Plus size={13} /> Choose tags</Button>} />
      </div>
    </ApplyDialog>
  );
}

function BulkListDialog({ open, people, onClose, onApply }: { open: boolean; people: string; onClose: () => void; onApply: (id: string) => Promise<unknown> }) {
  const { data: lists = [] } = useLists();
  const statics = lists.filter((l) => l.kind === "static");
  const [id, setId] = useState("");
  useEffect(() => setId(""), [open]);
  return (
    <ApplyDialog open={open} onClose={onClose} title={`Add ${people} to a list`} description="Smart lists fill themselves, so only regular lists are shown." disabled={!id} onApply={() => onApply(id)}>
      {statics.length === 0 ? (
        <Alert tone="info">You don't have a regular list yet. Create one under Lists & tags.</Alert>
      ) : (
        <Field label="List">
          {(p) => (
            <Select {...p} value={id} onChange={(e) => setId(e.target.value)}>
              <option value="">Choose a list</option>
              {statics.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </ApplyDialog>
  );
}

function BulkStageDialog({ open, people, onClose, onApply }: { open: boolean; people: string; onClose: () => void; onApply: (pipelineId: string, stageId: string) => Promise<unknown> }) {
  const { data: pipelines = [] } = usePipelines();
  const [value, setValue] = useState("");
  useEffect(() => setValue(""), [open]);
  const [pipelineId, stageId] = value.split("|");
  return (
    <ApplyDialog open={open} onClose={onClose} title={`Move ${people} to a pipeline stage`} disabled={!stageId} onApply={() => onApply(pipelineId!, stageId!)}>
      {pipelines.length === 0 ? (
        <Alert tone="info">Create a pipeline first under Pipelines.</Alert>
      ) : (
        <Field label="Stage">
          {(p) => (
            <Select {...p} value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">Choose a stage</option>
              {pipelines.map((pl) => (
                <optgroup key={pl.id} label={pl.name}>
                  {pl.stages.map((s) => (
                    <option key={s.id} value={`${pl.id}|${s.id}`}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          )}
        </Field>
      )}
    </ApplyDialog>
  );
}

function BulkFieldDialog({ open, people, onClose, onApply }: { open: boolean; people: string; onClose: () => void; onApply: (a: BulkActionInput["action"]) => Promise<unknown> }) {
  const { data: defs = [] } = useFields();
  const [field, setField] = useState("source");
  const [value, setValue] = useState("");
  useEffect(() => {
    setField("source");
    setValue("");
  }, [open]);
  const def = defs.find((d) => `custom:${d.id}` === field);
  return (
    <ApplyDialog
      open={open}
      onClose={onClose}
      title={`Change a field for ${people}`}
      description="Leave the value empty to clear the field."
      onApply={() =>
        onApply(
          def
            ? { type: "set_custom_field", fieldId: def.id, value: def.type === "checkbox" ? value === "yes" : value || null }
            : { type: "set_field", field: field as "source" | "city" | "state" | "timeZone", value },
        )
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Field">
          {(p) => (
            <Select {...p} value={field} onChange={(e) => { setField(e.target.value); setValue(""); }}>
              <option value="source">Source</option>
              <option value="city">City</option>
              <option value="state">State</option>
              {defs.map((d) => (
                <option key={d.id} value={`custom:${d.id}`}>
                  {d.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="New value">
          {(p) =>
            def?.type === "dropdown" ? (
              <Select {...p} value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="">— (clear)</option>
                {def.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </Select>
            ) : def?.type === "checkbox" ? (
              <Select {...p} value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </Select>
            ) : (
              <Input {...p} type={def?.type === "date" ? "date" : "text"} value={value} onChange={(e) => setValue(e.target.value)} />
            )
          }
        </Field>
      </div>
    </ApplyDialog>
  );
}

function BulkConsentDialog({ open, people, onClose, onApply }: { open: boolean; people: string; onClose: () => void; onApply: (a: BulkActionInput["action"]) => Promise<unknown> }) {
  const [method, setMethod] = useState<(typeof OPT_IN_METHODS)[number]>("written");
  const [evidence, setEvidence] = useState("");
  const [wording, setWording] = useState("");
  const [sure, setSure] = useState(false);
  useEffect(() => {
    setEvidence("");
    setWording("");
    setSure(false);
  }, [open]);
  return (
    <ApplyDialog
      open={open}
      onClose={onClose}
      title={`Record consent for ${people}`}
      label="Record consent"
      disabled={!sure}
      onApply={() => onApply({ type: "record_consent", method, evidence, wording: wording || undefined })}
    >
      <div className="flex flex-col gap-3">
        <Alert tone="warning" title="Only if you can prove it">
          Campaigns will text these contacts. Record consent only if each one agreed to receive texts from you. Carriers can block your number and fines can apply otherwise.
        </Alert>
        <Field label="How they agreed">
          {(p) => (
            <Select {...p} value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
              {OPT_IN_METHODS.map((m) => (
                <option key={m} value={m}>
                  {CONSENT_METHOD_LABELS[m]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Where the proof is" hint="For example: signed forms in Google Drive, folder “Consent 2026”.">
          {(p) => <Textarea {...p} rows={2} value={evidence} onChange={(e) => setEvidence(e.target.value)} />}
        </Field>
        <Field label="What they agreed to (optional)">{(p) => <Textarea {...p} rows={2} value={wording} onChange={(e) => setWording(e.target.value)} />}</Field>
        <Checkbox label="I confirm each of these contacts gave consent" checked={sure} onChange={(e) => setSure(e.target.checked)} />
      </div>
    </ApplyDialog>
  );
}

