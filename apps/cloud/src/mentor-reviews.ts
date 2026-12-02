import { RUBRIC_CRITERIA, countWords, type PromptScores } from "@pendix/shared/rubric"
import crypto from "node:crypto"
import { and, desc, eq, gte, inArray, isNull, lt, ne } from "drizzle-orm"
import type { Logger } from "pino"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"
import {
  buildMentorReviewCompletedLearnerEmail,
  buildMentorReviewMissedEmail,
  buildMentorReviewReadyEmail,
  buildMentorReviewReminderEmail,
  buildSpotCheckAssignedEmail,
  type Mailer,
} from "./mailer.js"

export const MENTOR_REVIEW_PROMPT_LIMIT = 10
export const MENTOR_REVIEW_FEEDBACK_MIN_WORDS = 40
export const MENTOR_REVIEW_SPOT_CHECK_RATE = 0.05
const DAY_MS = 24 * 60 * 60 * 1000

export interface MentorReviewDeps {
  readonly db: CloudDatabase
  readonly mailer?: Mailer
  readonly now?: () => number
  readonly spotCheckRate?: number
  readonly logger?: Logger
}

export interface MentorReviewWindow {
  readonly weekKey: string
  readonly weekStart: Date
  readonly weekEnd: Date
  readonly dueAt: Date
}

function utcMonday(date: Date): Date {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = copy.getUTCDay()
  copy.setUTCDate(copy.getUTCDate() - (day === 0 ? 6 : day - 1))
  return copy
}

export function mentorReviewWindow(now: Date): MentorReviewWindow {
  const thisMonday = utcMonday(now)
  const weekStart = new Date(thisMonday.getTime() - 7 * DAY_MS)
  const weekEnd = thisMonday
  const dueAt = new Date(thisMonday.getTime() + 6 * DAY_MS + 23 * 60 * 60 * 1000 + 59 * 60 * 1000 + 59 * 1000)
  return {
    weekKey: weekStart.toISOString().slice(0, 10),
    weekStart,
    weekEnd,
    dueAt,
  }
}

function recordsFromJson(raw: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as readonly Record<string, unknown>[]
  if (raw && typeof raw === "object" && "records" in raw && Array.isArray((raw as { records?: unknown }).records)) {
    return (raw as { records: readonly Record<string, unknown>[] }).records
  }
  return []
}

export function promptTextFromRecord(raw: unknown, promptIndex: number): string {
  const prompts = recordsFromJson(raw).filter((record) => record.type === "prompt")
  const text = prompts[promptIndex]?.text
  return typeof text === "string" ? text : `Prompt ${promptIndex + 1}`
}

export async function selectReviewGradeIds(
  db: CloudDatabase,
  learnerUserId: string,
  window: MentorReviewWindow,
): Promise<string[]> {
  const sessions = await db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(
      and(
        eq(schema.sessions.user_id, learnerUserId),
        eq(schema.sessions.status, "graded"),
        gte(schema.sessions.graded_at, window.weekStart),
        lt(schema.sessions.graded_at, window.weekEnd),
      ),
    )
  if (sessions.length === 0) return []
  const sessionIds = sessions.map((session) => session.id)
  const grades = await db
    .select()
    .from(schema.grades)
    .where(inArray(schema.grades.session_id, sessionIds))
  if (grades.length === 0) return []

  const disputes = await db
    .select({ target_id: schema.auditLog.target_id })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.action, "grade.disputed"),
        eq(schema.auditLog.target_type, "grade"),
        inArray(
          schema.auditLog.target_id,
          grades.map((grade) => grade.id),
        ),
      ),
    )
  const disputed = new Set(disputes.map((row) => row.target_id))
  const sorted = [...grades].sort((left, right) => {
    const leftDisputed = disputed.has(left.id) ? 1 : 0
    const rightDisputed = disputed.has(right.id) ? 1 : 0
    if (leftDisputed !== rightDisputed) return rightDisputed - leftDisputed
    if (left.total !== right.total) return left.total - right.total
    if (left.confidence !== right.confidence) return left.confidence - right.confidence
    return left.created_at.getTime() - right.created_at.getTime()
  })
  return sorted.slice(0, MENTOR_REVIEW_PROMPT_LIMIT).map((grade) => grade.id)
}

