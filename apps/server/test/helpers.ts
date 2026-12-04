import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import { authAccounts, authUsers, createDb, organizationMembers, organizations, runMigrations, type Database } from "@quickle/db";
import { buildApp } from "../src/app.js";
import { loadEnv, type Env } from "../src/env.js";
import type { SmsProvider } from "../src/sms/provider.js";

export const APP_URL = "http://localhost:5173";
export const ORIGIN = APP_URL;

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://quickle:quickle@localhost:5432/quickle_test";

export function testEnv(overrides: Partial<Record<keyof Env, string>> = {}): Env {
  return loadEnv({
    NODE_ENV: "test",
    APP_URL,
    DATABASE_URL: TEST_DATABASE_URL,
    AUTH_SECRET: "test-secret-test-secret-test-secret-0123456789",
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? "silent",
    RATE_LIMIT: "off",
    WORKER: "off",
    ...overrides,
  });
}

/** Wipe the test database and apply every migration from scratch. */
export async function freshDatabase() {
  const { db, pool } = createDb(TEST_DATABASE_URL, { max: 5 });
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`create schema public`);
  await runMigrations(db);
  return { db, pool };
}

export async function makeApp(db: Database, overrides: Partial<Record<keyof Env, string>> = {}, provider?: SmsProvider) {
  const app = await buildApp({ db, env: testEnv(overrides), provider });
  await app.ready();
  return app;
}

type App = Awaited<ReturnType<typeof makeApp>>;

/** Collect the cookies a response sets, ready to send back as a Cookie header. */
export function cookiesFrom(res: { headers: Record<string, unknown> }, previous = ""): string {
  const jar = new Map<string, string>();
  for (const part of previous.split(";").map((p) => p.trim()).filter(Boolean)) {
    const [k, ...v] = part.split("=");
    jar.set(k!, v.join("="));
  }
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  for (const c of list) {
    const [pair] = c.split(";");
    const [k, ...v] = pair!.split("=");
    const value = v.join("=");
    if (value === "" || /max-age=0/i.test(c)) jar.delete(k!.trim());
    else jar.set(k!.trim(), value);
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

export async function post(app: App, url: string, body: unknown, cookie = "", extraHeaders: Record<string, string> = {}) {
  return app.inject({
    method: "POST",
    url,
    payload: body as object,
    headers: { origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie } : {}), ...extraHeaders },
  });
}

export async function get(app: App, url: string, cookie = "", extraHeaders: Record<string, string> = {}) {
  return app.inject({ method: "GET", url, headers: { ...(cookie ? { cookie } : {}), ...extraHeaders } });
}

export const OWNER = { name: "Test Owner", email: "owner@example.com", password: "correct horse battery" };

export async function signUpOwner(app: App, owner = OWNER) {
  const res = await post(app, "/api/auth/sign-up/email", owner);
  if (res.statusCode !== 200) throw new Error(`sign-up failed: ${res.statusCode} ${res.body}`);
  return cookiesFrom(res);
}

export async function signIn(app: App, email: string, password: string) {
  const res = await post(app, "/api/auth/sign-in/email", { email, password });
  return { res, cookie: cookiesFrom(res) };
}

/**
 * Create a second user with their own workspace directly in the database.
 * (Sign-up is closed after the first account, so tests build "client B" by hand.)
 */
export async function createUserWithWorkspace(app: App, db: Database, user: { name: string; email: string; password: string }, workspaceName: string) {
  const ctx = await app.ctx.auth.$context;
  // Inserted directly: the sign-up path would (correctly) refuse a second user.
  const [created] = await db.insert(authUsers).values({ name: user.name, email: user.email }).returning();
  await db.insert(authAccounts).values({
    userId: created!.id,
    providerId: "credential",
    accountId: created!.id,
    password: await ctx.password.hash(user.password),
  });
  const [org] = await db
    .insert(organizations)
    .values({ name: workspaceName, slug: `ws-${created!.id.slice(0, 8)}` })
    .returning();
  await db.insert(organizationMembers).values({ orgId: org!.id, userId: created!.id, role: "owner" });
  return { userId: created!.id, orgId: org!.id };
}

/** RFC 6238 time-based code, as an authenticator app would show it. */
export function totp(base32Secret: string, time = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of base32Secret.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  }
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 1000 / 30)));
  const h = createHmac("sha1", bytes).update(counter).digest();
  const offset = h[h.length - 1]! & 0xf;
  const code = (h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, "0");
}

/** A signed-in test client: call the API like the browser does. */
export function client(app: App, cookie: string) {
  const send = async (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown) => {
    const res = await app.inject({
      method,
      url,
      ...(body !== undefined ? { payload: body as object } : {}),
      headers: { cookie, origin: ORIGIN, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    });
    return res;
  };
  const ok = async <T = any>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown): Promise<T> => {
    const res = await send(method, url, body);
    if (res.statusCode >= 400) throw new Error(`${method} ${url} → ${res.statusCode}: ${res.body}`);
    return (res.headers["content-type"]?.toString().includes("json") ? res.json() : res.body) as T;
  };
  return {
    send,
    get: <T = any>(url: string) => ok<T>("GET", url),
    post: <T = any>(url: string, body: unknown = {}) => ok<T>("POST", url, body),
    patch: <T = any>(url: string, body: unknown) => ok<T>("PATCH", url, body),
    put: <T = any>(url: string, body: unknown) => ok<T>("PUT", url, body),
    del: <T = any>(url: string, body?: unknown) => ok<T>("DELETE", url, body),
  };
}
