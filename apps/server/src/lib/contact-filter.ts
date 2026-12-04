import { and, eq, exists, gte, inArray, isNotNull, isNull, lt, notExists, sql, type SQL } from "drizzle-orm";
import type { ContactFilter } from "@quickle/shared";
import {
  contactPipelineEntries,
  contactTags,
  contacts,
  customFieldDefinitions,
  customFieldValues,
  listMembers,
  lists,
  type OrgTx,
} from "@quickle/db";
import { UserError } from "./errors.js";

/** Same expression as the contacts_search_trgm_idx index, so searches stay fast. */
const searchText = sql`lower(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, '') || ' ' || coalesce(${contacts.businessName}, '') || ' ' || coalesce(${contacts.email}, '') || ' ' || coalesce(${contacts.phone}, ''))`;

function likeEscape(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Turn a saved or typed contact filter into a SQL condition. Runs inside an
 * organization-scoped transaction, so even list lookups can only see this
 * workspace's lists.
 */
export async function contactWhere(tx: OrgTx, filter: ContactFilter, userId: string, depth = 0): Promise<SQL> {
  const parts: (SQL | undefined)[] = [];
  parts.push(filter.deleted ? isNotNull(contacts.deletedAt) : isNull(contacts.deletedAt));

  if (filter.search) {
    const words = filter.search.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    for (const word of words) {
      const digits = word.replace(/\D/g, "");
      const conds = [sql`${searchText} like ${"%" + likeEscape(word) + "%"}`];
      if (digits.length >= 3 && digits.length >= word.replace(/[\s()+.-]/g, "").length) {
        conds.push(sql`${contacts.phone} like ${"%" + digits + "%"}`);
      }
      parts.push(conds.length === 1 ? conds[0] : sql`(${sql.join(conds, sql` or `)})`);
    }
  }

  for (const tagId of filter.tagIds ?? []) {
    parts.push(
      exists(
        tx
          .select({ one: sql`1` })
          .from(contactTags)
          .where(and(eq(contactTags.contactId, contacts.id), eq(contactTags.tagId, tagId))),
      ),
    );
  }
  if (filter.excludeTagIds?.length) {
    parts.push(
      notExists(
        tx
          .select({ one: sql`1` })
          .from(contactTags)
          .where(and(eq(contactTags.contactId, contacts.id), inArray(contactTags.tagId, filter.excludeTagIds))),
      ),
    );
  }

  if (filter.listId) {
    const [list] = await tx.select().from(lists).where(eq(lists.id, filter.listId));
    if (!list) throw new UserError(404, "That list doesn't exist.");
    if (list.kind === "static") {
      parts.push(
        exists(
          tx
            .select({ one: sql`1` })
            .from(listMembers)
            .where(and(eq(listMembers.contactId, contacts.id), eq(listMembers.listId, list.id))),
        ),
      );
    } else {
      // A smart list is its saved filter. Smart lists can't nest more than one level.
      if (depth > 0) throw new UserError(400, "A smart list can't be based on another smart list.");
      const saved = (list.filter ?? {}) as ContactFilter;
      parts.push(await contactWhere(tx, { ...saved, deleted: filter.deleted }, userId, depth + 1));
    }
  }

  if (filter.consentStatus) parts.push(eq(contacts.consentStatus, filter.consentStatus));
  if (filter.assignedToMe !== undefined) {
    parts.push(filter.assignedToMe ? eq(contacts.assignedUserId, userId) : isNull(contacts.assignedUserId));
  }
  if (filter.hasPhone !== undefined) parts.push(filter.hasPhone ? isNotNull(contacts.phone) : isNull(contacts.phone));
  if (filter.hasEmail !== undefined) parts.push(filter.hasEmail ? isNotNull(contacts.email) : isNull(contacts.email));
  if (filter.source) parts.push(sql`lower(${contacts.source}) = ${filter.source.toLowerCase()}`);

  if (filter.stageId || filter.pipelineId) {
    const conds = [eq(contactPipelineEntries.contactId, contacts.id)];
    if (filter.stageId) conds.push(eq(contactPipelineEntries.stageId, filter.stageId));
    if (filter.pipelineId) conds.push(eq(contactPipelineEntries.pipelineId, filter.pipelineId));
    parts.push(exists(tx.select({ one: sql`1` }).from(contactPipelineEntries).where(and(...conds))));
  }

  if (filter.createdFrom) parts.push(gte(contacts.createdAt, new Date(`${filter.createdFrom}T00:00:00Z`)));
  if (filter.createdTo) {
    const end = new Date(`${filter.createdTo}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    parts.push(lt(contacts.createdAt, end));
  }

  if (filter.customFields?.length) {
    const ids = filter.customFields.map((c) => c.fieldId);
    const defs = await tx.select().from(customFieldDefinitions).where(inArray(customFieldDefinitions.id, ids));
    for (const cond of filter.customFields) {
      const def = defs.find((d) => d.id === cond.fieldId);
      if (!def) throw new UserError(400, "A custom field in this filter no longer exists.");
      const valueRow = and(eq(customFieldValues.contactId, contacts.id), eq(customFieldValues.fieldId, def.id));
      const sub = (extra?: SQL) => tx.select({ one: sql`1` }).from(customFieldValues).where(extra ? and(valueRow, extra) : valueRow);
      const text = sql`lower(${customFieldValues.value} #>> '{}')`;
      const v = (cond.value ?? "").trim();
      switch (cond.op) {
        case "is_empty":
          parts.push(notExists(sub()));
          break;
        case "is_not_empty":
          parts.push(exists(sub()));
          break;
        case "equals":
          parts.push(exists(sub(sql`${text} = ${v.toLowerCase()}`)));
          break;
        case "contains":
          parts.push(exists(sub(sql`${text} like ${"%" + likeEscape(v.toLowerCase()) + "%"}`)));
          break;
        case "greater_than":
        case "less_than": {
          const op = cond.op === "greater_than" ? sql`>` : sql`<`;
          if (def.type === "number" && v !== "" && Number.isFinite(Number(v))) {
            parts.push(exists(sub(sql`jsonb_typeof(${customFieldValues.value}) = 'number' and (${customFieldValues.value})::numeric ${op} ${Number(v)}`)));
          } else if (def.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
            parts.push(exists(sub(sql`(${customFieldValues.value} #>> '{}') ${op} ${v}`)));
          } else {
            throw new UserError(400, `"${def.label}" can't be compared that way.`);
          }
          break;
        }
      }
    }
  }

  return and(...parts.filter((p): p is SQL => !!p)) ?? sql`true`;
}