export async function createWeeklyMentorReviews(
  deps: MentorReviewDeps,
): Promise<{ readonly created: number }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  if (nowDate.getUTCDay() !== 1) return { created: 0 }
  const window = mentorReviewWindow(nowDate)
  const matches = await deps.db
    .select({
      match: schema.matches,
      mentor_email: schema.users.email,
      mentor_name: schema.users.display_name,
    })
    .from(schema.matches)
    .innerJoin(schema.users, eq(schema.matches.mentor_user_id, schema.users.id))
    .where(eq(schema.matches.status, "active"))

  let created = 0
  for (const row of matches) {
    const [existing] = await deps.db
      .select({ id: schema.reviews.id })
      .from(schema.reviews)
      .where(
        and(
          eq(schema.reviews.match_id, row.match.id),
          eq(schema.reviews.week_key, window.weekKey),
        ),
      )
    if (existing) continue
    const gradeIds = await selectReviewGradeIds(deps.db, row.match.learner_user_id, window)
    if (gradeIds.length === 0) continue
    const [learner] = await deps.db
      .select({
        display_name: schema.users.display_name,
        mentoring_paused_at: schema.users.mentoring_paused_at,
      })
      .from(schema.users)
      .where(eq(schema.users.id, row.match.learner_user_id))
    if (!learner || learner.mentoring_paused_at) continue
    await deps.db.insert(schema.reviews).values({
      match_id: row.match.id,
      reviewer_user_id: row.match.mentor_user_id,
      learner_user_id: row.match.learner_user_id,
      week_key: window.weekKey,
      status: "pending",
      grade_ids: gradeIds,
      due_at: window.dueAt,
      created_at: nowDate,
    })
    created += 1
    if (deps.mailer) {
      try {
        await deps.mailer.send(
          buildMentorReviewReadyEmail({
            to: row.mentor_email,
            mentorName: row.mentor_name,
            learnerName: learner.display_name,
            promptCount: gradeIds.length,
            dueAt: window.dueAt,
          }),
        )
      } catch (error) {
        deps.logger?.warn({ err: error }, "mentor review ready email failed")
      }
    }
  }
  return { created }
}

export async function sendMentorReviewReminders(
  deps: MentorReviewDeps,
): Promise<{ readonly sent: number }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  if (nowDate.getUTCDay() !== 6) return { sent: 0 }
  const pending = await deps.db
    .select({
      review: schema.reviews,
      mentor_email: schema.users.email,
      mentor_name: schema.users.display_name,
    })
    .from(schema.reviews)
    .innerJoin(schema.users, eq(schema.reviews.reviewer_user_id, schema.users.id))
    .where(
      and(
        eq(schema.reviews.status, "pending"),
        isNull(schema.reviews.reminder_sent_at),
        gte(schema.reviews.due_at, nowDate),
        lt(schema.reviews.due_at, new Date(nowDate.getTime() + 2 * DAY_MS)),
      ),
    )
  let sent = 0
  for (const row of pending) {
    const [learner] = await deps.db
      .select({
        display_name: schema.users.display_name,
        mentoring_paused_at: schema.users.mentoring_paused_at,
      })
      .from(schema.users)
      .where(eq(schema.users.id, row.review.learner_user_id))
    if (!learner || learner.mentoring_paused_at) continue
    await deps.db
      .update(schema.reviews)
      .set({ reminder_sent_at: nowDate })
      .where(eq(schema.reviews.id, row.review.id))
    if (deps.mailer) {
      await deps.mailer.send(
        buildMentorReviewReminderEmail({
          to: row.mentor_email,
          mentorName: row.mentor_name,
          learnerName: learner.display_name,
          dueAt: row.review.due_at,
        }),
      )
    }
    sent += 1
  }
  return { sent }
}

export async function markMissedMentorReviews(
  deps: MentorReviewDeps,
): Promise<{ readonly missed: number }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const overdue = await deps.db
    .select({
      review: schema.reviews,
      mentor_email: schema.users.email,
      mentor_name: schema.users.display_name,
    })
    .from(schema.reviews)
    .innerJoin(schema.users, eq(schema.reviews.reviewer_user_id, schema.users.id))
    .where(and(eq(schema.reviews.status, "pending"), lt(schema.reviews.due_at, nowDate)))
  let missed = 0
  for (const row of overdue) {
    const [learner] = await deps.db
      .select({
        display_name: schema.users.display_name,
        mentoring_paused_at: schema.users.mentoring_paused_at,
      })
      .from(schema.users)
      .where(eq(schema.users.id, row.review.learner_user_id))
    if (!learner || learner.mentoring_paused_at) continue
    await deps.db
      .update(schema.reviews)
      .set({ status: "missed" })
      .where(eq(schema.reviews.id, row.review.id))
    missed += 1
    if (deps.mailer) {
      await deps.mailer.send(
        buildMentorReviewMissedEmail({
          to: row.mentor_email,
          mentorName: row.mentor_name,
          learnerName: learner.display_name,
        }),
      )
    }
  }
  return { missed }
}

