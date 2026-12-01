import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { schema } from "../src/db/schema.js"
import { runMentorProbationJob } from "../src/jobs/mentor-probation.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createFakeMentorDocumentStore } from "../src/mentor-storage.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-01T10:00:00.000Z").getTime()
const ID_DOCUMENT = Buffer.from("private mentor id document").toString("base64")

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

function applicationBody() {
  return {
    legal_name: "Pipeline Mentor",
    country: "NG",
    timezone: "Africa/Lagos",
    languages: ["english"],
    stacks: ["typescript", "react"],
    years_experience: 5,
    profile_url: "https://github.com/pipeline-mentor",
    bio: "I mentor junior developers every week and review their code and prompts with care.",
    weekly_availability: "10 hours per week",
    wants_teens: true,
    mentor_terms_accepted: true,
    id_document: {
      file_name: "id.pdf",
      content_type: "application/pdf",
      data_base64: ID_DOCUMENT,
    },
  }
}

describe("admin console and mentor pipeline", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let app: ReturnType<typeof createApp>
  let clock = NOW

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    app = createApp({
      version: "admin-test",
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

  async function createUser(label: string, options: { readonly admin?: boolean } = {}) {
    const email = `${label}-${crypto.randomUUID()}@example.com`
    const password = "Password123!"
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        display_name: `Admin ${label}`,
        dob: "1994-05-10",
        terms_version: "2026-01",
        privacy_version: "2026-01",
        tz: "Africa/Lagos",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const verifyMail = mailer.sent.find((item) => item.to === email)
    expect(verifyMail).toBeDefined()
    const verifyUrl = new URL(extractUrl(verifyMail!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i))
    await app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    if (options.admin) {
      await testDb.db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, user.id))
    }
    const login = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    })
    expect(login.status).toBe(200)
    return { userId: user.id, email, cookie: extractCookie(login) }
  }

  async function apply(cookie: string) {
    const response = await app.request("/mentor/application", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(applicationBody()),
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as { application: { id: string } }
    return body.application.id
  }

  it("non-admins get 403 on every /admin API", async () => {
    const applicant = await createUser("blocked-admin")
    const applicationId = await apply(applicant.cookie)
    const requests: Array<[string, RequestInit]> = [
      ["/admin/mentor-applications", { method: "GET" }],
      [`/admin/mentor-applications/${applicationId}`, { method: "GET" }],
      [`/admin/mentor-applications/${applicationId}/id-document`, { method: "GET" }],
      [`/admin/mentor-applications/${applicationId}/interview`, { method: "POST", body: "{}" }],
      [`/admin/mentor-applications/${applicationId}/interview-result`, { method: "POST", body: "{}" }],
      [`/admin/mentor-applications/${applicationId}/teen-badge`, { method: "POST", body: "{}" }],
      [`/admin/mentor-applications/${applicationId}/status`, { method: "PATCH", body: "{}" }],
      ["/admin/flags", { method: "GET" }],
      ["/admin/payout-runs", { method: "GET" }],
      [`/admin/payout-runs/${crypto.randomUUID()}/approve`, { method: "POST", body: "{}" }],
      [`/admin/users?email=${encodeURIComponent(applicant.email)}`, { method: "GET" }],
      [`/admin/users/${applicant.userId}/credits`, { method: "POST", body: "{}" }],
      [`/admin/users/${applicant.userId}/dob`, { method: "POST", body: "{}" }],
      [`/admin/refunds/${crypto.randomUUID()}`, { method: "POST", body: "{}" }],
    ]

    for (const [url, init] of requests) {
      const response = await app.request(url, {
        ...init,
        headers: { cookie: applicant.cookie, "content-type": "application/json" },
      })
      expect(response.status, `${init.method} ${url}`).toBe(403)
    }
  })

  it("passing an interview moves the mentor to probation with capacity 5", async () => {
    const applicant = await createUser("interview")
    const admin = await createUser("interview-admin", { admin: true })
    const applicationId = await apply(applicant.cookie)

    const scheduled = await app.request(`/admin/mentor-applications/${applicationId}/interview`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        scheduled_at: new Date(clock + 2 * DAY_MS).toISOString(),
        meeting_link: "https://meet.example.com/mentor-interview",
        notes: "Interview booked.",
      }),
    })
    expect(scheduled.status).toBe(200)
    expect(
      ((await scheduled.json()) as { application: { status: string } }).application.status,
    ).toBe("interview_scheduled")

    const result = await app.request(`/admin/mentor-applications/${applicationId}/interview-result`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ result: "passed", notes: "Strong communication and clear feedback." }),
    })
    expect(result.status).toBe(200)
    const body = (await result.json()) as { application: { status: string; interview_result: string } }
    expect(body.application.status).toBe("probation")
    expect(body.application.interview_result).toBe("passed")

    const [mentor] = await testDb.db
      .select()
      .from(schema.mentors)
      .where(eq(schema.mentors.user_id, applicant.userId))
    expect(mentor?.status).toBe("probation")
    expect(mentor?.capacity).toBe(5)
    expect(mentor?.probation_started_at).not.toBeNull()
  })

  it("cannot grant the teen badge without all three checks", async () => {
    const applicant = await createUser("teen-badge")
    const admin = await createUser("teen-badge-admin", { admin: true })
    const applicationId = await apply(applicant.cookie)

    const incomplete = await app.request(`/admin/mentor-applications/${applicationId}/teen-badge`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        reference_check_done: true,
        safeguarding_training_done: true,
        id_verified: false,
      }),
    })
    expect(incomplete.status).toBe(400)
    expect(((await incomplete.json()) as { error: { code: string } }).error.code).toBe(
      "TEEN_BADGE_CHECKLIST_INCOMPLETE",
    )
    const [before] = await testDb.db
      .select()
      .from(schema.mentors)
      .where(eq(schema.mentors.user_id, applicant.userId))
    expect(before?.teen_badge).toBe(false)

    const complete = await app.request(`/admin/mentor-applications/${applicationId}/teen-badge`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        reference_check_done: true,
        safeguarding_training_done: true,
        id_verified: true,
      }),
    })
    expect(complete.status).toBe(200)
    const [after] = await testDb.db
      .select()
      .from(schema.mentors)
      .where(eq(schema.mentors.user_id, applicant.userId))
    expect(after?.teen_badge).toBe(true)
    const [application] = await testDb.db
      .select()
      .from(schema.mentorApplications)
      .where(eq(schema.mentorApplications.id, applicationId))
    expect(application?.reference_check_done).toBe(true)
    expect(application?.safeguarding_training_done).toBe(true)
    expect(application?.id_verified).toBe(true)
    expect(application?.teen_badge_granted_at).not.toBeNull()
  })

  it("probation job activates good mentors and flags weak ones", async () => {
    clock = NOW
    const startedAt = new Date(clock - 31 * DAY_MS)
    const goodUserId = crypto.randomUUID()
    const weakUserId = crypto.randomUUID()
    await testDb.db.insert(schema.users).values([
      {
        id: goodUserId,
        email: `probation-good-${goodUserId}@example.com`,
        display_name: "Good Mentor",
        dob: "1990-01-01",
        account_kind: "adult",
        status: "active",
        role: "learner",
      },
      {
        id: weakUserId,
        email: `probation-weak-${weakUserId}@example.com`,
        display_name: "Weak Mentor",
        dob: "1990-01-01",
        account_kind: "adult",
        status: "active",
        role: "learner",
      },
    ])
    const [goodMentor] = await testDb.db
      .insert(schema.mentors)
      .values({
        user_id: goodUserId,
        status: "probation",
        capacity: 5,
        rating: 4.3,
        spot_check_agreement: 0.85,
        probation_started_at: startedAt,
      })
      .returning()
    const [weakMentor] = await testDb.db
      .insert(schema.mentors)
      .values({
        user_id: weakUserId,
        status: "probation",
        capacity: 5,
        rating: 3.5,
        spot_check_agreement: 0.85,
        probation_started_at: startedAt,
      })
      .returning()
    await testDb.db.insert(schema.mentorApplications).values([
      { user_id: goodUserId, status: "probation", legal_name: "Good Mentor" },
      { user_id: weakUserId, status: "probation", legal_name: "Weak Mentor" },
    ])

    const outcome = await runMentorProbationJob({
      db: testDb.db,
      mailer,
      now: () => clock,
    })
    expect(outcome.activated).toBe(1)
    expect(outcome.flagged).toBe(1)

    const [goodAfter] = await testDb.db
      .select()
      .from(schema.mentors)
      .where(eq(schema.mentors.id, goodMentor!.id))
    expect(goodAfter?.status).toBe("active")
    expect(goodAfter?.capacity).toBe(20)
    const [weakAfter] = await testDb.db
      .select()
      .from(schema.mentors)
      .where(eq(schema.mentors.id, weakMentor!.id))
    expect(weakAfter?.status).toBe("probation")

    const [flag] = await testDb.db
      .select()
      .from(schema.adminFlags)
      .where(
        and(
          eq(schema.adminFlags.type, "mentor_probation"),
          eq(schema.adminFlags.target_id, weakMentor!.id),
        ),
      )
    expect(flag).toBeDefined()
    expect((flag!.details as { rating?: number }).rating).toBe(3.5)
  })

  it("writes audit_log rows for every admin action", async () => {
    clock = NOW
    const applicant = await createUser("audit")
    const admin = await createUser("audit-admin", { admin: true })
    const applicationId = await apply(applicant.cookie)

    const schedule = await app.request(`/admin/mentor-applications/${applicationId}/interview`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        scheduled_at: new Date(clock + DAY_MS).toISOString(),
        meeting_link: "https://meet.example.com/audit",
        notes: "Audit interview.",
      }),
    })
    expect(schedule.status).toBe(200)

    const passed = await app.request(`/admin/mentor-applications/${applicationId}/interview-result`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ result: "passed", notes: "Passed audit interview." }),
    })
    expect(passed.status).toBe(200)

    const badge = await app.request(`/admin/mentor-applications/${applicationId}/teen-badge`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        reference_check_done: true,
        safeguarding_training_done: true,
        id_verified: true,
      }),
    })
    expect(badge.status).toBe(200)

    const suspend = await app.request(`/admin/mentor-applications/${applicationId}/status`, {
      method: "PATCH",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "suspended" }),
    })
    expect(suspend.status).toBe(200)

    const grant = await app.request(`/admin/users/${applicant.userId}/credits`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ amount: 3, note: "Interview thank you grant" }),
    })
    expect(grant.status).toBe(200)

    const rows = await testDb.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.actor_user_id, admin.userId))
    const actions = new Set(rows.map((row) => row.action))
    expect(actions.has("mentor.interview_schedule")).toBe(true)
    expect(actions.has("mentor.interview_result")).toBe(true)
    expect(actions.has("mentor.teen_badge_grant")).toBe(true)
    expect(actions.has("mentor.status")).toBe(true)
    expect(actions.has("user.credits_grant")).toBe(true)
    for (const row of rows) {
      expect(row.before).not.toBeNull()
      expect(row.after).not.toBeNull()
      expect(row.created_at).toBeInstanceOf(Date)
    }
  })

  it("lists mentor flags and searches users with plan and credits", async () => {
    const admin = await createUser("flags-admin", { admin: true })
    const applicant = await createUser("flags-user")
    await apply(applicant.cookie)

    const insertFlag = async () => {
      const [mentor] = await testDb.db
        .select()
        .from(schema.mentors)
        .where(eq(schema.mentors.user_id, applicant.userId))
      await testDb.db.insert(schema.adminFlags).values({
        type: "mentor_probation",
        target_type: "mentor",
        target_id: mentor!.id,
        reason: "probation_review_required",
        details: { rating: 3.2, spot_check_agreement: 0.7 },
        created_at: new Date(clock),
      })
      await testDb.db.insert(schema.messageFlags).values({
        sender_user_id: applicant.userId,
        recipient_user_id: admin.userId,
        reason: "Safeguarding review",
        created_at: new Date(clock),
      })
      await testDb.db.insert(schema.jobs).values({
        kind: "test_failed_job",
        payload: {},
        status: "failed",
        last_error: "boom",
        created_at: new Date(clock),
        updated_at: new Date(clock),
      })
      await testDb.db.insert(schema.payouts).values({
        mentor_user_id: admin.userId,
        amount_cents: 1000,
        reference: `payout_${crypto.randomUUID()}`,
        status: "pending",
        created_at: new Date(clock),
      })
    }
    await insertFlag()

    const flags = await app.request("/admin/flags", { headers: { cookie: admin.cookie } })
    expect(flags.status).toBe(200)
    const flagsBody = (await flags.json()) as {
      mentor_probation: unknown[]
      messages: unknown[]
      failed_jobs: unknown[]
      payout_runs: unknown[]
    }
    expect(flagsBody.mentor_probation.length).toBeGreaterThan(0)
    expect(flagsBody.messages.length).toBeGreaterThan(0)
    expect(flagsBody.failed_jobs.length).toBeGreaterThan(0)
    expect(flagsBody.payout_runs.length).toBeGreaterThan(0)

    const search = await app.request(`/admin/users?email=${encodeURIComponent(applicant.email)}`, {
      headers: { cookie: admin.cookie },
    })
    expect(search.status).toBe(200)
    const searchBody = (await search.json()) as {
      users: Array<{ email: string; plan: string; credits: number; guardian_links: unknown[] }>
    }
    expect(searchBody.users[0]?.email).toBe(applicant.email)
    expect(searchBody.users[0]?.plan).toBe("free")
    expect(searchBody.users[0]?.credits).toBe(0)
  })
})
