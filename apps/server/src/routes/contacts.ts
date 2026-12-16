import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  bulkActionSchema,
  consentInputSchema,
  contactDisplayName,
  createContactSchema,
  listContactsSchema,
  noteInputSchema,
  updateContactSchema,
  type ConsentEntry,
  type ContactPage,
  type ContactSort,
  type NoteEntry,
  type TimelineEntry,
} from "@quickle/shared";
import {
  activityLogs,
  consentRecords,
  contactNotes,
  contactPipelineEntries,
  contactTags,
  contacts,
  listMembers,
  pipelineStages,
  suppressions,
  type OrgTx,
} from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { contactWhere } from "../lib/contact-filter.js";
import { logContactEvents } from "../lib/contact-events.js";
import { addTags, addToList, getContactRow, getFieldDefs, loadDetail, resolveSelection, toSummaries, writeCustomValues } from "../lib/contacts.js";
import { UserError } from "../lib/errors.js";
import { idParam, inWorkspace } from "../lib/route.js";

const ORDER: Record<ContactSort, SQL[]> = {
  last_activity: [desc(contacts.lastActivityAt), desc(contacts.id)],
  created_desc: [desc(contacts.createdAt), desc(contacts.id)],
  created_asc: [asc(contacts.createdAt), asc(contacts.id)],
  name: [
    asc(sql`lower(coalesce(nullif(trim(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, '')), ''), ${contacts.businessName}, ${contacts.email}, ${contacts.phone}))`),
    asc(contacts.id),
  ],
  business: [sql`lower(${contacts.businessName}) asc nulls last`, asc(contacts.id)],
};

function phoneTaken(err: unknown) {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const code = e.cause?.code ?? e.code;
  const constraint = e.cause?.constraint ?? e.constraint;
  return code === "23505" && constraint === "contacts_org_phone_uq";
}

/** Apply consent changes and keep the cached status on the contact in step. */
export async function recordConsent(
  tx: OrgTx,
  orgId: string,
  userId: string | null,
  contactIds: string[],
  entry: { status: "opted_in" | "opted_out"; method: (typeof consentRecords.$inferInsert)["method"]; source?: string | null; wording?: string | null; evidence?: string | null },
) {
  for (let i = 0; i < contactIds.length; i += 5000) {
    const chunk = contactIds.slice(i, i + 5000);
    await tx.insert(consentRecords).values(
      chunk.map((contactId) => ({
        orgId,
        contactId,
        status: entry.status,
        method: entry.method,
        source: entry.source ?? null,
        wording: entry.wording ?? null,
        evidence: entry.evidence ?? null,
        recordedByUserId: userId,
      })),
    );
    await tx.update(contacts).set({ consentStatus: entry.status }).where(inArray(contacts.id, chunk));
    // Keep the do-not-text list in step: opting out adds the number, opting in removes it.
    const phones = (await tx.select({ phone: contacts.phone }).from(contacts).where(inArray(contacts.id, chunk))).map((r) => r.phone).filter((p): p is string => !!p);
    if (phones.length) {
      if (entry.status === "opted_out") {
        await tx
          .insert(suppressions)
          .values(phones.map((phone) => ({ orgId, phone, reason: entry.method === "stop_keyword" ? ("stop" as const) : ("manual" as const) })))
          .onConflictDoNothing();
      } else {
        await tx.delete(suppressions).where(inArray(suppressions.phone, phones));
      }
    }
  }
  await logContactEvents(tx, orgId, userId, contactIds, `contact.consent_${entry.status}`, { method: entry.method });
}

