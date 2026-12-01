import { and, eq, isNotNull, lte } from "drizzle-orm"
import type { Logger } from "pino"
import { writeAuditLog } from "../audit.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { buildMentorStatusEmail, type Mailer } from "../mailer.js"

export const MENTOR_PROBATION_DAYS = 30
export const MENTOR_PROBATION_MIN_RATING = 4.0
export const MENTOR_PROBATION_MIN_SPOT_CHECK_AGREEMENT = 0.8

export interface MentorProbationResult {
  readonly evaluated: number
  readonly activated: number
  readonly flagged: number
}

export async function runMentorProbationJob(deps: {
  readonly db: CloudDatabase
  readonly mailer: Mailer
  readonly now?: () => number
  readonly logger?: Logger
}): Promise<MentorProbationResult> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const cutoff = new Date(nowDate.getTime() - MENTOR_PROBATION_DAYS * 24 * 60 * 60 * 1000)

  const due = await deps.db
    .select({
      mentor: schema.mentors,
      email: schema.users.email,
      display_name: schema.users.display_name,
    })
    .from(schema.mentors)
    .innerJoin(schema.users, eq(schema.mentors.user_id, schema.users.id))
    .where(
      and(
        eq(schema.mentors.status, "probation"),
        isNotNull(schema.mentors.probation_started_at),
        lte(schema.mentors.probation_started_at, cutoff),
      ),
    )

  let activated = 0
  let flagged = 0

  for (const row of due) {
    const rating = row.mentor.rating
    const agreement = row.mentor.spot_check_agreement
    const passed =
      rating !== null &&
      rating >= MENTOR_PROBATION_MIN_RATING &&
      agreement !== null &&
      agreement >= MENTOR_PROBATION_MIN_SPOT_CHECK_AGREEMENT

    if (passed) {
      await deps.db.transaction(async (tx) => {
        await tx
          .update(schema.mentors)
          .set({ status: "active", capacity: 20 })
          .where(eq(schema.mentors.id, row.mentor.id))
        await tx
          .update(schema.mentorApplications)
          .set({ status: "active", updated_at: nowDate })
          .where(eq(schema.mentorApplications.user_id, row.mentor.user_id))
        await tx
          .update(schema.users)
          .set({ role: "mentor", updated_at: nowDate })
          .where(and(eq(schema.users.id, row.mentor.user_id), eq(schema.users.role, "learner")))
        await writeAuditLog(tx, {
          action: "mentor.probation_activate",
          targetType: "mentor",
          targetId: row.mentor.id,
          before: { status: "probation", capacity: row.mentor.capacity, rating, spot_check_agreement: agreement },
          after: { status: "active", capacity: 20 },
          createdAt: nowDate,
        })
      })
      await deps.mailer.send(
        buildMentorStatusEmail({
          to: row.email,
          displayName: row.display_name,
          status: "active",
        }),
      )
      activated += 1
      continue
    }

    const [existingFlag] = await deps.db
      .select({ id: schema.adminFlags.id })
      .from(schema.adminFlags)
      .where(
        and(
          eq(schema.adminFlags.type, "mentor_probation"),
          eq(schema.adminFlags.target_type, "mentor"),
          eq(schema.adminFlags.target_id, row.mentor.id),
        ),
      )
    if (existingFlag) continue

    await deps.db.transaction(async (tx) => {
      await tx.insert(schema.adminFlags).values({
        type: "mentor_probation",
        target_type: "mentor",
        target_id: row.mentor.id,
        reason: "probation_review_required",
        details: {
          rating,
          spot_check_agreement: agreement,
          minimum_rating: MENTOR_PROBATION_MIN_RATING,
          minimum_spot_check_agreement: MENTOR_PROBATION_MIN_SPOT_CHECK_AGREEMENT,
        },
        created_at: nowDate,
      })
      await writeAuditLog(tx, {
        action: "mentor.probation_flag",
        targetType: "mentor",
        targetId: row.mentor.id,
        before: { status: "probation", rating, spot_check_agreement: agreement },
        after: { flagged: true },
        createdAt: nowDate,
      })
    })
    flagged += 1
    deps.logger?.warn(
      { mentorId: row.mentor.id, rating, spotCheckAgreement: agreement },
      "mentor probation needs admin review",
    )
  }

  return { evaluated: due.length, activated, flagged }
}
