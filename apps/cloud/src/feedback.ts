import {
  FEEDBACK_LINK_TTL_MS,
  FEEDBACK_MAX_BYTES,
  FEEDBACK_MAX_DURATION_SECONDS,
} from "@pendix/shared/communication"
import crypto from "node:crypto"
import { and, eq, isNotNull } from "drizzle-orm"
import {
  signToken,
  verifySignedToken,
  type FeedbackFileTokenPayload,
} from "./auth.js"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"
import type { MentorDocumentStore } from "./mentor-storage.js"

export interface FeedbackFileDeps {
  readonly db: CloudDatabase
  readonly store: MentorDocumentStore
  readonly now?: () => number
}

function feedbackExtension(contentType: string): string {
  switch (contentType) {
    case "audio/mpeg":
      return "mp3"
    case "audio/mp4":
    case "audio/m4a":
      return "m4a"
    case "audio/ogg":
      return "ogg"
    case "audio/wav":
    case "audio/x-wav":
      return "wav"
    case "video/mp4":
      return "mp4"
    case "video/webm":
    case "audio/webm":
      return "webm"
    case "video/quicktime":
      return "mov"
    default:
      return "bin"
  }
}

export async function createFeedbackFile(
  deps: FeedbackFileDeps,
  input: {
    readonly reviewId: string
    readonly uploaderUserId: string
    readonly fileName: string
    readonly contentType: string
    readonly dataBase64: string
    readonly durationSeconds: number
  },
): Promise<typeof schema.feedbackFiles.$inferSelect> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const [review] = await deps.db
    .select()
    .from(schema.reviews)
    .where(and(eq(schema.reviews.id, input.reviewId), eq(schema.reviews.reviewer_user_id, input.uploaderUserId)))
  if (!review) {
    throw new AppError(404, "REVIEW_NOT_FOUND", "Weekly review not found.")
  }
  if (review.status !== "submitted") {
    throw new AppError(409, "REVIEW_NOT_SUBMITTED", "Submit the weekly review before adding recorded feedback.")
  }
  if (!/^(audio|video)\//.test(input.contentType)) {
    throw new AppError(400, "FEEDBACK_TYPE_NOT_ALLOWED", "Upload an audio or video file.")
  }
  if (!Number.isInteger(input.durationSeconds) || input.durationSeconds < 1) {
    throw new AppError(400, "FEEDBACK_DURATION_REQUIRED", "Add the recording length in seconds.")
  }
  if (input.durationSeconds > FEEDBACK_MAX_DURATION_SECONDS) {
    throw new AppError(400, "FEEDBACK_TOO_LONG", "Recorded feedback must be 5 minutes or shorter.")
  }
  const bytes = Buffer.from(input.dataBase64.replace(/^data:[^;]+;base64,/, ""), "base64")
  if (bytes.length === 0) {
    throw new AppError(400, "FEEDBACK_EMPTY", "Upload an audio or video file.")
  }
  if (bytes.length > FEEDBACK_MAX_BYTES) {
    throw new AppError(400, "FEEDBACK_TOO_LARGE", "Recorded feedback must be 100 MB or smaller.")
  }
  const key = `feedback-${crypto.randomUUID()}.${feedbackExtension(input.contentType)}`
  await deps.store.put(key, bytes, input.contentType)
  const [file] = await deps.db
    .insert(schema.feedbackFiles)
    .values({
      review_id: review.id,
      uploader_user_id: input.uploaderUserId,
      storage_key: key,
      file_name: input.fileName.trim().slice(0, 200) || "Recorded feedback",
      content_type: input.contentType,
      size_bytes: bytes.length,
      duration_seconds: input.durationSeconds,
      created_at: nowDate,
    })
    .returning()
  return file!
}

export async function listFeedbackFiles(
  db: CloudDatabase,
  reviewId: string,
): Promise<readonly (typeof schema.feedbackFiles.$inferSelect)[]> {
  return db
    .select()
    .from(schema.feedbackFiles)
    .where(eq(schema.feedbackFiles.review_id, reviewId))
    .orderBy(schema.feedbackFiles.created_at)
}

export async function getFeedbackFile(
  db: CloudDatabase,
  fileId: string,
): Promise<{
  readonly file: typeof schema.feedbackFiles.$inferSelect
  readonly review: typeof schema.reviews.$inferSelect
}> {
  const [row] = await db
    .select({ file: schema.feedbackFiles, review: schema.reviews })
    .from(schema.feedbackFiles)
    .innerJoin(schema.reviews, eq(schema.feedbackFiles.review_id, schema.reviews.id))
    .where(eq(schema.feedbackFiles.id, fileId))
  if (!row) {
    throw new AppError(404, "FEEDBACK_NOT_FOUND", "Recorded feedback not found.")
  }
  return row
}

export async function assertFeedbackAccess(
  db: CloudDatabase,
  input: {
    readonly file: typeof schema.feedbackFiles.$inferSelect
    readonly review: typeof schema.reviews.$inferSelect
    readonly userId: string
  },
): Promise<void> {
  if (input.file.uploader_user_id === input.userId || input.review.learner_user_id === input.userId) {
    return
  }
  const [guardian] = await db
    .select({ id: schema.guardians.id })
    .from(schema.guardians)
    .where(
      and(
        eq(schema.guardians.guardian_user_id, input.userId),
        eq(schema.guardians.teen_user_id, input.review.learner_user_id),
        isNotNull(schema.guardians.approved_at),
      ),
    )
  if (!guardian) {
    throw new AppError(403, "FEEDBACK_FORBIDDEN", "You cannot open this recorded feedback.")
  }
}

export function createFeedbackPlaybackLink(input: {
  readonly apiUrl: string
  readonly authSecret: string
  readonly fileId: string
  readonly now?: () => number
}): { readonly url: string; readonly expiresAt: Date } {
  const nowMs = input.now?.() ?? Date.now()
  const expiresAt = new Date(nowMs + FEEDBACK_LINK_TTL_MS)
  const token = signToken(
    { kind: "feedback_file", fileId: input.fileId, exp: expiresAt.getTime() } satisfies FeedbackFileTokenPayload,
    input.authSecret,
  )
  return {
    url: `${input.apiUrl.replace(/\/$/, "")}/feedback/files/${input.fileId}/play?token=${encodeURIComponent(token)}`,
    expiresAt,
  }
}

export function verifyFeedbackPlaybackToken(input: {
  readonly token: string
  readonly fileId: string
  readonly authSecret: string
  readonly now?: () => number
}): "valid" | "invalid" | "expired" {
  const verified = verifySignedToken<FeedbackFileTokenPayload>(
    input.token,
    "feedback_file",
    input.authSecret,
  )
  if (verified.status === "invalid" || verified.payload.fileId !== input.fileId) return "invalid"
  if ((input.now?.() ?? Date.now()) >= verified.payload.exp) return "expired"
  return "valid"
}
