import {
  MENTOR_ID_CONTENT_TYPES,
  MENTOR_LANGUAGES,
  MENTOR_MAX_ID_BYTES,
  MENTOR_RETAKE_DAYS,
  MENTOR_STACKS,
  MENTOR_STATUSES,
  MENTOR_TERMS_VERSION,
  MENTOR_TEST_PROMPT_COUNT,
  mentorCountryByCode,
} from "@pendix/shared/mentors"
import { RUBRIC_CRITERIA, type PromptScores } from "@pendix/shared/rubric"
import type { MentorStatus } from "@pendix/shared/types"
import { and, asc, desc, eq } from "drizzle-orm"
import { Hono, type Context } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import { writeAuditLog } from "../audit.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { AppError } from "../errors.js"
import {
  buildMentorApplicationReceivedEmail,
  buildMentorStatusEmail,
  buildMentorTestResultEmail,
  type Mailer,
} from "../mailer.js"
import type { MentorDocumentStore } from "../mentor-storage.js"
import { mentorDocumentKey } from "../mentor-storage.js"
import {
  loadMentorTestPrompts,
  publicMentorTestPrompt,
  scoreMentorAnswers,
  shuffleMentorTestPrompts,
} from "../mentor-test.js"
import { rematchMentorLearners } from "../matching.js"
import { requireAuth, type AuthenticatedUser, type AuthVariables } from "../middleware/auth.js"

const DAY_MS = 24 * 60 * 60 * 1000

const applicationSchema = z.object({
  legal_name: z.string().trim().min(2).max(120),
  country: z
    .string()
    .trim()
    .refine((code) => Boolean(mentorCountryByCode(code)), "Choose a country Flutterwave can pay."),
  timezone: z.string().trim().min(1).max(64),
  languages: z
    .array(z.string())
    .min(1)
    .max(13)
    .refine(
      (values) =>
        new Set(values).size === values.length &&
        values.every((value) => MENTOR_LANGUAGES.some((language) => language.id === value)),
      "Choose languages from the list.",
    ),
  stacks: z
    .array(z.string())
    .min(1)
    .max(30)
    .refine(
      (values) =>
        new Set(values).size === values.length &&
        values.every((value) => MENTOR_STACKS.some((stack) => stack.id === value)),
      "Choose stacks from the list.",
    ),
  years_experience: z.number().int().min(0).max(60),
  profile_url: z
    .string()
    .trim()
    .url()
    .refine((value) => {
      const host = new URL(value).hostname.toLowerCase()
      return host === "linkedin.com" || host.endsWith(".linkedin.com") || host === "github.com" || host.endsWith(".github.com")
    }, "Use a LinkedIn or GitHub profile URL."),
  bio: z.string().trim().min(20).max(1500),
  weekly_availability: z.string().trim().min(3).max(200),
  wants_teens: z.boolean(),
  mentor_terms_accepted: z.literal(true),
  id_document: z.object({
    file_name: z.string().trim().min(1).max(200),
    content_type: z.enum(MENTOR_ID_CONTENT_TYPES),
    data_base64: z.string().min(1),
  }),
})

const testAnswerSchema = z.object({
  prompt_id: z.string().min(1),
  scores: z.object({
    goal: z.number().int().min(0).max(2),
    context: z.number().int().min(0).max(2),
    constraints: z.number().int().min(0).max(2),
    verification: z.number().int().min(0).max(2),
    steps: z.number().int().min(0).max(2),
  }),
})

const submitTestSchema = z.object({
  answers: z.array(testAnswerSchema).length(MENTOR_TEST_PROMPT_COUNT),
})

const statusSchema = z.object({
  status: z.enum(MENTOR_STATUSES),
})

const interviewSchema = z.object({
  scheduled_at: z.string().trim().min(1),
  meeting_link: z.string().trim().url(),
  notes: z.string().trim().max(2000).optional(),
})

const interviewResultSchema = z.object({
  result: z.enum(["passed", "rejected"]),
  notes: z.string().trim().min(1).max(2000),
})

const teenBadgeSchema = z.object({
  reference_check_done: z.boolean(),
  safeguarding_training_done: z.boolean(),
  id_verified: z.boolean(),
})

