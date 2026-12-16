import type { GraphProblem, NotificationEntry, RunDetail, RunEntry, WorkflowDetail, WorkflowGraph, WorkflowSummary, WorkflowVersionEntry } from "@quickle/shared";
import { request } from "./api";

export type RunView = "all" | "active" | "completed" | "failed" | "cancelled";

export const workflowsApi = {
  list: () => request<WorkflowSummary[]>("GET", "/api/workflows"),
  get: (id: string) => request<WorkflowDetail>("GET", `/api/workflows/${id}`),
  create: (name: string) => request<{ id: string }>("POST", "/api/workflows", { name }),
  save: (id: string, name: string, graph: WorkflowGraph) => request<{ problems: GraphProblem[] }>("PUT", `/api/workflows/${id}`, { name, graph }),
  activate: (id: string) => request<{ version: number }>("POST", `/api/workflows/${id}/activate`, {}),
  pause: (id: string) => request<unknown>("POST", `/api/workflows/${id}/pause`, {}),
  resume: (id: string) => request<unknown>("POST", `/api/workflows/${id}/resume`, {}),
  stopRuns: (id: string) => request<{ stopped: number }>("POST", `/api/workflows/${id}/stop-runs`, {}),
  remove: (id: string) => request<unknown>("DELETE", `/api/workflows/${id}`),
  enroll: (id: string, contactId: string) => request<{ runId: string }>("POST", `/api/workflows/${id}/enroll`, { contactId }),
  versions: (id: string) => request<WorkflowVersionEntry[]>("GET", `/api/workflows/${id}/versions`),
  restore: (id: string, versionId: string) => request<unknown>("POST", `/api/workflows/${id}/versions/${versionId}/restore`, {}),
  runs: (id: string, status: RunView, page: number) => request<{ runs: RunEntry[]; total: number; pageSize: number }>("GET", `/api/workflows/${id}/runs?status=${status}&page=${page}`),
  run: (runId: string) => request<RunDetail>("GET", `/api/workflow-runs/${runId}`),
  stopRun: (runId: string) => request<unknown>("POST", `/api/workflow-runs/${runId}/stop`, {}),
  notifications: () => request<{ unread: number; items: NotificationEntry[] }>("GET", "/api/notifications"),
  readNotifications: () => request<unknown>("POST", "/api/notifications/read", {}),
};
