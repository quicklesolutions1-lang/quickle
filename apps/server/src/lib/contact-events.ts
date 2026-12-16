import { inArray, sql } from "drizzle-orm";
import { activityLogs, contacts, type OrgTx } from "@quickle/db";
import { eventFromAction, startWorkflows } from "../workflows/triggers.js";

/**
 * Record an event on one or more contacts' timelines (stored in the activity
 * log), bump their "last activity" time, and start any workflows it triggers.
 * Changes made by a workflow pass `triggers: false`, so workflows never set
 * each other off in a loop.
 */
export async function logContactEvents(
  tx: OrgTx,
  orgId: string,
  actorUserId: string | null,
  contactIds: string[],
  action: string,
  details: Record<string, unknown> = {},
  options: { touch?: boolean; triggers?: boolean } = {},
) {
  if (contactIds.length === 0) return;
  for (let i = 0; i < contactIds.length; i += 2000) {
    const chunk = contactIds.slice(i, i + 2000);
    await tx.insert(activityLogs).values(
      chunk.map((id) => ({ orgId, actorUserId, action, entityType: "contact", entityId: id, details })),
    );
    if (options.touch !== false) {
      await tx.update(contacts).set({ lastActivityAt: sql`now()` }).where(inArray(contacts.id, chunk));
    }
  }
  if (options.triggers !== false) {
    const event = eventFromAction(action, contactIds, details);
    if (event) await startWorkflows(tx, orgId, event);
  }
}
