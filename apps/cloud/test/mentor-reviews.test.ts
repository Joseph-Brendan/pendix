import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { buildCorrectionsExport, correctionsToJsonLines } from "../src/corrections-export.js"
import { schema } from "../src/db/schema.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import {
  createWeeklyMentorReviews,
  markMissedMentorReviews,
  sendMentorReviewReminders,
  shouldSpotCheck,
  submitMentorReview,
  submitSpotCheck,
} from "../src/mentor-reviews.js"
import { createFakeMentorDocumentStore } from "../src/mentor-storage.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const DAY_MS = 24 * 60 * 60 * 1000
const MONDAY = new Date("2026-12-07T10:00:00.000Z").getTime()

const FEEDBACK =
  "You wrote clear prompts this week and named the files well. Next week add the exact error text, the expected status code and a small test case for each change so the agent can verify the work without guessing. Always include the command that should be run."

function extractCookie(response: Response): string {
  const header = response.headers.get("set-cookie") ?? ""
  return header
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ")
}

function extractUrl(text: string, pattern: RegExp): string {
  const match = pattern.exec(text)
  if (!match) throw new Error(`URL not found in email: ${text}`)
  return match[0]
}

describe("mentor weekly review", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let app: ReturnType<typeof createApp>
  let clock = MONDAY

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    app = createApp({
      version: "mentor-review-test",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      db: testDb.db,
      mailer,
      mentorDocumentStore: createFakeMentorDocumentStore(),
      authSecret: AUTH_SECRET,
      apiUrl: "http://127.0.0.1:3001",
      webUrl: "http://127.0.0.1:5173",
      flutterwave: createFakeFlutterwaveClient(),
      now: () => clock,
      rateLimit: {
        ipMax: 100_000,
        ipWindowMs: 60_000,
        userMax: 100_000,
        userWindowMs: 60_000,
      },
    })
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  beforeEach(async () => {
    clock = MONDAY
    mailer.clear()
    await testDb.sql`TRUNCATE TABLE users CASCADE`
  })

  async function createUser(input: {
    readonly label: string
    readonly accountKind?: "adult" | "teen"
    readonly role?: string
    readonly tz?: string
  }) {
    const id = randomUUID()
    const email = `${input.label}-${id}@example.com`
    const [user] = await testDb.db
      .insert(schema.users)
      .values({
        id,
        email,
        display_name: input.label,
        dob: input.accountKind === "teen" ? "2010-01-01" : "1992-01-01",
        account_kind: input.accountKind ?? "adult",
        status: "active",
        role: input.role ?? "learner",
        tz: input.tz ?? "Africa/Lagos",
      })
      .returning()
    return user!
  }

  async function createMentor(label: string, teenBadge = false) {
    const user = await createUser({ label, role: "mentor" })
    const [mentor] = await testDb.db
      .insert(schema.mentors)
      .values({
        user_id: user.id,
        status: "active",
        capacity: 20,
        teen_badge: teenBadge,
        stacks: ["typescript"],
        tz: "Africa/Lagos",
        rating: 4.5,
      })
      .returning()
    return { user, mentor: mentor! }
  }

  async function createMatch(learnerUserId: string, mentorUserId: string) {
    const [match] = await testDb.db
      .insert(schema.matches)
      .values({
        learner_user_id: learnerUserId,
        mentor_user_id: mentorUserId,
        status: "active",
        matched_at: new Date(clock),
      })
      .returning()
    return match!
  }

  async function createSessionWithGrades(input: {
    readonly learnerUserId: string
    readonly createdAt: Date
    readonly grades: readonly {
      readonly total: number
      readonly confidence: number
      readonly scores?: Record<string, number>
    }[]
  }) {
    const [session] = await testDb.db
      .insert(schema.sessions)
      .values({
        user_id: input.learnerUserId,
        source: "terminal",
        project_title: "Weekly review project",
        model: "google/gemini-2.5-pro",
        status: "graded",
        tier: "subscriber",
        graded_at: input.createdAt,
        created_at: input.createdAt,
      })
      .returning()
    const records = input.grades.map((_, index) => ({
      type: "prompt",
      session_id: session!.id,
      time: input.createdAt.toISOString(),
      text: `Prompt number ${index + 1} for the weekly review.`,
      files: [`src/feature-${index + 1}.ts`],
    }))
    await testDb.db.insert(schema.sessionRecords).values({
      session_id: session!.id,
      redacted_json: { records },
      created_at: input.createdAt,
    })
    const grades = []
    for (const [index, grade] of input.grades.entries()) {
      const scores = grade.scores ?? { goal: 2, context: 1, constraints: 1, verification: 1, steps: 2 }
      const [row] = await testDb.db
        .insert(schema.grades)
        .values({
          session_id: session!.id,
          prompt_index: index,
          scores,
          reasons: {
            goal: "Clear target.",
            context: "Names a file.",
            constraints: "Loose limits.",
            verification: "No test command.",
            steps: "One step.",
          },
          total: grade.total,
          improved_prompt: `Improve prompt ${index + 1}.`,
          confidence: grade.confidence,
          model_used: "google/gemini-4-argon",
          created_at: input.createdAt,
        })
        .returning()
      grades.push(row!)
    }
    return { session: session!, grades }
  }

  async function createApiLearner(label: string) {
    const email = `${label}-${randomUUID()}@example.com`
    const password = "Password123!"
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        display_name: label,
        dob: "1992-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const mail = mailer.sent.find((message) => message.to === email)
    const verifyUrl = new URL(extractUrl(mail!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i))
    await app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    const login = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    })
    return { user: { ...user, email, display_name: label }, cookie: extractCookie(login) }
  }

  it("picks the 10 lowest totals, then lowest confidence, and always includes a disputed prompt", async () => {
    const learner = await createUser({ label: "queue-learner" })
    const mentor = await createMentor("Queue Mentor")
    await createMatch(learner.id, mentor.user.id)
    const { grades } = await createSessionWithGrades({
      learnerUserId: learner.id,
      createdAt: new Date(MONDAY - 5 * DAY_MS),
      grades: [
        { total: 1, confidence: 0.9 },
        { total: 2, confidence: 0.9 },
        { total: 3, confidence: 0.9 },
        { total: 4, confidence: 0.9 },
        { total: 5, confidence: 0.9 },
        { total: 6, confidence: 0.9 },
        { total: 7, confidence: 0.6 },
        { total: 7, confidence: 0.4 },
        { total: 8, confidence: 0.9 },
        { total: 9, confidence: 0.9 },
        { total: 10, confidence: 0.9 },
        { total: 10, confidence: 0.99 },
      ],
    })
    const disputed = grades[10]!
    await testDb.db.insert(schema.auditLog).values({
      actor_user_id: learner.id,
      action: "grade.disputed",
      target_type: "grade",
      target_id: disputed.id,
      after: { reason: "Learner flagged this grade" },
      created_at: new Date(clock),
    })

    const result = await createWeeklyMentorReviews({ db: testDb.db, mailer, now: () => clock })
    expect(result.created).toBe(1)
    const [review] = await testDb.db
      .select()
      .from(schema.reviews)
      .where(eq(schema.reviews.learner_user_id, learner.id))
    const selected = review!.grade_ids as string[]
    expect(selected).toHaveLength(10)
    expect(selected[0]).toBe(disputed.id)
    expect(selected).toContain(grades.find((grade) => grade.total === 7 && grade.confidence === 0.4)!.id)
    expect(selected).not.toContain(grades.find((grade) => grade.total === 10 && grade.confidence === 0.99)!.id)
  })

  it("stores a mentor change, shows it to the learner, and keeps the original", async () => {
    const learner = await createApiLearner("reviewed-learner")
    const mentor = await createMentor("Review Mentor")
    await createMatch(learner.user.id, mentor.user.id)
    const { session, grades } = await createSessionWithGrades({
      learnerUserId: learner.user.id,
      createdAt: new Date(MONDAY - 4 * DAY_MS),
      grades: [{ total: 7, confidence: 0.6 }],
    })
    await createWeeklyMentorReviews({ db: testDb.db, mailer, now: () => clock })
    const [review] = await testDb.db
      .select()
      .from(schema.reviews)
      .where(eq(schema.reviews.learner_user_id, learner.user.id))

    const original = grades[0]!
    const mentorScores = { goal: 2, context: 2, constraints: 1, verification: 1, steps: 2 }
    const result = await submitMentorReview(
      { db: testDb.db, mailer, now: () => clock, spotCheckRate: 0 },
      {
        reviewId: review!.id,
        mentorUserId: mentor.user.id,
        corrections: [{ grade_id: original.id, scores: mentorScores }],
        feedback: FEEDBACK,
      },
    )
    expect(result.correctionIds).toHaveLength(1)

    const [correction] = await testDb.db
      .select()
      .from(schema.corrections)
      .where(eq(schema.corrections.id, result.correctionIds[0]!))
    expect(correction?.original_scores).toEqual(original.scores)
    expect(correction?.scores).toEqual(mentorScores)
    expect(correction?.review_id).toBe(review!.id)

    const learnerView = await app.request(`/sessions/${session.id}`, { headers: { cookie: learner.cookie } })
    expect(learnerView.status).toBe(200)
    const body = (await learnerView.json()) as {
      prompts: readonly {
        scores: { context: number }
        total: number
        original_total: number
        correction: { feedback: string; source: string; reviewer_name: string } | null
      }[]
    }
    expect(body.prompts[0]?.scores.context).toBe(2)
    expect(body.prompts[0]?.total).toBe(8)
    expect(body.prompts[0]?.original_total).toBe(7)
    expect(body.prompts[0]?.correction?.source).toBe("mentor")
    expect(body.prompts[0]?.correction?.reviewer_name).toBe("Review Mentor")
    expect(body.prompts[0]?.correction?.feedback).toBe(FEEDBACK)
  })

  it("rejects feedback under 40 words", async () => {
    const learner = await createUser({ label: "short-feedback-learner" })
    const mentor = await createMentor("Short Feedback Mentor")
    await createMatch(learner.id, mentor.user.id)
    const { grades } = await createSessionWithGrades({
      learnerUserId: learner.id,
      createdAt: new Date(MONDAY - 3 * DAY_MS),
      grades: [{ total: 5, confidence: 0.5 }],
    })
    await createWeeklyMentorReviews({ db: testDb.db, mailer, now: () => clock })
    const [review] = await testDb.db
      .select()
      .from(schema.reviews)
      .where(eq(schema.reviews.learner_user_id, learner.id))

    await expect(
      submitMentorReview(
        { db: testDb.db, mailer, now: () => clock },
        {
          reviewId: review!.id,
          mentorUserId: mentor.user.id,
          corrections: [{ grade_id: grades[0]!.id, scores: grades[0]!.scores as never }],
          feedback: "Too short feedback for the learner.",
        },
      ),
    ).rejects.toMatchObject({ status: 400, code: "REVIEW_FEEDBACK_TOO_SHORT" })
  })

  it("marks a review missed after the Sunday deadline", async () => {
    const learner = await createUser({ label: "missed-learner" })
    const mentor = await createMentor("Missed Mentor")
    await createMatch(learner.id, mentor.user.id)
    await createSessionWithGrades({
      learnerUserId: learner.id,
      createdAt: new Date(MONDAY - 2 * DAY_MS),
      grades: [{ total: 4, confidence: 0.4 }],
    })
    await createWeeklyMentorReviews({ db: testDb.db, mailer, now: () => clock })
    const [review] = await testDb.db
      .select()
      .from(schema.reviews)
      .where(eq(schema.reviews.learner_user_id, learner.id))
    expect(review?.status).toBe("pending")

    clock = MONDAY + 5 * DAY_MS
    const reminder = await sendMentorReviewReminders({ db: testDb.db, mailer, now: () => clock })
    expect(reminder.sent).toBe(1)
    const [reminded] = await testDb.db
      .select()
      .from(schema.reviews)
      .where(eq(schema.reviews.id, review!.id))
    expect(reminded?.reminder_sent_at).not.toBeNull()

    clock = MONDAY + 7 * DAY_MS
    const result = await markMissedMentorReviews({ db: testDb.db, mailer, now: () => clock })
    expect(result.missed).toBe(1)
    const [after] = await testDb.db
      .select()
      .from(schema.reviews)
      .where(eq(schema.reviews.id, review!.id))
    expect(after?.status).toBe("missed")
  })

  it("assigns 5 percent of corrections to a blind second mentor and computes agreement", async () => {
    const learner = await createUser({ label: "spot-learner" })
    const mentor = await createMentor("Spot Original Mentor")
    const second = await createMentor("Spot Second Mentor")
    await createMatch(learner.id, mentor.user.id)
    const { grades } = await createSessionWithGrades({
      learnerUserId: learner.id,
      createdAt: new Date(MONDAY - 3 * DAY_MS),
      grades: [{ total: 6, confidence: 0.5 }],
    })
    await createWeeklyMentorReviews({ db: testDb.db, mailer, now: () => clock })
    const [review] = await testDb.db
      .select()
      .from(schema.reviews)
      .where(eq(schema.reviews.learner_user_id, learner.id))

    const scores = { goal: 2, context: 2, constraints: 1, verification: 1, steps: 2 }
    const submitted = await submitMentorReview(
      { db: testDb.db, mailer, now: () => clock, spotCheckRate: 1 },
      {
        reviewId: review!.id,
        mentorUserId: mentor.user.id,
        corrections: [{ grade_id: grades[0]!.id, scores }],
        feedback: FEEDBACK,
      },
    )
    expect(submitted.spotChecks).toBe(1)
    const [spotCheck] = await testDb.db
      .select()
      .from(schema.spotChecks)
      .where(eq(schema.spotChecks.correction_id, submitted.correctionIds[0]!))
    expect(spotCheck?.reviewer_user_id).toBe(second.user.id)
    expect(spotCheck?.status).toBe("assigned")
    expect(spotCheck?.scores).toBeNull()

    const spotResult = await submitSpotCheck(
      { db: testDb.db, mailer, now: () => clock },
      {
        spotCheckId: spotCheck!.id,
        reviewerUserId: second.user.id,
        scores: { goal: 2, context: 2, constraints: 1, verification: 2, steps: 2 },
      },
    )
    expect(spotResult.agreement).toBeCloseTo(0.8)
    const [mentorAfter] = await testDb.db
      .select()
      .from(schema.mentors)
      .where(eq(schema.mentors.user_id, mentor.user.id))
    expect(mentorAfter?.spot_check_agreement).toBeCloseTo(0.8)

    const ids = Array.from({ length: 10_000 }, (_, index) => `spot-${index}`)
    const rate = ids.filter((id) => shouldSpotCheck(id)).length / ids.length
    expect(rate).toBeGreaterThan(0.03)
    expect(rate).toBeLessThan(0.07)
  })

  it("exports corrections for adults and excludes teen data", async () => {
    const adult = await createUser({ label: "export-adult" })
    const teen = await createUser({ label: "export-teen", accountKind: "teen" })
    const adultData = await createSessionWithGrades({
      learnerUserId: adult.id,
      createdAt: new Date(MONDAY - 3 * DAY_MS),
      grades: [{ total: 5, confidence: 0.5 }],
    })
    const teenData = await createSessionWithGrades({
      learnerUserId: teen.id,
      createdAt: new Date(MONDAY - 3 * DAY_MS),
      grades: [{ total: 5, confidence: 0.5 }],
    })
    await testDb.db.insert(schema.corrections).values([
      {
        grade_id: adultData.grades[0]!.id,
        reviewer_user_id: adult.id,
        original_scores: adultData.grades[0]!.scores,
        scores: { goal: 2, context: 2, constraints: 2, verification: 2, steps: 2 },
        feedback: FEEDBACK,
        created_at: new Date(clock),
      },
      {
        grade_id: teenData.grades[0]!.id,
        reviewer_user_id: teen.id,
        original_scores: teenData.grades[0]!.scores,
        scores: { goal: 2, context: 2, constraints: 2, verification: 2, steps: 2 },
        feedback: FEEDBACK,
        created_at: new Date(clock),
      },
    ])

    const rows = await buildCorrectionsExport(testDb.db)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.session_id).toBe(adultData.session.id)
    expect(rows[0]?.prompt).toContain("Prompt number 1")
    expect(rows[0]?.mentor_scores).toEqual({ goal: 2, context: 2, constraints: 2, verification: 2, steps: 2 })
    const lines = correctionsToJsonLines(rows).trim().split("\n")
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0]!)).toMatchObject({ session_id: adultData.session.id })
    expect(correctionsToJsonLines(rows)).not.toContain("export-teen")
  })
})