export interface MentorRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly mailer: Mailer
  readonly authSecret: string
  readonly webUrl: string
  readonly mentorDocumentStore: MentorDocumentStore
  readonly now: () => number
}

function serializeApplication(row: typeof schema.mentorApplications.$inferSelect) {
  return {
    id: row.id,
    user_id: row.user_id,
    status: row.status as MentorStatus,
    legal_name: row.legal_name,
    country: row.country,
    timezone: row.timezone,
    languages: Array.isArray(row.languages) ? row.languages : [],
    stacks: Array.isArray(row.stacks) ? row.stacks : [],
    years_experience: row.years_experience,
    profile_url: row.profile_url,
    bio: row.bio,
    weekly_availability: row.weekly_availability,
    wants_teens: row.wants_teens,
    terms_version: row.terms_version,
    terms_accepted_at: row.terms_accepted_at ? row.terms_accepted_at.toISOString() : null,
    interview_scheduled_at: row.interview_scheduled_at ? row.interview_scheduled_at.toISOString() : null,
    interview_meeting_link: row.interview_meeting_link,
    interview_result: row.interview_result,
    teen_badge_granted_at: row.teen_badge_granted_at ? row.teen_badge_granted_at.toISOString() : null,
    document_uploaded: Boolean(row.id_document_key),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  }
}

function serializeApplicationAdmin(row: typeof schema.mentorApplications.$inferSelect) {
  return {
    ...serializeApplication(row),
    interview_notes: row.interview_notes,
    reference_check_done: row.reference_check_done,
    safeguarding_training_done: row.safeguarding_training_done,
    id_verified: row.id_verified,
    id_document_content_type: row.id_document_content_type,
  }
}

function testSummary(
  rows: readonly (typeof schema.mentorTests.$inferSelect)[],
  status: string,
  now: Date,
) {
  const completed = rows
    .filter((row) => row.completed_at !== null)
    .sort((a, b) => b.attempt - a.attempt)
  const inProgress = rows.find((row) => row.completed_at === null)
  const last = completed[0]
  const lastFailed = last && !last.passed ? last : undefined
  const retakeAvailableAt =
    lastFailed && lastFailed.completed_at
      ? new Date(lastFailed.completed_at.getTime() + MENTOR_RETAKE_DAYS * DAY_MS)
      : null
  const attemptsUsed = rows.length
  const canStart =
    Boolean(inProgress) ||
    (status !== "test_passed" &&
      status !== "interview_scheduled" &&
      status !== "interview_passed" &&
      status !== "probation" &&
      status !== "active" &&
      status !== "suspended" &&
      status !== "removed" &&
      status !== "rejected" &&
      attemptsUsed < 2 &&
      (attemptsUsed === 0 || (retakeAvailableAt !== null && retakeAvailableAt.getTime() <= now.getTime())))

  return {
    attempts_used: attemptsUsed,
    attempts_left: Math.max(0, 2 - attemptsUsed),
    current_attempt: inProgress ? inProgress.attempt : null,
    last_score: last ? last.exact_match_rate : null,
    last_passed: last ? last.passed : null,
    retake_available_at: retakeAvailableAt ? retakeAvailableAt.toISOString() : null,
    can_start: canStart,
  }
}

function testComparison(test: typeof schema.mentorTests.$inferSelect) {
  const answers = Array.isArray(test.answers)
    ? (test.answers as Array<{ prompt_id?: unknown; scores?: unknown }>)
    : []
  const answerById = new Map(
    answers
      .filter((answer) => typeof answer.prompt_id === "string" && answer.scores && typeof answer.scores === "object")
      .map((answer) => [answer.prompt_id as string, answer.scores as PromptScores]),
  )
  return loadMentorTestPrompts().map((prompt) => {
    const applicantScores = answerById.get(prompt.id) ?? null
    const matches = applicantScores
      ? RUBRIC_CRITERIA.filter((criterion) => applicantScores[criterion] === prompt.scores[criterion]).length
      : 0
    return {
      prompt_id: prompt.id,
      prompt: prompt.prompt,
      context_note: prompt.context_note,
      applicant_scores: applicantScores,
      human_scores: prompt.scores,
      matches,
      criteria: RUBRIC_CRITERIA.length,
    }
  })
}

