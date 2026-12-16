/** Templates, phone numbers, keyword replies, Telnyx webhooks. */
import { asc, desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  defaultKeywordReplies,
  supportContactOf,
  keywordRepliesSchema,
  normalizePhone,
  phoneNumberInputSchema,
  phoneNumberUpdateSchema,
  templateInputSchema,
  type MessagingStatus,
  type PhoneNumberSummary,
  type TemplateSummary,
} from "@quickle/shared";
import { conversations, messageTemplates, organizations, phoneNumbers, webhookEvents, withOrg } from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { UserError } from "../lib/errors.js";
import { idParam, inWorkspace } from "../lib/route.js";
import { webhookUrl } from "../sms/worker.js";

function isUniqueViolation(error: unknown) {
  const e = error as { code?: string; cause?: { code?: string } };
  return e.code === "23505" || e.cause?.code === "23505";
}

export async function messagingRoutes(app: FastifyInstance) {
  /* ------------------------------ Templates ------------------------------ */

  app.get("/api/templates", async (req): Promise<TemplateSummary[]> =>
    inWorkspace(app, req, async (tx) => {
      const rows = await tx.select().from(messageTemplates).orderBy(asc(messageTemplates.name));
      return rows.map((t) => ({ id: t.id, name: t.name, body: t.body, category: t.category, updatedAt: t.updatedAt.toISOString() }));
    }),
  );

  app.post("/api/templates", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const input = templateInputSchema.parse(req.body);
      try {
        const [t] = await tx.insert(messageTemplates).values({ orgId: s.orgId, name: input.name, body: input.body, category: input.category ?? null }).returning();
        await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "template.created", entityType: "template", entityId: t!.id, details: { name: input.name } });
        reply.code(201);
        return { id: t!.id };
      } catch (error) {
        if (isUniqueViolation(error)) throw new UserError(409, "A template with that name already exists.");
        throw error;
      }
    }),
  );

  app.patch("/api/templates/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const input = templateInputSchema.partial().parse(req.body);
      try {
        const updated = await tx.update(messageTemplates).set(input).where(eq(messageTemplates.id, idParam(req))).returning();
        if (!updated.length) throw new UserError(404, "That template doesn't exist.");
        return { ok: true };
      } catch (error) {
        if (isUniqueViolation(error)) throw new UserError(409, "A template with that name already exists.");
        throw error;
      }
    }),
  );

  app.delete("/api/templates/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const deleted = await tx.delete(messageTemplates).where(eq(messageTemplates.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That template doesn't exist.");
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "template.deleted", entityType: "template", entityId: deleted[0]!.id, details: { name: deleted[0]!.name } });
      return { ok: true };
    }),
  );

  /* ------------------------------ Numbers ------------------------------ */

  app.get("/api/numbers", async (req): Promise<PhoneNumberSummary[]> =>
    inWorkspace(app, req, async (tx) => {
      const rows = await tx
        .select({ n: phoneNumbers, count: sql<number>`(select count(*) from conversations c where c.phone_number_id = phone_numbers.id)::int` })
        .from(phoneNumbers)
        .orderBy(desc(phoneNumbers.isDefault), asc(phoneNumbers.createdAt));
      return rows.map(({ n, count }) => ({ id: n.id, number: n.number, label: n.label, status: n.status, isDefault: n.isDefault, telnyxNumberId: n.telnyxNumberId, conversationCount: count }));
    }),
  );

  async function addNumber(req: FastifyRequest, number: string, label: string | null, telnyx?: { id: string; profile: string | null }) {
    return inWorkspace(app, req, async (tx, s) => {
      const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(phoneNumbers);
      try {
        const [row] = await tx
          .insert(phoneNumbers)
          .values({ orgId: s.orgId, number, label, isDefault: n === 0, telnyxNumberId: telnyx?.id ?? null, messagingProfileId: telnyx?.profile ?? null })
          .returning();
        await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "number.added", entityType: "phone_number", entityId: row!.id, details: { number } });
        return row!;
      } catch (error) {
        if (isUniqueViolation(error)) throw new UserError(409, "That number is already in Quickle.");
        throw error;
      }
    });
  }

  app.post("/api/numbers", async (req, reply) => {
    await app.requireSession(req);
    const input = phoneNumberInputSchema.parse(req.body);
    const number = normalizePhone(input.number);
    if (!number) throw new UserError(400, "That isn't a valid phone number.");
    const row = await addNumber(req, number, input.label ?? null);
    reply.code(201);
    return { id: row.id };
  });

  /** Add every number in the Telnyx account that Quickle doesn't have yet. */
  app.post("/api/numbers/sync", async (req) => {
    await app.requireSession(req);
    const remote = await app.messaging.provider.listNumbers().catch((e: Error) => {
      throw new UserError(502, e.message);
    });
    const existing = new Set((await app.ctx.db.select({ number: phoneNumbers.number }).from(phoneNumbers)).map((r) => r.number));
    let added = 0;
    for (const r of remote) {
      const number = normalizePhone(r.number);
      if (!number || existing.has(number)) continue;
      await addNumber(req, number, null, { id: r.id, profile: r.messagingProfileId });
      added++;
    }
    return { found: remote.length, added };
  });

  app.patch("/api/numbers/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const input = phoneNumberUpdateSchema.parse(req.body);
      const [n] = await tx.select().from(phoneNumbers).where(eq(phoneNumbers.id, id));
      if (!n) throw new UserError(404, "That number doesn't exist.");
      if (input.isDefault) {
        await tx.update(phoneNumbers).set({ isDefault: false }).where(eq(phoneNumbers.isDefault, true));
      }
      await tx
        .update(phoneNumbers)
        .set({ ...(input.label !== undefined ? { label: input.label } : {}), ...(input.status ? { status: input.status } : {}), ...(input.isDefault ? { isDefault: true } : {}) })
        .where(eq(phoneNumbers.id, id));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "number.updated", entityType: "phone_number", entityId: id, details: { fields: Object.keys(input) } });
      return { ok: true };
    }),
  );

  app.delete("/api/numbers/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const [used] = await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.phoneNumberId, id)).limit(1);
      if (used) throw new UserError(409, "This number has conversations, so it can't be removed. Turn it off instead to stop using it.");
      const deleted = await tx.delete(phoneNumbers).where(eq(phoneNumbers.id, id)).returning();
      if (!deleted.length) throw new UserError(404, "That number doesn't exist.");
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "number.removed", entityType: "phone_number", entityId: id, details: { number: deleted[0]!.number } });
      return { ok: true };
    }),
  );

  /* ------------------------------ Settings ------------------------------ */

  app.get("/api/messaging/status", async (req): Promise<MessagingStatus> =>
    inWorkspace(app, req, async (tx) => {
      const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(phoneNumbers);
      return {
        provider: app.messaging.provider.kind,
        apiKeySet: !!app.ctx.env.TELNYX_API_KEY,
        webhookKeySet: !!app.ctx.env.TELNYX_PUBLIC_KEY && app.messaging.provider.webhookKeyValid !== false,
        webhookUrl: webhookUrl(app.ctx.env),
        numbers: n,
      };
    }),
  );

  app.get("/api/messaging/keyword-replies", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, s.orgId));
      const supportContact = supportContactOf(org);
      return {
        help: org?.smsHelpReply ?? null,
        stop: org?.smsStopReply ?? null,
        start: org?.smsStartReply ?? null,
        defaults: defaultKeywordReplies(org?.name ?? "", supportContact),
        supportContact,
      };
    }),
  );

  app.put("/api/messaging/keyword-replies", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const input = keywordRepliesSchema.parse(req.body);
      const reqWord = (v: string | null, word: string) => {
        if (v && !v.toUpperCase().includes(word)) throw new UserError(400, `Carriers require this reply to mention ${word}.`);
        return v || null;
      };
      await tx
        .update(organizations)
        .set({ smsHelpReply: reqWord(input.help, "STOP"), smsStopReply: input.stop || null, smsStartReply: reqWord(input.start, "STOP") })
        .where(eq(organizations.id, s.orgId));
      await auditTx(tx, { orgId: s.orgId, actorUserId: s.userId, action: "messaging.keyword_replies_updated" });
      return { ok: true };
    }),
  );

  /* ------------------------------ Telnyx webhooks ------------------------------ */

  // Webhooks need the exact bytes Telnyx signed, so this route reads the raw body.
  await app.register(async (scope) => {
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    scope.post("/api/webhooks/telnyx", { config: { rateLimit: { max: 6000, timeWindow: "1 minute" } } }, async (req, reply) => {
      const raw = typeof req.body === "string" ? req.body : "";
      const ok = app.messaging.provider.verifyWebhook(raw, req.headers["telnyx-signature-ed25519"] as string | undefined, req.headers["telnyx-timestamp"] as string | undefined);
      if (!ok) return reply.code(401).send({ error: "Bad signature." });
      let parsed: { data?: { id?: string; event_type?: string; occurred_at?: string } };
      try {
        parsed = JSON.parse(raw);
      } catch {
        return reply.code(400).send({ error: "Bad JSON." });
      }
      const id = parsed.data?.id;
      const type = parsed.data?.event_type;
      if (!id || !type) return reply.code(400).send({ error: "Not a Telnyx event." });
      const occurred = parsed.data?.occurred_at && !Number.isNaN(Date.parse(parsed.data.occurred_at)) ? new Date(parsed.data.occurred_at) : null;
      // Saved first; a repeat delivery of the same event is ignored.
      await app.ctx.db.insert(webhookEvents).values({ telnyxEventId: id, eventType: type, payload: parsed, occurredAt: occurred }).onConflictDoNothing();
      app.messaging.kick();
      return { ok: true };
    });
  });

  /** Development only: pretend someone texted one of your numbers. */
  if (app.ctx.env.SMS_PROVIDER === "fake" && app.ctx.env.NODE_ENV !== "production") {
    app.post("/api/dev/inbound", async (req) => {
      const s = await app.requireSession(req);
      const input = z.object({ from: z.string(), text: z.string().max(1600), to: z.string().optional() }).parse(req.body);
      const from = normalizePhone(input.from);
      if (!from) throw new UserError(400, "That isn't a valid phone number.");
      const to = await withOrg(app.ctx.db, s.orgId, async (tx) => {
        if (input.to) return normalizePhone(input.to);
        const [n] = await tx.select().from(phoneNumbers).orderBy(desc(phoneNumbers.isDefault)).limit(1);
        return n?.number ?? null;
      });
      if (!to) throw new UserError(400, "Add a number first.");
      const id = crypto.randomUUID();
      await app.ctx.db.insert(webhookEvents).values({
        telnyxEventId: id,
        eventType: "message.received",
        occurredAt: new Date(),
        payload: { data: { id, event_type: "message.received", occurred_at: new Date().toISOString(), payload: { id: `fake-in-${id}`, direction: "inbound", text: input.text, from: { phone_number: from }, to: [{ phone_number: to }] } } },
      });
      await app.messaging.runOnce();
      return { ok: true };
    });
  }
}
