import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
  applyEdgeChanges,
  applyNodeChanges,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ArrowLeft,
  Bell,
  CheckSquare,
  Clock,
  Flag,
  GitBranch,
  MessageCircleReply,
  MessageSquare,
  MoreHorizontal,
  MoveRight,
  PenLine,
  Plus,
  Tag,
  TagIcon,
  Trash2,
  Zap,
} from "lucide-react";
import {
  ACTION_TYPES,
  DEFAULT_CONFIGS,
  HANDLE_LABELS,
  NODE_HANDLES,
  NODE_LABELS,
  validateGraph,
  type GraphProblem,
  type NodeType,
  type WorkflowGraph,
} from "@quickle/shared";
import { workflowsApi } from "../../lib/workflows-api";
import { cn } from "../../lib/cn";
import { Alert, Button, ConfirmDialog, ErrorState, Input, LoadingState, Menu, Popover, useToast } from "../../ui";
import { StepEditor, stepSummary, useLookups } from "./workflow-steps";
import { WorkflowStatusBadge } from "./WorkflowsPage";
import { EnrollDialog, RunsPanel, VersionsPanel } from "./WorkflowRuns";

const ICONS: Record<NodeType, typeof Zap> = {
  trigger: Zap,
  send_sms: MessageSquare,
  wait: Clock,
  wait_reply: MessageCircleReply,
  if_else: GitBranch,
  add_tag: Tag,
  remove_tag: TagIcon,
  update_field: PenLine,
  move_stage: MoveRight,
  create_task: CheckSquare,
  notify: Bell,
  end: Flag,
};

interface StepData extends Record<string, unknown> {
  type: NodeType;
  config: Record<string, unknown>;
  summary: string;
  problem: boolean;
  openExits: string[];
  onAdd: (nodeId: string, handle: string, type: NodeType) => void;
}
type StepNode = Node<StepData, "step">;

function AddStepMenu({ onPick, label }: { onPick: (t: NodeType) => void; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="center"
      className="w-56 p-1"
      trigger={
        <button type="button" aria-label={label} className="nodrag flex size-6 items-center justify-center rounded-full border border-line-strong bg-paper text-muted shadow-card hover:border-ink hover:text-ink">
          <Plus size={13} />
        </button>
      }
    >
      <ul>
        {ACTION_TYPES.map((t) => {
          const Icon = ICONS[t];
          return (
            <li key={t}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-hover"
                onClick={() => {
                  setOpen(false);
                  onPick(t);
                }}
              >
                <Icon size={15} className="text-muted" /> {NODE_LABELS[t]}
              </button>
            </li>
          );
        })}
      </ul>
    </Popover>
  );
}

function StepCard({ id, data, selected }: NodeProps<StepNode>) {
  const Icon = ICONS[data.type];
  const exits = NODE_HANDLES[data.type];
  return (
    <div
      data-testid={`step-${data.type}`}
      className={cn(
        "w-64 rounded-lg border bg-paper shadow-card transition-colors",
        selected ? "border-ink ring-2 ring-ink/10" : data.problem ? "border-warning" : "border-line-strong",
      )}
    >
      {data.type !== "trigger" && <Handle type="target" position={Position.Top} className="!size-2.5 !border-paper !bg-muted" />}
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className={cn("flex size-6 items-center justify-center rounded", data.type === "trigger" ? "bg-ink text-paper" : "bg-hover text-ink")}>
          <Icon size={14} />
        </span>
        <span className="text-xs font-semibold tracking-wide text-muted uppercase">{data.type === "trigger" ? "When" : NODE_LABELS[data.type]}</span>
      </div>
      <p className="line-clamp-3 px-3 py-2 text-sm">{data.summary}</p>
      {exits.length > 0 && (
        <div className={cn("relative flex px-3 pb-2", exits.length > 1 ? "justify-between" : "justify-center")}>
          {exits.map((h, i) => (
            <span key={h} className="text-[11px] font-medium text-muted">
              {HANDLE_LABELS[h]}
              <Handle
                type="source"
                id={h}
                position={Position.Bottom}
                style={exits.length > 1 ? { left: i === 0 ? "22%" : "78%" } : undefined}
                className="!size-2.5 !border-paper !bg-ink"
              />
            </span>
          ))}
        </div>
      )}
      {data.openExits.length > 0 && (
        <div className={cn("absolute -bottom-9 left-0 flex w-full", data.openExits.length > 1 || exits.length > 1 ? "justify-between px-[calc(22%-12px)]" : "justify-center")}>
          {exits.map((h) =>
            data.openExits.includes(h) ? (
              <AddStepMenu key={h} label={`Add a step after ${NODE_LABELS[data.type]}${HANDLE_LABELS[h] ? ` (${HANDLE_LABELS[h]})` : ""}`} onPick={(t) => data.onAdd(id, h, t)} />
            ) : (
              <span key={h} className="size-6" />
            ),
          )}
        </div>
      )}
    </div>
  );
}

