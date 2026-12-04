import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ListPlus, MoreHorizontal, Plus, Tag } from "lucide-react";
import type { ListSummary, TagSummary } from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import { formatDate } from "../../lib/format";
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, Input, LoadingState, Menu, PageHeader, useToast } from "../../ui";
import { useLists, useTags } from "./components";

export function ListsPage() {
  const lists = useLists();
  const tags = useTags();
  const [creatingList, setCreatingList] = useState(false);
  const [creatingTag, setCreatingTag] = useState(false);
  const [renaming, setRenaming] = useState<{ kind: "list" | "tag"; id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<{ kind: "list" | "tag"; id: string; name: string; count: number } | null>(null);
  const qc = useQueryClient();
  const toast = useToast();

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: qk.lists }), qc.invalidateQueries({ queryKey: qk.tags }), qc.invalidateQueries({ queryKey: qk.contacts })]);
  }

  return (
    <>
      <PageHeader title="Lists and tags" description="Group contacts for campaigns. Lists are hand-picked or smart; tags are quick labels." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Lists"
            description="Smart lists update themselves. Make one from the Contacts screen with filters, then “Save as smart list”."
            action={
              <Button size="sm" onClick={() => setCreatingList(true)}>
                <Plus size={14} /> New list
              </Button>
            }
          />
          {lists.isPending ? (
            <LoadingState />
          ) : lists.isError ? (
            <ErrorState message={lists.error.message} onRetry={() => lists.refetch()} />
          ) : !lists.data.length ? (
            <EmptyState icon={<ListPlus size={20} />} title="No lists yet" description="Create a list, then add contacts to it from the Contacts screen or during an import." />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {lists.data.map((l) => (
                <ListRow key={l.id} list={l} onRename={() => setRenaming({ kind: "list", id: l.id, name: l.name })} onDelete={() => setDeleting({ kind: "list", id: l.id, name: l.name, count: l.contactCount })} />
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Tags"
            action={
              <Button size="sm" onClick={() => setCreatingTag(true)}>
                <Plus size={14} /> New tag
              </Button>
            }
          />
          {tags.isPending ? (
            <LoadingState />
          ) : tags.isError ? (
            <ErrorState message={tags.error.message} onRetry={() => tags.refetch()} />
          ) : !tags.data.length ? (
            <EmptyState icon={<Tag size={20} />} title="No tags yet" description="Tags like “Roofers” or “Hot lead” help you filter and target contacts." />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {tags.data.map((t) => (
                <TagRow key={t.id} tag={t} onRename={() => setRenaming({ kind: "tag", id: t.id, name: t.name })} onDelete={() => setDeleting({ kind: "tag", id: t.id, name: t.name, count: t.contactCount })} />
              ))}
            </ul>
          )}
        </Card>
      </div>

      <NameDialog
        open={creatingList}
        onOpenChange={setCreatingList}
        title="New list"
        label="List name"
        submitLabel="Create list"
        onSubmit={async (name) => {
          await crm.createList({ name, kind: "static" });
          await refresh();
          toast.success("List created.");
        }}
      />
      <NameDialog
        open={creatingTag}
        onOpenChange={setCreatingTag}
        title="New tag"
        label="Tag name"
        submitLabel="Create tag"
        onSubmit={async (name) => {
          await crm.createTag(name);
          await refresh();
          toast.success("Tag created.");
        }}
      />
      <NameDialog
        open={!!renaming}
        onOpenChange={(o) => !o && setRenaming(null)}
        title={renaming?.kind === "list" ? "Rename list" : "Rename tag"}
        label="Name"
        initial={renaming?.name}
        submitLabel="Save"
        onSubmit={async (name) => {
          if (!renaming) return;
          if (renaming.kind === "list") await crm.updateList(renaming.id, { name });
          else await crm.renameTag(renaming.id, name);
          await refresh();
          toast.success("Renamed.");
        }}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete “${deleting?.name}”?`}
        description={
          deleting?.kind === "tag"
            ? `The tag is removed from ${deleting.count.toLocaleString()} contact${deleting.count === 1 ? "" : "s"}. The contacts are kept.`
            : "The list is deleted. The contacts in it are kept."
        }
        confirmLabel="Delete"
        danger
        onConfirm={async () => {
          if (!deleting) return;
          if (deleting.kind === "list") await crm.deleteList(deleting.id);
          else await crm.deleteTag(deleting.id);
          await refresh();
          toast.success("Deleted.");
        }}
      />
    </>
  );
}

function ListRow({ list, onRename, onDelete }: { list: ListSummary; onRename: () => void; onDelete: () => void }) {
  return (
    <li className="flex items-center gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        <Link to="/contacts" search={{ listId: list.id }} className="flex items-center gap-2 text-sm font-medium hover:underline">
          <span className="truncate">{list.name}</span>
          {list.kind === "smart" && <Badge>Smart</Badge>}
        </Link>
        <p className="text-xs text-muted">
          {list.contactCount.toLocaleString()} contact{list.contactCount === 1 ? "" : "s"} · created {formatDate(list.createdAt)}
        </p>
      </div>
      <RowMenu name={list.name} onRename={onRename} onDelete={onDelete} />
    </li>
  );
}

function TagRow({ tag, onRename, onDelete }: { tag: TagSummary; onRename: () => void; onDelete: () => void }) {
  return (
    <li className="flex items-center gap-3 px-5 py-3">
      <Link to="/contacts" search={{ tagId: tag.id }} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">
        {tag.name}
      </Link>
      <span className="text-xs text-muted tabular-nums">{tag.contactCount.toLocaleString()}</span>
      <RowMenu name={tag.name} onRename={onRename} onDelete={onDelete} />
    </li>
  );
}

function RowMenu({ name, onRename, onDelete }: { name: string; onRename: () => void; onDelete: () => void }) {
  return (
    <Menu
      trigger={
        <button type="button" aria-label={`Options for ${name}`} className="rounded p-1 text-muted hover:bg-hover hover:text-ink">
          <MoreHorizontal size={16} />
        </button>
      }
      items={[
        { label: "Rename", onSelect: onRename },
        { label: "Delete", danger: true, onSelect: onDelete },
      ]}
    />
  );
}

export function NameDialog({
  open,
  onOpenChange,
  title,
  label,
  submitLabel,
  initial = "",
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  label: string;
  submitLabel: string;
  initial?: string;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setName(initial);
      setError(null);
    }
  }, [open, initial]);
  const formId = `name-${title.replace(/\s/g, "-").toLowerCase()}`;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await onSubmit(name);
            onOpenChange(false);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label={label}>{(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      </form>
    </Dialog>
  );
}
