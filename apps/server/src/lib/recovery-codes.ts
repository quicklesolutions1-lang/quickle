import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, count, eq, isNull } from "drizzle-orm";
import { RECOVERY_CODE_COUNT } from "@quickle/shared";
import { recoveryCodes, type Database } from "@quickle/db";

// No 0/O, 1/I/L, so codes are easy to read from paper.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

function randomCode(): string {
  let raw = "";
  for (let i = 0; i < 10; i++) raw += ALPHABET[randomInt(ALPHABET.length)];
  return raw;
}

/** Codes are shown as ABCDE-FGHJK; stored and compared without the dash. */
export function formatCode(raw: string) {
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

/** Keyed hash, so a database copy alone can't be used to test guesses offline. */
export function hashCode(secret: string, normalized: string) {
  return createHmac("sha256", secret).update(`recovery:${normalized}`).digest("hex");
}

/** Replace all of a user's recovery codes. Returns the new codes (shown once). */
export async function regenerateRecoveryCodes(db: Database, secret: string, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, randomCode);
  await db.transaction(async (tx) => {
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    await tx.insert(recoveryCodes).values(codes.map((c) => ({ userId, codeHash: hashCode(secret, c) })));
  });
  return codes.map(formatCode);
}

export async function countUnusedRecoveryCodes(db: Database, userId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
  return row?.n ?? 0;
}

/**
 * Mark one unused code as used. Returns true only if the code was valid and
 * unused; the update is atomic, so a code can never be used twice.
 */
export async function consumeRecoveryCode(db: Database, secret: string, userId: string, normalized: string) {
  const hash = hashCode(secret, normalized);
  const rows = await db
    .update(recoveryCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(recoveryCodes.userId, userId), eq(recoveryCodes.codeHash, hash), isNull(recoveryCodes.usedAt)))
    .returning({ codeHash: recoveryCodes.codeHash });
  const found = rows[0]?.codeHash;
  return !!found && timingSafeEqual(Buffer.from(found), Buffer.from(hash));
}
