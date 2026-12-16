import type { FastifyInstance } from "fastify";
import { and, desc, eq, lt } from "drizzle-orm";
import { activityQuerySchema, updateWorkspaceSchema, type ActivityEntry, type Workspace } from "@quickle/shared";
import { activityLogs, organizations, withOrg } from "@quickle/db";
import { auditTx } from "../lib/audit.js";
import { UserError } from "../lib/errors.js";

export function toWorkspace(org: typeof organizations.$inferSelect): Workspace {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    timeZone: org.timeZone,
    businessLegalName: org.businessLegalName,
    businessWebsite: org.businessWebsite,
    businessPhone: org.businessPhone,
    businessEmail: org.businessEmail,
    businessAddress: org.businessAddress,
    businessDescription: org.businessDescription,
  };
}

export async function workspaceRoutes(app: FastifyInstance) {
  const { db } = app.ctx;

  app.get("/api/workspace", async (req) => {
    const s = await app.requireSession(req);
    return withOrg(db, s.orgId, async (tx) => {
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, s.orgId));
      if (!org) throw new UserError(404, "Workspace not found.");
      return toWorkspace(org);
    });
  });

  app.patch("/api/workspace", async (req) => {
    const s = await app.requireSession(req);
    if (s.role !== "owner" && s.role !== "admin") throw new UserError(403, "Only the owner can change business details.");
    const input = updateWorkspaceSchema.parse(req.body);
    return withOrg(db, s.orgId, async (tx) => {
      const [org] = await tx
        .update(organizations)
        .set(input)
        .where(eq(organizations.id, s.orgId))
        .returning();
      if (!org) throw new UserError(404, "Workspace not found.");
      await auditTx(tx, {
        orgId: s.orgId,
        actorUserId: s.userId,
        action: "workspace.updated",
        entityType: "organization",
        entityId: s.orgId,
        details: { fields: Object.keys(input) },
        ipAddress: req.ip,
      });
      return toWorkspace(org);
    });
  });

  /** The audit log, newest first. */
  app.get("/api/activity", async (req): Promise<{ entries: ActivityEntry[] }> => {
    const s = await app.requireSession(req);
    const q = activityQuerySchema.parse(req.query);
    const rows = await withOrg(db, s.orgId, (tx) =>
      tx
        .select()
        .from(activityLogs)
        .where(
          q.before
            ? and(eq(activityLogs.orgId, s.orgId), lt(activityLogs.createdAt, new Date(q.before)))
            : eq(activityLogs.orgId, s.orgId),
        )
        .orderBy(desc(activityLogs.createdAt))
        .limit(q.limit),
    );
    return {
      entries: rows.map((r) => ({
        id: r.id,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        details: r.details,
        // Single-user today: the only actor is you (or the system).
        actorName: r.actorUserId === s.userId ? s.user.name : r.actorUserId ? "Another user" : "System",
        ipAddress: r.ipAddress,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  });
}