export function shouldSpotCheck(correctionId: string, rate = MENTOR_REVIEW_SPOT_CHECK_RATE): boolean {
  const value = crypto.createHash("sha256").update(correctionId).digest().readUInt32BE(0) / 2 ** 32
  return value < rate
}

async function chooseSpotCheckMentor(
  db: CloudDatabase,
  input: { readonly originalMentorUserId: string; readonly learnerUserId: string },
): Promise<typeof schema.users.$inferSelect | null> {
  const [learner] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, input.learnerUserId))
  if (!learner) return null
  const rows = await db
    .select({ user: schema.users, mentor: schema.mentors })
    .from(schema.mentors)
    .innerJoin(schema.users, eq(schema.mentors.user_id, schema.users.id))
    .where(
      and(
        inArray(schema.mentors.status, ["probation", "active"]),
        ne(schema.mentors.user_id, input.originalMentorUserId),
        learner.account_kind === "teen" ? eq(schema.mentors.teen_badge, true) : undefined,
      ),
    )
    .orderBy(desc(schema.mentors.rating))
    .limit(1)
  return rows[0]?.user ?? null
}

export async function submitMentorReview(
  deps: MentorReviewDeps,
  input: {
    readonly reviewId: string
    readonly mentorUserId: string
    readonly corrections: readonly { readonly grade_id: string; readonly scores: PromptScores }[]
    readonly feedback: string
  },
): Promise<{ readonly correctionIds: readonly string[]; readonly spotChecks: number }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  if (countWords(input.feedback) < MENTOR_REVIEW_FEEDBACK_MIN_WORDS) {
    throw new AppError(
      400,
      "REVIEW_FEEDBACK_TOO_SHORT",
      `Feedback must be at least ${MENTOR_REVIEW_FEEDBACK_MIN_WORDS} words.`,
    )
  }
  const [review] = await deps.db
    .select()
    .from(schema.reviews)
    .where(and(eq(schema.reviews.id, input.reviewId), eq(schema.reviews.reviewer_user_id, input.mentorUserId)))
  if (!review) {
    throw new AppError(404, "REVIEW_NOT_FOUND", "Weekly review not found.")
  }
  if (review.status === "submitted") {
    throw new AppError(409, "REVIEW_ALREADY_SUBMITTED", "This weekly review is already submitted.")
  }
  if (review.status === "missed") {
    throw new AppError(409, "REVIEW_MISSED", "This weekly review was marked missed.")
  }
  const gradeIds = Array.isArray(review.grade_ids) ? (review.grade_ids as string[]) : []
  const submitted = new Set(input.corrections.map((correction) => correction.grade_id))
  if (
    gradeIds.length !== input.corrections.length ||
    gradeIds.length !== submitted.size ||
    gradeIds.some((id) => !submitted.has(id))
  ) {
    throw new AppError(400, "INVALID_REVIEW_CORRECTIONS", "Score every prompt in this review.")
  }
  const grades = await deps.db
    .select()
    .from(schema.grades)
    .innerJoin(schema.sessions, eq(schema.grades.session_id, schema.sessions.id))
    .where(and(inArray(schema.grades.id, gradeIds), eq(schema.sessions.user_id, review.learner_user_id)))
  if (grades.length !== gradeIds.length) {
    throw new AppError(400, "INVALID_REVIEW_CORRECTIONS", "Some review prompts do not belong to this learner.")
  }
  const gradeById = new Map(grades.map((row) => [row.grades.id, row.grades]))

  const correctionIds = await deps.db.transaction(async (tx) => {
    const inserted: string[] = []
    for (const correction of input.corrections) {
      const grade = gradeById.get(correction.grade_id)!
      const [row] = await tx
        .insert(schema.corrections)
        .values({
          grade_id: grade.id,
          review_id: review.id,
          reviewer_user_id: input.mentorUserId,
          original_scores: grade.scores,
          scores: correction.scores,
          feedback: input.feedback,
          created_at: nowDate,
        })
        .returning({ id: schema.corrections.id })
      inserted.push(row!.id)
    }
    await tx
      .update(schema.reviews)
      .set({ status: "submitted", feedback: input.feedback, submitted_at: nowDate })
      .where(eq(schema.reviews.id, review.id))
    return inserted
  })

  let spotChecks = 0
  const rate = deps.spotCheckRate ?? MENTOR_REVIEW_SPOT_CHECK_RATE
  for (const correctionId of correctionIds) {
    if (!shouldSpotCheck(correctionId, rate)) continue
    const reviewer = await chooseSpotCheckMentor(deps.db, {
      originalMentorUserId: input.mentorUserId,
      learnerUserId: review.learner_user_id,
    })
    if (!reviewer) continue
    await deps.db.insert(schema.spotChecks).values({
      correction_id: correctionId,
      original_mentor_user_id: input.mentorUserId,
      reviewer_user_id: reviewer.id,
      learner_user_id: review.learner_user_id,
      status: "assigned",
      created_at: nowDate,
    })
    spotChecks += 1
    if (deps.mailer) {
      const [learner] = await deps.db
        .select({ display_name: schema.users.display_name })
        .from(schema.users)
        .where(eq(schema.users.id, review.learner_user_id))
      if (learner) {
        await deps.mailer.send(
          buildSpotCheckAssignedEmail({
            to: reviewer.email,
            mentorName: reviewer.display_name,
            learnerName: learner.display_name,
          }),
        )
      }
    }
  }

  if (deps.mailer) {
    const [learner] = await deps.db
      .select({ email: schema.users.email, display_name: schema.users.display_name })
      .from(schema.users)
      .where(eq(schema.users.id, review.learner_user_id))
    const [mentor] = await deps.db
      .select({ display_name: schema.users.display_name })
      .from(schema.users)
      .where(eq(schema.users.id, input.mentorUserId))
    if (learner && mentor) {
      await deps.mailer.send(
        buildMentorReviewCompletedLearnerEmail({
          to: learner.email,
          learnerName: learner.display_name,
          mentorName: mentor.display_name,
        }),
      )
    }
  }

  return { correctionIds, spotChecks }
}

