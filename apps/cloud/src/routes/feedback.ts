import { and, eq } from "drizzle-orm"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { AppError } from "../errors.js"
import {
  assertFeedbackAccess,
  createFeedbackFile,
  createFeedbackPlaybackLink,
  getFeedbackFile,
  listFeedbackFiles,
  verifyFeedbackPlaybackToken,
} from "../feedback.js"
import type { MentorDocumentStore } from "../mentor-storage.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"

const FeedbackUploadSchema = z
  .object({
    file_name: z.string().trim().min(1).max(200),
    content_type: z.string().trim().min(1).max(120),
    data_base64: z.string().min(1),
    duration_seconds: z.number().int().min(1).max(3600),
  })
  .strict()

export interface FeedbackRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly authSecret: string
  readonly apiUrl: string
  readonly store: MentorDocumentStore
  readonly now: () => number
}

function serializeFile(
  file: typeof schema.feedbackFiles.$inferSelect,
  playback?: { readonly url: string; readonly expiresAt: Date },
) {
  return {
    id: file.id,
    review_id: file.review_id,
    file_name: file.file_name,
    content_type: file.content_type,
    size_bytes: file.size_bytes,
    duration_seconds: file.duration_seconds,
    created_at: file.created_at.toISOString(),
    ...(playback ? { playback_url: playback.url, playback_expires_at: playback.expiresAt.toISOString() } : {}),
  }
}

export function createFeedbackRoutes(deps: FeedbackRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  router.post("/me/mentor/reviews/:id/feedback", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const reviewId = z.string().uuid().parse(c.req.param("id"))
    const body = FeedbackUploadSchema.parse(await c.req.json())
    const file = await createFeedbackFile(
      { db: deps.db, store: deps.store, now: deps.now },
      {
        reviewId,
        uploaderUserId: user.id,
        fileName: body.file_name,
        contentType: body.content_type,
        dataBase64: body.data_base64,
        durationSeconds: body.duration_seconds,
      },
    )
    const playback = createFeedbackPlaybackLink({
      apiUrl: deps.apiUrl,
      authSecret: deps.authSecret,
      fileId: file.id,
      now: deps.now,
    })
    return c.json({ file: serializeFile(file, playback) }, 201)
  })

  router.get("/me/mentor/reviews/:id/feedback", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const reviewId = z.string().uuid().parse(c.req.param("id"))
    const [review] = await deps.db
      .select()
      .from(schema.reviews)
      .where(and(eq(schema.reviews.id, reviewId), eq(schema.reviews.reviewer_user_id, user.id)))
    if (!review) {
      throw new AppError(404, "REVIEW_NOT_FOUND", "Weekly review not found.")
    }
    const files = await listFeedbackFiles(deps.db, review.id)
    return c.json({
      files: files.map((file) =>
        serializeFile(
          file,
          createFeedbackPlaybackLink({
            apiUrl: deps.apiUrl,
            authSecret: deps.authSecret,
            fileId: file.id,
            now: deps.now,
          }),
        ),
      ),
    })
  })

  router.post("/feedback/files/:id/link", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const fileId = z.string().uuid().parse(c.req.param("id"))
    const { file, review } = await getFeedbackFile(deps.db, fileId)
    await assertFeedbackAccess(deps.db, { file, review, userId: user.id })
    const playback = createFeedbackPlaybackLink({
      apiUrl: deps.apiUrl,
      authSecret: deps.authSecret,
      fileId: file.id,
      now: deps.now,
    })
    return c.json({ url: playback.url, expires_at: playback.expiresAt.toISOString() })
  })

  router.get("/feedback/files/:id/play", async (c) => {
    const fileId = z.string().uuid().parse(c.req.param("id"))
    const token = c.req.query("token") ?? ""
    const status = verifyFeedbackPlaybackToken({
      token,
      fileId,
      authSecret: deps.authSecret,
      now: deps.now,
    })
    if (status === "invalid") {
      throw new AppError(403, "INVALID_FEEDBACK_LINK", "This feedback link is not valid.")
    }
    if (status === "expired") {
      throw new AppError(410, "FEEDBACK_LINK_EXPIRED", "This feedback link has expired.")
    }
    const { file } = await getFeedbackFile(deps.db, fileId)
    const stored = await deps.store.get(file.storage_key)
    if (!stored) {
      throw new AppError(404, "FEEDBACK_NOT_FOUND", "Recorded feedback not found.")
    }
    return new Response(new Uint8Array(stored.bytes), {
      status: 200,
      headers: {
        "content-type": file.content_type,
        "content-length": String(stored.bytes.length),
        "cache-control": "private, no-store",
      },
    })
  })

  return router
}
