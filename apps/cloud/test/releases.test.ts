import { describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"

describe("GET /releases/latest", () => {
  it("returns the latest GitHub release and caches it", async () => {
    let calls = 0
    let now = Date.parse("2026-12-03T10:00:00Z")
    const app = createApp({
      nodeEnv: "test",
      releaseNow: () => now,
      releaseCacheTtlMs: 60_000,
      releaseFetch: async () => {
        calls += 1
        return Response.json({
          tag_name: "v1.2.3",
          html_url: "https://github.com/Joseph-Brendan/pendix/releases/tag/v1.2.3",
          published_at: "2026-12-02T10:00:00Z",
          prerelease: false,
        })
      },
    })

    const first = await app.request("/releases/latest")
    expect(first.status).toBe(200)
    expect(first.headers.get("cache-control")).toContain("max-age=")
    expect(await first.json()).toEqual({
      version: "1.2.3",
      tag: "v1.2.3",
      url: "https://github.com/Joseph-Brendan/pendix/releases/tag/v1.2.3",
      published_at: "2026-12-02T10:00:00Z",
    })
    await app.request("/releases/latest")
    expect(calls).toBe(1)

    now += 61_000
    await app.request("/releases/latest")
    expect(calls).toBe(2)
  })

  it("returns a clear 503 when GitHub is unavailable", async () => {
    const app = createApp({
      nodeEnv: "test",
      releaseFetch: async () => new Response("not found", { status: 404 }),
    })

    const response = await app.request("/releases/latest")
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: { code: "RELEASE_FEED_UNAVAILABLE" },
    })
  })
})
