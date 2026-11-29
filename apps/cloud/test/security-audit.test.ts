import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createLogger } from "../src/logger.js"
import { checkBranding } from "../../../scripts/check-branding.js"

const ROOT = path.resolve(import.meta.dirname, "../../..")

function read(relativePath: string): string {
  return readFileSync(path.join(ROOT, relativePath), "utf8")
}

describe("AUDIT security configuration", () => {
  it("AUDIT-21: a caller cannot pick a new rate-limit bucket with X-Forwarded-For", async () => {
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

  it("AUDIT-21: a trusted proxy uses only the last forwarding hop", async () => {
    let now = 1_700_000_000_000
    const app = createApp({
      version: "audit",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      trustProxy: true,
      rateLimit: {
        ipMax: 2,
        ipWindowMs: 60_000,
        userMax: 100,
        userWindowMs: 60_000,
        now: () => now,
      },
    })

    expect(
      (await app.request("/health", { headers: { "x-forwarded-for": "198.51.100.10, 203.0.113.7" } })).status,
    ).toBe(200)
    expect(
      (await app.request("/health", { headers: { "x-forwarded-for": "198.51.100.99, 203.0.113.7" } })).status,
    ).toBe(200)
    expect(
      (await app.request("/health", { headers: { "x-forwarded-for": "198.51.100.50, 203.0.113.7" } })).status,
    ).toBe(429)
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

  it("AUDIT-22: sign-in accepts only a same-origin redirect", () => {
    const source = read("apps/web/src/pages/SignInPage.tsx")
    expect(source).toContain('requested.startsWith("/")')
    expect(source).toContain('!requested.startsWith("//")')
    expect(source).toContain('!requested.includes("\\\\")')
  })

  it("AUDIT-30: no translated upstream README or shipped default sends users to OpenCode", () => {
    const translated = readdirSync(ROOT).filter((name) => /^README\..+\.md$/.test(name))
    expect(translated, "translated OpenCode READMEs were removed").toEqual([])
    expect(read("sdks/vscode/README.md")).not.toMatch(/opencode\.ai|OpenCode/i)
    expect(read("packages/ui/vite.config.ts")).not.toContain("models.opencode.ai")
    expect(read("packages/ui/vite.config.ts")).toContain("models.dev")
  })

  it("B5: the branding scan covers shipped code, web, emails and extension docs", () => {
    expect(checkBranding()).toEqual([])
  })

  it("AUDIT-32: learner screens and consent versions use @pendix/shared", () => {
    const home = read("apps/web/src/pages/HomePage.tsx")
    const billing = read("apps/web/src/pages/BillingPage.tsx")
    expect(home).not.toContain("?? 100")
    expect(billing).not.toContain("100 graded sessions")
    const sharedPlans = read("packages/shared/src/plans.ts")
    expect(sharedPlans).toMatch(/TERMS_VERSION|PRIVACY_VERSION|CONSENT_VERSION/)
    expect(read("apps/cloud/src/routes/auth.ts")).toContain("TERMS_VERSION")
    expect(read("apps/cloud/src/routes/sessions.ts")).toContain("CONSENT_VERSION")
  })

  it("AUDIT-27: .gitignore covers every .env variant", () => {
    const ignore = read(".gitignore")
    expect(ignore).toMatch(/^\.env\.\*$/m)
    expect(ignore).toMatch(/^!\.env\.example$/m)
  })

  it("AUDIT-37: Pendix uses its own service port and log name, not OpenCode's", () => {
    const source = read("packages/cli/src/services/service-config.ts")
    expect(source).not.toMatch(/0xc0de|49374/i)
    expect(read("packages/util/src/observability/logging.ts")).toContain("pendix.log")
  })

  it("AUDIT-33: package metadata points at the Pendix fork", () => {
    const root = JSON.parse(read("package.json")) as { repository?: { url?: string } }
    const cli = JSON.parse(read("packages/cli/package.json")) as {
      repository?: { url?: string }
      scripts?: Record<string, string>
    }
    expect(root.repository?.url ?? "").not.toContain("anomalyco/opencode")
    expect(cli.repository?.url ?? "").not.toContain("anomalyco/opencode")
    expect(cli.scripts?.["pack:docker"]).toContain("bin/pendix")
    expect(cli.scripts?.["pack:docker"]).toContain("pendix-image.tar")
  })
})
