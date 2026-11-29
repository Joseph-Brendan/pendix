import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createActiveAdult, createAuditCloud, type AuditCloud } from "./helpers/cloud.js"

describe("D7: authentication cookies", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({
      nodeEnv: "production",
      apiUrl: "https://api.pendix.dev",
      webUrl: "https://app.pendix.dev",
      now: () => new Date("2026-11-26T10:00:00.000Z").getTime(),
    })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("session cookies are HttpOnly, Secure and SameSite=Lax", async () => {
    const user = await createActiveAdult(cloud)
    const response = await cloud.app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: "Password123!" }),
    })
    expect(response.status).toBe(200)
    const cookie = response.headers.get("set-cookie") ?? ""
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/Secure/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
  })
})
