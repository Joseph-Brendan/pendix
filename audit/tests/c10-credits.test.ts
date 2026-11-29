import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { getCreditBalance, insertCreditEntry } from "../../apps/cloud/src/credits.js"
import {
  createActiveAdult,
  createAuditCloud,
  grantGradingConsent,
  sessionUploadBody,
  type AuditCloud,
} from "./helpers/cloud.js"

describe("C10: credit concurrency", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => new Date("2026-11-26T12:00:00.000Z").getTime() })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("20 concurrent uploads with balance 3 produce 3 sessions and balance 0, never negative", async () => {
    const user = await createActiveAdult(cloud)
    await grantGradingConsent(cloud, user.cookie)
    await insertCreditEntry(cloud.db, { userId: user.userId, amount: 3, reason: "purchase", referenceId: "c10-pack" })

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        cloud.app.request("/sessions", {
          method: "POST",
          headers: { cookie: user.cookie, "content-type": "application/json" },
          body: sessionUploadBody({ sessionId: `c10-${index}` }),
        }),
      ),
    )
    const created = responses.filter((response) => response.status === 201).length
    const rejected = responses.filter((response) => response.status === 403).length
    expect(created).toBe(3)
    expect(rejected).toBe(17)
    expect(await getCreditBalance(cloud.db, user.userId)).toBe(0)
  })
})
