import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { insertCreditEntry } from "../src/credits.js"
import { schema } from "../src/db/schema.js"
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
    project_title: "idempotent-app",
    model: "gemini-2.5-pro",
    records: [
      {
        type: "start",
        session_id: sessionId,
        time: "2026-11-26T10:00:00.000Z",
        project_name: "idempotent-app",
        provider: "google",
        model: "gemini-2.5-pro",
        teach_mode: false,
      },
      {
        type: "prompt",
        session_id: sessionId,
        time: "2026-11-26T10:00:01.000Z",
        text: "Add validation to src/app.ts and write a test.",
        files: ["src/app.ts"],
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

describe("AUDIT upload idempotency and size limit", () => {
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

  async function createUser(label: string): Promise<{ userId: string; cookie: string }> {
    const email = `${label}-${Math.random().toString(36).slice(2)}@example.com`
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "Password123!",
        display_name: "Upload Learner",
        dob: "1995-05-10",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const message = mailer.sent.find((item) => item.to === email)
    expect(message).toBeDefined()
    const url = new URL(extractVerifyUrl(message!.text))
    await app.request(`${url.pathname}${url.search}`)

    const login = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "Password123!" }),
    })
    expect(login.status).toBe(200)
    const cookie = extractCookie(login)

    const consent = await app.request("/consents/grading", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ granted: true, version: "2026-01" }),
    })
    expect(consent.status).toBe(201)

    return { userId: user.id, cookie }
  }

  it("AUDIT-4: five parallel retries create one session and charge one credit", async () => {
    const user = await createUser("parallel")
    await insertCreditEntry(testDb.db, {
      userId: user.userId,
      amount: 3,
      reason: "purchase",
      referenceId: "audit-parallel-pack",
    })

    const body = uploadBody("audit-parallel-session")
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.request("/sessions", {
          method: "POST",
          headers: { cookie: user.cookie, "content-type": "application/json" },
          body,
        }),
      ),
    )

    const statuses = responses.map((response) => response.status).sort()
    expect(statuses, "one insert and four idempotent replays").toEqual([200, 200, 200, 200, 201])
    const bodies = (await Promise.all(responses.map((response) => response.json()))) as Array<{ id: string }>
    expect(new Set(bodies.map((body) => body.id)).size, "every retry must return the same session").toBe(1)

    const sessions = await testDb.db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.user_id, user.userId))
    expect(sessions, "one local session must produce one cloud session").toHaveLength(1)
    expect(sessions[0]?.local_session_id).toBe("audit-parallel-session")

    const ledger = await testDb.db
      .select()
      .from(schema.creditLedger)
      .where(eq(schema.creditLedger.user_id, user.userId))
    expect(ledger, "one purchase row and one session charge row").toHaveLength(2)
    expect(ledger.filter((row) => row.reason === "session_grade")).toHaveLength(1)
    expect(ledger.filter((row) => row.reason === "session_grade")[0]?.delta).toBe(-1)
  })

  it("AUDIT-4: a retry still returns the existing session after the balance reaches zero", async () => {
    const user = await createUser("zero-balance")
    await insertCreditEntry(testDb.db, {
      userId: user.userId,
      amount: 1,
      reason: "purchase",
      referenceId: "audit-zero-pack",
    })

    const body = uploadBody("audit-zero-session")
    const first = await app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body,
    })
    expect(first.status).toBe(201)
    const firstBody = (await first.json()) as { id: string }

    const retry = await app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body,
    })
    expect(retry.status).toBe(200)
    expect(((await retry.json()) as { id: string }).id).toBe(firstBody.id)
  })

  it("C7: exactly 2 MB is accepted and 2 MB plus one byte is rejected", async () => {
    const user = await createUser("size")
    await insertCreditEntry(testDb.db, {
      userId: user.userId,
      amount: 3,
      reason: "purchase",
      referenceId: "audit-2mb-pack",
    })

    const parsed = JSON.parse(uploadBody("audit-2mb-session")) as {
      records: Array<{ type: string; text?: string }>
    }
    const prompt = parsed.records.find((record) => record.type === "prompt")!
    const baseText = JSON.stringify(parsed)
    const limit = 2 * 1024 * 1024
    const diff = limit - Buffer.byteLength(baseText, "utf8")
    expect(diff).toBeGreaterThan(0)
    prompt.text = `${prompt.text}${"a".repeat(diff)}`
    const exact = JSON.stringify(parsed)
    expect(Buffer.byteLength(exact, "utf8")).toBe(limit)

    const accepted = await app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: exact,
    })
    expect(accepted.status).toBe(201)

    prompt.text = `${prompt.text}b`
    const over = JSON.stringify(parsed)
    expect(Buffer.byteLength(over, "utf8")).toBe(limit + 1)
    const rejected = await app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: over,
    })
    expect(rejected.status).toBe(413)
  })
})
