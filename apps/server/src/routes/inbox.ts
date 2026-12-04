/** Inbox: conversations, messages, notes and categories. */
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  contactDisplayName,
  formatPhone,
  conversationQuerySchema,
  conversationUpdateSchema,
  nameSchema,
  noteInputSchema,
  sendMessageSchema,
  startConversationSchema,
  type ConversationNote,
  type ConversationSummary,
  type MessageEntry,
} from "@quickle/shared";
import {
  contacts,
  conversationCategories,
  conversationCategoryLinks,
  conversationNotes,
  conversations,
  messages,
  phoneNumbers,
  suppressions,
  type OrgTx,
} from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { UserError } from "../lib/errors.js";
import { idParam, inWorkspace } from "../lib/route.js";
import type { RequestSession } from "../app.js";
import { queueOutbound } from "../sms/messaging.js";

const PAGE = 50;

async function summaries(tx: OrgTx, where: SQL | undefined, limit = PAGE): Promise<ConversationSummary[]> {
  const rows = await tx
    .select({ c: conversations, contact: contacts, number: phoneNumbers.number, suppressed: sql<boolean>`${suppressions.id} is not null` })
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .innerJoin(phoneNumbers, eq(phoneNumbers.id, conversations.phoneNumberId))
    .leftJoin(suppressions, eq(suppressions.phone, contacts.phone))
    .where(where)
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
    .limit(limit);
  const ids = rows.map((r) => r.c.id);
  const cats = ids.length
    ? await tx
        .select({ conversationId: conversationCategoryLinks.conversationId, id: conversationCategories.id, name: conversationCategories.name })
        .from(conversationCategoryLinks)
        .innerJoin(conversationCategories, eq(conversationCategories.id, conversationCategoryLinks.categoryId))
        .where(inArray(conversationCategoryLinks.conversationId, ids))
        .orderBy(asc(conversationCategories.name))
    : [];
  return rows.map(({ c, contact, number, suppressed }) => ({
    id: c.id,
    contactId: contact.id,
    contactName: contactDisplayName(contact) === contact.phone && contact.phone ? formatPhone(contact.phone) : contactDisplayName(contact),
    contactPhone: contact.phone,
    consentStatus: contact.consentStatus,
    suppressed: !!suppressed,
    phoneNumber: number,
    phoneNumberId: c.phoneNumberId,
    unreadCount: c.unreadCount,
    starred: c.starred,
    archived: !!c.archivedAt,
    lastMessageAt: c.lastMessageAt.toISOString(),
    lastMessagePreview: c.lastMessagePreview,
    lastDirection: c.lastDirection,
    categories: cats.filter((x) => x.conversationId === c.id).map(({ id, name }) => ({ id, name })),
  }));
}

async function getOne(tx: OrgTx, id: string) {
  const [one] = await summaries(tx, eq(conversations.id, id), 1);
  if (!one) throw new UserError(404, "That conversation doesn't exist.");
  return one;
}

function toEntry(m: typeof messages.$inferSelect, s: RequestSession): MessageEntry {
  return {
    id: m.id,
    direction: m.direction,
    body: m.body,
    status: m.status,
    segments: m.segments,
    source: m.source,
    errorMessage: m.status === "failed" || m.status === "queued" ? m.errorMessage : null,
    sentByName: m.source === "auto_reply" ? "Automatic reply" : m.sentByUserId === s.userId ? s.user.name : null,
    createdAt: m.createdAt.toISOString(),
    deliveredAt: m.deliveredAt?.toISOString() ?? null,
  };
}

