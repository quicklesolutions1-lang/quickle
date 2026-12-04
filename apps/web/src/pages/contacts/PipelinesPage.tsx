import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { ArrowDown, ArrowUp, Columns3, GripVertical, MoreHorizontal, Plus, Search, Settings2, Trash2 } from "lucide-react";
import { formatPhone, type BoardCard, type PipelineSummary } from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import { cn } from "../../lib/cn";
import { Alert, Button, Checkbox, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, Input, LoadingState, Menu, PageHeader, Select, useToast } from "../../ui";
import { ContactLookup, TagChips, usePipelines } from "./components";

const STORAGE_KEY = "quickle.pipeline";

export function PipelinesPage() {
  const { data: pipelines, isPending, isError, error, refetch } = usePipelines();
  const [pipelineId, setPipelineId] = useState<string | null>(() => localStorage.getItem(STORAGE_KEY));
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState(false);

  const pipeline = pipelines?.find((p) => p.id === pipelineId) ?? pipelines?.[0];
  useEffect(() => {
    if (pipeline) localStorage.setItem(STORAGE_KEY, pipeline.id);
  }, [pipeline]);

  if (isPending) return <LoadingState />;
  if (isError) return <ErrorState message={error.message} onRetry={() => refetch()} />;

  return (
    <>
      <PageHeader
        title="Pipelines"
        description="Track where each deal stands. Drag cards between stages."
        actions={
          <>
            {pipeline && (
              <Button variant="secondary" onClick={() => setManaging(true)}>
                <Settings2 size={15} /> Edit pipeline
              </Button>
            )}
            <Button onClick={() => setCreating(true)}>
              <Plus size={15} /> New pipeline
            </Button>
          </>
        }
      />
      {!pipeline ? (
        <EmptyState
          icon={<Columns3 size={20} />}
          title="No pipelines yet"
          description="A pipeline is a set of stages, like New lead → Contacted → Proposal → Won. Create one to start tracking deals."
          action={<Button onClick={() => setCreating(true)}>Create a pipeline</Button>}
        />
      ) : (
        <Board pipeline={pipeline} pipelines={pipelines} onPick={setPipelineId} />
      )}
      <NewPipelineDialog open={creating} onOpenChange={setCreating} onCreated={setPipelineId} />
      {pipeline && <ManagePipelineDialog open={managing} onOpenChange={setManaging} pipeline={pipeline} />}
    </>
  );
}

/** Cards prefer a card under the pointer, then a column. */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const card = hits.find((h) => String(h.id).startsWith("card:"));
  if (card) return [card];
  return hits.length ? hits : rectIntersection(args);
};

