import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import type { CloudDatabase } from "../db/index.js"
import { createFeedbackPlaybackLink, listFeedbackFiles } from "../feedback.js"
import { assertGuardianOf } from "../messages.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"
import { listLearnerReviews, rateReview } from "../ratings.js"

const RateSchema = z
  .object({
    score: z.number().int().min(1).max(5),
    comment: z.string().trim().max(2000).optional(),
  })
  .strict()

export interface LearnerReviewRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly authSecret: string
  readonly apiUrl: string
  readonly now: () => number
}

export function createLearnerReviewRoutes(deps: LearnerReviewRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  async function feedbackFilesForReview(reviewId: string) {
    const files = await listFeedbackFiles(deps.db, reviewId)
    return files.map((file) => {
      const playback = createFeedbackPlaybackLink({
        apiUrl: deps.apiUrl,
        authSecret: deps.authSecret,
        fileId: file.id,
        now: deps.now,
      })
      return {
        id: file.id,
        file_name: file.file_name,
        content_type: file.content_type,
        size_bytes: file.size_bytes,
        duration_seconds: file.duration_seconds,
        created_at: file.created_at.toISOString(),
        playback_url: playback.url,
        playback_expires_at: playback.expiresAt.toISOString(),
      }
    })
  }

  async function serializedReviews(learnerUserId: string) {
    const rows = await listLearnerReviews(deps.db, learnerUserId)
    return Promise.all(
      rows.map(async (row) => ({
        id: row.review.id,
        week_key: row.review.week_key,
        mentor_name: row.mentor_name,
        feedback: row.review.feedback,
        submitted_at: row.review.submitted_at ? row.review.submitted_at.toISOString() : null,
        rating: row.rating
          ? {
              id: row.rating.id,
              score: row.rating.score,
              comment: row.rating.comment,
              created_at: row.rating.created_at.toISOString(),
            }
          : null,
        can_rate: row.rating === null,
        feedback_files: await feedbackFilesForReview(row.review.id),
      })),
    )
  }

  router.get("/me/learner/reviews", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    return c.json({ reviews: await serializedReviews(user.id) })
  })

  router.get("/guardian/teens/:teenId/reviews", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const teenId = z.string().uuid().parse(c.req.param("teenId"))
    await assertGuardianOf(deps.db, user.id, teenId)
    return c.json({ reviews: await serializedReviews(teenId) })
  })

  router.post("/me/learner/reviews/:id/rating", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const reviewId = z.string().uuid().parse(c.req.param("id"))
    const body = RateSchema.parse(await c.req.json())
    const result = await rateReview(
      { db: deps.db, now: deps.now },
      { reviewId, learnerUserId: user.id, score: body.score, comment: body.comment },
    )
    return c.json(
      {
        rating: {
          id: result.rating.id,
          review_id: result.rating.review_id,
          score: result.rating.score,
          comment: result.rating.comment,
          created_at: result.rating.created_at.toISOString(),
        },
        mentor_rating: result.mentorRating,
      },
      201,
    )
  })

  return router
}
