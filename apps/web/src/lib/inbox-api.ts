import type { ConversationNote, ConversationSummary, InboxView, MessageEntry, MessagingStatus, PhoneNumberSummary, TemplateSummary } from "@quickle/shared";
import { request } from "./api";

export const inboxApi = {
  counts: () => request<{ unreadConversations: number; unreadMessages: number }>("GET", "/api/inbox/counts"),
  conversations: (q: { view: InboxView; categoryId?: string; search?: string; cursor?: string }) => {
    const p = new URLSearchParams({ view: q.view });
    if (q.categoryId) p.set("categoryId", q.categoryId);
    if (q.search) p.set("search", q.search);
    if (q.cursor) p.set("cursor", q.cursor);
    return request<{ conversations: ConversationSummary[]; nextCursor: string | null }>("GET", `/api/inbox/conversations?${p}`);
  },
  conversation: (id: string) => request<ConversationSummary>("GET", `/api/inbox/conversations/${id}`),
  messages: (id: string) => request<MessageEntry[]>("GET", `/api/inbox/conversations/${id}/messages`),
  send: (id: string, body: string) => request<MessageEntry>("POST", `/api/inbox/conversations/${id}/messages`, { body }),
  start: (contactId: string, body: string) => request<{ conversationId: string }>("POST", "/api/inbox/conversations", { contactId, body }),
  update: (id: string, input: { starred?: boolean; archived?: boolean; read?: boolean; categoryIds?: string[] }) => request<ConversationSummary>("PATCH", `/api/inbox/conversations/${id}`, input),
  notes: (id: string) => request<ConversationNote[]>("GET", `/api/inbox/conversations/${id}/notes`),
  addNote: (id: string, body: string) => request<unknown>("POST", `/api/inbox/conversations/${id}/notes`, { body }),
  deleteNote: (id: string) => request<unknown>("DELETE", `/api/inbox/notes/${id}`),
  categories: () => request<{ id: string; name: string; count: number }[]>("GET", "/api/inbox/categories"),
  createCategory: (name: string) => request<{ id: string }>("POST", "/api/inbox/categories", { name }),
  deleteCategory: (id: string) => request<unknown>("DELETE", `/api/inbox/categories/${id}`),
  contactConversations: (contactId: string) => request<ConversationSummary[]>("GET", `/api/contacts/${contactId}/conversations`),

  templates: () => request<TemplateSummary[]>("GET", "/api/templates"),
  createTemplate: (input: { name: string; body: string; category?: string | null }) => request<{ id: string }>("POST", "/api/templates", input),
  updateTemplate: (id: string, input: { name?: string; body?: string; category?: string | null }) => request<unknown>("PATCH", `/api/templates/${id}`, input),
  deleteTemplate: (id: string) => request<unknown>("DELETE", `/api/templates/${id}`),

  numbers: () => request<PhoneNumberSummary[]>("GET", "/api/numbers"),
  addNumber: (number: string, label?: string) => request<{ id: string }>("POST", "/api/numbers", { number, label: label || null }),
  syncNumbers: () => request<{ found: number; added: number }>("POST", "/api/numbers/sync", {}),
  updateNumber: (id: string, input: { label?: string | null; isDefault?: true; status?: "active" | "inactive" }) => request<unknown>("PATCH", `/api/numbers/${id}`, input),
  deleteNumber: (id: string) => request<unknown>("DELETE", `/api/numbers/${id}`),
  status: () => request<MessagingStatus>("GET", "/api/messaging/status"),
  keywordReplies: () =>
    request<{ help: string | null; stop: string | null; start: string | null; defaults: { help: string; stop: string; start: string }; supportContact: string | null }>("GET", "/api/messaging/keyword-replies"),
  saveKeywordReplies: (input: { help: string | null; stop: string | null; start: string | null }) => request<unknown>("PUT", "/api/messaging/keyword-replies", input),
  simulateInbound: (from: string, text: string) => request<unknown>("POST", "/api/dev/inbound", { from, text }),
};
