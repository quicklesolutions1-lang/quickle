import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { ContactDetail, ContactFilter, ContactSummary, CustomFieldDefinition, Selection } from "@quickle/shared";
import {
  contactPipelineEntries,
  contactTags,
  contacts,
  customFieldDefinitions,
  customFieldValues,
  listMembers,
  lists,
  pipelineStages,
  pipelines,
  tags,
  type OrgTx,
} from "@quickle/db";
import { contactWhere } from "./contact-filter.js";
import { checkCustomValue } from "./custom-fields.js";
import { UserError } from "./errors.js";

type ContactRow = typeof contacts.$inferSelect;

export const MAX_SELECTION = 50_000;

export async function tagsFor(tx: OrgTx, contactIds: string[]) {
  const map = new Map<string, { id: string; name: string }[]>();
  for (let i = 0; i < contactIds.length; i += 5000) {
    const chunk = contactIds.slice(i, i + 5000);
    const rows = await tx
      .select({ contactId: contactTags.contactId, id: tags.id, name: tags.name })
      .from(contactTags)
      .innerJoin(tags, eq(tags.id, contactTags.tagId))
      .where(inArray(contactTags.contactId, chunk))
      .orderBy(asc(tags.name));
    for (const r of rows) {
      const list = map.get(r.contactId) ?? [];
      list.push({ id: r.id, name: r.name });
      map.set(r.contactId, list);
    }
  }
  return map;
}

