import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Archive, ArchiveRestore, ArrowLeft, Check, CheckCheck, FileText, Inbox as InboxIcon, MailOpen, MessageSquarePlus, Search, Send, Star, StickyNote, Tag, Trash2, X } from "lucide-react";
import {
  INBOX_VIEWS,
  MESSAGE_STATUS_LABELS,
  countSegments,
  formatPhone,
  renderTemplate,
  type ConversationSummary,
  type InboxView,
  type MessageEntry,
} from "@quickle/shared";
import { inboxApi } from "../../lib/inbox-api";
import { meQuery } from "../../lib/query";
import { api } from "../../lib/api";
import { cn } from "../../lib/cn";
import { formatDateTime, timeAgo } from "../../lib/format";
import { Alert, Badge, Button, Dialog, EmptyState, ErrorState, Input, LoadingState, Menu, Popover, Select, Textarea, useToast } from "../../ui";
import { ContactLookup } from "../contacts/components";
import { crm } from "../../lib/crm-api";
import { TemplatesDialog } from "./TemplatesDialog";
import { SegmentCounter } from "./SegmentCounter";

export function InboxPage() {
  const { c: selectedId } = useSearch({ from: "/app/inbox" });
  const navigate = useNavigate();
  const [view, setView] = useState<InboxView>("all");
  const [categoryId, setCategoryId] = useState("");
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [composing, setComposing] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText.trim()), 250);
    return () => clearTimeout(t);
  }, [searchText]);

  const select = (id: string | undefined) => navigate({ to: "/inbox", search: id ? { c: id } : {} });
  const numbers = useQuery({ queryKey: ["numbers"], queryFn: inboxApi.numbers });
  const categories = useQuery({ queryKey: ["inbox", "categories"], queryFn: inboxApi.categories });

  const list = useInfiniteQuery({
    queryKey: ["inbox", "list", view, categoryId, search],
    queryFn: ({ pageParam }) => inboxApi.conversations({ view, categoryId: categoryId || undefined, search: search || undefined, cursor: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: 5000,
  });
  const conversations = list.data?.pages.flatMap((p) => p.conversations) ?? [];

  if (numbers.data && numbers.data.length === 0) {
    return (
      <>
        <h1 className="mb-6 text-2xl font-semibold tracking-tight">Inbox</h1>
        <EmptyState
          icon={<InboxIcon size={20} />}
          title="Add a phone number to start texting"
          description="Your inbox shows every text you send and receive. First add the Telnyx number you'll text from."
          action={
            <Link to="/numbers" className="inline-flex h-9 items-center rounded-md bg-ink px-4 text-sm font-medium text-paper hover:bg-ink-soft">
              Go to Numbers
            </Link>
          }
        />
      </>
    );
  }

  return (
    <div className="-mx-4 -my-6 flex h-[calc(100dvh-3.5rem)] overflow-hidden border-line bg-paper sm:-mx-8 sm:-my-10 lg:h-dvh">
      {/* Conversation list */}
      <section aria-label="Conversations" className={cn("flex w-full flex-col border-r border-line md:w-80 md:shrink-0 lg:w-96", selectedId && "hidden md:flex")}>
        <div className="flex items-center justify-between gap-2 px-4 pt-5 pb-3">
          <h1 className="text-xl font-semibold tracking-tight">Inbox</h1>
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setTemplatesOpen(true)} aria-label="Templates" title="Templates">
              <FileText size={15} />
            </Button>
            <Button size="sm" onClick={() => setComposing(true)}>
              <MessageSquarePlus size={14} /> New
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-2 px-4 pb-3">
          <div className="relative">
            <Search size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
            <Input aria-label="Search conversations" placeholder="Search name, number or text" className="h-8 pl-8 text-sm" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
          </div>
          <div className="flex items-center gap-1">
            <div role="tablist" aria-label="Show" className="flex flex-1 gap-0.5">
              {(Object.keys(INBOX_VIEWS) as InboxView[]).map((v) => (
                <button
                  key={v}
                  role="tab"
                  aria-selected={view === v}
                  onClick={() => setView(v)}
                  className={cn("rounded px-2 py-1 text-xs font-medium", view === v ? "bg-ink text-paper" : "text-muted hover:bg-hover hover:text-ink")}
                >
                  {INBOX_VIEWS[v]}
                </button>
              ))}
            </div>
            {!!categories.data?.length && (
              <Select aria-label="Category" className="h-7 w-28 text-xs" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Any category</option>
                {categories.data.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-line">
          {list.isPending ? (
            <LoadingState />
          ) : list.isError ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : conversations.length === 0 ? (
            <p className="px-6 py-12 text-center text-sm text-muted">{search ? "No conversations match." : view === "all" ? "No conversations yet. Texts you send and receive show up here." : `Nothing in ${INBOX_VIEWS[view]}.`}</p>
          ) : (
            <ul>
              {conversations.map((c) => (
                <ConversationRow key={c.id} c={c} active={c.id === selectedId} onClick={() => select(c.id)} />
              ))}
              {list.hasNextPage && (
                <li className="p-3 text-center">
                  <Button size="sm" variant="ghost" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
                    Load more
                  </Button>
                </li>
              )}
            </ul>
          )}
        </div>
      </section>

      {/* Thread */}
      <section aria-label="Conversation" className={cn("min-w-0 flex-1 flex-col", selectedId ? "flex" : "hidden md:flex")}>
        {selectedId ? (
          <Thread key={selectedId} id={selectedId} onBack={() => select(undefined)} categories={categories.data ?? []} />
        ) : (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted">Choose a conversation, or start a new one.</div>
        )}
      </section>

      <NewMessageDialog open={composing} onOpenChange={setComposing} onStarted={(id) => select(id)} />
      <TemplatesDialog open={templatesOpen} onOpenChange={setTemplatesOpen} />
    </div>
  );
}

function ConversationRow({ c, active, onClick }: { c: ConversationSummary; active: boolean; onClick: () => void }) {
  const unread = c.unreadCount > 0;
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? "true" : undefined}
        className={cn("flex w-full gap-3 border-b border-line px-4 py-3 text-left", active ? "bg-hover" : "hover:bg-hover/60")}
      >
        <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", unread ? "bg-ink" : "bg-transparent")} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={cn("truncate text-sm", unread ? "font-semibold" : "font-medium")}>{c.contactName}</span>
            <span className="shrink-0 text-xs text-muted">{timeAgo(c.lastMessageAt)}</span>
          </span>
          <span className={cn("mt-0.5 line-clamp-2 text-sm", unread ? "text-ink" : "text-muted")}>
            {c.lastDirection === "outbound" && <span className="text-muted">You: </span>}
            {c.lastMessagePreview}
          </span>
          {(c.starred || c.categories.length > 0 || c.suppressed || unread) && (
            <span className="mt-1 flex flex-wrap items-center gap-1">
              {unread && <span className="sr-only">{c.unreadCount} unread</span>}
              {c.starred && <Star size={12} className="fill-ink text-ink" aria-label="Starred" />}
              {c.suppressed && <Badge tone="danger">Opted out</Badge>}
              {c.categories.map((cat) => (
                <span key={cat.id} className="rounded border border-line px-1 text-[11px] text-muted">
                  {cat.name}
                </span>
              ))}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function StatusLine({ m }: { m: MessageEntry }) {
  const icon = m.status === "delivered" ? <CheckCheck size={12} /> : m.status === "sent" || m.status === "delivery_unconfirmed" ? <Check size={12} /> : m.status === "failed" || m.status === "blocked" ? <AlertCircle size={12} /> : null;
  return (
    <span className={cn("inline-flex items-center gap-1", (m.status === "failed" || m.status === "blocked") && "text-danger")}>
      {icon}
      {MESSAGE_STATUS_LABELS[m.status]}
    </span>
  );
}

function Thread({ id, onBack, categories }: { id: string; onBack: () => void; categories: { id: string; name: string }[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const conv = useQuery({ queryKey: ["inbox", "conversation", id], queryFn: () => inboxApi.conversation(id), refetchInterval: 5000 });
  const msgs = useQuery({ queryKey: ["inbox", "messages", id], queryFn: () => inboxApi.messages(id), refetchInterval: 4000 });
  const [notesOpen, setNotesOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const count = msgs.data?.length ?? 0;

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [count]);

  // Opening a conversation marks it read.
  const unread = conv.data?.unreadCount ?? 0;
  useEffect(() => {
    if (unread > 0) {
      void inboxApi.update(id, { read: true }).then(() => refresh());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, unread]);

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: ["inbox"] })]);
  }

  async function update(input: Parameters<typeof inboxApi.update>[1], msg?: string) {
    try {
      qc.setQueryData(["inbox", "conversation", id], await inboxApi.update(id, input));
      await refresh();
      if (msg) toast.success(msg);
    } catch (err) {
      toast.error(err);
    }
  }

  if (conv.isPending) return <LoadingState />;
  if (conv.isError) return <ErrorState message={conv.error.message} onRetry={() => conv.refetch()} />;
  const c = conv.data;
  const catIds = c.categories.map((x) => x.id);

  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-line px-4 py-3">
          <button type="button" onClick={onBack} aria-label="Back to conversations" className="rounded p-1 text-muted hover:bg-hover hover:text-ink md:hidden">
            <ArrowLeft size={18} />
          </button>
          <div className="min-w-0 flex-1">
            <Link to="/contacts/$contactId" params={{ contactId: c.contactId }} className="block truncate font-semibold hover:underline">
              {c.contactName}
            </Link>
            <p className="truncate text-xs text-muted">
              {c.contactPhone ? formatPhone(c.contactPhone) : ""} · via {formatPhone(c.phoneNumber)}
            </p>
          </div>
          <Button size="sm" variant="ghost" aria-label={c.starred ? "Unstar" : "Star"} aria-pressed={c.starred} onClick={() => update({ starred: !c.starred })}>
            <Star size={16} className={cn(c.starred && "fill-ink")} />
          </Button>
          <Popover
            align="end"
            className="w-56 p-2"
            trigger={
              <Button size="sm" variant="ghost" aria-label="Categories">
                <Tag size={16} />
              </Button>
            }
          >
            <CategoryPicker
              categories={categories}
              value={catIds}
              onChange={(ids) => update({ categoryIds: ids })}
            />
          </Popover>
          <Button size="sm" variant="ghost" aria-label={c.archived ? "Move to inbox" : "Archive"} onClick={() => update({ archived: !c.archived }, c.archived ? "Moved back to the inbox." : "Archived.")}>
            {c.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
          </Button>
          <Menu
            trigger={
              <Button size="sm" variant="ghost" aria-label="More" className="hidden sm:inline-flex">
                <MailOpen size={16} />
              </Button>
            }
            items={[{ label: "Mark as unread", onSelect: () => update({ read: false }) }]}
          />
          <Button size="sm" variant={notesOpen ? "secondary" : "ghost"} aria-label="Notes" aria-pressed={notesOpen} onClick={() => setNotesOpen((o) => !o)}>
            <StickyNote size={16} />
          </Button>
        </header>
        {c.categories.length > 0 && (
          <div className="flex flex-wrap gap-1 border-b border-line px-4 py-1.5">
            {c.categories.map((cat) => (
              <span key={cat.id} className="inline-flex items-center gap-1 rounded border border-line px-1.5 text-xs">
                {cat.name}
                <button type="button" aria-label={`Remove category ${cat.name}`} className="text-muted hover:text-ink" onClick={() => update({ categoryIds: catIds.filter((x) => x !== cat.id) })}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto bg-canvas px-4 py-4">
          {msgs.isPending ? (
            <LoadingState />
          ) : msgs.isError ? (
            <ErrorState message={msgs.error.message} onRetry={() => msgs.refetch()} />
          ) : (
            <ol className="flex flex-col gap-2">
              {msgs.data.map((m, i) => {
                const prev = msgs.data[i - 1];
                const showTime = !prev || new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() > 30 * 60_000;
                const out = m.direction === "outbound";
                return (
                  <li key={m.id} className="flex flex-col">
                    {showTime && <span className="my-2 self-center text-xs text-muted">{formatDateTime(m.createdAt)}</span>}
                    <div className={cn("max-w-[80%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap break-words", out ? "self-end rounded-br-md bg-ink text-paper" : "self-start rounded-bl-md border border-line bg-paper")}>{m.body}</div>
                    {out && (
                      <span className="mt-0.5 self-end text-[11px] text-muted" title={formatDateTime(m.createdAt)}>
                        {m.sentByName === "Automatic reply" && "Automatic reply · "}
                        <StatusLine m={m} />
                        {m.segments > 1 && ` · ${m.segments} segments`}
                      </span>
                    )}
                    {out && m.errorMessage && <span className="self-end text-[11px] text-danger">{m.errorMessage}</span>}
                  </li>
                );
              })}
            </ol>
          )}
          <div ref={bottom} />
        </div>

        {c.suppressed || c.consentStatus === "opted_out" ? (
          <div className="border-t border-line px-4 py-3">
            <Alert tone="warning">This contact opted out of texts. Quickle won't send them anything unless they reply START.</Alert>
          </div>
        ) : (
          <Composer conversation={c} onSent={refresh} />
        )}
      </div>
      {notesOpen && <NotesPanel conversationId={id} onClose={() => setNotesOpen(false)} />}
    </div>
  );
}

function CategoryPicker({ categories, value, onChange }: { categories: { id: string; name: string }[]; value: string[]; onChange: (ids: string[]) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  return (
    <div className="flex flex-col gap-1">
      {categories.map((cat) => {
        const on = value.includes(cat.id);
        return (
          <button key={cat.id} type="button" onClick={() => onChange(on ? value.filter((v) => v !== cat.id) : [...value, cat.id])} className="flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-hover">
            <span className={cn("flex size-4 items-center justify-center rounded border", on ? "border-ink bg-ink text-paper" : "border-line-strong")}>{on && <Check size={11} />}</span>
            {cat.name}
          </button>
        );
      })}
      <form
        className="mt-1 flex gap-1"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          try {
            const { id } = await inboxApi.createCategory(name.trim());
            await qc.invalidateQueries({ queryKey: ["inbox", "categories"] });
            onChange([...value, id]);
            setName("");
          } catch (err) {
            toast.error(err);
          }
        }}
      >
        <Input aria-label="New category" placeholder="New category" className="h-8 text-sm" value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" size="sm" variant="secondary" disabled={!name.trim()}>
          Add
        </Button>
      </form>
    </div>
  );
}

export function TemplatePicker({ onPick }: { onPick: (body: string) => void }) {
  const templates = useQuery({ queryKey: ["templates"], queryFn: inboxApi.templates });
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="start"
      className="w-72 p-1"
      trigger={
        <Button size="sm" variant="ghost" aria-label="Insert a template">
          <FileText size={15} /> <span className="hidden sm:inline">Template</span>
        </Button>
      }
    >
      {!templates.data?.length ? (
        <p className="px-3 py-2 text-sm text-muted">No templates yet. Create them with the template button above the conversation list.</p>
      ) : (
        <ul className="max-h-72 overflow-y-auto">
          {templates.data.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                className="flex w-full flex-col rounded px-3 py-2 text-left hover:bg-hover"
                onClick={() => {
                  onPick(t.body);
                  setOpen(false);
                }}
              >
                <span className="text-sm font-medium">{t.name}</span>
                <span className="line-clamp-2 text-xs text-muted">{t.body}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}

function Composer({ conversation, onSent }: { conversation: ConversationSummary; onSent: () => Promise<unknown> }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data: me } = useQuery({ ...meQuery, queryFn: api.me });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function insertTemplate(body: string) {
    // Fill merge fields with this contact's details.
    const contact = await crm.contact(conversation.contactId).catch(() => null);
    setText((t) => (t ? `${t} ` : "") + renderTemplate(body, { firstName: contact?.firstName, lastName: contact?.lastName, businessName: contact?.businessName, myBusiness: me?.workspace.name }));
  }

  async function send() {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    try {
      await inboxApi.send(conversation.id, body);
      setText("");
      await qc.invalidateQueries({ queryKey: ["inbox", "messages", conversation.id] });
      await onSent();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-2 border-t border-line px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Textarea
        aria-label="Message"
        placeholder="Write a text…"
        title="Enter sends. Shift+Enter starts a new line."
        rows={2}
        className="min-h-16 resize-none"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="flex items-center gap-2">
        <TemplatePicker onPick={(b) => void insertTemplate(b)} />
        <span className="flex-1" />
        <SegmentCounter text={text} />
        <Button type="submit" size="sm" loading={busy} disabled={!text.trim()}>
          <Send size={14} /> Send
        </Button>
      </div>
    </form>
  );
}

function NotesPanel({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const notes = useQuery({ queryKey: ["inbox", "notes", conversationId], queryFn: () => inboxApi.notes(conversationId) });
  const [body, setBody] = useState("");
  return (
    <aside aria-label="Notes" className="absolute inset-0 z-10 flex flex-col bg-paper md:static md:w-72 md:border-l md:border-line">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="text-sm font-semibold">Notes</h2>
        <button type="button" aria-label="Close notes" className="rounded p-1 text-muted hover:bg-hover" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <p className="px-4 pt-3 text-xs text-muted">Only you see notes. They're never sent.</p>
      <form
        className="flex flex-col gap-2 px-4 py-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!body.trim()) return;
          try {
            await inboxApi.addNote(conversationId, body);
            setBody("");
            await qc.invalidateQueries({ queryKey: ["inbox", "notes", conversationId] });
          } catch (err) {
            toast.error(err);
          }
        }}
      >
        <Textarea aria-label="New note" rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a note" />
        <Button type="submit" size="sm" variant="secondary" className="self-end" disabled={!body.trim()}>
          Add note
        </Button>
      </form>
      <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto border-t border-line">
        {notes.data?.map((n) => (
          <li key={n.id} className="group px-4 py-3">
            <p className="text-sm whitespace-pre-wrap">{n.body}</p>
            <div className="mt-1 flex items-center justify-between text-xs text-muted">
              {formatDateTime(n.createdAt)}
              <button
                type="button"
                aria-label="Delete note"
                className="rounded p-1 hover:bg-hover hover:text-danger"
                onClick={async () => {
                  await inboxApi.deleteNote(n.id).catch(toast.error);
                  await qc.invalidateQueries({ queryKey: ["inbox", "notes", conversationId] });
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function NewMessageDialog({ open, onOpenChange, onStarted }: { open: boolean; onOpenChange: (o: boolean) => void; onStarted: (id: string) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [contact, setContact] = useState<{ id: string; name: string } | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setContact(null);
      setText("");
    }
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New text"
      footer={
        contact && (
          <>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              loading={busy}
              disabled={!text.trim()}
              onClick={async () => {
                setBusy(true);
                try {
                  const { conversationId } = await inboxApi.start(contact.id, text.trim());
                  await qc.invalidateQueries({ queryKey: ["inbox"] });
                  onOpenChange(false);
                  onStarted(conversationId);
                } catch (err) {
                  toast.error(err);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Send size={14} /> Send
            </Button>
          </>
        )
      }
    >
      {!contact ? (
        <ContactLookup onPick={setContact} placeholder="Who do you want to text?" />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-sm">
            {contact.name}
            <Button size="sm" variant="ghost" onClick={() => setContact(null)}>
              Change
            </Button>
          </div>
          <Textarea aria-label="Message" autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="text-right">
            <SegmentCounter text={text} />
          </div>
        </div>
      )}
    </Dialog>
  );
}