function requireAdult(user: AuthenticatedUser) {
  if (user.account_kind !== "adult") {
    throw new AppError(403, "MENTOR_ADULTS_ONLY", "Mentor applications are for adults only.")
  }
  if (user.status !== "active") {
    throw new AppError(403, "MENTOR_ACCOUNT_INACTIVE", "Activate your account before applying to mentor.")
  }
}

function requireAdmin(user: AuthenticatedUser) {
  if (user.role !== "admin") {
    throw new AppError(403, "FORBIDDEN", "Admin access required.")
  }
}

type ApplicationBody = z.infer<typeof applicationSchema>

function formValues(form: Record<string, string | File | (string | File)[]>, key: string): string[] {
  const value = form[key]
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string")
  return typeof value === "string" ? [value] : []
}

function formOne(form: Record<string, string | File | (string | File)[]>, key: string): string | undefined {
  return formValues(form, key)[0]
}

function formList(form: Record<string, string | File | (string | File)[]>, key: string): string[] {
  const values = formValues(form, key)
  if (values.length === 1) {
    const value = values[0]!.trim()
    if (value.startsWith("[")) {
      try {
        const parsed = JSON.parse(value) as unknown
        if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string")
      } catch {
        return []
      }
    }
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  }
  return values
}

function formBoolean(value: string | undefined): boolean {
  return value === "true" || value === "on" || value === "1"
}

async function parseApplicationBody(c: Context<{ Variables: AuthVariables }>): Promise<ApplicationBody> {
  const contentType = c.req.header("content-type") ?? ""
  if (contentType.includes("multipart/form-data") || contentType.includes("application/x-www-form-urlencoded")) {
    const form = (await c.req.parseBody({ all: true })) as Record<string, string | File | (string | File)[]>
    const fileValue = form.id_document
    const file = Array.isArray(fileValue) ? fileValue[0] : fileValue
    if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
      throw new AppError(400, "INVALID_ID_DOCUMENT", "Upload an ID document.")
    }
    const bytes = Buffer.from(await file.arrayBuffer())
    return applicationSchema.parse({
      legal_name: formOne(form, "legal_name"),
      country: formOne(form, "country"),
      timezone: formOne(form, "timezone"),
      languages: formList(form, "languages"),
      stacks: formList(form, "stacks"),
      years_experience: Number(formOne(form, "years_experience") ?? 0),
      profile_url: formOne(form, "profile_url"),
      bio: formOne(form, "bio"),
      weekly_availability: formOne(form, "weekly_availability"),
      wants_teens: formBoolean(formOne(form, "wants_teens")),
      mentor_terms_accepted: formBoolean(formOne(form, "mentor_terms_accepted")),
      id_document: {
        file_name: file.name,
        content_type: file.type,
        data_base64: bytes.toString("base64"),
      },
    })
  }
  return applicationSchema.parse(await c.req.json())
}

function decodeDocument(input: { readonly content_type: string; readonly data_base64: string }): Buffer {
  const raw = input.data_base64.replace(/^data:[^;]+;base64,/, "")
  const bytes = Buffer.from(raw, "base64")
  if (bytes.length === 0) {
    throw new AppError(400, "INVALID_ID_DOCUMENT", "Upload an ID document.")
  }
  if (bytes.length > MENTOR_MAX_ID_BYTES) {
    throw new AppError(400, "ID_DOCUMENT_TOO_LARGE", "The ID document must be 5 MB or smaller.")
  }
  return bytes
}

