import { and, asc, desc, eq, gte, inArray, lt } from "drizzle-orm"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { AppError } from "../errors.js"
import type { Mailer } from "../mailer.js"
import {
  MENTOR_REVIEW_FEEDBACK_MIN_WORDS,
  promptTextFromRecord,
  submitMentorReview,
  submitSpotCheck,
} from "../mentor-reviews.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"

const ScoresSchema = z.object({
  goal: z.number().int().min(0).max(2),
  context: z.number().int().min(0).max(2),
  constraints: z.number().int().min(0).max(2),
  verification: z.number().int().min(0).max(2),
  steps: z.number().int().min(0).max(2),
})

const SubmitReviewSchema = z.object({
  corrections: z
    .array(
      z.object({
        grade_id: z.string().uuid(),
        scores: ScoresSchema,
      }),
    )
    .min(1)
    .max(10),
  feedback: z.string().trim().min(1).max(4000),
})

const SubmitSpotCheckSchema = z.object({
  scores: ScoresSchema,
  feedback: z.string().trim().max(2000).optional(),
})

export interface MentorReviewRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly mailer: Mailer
  readonly now: () => number
}

function serializeReview(
  review: typeof schema.reviews.$inferSelect,
  learnerName: string,
) {
  return {
    id: review.id,
    match_id: review.match_id,
    learner_user_id: review.learner_user_id,
    learner_name: learnerName,
    week_key: review.week_key,
    status: review.status,
    prompt_count: Array.isArray(review.grade_ids) ? review.grade_ids.length : 0,
    due_at: review.due_at.toISOString(),
    submitted_at: review.submitted_at ? review.submitted_at.toISOString() : null,
    feedback: review.feedback,
  }
}

function assessmentWeekRangeForReview(weekKey: string): { readonly start: string; readonly end: string } | null {
  if (!weekKey) return null
  const start = new Date(`${weekKey}T00:00:00.000Z`)
  if (Number.isNaN(start.getTime())) return null
  return {
    start: start.toISOString().slice(0, 10),
    end: new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  }
}

async function reviewItems(db: CloudDatabase, review: typeof schema.reviews.$inferSelect) {
  const gradeIds = Array.isArray(review.grade_ids) ? (review.grade_ids as string[]) : []
  if (gradeIds.length === 0) return []
  const [learner] = await db
    .select({ display_name: schema.users.display_name })
    .from(schema.users)
    .where(eq(schema.users.id, review.learner_user_id))
  const rows = await db
    .select({
      grade: schema.grades,
      session: schema.sessions,
    })
    .from(schema.grades)
    .innerJoin(schema.sessions, eq(schema.grades.session_id, schema.sessions.id))
    .where(inArray(schema.grades.id, gradeIds))
  const disputes = await db
    .select({ target_id: schema.auditLog.target_id })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.action, "grade.disputed"),
        eq(schema.auditLog.target_type, "grade"),
        inArray(schema.auditLog.target_id, gradeIds),
      ),
    )
  const disputed = new Set(disputes.map((row) => row.target_id))
  const sessionIds = [...new Set(rows.map((row) => row.session.id))]
  const records = sessionIds.length
    ? await db
        .select()
        .from(schema.sessionRecords)
        .where(inArray(schema.sessionRecords.session_id, sessionIds))
    : []
  const recordBySession = new Map(records.map((row) => [row.session_id, row.redacted_json]))
  const rowById = new Map(rows.map((row) => [row.grade.id, row]))
  return gradeIds.flatMap((gradeId) => {
    const row = rowById.get(gradeId)
    if (!row) return []
    return [
      {
        grade_id: row.grade.id,
        member_id: review.learner_user_id,
        member_name: learner?.display_name ?? "Learner",
        session_id: row.session.id,
        project_title: row.session.project_title,
        prompt_index: row.grade.prompt_index,
        prompt_text: promptTextFromRecord(recordBySession.get(row.session.id), row.grade.prompt_index),
        scores: row.grade.scores,
        reasons: row.grade.reasons,
        total: row.grade.total,
        confidence: row.grade.confidence,
        model_used: row.grade.model_used,
        disputed: disputed.has(row.grade.id),
      },
    ]
  })
}

async function reviewAssessments(
  db: CloudDatabase,
  review: typeof schema.reviews.$inferSelect,
) {
  const weekRange = assessmentWeekRangeForReview(review.week_key)
  if (!weekRange) return []
  const assessments = await db
    .select()
    .from(schema.assessments)
    .where(
      and(
        eq(schema.assessments.user_id, review.learner_user_id),
        gte(schema.assessments.week_key, weekRange.start),
        lt(schema.assessments.week_key, weekRange.end),
      ),
    )
  if (assessments.length === 0) return []
  const answers = await db
    .select()
    .from(schema.assessmentAnswers)
    .where(inArray(schema.assessmentAnswers.assessment_id, assessments.map((assessment) => assessment.id)))
    .orderBy(asc(schema.assessmentAnswers.question_index))
  return assessments.map((assessment) => ({
    id: assessment.id,
    week_key: assessment.week_key,
    status: assessment.status,
    total_score: assessment.total_score,
    due_at: assessment.due_at.toISOString(),
    submitted_at: assessment.submitted_at ? assessment.submitted_at.toISOString() : null,
    answers: answers
      .filter((answer) => answer.assessment_id === assessment.id)
      .map((answer) => ({
        question_index: answer.question_index,
        question_kind: answer.question_kind,
        prompt: answer.prompt,
        choices: answer.choices,
        answer: answer.answer,
        score: answer.score,
        feedback: answer.feedback,
      })),
  }))
}

