import { activityLogs, withOrg, type Database, type OrgTx } from "@quickle/db";

export interface AuditEntry {
  orgId: string;
  actorUserId: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
}

function row(entry: AuditEntry) {
  return {
    orgId: entry.orgId,
    actorUserId: entry.actorUserId,
    action: entry.action,
    entityType: entry.entityType ?? null,
    entityId: entry.entityId ?? null,
    details: entry.details ?? {},
    ipAddress: entry.ipAddress ?? null,
  };
}

/** Write an audit entry inside an existing organization-scoped transaction. */
export async function auditTx(tx: OrgTx, entry: AuditEntry) {
  await tx.insert(activityLogs).values(row(entry));
}

/** Write an audit entry in its own organization-scoped transaction. */
export async function audit(db: Database, entry: AuditEntry) {
  await withOrg(db, entry.orgId, (tx) => auditTx(tx, entry));
}
