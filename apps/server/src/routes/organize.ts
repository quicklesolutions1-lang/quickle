/** Tags, lists (static and smart) and custom field definitions. */
import type { FastifyInstance } from "fastify";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  contactFilterSchema,
  customFieldInputSchema,
  customFieldUpdateSchema,
  listInputSchema,
  listUpdateSchema,
  tagInputSchema,
  type ContactFilter,
  type ListSummary,
  type TagSummary,
} from "@quickle/shared";
import { contactTags, contacts, customFieldDefinitions, lists, tags, type OrgTx } from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { contactWhere } from "../lib/contact-filter.js";
import { getFieldDefs } from "../lib/contacts.js";
import { UserError } from "../lib/errors.js";
import { idParam, inWorkspace } from "../lib/route.js";

function uniqueViolation(err: unknown) {
  const e = err as { code?: string; cause?: { code?: string } };
  return (e.cause?.code ?? e.code) === "23505";
}

async function listCount(tx: OrgTx, list: typeof lists.$inferSelect, userId: string) {
  const where = await contactWhere(tx, { listId: list.id }, userId);
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(contacts).where(where);
  return row?.n ?? 0;
}

function slugKey(label: string) {
  return (
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "field"
  );
}

export async function organizeRoutes(app: FastifyInstance) {
  /* ------------------------------ Tags ------------------------------ */

  app.get("/api/tags", async (req): Promise<TagSummary[]> =>
    inWorkspace(app, req, async (tx) => {
      const rows = await tx
        .select({
          id: tags.id,
          name: tags.name,
          contactCount: sql<number>`(select count(*)::int from ${contactTags} ct join ${contacts} c on c.id = ct.contact_id where ct.tag_id = tags.id and c.deleted_at is null)`,
        })
        .from(tags)
        .orderBy(asc(sql`lower(${tags.name})`));
      return rows;
    }),
  );

  app.post("/api/tags", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const { name } = tagInputSchema.parse(req.body);
      const [existing] = await tx.select().from(tags).where(sql`lower(${tags.name}) = ${name.toLowerCase()}`);
      if (existing) return { id: existing.id, name: existing.name, contactCount: 0 };
      const [tag] = await tx.insert(tags).values({ orgId: s.orgId, name }).returning();
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "tag.created", entityType: "tag", entityId: tag!.id, details: { name } });
      reply.code(201);
      return { id: tag!.id, name: tag!.name, contactCount: 0 };
    }),
  );

  app.patch("/api/tags/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const { name } = tagInputSchema.parse(req.body);
      try {
        const updated = await tx.update(tags).set({ name }).where(eq(tags.id, idParam(req))).returning();
        if (!updated.length) throw new UserError(404, "That tag doesn't exist.");
      } catch (err) {
        if (uniqueViolation(err)) throw new UserError(409, "There's already a tag with that name.");
        throw err;
      }
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "tag.renamed", entityType: "tag", entityId: idParam(req), details: { name } });
      return { ok: true };
    }),
  );

  app.delete("/api/tags/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const deleted = await tx.delete(tags).where(eq(tags.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That tag doesn't exist.");
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "tag.deleted", entityType: "tag", entityId: idParam(req), details: { name: deleted[0]!.name } });
      return { ok: true };
    }),
  );

  /* ------------------------------ Lists ------------------------------ */

  app.get("/api/lists", async (req): Promise<ListSummary[]> =>
    inWorkspace(app, req, async (tx, s) => {
      const rows = await tx.select().from(lists).orderBy(asc(sql`lower(${lists.name})`));
      const out: ListSummary[] = [];
      for (const l of rows) {
        out.push({
          id: l.id,
          name: l.name,
          kind: l.kind,
          filter: (l.filter as ContactFilter | null) ?? null,
          contactCount: await listCount(tx, l, s.userId).catch(() => 0),
          createdAt: l.createdAt.toISOString(),
        });
      }
      return out;
    }),
  );

  app.post("/api/lists", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const input = listInputSchema.parse(req.body);
      const filter = input.kind === "smart" ? cleanSmartFilter(input.filter ?? {}) : null;
      if (filter?.listId) await assertNotSmart(tx, String(filter.listId));
      try {
        const [list] = await tx.insert(lists).values({ orgId: s.orgId, name: input.name, kind: input.kind, filter }).returning();
        await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "list.created", entityType: "list", entityId: list!.id, details: { name: input.name, kind: input.kind } });
        reply.code(201);
        return { id: list!.id };
      } catch (err) {
        if (uniqueViolation(err)) throw new UserError(409, "There's already a list with that name.");
        throw err;
      }
    }),
  );

  app.patch("/api/lists/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const input = listUpdateSchema.parse(req.body);
      const [list] = await tx.select().from(lists).where(eq(lists.id, id));
      if (!list) throw new UserError(404, "That list doesn't exist.");
      const set: Partial<typeof lists.$inferInsert> = {};
      if (input.name) set.name = input.name;
      if (input.filter) {
        if (list.kind !== "smart") throw new UserError(400, "Only smart lists have a filter.");
        set.filter = cleanSmartFilter(input.filter);
        if (set.filter.listId) await assertNotSmart(tx, set.filter.listId as string, id);
      }
      try {
        await tx.update(lists).set(set).where(eq(lists.id, id));
      } catch (err) {
        if (uniqueViolation(err)) throw new UserError(409, "There's already a list with that name.");
        throw err;
      }
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "list.updated", entityType: "list", entityId: id });
      return { ok: true };
    }),
  );

  app.delete("/api/lists/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const deleted = await tx.delete(lists).where(eq(lists.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That list doesn't exist.");
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "list.deleted", entityType: "list", entityId: idParam(req), details: { name: deleted[0]!.name } });
      return { ok: true };
    }),
  );

  /* --------------------------- Custom fields --------------------------- */

  app.get("/api/custom-fields", async (req) => inWorkspace(app, req, (tx) => getFieldDefs(tx)));

  app.post("/api/custom-fields", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const input = customFieldInputSchema.parse(req.body);
      const options = input.type === "dropdown" ? [...new Set(input.options ?? [])] : [];
      if (input.type === "dropdown" && options.length === 0) throw new UserError(400, "Add at least one choice for a dropdown.");
      const existing = await getFieldDefs(tx);
      if (existing.length >= 100) throw new UserError(400, "You can have up to 100 custom fields.");
      if (existing.some((d) => d.label.toLowerCase() === input.label.toLowerCase())) throw new UserError(409, "There's already a field with that label.");
      let key = slugKey(input.label);
      for (let n = 2; existing.some((d) => d.key === key); n++) key = `${slugKey(input.label)}_${n}`;
      const [def] = await tx
        .insert(customFieldDefinitions)
        .values({ orgId: s.orgId, key, label: input.label, type: input.type, options, position: existing.length })
        .returning();
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "custom_field.created", entityType: "custom_field", entityId: def!.id, details: { label: input.label, type: input.type } });
      reply.code(201);
      return { id: def!.id };
    }),
  );

  app.patch("/api/custom-fields/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const input = customFieldUpdateSchema.parse(req.body);
      const [def] = await tx.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.id, id));
      if (!def) throw new UserError(404, "That field doesn't exist.");
      if (input.options && def.type !== "dropdown") throw new UserError(400, "Only dropdown fields have choices.");
      if (input.options && input.options.length === 0) throw new UserError(400, "A dropdown needs at least one choice.");
      await tx
        .update(customFieldDefinitions)
        .set({
          ...(input.label ? { label: input.label } : {}),
          ...(input.options ? { options: [...new Set(input.options)] } : {}),
          ...(input.position !== undefined ? { position: input.position } : {}),
        })
        .where(eq(customFieldDefinitions.id, id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "custom_field.updated", entityType: "custom_field", entityId: id });
      return { ok: true };
    }),
  );

  app.delete("/api/custom-fields/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const deleted = await tx.delete(customFieldDefinitions).where(eq(customFieldDefinitions.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That field doesn't exist.");
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "custom_field.deleted", entityType: "custom_field", entityId: idParam(req), details: { label: deleted[0]!.label } });
      return { ok: true };
    }),
  );

  /** Distinct "source" values, for the filter dropdown. */
  app.get("/api/contacts/sources", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const rows = await tx
        .selectDistinct({ source: contacts.source })
        .from(contacts)
        .where(and(isNull(contacts.deletedAt), sql`${contacts.source} is not null`))
        .orderBy(asc(contacts.source))
        .limit(200);
      return rows.map((r) => r.source as string);
    }),
  );

}

/** A smart list stores only what defines the audience. */
function cleanSmartFilter(filter: ContactFilter): Record<string, unknown> {
  const parsed = contactFilterSchema.parse(filter);
  const { deleted: _deleted, ...rest } = parsed;
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0)));
}

async function assertNotSmart(tx: OrgTx, listId: string, selfId?: string) {
  if (listId === selfId) throw new UserError(400, "A list can't be based on itself.");
  const [l] = await tx.select().from(lists).where(eq(lists.id, listId));
  if (!l) throw new UserError(404, "That list doesn't exist.");
  if (l.kind === "smart") throw new UserError(400, "A smart list can't be based on another smart list.");
}
