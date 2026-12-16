import { and, asc, eq, isNull, lt, lte, sql } from "drizzle-orm";
import { messageEvents, messages, webhookEvents, withOrg, type Database } from "@quickle/db";
import type { FastifyBaseLogger } from "fastify";
import type { Env } from "../env.js";
import { processWebhook, RetryLater } from "./messaging.js";
import { runCampaigns } from "./campaigns.js";
import { runWorkflows } from "../workflows/engine.js";
import { SendError, type SmsProvider } from "./provider.js";

const MAX_SEND_ATTEMPTS = 5;
const MAX_WEBHOOK_ATTEMPTS = 10;

/** Seconds to wait before retry n (1, 2, 3...): 30s, 2m, 8m, 30m. */
function backoff(attempt: number) {
  return Math.min(30 * 4 ** (attempt - 1), 1800);
}

export interface Messaging {
  provider: SmsProvider;
  /** Run the sender now instead of waiting for the next tick. Pass true after starting a campaign. */
  kick: (campaigns?: boolean) => void;
  /** Send everything due and process stored webhooks. Returns when done (for tests). */
  runOnce: () => Promise<void>;
  stop: () => void;
}

export function webhookUrl(env: Env) {
  return `${env.APP_URL.replace(/\/$/, "")}/api/webhooks/telnyx`;
}

export function createMessaging(db: Database, env: Env, provider: SmsProvider, log: FastifyBaseLogger): Messaging {
  let running: Promise<void> | null = null;
  let again = false;
  // Campaigns are paced per minute, so checking every 10 seconds is plenty.
  let lastCampaignPass = 0;
  let campaignsNow = false;

  async function sendDue() {
    for (;;) {
      // System lookup across workspaces: claim a batch of due messages.
      const batch = await db.transaction(async (tx) => {
        const rows = await tx
          .select({ id: messages.id, orgId: messages.orgId })
          .from(messages)
          .where(and(eq(messages.status, "queued"), lte(messages.nextAttemptAt, sql`now()`)))
          .orderBy(asc(messages.nextAttemptAt))
          .limit(20)
          .for("update", { skipLocked: true });
        for (const r of rows) {
          await tx.update(messages).set({ status: "sending", attempts: sql`${messages.attempts} + 1` }).where(eq(messages.id, r.id));
        }
        return rows;
      });
      if (!batch.length) return;
      for (const { id, orgId } of batch) await sendOne(id, orgId);
    }
  }

  async function sendOne(id: string, orgId: string) {
    const msg = await withOrg(db, orgId, async (tx) => (await tx.select().from(messages).where(eq(messages.id, id)))[0]);
    if (!msg) return;
    try {
      const res = await provider.send({ from: msg.fromNumber, to: msg.toNumber, text: msg.body, idempotencyKey: msg.idempotencyKey ?? msg.id, webhookUrl: webhookUrl(env) });
      await withOrg(db, orgId, async (tx) => {
        await tx
          .update(messages)
          .set({ status: "sent", telnyxMessageId: res.providerId, segments: res.parts || msg.segments, costAmount: res.costAmount ?? null, costCurrency: res.costCurrency ?? null, sentAt: sql`now()`, errorCode: null, errorMessage: null })
          .where(eq(messages.id, id));
        if (provider.kind === "fake") {
          // Nothing really goes out: show it as delivered straight away.
          await tx.update(messages).set({ status: "delivered", deliveredAt: sql`now()` }).where(eq(messages.id, id));
          await tx.insert(messageEvents).values({ orgId, messageId: id, status: "delivered", detail: { simulated: true }, occurredAt: new Date() });
        }
      });
    } catch (error) {
      const e = error instanceof SendError ? error : new SendError("Unexpected error while sending.", null, true);
      if (!(error instanceof SendError)) log.error({ err: error, messageId: id }, "send failed");
      const retry = e.retry && msg.attempts < MAX_SEND_ATTEMPTS;
      await withOrg(db, orgId, (tx) =>
        tx
          .update(messages)
          .set(
            retry
              ? { status: "queued", nextAttemptAt: sql`now() + make_interval(secs => ${backoff(msg.attempts)})`, errorCode: e.code, errorMessage: e.message }
              : { status: "failed", errorCode: e.code, errorMessage: e.message },
          )
          .where(eq(messages.id, id)),
      );
    }
  }

  /** A send that crashed mid-way is tried again; the idempotency key stops a double send. */
  async function recoverStuck() {
    await db
      .update(messages)
      .set({ status: "queued", nextAttemptAt: sql`now()` })
      .where(and(eq(messages.status, "sending"), lt(messages.updatedAt, sql`now() - interval '5 minutes'`)));
  }

  async function processWebhooks() {
    for (;;) {
      const batch = await db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(webhookEvents)
          .where(and(isNull(webhookEvents.processedAt), lt(webhookEvents.attempts, MAX_WEBHOOK_ATTEMPTS), lte(sql`${webhookEvents.receivedAt} + make_interval(secs => least(${webhookEvents.attempts} * ${webhookEvents.attempts} * 5, 600))`, sql`now()`)))
          .orderBy(asc(webhookEvents.receivedAt))
          .limit(50)
          .for("update", { skipLocked: true });
        for (const r of rows) await tx.update(webhookEvents).set({ attempts: sql`${webhookEvents.attempts} + 1` }).where(eq(webhookEvents.id, r.id));
        return rows;
      });
      if (!batch.length) return;
      for (const event of batch) {
        try {
          await processWebhook(db, event, () => {
            again = true;
          });
          await db.update(webhookEvents).set({ processedAt: sql`now()`, error: null }).where(eq(webhookEvents.id, event.id));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!(error instanceof RetryLater)) log.warn({ err: error, eventId: event.telnyxEventId }, "webhook processing failed");
          await db.update(webhookEvents).set({ error: message }).where(eq(webhookEvents.id, event.id));
        }
      }
    }
  }

  async function tick() {
    do {
      again = false;
      try {
        await processWebhooks();
        await recoverStuck();
        // In tests (worker off) campaigns are driven by hand with a chosen time.
        if (env.WORKER === "on" && (campaignsNow || Date.now() - lastCampaignPass >= 10_000)) {
          campaignsNow = false;
          lastCampaignPass = Date.now();
          await runCampaigns(db, new Date(), log);
        }
        // Workflow steps whose time has come (waits ending, new runs). Tests drive this by hand.
        if (env.WORKER === "on") await runWorkflows(db, new Date(), log);
        await sendDue();
      } catch (error) {
        log.error({ err: error }, "messaging worker error");
      }
    } while (again);
  }

  function runOnce() {
    if (running) {
      again = true;
      return running;
    }
    running = tick().finally(() => {
      running = null;
    });
    return running;
  }

  const timer = env.WORKER === "on" ? setInterval(() => void runOnce(), 2000) : null;
  timer?.unref();

  return {
    provider,
    kick: (campaigns = false) => {
      if (campaigns) campaignsNow = true;
      if (env.WORKER === "on") setImmediate(() => void runOnce());
    },
    runOnce,
    stop: () => {
      if (timer) clearInterval(timer);
    },
  };
}
