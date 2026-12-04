import type {
  BoardCard,
  BulkActionInput,
  ConsentEntry,
  ConsentInput,
  ContactDetail,
  ContactFilter,
  ContactPage,
  CreateContactInput,
  CustomFieldDefinition,
  DuplicateGroup,
  ImportInput,
  ImportResult,
  ListContactsInput,
  ListSummary,
  NoteEntry,
  PipelineSummary,
  TagSummary,
  TaskEntry,
  TaskView,
  TimelineEntry,
  UpdateContactInput,
} from "@quickle/shared";
import { ApiError, request } from "./api";

export const crm = {
  search: (input: ListContactsInput) => request<ContactPage>("POST", "/api/contacts/search", input),
  contact: (id: string) => request<ContactDetail>("GET", `/api/contacts/${id}`),
  createContact: (input: CreateContactInput) => request<ContactDetail>("POST", "/api/contacts", input),
  updateContact: (id: string, input: UpdateContactInput) => request<ContactDetail>("PATCH", `/api/contacts/${id}`, input),
  deleteContact: (id: string) => request<unknown>("DELETE", `/api/contacts/${id}`),
  restoreContact: (id: string) => request<ContactDetail>("POST", `/api/contacts/${id}/restore`, {}),
  bulk: (input: BulkActionInput) => request<{ affected: number; skipped?: number }>("POST", "/api/contacts/bulk", input),
  lookup: (q: string) => request<{ id: string; name: string; businessName: string | null; phone: string | null }[]>("GET", `/api/contacts/lookup?q=${encodeURIComponent(q)}`),
  sources: () => request<string[]>("GET", "/api/contacts/sources"),

  notes: (id: string) => request<NoteEntry[]>("GET", `/api/contacts/${id}/notes`),
  addNote: (id: string, body: string) => request<unknown>("POST", `/api/contacts/${id}/notes`, { body }),
  updateNote: (noteId: string, body: string) => request<unknown>("PATCH", `/api/notes/${noteId}`, { body }),
  deleteNote: (noteId: string) => request<unknown>("DELETE", `/api/notes/${noteId}`),
  consent: (id: string) => request<ConsentEntry[]>("GET", `/api/contacts/${id}/consent`),
  recordConsent: (id: string, input: ConsentInput) => request<ContactDetail>("POST", `/api/contacts/${id}/consent`, input),
  timeline: (id: string) => request<TimelineEntry[]>("GET", `/api/contacts/${id}/timeline`),

  tags: () => request<TagSummary[]>("GET", "/api/tags"),
  createTag: (name: string) => request<TagSummary>("POST", "/api/tags", { name }),
  renameTag: (id: string, name: string) => request<unknown>("PATCH", `/api/tags/${id}`, { name }),
  deleteTag: (id: string) => request<unknown>("DELETE", `/api/tags/${id}`),

  lists: () => request<ListSummary[]>("GET", "/api/lists"),
  createList: (input: { name: string; kind: "static" | "smart"; filter?: ContactFilter }) => request<{ id: string }>("POST", "/api/lists", input),
  updateList: (id: string, input: { name?: string; filter?: ContactFilter }) => request<unknown>("PATCH", `/api/lists/${id}`, input),
  deleteList: (id: string) => request<unknown>("DELETE", `/api/lists/${id}`),

  fields: () => request<CustomFieldDefinition[]>("GET", "/api/custom-fields"),
  createField: (input: { label: string; type: string; options?: string[] }) => request<{ id: string }>("POST", "/api/custom-fields", input),
  updateField: (id: string, input: { label?: string; options?: string[]; position?: number }) => request<unknown>("PATCH", `/api/custom-fields/${id}`, input),
  deleteField: (id: string) => request<unknown>("DELETE", `/api/custom-fields/${id}`),

  pipelines: () => request<PipelineSummary[]>("GET", "/api/pipelines"),
  createPipeline: (name: string, stages?: string[]) => request<{ id: string }>("POST", "/api/pipelines", { name, stages }),
  renamePipeline: (id: string, name: string) => request<unknown>("PATCH", `/api/pipelines/${id}`, { name }),
  deletePipeline: (id: string) => request<unknown>("DELETE", `/api/pipelines/${id}`),
  addStage: (pipelineId: string, name: string) => request<{ id: string }>("POST", `/api/pipelines/${pipelineId}/stages`, { name }),
  reorderStages: (pipelineId: string, ids: string[]) => request<unknown>("POST", `/api/pipelines/${pipelineId}/stages/reorder`, { ids }),
  renameStage: (id: string, name: string) => request<unknown>("PATCH", `/api/stages/${id}`, { name }),
  deleteStage: (id: string, moveToStageId?: string) => request<unknown>("DELETE", `/api/stages/${id}`, { moveToStageId }),
  board: (pipelineId: string, search: string, assignedToMe: boolean) =>
    request<{ cards: BoardCard[]; truncated: boolean }>("GET", `/api/pipelines/${pipelineId}/board?search=${encodeURIComponent(search)}${assignedToMe ? "&assignedToMe=true" : ""}`),
  addToPipeline: (contactId: string, stageId: string) => request<{ id: string }>("POST", "/api/pipeline-entries", { contactId, stageId }),
  moveEntry: (entryId: string, stageId: string, beforeEntryId: string | null) => request<unknown>("PATCH", `/api/pipeline-entries/${entryId}`, { stageId, beforeEntryId }),
  removeEntry: (entryId: string) => request<unknown>("DELETE", `/api/pipeline-entries/${entryId}`),

  tasks: (view: TaskView, contactId?: string) =>
    request<TaskEntry[]>(
      "GET",
      `/api/tasks?view=${view}&timeZone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}${contactId ? `&contactId=${contactId}` : ""}`,
    ),
  createTask: (input: { title: string; description?: string | null; contactId?: string | null; dueAt?: string | null; priority?: string }) => request<{ id: string }>("POST", "/api/tasks", input),
  updateTask: (id: string, input: Record<string, unknown>) => request<unknown>("PATCH", `/api/tasks/${id}`, input),
  deleteTask: (id: string) => request<unknown>("DELETE", `/api/tasks/${id}`),

  importCsv: (input: ImportInput) => request<ImportResult>("POST", "/api/contacts/import", input),
  duplicates: () => request<DuplicateGroup[]>("GET", "/api/contacts/duplicates"),
  dismissDuplicates: (contactIds: string[]) => request<unknown>("POST", "/api/contacts/duplicates/dismiss", { contactIds }),
  merge: (primaryId: string, otherIds: string[], fieldSources: Record<string, string>) =>
    request<ContactDetail>("POST", "/api/contacts/merge", { primaryId, otherIds, fieldSources }),

  /** Downloads a CSV of contacts matching the filter. */
  exportCsv: async (filter: ContactFilter) => {
    const res = await fetch("/api/contacts/export", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filter }),
    });
    if (!res.ok) throw new ApiError(res.status, "The export failed. Please try again.");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `quickle-contacts-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    return Number(res.headers.get("x-contact-count") ?? 0);
  },
};

/** Query keys, so screens refresh each other after changes. */
export const qk = {
  contacts: ["contacts"] as const,
  contact: (id: string) => ["contact", id] as const,
  tags: ["tags"] as const,
  lists: ["lists"] as const,
  fields: ["fields"] as const,
  pipelines: ["pipelines"] as const,
  tasks: ["tasks"] as const,
};
