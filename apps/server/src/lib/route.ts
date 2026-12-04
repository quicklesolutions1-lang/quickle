import type { FastifyInstance, FastifyRequest } from "fastify";
import { withOrg, type OrgTx } from "@quickle/db";
import type { RequestSession } from "../app.js";

/**
 * Run a handler for the signed-in user inside their workspace's
 * organization-scoped transaction (row-level security on).
 */
export async function inWorkspace<T>(
  app: FastifyInstance,
  req: FastifyRequest,
  fn: (tx: OrgTx, s: RequestSession) => Promise<T>,
): Promise<T> {
  const s = await app.requireSession(req);
  return withOrg(app.ctx.db, s.orgId, (tx) => fn(tx, s));
}

export function idParam(req: FastifyRequest, name = "id"): string {
  const v = (req.params as Record<string, string>)[name];
  if (!v || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
    const err = new Error("Not found.") as Error & { statusCode: number };
    err.statusCode = 404;
    throw err;
  }
  return v;
}
