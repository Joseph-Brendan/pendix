import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { schema } from "../../apps/cloud/src/db/schema.js"
import { accountKindFor } from "../../packages/shared/src/age.js"
import {
  createAuditCloud,
  extractApprovalToken,
  extractCookie,
  extractVerifyUrl,
  uniqueEmail,
  type AuditCloud,
} from "./helpers/cloud.js"

describe("AUDIT age and teen boundaries", () => {
  let cloud: AuditCloud
  let nowMs = new Date("2025-06-15T00:30:00.000Z").getTime()

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => nowMs })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  async function signupTeen(input: {
    readonly dob: string
    readonly tz: string
    readonly guardianEmail: string
  }) {
    const email = uniqueEmail("audit-teen-age")
    const response = await cloud.app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "Password123!",
        display_name: "Age Boundary Teen",
        dob: input.dob,
        guardian_email: input.guardianEmail,
        tz: input.tz,
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    return { email, response }
  }

  it("AUDIT-1: age follows the learner's local date, not the server UTC date", async () => {
    // At 00:30 UTC on 15 June 2025 it is already 01:30 on the 15th in Lagos.
    // A learner born 15 June 2010 is 15 there and must be accepted as a teen.
    const lagosGuardian = uniqueEmail("audit-guardian-lagos")
    const lagos = await signupTeen({
      dob: "2010-06-15",
      tz: "Africa/Lagos",
      guardianEmail: lagosGuardian,
    })
    expect(lagos.response.status, "Lagos learner on their 15th birthday must not be blocked").toBe(201)
    if (lagos.response.status === 201) {
      const body = (await lagos.response.json()) as { user: { account_kind: string } }
      expect(body.user.account_kind).toBe("teen")
    }

    // At 00:30 UTC it is 17:30 on 14 June in Los Angeles. A learner born
    // 15 June 2010 is still 14 there and must be blocked, with nothing stored.
    const laGuardian = uniqueEmail("audit-guardian-la")
    const la = await signupTeen({
      dob: "2010-06-15",
      tz: "America/Los_Angeles",
      guardianEmail: laGuardian,
    })
    expect(la.response.status, "14-year-old in Los Angeles must be blocked").toBe(403)
    const stored = await cloud.db.select().from(schema.users).where(eq(schema.users.email, la.email))
    expect(stored, "blocked under-15 must leave no user row").toHaveLength(0)
  })

  it("C1: today, future, 1900, invalid and missing dates are handled without storing a blocked account", async () => {
    nowMs = new Date("2026-11-29T12:00:00.000Z").getTime()
    expect(accountKindFor("2026-11-29", new Date(nowMs))).toBe("blocked")
    expect(accountKindFor("2027-01-01", new Date(nowMs))).toBe("blocked")
    expect(accountKindFor("1900-01-01", new Date(nowMs))).toBe("adult")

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
      const response = await cloud.app.request("/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      expect(response.status, `DOB ${String(dob)} must be rejected`).toBe(400)
      expect(await cloud.db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0)
    }
  })

  it("AUDIT-2: a verified teen cannot raise their own date of birth to become an adult", async () => {
    nowMs = new Date("2026-11-25T10:00:00.000Z").getTime()
    const teenEmail = uniqueEmail("audit-teen-escalate")
    const guardianEmail = uniqueEmail("audit-teen-escalate-guardian")
    const signup = await cloud.app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: teenEmail,
        password: "Password123!",
        display_name: "Escalating Teen",
        dob: "2010-01-01",
        guardian_email: guardianEmail,
        tz: "UTC",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const teen = (await signup.json()) as { user: { id: string } }

    const guardianMessage = cloud.mailer.sent.find((message) => message.to === guardianEmail)
    expect(guardianMessage).toBeDefined()
    const approvalToken = extractApprovalToken(guardianMessage!.text)
    const approval = await cloud.app.request(`/guardian/approval/${approvalToken}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", consent_version: "2026-01" }),
    })
    expect(approval.status).toBe(200)

    const verification = cloud.mailer.sent.find((message) => message.to === teenEmail)
    expect(verification).toBeDefined()
    const verifyUrl = new URL(extractVerifyUrl(verification!.text))
    await cloud.app.request(`${verifyUrl.pathname}${verifyUrl.search}`)

    const login = await cloud.app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: teenEmail, password: "Password123!" }),
    })
    expect(login.status).toBe(200)
    const cookie = extractCookie(login)

    const escalation = await cloud.app.request("/auth/complete-signup", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        display_name: "Escalating Teen",
        dob: "1990-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })

    expect(escalation.status, "complete-signup must not be available after onboarding").toBeGreaterThanOrEqual(400)
    const [row] = await cloud.db.select().from(schema.users).where(eq(schema.users.id, teen.user.id))
    expect(row?.account_kind, "teen account kind must not change").toBe("teen")
  })
})
