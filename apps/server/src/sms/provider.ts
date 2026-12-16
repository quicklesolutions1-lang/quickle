import { createPublicKey, verify } from "node:crypto";
import type { Env } from "../env.js";

export interface SendRequest {
  from: string;
  to: string;
  text: string;
  /** Same key = same message: Telnyx won't send it twice. */
  idempotencyKey: string;
  webhookUrl: string;
}

export interface SendResult {
  providerId: string;
  parts: number;
  costAmount?: string | null;
  costCurrency?: string | null;
}

/** A send that Telnyx refused. `retry` says whether trying again later can help. */
export class SendError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
    readonly retry: boolean,
  ) {
    super(message);
  }
}

export interface ProviderNumber {
  id: string;
  number: string;
  messagingProfileId: string | null;
}

export interface SmsProvider {
  kind: "telnyx" | "fake";
  send(req: SendRequest): Promise<SendResult>;
  listNumbers(): Promise<ProviderNumber[]>;
  /** Check a webhook really came from Telnyx. */
  verifyWebhook(rawBody: string, signature: string | undefined, timestamp: string | undefined): boolean;
  /** False when a webhook public key is set but can't be read (a typo when pasting it). */
  webhookKeyValid?: boolean;
}

const TELNYX = "https://api.telnyx.com/v2";

/** Telnyx error codes that won't succeed if retried (opted out, invalid number, blocked...). */
function isPermanent(status: number, code: string | null) {
  if (status === 429 || status >= 500) return false;
  if (code && ["40300", "40301", "40310", "40311", "40312", "40008", "40013", "40305"].includes(code)) return true;
  return status >= 400;
}

export function telnyxProvider(env: Env): SmsProvider {
  const key = env.TELNYX_API_KEY?.trim().replace(/^["']|["']$/g, "");
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    if (!key) throw new SendError("Telnyx isn't connected yet: the API key is missing on the server.", "no_api_key", false);
    let res: Response;
    try {
      res = await fetch(`${TELNYX}${path}`, {
        method,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new SendError("Couldn't reach Telnyx. Quickle will try again.", "network", true);
    }
    const json = (await res.json().catch(() => ({}))) as { data?: unknown; errors?: { code?: string; title?: string; detail?: string }[] };
    if (!res.ok) {
      const e = json.errors?.[0];
      const code = e?.code ?? String(res.status);
      if (res.status === 401) throw new SendError("Telnyx rejected the API key. Check it in the server settings.", code, false);
      throw new SendError(e?.detail || e?.title || `Telnyx error ${res.status}`, code, !isPermanent(res.status, e?.code ?? null));
    }
    return json.data;
  }

  let publicKey: ReturnType<typeof createPublicKey> | null = null;
  if (env.TELNYX_PUBLIC_KEY) {
    // Telnyx shows a base64 raw 32-byte Ed25519 key; wrap it as SPKI DER.
    // A badly pasted key must not stop Quickle from starting: incoming
    // webhooks are refused until it is fixed, and the Numbers page says so.
    try {
      const raw = Buffer.from(env.TELNYX_PUBLIC_KEY.trim().replace(/^["']|["']$/g, ""), "base64");
      const der = raw.length === 32 ? Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]) : raw;
      publicKey = createPublicKey({ key: der, format: "der", type: "spki" });
    } catch {
      console.error("TELNYX_PUBLIC_KEY can't be read. Copy it again from Telnyx (Keys & Credentials > Public Key).");
    }
  }

  return {
    kind: "telnyx",
    webhookKeyValid: !env.TELNYX_PUBLIC_KEY || publicKey !== null,
    async send(req) {
      const data = (await call(
        "POST",
        "/messages",
        { from: req.from, to: req.to, text: req.text, type: "SMS", webhook_url: req.webhookUrl, use_profile_webhooks: false },
        { "Idempotency-Key": req.idempotencyKey },
      )) as { id: string; parts?: number; cost?: { amount?: string | null; currency?: string | null } | null };
      return { providerId: data.id, parts: data.parts ?? 1, costAmount: data.cost?.amount ?? null, costCurrency: data.cost?.currency ?? null };
    },
    async listNumbers() {
      const out: ProviderNumber[] = [];
      for (let page = 1; page <= 10; page++) {
        const data = (await call("GET", `/phone_numbers?page[number]=${page}&page[size]=250`)) as { id: string; phone_number: string; messaging_profile_id?: string | null }[];
        out.push(...data.map((d) => ({ id: d.id, number: d.phone_number, messagingProfileId: d.messaging_profile_id ?? null })));
        if (data.length < 250) break;
      }
      return out;
    },
    verifyWebhook(rawBody, signature, timestamp) {
      if (!publicKey || !signature || !timestamp) return false;
      const ts = Number(timestamp);
      if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
      try {
        return verify(null, Buffer.from(`${timestamp}|${rawBody}`), publicKey, Buffer.from(signature, "base64"));
      } catch {
        return false;
      }
    },
  };
}

/**
 * Pretend provider for development and tests. Nothing leaves the server.
 * Sent messages are kept in `outbox` so tests can look at them.
 */
export function fakeProvider(): SmsProvider & { outbox: SendRequest[]; failNext: SendError | null } {
  const outbox: SendRequest[] = [];
  const seen = new Map<string, string>();
  const self = {
    kind: "fake" as const,
    outbox,
    failNext: null as SendError | null,
    async send(req: SendRequest) {
      if (self.failNext) {
        const e = self.failNext;
        self.failNext = null;
        throw e;
      }
      const existing = seen.get(req.idempotencyKey);
      if (existing) return { providerId: existing, parts: 1 };
      const providerId = `fake-${crypto.randomUUID()}`;
      seen.set(req.idempotencyKey, providerId);
      outbox.push(req);
      return { providerId, parts: 1, costAmount: "0.0000", costCurrency: "USD" };
    },
    async listNumbers() {
      return [];
    },
    verifyWebhook() {
      return true;
    },
  };
  return self;
}

export function createProvider(env: Env): SmsProvider {
  return env.SMS_PROVIDER === "telnyx" ? telnyxProvider(env) : fakeProvider();
}
