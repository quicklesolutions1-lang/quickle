import type { CustomFieldType } from "@quickle/shared";

export interface FieldDef {
  id: string;
  label: string;
  type: CustomFieldType;
  options: string[];
}

export type CheckedValue = { ok: true; value: string | number | boolean | null } | { ok: false; message: string };

const TRUE = new Set(["true", "yes", "y", "1", "x", "checked"]);
const FALSE = new Set(["false", "no", "n", "0", ""]);

/**
 * Check a value against its custom field type and convert it to how it's
 * stored. null (or an empty string) means "clear this value".
 */
export function checkCustomValue(def: FieldDef, raw: unknown): CheckedValue {
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
    return { ok: true, value: def.type === "checkbox" && raw !== null && raw !== undefined ? false : null };
  }
  switch (def.type) {
    case "text": {
      const v = String(raw).trim();
      return v.length > 2000 ? { ok: false, message: `${def.label} is too long.` } : { ok: true, value: v };
    }
    case "number": {
      const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[$,\s]/g, ""));
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, message: `${def.label} must be a number.` };
    }
    case "date": {
      const v = String(raw).trim();
      const iso = toIsoDate(v);
      return iso ? { ok: true, value: iso } : { ok: false, message: `${def.label} must be a date like 2026-12-31 or 12/31/2026.` };
    }
    case "dropdown": {
      const v = String(raw).trim();
      const match = def.options.find((o) => o.toLowerCase() === v.toLowerCase());
      return match ? { ok: true, value: match } : { ok: false, message: `${def.label} must be one of: ${def.options.join(", ")}.` };
    }
    case "checkbox": {
      if (typeof raw === "boolean") return { ok: true, value: raw };
      const v = String(raw).trim().toLowerCase();
      if (TRUE.has(v)) return { ok: true, value: true };
      if (FALSE.has(v)) return { ok: true, value: false };
      return { ok: false, message: `${def.label} must be yes or no.` };
    }
  }
}

function toIsoDate(v: string): string | null {
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(v))) {
    // US style: month/day/year
    [m, d, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (y < 100) y += y >= 70 ? 1900 : 2000;
  } else {
    return null;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
