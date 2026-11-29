import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FakeModel } from "@pendix/grader"
import { createApp } from "../src/app.js"
import { insertCreditEntry } from "../src/credits.js"
import { schema } from "../src/db/schema.js"
import { processNextGradeJob } from "../src/jobs/grade-worker.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"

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

function uploadBody(sessionId: string): string {
  return JSON.stringify({
    source: "terminal",
    local_session_id: sessionId,
    project_title: "worker-app",
    model: "gemini-2.5-pro",
    records: [
      {
        type: "start",
        session_id: sessionId,
        time: "2026-11-26T10:00:00.000Z",
        project_name: "worker-app",
        provider: "google",
        model: "gemini-2.5-pro",
        teach_mode: false,
      },
      {
        type: "prompt",
        session_id: sessionId,
        time: "2026-11-26T10:00:01.000Z",
        text: "Add validation to src/worker.ts and run the tests.",
        files: ["src/worker.ts"],
      },
      {
        type: "end",
        session_id: sessionId,
        time: "2026-11-26T10:00:02.000Z",
        reason: "quit",
      },
    ],
  })
}

describe("C11 worker edge cases", () => {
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
      now: () => new Date("2026-11-26T12:00:00.000Z").getTime(),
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

  async function createQueuedSession(label: string): Promise<{ userId: string; sessionId: string }> {
    const email = `${label}-${Math.random().toString(36).slice(2)}@example.com`
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "Password123!",
        display_name: "Worker Learner",
        dob: "1995-05-10",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const message = mailer.sent.find((item) => item.to === email)
    const verifyUrl = new URL(extractVerifyUrl(message!.text))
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
      referenceId: `${label}-pack`,
    })
    const sessionId = `${label}-session`
    const upload = await app.request("/sessions", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: uploadBody(sessionId),
    })
    expect(upload.status).toBe(201)
    const body = (await upload.json()) as { id: string }
    return { userId: user.id, sessionId: body.id }
  }

  it("C11: two workers on one queue claim each job once", async () => {
    const first = await createQueuedSession("worker-a")
    const second = await createQueuedSession("worker-b")

    const outcomes = await Promise.all([
      processNextGradeJob({
        db: testDb.db,
        mailer,
        webUrl: "https://app.pendix.dev",
        now: () => new Date("2026-11-26T12:01:00.000Z").getTime(),
        modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
      }),
      processNextGradeJob({
        db: testDb.db,
        mailer,
        webUrl: "https://app.pendix.dev",
        now: () => new Date("2026-11-26T12:01:00.000Z").getTime(),
        modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
      }),
    ])

    expect(outcomes.every((outcome) => outcome?.status === "completed")).toBe(true)
    const jobIds = outcomes.map((outcome) => outcome!.jobId)
    expect(new Set(jobIds).size, "two workers must not process the same job").toBe(2)

    for (const item of [first, second]) {
      const [session] = await testDb.db.select().from(schema.sessions).where(eq(schema.sessions.id, item.sessionId))
      expect(session?.status).toBe("graded")
      const charges = await testDb.db
        .select()
        .from(schema.creditLedger)
        .where(eq(schema.creditLedger.user_id, item.userId))
      expect(charges.filter((row) => row.reason === "session_grade")).toHaveLength(1)
    }
  })

  it("C11: a 500 from the email provider leaves the grades stored and the job complete", async () => {
    const queued = await createQueuedSession("worker-email")
    const failingMailer = createFakeMailer()
    failingMailer.send = async () => {
      throw new Error("email provider returned 500")
    }

    const outcome = await processNextGradeJob({
      db: testDb.db,
      mailer: failingMailer,
      webUrl: "https://app.pendix.dev",
      now: () => new Date("2026-11-26T12:02:00.000Z").getTime(),
      modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
    })

    expect(outcome?.status).toBe("completed")
    if (outcome?.status !== "completed") throw new Error("expected completed")
    expect(outcome.emailed).toBe(false)

    const [session] = await testDb.db.select().from(schema.sessions).where(eq(schema.sessions.id, queued.sessionId))
    expect(session?.status).toBe("graded")
    const grades = await testDb.db.select().from(schema.grades).where(eq(schema.grades.session_id, queued.sessionId))
    expect(grades.length).toBeGreaterThan(0)
    const [job] = await testDb.db.select().from(schema.jobs).where(eq(schema.jobs.id, outcome.jobId))
    expect(job?.status).toBe("completed")
  })
})
