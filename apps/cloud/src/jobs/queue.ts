import crypto from "node:crypto"
import { and, asc, eq, isNull, lte, or } from "drizzle-orm"
import type { DbExecutor } from "../credits.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"

export type JobRow = typeof schema.jobs.$inferSelect

export const DEFAULT_JOB_LEASE_MS = 2 * 60 * 1000
export const JOB_LEASE_HEARTBEAT_MS = 30 * 1000

export interface EnqueueJobInput {
  readonly kind: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly runAt?: Date
  readonly createdAt?: Date
}

export async function enqueueJob(db: DbExecutor, input: EnqueueJobInput): Promise<JobRow> {
  const now = input.createdAt ?? new Date()
  const [created] = await db
    .insert(schema.jobs)
    .values({
      kind: input.kind,
      payload: input.payload,
      status: "pending",
      attempts: 0,
      run_at: input.runAt ?? now,
      created_at: now,
      updated_at: now,
    })
    .returning()

  return created!
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; cause?: { code?: string } } | null
  return candidate?.code === "23505" || candidate?.cause?.code === "23505"
}

/**
 * Claims the next due pending job of the given kind using
 * SELECT ... FOR UPDATE SKIP LOCKED inside a transaction.
 *
 * Before claiming, any running job of this kind whose lease has expired is put
 * back on the queue. A worker that crashes mid-job therefore cannot strand the
 * job forever; the next worker picks it up. attempts is left alone here so the
 * normal attempt limit still applies after the recovery run.
 */
export async function claimNextJob(
  db: CloudDatabase,
  kind: string,
  now = new Date(),
  leaseMs = DEFAULT_JOB_LEASE_MS,
): Promise<JobRow | undefined> {
  return db.transaction(async (tx) => {
    await tx
      .update(schema.jobs)
      .set({
        status: "pending",
        locked_until: null,
        lease_owner: null,
        run_at: now,
        updated_at: now,
      })
      .where(
        and(
          eq(schema.jobs.kind, kind),
          eq(schema.jobs.status, "running"),
          or(isNull(schema.jobs.locked_until), lte(schema.jobs.locked_until, now)),
        ),
      )

    const [job] = await tx
      .select()
      .from(schema.jobs)
      .where(and(eq(schema.jobs.kind, kind), eq(schema.jobs.status, "pending"), lte(schema.jobs.run_at, now)))
      .orderBy(asc(schema.jobs.run_at), asc(schema.jobs.created_at))
      .limit(1)
      .for("update", { skipLocked: true })

    if (!job) return undefined

    const [claimed] = await tx
      .update(schema.jobs)
      .set({
        status: "running",
        attempts: job.attempts + 1,
        locked_until: new Date(now.getTime() + leaseMs),
        lease_owner: crypto.randomUUID(),
        updated_at: now,
      })
      .where(eq(schema.jobs.id, job.id))
      .returning()

    return claimed
  })
}

/**
 * Renews a running job's lease. The owner token makes sure a worker that lost
 * its lease cannot keep extending a job that another worker now owns.
 */
export async function renewJobLease(
  db: CloudDatabase,
  jobId: string,
  leaseOwner: string,
  now = new Date(),
  leaseMs = DEFAULT_JOB_LEASE_MS,
): Promise<boolean> {
  const [renewed] = await db
    .update(schema.jobs)
    .set({
      locked_until: new Date(now.getTime() + leaseMs),
      updated_at: now,
    })
    .where(
      and(
        eq(schema.jobs.id, jobId),
        eq(schema.jobs.status, "running"),
        eq(schema.jobs.lease_owner, leaseOwner),
      ),
    )
    .returning({ id: schema.jobs.id })
  return Boolean(renewed)
}

export { isUniqueViolation }
