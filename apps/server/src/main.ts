import { createDb, runMigrations } from "@quickle/db";
import { buildApp } from "./app.js";
import { loadEnv } from "./env.js";

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
await runMigrations(db);
const app = await buildApp({ db, env });

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: env.PORT, host: env.HOST });
