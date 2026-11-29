import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { createApp } from "../../apps/cloud/src/app.js"
import { createLogger } from "../../apps/cloud/src/logger.js"
import { createTestDatabase } from "../../apps/cloud/test/helpers/db.js"

const ROOT = path.resolve(import.meta.dirname, "../..")

function read(relativePath: string): string {
  return readFileSync(path.join(ROOT, relativePath), "utf8")
}

describe("AUDIT security and configuration", () => {
  it("AUDIT-3: production refuses to start without AUTH_SECRET instead of using a public fallback", async () => {
    const testDb = await createTestDatabase()
    const previous = process.env.AUTH_SECRET
    delete process.env.AUTH_SECRET
    try {
      expect(() =>
        createApp({
          version: "audit",
          nodeEnv: "production",
          logger: createLogger({ level: "silent" }),
          db: testDb.db,
        }),
      ).toThrow()
    } finally {
      if (previous === undefined) delete process.env.AUTH_SECRET
      else process.env.AUTH_SECRET = previous
      await testDb.close()
    }
  })

  it("AUDIT-21: the IP rate limit cannot be bypassed by changing X-Forwarded-For", async () => {
    let now = 1_700_000_000_000
    const app = createApp({
      version: "audit",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      rateLimit: {
        ipMax: 2,
        ipWindowMs: 60_000,
        userMax: 100,
        userWindowMs: 60_000,
        now: () => now,
      },
    })

    expect((await app.request("/health", { headers: { "x-forwarded-for": "198.51.100.10" } })).status).toBe(200)
    expect((await app.request("/health", { headers: { "x-forwarded-for": "198.51.100.10" } })).status).toBe(200)
    const third = await app.request("/health", { headers: { "x-forwarded-for": "198.51.100.11" } })
    expect(third.status, "same caller must stay in one bucket when it changes X-Forwarded-For").toBe(429)
  })

  it("AUDIT-29: production CORS does not trust localhost origins", async () => {
    const app = createApp({
      version: "audit",
      nodeEnv: "production",
      webUrl: "https://app.pendix.dev",
      logger: createLogger({ level: "silent" }),
    })
    const response = await app.request("/health", {
      headers: { origin: "http://localhost:5173" },
    })
    expect(response.headers.get("access-control-allow-origin")).not.toBe("http://localhost:5173")
  })

  it("AUDIT-22: sign-in redirect is same-origin only and rejects protocol-relative URLs", () => {
    const source = read("apps/web/src/pages/SignInPage.tsx")
    expect(source).toContain('search.redirect.startsWith("/")')
    expect(source).toContain('!search.redirect.startsWith("//")')
  })

  it("AUDIT-14: the emailed guardian login link has a page in the web app", () => {
    const router = read("apps/web/src/router.tsx")
    expect(router).toContain("/guardian/login")
  })

  it("AUDIT-15: learner pages cover the S18 learner list", () => {
    const router = read("apps/web/src/router.tsx")
    for (const route of ["/skill-record", "/messages", "/mentor"]) {
      expect(router, `missing learner page ${route}`).toContain(route)
    }
  })

  it("AUDIT-30: translated READMEs, the VS Code README and shipped package defaults do not send users to OpenCode", () => {
    expect(read("README.de.md")).not.toMatch(/opencode\.ai|OpenCode/i)
    expect(read("sdks/vscode/README.md")).not.toMatch(/opencode\.ai|OpenCode/i)
    expect(read("packages/ui/vite.config.ts")).not.toContain("models.opencode.ai")
  })

  it("AUDIT-32: learner screens and consent versions use @pendix/shared instead of hard-coded values", () => {
    const home = read("apps/web/src/pages/HomePage.tsx")
    const billing = read("apps/web/src/pages/BillingPage.tsx")
    expect(home).not.toContain("?? 100")
    expect(billing).not.toContain("100 graded sessions")
    const sharedPlans = read("packages/shared/src/plans.ts")
    expect(sharedPlans).toMatch(/TERMS_VERSION|PRIVACY_VERSION|CONSENT_VERSION/)
  })

  it("AUDIT-27: .gitignore covers every .env variant, not just .env and .env.local", () => {
    const ignore = read(".gitignore")
    expect(ignore).toMatch(/^\.env\.\*$/m)
  })

  it("AUDIT-37: Pendix does not reuse OpenCode's default background service port", () => {
    const source = read("packages/cli/src/services/service-config.ts")
    expect(source).not.toMatch(/0xc0de|49374/i)
  })

  it("AUDIT-33: package metadata points at the Pendix fork, not upstream OpenCode", () => {
    const root = JSON.parse(read("package.json")) as { repository?: { url?: string } }
    expect(root.repository?.url ?? "").not.toContain("anomalyco/opencode")
  })
})
