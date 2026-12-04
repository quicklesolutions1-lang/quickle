import { randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import { count, eq } from "drizzle-orm";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@quickle/shared";
import { authSchema, authUsers, organizationMembers, organizations, type Database } from "@quickle/db";
import type { Env } from "./env.js";
import { audit } from "./lib/audit.js";
import { getPrimaryOrgId } from "./lib/membership.js";

const THIRTY_DAYS = 60 * 60 * 24 * 30;

export async function countUsers(db: Database) {
  const [row] = await db.select({ n: count() }).from(authUsers);
  return row?.n ?? 0;
}

function clientIp(headers: Headers | undefined | null): string | null {
  const forwarded = headers?.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || null;
}

/**
 * Login system. Quickle is single-user: the very first sign-up creates the
 * owner account and its workspace, and every later sign-up is refused.
 */
export function createAuth(db: Database, env: Env) {
  const secure = env.APP_URL.startsWith("https://");

  return betterAuth({
    appName: "Quickle",
    baseURL: env.APP_URL,
    basePath: "/api/auth",
    secret: env.AUTH_SECRET,
    trustedOrigins: [new URL(env.APP_URL).origin],
    telemetry: { enabled: false },
    database: drizzleAdapter(db, { provider: "pg", schema: authSchema }),
    advanced: {
      cookiePrefix: "quickle",
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
      database: { generateId: "uuid" },
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    },
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      revokeSessionsOnPasswordReset: true,
    },
    session: {
      expiresIn: THIRTY_DAYS,
      updateAge: 60 * 60 * 24,
    },
    rateLimit: {
      enabled: env.RATE_LIMIT === "on",
      storage: "memory",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
        "/two-factor/verify-totp": { window: 60, max: 5 },
        "/two-factor/verify-backup-code": { window: 60, max: 5 },
        "/change-password": { window: 60, max: 5 },
      },
    },
    plugins: [
      twoFactor({
        issuer: "Quickle",
        // Lost phone: use a recovery code on the "Forgot password" page.
        backupCodeOptions: { amount: 10 },
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // Guard against two sign-ups racing past the "first user only" check.
            if ((await countUsers(db)) > 1) {
              await db.delete(authUsers).where(eq(authUsers.id, user.id));
              throw new APIError("FORBIDDEN", { message: "Quickle already has an owner account." });
            }
            const [org] = await db
              .insert(organizations)
              .values({ name: "My workspace", slug: `ws-${randomBytes(4).toString("hex")}` })
              .returning({ id: organizations.id });
            if (!org) throw new Error("Could not create workspace");
            await db.insert(organizationMembers).values({ orgId: org.id, userId: user.id, role: "owner" });
            await audit(db, {
              orgId: org.id,
              actorUserId: user.id,
              action: "account.created",
              entityType: "user",
              entityId: user.id,
            });
          },
        },
        update: {
          // Two-step login is switched on only after the first correct code.
          after: async (user, ctx) => {
            if ((user as { twoFactorEnabled?: boolean }).twoFactorEnabled && ctx?.path === "/two-factor/verify-totp") {
              await logForUser(db, user.id, "auth.two_factor_enabled", ctx.headers);
            }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-up/email" && (await countUsers(db)) > 0) {
          throw new APIError("FORBIDDEN", {
            message: "Sign-up is closed. Quickle already has an owner account.",
          });
        }
        if (ctx.path === "/sign-out") {
          const current = await getSessionFromCtx(ctx).catch(() => null);
          if (current) await logForUser(db, current.user.id, "auth.sign_out", ctx.headers);
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        const failed = isAPIError(returned);
        const headers = ctx.headers;
        const sessionUserId = ctx.context.session?.user.id ?? ctx.context.newSession?.user.id;

        switch (ctx.path) {
          case "/sign-in/email": {
            if (failed) {
              const email = typeof ctx.body?.email === "string" ? ctx.body.email.toLowerCase() : null;
              const found = email ? await ctx.context.internalAdapter.findUserByEmail(email) : null;
              if (found) await logForUser(db, found.user.id, "auth.sign_in_failed", headers);
            } else if (ctx.context.newSession) {
              await logForUser(db, ctx.context.newSession.user.id, "auth.sign_in", headers);
            }
            // Otherwise the password was right and the two-step code is checked next.
            break;
          }
          case "/two-factor/verify-totp":
          case "/two-factor/verify-backup-code": {
            if (!failed && ctx.context.newSession) {
              await logForUser(db, ctx.context.newSession.user.id, "auth.sign_in", headers, { twoStep: true });
            }
            break;
          }
          case "/change-password":
            if (!failed && sessionUserId) await logForUser(db, sessionUserId, "auth.password_changed", headers);
            break;
          case "/two-factor/disable":
            if (!failed && sessionUserId) await logForUser(db, sessionUserId, "auth.two_factor_disabled", headers);
            break;
          case "/update-user":
            if (!failed && sessionUserId) await logForUser(db, sessionUserId, "account.profile_updated", headers);
            break;
          case "/revoke-sessions":
            if (!failed && sessionUserId) await logForUser(db, sessionUserId, "auth.sign_out_everywhere", headers);
            break;
        }
      }),
    },
  });

  async function logForUser(
    database: Database,
    userId: string,
    action: string,
    headers: Headers | undefined | null,
    details?: Record<string, unknown>,
  ) {
    const orgId = await getPrimaryOrgId(database, userId);
    if (!orgId) return;
    await audit(database, { orgId, actorUserId: userId, action, ipAddress: clientIp(headers), details });
  }
}

export type Auth = ReturnType<typeof createAuth>;
