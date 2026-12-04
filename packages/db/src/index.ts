import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema.js";

export * from "./schema.js";
export { schema };

export type Database = NodePgDatabase<typeof schema>;
/** A transaction that is scoped to one organization (see withOrg). */
export type OrgTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));

/** The restricted database role every business-data query runs as. */
export const APP_ROLE = "quickle_app";

export function createDb(connectionString: string, options: { max?: number } = {}) {
  const pool = new pg.Pool({ connectionString, max: options.max ?? 10 });
  const db = drizzle(pool, { schema });
  return { pool, db };
}

export async function runMigrations(db: Database) {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Run `fn` inside a transaction that can only see one organization's data.
 *
 * Two things happen before `fn` runs:
 *  1. app.org_id is set for this transaction only.
 *  2. The transaction switches to the restricted quickle_app role, so
 *     PostgreSQL's row-level security hides every other organization's rows
 *     and rejects writes into them, even if application code has a bug.
 *
 * All business-data reads and writes must go through this function.
 */
export async function withOrg<T>(db: Database, orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(orgId)) throw new Error("withOrg: invalid organization id");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    await tx.execute(sql.raw(`set local role ${APP_ROLE}`));
    return fn(tx);
  });
}
