/**
 * Last-resort password reset, run on the server itself (see docs/RUNBOOK.md):
 *
 *   pnpm reset-password you@example.com
 *
 * You will be asked for a new password. Two-step login is switched off and
 * every device is signed out. Anyone who can run this already controls the
 * server, so it adds no new way in.
 */
import { createInterface } from "node:readline/promises";
import { eq } from "drizzle-orm";
import { authTwoFactors, authUsers, createDb } from "@quickle/db";
import { passwordSchema } from "@quickle/shared";
import { createAuth } from "../auth.js";
import { audit } from "../lib/audit.js";
import { loadEnv } from "../env.js";
import { getPrimaryOrgId } from "../lib/membership.js";

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error("Usage: pnpm reset-password <email>");
  process.exit(1);
}

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL, { max: 1 });
const auth = createAuth(db, env);
const ctx = await auth.$context;

const found = await ctx.internalAdapter.findUserByEmail(email);
if (!found) {
  console.error("No account with that email.");
  await pool.end();
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const password = await rl.question("New password (at least 12 characters): ");
rl.close();
const parsed = passwordSchema.safeParse(password);
if (!parsed.success) {
  console.error(parsed.error.issues[0]?.message);
  await pool.end();
  process.exit(1);
}

await ctx.internalAdapter.updatePassword(found.user.id, await ctx.password.hash(parsed.data));
await db.delete(authTwoFactors).where(eq(authTwoFactors.userId, found.user.id));
await db.update(authUsers).set({ twoFactorEnabled: false }).where(eq(authUsers.id, found.user.id));
await ctx.internalAdapter.deleteUserSessions(found.user.id);
const orgId = await getPrimaryOrgId(db, found.user.id);
if (orgId) await audit(db, { orgId, actorUserId: null, action: "auth.password_recovered", details: { via: "server command" } });
await pool.end();
console.log("Password reset. Two-step login is off and all devices are signed out.");
