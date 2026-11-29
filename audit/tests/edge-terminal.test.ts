import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  isMeCacheUsableOffline,
  ME_CACHE_OFFLINE_MAX_MS,
  createAuthStorage,
  type CachedMe,
  type KeychainBackend,
} from "../../packages/cli/src/pendix-auth/storage.js"
import { resolvePendixApiUrl } from "../../packages/shared/src/urls.js"

const noKeychain: KeychainBackend = {
  available: () => false,
  get: () => undefined,
  set: () => false,
  delete: () => false,
}

const cached: CachedMe = {
  id: "11111111-1111-4111-8111-111111111111",
  display_name: "Cache Learner",
  account_kind: "adult",
  status: "active",
  plan: "free",
  entitlements: {
    agent: true,
    modelList: true,
    ownKeys: true,
    freeModels: true,
    teachMode: true,
    grading: false,
    notes: false,
    assessments: false,
    humanMentor: false,
    fairUseGradedSessionsPerMonth: 0,
  },
  teach_lock: "none",
  credits: 0,
  cached_at: 0,
}

describe("AUDIT terminal auth edge cases", () => {
  it("AUDIT-23: a /me cache exactly 7 days old is still usable offline", () => {
    expect(isMeCacheUsableOffline(cached, ME_CACHE_OFFLINE_MAX_MS)).toBe(true)
  })

  it("AUDIT-24: a token file readable by other users is never trusted", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "audit-auth-perms-"))
    try {
      const storage = createAuthStorage({ configDir: dir, keychain: noKeychain, platform: "darwin" })
      writeFileSync(
        storage.tokenFilePath,
        JSON.stringify({
          device_token: "pdx_dev_audit_world_readable_token",
          device_id: "11111111-1111-4111-8111-111111111111",
        }),
        "utf8",
      )
      chmodSync(storage.tokenFilePath, 0o644)
      expect(statSync(storage.tokenFilePath).mode & 0o777).toBe(0o644)
      expect(storage.loadToken(), "a world-readable token file must not be used").toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("AUDIT-25: a remote PENDIX_API_URL must use https", () => {
    expect(() => resolvePendixApiUrl({ PENDIX_API_URL: "http://api.example.com" })).toThrow()
  })
})
