/**
 * Starts the API on an empty database for the browser tests (apps/web/e2e).
 * Refuses to run against any database whose name doesn't end in _e2e.
 */
import { sql } from "drizzle-orm";
import { createDb, runMigrations } from "@quickle/db";
import { buildApp } from "../app.js";
import { loadEnv } from "../env.js";

const env = loadEnv();
if (!new URL(env.DATABASE_URL).pathname.endsWith("_e2e")) {
  console.error("e2e-server only runs against a database named *_e2e");
  process.exit(1);
}
const { db } = createDb(env.DATABASE_URL);
await db.execute(sql`drop schema if exists public cascade`);
await db.execute(sql`drop schema if exists drizzle cascade`);
await db.execute(sql`create schema public`);
await runMigrations(db);
const app = await buildApp({ db, env });
await app.listen({ port: env.PORT, host: env.HOST });
