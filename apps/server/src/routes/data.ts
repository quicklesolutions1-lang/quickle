/** CSV import and export, and duplicate review and merge. */
import type { FastifyInstance } from "fastify";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  IMPORT_MAX_BYTES,
  contactDisplayName,
  contactFilterSchema,
  dismissDuplicateSchema,
  importSchema,
  mergeSchema,
  type DuplicateGroup,
} from "@quickle/shared";
import {
  consentRecords,
  contactNotes,
  contactPipelineEntries,
  contacts,
  duplicateDismissals,
  tasks,
} from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { logContactEvents } from "../lib/contact-events.js";
import { loadDetail } from "../lib/contacts.js";
import { UserError } from "../lib/errors.js";
import { exportContactsCsv } from "../lib/export.js";
import { importContacts } from "../lib/import.js";
import { inWorkspace } from "../lib/route.js";

const MERGEABLE = ["firstName", "lastName", "businessName", "phone", "email", "website", "address", "city", "state", "postalCode", "timeZone", "source"] as const;

function pairKey(a: string, b: string) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export async function dataRoutes(app: FastifyInstance) {
  app.post(
    "/api/contacts/import",
    { bodyLimit: IMPORT_MAX_BYTES * 2 + 1024 * 1024, config: { rateLimit: { max: app.ctx.env.RATE_LIMIT === "on" ? 20 : 1_000_000, timeWindow: "1 minute" } } },
    async (req) =>
      inWorkspace(app, req, async (tx, s) => {
        const input = importSchema.parse(req.body);
        const started = Date.now();
        const result = await importContacts(tx, s.orgId, s.userId, {
          csv: input.csv,
          mapping: input.mapping,
          onDuplicate: input.onDuplicate,
          tagIds: input.tagIds,
          listId: input.listId,
          source: input.source,
          dryRun: input.dryRun,
        });
        if (!input.dryRun) {
          await auditTx(tx, {
            orgId: s.orgId,
            actorUserId: s.userId,
            action: "contacts.imported",
            details: { rows: result.totalRows, created: result.created, updated: result.updated, skipped: result.skipped, failed: result.failed, ms: Date.now() - started },
            ipAddress: req.ip,
          });
        }
        return result;
      }),
  );

  app.post("/api/contacts/export", async (req, reply) => {
    const { csv, count } = await inWorkspace(app, req, async (tx, s) => {
      const body = (req.body ?? {}) as { filter?: unknown };
      const filter = contactFilterSchema.parse(body.filter ?? {});
      const out = await exportContactsCsv(tx, filter, s.userId);
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "contacts.exported", details: { count: out.count }, ipAddress: req.ip });
      return out;
    });
    reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="quickle-contacts-${new Date().toISOString().slice(0, 10)}.csv"`)
      .header("x-contact-count", String(count));
    return reply.send(csv);
  });

  /* ------------------------------ Duplicates ------------------------------ */

  app.get("/api/contacts/duplicates", async (req): Promise<DuplicateGroup[]> =>
    inWorkspace(app, req, async (tx, s) => {
      const byEmail = await tx.execute<{ key: string; ids: string[] }>(sql`
        select lower(email) as key, array_agg(id order by created_at) as ids
        from contacts where deleted_at is null and email is not null
        group by lower(email) having count(*) > 1 limit 200`);
      const byName = await tx.execute<{ key: string; ids: string[] }>(sql`
        select lower(trim(first_name)) || ' ' || lower(trim(last_name)) || coalesce(' · ' || lower(trim(business_name)), '') as key,
               array_agg(id order by created_at) as ids
        from contacts
        where deleted_at is null and coalesce(trim(first_name), '') <> '' and coalesce(trim(last_name), '') <> ''
        group by lower(trim(first_name)), lower(trim(last_name)), lower(trim(business_name)) having count(*) > 1 limit 200`);
      const dismissed = new Set((await tx.select().from(duplicateDismissals)).map((d) => pairKey(d.contactA, d.contactB)));

      const groups: { reason: DuplicateGroup["reason"]; key: string; ids: string[] }[] = [];
      const seen = new Set<string>();
      for (const [reason, rows] of [["email", byEmail.rows], ["name", byName.rows]] as const) {
        for (const r of rows) {
          const ids = r.ids;
          const pairs: string[] = [];
          for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.push(pairKey(ids[i]!, ids[j]!));
          if (pairs.every((p) => dismissed.has(p))) continue;
          const sig = [...ids].sort().join(",");
          if (seen.has(sig)) continue;
          seen.add(sig);
          groups.push({ reason, key: r.key, ids });
        }
      }
      const out: DuplicateGroup[] = [];
      for (const g of groups.slice(0, 100)) {
        const contactsInGroup = [];
        for (const id of g.ids.slice(0, 10)) contactsInGroup.push(await loadDetail(tx, id, s.userId));
        out.push({ reason: g.reason, key: g.key, contacts: contactsInGroup });
      }
      return out;
    }),
  );

  app.post("/api/contacts/duplicates/dismiss", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const { contactIds } = dismissDuplicateSchema.parse(req.body);
      const found = await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, contactIds));
      if (found.length !== new Set(contactIds).size) throw new UserError(404, "One of those contacts no longer exists.");
      const rows = [];
      for (let i = 0; i < contactIds.length; i++) {
        for (let j = i + 1; j < contactIds.length; j++) {
          const [a, b] = [contactIds[i]!, contactIds[j]!].sort() as [string, string];
          rows.push({ orgId: s.orgId, contactA: a, contactB: b });
        }
      }
      await tx.insert(duplicateDismissals).values(rows).onConflictDoNothing();
      return { ok: true };
    }),
  );

  /**
   * Merge duplicates into one contact. Tags, lists, notes, tasks, consent
   * history, pipeline places and custom values all move to the kept contact;
   * the others are removed. Never automatic: only when you choose.
   */
  app.post("/api/contacts/merge", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const { primaryId, otherIds: rawOthers, fieldSources } = mergeSchema.parse(req.body);
      const otherIds = [...new Set(rawOthers)].filter((id) => id !== primaryId);
      if (!otherIds.length) throw new UserError(400, "Choose at least one other contact to merge.");
      const all = await tx.select().from(contacts).where(and(inArray(contacts.id, [primaryId, ...otherIds]), isNull(contacts.deletedAt)));
      const primary = all.find((c) => c.id === primaryId);
      if (!primary || all.length !== otherIds.length + 1) throw new UserError(404, "One of those contacts no longer exists.");
      const others = otherIds.map((id) => all.find((c) => c.id === id)!);

      // Field values: the chosen contact's, else the primary's, else the first filled one.
      const merged: Record<string, unknown> = {};
      for (const f of MERGEABLE) {
        const chosen = fieldSources?.[f] ? all.find((c) => c.id === fieldSources[f]) : undefined;
        merged[f] = chosen ? chosen[f] : (primary[f] ?? others.find((o) => o[f] !== null)?.[f] ?? null);
      }
      merged.assignedUserId = primary.assignedUserId ?? others.find((o) => o.assignedUserId)?.assignedUserId ?? null;

      // Relations move to the primary.
      await tx.execute(sql`
        insert into contact_tags (org_id, contact_id, tag_id)
        select org_id, ${primaryId}::uuid, tag_id from contact_tags where contact_id in ${sql`(${sql.join(otherIds.map((i) => sql`${i}::uuid`), sql`, `)})`}
        on conflict do nothing`);
      await tx.execute(sql`
        insert into list_members (org_id, list_id, contact_id)
        select org_id, list_id, ${primaryId}::uuid from list_members where contact_id in ${sql`(${sql.join(otherIds.map((i) => sql`${i}::uuid`), sql`, `)})`}
        on conflict do nothing`);
      await tx.execute(sql`
        insert into custom_field_values (org_id, contact_id, field_id, value)
        select distinct on (field_id) org_id, ${primaryId}::uuid, field_id, value from custom_field_values
        where contact_id in ${sql`(${sql.join(otherIds.map((i) => sql`${i}::uuid`), sql`, `)})`}
        order by field_id, updated_at desc
        on conflict do nothing`);
      await tx.update(contactNotes).set({ contactId: primaryId }).where(inArray(contactNotes.contactId, otherIds));
      await tx.update(tasks).set({ contactId: primaryId }).where(inArray(tasks.contactId, otherIds));
      // Pipeline places: keep the primary's; take another's only where the primary isn't in that pipeline.
      const primaryPipelines = new Set((await tx.select({ p: contactPipelineEntries.pipelineId }).from(contactPipelineEntries).where(eq(contactPipelineEntries.contactId, primaryId))).map((r) => r.p));
      const otherEntries = await tx.select().from(contactPipelineEntries).where(inArray(contactPipelineEntries.contactId, otherIds));
      for (const e of otherEntries) {
        if (primaryPipelines.has(e.pipelineId)) continue;
        primaryPipelines.add(e.pipelineId);
        await tx.update(contactPipelineEntries).set({ contactId: primaryId }).where(eq(contactPipelineEntries.id, e.id));
      }
      // Consent history is append-only, so it is copied (with original dates) rather than moved.
      const history = await tx.select().from(consentRecords).where(inArray(consentRecords.contactId, otherIds));
      if (history.length) {
        await tx.insert(consentRecords).values(
          history.map(({ id: _id, contactId: _c, ...rest }) => ({ ...rest, contactId: primaryId, source: rest.source ? `${rest.source} (merged)` : "Merged contact" })),
        );
      }
      // Safety first: if anyone in the group opted out, the merged contact stays opted out.
      const anyOptedOut = all.some((c) => c.consentStatus === "opted_out");
      const latest = await tx
        .select({ status: consentRecords.status })
        .from(consentRecords)
        .where(eq(consentRecords.contactId, primaryId))
        .orderBy(sql`${consentRecords.recordedAt} desc`)
        .limit(1);
      const consentStatus = anyOptedOut ? "opted_out" : (latest[0]?.status ?? "none");
      if (anyOptedOut && latest[0]?.status !== "opted_out") {
        await tx.insert(consentRecords).values({
          orgId: s.orgId,
          contactId: primaryId,
          status: "opted_out",
          method: "manual_opt_out",
          source: "Merge",
          evidence: "One of the merged contacts had opted out.",
          recordedByUserId: s.userId,
        });
      }

      const names = others.map((o) => contactDisplayName(o));
      // Remove the others first so the kept contact can take over their phone number.
      await tx.delete(contacts).where(inArray(contacts.id, otherIds));
      await tx
        .update(contacts)
        .set({ ...(merged as Partial<typeof contacts.$inferInsert>), consentStatus })
        .where(eq(contacts.id, primaryId));
      await logContactEvents(tx, s.orgId, s.userId, [primaryId], "contact.merged", { merged: names });
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "contacts.merged", entityType: "contact", entityId: primaryId, details: { count: otherIds.length + 1 }, ipAddress: req.ip });
      return loadDetail(tx, primaryId, s.userId);
    }),
  );

}
