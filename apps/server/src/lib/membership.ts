import { asc, eq } from "drizzle-orm";
import { organizationMembers, type Database } from "@quickle/db";

export interface Membership {
  orgId: string;
  role: "owner" | "admin" | "employee";
}

/**
 * The organizations a user belongs to. This is a system lookup (it runs
 * before an organization is chosen), so it reads only the membership table.
 */
export async function getMemberships(db: Database, userId: string): Promise<Membership[]> {
  return db
    .select({ orgId: organizationMembers.orgId, role: organizationMembers.role })
    .from(organizationMembers)
    .where(eq(organizationMembers.userId, userId))
    .orderBy(asc(organizationMembers.createdAt));
}

export async function getPrimaryOrgId(db: Database, userId: string): Promise<string | null> {
  const [first] = await getMemberships(db, userId);
  return first?.orgId ?? null;
}
