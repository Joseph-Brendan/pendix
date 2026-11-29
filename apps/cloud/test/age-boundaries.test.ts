import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { schema } from "../src/db/schema.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"

function uniqueEmail(prefix: string): string {
  return `${prefix}-${randomUUID()}@example.com`
}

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

function extractApprovalToken(text: string): string {
  const match = /approval\/([A-Za-z0-9._-]+)/.exec(text)
  if (!match?.[1]) throw new Error(`No approval token found in email: ${text}`)
  return match[1]
}

describe("AUDIT age boundaries and locked date of birth", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let app: ReturnType<typeof createApp>
  let nowMs = new Date("2025-06-15T00:30:00.000Z").getTime()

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
      apiUrl: "http://127.0.0.1:3001",
      webUrl: "http://127.0.0.1:5173",
      now: () => nowMs,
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

  async function signUp(input: {
    readonly email: string
    readonly dob: string
    readonly tz?: string
    readonly guardianEmail?: string
    readonly displayName?: string
  }): Promise<Response> {
    return app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: input.email,
        password: "Password123!",
        display_name: input.displayName ?? "Age Boundary Learner",
        dob: input.dob,
        guardian_email: input.guardianEmail,
        tz: input.tz ?? "UTC",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
  }

  async function verify(email: string): Promise<void> {
    const message = mailer.sent.find((item) => item.to === email)
    expect(message, `verification email for ${email}`).toBeDefined()
    const url = new URL(extractVerifyUrl(message!.text))
    const response = await app.request(`${url.pathname}${url.search}`)
    expect([200, 302]).toContain(response.status)
  }

  async function signIn(email: string): Promise<string> {
    const response = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "Password123!" }),
    })
    expect(response.status).toBe(200)
    return extractCookie(response)
  }

  async function signUpVerifiedAdult(): Promise<{ email: string; userId: string; cookie: string }> {
    const email = uniqueEmail("audit-adult")
    const response = await signUp({ email, dob: "1990-05-10" })
    expect(response.status).toBe(201)
    const body = (await response.json()) as { user: { id: string } }
    await verify(email)
    const cookie = await signIn(email)
    return { email, userId: body.user.id, cookie }
  }

  it("AUDIT-1: a learner does not turn 15 or 18 until the date has begun in Etc/GMT+12", async () => {
    nowMs = new Date("2025-06-15T00:30:00.000Z").getTime()

    // 00:30 UTC is still 14 June in Etc/GMT+12. The learner is 14 everywhere,
    // including in Lagos and Kiritimati where the local clock has already
    // reached the 15th. A real or faked browser time zone cannot move the line.
    for (const tz of ["Etc/GMT+12", "America/Los_Angeles", "Africa/Lagos", "Pacific/Kiritimati"]) {
      const email = uniqueEmail("audit-teen-lagos")
      const response = await signUp({
        email,
        dob: "2010-06-15",
        tz,
        guardianEmail: uniqueEmail("audit-guardian-lagos"),
      })
      expect(response.status, `learner in ${tz} must still be 14`).toBe(403)
      expect(await testDb.db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0)
    }

    // Still 14 until 12:00 UTC, the first instant of 15 June in Etc/GMT+12.
    nowMs = new Date("2025-06-15T11:59:59.999Z").getTime()
    const beforeMidnight = await signUp({
      email: uniqueEmail("audit-teen-before-midnight"),
      dob: "2010-06-15",
      guardianEmail: uniqueEmail("audit-guardian-before-midnight"),
    })
    expect(beforeMidnight.status).toBe(403)

    nowMs = new Date("2025-06-15T12:00:00.000Z").getTime()
    for (const tz of ["Etc/GMT+12", "America/Los_Angeles", "Africa/Lagos", "Pacific/Kiritimati"]) {
      const birthday = await signUp({
        email: uniqueEmail("audit-teen-birthday"),
        dob: "2010-06-15",
        tz,
        guardianEmail: uniqueEmail("audit-guardian-birthday"),
      })
      expect(birthday.status, `the 15th birthday starts at 12:00 UTC in ${tz}`).toBe(201)
      const birthdayBody = (await birthday.json()) as { user: { account_kind: string } }
      expect(birthdayBody.user.account_kind).toBe("teen")
    }

    // The 18th birthday follows the same rule.
    nowMs = new Date("2025-06-15T11:59:59.999Z").getTime()
    const almostAdult = await signUp({
      email: uniqueEmail("audit-almost-adult"),
      dob: "2007-06-15",
      guardianEmail: uniqueEmail("audit-guardian-almost-adult"),
    })
    expect(almostAdult.status).toBe(201)
    expect(((await almostAdult.json()) as { user: { account_kind: string } }).user.account_kind).toBe("teen")

    nowMs = new Date("2025-06-15T12:00:00.000Z").getTime()
    const adult = await signUp({ email: uniqueEmail("audit-adult-birthday"), dob: "2007-06-15" })
    expect(adult.status).toBe(201)
    expect(((await adult.json()) as { user: { account_kind: string } }).user.account_kind).toBe("adult")
  })

  it("C1: today, future, 1900, invalid and missing dates are handled without storing a blocked account", async () => {
    nowMs = new Date("2026-11-29T12:00:00.000Z").getTime()

    for (const dob of ["2026-11-29", "2027-01-01", "1900-01-01"]) {
      const email = uniqueEmail("c1-dob")
      const response = await signUp({ email, dob })
      if (dob === "1900-01-01") {
        expect(response.status).toBe(201)
      } else {
        expect(response.status, `DOB ${dob} must be blocked`).toBe(403)
        expect(await testDb.db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0)
      }
    }

    for (const dob of ["2026-02-30", "not-a-date", undefined]) {
      const email = uniqueEmail("c1-bad-dob")
      const body: Record<string, unknown> = {
        email,
        password: "Password123!",
        display_name: "Bad DOB",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }
      if (dob !== undefined) body.dob = dob
      const response = await app.request("/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      expect(response.status, `DOB ${String(dob)} must be rejected`).toBe(400)
      expect(await testDb.db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0)
    }
  })

  it("AUDIT-2: a verified teen cannot raise their own date of birth or account kind", async () => {
    nowMs = new Date("2026-11-25T10:00:00.000Z").getTime()
    const teenEmail = uniqueEmail("audit-teen-escalate")
    const guardianEmail = uniqueEmail("audit-teen-escalate-guardian")
    const signup = await signUp({
      email: teenEmail,
      dob: "2010-01-01",
      guardianEmail,
      displayName: "Escalating Teen",
    })
    expect(signup.status).toBe(201)
    const teen = (await signup.json()) as { user: { id: string } }

    const guardianMessage = mailer.sent.find((message) => message.to === guardianEmail)
    expect(guardianMessage).toBeDefined()
    const approvalToken = extractApprovalToken(guardianMessage!.text)
    const approval = await app.request(`/guardian/approval/${approvalToken}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", consent_version: "2026-01" }),
    })
    expect(approval.status).toBe(200)

    await verify(teenEmail)
    const cookie = await signIn(teenEmail)

    const escalation = await app.request("/auth/complete-signup", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        display_name: "Escalating Teen",
        dob: "1990-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(escalation.status, "complete-signup must not be available after onboarding").toBe(409)
    expect(((await escalation.json()) as { error: { code: string } }).error.code).toBe("SIGNUP_ALREADY_COMPLETED")

    for (const body of [
      { dob: "1990-01-01" },
      { account_kind: "adult" },
      { status: "active", dob: "1990-01-01" },
      { role: "admin" },
    ]) {
      const update = await app.request("/api/auth/update-user", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      expect(update.status, `update-user must reject ${Object.keys(body).join(", ")}`).toBe(400)
    }

    const [row] = await testDb.db.select().from(schema.users).where(eq(schema.users.id, teen.user.id))
    expect(row?.account_kind, "teen account kind must not change").toBe("teen")
    expect(row?.dob).toBe("2010-01-01")
    expect(row?.role).toBe("learner")

    // A learner cannot use the admin correction path.
    const forbidden = await app.request(`/admin/users/${teen.user.id}/dob`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ dob: "1990-01-01", reason: "support ticket" }),
    })
    expect(forbidden.status).toBe(403)

    // An admin correction is allowed and writes before and after to audit_log.
    const admin = await signUpVerifiedAdult()
    await testDb.db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, admin.userId))
    const adminCookie = await signIn(admin.email)

    const correction = await app.request(`/admin/users/${teen.user.id}/dob`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ dob: "1990-01-01", reason: "support ticket 42" }),
    })
    expect(correction.status).toBe(200)

    const [corrected] = await testDb.db.select().from(schema.users).where(eq(schema.users.id, teen.user.id))
    expect(corrected?.dob).toBe("1990-01-01")
    expect(corrected?.account_kind).toBe("adult")
    expect(corrected?.status).toBe("active")

    const [audit] = await testDb.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.target_id, teen.user.id))
    expect(audit?.action).toBe("user.dob_correction")
    expect(audit?.actor_user_id).toBe(admin.userId)
    expect(audit?.before).toMatchObject({ dob: "2010-01-01", account_kind: "teen" })
    expect(audit?.after).toMatchObject({
      dob: "1990-01-01",
      account_kind: "adult",
      reason: "support ticket 42",
    })

    const invalid = await app.request(`/admin/users/${teen.user.id}/dob`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ dob: "2026-02-30", reason: "typo" }),
    })
    expect(invalid.status).toBe(400)
  })

  it("AUDIT-2: complete-signup rejects an account_kind field and the route cannot be replayed", async () => {
    nowMs = new Date("2026-11-25T10:00:00.000Z").getTime()
    const [googleUser] = await testDb.db
      .insert(schema.users)
      .values({
        email: uniqueEmail("audit-google-pending"),
        display_name: "Google Pending",
        dob: "",
        account_kind: "pending",
        status: "pending_onboarding",
        email_verified: true,
      })
      .returning()

    const token = `audit-onboarding-${randomUUID()}`
    await testDb.db.insert(schema.authSessions).values({
      user_id: googleUser!.id,
      token,
      expires_at: new Date("2026-12-01T00:00:00.000Z"),
    })
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }

    const escalation = await app.request("/auth/complete-signup", {
      method: "POST",
      headers,
      body: JSON.stringify({
        display_name: "Google Pending",
        dob: "1990-01-01",
        account_kind: "adult",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(escalation.status).toBe(400)

    const first = await app.request("/auth/complete-signup", {
      method: "POST",
      headers,
      body: JSON.stringify({
        display_name: "Google Pending",
        dob: "1990-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(first.status).toBe(200)

    const replay = await app.request("/auth/complete-signup", {
      method: "POST",
      headers,
      body: JSON.stringify({
        display_name: "Google Pending",
        dob: "1980-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(replay.status).toBe(409)
    const [row] = await testDb.db.select().from(schema.users).where(eq(schema.users.id, googleUser!.id))
    expect(row?.dob).toBe("1990-01-01")
  })
})
