import { eq, inArray, ne } from "drizzle-orm"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { promptTextFromRecord } from "./mentor-reviews.js"

export interface CorrectionExportRow {
  readonly correction_id: string
  readonly grade_id: string
  readonly session_id: string
  readonly prompt_index: number
  readonly prompt: string
  readonly original_scores: unknown
  readonly mentor_scores: unknown
  readonly reasons: unknown
  readonly feedback: string
  readonly mentor_user_id: string
  readonly model_used: string
  readonly confidence: number
  readonly total: number
  readonly created_at: string
}

/**
 * Exports correction data for grader improvement. Teen learners are excluded
 * before any rows leave the database.
 */
export async function buildCorrectionsExport(db: CloudDatabase): Promise<readonly CorrectionExportRow[]> {
  const rows = await db
    .select({
      correction: schema.corrections,
      grade: schema.grades,
      session: schema.sessions,
    })
    .from(schema.corrections)
    .innerJoin(schema.grades, eq(schema.corrections.grade_id, schema.grades.id))
    .innerJoin(schema.sessions, eq(schema.grades.session_id, schema.sessions.id))
    .innerJoin(schema.users, eq(schema.sessions.user_id, schema.users.id))
    .where(ne(schema.users.account_kind, "teen"))

  const sessionIds = [...new Set(rows.map((row) => row.session.id))]
  const records = sessionIds.length
    ? await db
        .select()
        .from(schema.sessionRecords)
        .where(inArray(schema.sessionRecords.session_id, sessionIds))
    : []
  const recordBySession = new Map(records.map((row) => [row.session_id, row.redacted_json]))

  return rows.map((row) => ({
    correction_id: row.correction.id,
    grade_id: row.grade.id,
    session_id: row.session.id,
    prompt_index: row.grade.prompt_index,
    prompt: promptTextFromRecord(recordBySession.get(row.session.id), row.grade.prompt_index),
    original_scores: row.correction.original_scores ?? row.grade.scores,
    mentor_scores: row.correction.scores,
    reasons: row.grade.reasons,
    feedback: row.correction.feedback,
    mentor_user_id: row.correction.reviewer_user_id,
    model_used: row.grade.model_used,
    confidence: row.grade.confidence,
    total: row.grade.total,
    created_at: row.correction.created_at.toISOString(),
  }))
}

export function correctionsToJsonLines(rows: readonly CorrectionExportRow[]): string {
  if (rows.length === 0) return ""
  return `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`
}
