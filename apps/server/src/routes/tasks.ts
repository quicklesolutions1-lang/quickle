import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, gte, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { contactDisplayName, taskInputSchema, taskQuerySchema, taskUpdateSchema, type TaskEntry } from "@quickle/shared";
import { contacts, organizations, tasks } from "@quickle/db";
import { logContactEvents } from "../lib/contact-events.js";
import { getContactRow } from "../lib/contacts.js";
import { UserError } from "../lib/errors.js";
import { idParam, inWorkspace } from "../lib/route.js";
import { addDays, todayIn, zonedMidnight } from "../lib/time.js";

export async function taskRoutes(app: FastifyInstance) {
  app.get("/api/tasks", async (req): Promise<TaskEntry[]> =>
    inWorkspace(app, req, async (tx, s) => {
      const q = taskQuerySchema.parse(req.query);
      const [org] = await tx.select({ timeZone: organizations.timeZone }).from(organizations);
      const tz = q.timeZone ?? org?.timeZone ?? "America/New_York";
      const today = todayIn(tz);
      const startToday = zonedMidnight(today, tz);
      const startTomorrow = zonedMidnight(addDays(today, 1), tz);

      const conds: SQL[] = [];
      if (q.contactId) conds.push(eq(tasks.contactId, q.contactId));
      let order: SQL[] = [sql`${tasks.dueAt} asc nulls last`, asc(tasks.createdAt)];
      switch (q.view) {
        case "open":
          conds.push(eq(tasks.status, "open"));
          break;
        case "due_today":
          conds.push(eq(tasks.status, "open"), gte(tasks.dueAt, startToday), lt(tasks.dueAt, startTomorrow));
          break;
        case "overdue":
          conds.push(eq(tasks.status, "open"), isNotNull(tasks.dueAt), lt(tasks.dueAt, startToday));
          break;
        case "upcoming":
          conds.push(eq(tasks.status, "open"), gte(tasks.dueAt, startTomorrow));
          break;
        case "done":
          conds.push(eq(tasks.status, "done"));
          order = [desc(tasks.completedAt)];
          break;
      }
      const rows = await tx
        .select({ task: tasks, contact: contacts })
        .from(tasks)
        .leftJoin(contacts, eq(contacts.id, tasks.contactId))
        .where(and(...conds))
        .orderBy(...order)
        .limit(500);
      return rows.map(({ task, contact }) => ({
        id: task.id,
        title: task.title,
        description: task.description,
        contactId: task.contactId,
        contactName: contact ? contactDisplayName(contact) : null,
        dueAt: task.dueAt?.toISOString() ?? null,
        priority: task.priority,
        status: task.status,
        assignedToMe: task.assigneeId === s.userId,
        completedAt: task.completedAt?.toISOString() ?? null,
        createdAt: task.createdAt.toISOString(),
      }));
    }),
  );

  app.post("/api/tasks", async (req, reply) =>
    inWorkspace(app, req, async (tx, s) => {
      const input = taskInputSchema.parse(req.body);
      if (input.contactId) await getContactRow(tx, input.contactId);
      const [task] = await tx
        .insert(tasks)
        .values({
          orgId: s.orgId,
          title: input.title,
          description: input.description ?? null,
          contactId: input.contactId ?? null,
          dueAt: input.dueAt ? new Date(input.dueAt) : null,
          priority: input.priority ?? "normal",
          assigneeId: input.assignToMe === false ? null : s.userId,
        })
        .returning();
      if (input.contactId) await logContactEvents(tx, s.orgId, s.userId, [input.contactId], "contact.task_created", { title: input.title });
      reply.code(201);
      return { id: task!.id };
    }),
  );

  app.patch("/api/tasks/:id", async (req) =>
    inWorkspace(app, req, async (tx, s) => {
      const id = idParam(req);
      const input = taskUpdateSchema.parse(req.body);
      const [task] = await tx.select().from(tasks).where(eq(tasks.id, id));
      if (!task) throw new UserError(404, "That task doesn't exist.");
      if (input.contactId) await getContactRow(tx, input.contactId);
      const set: Partial<typeof tasks.$inferInsert> = {};
      if (input.title !== undefined) set.title = input.title;
      if (input.description !== undefined) set.description = input.description;
      if (input.contactId !== undefined) set.contactId = input.contactId;
      if (input.dueAt !== undefined) set.dueAt = input.dueAt ? new Date(input.dueAt) : null;
      if (input.priority !== undefined) set.priority = input.priority;
      if (input.assignToMe !== undefined) set.assigneeId = input.assignToMe ? s.userId : null;
      if (input.status !== undefined && input.status !== task.status) {
        set.status = input.status;
        set.completedAt = input.status === "done" ? new Date() : null;
      }
      await tx.update(tasks).set(set).where(eq(tasks.id, id));
      if (set.status === "done" && task.contactId) {
        await logContactEvents(tx, s.orgId, s.userId, [task.contactId], "contact.task_completed", { title: task.title });
      }
      return { ok: true };
    }),
  );

  app.delete("/api/tasks/:id", async (req) =>
    inWorkspace(app, req, async (tx) => {
      const deleted = await tx.delete(tasks).where(eq(tasks.id, idParam(req))).returning();
      if (!deleted.length) throw new UserError(404, "That task doesn't exist.");
      return { ok: true };
    }),
  );
}