function Board({ pipeline, pipelines, onPick }: { pipeline: PipelineSummary; pipelines: PipelineSummary[]; onPick: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [mine, setMine] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText.trim()), 250);
    return () => clearTimeout(t);
  }, [searchText]);

  const key = ["board", pipeline.id, search, mine];
  const board = useQuery({ queryKey: key, queryFn: () => crm.board(pipeline.id, search, mine) });
  const [cards, setCards] = useState<BoardCard[]>([]);
  useEffect(() => {
    if (board.data) setCards(board.data.cards);
  }, [board.data]);
  const [dragging, setDragging] = useState<BoardCard | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }));
  const filtered = !!search || mine;

  const byStage = useMemo(() => {
    const m = new Map<string, BoardCard[]>();
    for (const s of pipeline.stages) m.set(s.id, []);
    for (const c of [...cards].sort((a, b) => a.position - b.position)) m.get(c.stageId)?.push(c);
    return m;
  }, [cards, pipeline.stages]);

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["board", pipeline.id] }),
      qc.invalidateQueries({ queryKey: qk.pipelines }),
      qc.invalidateQueries({ queryKey: qk.contacts }),
      qc.invalidateQueries({ queryKey: ["contact"] }),
    ]);
  }

  async function move(card: BoardCard, stageId: string, beforeEntryId: string | null) {
    if (beforeEntryId === card.entryId) return;
    const column = (byStage.get(stageId) ?? []).filter((c) => c.entryId !== card.entryId);
    const index = beforeEntryId ? column.findIndex((c) => c.entryId === beforeEntryId) : column.length;
    if (card.stageId === stageId) {
      const current = (byStage.get(stageId) ?? []).findIndex((c) => c.entryId === card.entryId);
      if (current === index) return;
    }
    // Show the move right away, then save it.
    const ordered = [...column.slice(0, index), { ...card, stageId }, ...column.slice(index)];
    setCards((all) => [
      ...all.filter((c) => c.stageId !== stageId && c.entryId !== card.entryId),
      ...ordered.map((c, i) => ({ ...c, position: i })),
    ]);
    try {
      await crm.moveEntry(card.entryId, stageId, beforeEntryId);
    } catch (err) {
      toast.error(err);
    }
    await refresh();
  }

  function onDragEnd(e: DragEndEvent) {
    setDragging(null);
    const card = e.active.data.current?.card as BoardCard | undefined;
    const overId = e.over ? String(e.over.id) : null;
    if (!card || !overId) return;
    if (overId.startsWith("card:")) {
      const target = cards.find((c) => `card:${c.entryId}` === overId);
      if (target) void move(card, target.stageId, target.entryId);
    } else if (overId.startsWith("col:")) {
      void move(card, overId.slice(4), null);
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {pipelines.length > 1 && (
          <Select aria-label="Pipeline" className="w-auto min-w-44" value={pipeline.id} onChange={(e) => onPick(e.target.value)}>
            {pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        )}
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <Search size={15} className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <Input aria-label="Search this pipeline" placeholder="Search this pipeline" className="pl-9" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
        </div>
        <Checkbox label="Assigned to me" checked={mine} onChange={(e) => setMine(e.target.checked)} />
      </div>
      {board.data?.truncated && (
        <div className="mb-4">
          <Alert tone="info">This pipeline is large, so only the first 5,000 cards are shown. Search to find a specific contact.</Alert>
        </div>
      )}
      {board.isError ? (
        <ErrorState message={board.error.message} onRetry={() => board.refetch()} />
      ) : (
        <DndContext sensors={sensors} collisionDetection={collision} onDragStart={(e) => setDragging((e.active.data.current?.card as BoardCard) ?? null)} onDragCancel={() => setDragging(null)} onDragEnd={onDragEnd}>
          <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-4 sm:mx-0 sm:px-0">
            {pipeline.stages.map((s) => {
              const col = byStage.get(s.id) ?? [];
              return (
                <Column key={s.id} id={s.id} name={s.name} count={filtered ? col.length : s.count} loading={board.isPending} onAdd={() => setAdding(s.id)}>
                  {col.map((c) => (
                    <Card key={c.entryId} card={c} stages={pipeline.stages} onMove={(stageId) => void move(c, stageId, null)} />
                  ))}
                </Column>
              );
            })}
          </div>
          <DragOverlay>{dragging && <CardBody card={dragging} lifted />}</DragOverlay>
        </DndContext>
      )}
      <Dialog open={!!adding} onOpenChange={(o) => !o && setAdding(null)} title={`Add a contact to ${pipeline.stages.find((s) => s.id === adding)?.name ?? "this stage"}`}>
        <ContactLookup
          onPick={async (c) => {
            if (!adding) return;
            try {
              await crm.addToPipeline(c.id, adding);
              await refresh();
              toast.success(`${c.name} added.`);
              setAdding(null);
            } catch (err) {
              toast.error(err);
            }
          }}
        />
      </Dialog>
    </>
  );
}

function Column({ id, name, count, loading, onAdd, children }: { id: string; name: string; count: number; loading: boolean; onAdd: () => void; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${id}` });
  return (
    <section aria-label={`${name}, ${count} contacts`} className="flex w-72 shrink-0 snap-start flex-col rounded-lg border border-line bg-canvas">
      <header className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
        <h2 className="truncate text-sm font-semibold">{name}</h2>
        <span className="flex items-center gap-1">
          <span className="rounded-full bg-paper px-2 py-0.5 text-xs font-medium text-muted tabular-nums">{count.toLocaleString()}</span>
          <button type="button" aria-label={`Add a contact to ${name}`} onClick={onAdd} className="rounded p-1 text-muted hover:bg-hover hover:text-ink">
            <Plus size={15} />
          </button>
        </span>
      </header>
      <div ref={setNodeRef} className={cn("flex min-h-24 flex-1 flex-col gap-2 rounded-b-lg p-2 transition-colors", isOver && "bg-hover")}>
        {loading ? <div className="q-pulse h-16 rounded-md bg-line" /> : children}
      </div>
    </section>
  );
}

function Card({ card, stages, onMove }: { card: BoardCard; stages: PipelineSummary["stages"]; onMove: (stageId: string) => void }) {
  const drag = useDraggable({ id: `drag:${card.entryId}`, data: { card } });
  const drop = useDroppable({ id: `card:${card.entryId}` });
  return (
    <div ref={drop.setNodeRef} className={cn("relative", drop.isOver && !drag.isDragging && "before:absolute before:-top-1.5 before:right-1 before:left-1 before:h-0.5 before:rounded before:bg-ink")}>
      <div ref={drag.setNodeRef} className={cn(drag.isDragging && "opacity-30")}>
        <CardBody
          card={card}
          handle={
            <button type="button" aria-label={`Drag ${card.name}`} className="cursor-grab touch-none rounded p-0.5 text-subtle hover:text-ink active:cursor-grabbing" {...drag.listeners} {...drag.attributes}>
              <GripVertical size={14} />
            </button>
          }
          menu={
            <Menu
              trigger={
                <button type="button" aria-label={`Move ${card.name}`} className="rounded p-0.5 text-subtle hover:bg-hover hover:text-ink">
                  <MoreHorizontal size={14} />
                </button>
              }
              items={stages.filter((s) => s.id !== card.stageId).map((s) => ({ label: `Move to ${s.name}`, onSelect: () => onMove(s.id) }))}
            />
          }
        />
      </div>
    </div>
  );
}

function CardBody({ card, handle, menu, lifted }: { card: BoardCard; handle?: React.ReactNode; menu?: React.ReactNode; lifted?: boolean }) {
  return (
    <div className={cn("rounded-md border border-line bg-paper p-2.5 text-sm", lifted ? "rotate-1 shadow-pop" : "shadow-sm")}>
      <div className="flex items-start gap-1.5">
        {handle ?? <GripVertical size={14} className="mt-0.5 text-subtle" />}
        <div className="min-w-0 flex-1">
          <Link to="/contacts/$contactId" params={{ contactId: card.contactId }} className="block truncate font-medium hover:underline">
            {card.name}
          </Link>
          {card.businessName && card.businessName !== card.name && <p className="truncate text-xs text-muted">{card.businessName}</p>}
          {card.phone && <p className="text-xs text-muted">{formatPhone(card.phone)}</p>}
          {card.tags.length > 0 && (
            <div className="mt-1.5">
              <TagChips tags={card.tags} max={3} />
            </div>
          )}
        </div>
        {menu}
      </div>
    </div>
  );
}

const DEFAULT_STAGES = ["New lead", "Contacted", "Interested", "Proposal sent", "Won", "Lost"];

function NewPipelineDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  const [stages, setStages] = useState(DEFAULT_STAGES.join("\n"));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setName("");
      setStages(DEFAULT_STAGES.join("\n"));
      setError(null);
    }
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New pipeline"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="pipeline-form" loading={busy}>
            Create pipeline
          </Button>
        </>
      }
    >
      <form
        id="pipeline-form"
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const list = stages.split("\n").map((s) => s.trim()).filter(Boolean);
            const { id } = await crm.createPipeline(name, list);
            await qc.invalidateQueries({ queryKey: qk.pipelines });
            onCreated(id);
            toast.success("Pipeline created.");
            onOpenChange(false);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Name">{(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Sales" />}</Field>
        <Field label="Stages" hint="One per line, in order. You can change them later.">
          {(p) => <textarea {...p} rows={7} className="w-full rounded-md border border-line-strong bg-paper px-3 py-2 text-sm focus:border-ink focus:ring-2 focus:ring-ink/10 focus:outline-none" value={stages} onChange={(e) => setStages(e.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}

function ManagePipelineDialog({ open, onOpenChange, pipeline }: { open: boolean; onOpenChange: (o: boolean) => void; pipeline: PipelineSummary }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(pipeline.name);
  const [newStage, setNewStage] = useState("");
  const [names, setNames] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<PipelineSummary["stages"][number] | null>(null);
  const [moveTo, setMoveTo] = useState("");
  const [deletingPipeline, setDeletingPipeline] = useState(false);

  useEffect(() => {
    if (open) {
      setName(pipeline.name);
      setNames(Object.fromEntries(pipeline.stages.map((s) => [s.id, s.name])));
    }
  }, [open, pipeline]);

  async function run(fn: () => Promise<unknown>, msg?: string) {
    try {
      await fn();
      await Promise.all([qc.invalidateQueries({ queryKey: qk.pipelines }), qc.invalidateQueries({ queryKey: ["board", pipeline.id] })]);
      if (msg) toast.success(msg);
    } catch (err) {
      toast.error(err);
    }
  }

  function reorder(i: number, dir: -1 | 1) {
    const ids = pipeline.stages.map((s) => s.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void run(() => crm.reorderStages(pipeline.id, ids));
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange} title="Edit pipeline" size="lg" footer={<Button onClick={() => onOpenChange(false)}>Done</Button>}>
        <div className="flex flex-col gap-5">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Field label="Pipeline name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
            </div>
            <Button variant="secondary" disabled={!name.trim() || name === pipeline.name} onClick={() => run(() => crm.renamePipeline(pipeline.id, name), "Pipeline renamed.")}>
              Rename
            </Button>
          </div>
          <div>
            <h3 className="mb-2 text-sm font-medium">Stages</h3>
            <ol className="flex flex-col gap-2">
              {pipeline.stages.map((s, i) => (
                <li key={s.id} className="flex items-center gap-2">
                  <span className="w-5 text-right text-xs text-muted tabular-nums">{i + 1}</span>
                  <Input
                    aria-label={`Stage ${i + 1} name`}
                    className="flex-1"
                    value={names[s.id] ?? s.name}
                    onChange={(e) => setNames((n) => ({ ...n, [s.id]: e.target.value }))}
                    onBlur={() => {
                      const v = (names[s.id] ?? "").trim();
                      if (v && v !== s.name) void run(() => crm.renameStage(s.id, v), "Stage renamed.");
                    }}
                  />
                  <span className="w-16 text-right text-xs text-muted">{s.count.toLocaleString()}</span>
                  <Button size="sm" variant="ghost" aria-label={`Move ${s.name} up`} disabled={i === 0} onClick={() => reorder(i, -1)}>
                    <ArrowUp size={14} />
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Move ${s.name} down`} disabled={i === pipeline.stages.length - 1} onClick={() => reorder(i, 1)}>
                    <ArrowDown size={14} />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${s.name}`}
                    disabled={pipeline.stages.length <= 1}
                    onClick={() => {
                      setMoveTo(pipeline.stages.find((x) => x.id !== s.id)?.id ?? "");
                      setRemoving(s);
                    }}
                  >
                    <Trash2 size={14} />
                  </Button>
                </li>
              ))}
            </ol>
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newStage.trim()) return;
                void run(() => crm.addStage(pipeline.id, newStage.trim()), "Stage added.").then(() => setNewStage(""));
              }}
            >
              <Input aria-label="New stage name" placeholder="New stage name" value={newStage} onChange={(e) => setNewStage(e.target.value)} />
              <Button type="submit" variant="secondary" disabled={!newStage.trim()}>
                <Plus size={14} /> Add stage
              </Button>
            </form>
          </div>
          <div className="border-t border-line pt-4">
            <Button variant="ghost" className="text-danger" onClick={() => setDeletingPipeline(true)}>
              <Trash2 size={14} /> Delete this pipeline
            </Button>
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Delete the “${removing?.name}” stage?`}
        description={removing?.count ? `${removing.count.toLocaleString()} contact${removing.count === 1 ? " is" : "s are"} in this stage. Choose where they go.` : "No contacts are in this stage."}
        confirmLabel="Delete stage"
        danger
        onConfirm={async () => {
          if (!removing) return;
          await crm.deleteStage(removing.id, removing.count ? moveTo : undefined);
          await Promise.all([qc.invalidateQueries({ queryKey: qk.pipelines }), qc.invalidateQueries({ queryKey: ["board", pipeline.id] })]);
          toast.success("Stage deleted.");
        }}
      >
        {!!removing?.count && (
          <Field label="Move them to">
            {(p) => (
              <Select {...p} value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                {pipeline.stages
                  .filter((s) => s.id !== removing.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={deletingPipeline}
        onOpenChange={setDeletingPipeline}
        title={`Delete “${pipeline.name}”?`}
        description="Its stages are deleted and contacts are taken off this pipeline. The contacts themselves are kept."
        confirmLabel="Delete pipeline"
        danger
        onConfirm={async () => {
          await crm.deletePipeline(pipeline.id);
          localStorage.removeItem(STORAGE_KEY);
          await qc.invalidateQueries({ queryKey: qk.pipelines });
          onOpenChange(false);
          toast.success("Pipeline deleted.");
        }}
      />
    </>
  );
}
