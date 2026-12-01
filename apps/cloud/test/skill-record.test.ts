import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { schema } from "../src/db/schema.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createFakeMentorDocumentStore } from "../src/mentor-storage.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-01T10:00:00.000Z").getTime()

describe("skill record", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let app: ReturnType<typeof createApp>
  let clock = NOW
  const tokens = new Map<string, string>()

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    app = createApp({
      version: "skill-record-test",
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
    clock = NOW
    tokens.clear()
    mailer.clear()
    await testDb.sql`TRUNCATE TABLE admin_flags, users CASCADE`
  })

  async function tokenFor(userId: string): Promise<string> {
    const existing = tokens.get(userId)
    if (existing) return existing
    const token = `skill-session-${randomUUID()}`
    await testDb.db.insert(schema.authSessions).values({
      user_id: userId,
      token,
      expires_at: new Date(clock + 7 * DAY_MS),
    })
    tokens.set(userId, token)
    return token
  }

  async function request(
    path: string,
    userId: string | null,
    init: { readonly method?: string; readonly body?: unknown } = {},
  ) {
    const headers = new Headers()
    if (userId) headers.set("authorization", `Bearer ${await tokenFor(userId)}`)
    if (init.body !== undefined) headers.set("content-type", "application/json")
    return app.request(path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
  }

  async function createUser(input: {
    readonly label: string
    readonly accountKind?: "adult" | "teen"
    readonly role?: string
  }) {
    const id = randomUUID()
    const [user] = await testDb.db
      .insert(schema.users)
      .values({
        id,
        email: `${input.label}-${id}@example.com`,
        email_verified: true,
        display_name: input.label,
        dob: input.accountKind === "teen" ? "2010-01-01" : "1992-01-01",
        account_kind: input.accountKind ?? "adult",
        status: "active",
        role: input.role ?? "learner",
        tz: "UTC",
      })
      .returning()
    return user!
  }

  async function createMentor(label: string) {
    const user = await createUser({ label, role: "mentor" })
    const [mentor] = await testDb.db
      .insert(schema.mentors)
      .values({
        user_id: user.id,
        status: "active",
        capacity: 20,
        teen_badge: true,
        stacks: ["typescript"],
        tz: "UTC",
        rating: 4.8,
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
        matched_at: new Date(clock - 30 * DAY_MS),
      })
      .returning()
    return match!
  }

  async function createGuardianLink(teenUserId: string, guardianEmail: string) {
    const guardianUser = await createUser({ label: "guardian", role: "guardian" })
    const [guardian] = await testDb.db
      .insert(schema.guardians)
      .values({
        guardian_user_id: guardianUser.id,
        email: guardianEmail,
        teen_user_id: teenUserId,
        approved_at: new Date(clock),
      })
      .returning()
    return { guardianUser, guardian: guardian! }
  }

  async function createSessionWithGrades(input: {
    readonly learnerUserId: string
    readonly projectTitle: string
    readonly createdAt: Date
    readonly promptText: string
    readonly improvedPrompt: string
    readonly total: number
    readonly understandingScore?: number
  }) {
    const [session] = await testDb.db
      .insert(schema.sessions)
      .values({
        user_id: input.learnerUserId,
        source: "terminal",
        project_title: input.projectTitle,
        model: "google/gemini-2.5-pro",
        status: "graded",
        tier: "subscriber",
        graded_at: input.createdAt,
        created_at: input.createdAt,
      })
      .returning()
    await testDb.db.insert(schema.sessionRecords).values({
      session_id: session!.id,
      redacted_json: {
        records: [
          {
            type: "prompt",
            session_id: session!.id,
            time: input.createdAt.toISOString(),
            text: input.promptText,
            files: ["src/app.ts"],
          },
        ],
      },
      created_at: input.createdAt,
    })
    await testDb.db.insert(schema.grades).values({
      session_id: session!.id,
      prompt_index: 0,
      scores: { goal: 2, context: 1, constraints: 1, verification: 1, steps: 1 },
      reasons: {
        goal: "Clear goal.",
        context: "Names a file.",
        constraints: "Loose limits.",
        verification: "Vague check.",
        steps: "One step.",
      },
      total: input.total,
      improved_prompt: input.improvedPrompt,
      confidence: 0.8,
      model_used: "google/gemini-4-argon",
      created_at: input.createdAt,
    })
    if (input.understandingScore !== undefined) {
      await testDb.db.insert(schema.understandingScores).values({
        session_id: session!.id,
        score: input.understandingScore,
        reason: "Explained the change clearly.",
        model_used: "google/gemini-4-argon",
      })
    }
    return session!
  }

  async function createAssessment(input: {
    readonly userId: string
    readonly weekKey: string
    readonly totalScore: number
  }) {
    await testDb.db.insert(schema.assessments).values({
      user_id: input.userId,
      week_key: input.weekKey,
      tier: "subscriber",
      status: "graded",
      total_score: input.totalScore,
      due_at: new Date(clock),
      submitted_at: new Date(clock),
      created_at: new Date(clock),
    })
  }

  async function publish(userId: string, visibleSections?: readonly string[]) {
    if (visibleSections) {
      const updated = await request(`/me/skill-record`, userId, {
        method: "PATCH",
        body: { visible_sections: visibleSections },
      })
      expect(updated.status).toBe(200)
    }
    const response = await request("/me/skill-record/publish", userId, { method: "POST" })
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      record: { public_slug: string; public_url: string; is_public: boolean }
    }
    return body.record
  }

  it("returns 404 for private records and revoked public links", async () => {
    const learner = await createUser({ label: "private-learner" })
    await createSessionWithGrades({
      learnerUserId: learner.id,
      projectTitle: "Private project",
      createdAt: new Date(clock - 2 * DAY_MS),
      promptText: "Private prompt",
      improvedPrompt: "Private improved prompt",
      total: 7,
    })

    const privateRecord = await request("/me/skill-record", learner.id)
    expect(privateRecord.status).toBe(200)
    const privateBody = (await privateRecord.json()) as { record: { is_public: boolean } }
    expect(privateBody.record.is_public).toBe(false)
    expect((await app.request("/public/skill/not-a-real-slug")).status).toBe(404)
    const privateSlug = `private-${randomUUID()}`
    await testDb.sql`update skill_records set public_slug = ${privateSlug} where user_id = ${learner.id}`
    expect((await app.request(`/public/skill/${privateSlug}`)).status).toBe(404)

    const record = await publish(learner.id)
    const publicPage = await app.request(`/public/skill/${record.public_slug}`)
    expect(publicPage.status).toBe(200)

    const revoked = await request("/me/skill-record/revoke", learner.id, { method: "POST" })
    expect(revoked.status).toBe(200)
    expect((await app.request(`/public/skill/${record.public_slug}`)).status).toBe(404)
  })

  it("shows only the chosen public sections", async () => {
    const learner = await createUser({ label: "sections-learner" })
    const session = await createSessionWithGrades({
      learnerUserId: learner.id,
      projectTitle: "Sections project",
      createdAt: new Date(clock - 2 * DAY_MS),
      promptText: "Sections prompt",
      improvedPrompt: "Sections improved prompt",
      total: 8,
      understandingScore: 7,
    })
    await createAssessment({ userId: learner.id, weekKey: "2026-11-28", totalScore: 9 })
    const mentor = await createMentor("Sections Mentor")
    await createMatch(learner.id, mentor.user.id)
    const endorsement = await request("/me/mentor/endorsements", mentor.user.id, {
      method: "POST",
      body: { learner_user_id: learner.id, body: "Approved endorsement body." },
    })
    expect(endorsement.status).toBe(201)
    const endorsementBody = (await endorsement.json()) as { endorsement: { id: string } }
    await request(`/me/skill-record/endorsements/${endorsementBody.endorsement.id}/approve`, learner.id, {
      method: "POST",
    })

    const record = await publish(learner.id, ["prompt_trend", "graded_sessions"])
    const response = await app.request(`/public/skill/${record.public_slug}`)
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain("Prompt score by week")
    expect(html).toContain("Sections improved prompt")
    expect(html).toContain("Graded sessions")
    expect(html).not.toContain("Understanding score by week")
    expect(html).not.toContain("Assessment results")
    expect(html).not.toContain("Projects")
    expect(html).not.toContain("Mentor endorsements")
    expect(html).toContain("Scores graded by Pendix")
    expect(html).toContain("/public/rubric")
    expect(html).toContain("og:image")
    expect(session.id).toBeTruthy()
  })

  it("does not show hidden sessions as evidence", async () => {
    const learner = await createUser({ label: "hidden-learner" })
    const visible = await createSessionWithGrades({
      learnerUserId: learner.id,
      projectTitle: "Visible project",
      createdAt: new Date(clock - 2 * DAY_MS),
      promptText: "Visible evidence prompt",
      improvedPrompt: "Visible improved prompt",
      total: 8,
    })
    const hidden = await createSessionWithGrades({
      learnerUserId: learner.id,
      projectTitle: "Hidden project",
      createdAt: new Date(clock - 3 * DAY_MS),
      promptText: "Hidden evidence prompt",
      improvedPrompt: "Hidden improved prompt",
      total: 9,
    })

    const update = await request("/me/skill-record", learner.id, {
      method: "PATCH",
      body: {
        project_overrides: {
          [hidden.id]: { hidden: true },
          [visible.id]: { title: "Public visible project" },
        },
      },
    })
    expect(update.status).toBe(200)
    const privateRecord = await request("/me/skill-record", learner.id)
    const privateBody = (await privateRecord.json()) as {
      total_graded_sessions: number
      public_graded_sessions: number
    }
    expect(privateBody.total_graded_sessions).toBe(2)
    expect(privateBody.public_graded_sessions).toBe(1)
    const record = await publish(learner.id, ["prompt_trend", "projects", "graded_sessions"])
    const html = await (await app.request(`/public/skill/${record.public_slug}`)).text()
    expect(html).toContain("Visible evidence prompt")
    expect(html).toContain("Public visible project")
    expect(html).not.toContain("Hidden evidence prompt")
    expect(html).not.toContain("Hidden improved prompt")
    expect(html).not.toContain("Hidden project")
    expect(html).toContain("1 graded session")
  })

  it("waits for guardian approval for a teen public link and shows display name only", async () => {
    const teen = await createUser({ label: "Teen Tolu", accountKind: "teen" })
    const guardianEmail = `guardian-${randomUUID()}@example.com`
    await createGuardianLink(teen.id, guardianEmail)
    await createSessionWithGrades({
      learnerUserId: teen.id,
      projectTitle: "Teen project",
      createdAt: new Date(clock - 2 * DAY_MS),
      promptText: "Teen prompt",
      improvedPrompt: "Teen improved prompt",
      total: 7,
    })

    const record = await publish(teen.id, ["prompt_trend"])
    expect((await app.request(`/public/skill/${record.public_slug}`)).status).toBe(404)
    const approvalMail = mailer.sent.find((message) => message.to === guardianEmail)
    expect(approvalMail).toBeDefined()
    const approvalUrl = new URL(
      /https?:\/\/[^\s"'<>]+\/guardian\/skill-record\?token=[^\s"'<>]+/.exec(approvalMail!.text)![0],
    )
    const token = approvalUrl.searchParams.get("token")!
    const info = await app.request(`/guardian/skill-record/approval?token=${encodeURIComponent(token)}`)
    expect(info.status).toBe(200)
    const infoBody = (await info.json()) as { teen_display_name: string; status: string }
    expect(infoBody.teen_display_name).toBe("Teen Tolu")
    expect(infoBody.status).toBe("pending")

    const approval = await app.request("/guardian/skill-record/approval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    })
    expect(approval.status).toBe(200)

    const publicPage = await app.request(`/public/skill/${record.public_slug}`)
    expect(publicPage.status).toBe(200)
    const html = await publicPage.text()
    expect(html).toContain("Teen Tolu")
    expect(html).not.toContain(teen.email)
    expect(html).not.toContain("2010-01-01")
    expect(html).toContain("Teen improved prompt")
  })

  it("shows endorsements only after the learner approves them", async () => {
    const learner = await createUser({ label: "endorsement-learner" })
    const mentor = await createMentor("Endorsement Mentor")
    await createMatch(learner.id, mentor.user.id)
    const record = await publish(learner.id, ["endorsements"])

    const created = await request("/me/mentor/endorsements", mentor.user.id, {
      method: "POST",
      body: {
        learner_user_id: learner.id,
        body: "This learner explains tradeoffs clearly and tests every change.",
      },
    })
    expect(created.status).toBe(201)
    const createdBody = (await created.json()) as { endorsement: { id: string } }
    const before = await (await app.request(`/public/skill/${record.public_slug}`)).text()
    expect(before).not.toContain("This learner explains tradeoffs clearly")

    const pending = await request("/me/skill-record", learner.id)
    const pendingBody = (await pending.json()) as {
      endorsements: readonly { id: string; approved_at: string | null }[]
    }
    expect(pendingBody.endorsements).toHaveLength(1)
    expect(pendingBody.endorsements[0]?.approved_at).toBeNull()

    const approved = await request(
      `/me/skill-record/endorsements/${createdBody.endorsement.id}/approve`,
      learner.id,
      { method: "POST" },
    )
    expect(approved.status).toBe(200)
    const after = await (await app.request(`/public/skill/${record.public_slug}`)).text()
    expect(after).toContain("This learner explains tradeoffs clearly")
    expect(after).toContain("Endorsement Mentor")
  })

  it("renders the Open Graph image with the score trend", async () => {
    const learner = await createUser({ label: "og-learner" })
    await createSessionWithGrades({
      learnerUserId: learner.id,
      projectTitle: "OG project",
      createdAt: new Date(clock - 2 * DAY_MS),
      promptText: "OG prompt",
      improvedPrompt: "OG improved prompt",
      total: 8,
      understandingScore: 7,
    })
    const record = await publish(learner.id)
    const response = await app.request(`/public/skill/${record.public_slug}/og.svg`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("image/svg+xml")
    const svg = await response.text()
    expect(svg).toContain("#F6F5F2")
    expect(svg).toContain("#0A0A0A")
    expect(svg).toContain("#FF5A1F")
    expect(svg).toContain("og-learner")
    expect(svg).toContain("<svg")

    const page = await (await app.request(`/public/skill/${record.public_slug}`)).text()
    expect(page).toContain(`/public/skill/${record.public_slug}/og.svg`)
    expect(page).toContain("og:title")
  })

  it("serves the public rubric methodology page", async () => {
    const response = await app.request("/public/rubric")
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain("How Pendix grades prompts")
    expect(html).toContain("Goal")
    expect(html).toContain("Context")
    expect(html).toContain("Constraints")
    expect(html).toContain("Verification")
    expect(html).toContain("Steps")
    expect(html).toContain("Scores graded by Pendix")
  })
})
