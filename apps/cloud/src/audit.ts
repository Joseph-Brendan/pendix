import type { DbExecutor } from "./credits.js"
import { schema } from "./db/schema.js"

export interface AuditLogInput {
  readonly actorUserId?: string | null
  readonly action: string
  readonly targetType: string
  readonly targetId: string
  readonly before?: unknown
  readonly after?: unknown
  readonly createdAt?: Date
}

export async function writeAuditLog(db: DbExecutor, input: AuditLogInput): Promise<string> {
  const [row] = await db
    .insert(schema.auditLog)
    .values({
      actor_user_id: input.actorUserId ?? null,
      action: input.action,
      target_type: input.targetType,
      target_id: input.targetId,
      before: input.before ?? null,
      after: input.after ?? null,
      ...(input.createdAt ? { created_at: input.createdAt } : {}),
    })
    .returning({ id: schema.auditLog.id })
  return row!.id
}
