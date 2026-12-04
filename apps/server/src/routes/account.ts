import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { recoverAccountSchema, regenerateRecoveryCodesSchema, type Me } from "@quickle/shared";
import { authTwoFactors, authUsers, organizations, withOrg } from "@quickle/db";
import { countUsers } from "../auth.js";
import { audit } from "../lib/audit.js";
import { UserError } from "../lib/errors.js";
import { getPrimaryOrgId } from "../lib/membership.js";
import { consumeRecoveryCode, countUnusedRecoveryCodes, regenerateRecoveryCodes } from "../lib/recovery-codes.js";
import { toWorkspace } from "./workspace.js";

export async function accountRoutes(app: FastifyInstance) {
  const { db, env, auth } = app.ctx;
  const strict = env.RATE_LIMIT === "on";

  /** Public: tells the login page whether the owner account still needs creating. */
  app.get("/api/setup-status", async () => ({ needsSetup: (await countUsers(db)) === 0 }));

  app.get("/api/me", async (req): Promise<Me> => {
    const s = await app.requireSession(req);
    const workspace = await withOrg(db, s.orgId, async (tx) => {
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, s.orgId));
      return org;
    });
    if (!workspace) throw new UserError(403, "You don't have access to this workspace.");
    return {
      user: s.user,
      workspace: toWorkspace(workspace),
      role: s.role,
      recoveryCodesRemaining: await countUnusedRecoveryCodes(db, s.userId),
    };
  });

  /** Create a fresh set of 10 recovery codes (old ones stop working). Needs the password. */
  app.post(
    "/api/account/recovery-codes",
    { config: { rateLimit: { max: strict ? 5 : 1_000_000, timeWindow: "1 minute" } } },
    async (req) => {
      const s = await app.requireSession(req);
      const { password } = regenerateRecoveryCodesSchema.parse(req.body);
      const ctx = await auth.$context;
      const account = await ctx.internalAdapter.findCredentialAccount(s.userId);
      const ok = account?.password ? await ctx.password.verify({ password, hash: account.password }) : false;
      if (!ok) throw new UserError(400, "That password is not correct.");
      const codes = await regenerateRecoveryCodes(db, env.AUTH_SECRET, s.userId);
      await audit(db, { orgId: s.orgId, actorUserId: s.userId, action: "auth.recovery_codes_generated", ipAddress: req.ip });
      return { codes };
    },
  );

  /**
   * Public: reset a forgotten password with one recovery code.
   *
   * On success: the code is used up, the password is replaced, two-step login
   * is switched off (you may have lost your phone too), and every device is
   * signed out. Turn two-step login back on from Account afterwards.
   */
  app.post(
    "/api/account/recover",
    { config: { rateLimit: { max: strict ? 5 : 1_000_000, timeWindow: "15 minutes" } } },
    async (req) => {
      const input = recoverAccountSchema.parse(req.body);
      const ctx = await auth.$context;
      const found = await ctx.internalAdapter.findUserByEmail(input.email);
      const userId = found?.user.id ?? null;
      const valid = userId ? await consumeRecoveryCode(db, env.AUTH_SECRET, userId, input.code) : false;
      if (!userId || !valid) {
        throw new UserError(400, "That email and recovery code don't match. Check the code and try again.");
      }
      const hash = await ctx.password.hash(input.newPassword);
      await ctx.internalAdapter.updatePassword(userId, hash);
      await db.delete(authTwoFactors).where(eq(authTwoFactors.userId, userId));
      await db.update(authUsers).set({ twoFactorEnabled: false }).where(eq(authUsers.id, userId));
      await ctx.internalAdapter.deleteUserSessions(userId);
      const orgId = await getPrimaryOrgId(db, userId);
      if (orgId) {
        await audit(db, { orgId, actorUserId: userId, action: "auth.password_recovered", ipAddress: req.ip });
      }
      return { ok: true, recoveryCodesRemaining: await countUnusedRecoveryCodes(db, userId) };
    },
  );
}