export async function contactRoutes(app: FastifyInstance) {
  /** Search, filter, sort and page through contacts. (POST because filters can be long.) */
  app.post("/api/contacts/search", async (req): Promise<ContactPage> =>
    inWorkspace(app, req, async (tx, s) => {
      const q = listContactsSchema.parse(req.body ?? {});
      const where = await contactWhere(tx, q.filter, s.userId);
      const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(contacts).where(where);
      const rows = await tx
        .select()
        .from(contacts)
        .where(where)
        .orderBy(...ORDER[q.sort])
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      return { contacts: await toSummaries(tx, rows, s.userId), total: count?.n ?? 0, page: q.page, pageSize: q.pageSize };
    }),
  );

  app.post("/api/contacts", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const input = createContactSchema.parse(req.body);
      const { customFields, tagIds, ...fields } = input;
      let row;
      try {
        [row] = await tx
          .insert(contacts)
          .values({ ...fields, orgId: s.orgId, source: fields.source ?? "Added by hand" })
          .returning();
      } catch (err) {
        if (phoneTaken(err)) throw new UserError(409, "A contact with that phone number already exists.");
        throw err;
      }
      if (!row) throw new Error("insert failed");
      if (customFields) await writeCustomValues(tx, s.orgId, row.id, customFields);
      await logContactEvents(tx, s.orgId, s.userId, [row.id], "contact.created");
      if (tagIds?.length) {
        await addTags(tx, s.orgId, [row.id], tagIds);
        await logContactEvents(tx, s.orgId, s.userId, [row.id], "contact.tagged", { tagIds }, { touch: false });
      }
      reply.code(201);
      return loadDetail(tx, row.id, s.userId);
    }),
  );

  app.get("/api/contacts/:id", async (req) => inWorkspace(app, req, (tx, s) => loadDetail(tx, idParam(req), s.userId)));

  app.patch("/api/contacts/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      await getContactRow(tx, id);
      const { customFields, ...fields } = updateContactSchema.parse(req.body);
      const changed = Object.keys(fields);
      if (changed.length) {
        try {
          await tx.update(contacts).set(fields).where(eq(contacts.id, id));
        } catch (err) {
          if (phoneTaken(err)) throw new UserError(409, "Another contact already has that phone number.");
          throw err;
        }
      }
      if (customFields) await writeCustomValues(tx, s.orgId, id, customFields);
      await logContactEvents(tx, s.orgId, s.userId, [id], "contact.updated", {
        fields: [...changed, ...Object.keys(customFields ?? {}).map(() => "custom field")],
      }, { touch: false });
      return loadDetail(tx, id, s.userId);
    }),
  );

  /** Moves the contact to "Recently deleted" (it can be restored). */
  app.delete("/api/contacts/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      await getContactRow(tx, id);
      await tx.update(contacts).set({ deletedAt: sql`now()` }).where(eq(contacts.id, id));
      await logContactEvents(tx, s.orgId, s.userId, [id], "contact.deleted", {}, { touch: false });
      return { ok: true };
    }),
  );

  app.post("/api/contacts/:id/restore", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const row = await getContactRow(tx, id, { includeDeleted: true });
      if (!row.deletedAt) return loadDetail(tx, id, s.userId);
      try {
        await tx.update(contacts).set({ deletedAt: null }).where(eq(contacts.id, id));
      } catch (err) {
        if (phoneTaken(err)) throw new UserError(409, "Another contact now has this phone number, so this one can't be restored.");
        throw err;
      }
      await logContactEvents(tx, s.orgId, s.userId, [id], "contact.restored", {}, { touch: false });
      return loadDetail(tx, id, s.userId);
    }),
  );

  /** One change applied to many contacts. */
  app.post("/api/contacts/bulk", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const { selection, action } = bulkActionSchema.parse(req.body);
      const ids = await resolveSelection(tx, selection, s.userId, { deleted: action.type === "restore" });
      if (ids.length === 0) return { affected: 0 };

      const chunks = (size = 5000) => Array.from({ length: Math.ceil(ids.length / size) }, (_, i) => ids.slice(i * size, (i + 1) * size));

      switch (action.type) {
        case "add_tags":
          await addTags(tx, s.orgId, ids, action.tagIds);
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.tagged", { tagIds: action.tagIds }, { touch: false });
          break;
        case "remove_tags":
          for (const c of chunks()) await tx.delete(contactTags).where(and(inArray(contactTags.contactId, c), inArray(contactTags.tagId, action.tagIds)));
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.untagged", { tagIds: action.tagIds }, { touch: false });
          break;
        case "add_to_list":
          await addToList(tx, s.orgId, ids, action.listId);
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.list_added", { listId: action.listId }, { touch: false });
          break;
        case "remove_from_list":
          for (const c of chunks()) await tx.delete(listMembers).where(and(eq(listMembers.listId, action.listId), inArray(listMembers.contactId, c)));
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.list_removed", { listId: action.listId }, { touch: false });
          break;
        case "assign":
          for (const c of chunks()) await tx.update(contacts).set({ assignedUserId: action.toMe ? s.userId : null }).where(inArray(contacts.id, c));
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.assigned", { toMe: action.toMe }, { touch: false });
          break;
        case "set_field":
          for (const c of chunks()) await tx.update(contacts).set({ [action.field]: action.value || null }).where(inArray(contacts.id, c));
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.updated", { fields: [action.field] }, { touch: false });
          break;
        case "set_custom_field": {
          const defs = await getFieldDefs(tx);
          for (const id of ids) await writeCustomValues(tx, s.orgId, id, { [action.fieldId]: action.value }, defs);
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.updated", { fields: ["custom field"] }, { touch: false });
          break;
        }
        case "set_stage": {
          const [stage] = await tx.select().from(pipelineStages).where(and(eq(pipelineStages.id, action.stageId), eq(pipelineStages.pipelineId, action.pipelineId)));
          if (!stage) throw new UserError(404, "That pipeline stage doesn't exist.");
          for (const c of chunks()) {
            await tx
              .insert(contactPipelineEntries)
              .values(c.map((contactId) => ({ orgId: s.orgId, contactId, pipelineId: stage.pipelineId, stageId: stage.id, position: 0 })))
              .onConflictDoUpdate({
                target: [contactPipelineEntries.contactId, contactPipelineEntries.pipelineId],
                set: { stageId: stage.id, updatedAt: sql`now()` },
              });
          }
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.stage_changed", { stage: stage.name, stageId: stage.id, pipelineId: stage.pipelineId });
          break;
        }
        case "record_consent":
          await recordConsent(tx, s.orgId, s.userId, ids, {
            status: "opted_in",
            method: action.method,
            source: "Bulk update",
            wording: action.wording,
            evidence: action.evidence,
          });
          break;
        case "delete":
          for (const c of chunks()) await tx.update(contacts).set({ deletedAt: sql`now()` }).where(inArray(contacts.id, c));
          await logContactEvents(tx, s.orgId, s.userId, ids, "contact.deleted", {}, { touch: false });
          break;
        case "restore": {
          // Skip any whose phone number now belongs to another live contact.
          const blocked = await tx.execute<{ id: string }>(sql`
            select d.id from contacts d
            where d.id in ${sql`(${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`}
              and d.phone is not null
              and exists (select 1 from contacts l where l.org_id = d.org_id and l.phone = d.phone and l.deleted_at is null)`);
          const blockedIds = new Set(blocked.rows.map((r) => r.id));
          const ok = ids.filter((i) => !blockedIds.has(i));
          for (let i = 0; i < ok.length; i += 5000) await tx.update(contacts).set({ deletedAt: null }).where(inArray(contacts.id, ok.slice(i, i + 5000)));
          await logContactEvents(tx, s.orgId, s.userId, ok, "contact.restored", {}, { touch: false });
          await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "contacts.bulk_action", details: { type: action.type, count: ok.length }, ipAddress: req.ip });
          return { affected: ok.length, skipped: blockedIds.size };
        }
      }
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "contacts.bulk_action", details: { type: action.type, count: ids.length }, ipAddress: req.ip });
      return { affected: ids.length };
    }),
  );

  /* ------------------------------ Notes ------------------------------ */

  app.get("/api/contacts/:id/notes", async (req): Promise<NoteEntry[]> =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      await getContactRow(tx, id, { includeDeleted: true });
      const rows = await tx.select().from(contactNotes).where(eq(contactNotes.contactId, id)).orderBy(desc(contactNotes.createdAt));
      return rows.map((n) => ({
        id: n.id,
        body: n.body,
        authorName: n.authorUserId === s.userId ? s.user.name : null,
        createdAt: n.createdAt.toISOString(),
        updatedAt: n.updatedAt.toISOString(),
      }));
    }),
  );

  app.post("/api/contacts/:id/notes", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      await getContactRow(tx, id);
      const { body } = noteInputSchema.parse(req.body);
      const [note] = await tx.insert(contactNotes).values({ orgId: s.orgId, contactId: id, body, authorUserId: s.userId }).returning();
      await logContactEvents(tx, s.orgId, s.userId, [id], "contact.note_added");
      reply.code(201);
      return { id: note!.id };
    }),
  );

  app.patch("/api/notes/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const { body } = noteInputSchema.parse(req.body);
      const updated = await tx.update(contactNotes).set({ body }).where(eq(contactNotes.id, idParam(req))).returning({ id: contactNotes.id });
      if (!updated.length) throw new UserError(404, "That note doesn't exist.");
      return { ok: true };
    }),
  );

  app.delete("/api/notes/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const deleted = await tx.delete(contactNotes).where(eq(contactNotes.id, idParam(req))).returning({ id: contactNotes.id });
      if (!deleted.length) throw new UserError(404, "That note doesn't exist.");
      return { ok: true };
    }),
  );

  /* ------------------------------ Consent ------------------------------ */

  app.get("/api/contacts/:id/consent", async (req): Promise<ConsentEntry[]> =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      await getContactRow(tx, id, { includeDeleted: true });
      const rows = await tx.select().from(consentRecords).where(eq(consentRecords.contactId, id)).orderBy(desc(consentRecords.recordedAt));
      return rows.map((r) => ({
        id: r.id,
        status: r.status,
        method: r.method,
        source: r.source,
        wording: r.wording,
        evidence: r.evidence,
        recordedByName: r.recordedByUserId === s.userId ? s.user.name : r.recordedByUserId ? "Another user" : "System",
        recordedAt: r.recordedAt.toISOString(),
      }));
    }),
  );

  app.post("/api/contacts/:id/consent", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      await getContactRow(tx, id);
      const input = consentInputSchema.parse(req.body);
      if (input.status === "opted_in") {
        await recordConsent(tx, s.orgId, s.userId, [id], { status: "opted_in", method: input.method, source: input.source, wording: input.wording, evidence: input.evidence });
      } else {
        await recordConsent(tx, s.orgId, s.userId, [id], { status: "opted_out", method: "manual_opt_out", evidence: input.evidence });
      }
      return loadDetail(tx, id, s.userId);
    }),
  );

  /* ------------------------------ Timeline ------------------------------ */

  app.get("/api/contacts/:id/timeline", async (req): Promise<TimelineEntry[]> =>
    inWorkspace(app, req, async (tx) => {
      const id = idParam(req);
      await getContactRow(tx, id, { includeDeleted: true });
      const rows = await tx
        .select()
        .from(activityLogs)
        .where(and(eq(activityLogs.entityType, "contact"), eq(activityLogs.entityId, id)))
        .orderBy(desc(activityLogs.createdAt))
        .limit(200);
      return rows.map((r) => ({ id: r.id, action: r.action, details: r.details, createdAt: r.createdAt.toISOString() }));
    }),
  );

  /** Small lookups for pickers (tasks, pipelines). */
  app.get("/api/contacts/lookup", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const q = String((req.query as Record<string, unknown>).q ?? "").slice(0, 100);
      const where = await contactWhere(tx, { search: q || undefined }, s.userId);
      const rows = await tx.select().from(contacts).where(where).orderBy(desc(contacts.lastActivityAt)).limit(20);
      return rows.map((r) => ({ id: r.id, name: contactDisplayName(r), businessName: r.businessName, phone: r.phone }));
    }),
  );

}
