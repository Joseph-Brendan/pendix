import { MAX_RECORD_BYTES, redactSession, redactText, type RecorderRecord } from "@pendix/recorder"
import { CONSENT_VERSION, CREDIT_COSTS } from "@pendix/shared/plans"
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import { insertCreditEntry } from "../credits.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { getEntitlements } from "../entitlements.js"
import { AppError } from "../errors.js"
import { getLatestCorrections } from "../grade-corrections.js"
import { resolveGradeAccess } from "../groups.js"
import { GRADE_SESSION_JOB_KIND } from "../jobs/grade-worker.js"
import { enqueueJob } from "../jobs/queue.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"

const GradingConsentSchema = z.object({
  granted: z.literal(true),
  version: z.string().trim().min(1).max(32).default(CONSENT_VERSION),
})

const FileChangeSchema = z.object({
  path: z.string(),
  lines_added: z.number().int().min(0),
  lines_removed: z.number().int().min(0),
})

const StartRecordSchema = z.object({
  type: z.literal("start"),
  session_id: z.string().min(1),
  time: z.string().min(1),
  project_name: z.string(),
  provider: z.string(),
  model: z.string(),
  teach_mode: z.boolean(),
})

const PromptRecordSchema = z.object({
  type: z.literal("prompt"),
  session_id: z.string().min(1),
  time: z.string().min(1),
  text: z.string(),
  files: z.array(z.string()),
})

const TurnRecordSchema = z.object({
  type: z.literal("turn"),
  session_id: z.string().min(1),
  time: z.string().min(1),
  tools: z.record(z.string(), z.number().int().min(0)),
  files_changed: z.array(FileChangeSchema),
  commands: z.array(z.string()),
  errored: z.boolean(),
  reply_preview: z.string(),
})

const TeachQARecordSchema = z.object({
  type: z.literal("teach_qa"),
  session_id: z.string().min(1),
  time: z.string().min(1),
  question: z.string(),
  answer: z.string(),
})

const EndRecordSchema = z.object({
  type: z.literal("end"),
  session_id: z.string().min(1),
  time: z.string().min(1),
  reason: z.enum(["quit", "idle_30m", "new_session"]),
})

const RecorderRecordSchema = z.discriminatedUnion("type", [
  StartRecordSchema,
  PromptRecordSchema,
  TurnRecordSchema,
  TeachQARecordSchema,
  EndRecordSchema,
])

const UploadSessionSchema = z.object({
  source: z.enum(["terminal", "claude-code", "codex", "other"]).default("terminal"),
  local_session_id: z.string().trim().min(1).max(128).optional(),
  project_title: z.string().trim().max(200).optional(),
  model: z.string().trim().max(200).optional(),
  records: z.array(RecorderRecordSchema).min(1),
})

export interface SessionsRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly now: () => number
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; cause?: { code?: string } } | null
  return candidate?.code === "23505" || candidate?.cause?.code === "23505"
}