export function createMentorRoutes(deps: MentorRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)

  async function loadApplication(userId: string) {
    const [application] = await deps.db
      .select()
      .from(schema.mentorApplications)
      .where(eq(schema.mentorApplications.user_id, userId))
    return application
  }

  async function loadTests(userId: string) {
    return deps.db
      .select()
      .from(schema.mentorTests)
      .where(eq(schema.mentorTests.user_id, userId))
      .orderBy(asc(schema.mentorTests.attempt))
  }

  router.get("/mentor/application", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdult(user)
    const nowDate = new Date(deps.now())
    const application = await loadApplication(user.id)
    if (!application) {
      throw new AppError(404, "MENTOR_APPLICATION_NOT_FOUND", "No mentor application yet.")
    }
    const tests = await loadTests(user.id)
    return c.json({
      application: serializeApplication(application),
      test: testSummary(tests, application.status, nowDate),
    })
  })

  router.post("/mentor/application", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdult(user)
    const body = await parseApplicationBody(c)
    const existing = await loadApplication(user.id)
    if (existing) {
      throw new AppError(409, "APPLICATION_EXISTS", "You already have a mentor application.")
    }

    const bytes = decodeDocument(body.id_document)
    const key = mentorDocumentKey(body.id_document.content_type)
    await deps.mentorDocumentStore.put(key, bytes, body.id_document.content_type)
    const nowDate = new Date(deps.now())

    const application = await deps.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(schema.mentorApplications)
        .values({
          user_id: user.id,
          status: "applied",
          legal_name: body.legal_name,
          country: mentorCountryByCode(body.country)!.code,
          timezone: body.timezone,
          languages: body.languages,
          stacks: body.stacks,
          years_experience: body.years_experience,
          profile_url: body.profile_url,
          bio: body.bio,
          weekly_availability: body.weekly_availability,
          wants_teens: body.wants_teens,
          terms_version: MENTOR_TERMS_VERSION,
          terms_accepted_at: nowDate,
          id_document_key: key,
          id_document_content_type: body.id_document.content_type,
          created_at: nowDate,
          updated_at: nowDate,
        })
        .returning()

      const [existingMentor] = await tx
        .select({ id: schema.mentors.id })
        .from(schema.mentors)
        .where(eq(schema.mentors.user_id, user.id))
      if (existingMentor) {
        await tx
          .update(schema.mentors)
          .set({
            status: "applied",
            capacity: 0,
            teen_badge: false,
            stacks: body.stacks,
            tz: body.timezone,
          })
          .where(eq(schema.mentors.id, existingMentor.id))
      } else {
        await tx.insert(schema.mentors).values({
          user_id: user.id,
          status: "applied",
          capacity: 0,
          teen_badge: false,
          stacks: body.stacks,
          tz: body.timezone,
        })
      }
      return created!
    })

    await deps.mailer.send(
      buildMentorApplicationReceivedEmail({ to: user.email, displayName: user.display_name }),
    )

    return c.json(
      {
        application: serializeApplication(application),
        test: testSummary([], application.status, nowDate),
      },
      201,
    )
  })

  router.post("/mentor/test/start", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdult(user)
    const nowDate = new Date(deps.now())
    const application = await loadApplication(user.id)
    if (!application) {
      throw new AppError(404, "MENTOR_APPLICATION_NOT_FOUND", "No mentor application yet.")
    }
    const tests = await loadTests(user.id)
    const inProgress = tests.find((test) => test.completed_at === null)
    const promptById = new Map(loadMentorTestPrompts().map((prompt) => [prompt.id, prompt]))

    if (inProgress) {
      const order = Array.isArray(inProgress.prompt_order) ? (inProgress.prompt_order as string[]) : []
      return c.json({
        attempt: inProgress.attempt,
        prompts: order.flatMap((id) => {
          const prompt = promptById.get(id)
          return prompt ? [publicMentorTestPrompt(prompt)] : []
        }),
      })
    }

    if (application.status === "test_passed") {
      throw new AppError(409, "TEST_ALREADY_PASSED", "You already passed the mentor test.")
    }
    if (application.status !== "applied" && application.status !== "test_failed") {
      throw new AppError(409, "TEST_NOT_AVAILABLE", "The mentor test is not available for this application.")
    }
    if (tests.length >= 2) {
      throw new AppError(403, "RETAKES_EXHAUSTED", "You have used both mentor test attempts.")
    }

    const completed = tests.filter((test) => test.completed_at !== null).sort((a, b) => b.attempt - a.attempt)
    const last = completed[0]
    if (last && !last.passed && last.completed_at) {
      const retakeAt = new Date(last.completed_at.getTime() + MENTOR_RETAKE_DAYS * DAY_MS)
      if (retakeAt.getTime() > nowDate.getTime()) {
        return c.json(
          {
            error: {
              code: "RETAKE_NOT_AVAILABLE",
              message: `You can retake the mentor test after ${retakeAt.toISOString().slice(0, 10)}.`,
              retake_available_at: retakeAt.toISOString(),
            },
          },
          403,
        )
      }
    }

    const shuffled = shuffleMentorTestPrompts()
    const attempt = tests.length + 1
    await deps.db.insert(schema.mentorTests).values({
      user_id: user.id,
      attempt,
      prompt_order: shuffled.map((prompt) => prompt.id),
      started_at: nowDate,
      exact_match_rate: 0,
      passed: false,
    })

    return c.json({
      attempt,
      prompts: shuffled.map(publicMentorTestPrompt),
    })
  })

  router.post("/mentor/test/submit", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdult(user)
    const body = submitTestSchema.parse(await c.req.json())
    const nowDate = new Date(deps.now())
    const application = await loadApplication(user.id)
    if (!application) {
      throw new AppError(404, "MENTOR_APPLICATION_NOT_FOUND", "No mentor application yet.")
    }
    const tests = await loadTests(user.id)
    const active = tests.find((test) => test.completed_at === null)
    if (!active) {
      throw new AppError(409, "NO_ACTIVE_TEST", "Start the mentor test before submitting it.")
    }

    const order = Array.isArray(active.prompt_order) ? (active.prompt_order as string[]) : []
    const expected = new Set(order)
    const submitted = new Set(body.answers.map((answer) => answer.prompt_id))
    if (
      expected.size !== MENTOR_TEST_PROMPT_COUNT ||
      submitted.size !== MENTOR_TEST_PROMPT_COUNT ||
      [...expected].some((id) => !submitted.has(id))
    ) {
      throw new AppError(400, "INVALID_TEST_ANSWERS", "Grade every prompt in this mentor test.")
    }

    const score = scoreMentorAnswers(
      body.answers.map((answer) => ({ prompt_id: answer.prompt_id, scores: answer.scores as PromptScores })),
    )
    const status: MentorStatus = score.passed ? "test_passed" : "test_failed"
    const retakeAvailableAt =
      !score.passed && active.attempt < 2
        ? new Date(nowDate.getTime() + MENTOR_RETAKE_DAYS * DAY_MS)
        : null

    await deps.db.transaction(async (tx) => {
      await tx
        .update(schema.mentorTests)
        .set({
          exact_match_rate: score.exactMatchRate,
          passed: score.passed,
          answers: body.answers,
          completed_at: nowDate,
        })
        .where(eq(schema.mentorTests.id, active.id))
      await tx
        .update(schema.mentorApplications)
        .set({ status, updated_at: nowDate })
        .where(eq(schema.mentorApplications.id, application.id))
      await tx
        .update(schema.mentors)
        .set({ status })
        .where(eq(schema.mentors.user_id, user.id))
    })

    await deps.mailer.send(
      buildMentorTestResultEmail({
        to: user.email,
        displayName: user.display_name,
        exactMatchRate: score.exactMatchRate,
        passed: score.passed,
        retakeAvailableAt,
      }),
    )

    return c.json({
      attempt: active.attempt,
      exact_match_rate: score.exactMatchRate,
      passed: score.passed,
      status,
      retake_available_at: retakeAvailableAt ? retakeAvailableAt.toISOString() : null,
    })
  })

  router.get("/admin/mentor-applications", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdmin(user)
    const requestedStatus = c.req.query("status")?.trim()
    const parsedStatus = requestedStatus
      ? z.enum(MENTOR_STATUSES).safeParse(requestedStatus)
      : undefined
    if (parsedStatus && !parsedStatus.success) {
      throw new AppError(400, "INVALID_MENTOR_STATUS", "Choose a valid mentor status.")
    }
    const rows = await deps.db
      .select({
        application: schema.mentorApplications,
        email: schema.users.email,
        display_name: schema.users.display_name,
      })
      .from(schema.mentorApplications)
      .innerJoin(schema.users, eq(schema.mentorApplications.user_id, schema.users.id))
      .where(parsedStatus ? eq(schema.mentorApplications.status, parsedStatus.data) : undefined)
      .orderBy(desc(schema.mentorApplications.created_at))
    return c.json({
      applications: rows.map((row) => ({
        ...serializeApplication(row.application),
        email: row.email,
        display_name: row.display_name,
      })),
    })
  })

  router.get("/admin/mentor-applications/:id", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdmin(user)
    const id = z.string().uuid().parse(c.req.param("id"))
    const [row] = await deps.db
      .select({
        application: schema.mentorApplications,
        email: schema.users.email,
        display_name: schema.users.display_name,
        account_kind: schema.users.account_kind,
      })
      .from(schema.mentorApplications)
      .innerJoin(schema.users, eq(schema.mentorApplications.user_id, schema.users.id))
      .where(eq(schema.mentorApplications.id, id))
    if (!row) {
      throw new AppError(404, "MENTOR_APPLICATION_NOT_FOUND", "Mentor application not found.")
    }
    const tests = await loadTests(row.application.user_id)
    const latestTest = tests
      .filter((test) => test.completed_at !== null)
      .sort((a, b) => b.attempt - a.attempt)[0]
    return c.json({
      application: serializeApplicationAdmin(row.application),
      applicant: {
        email: row.email,
        display_name: row.display_name,
        account_kind: row.account_kind,
      },
      tests: testSummary(tests, row.application.status, new Date(deps.now())),
      test_comparison: latestTest
        ? {
            attempt: latestTest.attempt,
            exact_match_rate: latestTest.exact_match_rate,
            passed: latestTest.passed,
            prompts: testComparison(latestTest),
          }
        : null,
      id_document_url: row.application.id_document_key
        ? `/admin/mentor-applications/${row.application.id}/id-document`
        : null,
      id_document_content_type: row.application.id_document_content_type,
    })
  })

  router.get("/admin/mentor-applications/:id/id-document", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdmin(user)
    const id = z.string().uuid().parse(c.req.param("id"))
    const [application] = await deps.db
      .select()
      .from(schema.mentorApplications)
      .where(eq(schema.mentorApplications.id, id))
    if (!application || !application.id_document_key) {
      throw new AppError(404, "ID_DOCUMENT_NOT_FOUND", "ID document not found.")
    }
    const document = await deps.mentorDocumentStore.get(application.id_document_key)
    if (!document) {
      throw new AppError(404, "ID_DOCUMENT_NOT_FOUND", "ID document not found.")
    }
    const nowDate = new Date(deps.now())
    await writeAuditLog(deps.db, {
      actorUserId: user.id,
      action: "mentor.id_document_view",
      targetType: "mentor_application",
      targetId: id,
      before: { document_uploaded: true },
      after: { viewed_at: nowDate.toISOString(), content_type: document.contentType },
      createdAt: nowDate,
    })
    return c.body(new Uint8Array(document.bytes), 200, {
      "content-type": document.contentType,
      "content-disposition": `attachment; filename="${application.id_document_key}"`,
      "cache-control": "private, no-store",
    })
  })

  router.patch("/admin/mentor-applications/:id/status", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdmin(user)
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = statusSchema.parse(await c.req.json())
    const [application] = await deps.db
      .select()
      .from(schema.mentorApplications)
      .where(eq(schema.mentorApplications.id, id))
    if (!application) {
      throw new AppError(404, "MENTOR_APPLICATION_NOT_FOUND", "Mentor application not found.")
    }
    const nowDate = new Date(deps.now())
    const [updated] = await deps.db.transaction(async (tx) => {
      const [app] = await tx
        .update(schema.mentorApplications)
        .set({ status: body.status, updated_at: nowDate })
        .where(eq(schema.mentorApplications.id, id))
        .returning()

      const capacity = body.status === "probation" ? 5 : body.status === "active" ? 20 : 0
      await tx
        .update(schema.mentors)
        .set({
          status: body.status,
          capacity,
          ...(body.status === "rejected" || body.status === "suspended" || body.status === "removed"
            ? { teen_badge: false }
            : {}),
          stacks: Array.isArray(application.stacks) ? application.stacks : [],
          tz: application.timezone,
          ...(body.status === "probation" ? { probation_started_at: nowDate } : {}),
        })
        .where(eq(schema.mentors.user_id, application.user_id))

      if (body.status === "active") {
        await tx
          .update(schema.users)
          .set({ role: "mentor", updated_at: nowDate })
          .where(and(eq(schema.users.id, application.user_id), eq(schema.users.role, "learner")))
      } else if (body.status === "rejected" || body.status === "removed") {
        await tx
          .update(schema.users)
          .set({ role: "learner", updated_at: nowDate })
          .where(and(eq(schema.users.id, application.user_id), eq(schema.users.role, "mentor")))
      }

      await writeAuditLog(tx, {
        actorUserId: user.id,
        action: "mentor.status",
        targetType: "mentor_application",
        targetId: id,
        before: { status: application.status },
        after: { status: body.status, capacity },
        createdAt: nowDate,
      })
      return [app!]
    })

    const [applicant] = await deps.db
      .select({ email: schema.users.email, display_name: schema.users.display_name })
      .from(schema.users)
      .where(eq(schema.users.id, application.user_id))
    if (body.status === "suspended" || body.status === "removed") {
      await rematchMentorLearners(
        deps,
        application.user_id,
        body.status === "suspended" ? "mentor_suspended" : "mentor_removed",
      )
    }

    if (applicant) {
      await deps.mailer.send(
        buildMentorStatusEmail({
          to: applicant.email,
          displayName: applicant.display_name,
          status: body.status,
        }),
      )
    }

    return c.json({ application: serializeApplicationAdmin(updated) })
  })

  router.post("/admin/mentor-applications/:id/interview", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdmin(user)
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = interviewSchema.parse(await c.req.json())
    const scheduledAt = new Date(body.scheduled_at)
    if (Number.isNaN(scheduledAt.getTime())) {
      throw new AppError(400, "INVALID_INTERVIEW_DATE", "Enter a valid interview date.")
    }
    const [application] = await deps.db
      .select()
      .from(schema.mentorApplications)
      .where(eq(schema.mentorApplications.id, id))
    if (!application) {
      throw new AppError(404, "MENTOR_APPLICATION_NOT_FOUND", "Mentor application not found.")
    }
    const nowDate = new Date(deps.now())
    const [updated] = await deps.db.transaction(async (tx) => {
      const [app] = await tx
        .update(schema.mentorApplications)
        .set({
          status: "interview_scheduled",
          interview_scheduled_at: scheduledAt,
          interview_meeting_link: body.meeting_link,
          interview_notes: body.notes ?? application.interview_notes,
          updated_at: nowDate,
        })
        .where(eq(schema.mentorApplications.id, id))
        .returning()
      await tx
        .update(schema.mentors)
        .set({ status: "interview_scheduled", capacity: 0 })
        .where(eq(schema.mentors.user_id, application.user_id))
      await writeAuditLog(tx, {
        actorUserId: user.id,
        action: "mentor.interview_schedule",
        targetType: "mentor_application",
        targetId: id,
        before: {
          status: application.status,
          interview_scheduled_at: application.interview_scheduled_at?.toISOString() ?? null,
        },
        after: {
          status: "interview_scheduled",
          interview_scheduled_at: scheduledAt.toISOString(),
          meeting_link: body.meeting_link,
        },
        createdAt: nowDate,
      })
      return [app!]
    })

    const [applicant] = await deps.db
      .select({ email: schema.users.email, display_name: schema.users.display_name })
      .from(schema.users)
      .where(eq(schema.users.id, application.user_id))
    if (applicant) {
      await deps.mailer.send(
        buildMentorStatusEmail({
          to: applicant.email,
          displayName: applicant.display_name,
          status: "interview_scheduled",
        }),
      )
    }
    return c.json({ application: serializeApplicationAdmin(updated) })
  })

  router.post("/admin/mentor-applications/:id/interview-result", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdmin(user)
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = interviewResultSchema.parse(await c.req.json())
    const [application] = await deps.db
      .select()
      .from(schema.mentorApplications)
      .where(eq(schema.mentorApplications.id, id))
    if (!application) {
      throw new AppError(404, "MENTOR_APPLICATION_NOT_FOUND", "Mentor application not found.")
    }
    const nowDate = new Date(deps.now())
    const nextStatus: MentorStatus = body.result === "passed" ? "probation" : "rejected"
    const notes = application.interview_notes
      ? `${application.interview_notes}\n\n${body.notes}`
      : body.notes

    const [updated] = await deps.db.transaction(async (tx) => {
      const [app] = await tx
        .update(schema.mentorApplications)
        .set({
          status: nextStatus,
          interview_result: body.result,
          interview_notes: notes,
          updated_at: nowDate,
        })
        .where(eq(schema.mentorApplications.id, id))
        .returning()
      await tx
        .update(schema.mentors)
        .set({
          status: nextStatus,
          capacity: body.result === "passed" ? 5 : 0,
          ...(body.result === "rejected" ? { teen_badge: false } : {}),
          ...(body.result === "passed" ? { probation_started_at: nowDate } : {}),
        })
        .where(eq(schema.mentors.user_id, application.user_id))

      if (body.result === "rejected") {
        await tx
          .update(schema.users)
          .set({ role: "learner", updated_at: nowDate })
          .where(and(eq(schema.users.id, application.user_id), eq(schema.users.role, "mentor")))
      }

      await writeAuditLog(tx, {
        actorUserId: user.id,
        action: "mentor.interview_result",
        targetType: "mentor_application",
        targetId: id,
        before: { status: application.status, interview_result: application.interview_result },
        after: { status: nextStatus, result: body.result, capacity: body.result === "passed" ? 5 : 0, notes },
        createdAt: nowDate,
      })
      return [app!]
    })

    const [applicant] = await deps.db
      .select({ email: schema.users.email, display_name: schema.users.display_name })
      .from(schema.users)
      .where(eq(schema.users.id, application.user_id))
    if (applicant) {
      await deps.mailer.send(
        buildMentorStatusEmail({
          to: applicant.email,
          displayName: applicant.display_name,
          status: nextStatus,
        }),
      )
    }
    return c.json({ application: serializeApplicationAdmin(updated) })
  })

  router.post("/admin/mentor-applications/:id/teen-badge", authMiddleware, async (c) => {
    const user = c.get("user")!
    requireAdmin(user)
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = teenBadgeSchema.parse(await c.req.json())
    if (!body.reference_check_done || !body.safeguarding_training_done || !body.id_verified) {
      throw new AppError(
        400,
        "TEEN_BADGE_CHECKLIST_INCOMPLETE",
        "Reference check, safeguarding training and ID verification must all be complete.",
      )
    }
    const [application] = await deps.db
      .select()
      .from(schema.mentorApplications)
      .where(eq(schema.mentorApplications.id, id))
    if (!application) {
      throw new AppError(404, "MENTOR_APPLICATION_NOT_FOUND", "Mentor application not found.")
    }
    const nowDate = new Date(deps.now())
    const [updated] = await deps.db.transaction(async (tx) => {
      const [app] = await tx
        .update(schema.mentorApplications)
        .set({
          reference_check_done: true,
          safeguarding_training_done: true,
          id_verified: true,
          teen_badge_granted_at: nowDate,
          updated_at: nowDate,
        })
        .where(eq(schema.mentorApplications.id, id))
        .returning()
      await tx
        .update(schema.mentors)
        .set({ teen_badge: true })
        .where(eq(schema.mentors.user_id, application.user_id))
      await writeAuditLog(tx, {
        actorUserId: user.id,
        action: "mentor.teen_badge_grant",
        targetType: "mentor_application",
        targetId: id,
        before: {
          reference_check_done: application.reference_check_done,
          safeguarding_training_done: application.safeguarding_training_done,
          id_verified: application.id_verified,
          teen_badge_granted_at: application.teen_badge_granted_at?.toISOString() ?? null,
        },
        after: {
          reference_check_done: true,
          safeguarding_training_done: true,
          id_verified: true,
          teen_badge_granted_at: nowDate.toISOString(),
        },
        createdAt: nowDate,
      })
      return [app!]
    })
    return c.json({ application: serializeApplicationAdmin(updated) })
  })

  return router
}
