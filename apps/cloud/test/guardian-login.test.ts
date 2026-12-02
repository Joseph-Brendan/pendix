import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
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

function extractGuardianLoginToken(text: string): string {
  const match = /\/guardian\/login\?token=([A-Za-z0-9._-]+)/.exec(text)
  if (!match?.[1]) throw new Error(`No guardian login token found in email: ${text}`)
  return match[1]
}

describe("AUDIT guardian login link", () => {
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

  it("AUDIT-14: the emailed guardian login link signs the guardian in with a session cookie", async () => {
    const email = `guardian-login-${randomUUID()}@example.com`
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "Password123!",
        display_name: "Guardian Login",
        dob: "1990-05-10",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const message = mailer.sent.find((item) => item.to === email)
    const verifyUrl = new URL(extractVerifyUrl(message!.text))
    await app.request(`${verifyUrl.pathname}${verifyUrl.search}`)

    const link = await app.request("/guardian/login-link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    })
    expect(link.status).toBe(200)
    const loginEmail = mailer.sent.filter((item) => item.to === email).at(-1)
    expect(loginEmail).toBeDefined()
    const token = extractGuardianLoginToken(loginEmail!.text)

    const verify = await app.request(`/guardian/login-link/verify?token=${encodeURIComponent(token)}`)
    expect(verify.status).toBe(200)
    expect(((await verify.json()) as { redirect: string }).redirect).toBe("/guardian")
    const cookie = extractCookie(verify)
    expect(cookie, "the verify response sets the Better Auth session cookie").toContain("session_token")

    const me = await app.request("/me", { headers: { cookie } })
    expect(me.status).toBe(200)
    expect(((await me.json()) as { id: string }).id).toBe(user.id)
  })
})