export function createSessionsRoutes(deps: SessionsRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  async function assertOwnGradesVisible(userId: string): Promise<void> {
    const access = await resolveGradeAccess(deps.db, userId, userId, new Date(deps.now()))
    if (access.status === "denied") {
      throw new AppError(403, "GRADE_VISIBILITY_RESTRICTED", "This group keeps member grades private.")
    }
  }

  router.post("/consents/grading", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const body = GradingConsentSchema.parse(await c.req.json())

    const [created] = await deps.db
      .insert(schema.consents)
      .values({
        user_id: user.id,
        kind: "grading",
        version: body.version,
      })
      .returning()

    return c.json(
      {
        ok: true,
        kind: "grading",
        version: body.version,
        granted_at: created!.granted_at,
      },
      201,
    )
  })

  router.post("/sessions", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!

    // Check Content-Length upfront and enforce exact byte size limit (2 MB).
    const headerLen = Number(c.req.header("content-length") ?? "0")
    if (Number.isFinite(headerLen) && headerLen > MAX_RECORD_BYTES) {
      throw new AppError(413, "PAYLOAD_TOO_LARGE", "Session record exceeds the 2 MB limit.")
    }

    const rawText = await c.req.text()
    if (Buffer.byteLength(rawText, "utf8") > MAX_RECORD_BYTES) {
      throw new AppError(413, "PAYLOAD_TOO_LARGE", "Session record exceeds the 2 MB limit.")
    }

    let rawJson: unknown
    try {
      rawJson = JSON.parse(rawText)
    } catch {
      throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.")
    }

    const body = UploadSessionSchema.parse(rawJson)

    async function existingSessionResponse(): Promise<Response | undefined> {
      if (!body.local_session_id) return undefined
      const [existing] = await deps.db
        .select({
          id: schema.sessions.id,
          status: schema.sessions.status,
          tier: schema.sessions.tier,
        })
        .from(schema.sessions)
        .where(
          and(
            eq(schema.sessions.user_id, user.id),
            eq(schema.sessions.local_session_id, body.local_session_id),
          ),
        )
        .limit(1)
      if (!existing) return undefined
      return c.json(
        {
          id: existing.id,
          status: existing.status,
          tier: existing.tier,
          charged_credit: false,
          redaction_count: 0,
          idempotent: true,
        },
        200,
      )
    }

    // A retried upload is idempotent by the client's stable session id. Return
    // the existing session before consent, entitlement or credit checks so a
    // retry can never create a second session or charge a second credit.
    const alreadyUploaded = await existingSessionResponse()
    if (alreadyUploaded) return alreadyUploaded

    // SPEC S12: Upload only with grading consent and entitlement.
    const [gradingConsent] = await deps.db
      .select({ id: schema.consents.id })
      .from(schema.consents)
      .where(
        and(
          eq(schema.consents.user_id, user.id),
          eq(schema.consents.kind, "grading"),
          isNull(schema.consents.revoked_at),
        ),
      )

    if (!gradingConsent) {
      throw new AppError(403, "GRADING_CONSENT_REQUIRED", "Grading consent is required before uploading sessions.")
    }

    // Run redactor again on the server; store cleaned version and log count only if anything was caught.
    const { records: cleanedRecords, counts } = redactSession(body.records as readonly RecorderRecord[])
    const startRecord = cleanedRecords.find((r) => r.type === "start")
    const rawTitle = body.project_title ?? (startRecord?.type === "start" ? startRecord.project_name : "")
    const cleanedTitle = redactText(rawTitle, { includePii: true })
    const model = body.model ?? (startRecord?.type === "start" ? startRecord.model : "")

    const mergedCounts: Record<string, number> = {}
    let totalRedactions = 0
    for (const source of [counts, cleanedTitle.counts]) {
      for (const [kind, count] of Object.entries(source)) {
        if (typeof count === "number" && count > 0) {
          mergedCounts[kind] = (mergedCounts[kind] ?? 0) + count
          totalRedactions += count
        }
      }
    }

    if (totalRedactions > 0) {
      c.get("logger")?.warn(
        { redactionCount: totalRedactions, countsByKind: mergedCounts },
        "server-side redaction cleaned secrets missed by client",
      )
    }

    const nowDate = new Date(deps.now())

    // Charge credits or count against monthly fair use atomically under a per-user row lock.
    type UploadResult = {
      readonly sessionId: string
      readonly status: string
      readonly tier: string
      readonly chargedCredit: boolean
      readonly created: boolean
    }

    let upload: UploadResult
    try {
      upload = await deps.db.transaction(async (tx): Promise<UploadResult> => {
        await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, user.id)).for("update")

        if (body.local_session_id) {
          const [duplicate] = await tx
            .select({
              id: schema.sessions.id,
              status: schema.sessions.status,
              tier: schema.sessions.tier,
            })
            .from(schema.sessions)
            .where(
              and(
                eq(schema.sessions.user_id, user.id),
                eq(schema.sessions.local_session_id, body.local_session_id),
              ),
            )
            .limit(1)
          if (duplicate) {
            return {
              sessionId: duplicate.id,
              status: duplicate.status,
              tier: duplicate.tier ?? "credit",
              chargedCredit: false,
              created: false,
            }
          }
        }

        const ent = await getEntitlements(tx, user.id, nowDate)
        let resolvedTier: "subscriber" | "credit"
        let shouldChargeCredit = false

        if (ent.plan === "solo" || ent.plan === "mentored") {
          if (ent.fair_use_remaining > 0) {
            resolvedTier = "subscriber"
          } else if (ent.credit_balance >= CREDIT_COSTS.sessionGrade) {
            resolvedTier = "credit"
            shouldChargeCredit = true
          } else {
            throw new AppError(
              403,
              "FAIR_USE_REACHED",
              "Monthly fair use limit reached. Buy credits to grade more sessions this month.",
            )
          }
        } else if (ent.credit_balance >= CREDIT_COSTS.sessionGrade) {
          resolvedTier = "credit"
          shouldChargeCredit = true
        } else {
          throw new AppError(
            403,
            "NO_CREDITS",
            "Not enough credits. Buy credits or subscribe to grade this session.",
          )
        }

        const [sessionRow] = await tx
          .insert(schema.sessions)
          .values({
            user_id: user.id,
            local_session_id: body.local_session_id ?? null,
            source: body.source,
            project_title: cleanedTitle.text,
            model,
            status: "queued",
            tier: resolvedTier,
            created_at: nowDate,
          })
          .returning()

        await tx.insert(schema.sessionRecords).values({
          session_id: sessionRow!.id,
          redacted_json: {
            local_session_id: body.local_session_id ?? null,
            records: cleanedRecords,
          },
          created_at: nowDate,
        })

        if (shouldChargeCredit) {
          await insertCreditEntry(tx, {
            userId: user.id,
            amount: -CREDIT_COSTS.sessionGrade,
            reason: "session_grade",
            referenceId: sessionRow!.id,
            createdAt: nowDate,
          })
        }

        await enqueueJob(tx, {
          kind: GRADE_SESSION_JOB_KIND,
          payload: {
            session_id: sessionRow!.id,
            tier: resolvedTier,
          },
          runAt: nowDate,
          createdAt: nowDate,
        })

        return { sessionId: sessionRow!.id, status: sessionRow!.status, tier: resolvedTier, chargedCredit: shouldChargeCredit, created: true }
      })
    } catch (error) {
      // The unique index is the final guard for two retries racing each other.
      if (isUniqueViolation(error)) {
        const raced = await existingSessionResponse()
        if (raced) return raced
      }
      throw error
    }

    const { sessionId, status, tier, chargedCredit, created } = upload

    return c.json(
      {
        id: sessionId,
        status,
        tier,
        charged_credit: chargedCredit,
        redaction_count: created ? totalRedactions : 0,
        ...(created ? {} : { idempotent: true }),
      },
      created ? 201 : 200,
    )
  })

  router.get("/sessions", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await assertOwnGradesVisible(user.id)
    const rows = await deps.db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.user_id, user.id))
      .orderBy(desc(schema.sessions.created_at))

    if (rows.length === 0) {
      return c.json({ sessions: [] })
    }

    const sessionIds = rows.map((row) => row.id)
    const [gradeRows, understandingRows] = await Promise.all([
      deps.db
        .select({
          id: schema.grades.id,
          session_id: schema.grades.session_id,
          total: schema.grades.total,
        })
        .from(schema.grades)
        .where(inArray(schema.grades.session_id, sessionIds)),
      deps.db
        .select({
          session_id: schema.understandingScores.session_id,
          score: schema.understandingScores.score,
        })
        .from(schema.understandingScores)
        .where(inArray(schema.understandingScores.session_id, sessionIds)),
    ])
    const latestCorrections = await getLatestCorrections(
      deps.db,
      gradeRows.map((row) => row.id),
    )
    const totalsBySession = new Map<string, number[]>()
    for (const grade of gradeRows) {
      const effectiveTotal = latestCorrections.get(grade.id)?.total ?? grade.total
      const list = totalsBySession.get(grade.session_id) ?? []
      list.push(effectiveTotal)
      totalsBySession.set(grade.session_id, list)
    }
    const scoreBySession = new Map(
      [...totalsBySession].map(([sessionId, totals]) => [
        sessionId,
        Math.round((totals.reduce((sum, value) => sum + value, 0) / totals.length) * 10) / 10,
      ]),
    )
    const understandingBySession = new Map(understandingRows.map((row) => [row.session_id, row.score]))

    return c.json({
      sessions: rows.map((row) => ({
        ...row,
        score: scoreBySession.get(row.id) ?? null,
        understanding_score: understandingBySession.get(row.id) ?? null,
        report_emailed: row.report_emailed_at !== null,
      })),
    })
  })

  router.get("/sessions/:id", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await assertOwnGradesVisible(user.id)
    const parsedId = z.string().uuid().safeParse(c.req.param("id"))
    if (!parsedId.success) {
      throw new AppError(404, "SESSION_NOT_FOUND", "Session not found.")
    }

    const [sessionRow] = await deps.db
      .select()
      .from(schema.sessions)
      .where(and(eq(schema.sessions.id, parsedId.data), eq(schema.sessions.user_id, user.id)))

    if (!sessionRow) {
      throw new AppError(404, "SESSION_NOT_FOUND", "Session not found.")
    }

    const [[recordRow], gradeRows, [understandingRow], [notesRow]] = await Promise.all([
      deps.db.select().from(schema.sessionRecords).where(eq(schema.sessionRecords.session_id, sessionRow.id)),
      deps.db
        .select()
        .from(schema.grades)
        .where(eq(schema.grades.session_id, sessionRow.id))
        .orderBy(asc(schema.grades.prompt_index)),
      deps.db
        .select()
        .from(schema.understandingScores)
        .where(eq(schema.understandingScores.session_id, sessionRow.id)),
      deps.db.select().from(schema.sessionNotes).where(eq(schema.sessionNotes.session_id, sessionRow.id)),
    ])

    const gradeIds = gradeRows.map((g) => g.id)
    const latestCorrections = await getLatestCorrections(deps.db, gradeIds)
    const disputedSet = new Set<string>()
    if (gradeIds.length > 0) {
      const disputeRows = await deps.db
        .select({ target_id: schema.auditLog.target_id })
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.action, "grade.disputed"),
            eq(schema.auditLog.target_type, "grade"),
            inArray(schema.auditLog.target_id, gradeIds),
          ),
        )
      for (const row of disputeRows) disputedSet.add(row.target_id)
    }

    const rawJson = recordRow?.redacted_json
    const records: readonly RecorderRecord[] = Array.isArray(rawJson)
      ? (rawJson as readonly RecorderRecord[])
      : rawJson && typeof rawJson === "object" && "records" in rawJson && Array.isArray((rawJson as { records?: unknown }).records)
        ? ((rawJson as { records: readonly RecorderRecord[] }).records)
        : []
    const promptTexts = records.filter((r) => r.type === "prompt").map((r) => r.text)

    const effectiveGrades = gradeRows.map((grade) => {
      const correction = latestCorrections.get(grade.id)
      return {
        grade,
        correction,
        scores: correction ? correction.scores : grade.scores,
        total: correction ? correction.total : grade.total,
      }
    })
    const avgScore =
      effectiveGrades.length > 0
        ? Math.round(
            (effectiveGrades.reduce((sum, item) => sum + item.total, 0) / effectiveGrades.length) * 10,
          ) / 10
        : null

    return c.json({
      session: {
        ...sessionRow,
        score: avgScore,
        understanding_score: understandingRow?.score ?? null,
        report_emailed: sessionRow.report_emailed_at !== null,
      },
      prompts: effectiveGrades.map(({ grade, correction, scores, total }) => ({
        id: grade.id,
        prompt_index: grade.prompt_index,
        text: promptTexts[grade.prompt_index] ?? `Prompt ${grade.prompt_index + 1}`,
        scores,
        reasons: grade.reasons,
        total,
        original_scores: grade.scores,
        original_total: grade.total,
        correction: correction
          ? {
              feedback: correction.feedback,
              reviewer_name: correction.reviewer_name,
              source: correction.source,
              created_at: correction.created_at.toISOString(),
              total: correction.total,
            }
          : null,
        improved_prompt: grade.improved_prompt,
        confidence: grade.confidence,
        model_used: grade.model_used,
        disputed: disputedSet.has(grade.id),
      })),
      understanding: understandingRow
        ? {
            score: understandingRow.score,
            reason: understandingRow.reason,
            model_used: understandingRow.model_used,
          }
        : null,
      notes: notesRow
        ? {
            what_was_built: notesRow.what_was_built,
            learned: notesRow.learned,
            to_work_on: notesRow.to_work_on,
            summary: notesRow.summary,
            model_used: notesRow.model_used,
          }
        : null,
      model_used: notesRow?.model_used ?? understandingRow?.model_used ?? gradeRows[0]?.model_used ?? null,
    })
  })

  router.post("/sessions/:id/grades/:gradeId/dispute", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await assertOwnGradesVisible(user.id)
    const sessionId = z.string().uuid().safeParse(c.req.param("id"))
    const gradeId = z.string().uuid().safeParse(c.req.param("gradeId"))
    if (!sessionId.success || !gradeId.success) {
      throw new AppError(404, "GRADE_NOT_FOUND", "Grade not found.")
    }

    const [sessionRow] = await deps.db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(and(eq(schema.sessions.id, sessionId.data), eq(schema.sessions.user_id, user.id)))
    if (!sessionRow) {
      throw new AppError(404, "SESSION_NOT_FOUND", "Session not found.")
    }

    const [gradeRow] = await deps.db
      .select({ id: schema.grades.id })
      .from(schema.grades)
      .where(and(eq(schema.grades.id, gradeId.data), eq(schema.grades.session_id, sessionId.data)))
    if (!gradeRow) {
      throw new AppError(404, "GRADE_NOT_FOUND", "Grade not found.")
    }

    const body = (await c.req.json().catch(() => ({}))) as { reason?: string }
    const [existing] = await deps.db
      .select({ id: schema.auditLog.id })
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.action, "grade.disputed"),
          eq(schema.auditLog.target_type, "grade"),
          eq(schema.auditLog.target_id, gradeRow.id),
        ),
      )

    if (!existing) {
      await deps.db.insert(schema.auditLog).values({
        actor_user_id: user.id,
        action: "grade.disputed",
        target_type: "grade",
        target_id: gradeRow.id,
        after: {
          session_id: sessionRow.id,
          reason: typeof body.reason === "string" ? body.reason.slice(0, 300) : "Learner flagged grade",
        },
        created_at: new Date(deps.now()),
      })
    }

    return c.json({ ok: true, disputed: true, grade_id: gradeRow.id })
  })

  return router
}
