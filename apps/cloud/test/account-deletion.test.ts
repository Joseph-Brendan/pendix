import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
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

describe("AUDIT account deletion", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let flutterwave: ReturnType<typeof createFakeFlutterwaveClient>
  let app: ReturnType<typeof createApp>

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    flutterwave = createFakeFlutterwaveClient()
    app = createApp({
      version: "audit",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      db: testDb.db,
      mailer,
      authSecret: AUTH_SECRET,
      flutterwave,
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

  it("AUDIT-16: deleting an account cancels its Flutterwave subscription and keeps an audit row", async () => {
    const email = `delete-${randomUUID()}@example.com`
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "Password123!",
        display_name: "Delete Learner",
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

    const [subscription] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: user.id,
        plan: "solo",
        period: "monthly",
        status: "active",
        flutterwave_subscription_id: "flw_sub_delete_audit",
        current_period_start: new Date("2026-11-01T00:00:00.000Z"),
        current_period_end: new Date("2026-12-01T00:00:00.000Z"),
      })
      .returning()

    const deleted = await app.request("/me", {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    })
    expect(deleted.status).toBe(200)
    expect(
      flutterwave.cancelledSubscriptionIds,
      "an active recurring charge must be cancelled before deleting the account",
    ).toContain("flw_sub_delete_audit")

    const [audit] = await testDb.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.target_id, user.id))
    expect(audit?.action).toBe("account.delete")
    expect(audit?.target_id).toBe(user.id)
    expect(audit?.actor_user_id, "the audit row survives the user deletion").toBeNull()
    expect((audit?.before as { subscription_ids?: string[] }).subscription_ids).toContain(subscription!.id)
  })

  it("AUDIT-17: complete-signup cannot reopen a closed account", async () => {
    const email = `closed-${randomUUID()}@example.com`
    const [user] = await testDb.db
      .insert(schema.users)
      .values({
        email,
        display_name: "Closed Learner",
        dob: "1995-01-01",
        account_kind: "adult",
        status: "closed",
        email_verified: true,
      })
      .returning()
    const token = `closed-session-${randomUUID()}`
    await testDb.db.insert(schema.authSessions).values({
      user_id: user!.id,
      token,
      expires_at: new Date("2026-12-01T00:00:00.000Z"),
    })

    const response = await app.request("/auth/complete-signup", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        display_name: "Closed Learner",
        dob: "1995-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(response.status, "closed accounts must stay closed").toBe(409)
    const [row] = await testDb.db.select().from(schema.users).where(eq(schema.users.id, user!.id))
    expect(row?.status).toBe("closed")
  })
})
