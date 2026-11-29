import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { schema } from "../../apps/cloud/src/db/schema.js"
import {
  createActiveAdult,
  createAuditCloud,
  seedSubscription,
  uniqueEmail,
  type AuditCloud,
} from "./helpers/cloud.js"

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-11-01T10:00:00.000Z").getTime()

describe("AUDIT billing edge cases", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => NOW })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("AUDIT-16: deleting an account cancels its Flutterwave subscription", async () => {
    const user = await createActiveAdult(cloud)
    await seedSubscription(cloud, user.userId, {
      plan: "solo",
      flutterwaveSubscriptionId: "flw_sub_delete_audit",
    })

    const deleted = await cloud.app.request("/me", {
      method: "DELETE",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    })
    expect(deleted.status).toBe(200)
    expect(
      cloud.flutterwave.cancelledSubscriptionIds,
      "an active recurring charge must be cancelled before deleting the account",
    ).toContain("flw_sub_delete_audit")
  })

  it("AUDIT-17: complete-signup cannot reopen a closed account", async () => {
    const email = uniqueEmail("audit-closed")
    const [user] = await cloud.db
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
    const sessionToken = `audit_session_${randomUUID()}`
    await cloud.db.insert(schema.authSessions).values({
      user_id: user!.id,
      token: sessionToken,
      expires_at: new Date(NOW + DAY_MS),
    })

    const response = await cloud.app.request("/auth/complete-signup", {
      method: "POST",
      headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        display_name: "Closed Learner",
        dob: "1995-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(response.status, "closed accounts must stay closed").toBeGreaterThanOrEqual(400)
    const [row] = await cloud.db.select().from(schema.users).where(eq(schema.users.id, user!.id))
    expect(row?.status).toBe("closed")
  })
})