export function createMentorReviewRoutes(deps: MentorReviewRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  router.get("/me/mentor/reviews", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const rows = await deps.db
      .select({
        review: schema.reviews,
        learner_name: schema.users.display_name,
      })
      .from(schema.reviews)
      .innerJoin(schema.users, eq(schema.reviews.learner_user_id, schema.users.id))
      .where(eq(schema.reviews.reviewer_user_id, user.id))
      .orderBy(desc(schema.reviews.due_at))
    return c.json({
      reviews: rows.map((row) => serializeReview(row.review, row.learner_name)),
    })
  })

  router.get("/me/mentor/reviews/:id", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const id = z.string().uuid().parse(c.req.param("id"))
    const [row] = await deps.db
      .select({
        review: schema.reviews,
        learner_name: schema.users.display_name,
      })
      .from(schema.reviews)
      .innerJoin(schema.users, eq(schema.reviews.learner_user_id, schema.users.id))
      .where(and(eq(schema.reviews.id, id), eq(schema.reviews.reviewer_user_id, user.id)))
    if (!row) {
      throw new AppError(404, "REVIEW_NOT_FOUND", "Weekly review not found.")
    }
    return c.json({
      review: serializeReview(row.review, row.learner_name),
      items: await reviewItems(deps.db, row.review),
      assessments: await reviewAssessments(deps.db, row.review),
      feedback_min_words: MENTOR_REVIEW_FEEDBACK_MIN_WORDS,
    })
  })

  router.post("/me/mentor/reviews/:id", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = SubmitReviewSchema.parse(await c.req.json())
    const result = await submitMentorReview(deps, {
      reviewId: id,
      mentorUserId: user.id,
      corrections: body.corrections,
      feedback: body.feedback,
    })
    const [row] = await deps.db
      .select({
        review: schema.reviews,
        learner_name: schema.users.display_name,
      })
      .from(schema.reviews)
      .innerJoin(schema.users, eq(schema.reviews.learner_user_id, schema.users.id))
      .where(eq(schema.reviews.id, id))
    return c.json({
      review: row ? serializeReview(row.review, row.learner_name) : null,
      corrections: result.correctionIds.length,
      spot_checks: result.spotChecks,
    })
  })

  router.get("/me/mentor/spot-checks", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const rows = await deps.db
      .select({
        spotCheck: schema.spotChecks,
        grade: schema.grades,
        session: schema.sessions,
        learner_name: schema.users.display_name,
      })
      .from(schema.spotChecks)
      .innerJoin(schema.corrections, eq(schema.spotChecks.correction_id, schema.corrections.id))
      .innerJoin(schema.grades, eq(schema.corrections.grade_id, schema.grades.id))
      .innerJoin(schema.sessions, eq(schema.grades.session_id, schema.sessions.id))
      .innerJoin(schema.users, eq(schema.spotChecks.learner_user_id, schema.users.id))
      .where(eq(schema.spotChecks.reviewer_user_id, user.id))
      .orderBy(desc(schema.spotChecks.created_at))
    const sessionIds = [...new Set(rows.map((row) => row.session.id))]
    const records = sessionIds.length
      ? await deps.db
          .select()
          .from(schema.sessionRecords)
          .where(inArray(schema.sessionRecords.session_id, sessionIds))
      : []
    const recordBySession = new Map(records.map((row) => [row.session_id, row.redacted_json]))
    return c.json({
      spot_checks: rows.map((row) => ({
        id: row.spotCheck.id,
        learner_name: row.learner_name,
        project_title: row.session.project_title,
        prompt_index: row.grade.prompt_index,
        prompt_text: promptTextFromRecord(recordBySession.get(row.session.id), row.grade.prompt_index),
        scores: row.grade.scores,
        reasons: row.grade.reasons,
        total: row.grade.total,
        confidence: row.grade.confidence,
        status: row.spotCheck.status,
        my_scores: row.spotCheck.scores,
        agreement: row.spotCheck.agreement,
        submitted_at: row.spotCheck.submitted_at ? row.spotCheck.submitted_at.toISOString() : null,
      })),
    })
  })

  router.post("/me/mentor/spot-checks/:id", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = SubmitSpotCheckSchema.parse(await c.req.json())
    const result = await submitSpotCheck(deps, {
      spotCheckId: id,
      reviewerUserId: user.id,
      scores: body.scores,
      feedback: body.feedback,
    })
    return c.json(result)
  })

  return router
}
