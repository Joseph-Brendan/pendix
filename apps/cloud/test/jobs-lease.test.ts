import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FakeModel } from "@pendix/grader"
import { createApp } from "../src/app.js"
import { insertCreditEntry } from "../src/credits.js"
import { schema } from "../src/db/schema.js"
import { GRADE_SESSION_JOB_KIND, processNextGradeJob } from "../src/jobs/grade-worker.js"
import { claimNextJob, renewJobLease } from "../src/jobs/queue.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const NOW = new Date("2026-11-26T12:00:00.000Z").getTime()

function extractCookie(response: Response): string {
  const header = response.headers.get("set-cookie") ?? ""
  return header
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ")
}

function extractVerifyUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i.exec(text)
  if (!match) throw new Error(`No verify URL found in email: ${text}`)
  return match[0]
}

describe("AUDIT job leases", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let app: ReturnType<typeof createApp>

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    app = createApp({
      version: "audit",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      db: testDb.db,
      mailer,
      authSecret: AUTH_SECRET,
      webUrl: "https://app.pendix.dev",
      now: () => NOW,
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

  it("AUDIT-10: a job claimed by a worker that dies is picked up by another worker", async () => {
    const email = `lease-${Math.random().toString(36).slice(2)}@example.com`
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "Password123!",
        display_name: "Lease Learner",
        dob: "1995-05-10",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const verification = mailer.sent.find((item) => item.to === email)
    const verifyUrl = new URL(extractVerifyUrl(verification!.text))
    await app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    const login = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "Password123!" }),
    })
    const cookie = extractCookie(login)
    await app.request("/consents/grading", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ granted: true, version: "2026-01" }),
    })
    await insertCreditEntry(testDb.db, {
      userId: user.id,
      amount: 1,
      reason: "purchase",
      referenceId: "audit-lease-pack",
    })

    const upload = await app.request("/sessions", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        source: "terminal",
        local_session_id: "audit-lease-session",
        project_title: "lease-app",
        model: "gemini-2.5-pro",
        records: [
          {
            type: "start",
            session_id: "audit-lease-session",
            time: "2026-11-26T10:00:00.000Z",
            project_name: "lease-app",
            provider: "google",
            model: "gemini-2.5-pro",
            teach_mode: false,
          },
          {
            type: "prompt",
            session_id: "audit-lease-session",
            time: "2026-11-26T10:00:01.000Z",
            text: "Add validation to src/lease.ts and run the tests.",
            files: ["src/lease.ts"],
          },
        ],
      }),
    })
    expect(upload.status).toBe(201)

    const claimed = await claimNextJob(testDb.db, GRADE_SESSION_JOB_KIND, new Date("2026-11-26T12:01:00.000Z"))
    expect(claimed?.status).toBe("running")
    expect(claimed?.lease_owner).toBeTruthy()
    expect(claimed?.locked_until?.getTime()).toBeGreaterThan(new Date("2026-11-26T12:01:00.000Z").getTime())

    // The worker dies here. Ten minutes later another worker polls the queue.
    const recovered = await processNextGradeJob({
      db: testDb.db,
      mailer,
      webUrl: "https://app.pendix.dev",
      now: () => new Date("2026-11-26T12:11:00.000Z").getTime(),
      modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
    })

    expect(recovered, "a dead worker's job must not stay running forever").not.toBeNull()
    expect(recovered?.status).toBe("completed")
    if (recovered?.status !== "completed") throw new Error("expected completed")

    const [session] = await testDb.db.select().from(schema.sessions).where(eq(schema.sessions.id, recovered.sessionId))
    expect(session?.status).toBe("graded")

    const charges = await testDb.db
      .select()
      .from(schema.creditLedger)
      .where(eq(schema.creditLedger.user_id, user.id))
    expect(charges.filter((row) => row.reason === "session_grade"), "the credit is charged exactly once").toHaveLength(1)

    const [job] = await testDb.db.select().from(schema.jobs).where(eq(schema.jobs.id, claimed!.id))
    expect(job?.status).toBe("completed")
    expect(job?.locked_until).toBeNull()
    expect(job?.attempts).toBe(2)
  })

  it("AUDIT-10: only the current lease owner can renew a running lease", async () => {
    const [job] = await testDb.db
      .insert(schema.jobs)
      .values({ kind: "audit_lease", payload: {}, run_at: new Date(NOW), created_at: new Date(NOW), updated_at: new Date(NOW) })
      .returning()
    const claimed = await claimNextJob(testDb.db, "audit_lease", new Date(NOW))
    expect(claimed?.lease_owner).toBeTruthy()

    expect(await renewJobLease(testDb.db, claimed!.id, "wrong-owner", new Date(NOW + 1000))).toBe(false)
    expect(await renewJobLease(testDb.db, claimed!.id, claimed!.lease_owner!, new Date(NOW + 1000))).toBe(true)

    const [renewed] = await testDb.db.select().from(schema.jobs).where(eq(schema.jobs.id, job!.id))
    expect(renewed?.locked_until?.getTime()).toBeGreaterThan(NOW + 1000)
  })
})
