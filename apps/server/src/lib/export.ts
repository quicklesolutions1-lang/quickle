import Papa from "papaparse";
import { asc, inArray } from "drizzle-orm";
import { CONSENT_STATUS_LABELS, type ContactFilter } from "@quickle/shared";
import { contacts, customFieldValues, type OrgTx } from "@quickle/db";
import { contactWhere } from "./contact-filter.js";
import { getFieldDefs, tagsFor } from "./contacts.js";

/**
 * Stop spreadsheet apps from running a cell as a formula (CSV injection).
 * Phone numbers like +15550100199 are left alone.
 */
function safeCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/^\+\d{6,15}$/.test(s)) return s;
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

export async function exportContactsCsv(tx: OrgTx, filter: ContactFilter, userId: string) {
  const where = await contactWhere(tx, filter, userId);
  const rows = await tx.select().from(contacts).where(where).orderBy(asc(contacts.createdAt)).limit(200_000);
  const defs = await getFieldDefs(tx);
  const ids = rows.map((r) => r.id);
  const tagMap = await tagsFor(tx, ids);
  const values = new Map<string, Map<string, unknown>>();
  for (let i = 0; i < ids.length; i += 5000) {
    const vs = await tx.select().from(customFieldValues).where(inArray(customFieldValues.contactId, ids.slice(i, i + 5000)));
    for (const v of vs) {
      const m = values.get(v.contactId) ?? new Map();
      m.set(v.fieldId, v.value);
      values.set(v.contactId, m);
    }
  }
  const header = [
    "First name", "Last name", "Business name", "Phone", "Email", "Website", "Address", "City", "State", "ZIP / postal code",
    "Time zone", "Source", "Consent", "Tags", "Created", "Last activity",
    ...defs.map((d) => d.label),
  ];
  const data = rows.map((r) => [
    r.firstName, r.lastName, r.businessName, r.phone, r.email, r.website, r.address, r.city, r.state, r.postalCode,
    r.timeZone, r.source, CONSENT_STATUS_LABELS[r.consentStatus], (tagMap.get(r.id) ?? []).map((t) => t.name).join(", "),
    r.createdAt.toISOString(), r.lastActivityAt.toISOString(),
    ...defs.map((d) => {
      const v = values.get(r.id)?.get(d.id);
      return typeof v === "boolean" ? (v ? "Yes" : "No") : v;
    }),
  ].map(safeCell));
  return { csv: "﻿" + Papa.unparse([header, ...data]), count: rows.length };
}