export async function submitSpotCheck(
  deps: MentorReviewDeps,
  input: {
    readonly spotCheckId: string
    readonly reviewerUserId: string
    readonly scores: PromptScores
    readonly feedback?: string
  },
): Promise<{ readonly agreement: number }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const [spotCheck] = await deps.db
    .select()
    .from(schema.spotChecks)
    .where(eq(schema.spotChecks.id, input.spotCheckId))
  if (!spotCheck || spotCheck.reviewer_user_id !== input.reviewerUserId) {
    throw new AppError(404, "SPOT_CHECK_NOT_FOUND", "Spot check not found.")
  }
  if (spotCheck.status === "submitted") {
    throw new AppError(409, "SPOT_CHECK_ALREADY_SUBMITTED", "This spot check is already submitted.")
  }
  const [correction] = await deps.db
    .select()
    .from(schema.corrections)
    .where(eq(schema.corrections.id, spotCheck.correction_id))
  if (!correction) {
    throw new AppError(404, "CORRECTION_NOT_FOUND", "Correction not found.")
  }
  const original = correction.scores as PromptScores
  const matches = RUBRIC_CRITERIA.filter((criterion) => original[criterion] === input.scores[criterion]).length
  const agreement = matches / RUBRIC_CRITERIA.length

  await deps.db.transaction(async (tx) => {
    await tx
      .update(schema.spotChecks)
      .set({
        status: "submitted",
        scores: input.scores,
        feedback: input.feedback?.trim() || null,
        agreement,
        submitted_at: nowDate,
      })
      .where(eq(schema.spotChecks.id, spotCheck.id))
    const submitted = await tx
      .select({ agreement: schema.spotChecks.agreement })
      .from(schema.spotChecks)
      .where(
        and(
          eq(schema.spotChecks.original_mentor_user_id, spotCheck.original_mentor_user_id),
          eq(schema.spotChecks.status, "submitted"),
        ),
      )
    const valid = submitted.map((row) => row.agreement).filter((value): value is number => typeof value === "number")
    if (valid.length > 0) {
      const average = valid.reduce((sum, value) => sum + value, 0) / valid.length
      await tx
        .update(schema.mentors)
        .set({ spot_check_agreement: average })
        .where(eq(schema.mentors.user_id, spotCheck.original_mentor_user_id))
    }
  })
  return { agreement }
}
