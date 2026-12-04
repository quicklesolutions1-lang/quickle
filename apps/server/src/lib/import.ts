import Papa from "papaparse";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  IMPORT_MAX_ROWS,
  STANDARD_FIELDS,
  contactFieldsSchema,
  type CustomFieldDefinition,
  type ImportInput,
  type ImportResult,
  type ImportRowError,
  type StandardField,
} from "@quickle/shared";
import { contactTags, contacts, customFieldValues, listMembers, lists, type OrgTx } from "@quickle/db";
import { logContactEvents } from "./contact-events.js";
import { getFieldDefs, findOrCreateTags } from "./contacts.js";
import { checkCustomValue } from "./custom-fields.js";
import { UserError } from "./errors.js";

type Fields = Partial<Record<StandardField, string | null>>;

interface PreparedRow {
  row: number;
  fields: Fields;
  custom: Record<string, string | number | boolean>;
  tagNames: string[];
}

const ERROR_LIMIT = 5000;

/** Read a CSV file into rows of cells. The first row is the header. */
export function parseCsv(csv: string): string[][] {
  const text = csv.replace(/^﻿/, "");
  // Empty lines are kept (and skipped later) so row numbers match the file.
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false });
  if (parsed.errors.some((e) => e.type === "Quotes")) {
    const e = parsed.errors.find((x) => x.type === "Quotes")!;
    throw new UserError(400, `The file couldn't be read: a quote isn't closed (around row ${(e.row ?? 0) + 1}).`);
  }
  return parsed.data;
}

/**
 * Import contacts from a CSV file. Each row is checked on its own: rows with
 * problems are reported and skipped, the rest are saved together.
 */
