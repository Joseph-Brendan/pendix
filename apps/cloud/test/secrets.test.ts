import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createLogger } from "../src/logger.js"
import { loadEnv } from "../src/env.js"
import {
  MIN_SECRET_LENGTH,
  REQUIRED_PRODUCTION_SECRETS,
  checkProductionSecret,
  checkProductionSecrets,
  resolveAuthSecret,
} from "../src/secrets.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const NO_ENV_FILE = "/private/var/folders/opencode/pendix-no-such-env-file"

const VALID_PRODUCTION_ENV: Record<string, string> = {
  NODE_ENV: "production",
  AUTH_SECRET: "a".repeat(40),
  RESEND_API_KEY: "b".repeat(40),
  FLW_SECRET_KEY: "c".repeat(40),
  FLW_WEBHOOK_HASH: "d".repeat(40),
  PAYOUT_ENCRYPTION_KEY: "e".repeat(40),
  GOOGLE_GENERATIVE_AI_API_KEY: "f".repeat(40),
  DEEPSEEK_API_KEY: "g".repeat(40),
}

function productionEnvWithout(name: string): Record<string, string> {
  const env = { ...VALID_PRODUCTION_ENV }
  delete env[name]
  return env
}

describe("AUDIT production secrets", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  it("AUDIT-3: production refuses to start without AUTH_SECRET", () => {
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
      ).toThrow(/AUTH_SECRET/)
    } finally {
      if (previous === undefined) delete process.env.AUTH_SECRET
      else process.env.AUTH_SECRET = previous
    }
  })

  it("AUDIT-3: production rejects an empty, short or published example AUTH_SECRET", () => {
    const values = [
      "",
      "short-secret",
      "dev-only-insecure-fallback-secret-32",
      "replace-with-32-byte-random-hex",
      "test-auth-secret-32-bytes-long-0000",
    ]

    for (const authSecret of values) {
      expect(
        () =>
          createApp({
            version: "audit",
            nodeEnv: "production",
            logger: createLogger({ level: "silent" }),
            db: testDb.db,
            authSecret,
          }),
        `AUTH_SECRET value of length ${authSecret.length} must be rejected`,
      ).toThrow(/AUTH_SECRET/)
    }

    expect(() =>
      createApp({
        version: "audit",
        nodeEnv: "production",
        logger: createLogger({ level: "silent" }),
        db: testDb.db,
        authSecret: "z".repeat(MIN_SECRET_LENGTH),
      }),
    ).not.toThrow()
  })

  it("AUDIT-3: every required secret is checked for missing, empty, short and example values", () => {
    for (const name of REQUIRED_PRODUCTION_SECRETS) {
      expect(checkProductionSecret(name, undefined)).toEqual({ name, reason: "missing" })
      expect(checkProductionSecret(name, "")).toEqual({ name, reason: "empty" })
      expect(checkProductionSecret(name, "too-short")).toEqual({ name, reason: "too_short" })
      expect(checkProductionSecret(name, "dev-only-insecure-fallback-secret-32")).toEqual({
        name,
        reason: "known_example",
      })
      expect(checkProductionSecret(name, "k".repeat(40))).toBeUndefined()
    }
  })

  it("AUDIT-3: production loadEnv fails for each required secret and never prints a value", () => {
    expect(() => loadEnv(VALID_PRODUCTION_ENV, NO_ENV_FILE)).not.toThrow()

    for (const name of REQUIRED_PRODUCTION_SECRETS) {
      const missing = productionEnvWithout(name)
      expect(() => loadEnv(missing, NO_ENV_FILE), `missing ${name}`).toThrow(new RegExp(`${name} \\(missing\\)`))

      const short = { ...VALID_PRODUCTION_ENV, [name]: "elevenchars" }
      let message = ""
      try {
        loadEnv(short, NO_ENV_FILE)
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message, `short ${name}`).toContain(`${name} (too_short)`)
      expect(message, "the error must not echo a secret value").not.toContain("elevenchars")

      const example = { ...VALID_PRODUCTION_ENV, [name]: "dev-only-insecure-fallback-secret-32" }
      expect(() => loadEnv(example, NO_ENV_FILE), `example ${name}`).toThrow(
        new RegExp(`${name} \\(known_example\\)`),
      )
    }

    expect(checkProductionSecrets(VALID_PRODUCTION_ENV)).toEqual([])
  })

  it("AUDIT-3: tests may use a fallback secret but no other environment may", () => {
    expect(resolveAuthSecret({ provided: undefined, nodeEnv: "test" }).length).toBeGreaterThanOrEqual(
      MIN_SECRET_LENGTH,
    )
    expect(() => resolveAuthSecret({ provided: undefined, nodeEnv: "development" })).toThrow(/AUTH_SECRET/)
    expect(() => resolveAuthSecret({ provided: undefined, nodeEnv: "production" })).toThrow(/AUTH_SECRET/)
    expect(resolveAuthSecret({ provided: "d".repeat(40), nodeEnv: "development" })).toBe("d".repeat(40))
  })
})
