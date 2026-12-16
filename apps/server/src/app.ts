import { randomUUID } from "node:crypto";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { ZodError } from "zod";
import type { Database } from "@quickle/db";
import { createAuth, type Auth } from "./auth.js";
import type { Env } from "./env.js";
import { UserError } from "./lib/errors.js";
import { getMemberships, type Membership } from "./lib/membership.js";
import { accountRoutes } from "./routes/account.js";
import { contactRoutes } from "./routes/contacts.js";
import { dataRoutes } from "./routes/data.js";
import { organizeRoutes } from "./routes/organize.js";
import { pipelineRoutes } from "./routes/pipelines.js";
import { taskRoutes } from "./routes/tasks.js";
import { workspaceRoutes } from "./routes/workspace.js";
import { inboxRoutes } from "./routes/inbox.js";
import { messagingRoutes } from "./routes/messaging.js";
import { siteRoutes } from "./routes/site.js";
import { workflowRoutes } from "./routes/workflows.js";
import { campaignRoutes } from "./routes/campaigns.js";
import { createProvider, type SmsProvider } from "./sms/provider.js";
import { createMessaging, type Messaging } from "./sms/worker.js";

export interface AppContext {
  db: Database;
  env: Env;
  auth: Auth;
}

export interface RequestSession {
  userId: string;
  user: { id: string; name: string; email: string; twoFactorEnabled: boolean };
  orgId: string;
  role: Membership["role"];
}

declare module "fastify" {
  interface FastifyInstance {
    ctx: AppContext;
    /** Every route, so tests can check each endpoint. */
    routeList: { method: string; url: string }[];
    requireSession: (req: FastifyRequest) => Promise<RequestSession>;
    /** Text sending and webhook processing. */
    messaging: Messaging;
  }
}

/** Header a browser may send to choose a workspace. It must be one the user belongs to. */
export const ORG_HEADER = "x-quickle-workspace";

function toWebHeaders(req: FastifyRequest): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : String(value));
  }
  return headers;
}

export async function buildApp({ db, env, provider }: { db: Database; env: Env; provider?: SmsProvider }) {
  const auth = createAuth(db, env);
  const appOrigin = new URL(env.APP_URL).origin;

  const app = Fastify({
    // In production Caddy sits in front on the same machine or private Docker network.
    trustProxy: env.NODE_ENV === "production" ? "loopback,uniquelocal" : false,
    bodyLimit: 1024 * 1024,
    genReqId: () => randomUUID(),
    logger:
      env.LOG_LEVEL === "silent"
        ? false
        : {
            level: env.LOG_LEVEL,
            // Secrets are blanked out of every log line.
            redact: {
              paths: [
                "req.headers.cookie",
                "req.headers.authorization",
                'res.headers["set-cookie"]',
                "*.password",
                "*.newPassword",
                "*.currentPassword",
                "*.code",
                "*.secret",
              ],
              censor: "[hidden]",
            },
          },
  });

  app.decorate("ctx", { db, env, auth });
  const messaging = createMessaging(db, env, provider ?? createProvider(env), app.log);
  app.decorate("messaging", messaging);
  app.addHook("onClose", async () => messaging.stop());
  const routeList: { method: string; url: string }[] = [];
  app.decorate("routeList", routeList);
  app.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) routeList.push({ method, url: route.url });
  });

  // Only JSON bodies are accepted (text/plain is a classic cross-site trick).
  app.removeContentTypeParser("text/plain");

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    strictTransportSecurity: env.APP_URL.startsWith("https://"),
  });

  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT === "on" ? 300 : 1_000_000,
    timeWindow: "1 minute",
  });

  // Cross-site request forgery protection: any request that changes data
  // must come from Quickle's own pages.
  app.addHook("onRequest", async (req, reply) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
    if (!req.url.startsWith("/api/")) return;
    // Telnyx webhooks come from Telnyx, not a browser; they're checked by signature instead.
    if (req.url.startsWith("/api/webhooks/")) return;
    const origin = req.headers.origin;
    if (origin !== appOrigin) {
      return reply.code(403).send({ error: "This request was blocked for your security. Reload the page and try again." });
    }
  });

  app.addHook("onSend", async (req, reply) => {
    if (req.url.startsWith("/api/")) reply.header("cache-control", "no-store");
  });

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof UserError) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: error.issues[0]?.message ?? "Some fields are not valid.", fields: error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    }
    const err = error as { statusCode?: number; message?: string };
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: err.statusCode === 429 ? "Too many attempts. Please wait a minute and try again." : "That request could not be processed." });
    }
    req.log.error({ err: error }, "unhandled error");
    return reply.code(500).send({ error: "Something went wrong on our side.", reference: req.id });
  });

  app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: "Not found." }));

  /** Resolve the signed-in user and the workspace this request acts on. */
  app.decorate("requireSession", async (req: FastifyRequest): Promise<RequestSession> => {
    const result = await auth.api.getSession({ headers: toWebHeaders(req) });
    if (!result) throw new UserError(401, "Please sign in.");
    const memberships = await getMemberships(db, result.user.id);
    const requested = req.headers[ORG_HEADER];
    const membership =
      typeof requested === "string" ? memberships.find((m) => m.orgId === requested) : memberships[0];
    if (!membership) throw new UserError(403, "You don't have access to this workspace.");
    return {
      userId: result.user.id,
      user: {
        id: result.user.id,
        name: result.user.name,
        email: result.user.email,
        twoFactorEnabled: !!(result.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled,
      },
      orgId: membership.orgId,
      role: membership.role,
    };
  });

  // Login system endpoints (sign in, sign out, two-step login, change password...).
  app.route({
    method: ["GET", "POST"],
    url: "/api/auth/*",
    config: { rateLimit: { max: env.RATE_LIMIT === "on" ? 60 : 1_000_000, timeWindow: "1 minute" } },
    async handler(req: FastifyRequest, reply: FastifyReply) {
      const url = new URL(req.url, env.APP_URL);
      const headers = toWebHeaders(req);
      // Always replace this header with the address Fastify trusts, so a
      // visitor can't dodge the sign-in rate limit by faking their IP.
      headers.set("x-forwarded-for", req.ip);
      const response = await auth.handler(
        new Request(url, {
          method: req.method,
          headers,
          body: req.method === "GET" || req.body === undefined ? undefined : JSON.stringify(req.body),
        }),
      );
      reply.status(response.status);
      for (const cookie of response.headers.getSetCookie()) reply.header("set-cookie", cookie);
      response.headers.forEach((value, key) => {
        if (key !== "set-cookie" && key !== "content-length") reply.header(key, value);
      });
      const text = await response.text();
      return reply.send(text.length ? text : null);
    },
  });

  app.get("/api/health", async () => ({ ok: true }));

  await app.register(accountRoutes);
  await app.register(workspaceRoutes);
  await app.register(contactRoutes);
  await app.register(organizeRoutes);
  await app.register(dataRoutes);
  await app.register(pipelineRoutes);
  await app.register(taskRoutes);
  await app.register(inboxRoutes);
  await app.register(messagingRoutes);
  await app.register(campaignRoutes);
  await app.register(workflowRoutes);
  await app.register(siteRoutes);

  return app;
}