const nodeTypes = { step: StepCard };

let counter = 0;
const newId = () => `n${Date.now().toString(36)}${(counter++).toString(36)}`;

function toGraph(nodes: StepNode[], edges: Edge[]): WorkflowGraph {
  return {
    nodes: nodes.map((n) => ({ id: n.id, type: n.data.type, config: n.data.config, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, sourceHandle: e.sourceHandle ?? "next", target: e.target })),
  };
}

function edgeStyle(e: { id: string; source: string; sourceHandle?: string | null; target: string }): Edge {
  const label = HANDLE_LABELS[e.sourceHandle ?? "next"];
  return { ...e, sourceHandle: e.sourceHandle ?? "next", type: "smoothstep", label: label || undefined, labelBgPadding: [4, 2], labelStyle: { fontSize: 11, fontWeight: 600 }, style: { strokeWidth: 1.5 } };
}

export function WorkflowBuilderPage() {
  return (
    <ReactFlowProvider>
      <Builder />
    </ReactFlowProvider>
  );
}

type Tab = "build" | "history" | "versions";

function Builder() {
  const { workflowId } = useParams({ from: "/app/automations/workflows/$workflowId" });
  const query = useQuery({ queryKey: ["workflow", workflowId], queryFn: () => workflowsApi.get(workflowId) });
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const lookups = useLookups();
  const flow = useReactFlow();

  const [name, setName] = useState("");
  const [nodes, setNodes] = useState<StepNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [serverProblems, setServerProblems] = useState<GraphProblem[]>([]);
  const [tab, setTab] = useState<Tab>("build");
  const [confirm, setConfirm] = useState<null | "delete" | "stop">(null);
  const [enrolling, setEnrolling] = useState(false);
  const loadedFor = useRef<string | null>(null);

  const onAdd = useCallback((sourceId: string, handle: string, type: NodeType) => {
    const id = newId();
    setNodes((ns) => {
      const source = ns.find((n) => n.id === sourceId)!;
      const exits = NODE_HANDLES[source.data.type];
      const offset = exits.length > 1 ? (exits.indexOf(handle) === 0 ? -170 : 170) : 0;
      const node: StepNode = {
        id,
        type: "step",
        position: { x: source.position.x + offset, y: source.position.y + 190 },
        data: { type, config: structuredClone(DEFAULT_CONFIGS[type]) as Record<string, unknown>, summary: "", problem: false, openExits: [], onAdd: () => undefined },
        selected: true,
      };
      return [...ns.map((n) => ({ ...n, selected: false })), node];
    });
    setEdges((es) => [...es, edgeStyle({ id: `${sourceId}-${handle}-${id}`, source: sourceId, sourceHandle: handle, target: id })]);
    setSelectedId(id);
    setDirty(true);
  }, []);

  // Load the saved draft once (and again after restoring a version).
  useEffect(() => {
    if (!query.data || loadedFor.current === query.dataUpdatedAt.toString()) return;
    if (loadedFor.current && dirty) return;
    loadedFor.current = query.dataUpdatedAt.toString();
    setName(query.data.name);
    setNodes(query.data.graph.nodes.map((n) => ({ id: n.id, type: "step", position: n.position, data: { type: n.type, config: n.config, summary: "", problem: false, openExits: [], onAdd: () => undefined } })));
    setEdges(query.data.graph.edges.map(edgeStyle));
    setServerProblems(query.data.problems);
    setDirty(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, query.dataUpdatedAt]);

  const graph = useMemo(() => toGraph(nodes, edges), [nodes, edges]);
  const localProblems = useMemo(() => validateGraph(graph), [graph]);
  const problems = dirty ? localProblems : serverProblems.length ? serverProblems : localProblems;
  const problemNodes = useMemo(() => new Set(problems.map((p) => p.nodeId).filter(Boolean)), [problems]);

  // What each card shows, computed from its settings.
  const viewNodes = useMemo(
    () =>
      nodes.map((n) => {
        const used = new Set(edges.filter((e) => e.source === n.id).map((e) => e.sourceHandle ?? "next"));
        return {
          ...n,
          data: {
            ...n.data,
            summary: stepSummary(n.data.type, n.data.config, lookups),
            problem: problemNodes.has(n.id),
            openExits: NODE_HANDLES[n.data.type].filter((h) => !used.has(h)),
            onAdd,
          },
        };
      }),
    [nodes, edges, lookups, problemNodes, onAdd],
  );

  const onNodesChange = useCallback((changes: NodeChange<StepNode>[]) => {
    // The trigger can't be deleted.
    const allowed = changes.filter((c) => !(c.type === "remove" && c.id === "trigger"));
    if (allowed.some((c) => c.type === "position" || c.type === "remove")) setDirty(true);
    setNodes((ns) => applyNodeChanges(allowed, ns));
    for (const c of allowed) if (c.type === "select" && c.selected) setSelectedId(c.id);
  }, []);
  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    if (changes.some((c) => c.type === "remove")) setDirty(true);
    setEdges((es) => applyEdgeChanges(changes, es));
  }, []);
  const onConnect = useCallback((c: Connection) => {
    setEdges((es) => {
      // One exit leads to one step: a new connection replaces the old one.
      const rest = es.filter((e) => !(e.source === c.source && (e.sourceHandle ?? "next") === (c.sourceHandle ?? "next")));
      return [...rest, edgeStyle({ id: `${c.source}-${c.sourceHandle ?? "next"}-${c.target}`, source: c.source, sourceHandle: c.sourceHandle, target: c.target })];
    });
    setDirty(true);
  }, []);

  const selected = nodes.find((n) => n.id === selectedId) ?? null;
  const updateConfig = (config: Record<string, unknown>) => {
    setNodes((ns) => ns.map((n) => (n.id === selectedId ? { ...n, data: { ...n.data, config } } : n)));
    setDirty(true);
  };
  const deleteSelected = () => {
    if (!selected || selected.data.type === "trigger") return;
    setNodes((ns) => ns.filter((n) => n.id !== selected.id));
    setEdges((es) => es.filter((e) => e.source !== selected.id && e.target !== selected.id));
    setSelectedId(null);
    setDirty(true);
  };

  async function save(quiet = false) {
    setBusy("save");
    try {
      const res = await workflowsApi.save(workflowId, name, graph);
      setServerProblems(res.problems);
      setDirty(false);
      await qc.invalidateQueries({ queryKey: ["workflows"] });
      if (!quiet) toast.success("Saved.");
      return res.problems;
    } catch (err) {
      toast.error(err);
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function act(label: string, fn: () => Promise<unknown>, success: string) {
    setBusy(label);
    try {
      await fn();
      toast.success(success);
      await qc.invalidateQueries({ queryKey: ["workflow", workflowId] });
      await qc.invalidateQueries({ queryKey: ["workflows"] });
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  }

  async function turnOn() {
    const p = dirty ? await save(true) : problems;
    if (p === null) return;
    if (p.length) {
      toast.error(`Fix this first: ${p[0]!.message}`);
      return;
    }
    const wasActive = query.data?.status === "active";
    await act("activate", () => workflowsApi.activate(workflowId), wasActive ? "Changes published. New contacts get this version." : "Workflow is on.");
  }

  if (query.isPending) return <LoadingState />;
  if (query.isError) return <ErrorState message={query.error.message} onRetry={() => query.refetch()} />;
  const wf = query.data;
  const unpublished = wf.status !== "draft" && (wf.hasDraftChanges || dirty);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/automations/workflows" aria-label="Back to workflows" className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink">
          <ArrowLeft size={18} />
        </Link>
        <Input
          aria-label="Workflow name"
          className="w-full max-w-xs font-semibold sm:w-72"
          maxLength={100}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setDirty(true);
          }}
        />
        <WorkflowStatusBadge status={wf.status} />
        {wf.version && <span className="text-xs text-muted">Version {wf.version}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button variant="secondary" loading={busy === "save"} disabled={!dirty} onClick={() => void save()}>
            {dirty ? "Save draft" : "Saved"}
          </Button>
          {wf.status === "draft" && (
            <Button loading={busy === "activate"} onClick={() => void turnOn()}>
              Turn on
            </Button>
          )}
          {wf.status !== "draft" && unpublished && (
            <Button loading={busy === "activate"} onClick={() => void turnOn()}>
              Publish changes
            </Button>
          )}
          {wf.status === "active" && (
            <Button variant="secondary" loading={busy === "pause"} onClick={() => void act("pause", () => workflowsApi.pause(workflowId), "Paused. Contacts part-way through wait where they are.")}>
              Pause
            </Button>
          )}
          {wf.status === "paused" && (
            <Button variant="secondary" loading={busy === "resume"} onClick={() => void act("resume", () => workflowsApi.resume(workflowId), "Running again.")}>
              Resume
            </Button>
          )}
          <Menu
            trigger={
              <Button variant="ghost" aria-label="More actions">
                <MoreHorizontal size={16} />
              </Button>
            }
            items={[
              { label: "Add a contact now…", onSelect: () => setEnrolling(true), disabled: wf.status !== "active" },
              { label: "Stop everyone in progress…", onSelect: () => setConfirm("stop"), disabled: !wf.counts.active },
              "separator",
              { label: "Delete workflow…", onSelect: () => setConfirm("delete"), danger: true },
            ]}
          />
        </div>
      </div>

      <nav aria-label="Workflow sections" className="flex gap-1 border-b border-line">
        {(
          [
            ["build", "Builder"],
            ["history", `History (${wf.counts.active + wf.counts.completed + wf.counts.failed})`],
            ["versions", "Versions"],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={cn("-mb-px border-b-2 px-3 py-2 text-sm font-medium", tab === key ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink")}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "build" && (
        <>
          {unpublished && wf.status === "active" && (
            <Alert tone="info">You have changes that aren't live yet. Contacts keep going through version {wf.version} until you press Publish changes.</Alert>
          )}
          {wf.status === "paused" && <Alert tone="warning">Paused: nobody new starts, and contacts part-way through wait where they are until you resume.</Alert>}
          <div className="flex flex-col gap-4 lg:flex-row">
            <div className="h-[620px] min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-canvas" data-testid="workflow-canvas">
              <ReactFlow
                nodes={viewNodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onPaneClick={() => setSelectedId(null)}
                deleteKeyCode={["Backspace", "Delete"]}
                fitView
                fitViewOptions={{ maxZoom: 1, padding: 0.3 }}
                minZoom={0.3}
                maxZoom={1.5}
              >
                <Background gap={20} size={1} color="#d4d4d4" />
                <Controls showInteractive={false} position="bottom-left" />
              </ReactFlow>
            </div>
            <aside className="flex w-full shrink-0 flex-col gap-4 lg:w-80">
              <div className="rounded-lg border border-line bg-paper">
                {selected ? (
                  <>
                    <div className="flex items-center justify-between border-b border-line px-4 py-3">
                      <h2 className="font-semibold">{selected.data.type === "trigger" ? "Trigger" : NODE_LABELS[selected.data.type]}</h2>
                      {selected.data.type !== "trigger" && (
                        <Button variant="ghost" size="sm" aria-label="Delete this step" onClick={deleteSelected}>
                          <Trash2 size={14} />
                        </Button>
                      )}
                    </div>
                    <div className="flex flex-col gap-4 p-4" data-testid="step-settings">
                      <StepEditor key={selected.id} type={selected.data.type} config={selected.data.config} onChange={updateConfig} />
                    </div>
                  </>
                ) : (
                  <div className="p-4 text-sm text-muted">
                    <p className="font-medium text-ink">Click a step to change it.</p>
                    <p className="mt-1">Use the + under a step to add the next one. Drag from a dot to a step to connect them; select a line and press Delete to remove it.</p>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="mt-3"
                      onClick={() => {
                        setSelectedId("trigger");
                        setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === "trigger" })));
                        void flow.fitView({ maxZoom: 1, padding: 0.3 });
                      }}
                    >
                      Edit the trigger
                    </Button>
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-line bg-paper p-4" data-testid="workflow-checks">
                <h2 className="mb-2 text-sm font-semibold">{problems.length ? "Before it can run" : "Ready to run"}</h2>
                {problems.length ? (
                  <ul className="flex flex-col gap-1.5 text-sm">
                    {problems.slice(0, 8).map((p, i) => (
                      <li key={i}>
                        <button
                          type="button"
                          className="text-left text-warning hover:underline disabled:no-underline"
                          disabled={!p.nodeId}
                          onClick={() => {
                            if (!p.nodeId) return;
                            setSelectedId(p.nodeId);
                            setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === p.nodeId })));
                          }}
                        >
                          {p.message}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">Every step is set up and connected.</p>
                )}
              </div>
            </aside>
          </div>
        </>
      )}

      {tab === "history" && <RunsPanel workflowId={workflowId} />}
      {tab === "versions" && (
        <VersionsPanel
          workflowId={workflowId}
          onRestored={async () => {
            setDirty(false);
            loadedFor.current = null;
            await query.refetch();
            setTab("build");
          }}
        />
      )}

      <EnrollDialog open={enrolling} onOpenChange={setEnrolling} workflowId={workflowId} />
      <ConfirmDialog
        open={confirm === "stop"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Stop everyone in progress?"
        description={`${wf.counts.active} ${wf.counts.active === 1 ? "contact" : "contacts"} will leave the workflow now and get no more steps. This can't be undone.`}
        confirmLabel="Stop them"
        danger
        onConfirm={async () => {
          const r = await workflowsApi.stopRuns(workflowId);
          toast.success(`Stopped ${r.stopped}.`);
          await qc.invalidateQueries({ queryKey: ["workflow", workflowId] });
          await qc.invalidateQueries({ queryKey: ["workflow-runs", workflowId] });
        }}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Delete this workflow?"
        description="Its versions and history are deleted too. This can't be undone."
        confirmLabel="Delete workflow"
        danger
        onConfirm={async () => {
          await workflowsApi.remove(workflowId);
          await qc.invalidateQueries({ queryKey: ["workflows"] });
          await navigate({ to: "/automations/workflows" });
        }}
      />
    </div>
  );
}