export function toSummary(row: ContactRow, tagList: { id: string; name: string }[], userId: string): ContactSummary {
  return {
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    businessName: row.businessName,
    phone: row.phone,
    email: row.email,
    source: row.source,
    consentStatus: row.consentStatus,
    assignedToMe: row.assignedUserId === userId,
    tags: tagList,
    lastActivityAt: row.lastActivityAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

export async function toSummaries(tx: OrgTx, rows: ContactRow[], userId: string) {
  const tagMap = await tagsFor(
    tx,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toSummary(r, tagMap.get(r.id) ?? [], userId));
}

export async function getContactRow(tx: OrgTx, id: string, options: { includeDeleted?: boolean } = {}) {
  const [row] = await tx
    .select()
    .from(contacts)
    .where(options.includeDeleted ? eq(contacts.id, id) : and(eq(contacts.id, id), isNull(contacts.deletedAt)));
  if (!row) throw new UserError(404, "That contact doesn't exist or was deleted.");
  return row;
}

export async function loadDetail(tx: OrgTx, id: string, userId: string): Promise<ContactDetail> {
  const row = await getContactRow(tx, id, { includeDeleted: true });
  const tagMap = await tagsFor(tx, [id]);
  const values = await tx.select().from(customFieldValues).where(eq(customFieldValues.contactId, id));
  const memberOf = await tx
    .select({ id: lists.id, name: lists.name })
    .from(listMembers)
    .innerJoin(lists, eq(lists.id, listMembers.listId))
    .where(eq(listMembers.contactId, id))
    .orderBy(asc(lists.name));
  const entries = await tx
    .select({
      entryId: contactPipelineEntries.id,
      pipelineId: pipelines.id,
      pipelineName: pipelines.name,
      stageId: pipelineStages.id,
      stageName: pipelineStages.name,
    })
    .from(contactPipelineEntries)
    .innerJoin(pipelines, eq(pipelines.id, contactPipelineEntries.pipelineId))
    .innerJoin(pipelineStages, eq(pipelineStages.id, contactPipelineEntries.stageId))
    .where(eq(contactPipelineEntries.contactId, id))
    .orderBy(asc(pipelines.position), asc(pipelines.name));
  return {
    ...toSummary(row, tagMap.get(id) ?? [], userId),
    website: row.website,
    address: row.address,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    timeZone: row.timeZone,
    customFields: Object.fromEntries(values.map((v) => [v.fieldId, v.value])),
    lists: memberOf,
    pipelines: entries,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getFieldDefs(tx: OrgTx): Promise<CustomFieldDefinition[]> {
  const rows = await tx.select().from(customFieldDefinitions).orderBy(asc(customFieldDefinitions.position), asc(customFieldDefinitions.createdAt));
  return rows.map((r) => ({ id: r.id, key: r.key, label: r.label, type: r.type, options: r.options, position: r.position }));
}

/** Check and save custom field values for one contact. null or "" clears a value. */
export async function writeCustomValues(
  tx: OrgTx,
  orgId: string,
  contactId: string,
  values: Record<string, unknown>,
  defs?: CustomFieldDefinition[],
) {
  const entries = Object.entries(values);
  if (entries.length === 0) return;
  const all = defs ?? (await getFieldDefs(tx));
  for (const [fieldId, raw] of entries) {
    const def = all.find((d) => d.id === fieldId);
    if (!def) throw new UserError(400, "One of the custom fields no longer exists. Reload the page.");
    const checked = checkCustomValue(def, raw);
    if (!checked.ok) throw new UserError(400, checked.message);
    if (checked.value === null) {
      await tx.delete(customFieldValues).where(and(eq(customFieldValues.contactId, contactId), eq(customFieldValues.fieldId, fieldId)));
    } else {
      await tx
        .insert(customFieldValues)
        .values({ orgId, contactId, fieldId, value: checked.value })
        .onConflictDoUpdate({
          target: [customFieldValues.contactId, customFieldValues.fieldId],
          set: { value: checked.value, updatedAt: sql`now()` },
        });
    }
  }
}

/** The contact ids a bulk action applies to. */
export async function resolveSelection(tx: OrgTx, selection: Selection, userId: string, options: { deleted?: boolean } = {}) {
  if ("ids" in selection) {
    const found: string[] = [];
    for (let i = 0; i < selection.ids.length; i += 5000) {
      const chunk = selection.ids.slice(i, i + 5000);
      const rows = await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            inArray(contacts.id, chunk),
            options.deleted ? sql`${contacts.deletedAt} is not null` : isNull(contacts.deletedAt),
          ),
        );
      found.push(...rows.map((r) => r.id));
    }
    return found;
  }
  const filter: ContactFilter = { ...selection.filter, deleted: options.deleted ?? selection.filter.deleted };
  const where = await contactWhere(tx, filter, userId);
  const rows = await tx.select({ id: contacts.id }).from(contacts).where(where).limit(MAX_SELECTION + 1);
  if (rows.length > MAX_SELECTION) throw new UserError(400, `That selection has more than ${MAX_SELECTION.toLocaleString()} contacts. Narrow the filter first.`);
  return rows.map((r) => r.id);
}

/** Add tags to contacts (ignores ones they already have). */
export async function addTags(tx: OrgTx, orgId: string, contactIds: string[], tagIds: string[]) {
  if (!contactIds.length || !tagIds.length) return;
  const found = await tx.select({ id: tags.id }).from(tags).where(inArray(tags.id, tagIds));
  if (found.length !== new Set(tagIds).size) throw new UserError(400, "One of those tags no longer exists.");
  const rows = contactIds.flatMap((contactId) => tagIds.map((tagId) => ({ orgId, contactId, tagId })));
  for (let i = 0; i < rows.length; i += 5000) {
    await tx.insert(contactTags).values(rows.slice(i, i + 5000)).onConflictDoNothing();
  }
}

export async function addToList(tx: OrgTx, orgId: string, contactIds: string[], listId: string) {
  const [list] = await tx.select().from(lists).where(eq(lists.id, listId));
  if (!list) throw new UserError(404, "That list doesn't exist.");
  if (list.kind !== "static") throw new UserError(400, "Smart lists update themselves; contacts can't be added by hand.");
  for (let i = 0; i < contactIds.length; i += 5000) {
    const chunk = contactIds.slice(i, i + 5000);
    if (chunk.length) await tx.insert(listMembers).values(chunk.map((contactId) => ({ orgId, listId, contactId }))).onConflictDoNothing();
  }
}

/** Find a tag by name (any case) or create it. */
export async function findOrCreateTags(tx: OrgTx, orgId: string, names: string[]) {
  const wanted = [...new Map(names.map((n) => [n.trim().toLowerCase(), n.trim()])).entries()].filter(([k]) => k);
  if (!wanted.length) return new Map<string, string>();
  const existing = await tx
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(inArray(sql`lower(${tags.name})`, wanted.map(([k]) => k)));
  const map = new Map(existing.map((t) => [t.name.toLowerCase(), t.id]));
  const missing = wanted.filter(([k]) => !map.has(k));
  if (missing.length) {
    const created = await tx
      .insert(tags)
      .values(missing.map(([, name]) => ({ orgId, name: name.slice(0, 100) })))
      .onConflictDoNothing()
      .returning({ id: tags.id, name: tags.name });
    for (const t of created) map.set(t.name.toLowerCase(), t.id);
  }
  return map;
}
