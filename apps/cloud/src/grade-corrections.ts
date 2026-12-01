import { RUBRIC_CRITERIA, type PromptScores } from "@pendix/shared/rubric"
import { asc, eq, inArray } from "drizzle-orm"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"

export interface EffectiveCorrection {
  readonly id: string
  readonly grade_id: string
  readonly scores: PromptScores
  readonly total: number
  readonly feedback: string
  readonly reviewer_name: string
  readonly source: "mentor" | "group"
  readonly created_at: Date
}

export function totalForScores(scores: PromptScores): number {
  return RUBRIC_CRITERIA.reduce((sum, criterion) => sum + scores[criterion], 0)
}

/**
 * Returns the latest instructor correction per grade. The original grade row
 * stays untouched; callers overlay this on top for the learner-facing view.
 */
export async function getLatestCorrections(
  db: CloudDatabase,
  gradeIds: readonly string[],
): Promise<ReadonlyMap<string, EffectiveCorrection>> {
  if (gradeIds.length === 0) return new Map()
  const rows = await db
    .select({
      id: schema.corrections.id,
      grade_id: schema.corrections.grade_id,
      review_id: schema.corrections.review_id,
      scores: schema.corrections.scores,
      feedback: schema.corrections.feedback,
      created_at: schema.corrections.created_at,
      reviewer_name: schema.users.display_name,
    })
    .from(schema.corrections)
    .innerJoin(schema.users, eq(schema.corrections.reviewer_user_id, schema.users.id))
    .where(inArray(schema.corrections.grade_id, [...gradeIds]))
    .orderBy(asc(schema.corrections.created_at))

  const latest = new Map<string, EffectiveCorrection>()
  for (const row of rows) {
    const scores = row.scores as PromptScores
    latest.set(row.grade_id, {
      id: row.id,
      grade_id: row.grade_id,
      scores,
      total: totalForScores(scores),
      feedback: row.feedback,
      reviewer_name: row.reviewer_name,
      source: row.review_id ? "mentor" : "group",
      created_at: row.created_at,
    })
  }
  return latest
}
