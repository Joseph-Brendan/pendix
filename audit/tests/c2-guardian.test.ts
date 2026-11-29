import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { schema } from "../../apps/cloud/src/db/schema.js"
import {
  createAuditCloud,
  extractApprovalToken,
  extractCookie,
  extractVerifyUrl,
  signIn,
  uniqueEmail,
  type AuditCloud,
} from "./helpers/cloud.js"

describe("C2: guardian edge cases", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => new Date("2026-11-26T10:00:00.000Z").getTime() })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  async function teenSignup(suffix: string, guardianEmail: string) {
    const email = uniqueEmail(`c2-teen-${suffix}`)
    const response = await cloud.app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "Password123!",
        display_name: `Teen ${suffix}`,
        dob: "2010-01-01",
        guardian_email: guardianEmail,
        tz: "UTC",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as { user: { id: string } }
    const message = cloud.mailer.sent.find(
      (emailMessage) => emailMessage.to === guardianEmail && emailMessage.text.includes("/guardian/approval/"),
    )
    expect(message).toBeDefined()
    return { email, userId: body.user.id, token: extractApprovalToken(message!.text) }
  }

  it("an approval link works once and cannot be replayed", async () => {
    const teen = await teenSignup("once", uniqueEmail("c2-guardian-once"))
    const first = await cloud.app.request(`/guardian/approval/${teen.token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", consent_version: "2026-01" }),
    })
    expect(first.status).toBe(200)
    const second = await cloud.app.request(`/guardian/approval/${teen.token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", consent_version: "2026-01" }),
    })
    expect(second.status).toBe(410)
  })

  it("an approval link stops working after the teen account is deleted", async () => {
    const teen = await teenSignup("deleted", uniqueEmail("c2-guardian-deleted"))
    await cloud.db.delete(schema.users).where(eq(schema.users.id, teen.userId))
    const response = await cloud.app.request(`/guardian/approval/${teen.token}`)
    expect(response.status).toBe(410)
  })

  it("a teen cannot approve another teen's account", async () => {
    const guardianEmail = uniqueEmail("c2-guardian-teen")
    const first = await teenSignup("guardian-a", guardianEmail)
    const second = await teenSignup("guardian-b", uniqueEmail("c2-guardian-other"))
    const verifyMessage = cloud.mailer.sent.find((message) => message.to === first.email)
    const verifyUrl = new URL(extractVerifyUrl(verifyMessage!.text))
    await cloud.app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    const cookie = await signIn(cloud, first.email)
    const response = await cloud.app.request(`/guardian/approval/${second.token}`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", consent_version: "2026-01" }),
    })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("INVALID_GUARDIAN")
  })

  it("a declined teen can sign up again with the same email", async () => {
    const guardianEmail = uniqueEmail("c2-guardian-reapply")
    const first = await teenSignup("reapply", guardianEmail)
    const declined = await cloud.app.request(`/guardian/approval/${first.token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "decline" }),
    })
    expect(declined.status).toBe(200)
    const second = await teenSignup("reapply", guardianEmail)
    expect(second.userId).not.toBe(first.userId)
  })
})
