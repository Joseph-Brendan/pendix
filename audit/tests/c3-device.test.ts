import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createActiveAdult, createAuditCloud, type AuditCloud } from "./helpers/cloud.js"

describe("C3: device flow edge cases", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => new Date("2026-11-26T10:00:00.000Z").getTime() })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("100 parallel device starts all succeed with unique codes", async () => {
    const responses = await Promise.all(
      Array.from({ length: 100 }, () =>
        cloud.app.request("/device/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "parallel terminal" }),
        }),
      ),
    )
    expect(responses.every((response) => response.status === 200)).toBe(true)
    const bodies = (await Promise.all(responses.map((response) => response.json()))) as Array<{ user_code: string }>
    expect(new Set(bodies.map((body) => body.user_code)).size).toBe(100)
  })

  it("a device code cannot be approved twice or redeemed twice", async () => {
    const user = await createActiveAdult(cloud)
    const start = await cloud.app.request("/device/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "single use" }),
    })
    const started = (await start.json()) as { device_code: string; user_code: string }
    const firstApprove = await cloud.app.request("/device/approve", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: JSON.stringify({ user_code: started.user_code }),
    })
    expect(firstApprove.status).toBe(200)
    const secondApprove = await cloud.app.request("/device/approve", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: JSON.stringify({ user_code: started.user_code }),
    })
    expect(secondApprove.status).toBe(400)
    expect(((await secondApprove.json()) as { error: { code: string } }).error.code).toBe("DEVICE_CODE_ALREADY_PROCESSED")

    const firstToken = await cloud.app.request("/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: started.device_code }),
    })
    expect(firstToken.status).toBe(200)
    const secondToken = await cloud.app.request("/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: started.device_code }),
    })
    expect(secondToken.status).toBe(400)
  })

  it("a different signed-in user can approve the code, and the token belongs to that user", async () => {
    const starter = await createActiveAdult(cloud)
    const approver = await createActiveAdult(cloud)
    const start = await cloud.app.request("/device/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "shared screen" }),
    })
    const started = (await start.json()) as { device_code: string; user_code: string }
    const approve = await cloud.app.request("/device/approve", {
      method: "POST",
      headers: { cookie: approver.cookie, "content-type": "application/json" },
      body: JSON.stringify({ user_code: started.user_code }),
    })
    expect(approve.status).toBe(200)
    const token = await cloud.app.request("/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: started.device_code }),
    })
    const body = (await token.json()) as { device_token: string }
    const me = await cloud.app.request("/me", { headers: { authorization: `Bearer ${body.device_token}` } })
    const meBody = (await me.json()) as { id: string }
    expect(meBody.id).toBe(approver.userId)
    expect(meBody.id).not.toBe(starter.userId)
  })
})