export async function importContacts(
  tx: OrgTx,
  orgId: string,
  userId: string,
  input: Required<Pick<ImportInput, "csv" | "mapping">> & { onDuplicate: "skip" | "update"; tagIds: string[]; listId?: string | null; source?: string; dryRun: boolean },
): Promise<ImportResult> {
  const table = parseCsv(input.csv);
  const isBlank = (cells: string[]) => cells.every((c) => (c ?? "").trim() === "");
  const header = table[0] ?? [];
  // Keep each row's real line number; drop blank rows.
  const body = table
    .slice(1)
    .map((cells, i) => ({ cells, row: i + 2 }))
    .filter((r) => !isBlank(r.cells));
  if (isBlank(header) || body.length === 0) throw new UserError(400, "The file has no rows under the header.");
  if (body.length > IMPORT_MAX_ROWS) throw new UserError(400, `The file has ${body.length.toLocaleString()} rows. The limit is ${IMPORT_MAX_ROWS.toLocaleString()} per import; split the file.`);
  if (input.mapping.length !== header.length) throw new UserError(400, "The column mapping doesn't match the file. Upload it again.");

  const defs = await getFieldDefs(tx);
  const defsById = new Map(defs.map((d) => [d.id, d]));
  const seenTargets = new Set<string>();
  for (const target of input.mapping) {
    if (target === "skip" || target === "tags") continue;
    if (seenTargets.has(target)) throw new UserError(400, "Two columns are mapped to the same field. Each field can be used once.");
    seenTargets.add(target);
    if (target.startsWith("custom:") && !defsById.has(target.slice(7))) throw new UserError(400, "A mapped custom field no longer exists.");
  }
  if (![...seenTargets].some((t) => ["phone", "email", "firstName", "lastName", "fullName", "businessName"].includes(t))) {
    throw new UserError(400, "Map at least one column to a name, business, phone or email.");
  }
  if (input.listId) {
    const [list] = await tx.select().from(lists).where(eq(lists.id, input.listId));
    if (!list) throw new UserError(404, "That list doesn't exist.");
    if (list.kind !== "static") throw new UserError(400, "Imported contacts can only be added to a regular (not smart) list.");
  }

  const errors: ImportRowError[] = [];
  const failedRows = new Set<number>();
  const fail = (row: number, column: string | null, message: string) => {
    failedRows.add(row);
    if (errors.length < ERROR_LIMIT) errors.push({ row, column, message });
  };

  // 1. Check each row on its own.
  const prepared: PreparedRow[] = [];
  body.forEach(({ cells, row }) => {
    const raw: Record<string, string> = {};
    const custom: Record<string, string | number | boolean> = {};
    const tagNames: string[] = [];
    let rowOk = true;
    input.mapping.forEach((target, col) => {
      const value = (cells[col] ?? "").trim();
      if (target === "skip") return;
      if (target === "tags") {
        tagNames.push(...value.split(/[,;|]/).map((t) => t.trim()).filter(Boolean));
        return;
      }
      if (target.startsWith("custom:")) {
        const def = defsById.get(target.slice(7)) as CustomFieldDefinition;
        if (value === "") return;
        const checked = checkCustomValue(def, value);
        if (!checked.ok) {
          fail(row, header[col] ?? null, checked.message);
          rowOk = false;
        } else if (checked.value !== null) custom[def.id] = checked.value;
        return;
      }
      raw[target] = value;
    });
    if (raw.fullName !== undefined) {
      const parts = raw.fullName.split(/\s+/).filter(Boolean);
      if (raw.firstName === undefined && parts.length) raw.firstName = parts[0]!;
      if (raw.lastName === undefined && parts.length > 1) raw.lastName = parts.slice(1).join(" ");
      delete raw.fullName;
    }
    const parsed = contactFieldsSchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        const col = input.mapping.findIndex((t) => t === key);
        fail(row, col >= 0 ? (header[col] ?? null) : (STANDARD_FIELDS[key as StandardField] ?? null), issue.message);
      }
      return;
    }
    if (!rowOk) return;
    const { customFields: _c, ...fields } = parsed.data;
    if (!(fields.firstName || fields.lastName || fields.businessName || fields.phone || fields.email)) {
      fail(row, null, "The row has no name, business, phone or email.");
      return;
    }
    prepared.push({ row, fields, custom, tagNames: tagNames.slice(0, 20) });
  });

  // 2. Duplicates inside the file.
  const firstByPhone = new Map<string, number>();
  const firstByEmail = new Map<string, number>();
  const unique: PreparedRow[] = [];
  for (const p of prepared) {
    const phone = p.fields.phone;
    const email = p.fields.email;
    if (phone && firstByPhone.has(phone)) {
      fail(p.row, header[input.mapping.indexOf("phone")] ?? "Phone", `Same phone number as row ${firstByPhone.get(phone)}.`);
      continue;
    }
    if (!phone && email && firstByEmail.has(email)) {
      fail(p.row, header[input.mapping.indexOf("email")] ?? "Email", `Same email as row ${firstByEmail.get(email)}.`);
      continue;
    }
    if (phone) firstByPhone.set(phone, p.row);
    if (email && !firstByEmail.has(email)) firstByEmail.set(email, p.row);
    unique.push(p);
  }

  // 3. Match against contacts already in Quickle: by phone, or by email when there's no phone.
  const existingByPhone = new Map<string, string>();
  const existingByEmail = new Map<string, string>();
  const phones = unique.map((p) => p.fields.phone).filter((x): x is string => !!x);
  const emails = unique.filter((p) => !p.fields.phone && p.fields.email).map((p) => p.fields.email!);
  for (let i = 0; i < phones.length; i += 5000) {
    const rows = await tx.select({ id: contacts.id, phone: contacts.phone }).from(contacts).where(and(isNull(contacts.deletedAt), inArray(contacts.phone, phones.slice(i, i + 5000))));
    for (const r of rows) existingByPhone.set(r.phone!, r.id);
  }
  for (let i = 0; i < emails.length; i += 5000) {
    const rows = await tx.select({ id: contacts.id, email: contacts.email }).from(contacts).where(and(isNull(contacts.deletedAt), inArray(contacts.email, emails.slice(i, i + 5000))));
    for (const r of rows) if (!existingByEmail.has(r.email!)) existingByEmail.set(r.email!, r.id);
  }

  const toCreate: PreparedRow[] = [];
  const toUpdate: { id: string; p: PreparedRow }[] = [];
  const skippedRows: ImportResult["skippedRows"] = [];
  for (const p of unique) {
    const match = p.fields.phone ? existingByPhone.get(p.fields.phone) : p.fields.email ? existingByEmail.get(p.fields.email) : undefined;
    if (!match) toCreate.push(p);
    else if (input.onDuplicate === "update") toUpdate.push({ id: match, p });
    else skippedRows.push({ row: p.row, reason: p.fields.phone ? "A contact with this phone number already exists." : "A contact with this email already exists." });
  }

  const result: ImportResult = {
    dryRun: input.dryRun,
    totalRows: body.length,
    created: toCreate.length,
    updated: toUpdate.length,
    skipped: skippedRows.length,
    failed: failedRows.size,
    errors: errors.sort((a, b) => a.row - b.row),
    skippedRows: skippedRows.slice(0, ERROR_LIMIT),
  };
  if (input.dryRun) return result;

  // 4. Save.
  const source = input.source?.trim() || "CSV import";
  const createdIds: string[] = [];
  for (let i = 0; i < toCreate.length; i += 1000) {
    const chunk = toCreate.slice(i, i + 1000);
    const rows = await tx
      .insert(contacts)
      .values(chunk.map((p) => ({ orgId, ...p.fields, source: p.fields.source ?? source })))
      .returning({ id: contacts.id });
    rows.forEach((r, j) => {
      createdIds.push(r.id);
      (chunk[j] as PreparedRow & { id?: string }).id = r.id;
    });
  }
  for (const { id, p } of toUpdate) {
    // Empty cells never wipe out what's already saved.
    const set = Object.fromEntries(Object.entries(p.fields).filter(([, v]) => v !== null && v !== undefined));
    if (Object.keys(set).length) await tx.update(contacts).set(set).where(eq(contacts.id, id));
    (p as PreparedRow & { id?: string }).id = id;
  }

  const all = [...toCreate, ...toUpdate.map((u) => u.p)] as (PreparedRow & { id: string })[];

  const valueRows = all.flatMap((p) => Object.entries(p.custom).map(([fieldId, value]) => ({ orgId, contactId: p.id, fieldId, value })));
  for (let i = 0; i < valueRows.length; i += 2000) {
    await tx
      .insert(customFieldValues)
      .values(valueRows.slice(i, i + 2000))
      .onConflictDoUpdate({ target: [customFieldValues.contactId, customFieldValues.fieldId], set: { value: sql`excluded.value`, updatedAt: sql`now()` } });
  }

  const tagIdsByName = await findOrCreateTags(tx, orgId, all.flatMap((p) => p.tagNames));
  const tagRows = all.flatMap((p) => [
    ...input.tagIds.map((tagId) => ({ orgId, contactId: p.id, tagId })),
    ...p.tagNames.map((n) => ({ orgId, contactId: p.id, tagId: tagIdsByName.get(n.toLowerCase())! })).filter((r) => r.tagId),
  ]);
  for (let i = 0; i < tagRows.length; i += 5000) await tx.insert(contactTags).values(tagRows.slice(i, i + 5000)).onConflictDoNothing();

  if (input.listId) {
    const memberRows = all.map((p) => ({ orgId, listId: input.listId!, contactId: p.id }));
    for (let i = 0; i < memberRows.length; i += 5000) await tx.insert(listMembers).values(memberRows.slice(i, i + 5000)).onConflictDoNothing();
  }

  await logContactEvents(tx, orgId, userId, createdIds, "contact.imported", {}, { touch: false });
  await logContactEvents(tx, orgId, userId, toUpdate.map((u) => u.id), "contact.updated", { via: "CSV import" }, { touch: false });
  return result;
}
