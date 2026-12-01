import { RATING_WINDOW_DAYS } from "@pendix/shared/communication"
import { and, desc, eq, gte, inArray } from "drizzle-orm"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"

const DAY_MS = 24 * 60 * 60 * 1000

export interface RatingDeps {
  readonly db: CloudDatabase
  readonly now?: () => number
}

export async function recomputeMentorRating(
  db: CloudDatabase,
  mentorUserId: string,
  now: Date,
): Promise<number | null> {
  const cutoff = new Date(now.getTime() - RATING_WINDOW_DAYS * DAY_MS)
  const rows = await db
    .select({ score: schema.ratings.score })
    .from(schema.ratings)
    .where(and(eq(schema.ratings.mentor_user_id, mentorUserId), gte(schema.ratings.created_at, cutoff)))
  const average =
    rows.length === 0
      ? null
      : Math.round((rows.reduce((sum, row) => sum + row.score, 0) / rows.length) * 100) / 100
  await db
    .update(schema.mentors)
    .set({ rating: average })
    .where(eq(schema.mentors.user_id, mentorUserId))
  return average
}

export async function rateReview(
  deps: RatingDeps,
  input: {
    readonly reviewId: string
    readonly learnerUserId: string
    readonly score: number
    readonly comment?: string
  },
): Promise<{
  readonly rating: typeof schema.ratings.$inferSelect
  readonly mentorRating: number | null
}> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5) {
    throw new AppError(400, "INVALID_RATING", "Choose a rating from 1 to 5.")
  }
  const comment = input.comment?.trim() || null
  if (comment && comment.length > 2000) {
    throw new AppError(400, "RATING_COMMENT_TOO_LONG", "Keep the comment under 2000 characters.")
  }
  const [review] = await deps.db
    .select()
    .from(schema.reviews)
    .where(and(eq(schema.reviews.id, input.reviewId), eq(schema.reviews.learner_user_id, input.learnerUserId)))
  if (!review) {
    throw new AppError(404, "REVIEW_NOT_FOUND", "Weekly review not found.")
  }
  if (review.status !== "submitted") {
    throw new AppError(409, "REVIEW_NOT_SUBMITTED", "You can rate a review after your mentor submits it.")
  }
  const [existing] = await deps.db
    .select({ id: schema.ratings.id })
    .from(schema.ratings)
    .where(eq(schema.ratings.review_id, review.id))
  if (existing) {
    throw new AppError(409, "REVIEW_ALREADY_RATED", "You already rated this review.")
  }
  const [rating] = await deps.db
    .insert(schema.ratings)
    .values({
      review_id: review.id,
      match_id: review.match_id,
      learner_user_id: input.learnerUserId,
      mentor_user_id: review.reviewer_user_id,
      score: input.score,
      comment,
      created_at: nowDate,
    })
    .returning()
  const mentorRating = await recomputeMentorRating(deps.db, review.reviewer_user_id, nowDate)
  return { rating: rating!, mentorRating }
}

export async function listLearnerReviews(db: CloudDatabase, learnerUserId: string) {
  const rows = await db
    .select({
      review: schema.reviews,
      mentor_name: schema.users.display_name,
    })
    .from(schema.reviews)
    .innerJoin(schema.users, eq(schema.reviews.reviewer_user_id, schema.users.id))
    .where(and(eq(schema.reviews.learner_user_id, learnerUserId), eq(schema.reviews.status, "submitted")))
    .orderBy(desc(schema.reviews.submitted_at))
  if (rows.length === 0) return []
  const ratings = await db
    .select()
    .from(schema.ratings)
    .where(
      inArray(
        schema.ratings.review_id,
        rows.map((row) => row.review.id),
      ),
    )
  const ratingByReview = new Map(ratings.map((rating) => [rating.review_id, rating]))
  return rows.map((row) => ({
    review: row.review,
    mentor_name: row.mentor_name,
    rating: ratingByReview.get(row.review.id) ?? null,
  }))
}
