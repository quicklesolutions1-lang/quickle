import { parsePhoneNumberFromString } from "libphonenumber-js/min";

/**
 * Turn whatever was typed or imported ("(555) 010-0199", "555.010.0199",
 * "+1 555 010 0199") into E.164 ("+15550100199"). Numbers without a country
 * code are read as US numbers. Returns null if it isn't a valid number.
 */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const parsed = parsePhoneNumberFromString(trimmed, "US");
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number;
}

/** "+15550100199" → "(555) 010-0199" for US numbers, international format otherwise. */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.country === "US" || parsed.countryCallingCode === "1" ? parsed.formatNational() : parsed.formatInternational();
}