export async function inboxRoutes(app: FastifyInstance) {
  app.get("/api/inbox/conversations", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const q = conversationQuerySchema.parse(req.query ?? {});
      const parts: (SQL | undefined)[] = [isNull(contacts.deletedAt)];
      if (q.view === "archived") parts.push(isNotNull(conversations.archivedAt));
      else parts.push(isNull(conversations.archivedAt));
      if (q.view === "unread") parts.push(sql`${conversations.unreadCount} > 0`);
      if (q.view === "starred") parts.push(eq(conversations.starred, true));
      if (q.phoneNumberId) parts.push(eq(conversations.phoneNumberId, q.phoneNumberId));
      if (q.categoryId) {
        parts.push(sql`exists (select 1 from conversation_category_links l where l.conversation_id = conversations.id and l.category_id = ${q.categoryId}::uuid)`);
      }
      if (q.search) {
        const term = `%${q.search.replace(/[%_\\]/g, "\\$&")}%`;
        const digits = q.search.replace(/\D/g, "");
        parts.push(
          or(
            ilike(sql`coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, '') || ' ' || coalesce(${contacts.businessName}, '')`, term),
            digits.length >= 3 ? ilike(contacts.phone, `%${digits}%`) : undefined,
            ilike(conversations.lastMessagePreview, term),
          ),
        );
      }
      if (q.cursor) {
        const [at, id] = q.cursor.split("|");
        if (at && id && !Number.isNaN(Date.parse(at))) parts.push(sql`(${conversations.lastMessageAt}, ${conversations.id}) < (${at}::timestamptz, ${id}::uuid)`);
      }
      const list = await summaries(tx, and(...parts), PAGE + 1);
      const more = list.length > PAGE;
      const page = list.slice(0, PAGE);
      const last = page[page.length - 1];
      return { conversations: page, nextCursor: more && last ? `${last.lastMessageAt}|${last.id}` : null };
    }),
  );

  app.get("/api/inbox/counts", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const [row] = await tx
        .select({ conversations: sql<number>`count(*) filter (where ${conversations.unreadCount} > 0)::int`, messages: sql<number>`coalesce(sum(${conversations.unreadCount}), 0)::int` })
        .from(conversations)
        .innerJoin(contacts, eq(contacts.id, conversations.contactId))
        .where(and(isNull(conversations.archivedAt), isNull(contacts.deletedAt)));
      return { unreadConversations: row?.conversations ?? 0, unreadMessages: row?.messages ?? 0 };
    }),
  );

  app.get("/api/inbox/conversations/:id", async (req) => inWorkspace(app, req, (tx) => getOne(tx, idParam(req))));

  app.get("/api/inbox/conversations/:id/messages", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      await getOne(tx, id);
      const rows = await tx.select().from(messages).where(eq(messages.conversationId, id)).orderBy(desc(messages.createdAt)).limit(500);
      return rows.reverse().map((m) => toEntry(m, s));
    }),
  );

  app.post("/api/inbox/conversations/:id/messages", async (req, reply) => {
    const result = await inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const { body } = sendMessageSchema.parse(req.body);
      const [c] = await tx.select().from(conversations).where(eq(conversations.id, id));
      if (!c) throw new UserError(404, "That conversation doesn't exist.");
      const msg = await queueOutbound(tx, { orgId: s.orgId, contactId: c.contactId, phoneNumberId: c.phoneNumberId, body, source: "inbox", userId: s.userId });
      // Replying counts as reading.
      await tx.update(conversations).set({ unreadCount: 0 }).where(eq(conversations.id, id));
      return toEntry(msg, s);
    });
    app.messaging.kick();
    reply.code(201);
    return result;
  });

  /** Text a contact from their profile: opens (or reuses) their conversation. */
  app.post("/api/inbox/conversations", async (req, reply) => {
    const result = await inWorkspace(app, req, async (tx, s) => {
      const input = startConversationSchema.parse(req.body);
      const msg = await queueOutbound(tx, { orgId: s.orgId, contactId: input.contactId, phoneNumberId: input.phoneNumberId, body: input.body, source: "inbox", userId: s.userId });
      return { conversationId: msg.conversationId };
    });
    app.messaging.kick();
    reply.code(201);
    return result;
  });

  app.patch("/api/inbox/conversations/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const id = idParam(req);
      const input = conversationUpdateSchema.parse(req.body);
      const set: Partial<typeof conversations.$inferInsert> = {};
      if (input.starred !== undefined) set.starred = input.starred;
      if (input.archived !== undefined) set.archivedAt = input.archived ? new Date() : null;
      if (input.read !== undefined) set.unreadCount = input.read ? 0 : sql`greatest(${conversations.unreadCount}, 1)` as unknown as number;
      const [c] = Object.keys(set).length ? await tx.update(conversations).set(set).where(eq(conversations.id, id)).returning() : await tx.select().from(conversations).where(eq(conversations.id, id));
      if (!c) throw new UserError(404, "That conversation doesn't exist.");
      if (input.categoryIds) {
        const ids = [...new Set(input.categoryIds)];
        if (ids.length) {
          const found = await tx.select({ id: conversationCategories.id }).from(conversationCategories).where(inArray(conversationCategories.id, ids));
          if (found.length !== ids.length) throw new UserError(404, "One of those categories doesn't exist.");
        }
        await tx.delete(conversationCategoryLinks).where(eq(conversationCategoryLinks.conversationId, id));
        if (ids.length) await tx.insert(conversationCategoryLinks).values(ids.map((categoryId) => ({ orgId: c.orgId, conversationId: id, categoryId })));
      }
      return getOne(tx, id);
    }),
  );

  /* ------------------------------ Notes ------------------------------ */

  app.get("/api/inbox/conversations/:id/notes", async (req): Promise<ConversationNote[]> =>
    inWorkspace(app, req, async (tx, s) => {
      const rows = await tx.select().from(conversationNotes).where(eq(conversationNotes.conversationId, idParam(req))).orderBy(desc(conversationNotes.createdAt));
      return rows.map((n) => ({ id: n.id, body: n.body, authorName: n.authorUserId === s.userId ? s.user.name : null, createdAt: n.createdAt.toISOString() }));
    }),
  );

  app.post("/api/inbox/conversations/:id/notes", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const { body } = noteInputSchema.parse(req.body);
      const [c] = await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, id));
      if (!c) throw new UserError(404, "That conversation doesn't exist.");
      const [n] = await tx.insert(conversationNotes).values({ orgId: s.orgId, conversationId: id, body, authorUserId: s.userId }).returning();
      reply.code(201);
      return { id: n!.id };
    }),
  );

  app.delete("/api/inbox/notes/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const deleted = await tx.delete(conversationNotes).where(eq(conversationNotes.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That note doesn't exist.");
      return { ok: true };
    }),
  );

  /* ------------------------------ Categories ------------------------------ */

  app.get("/api/inbox/categories", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const rows = await tx
        .select({ id: conversationCategories.id, name: conversationCategories.name, count: sql<number>`(select count(*) from conversation_category_links l where l.category_id = conversation_categories.id)::int` })
        .from(conversationCategories)
        .orderBy(asc(conversationCategories.name));
      return rows;
    }),
  );

  app.post("/api/inbox/categories", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const { name } = z.object({ name: nameSchema }).parse(req.body);
      const [dupe] = await tx.select().from(conversationCategories).where(sql`lower(${conversationCategories.name}) = lower(${name})`);
      if (dupe) throw new UserError(409, "A category with that name already exists.");
      const [c] = await tx.insert(conversationCategories).values({ orgId: s.orgId, name }).returning();
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "inbox.category_created", entityType: "conversation_category", entityId: c!.id, details: { name } });
      reply.code(201);
      return { id: c!.id, name: c!.name, count: 0 };
    }),
  );

  app.patch("/api/inbox/categories/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const { name } = z.object({ name: nameSchema }).parse(req.body);
      const updated = await tx.update(conversationCategories).set({ name }).where(eq(conversationCategories.id, idParam(req))).returning();
      if (!updated.length) throw new UserError(404, "That category doesn't exist.");
      return { ok: true };
    }),
  );

  app.delete("/api/inbox/categories/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const deleted = await tx.delete(conversationCategories).where(eq(conversationCategories.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That category doesn't exist.");
      return { ok: true };
    }),
  );

  /** Conversations with one contact (for the contact profile). */
  app.get("/api/contacts/:id/conversations", async (req) => inWorkspace(app, req, (tx) => summaries(tx, eq(conversations.contactId, idParam(req)), 20)));
}
