import { afterEach, describe, expect, test } from "bun:test"
import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { entitlementsFor } from "@pendix/shared/plans"
import { DEFAULT_PENDIX_API_URL, PENDIX_DOMAIN, resolvePendixApiUrl } from "@pendix/shared/urls"
import { ensureSignedIn, loginPendix, logoutPendix, whoamiPendix } from "../src/pendix-auth/client"
import { createAuthStorage, isMeCacheUsableOffline, ME_CACHE_OFFLINE_MAX_MS, type CachedMe, type KeychainBackend } from "../src/pendix-auth/storage"

interface FakeCloudState {
  approved: boolean
  meStatus: number
  deviceToken: string
  refreshToken: string
  deviceId: string
  userCode: string
  displayName: string
  plan: "free" | "solo" | "mentored"
  credits: number
  teachLock: "none" | "self" | "class"
  startCount: number
  tokenPollCount: number
  meCount: number
  revokedIds: string[]
}

function startFakeCloudApi(initial?: Partial<FakeCloudState>) {
  const state: FakeCloudState = {
    approved: false,
    meStatus: 200,
    deviceToken: "pdx_dev_test_token_123456",
    refreshToken: "pdx_ref_test_refresh_123456",
    deviceId: "11111111-1111-4111-8111-111111111111",
    userCode: "ABCD2345",
    displayName: "Ada Learner",
    plan: "solo",
    credits: 7,
    teachLock: "none",
    startCount: 0,
    tokenPollCount: 0,
    meCount: 0,
    revokedIds: [],
    ...initial,
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)

      if (request.method === "POST" && url.pathname === "/device/start") {
        state.startCount += 1
        return Response.json({
          device_code: "dev_code_secret_xyz",
          user_code: state.userCode,
          verification_url: `${url.origin}/device/verify?code=${state.userCode}`,
          interval: 1,
          expires_in: 600,
        })
      }

      if (request.method === "POST" && url.pathname === "/device/token") {
        state.tokenPollCount += 1
        if (!state.approved) {
          return Response.json(
            { error: "authorization_pending", error_description: "Waiting for approval." },
            { status: 400 },
          )
        }
        return Response.json({
          device_id: state.deviceId,
          device_name: "Test, terminal",
          token_type: "Bearer",
          access_token: state.deviceToken,
          device_token: state.deviceToken,
          refresh_token: state.refreshToken,
          expires_in: 7776000,
        })
      }

      if (request.method === "GET" && url.pathname === "/me") {
        state.meCount += 1
        const auth = request.headers.get("authorization")
        if (state.meStatus >= 500) {
          return Response.json({ error: { code: "SERVER_ERROR", message: "Server error" } }, { status: state.meStatus })
        }
        if (state.meStatus === 401 || auth !== `Bearer ${state.deviceToken}`) {
          return Response.json({ error: { code: "UNAUTHORIZED", message: "Sign in required" } }, { status: 401 })
        }
        return Response.json({
          id: "22222222-2222-4222-8222-222222222222",
          display_name: state.displayName,
          email: "ada@example.com",
          account_kind: "adult",
          status: "active",
          plan: state.plan,
          entitlements: entitlementsFor(state.plan),
          teach_lock: state.teachLock,
          credits: state.credits,
        })
      }

      if (request.method === "DELETE" && url.pathname.startsWith("/devices/")) {
        state.revokedIds.push(url.pathname.slice("/devices/".length))
        return Response.json({ ok: true, revoked: true })
      }

      return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 })
    },
  })

  return {
    state,
    url: server.url.toString().replace(/\/$/, ""),
    stop: () => server.stop(true),
  }
}

const noKeychain: KeychainBackend = {
  available: () => false,
  get: () => undefined,
  set: () => false,
  delete: () => false,
}

const tempDirs: string[] = []

async function makeTempConfigDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pendix-auth-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe("Pendix terminal sign-in gate and commands", () => {
  test("API URL defaults to https://api.pendix.dev and honors PENDIX_API_URL", () => {
    expect(PENDIX_DOMAIN).toBe("pendix.dev")
    expect(DEFAULT_PENDIX_API_URL).toBe("https://api.pendix.dev")
    expect(resolvePendixApiUrl({})).toBe("https://api.pendix.dev")
    expect(resolvePendixApiUrl({ PENDIX_API_URL: "http://127.0.0.1:3001/" })).toBe("http://127.0.0.1:3001")
  })

  test("first run shows sign-in with large code and opens browser; approval stores a 0600 token; second run skips sign-in", async () => {
    const configDir = await makeTempConfigDir()
    const api = startFakeCloudApi()
    const output: string[] = []
    const openedUrls: string[] = []
    let currentTime = new Date("2026-11-25T10:00:00Z").getTime()

    try {
      const storage = createAuthStorage({ configDir, keychain: noKeychain })

      // First run: no token -> shows sign-in screen, polls until approved, stores token and caches /me.
      const first = await ensureSignedIn({
        apiUrl: api.url,
        storage,
        env: { DISPLAY: ":0" },
        platform: "darwin",
        now: () => currentTime,
        write: (text) => output.push(text),
        openBrowser: async (url) => {
          openedUrls.push(url)
        },
        sleep: async () => {
          // Approve after first authorization_pending poll.
          api.state.approved = true
        },
      })

      expect(first.ok).toBe(true)
      if (!first.ok) throw new Error("Expected first run to succeed")
      expect(first.offline).toBe(false)
      expect(first.account.display_name).toBe("Ada Learner")
      expect(first.account.plan).toBe("solo")
      expect(api.state.startCount).toBe(1)
      expect(api.state.tokenPollCount).toBe(2)

      const rendered = output.join("")
      expect(rendered).toContain("ABCD2345")
      expect(rendered).toContain(`${api.url}/device/verify?code=ABCD2345`)
      expect(rendered).toContain("Opening your browser...")
      expect(openedUrls).toEqual([`${api.url}/device/verify?code=ABCD2345`])

      // Token file fallback has mode 0600 on POSIX (Windows NTFS ACL equivalent is documented in storage.ts).
      if (process.platform !== "win32") {
        const info = await stat(storage.tokenFilePath)
        expect(info.mode & 0o777).toBe(0o600)
      }

      // Second run: skips sign-in completely.
      const secondOutput: string[] = []
      const second = await ensureSignedIn({
        apiUrl: api.url,
        storage,
        env: {},
        platform: "darwin",
        now: () => currentTime,
        write: (text) => secondOutput.push(text),
        openBrowser: async () => {
          throw new Error("Should not open browser on second run")
        },
      })

      expect(second.ok).toBe(true)
      if (!second.ok) throw new Error("Expected second run to succeed")
      expect(second.offline).toBe(false)
      expect(second.account.display_name).toBe("Ada Learner")
      expect(api.state.startCount).toBe(1)
      expect(secondOutput.join("")).not.toContain("Opening your browser...")
    } finally {
      api.stop()
    }
  })

  test("over SSH, sign-in prints the URL without trying to open a browser", async () => {
    const configDir = await makeTempConfigDir()
    const api = startFakeCloudApi({ approved: true })
    const output: string[] = []
    const openedUrls: string[] = []

    try {
      const storage = createAuthStorage({ configDir, keychain: noKeychain })
      const result = await ensureSignedIn({
        apiUrl: api.url,
        storage,
        env: { SSH_CONNECTION: "10.0.0.1 55555 10.0.0.2 22" },
        platform: "linux",
        write: (text) => output.push(text),
        openBrowser: async (url) => {
          openedUrls.push(url)
        },
      })
      expect(result.ok).toBe(true)
      expect(openedUrls).toEqual([])
      const text = output.join("")
      expect(text).toContain(`${api.url}/device/verify?code=ABCD2345`)
      expect(text).not.toContain("Opening your browser...")
    } finally {
      api.stop()
    }
  })

  test("logout removes the token and whoami then reports not signed in", async () => {
    const configDir = await makeTempConfigDir()
    const api = startFakeCloudApi({ approved: true })

    try {
      const storage = createAuthStorage({ configDir, keychain: noKeychain })
      const signedIn = await ensureSignedIn({
        apiUrl: api.url,
        storage,
        env: { SSH_TTY: "/dev/pts/0" },
        write: () => {},
      })
      expect(signedIn.ok).toBe(true)

      const before = await whoamiPendix({ apiUrl: api.url, storage })
      expect(before.signedIn).toBe(true)
      if (!before.signedIn) throw new Error("Expected signed in")
      expect(before.account.display_name).toBe("Ada Learner")
      expect(before.account.plan).toBe("solo")
      expect(before.account.credits).toBe(7)

      const out = await logoutPendix({ apiUrl: api.url, storage })
      expect(out.hadToken).toBe(true)
      expect(storage.loadToken()).toBeUndefined()
      expect(storage.loadMeCache()).toBeUndefined()
      expect(api.state.revokedIds).toEqual([api.state.deviceId])

      const after = await whoamiPendix({ apiUrl: api.url, storage })
      expect(after.signedIn).toBe(false)
      if (after.signedIn) throw new Error("Expected signed out")
      expect(after.message.toLowerCase()).toContain("not signed in")
    } finally {
      api.stop()
    }
  })

  test("offline with a fresh cache under 7 days runs in offline mode without paid features; offline with no cache explains internet is needed and does not start", async () => {
    const configDir = await makeTempConfigDir()
    const emptyConfigDir = await makeTempConfigDir()
    let currentTime = new Date("2026-11-25T10:00:00Z").getTime()
    const api = startFakeCloudApi({ approved: true, plan: "mentored" })

    const storage = createAuthStorage({ configDir, keychain: noKeychain })
    const initial = await ensureSignedIn({
      apiUrl: api.url,
      storage,
      env: { SSH_TTY: "/dev/pts/0" },
      now: () => currentTime,
      write: () => {},
    })
    expect(initial.ok).toBe(true)
    api.stop()

    // 3 days later, API is unreachable -> offline mode with paid features disabled.
    currentTime += 3 * 24 * 60 * 60 * 1000
    const offlineWithCache = await ensureSignedIn({
      apiUrl: api.url,
      storage,
      now: () => currentTime,
      write: () => {},
    })
    expect(offlineWithCache.ok).toBe(true)
    if (!offlineWithCache.ok) throw new Error("Expected offline run with fresh cache to succeed")
    expect(offlineWithCache.offline).toBe(true)
    expect(offlineWithCache.account.display_name).toBe("Ada Learner")
    expect(offlineWithCache.account.entitlements.agent).toBe(true)
    expect(offlineWithCache.account.entitlements.grading).toBe(false)
    expect(offlineWithCache.account.entitlements.notes).toBe(false)
    expect(offlineWithCache.account.entitlements.assessments).toBe(false)
    expect(offlineWithCache.account.entitlements.humanMentor).toBe(false)

    // 8 days later (cache older than 7 days) while offline -> refused.
    currentTime += 5 * 24 * 60 * 60 * 1000
    const offlineFetch = async (): Promise<Response> => {
      throw new TypeError("fetch failed")
    }
    const staleOut: string[] = []
    const offlineStale = await ensureSignedIn({
      apiUrl: api.url,
      storage,
      now: () => currentTime,
      fetchFn: offlineFetch,
      write: (text) => staleOut.push(text),
    })
    expect(offlineStale.ok).toBe(false)

    // No cache at all + offline -> prints clear offline message and does not start.
    const emptyStorage = createAuthStorage({ configDir: emptyConfigDir, keychain: noKeychain })
    const noCacheOut: string[] = []
    const offlineNoCache = await ensureSignedIn({
      apiUrl: api.url,
      storage: emptyStorage,
      now: () => currentTime,
      fetchFn: offlineFetch,
      write: (text) => noCacheOut.push(text),
    })
    expect(offlineNoCache.ok).toBe(false)
    if (offlineNoCache.ok) throw new Error("Expected offline run with no cache to fail")
    expect(offlineNoCache.reason).toBe("offline_no_cache")
    expect(noCacheOut.join("").trim()).toBe("You seem to be offline. Pendix needs internet for your first sign-in.")
  })

  test("sign-in reports offline when both Pendix API and general connectivity check fail, without printing URL or stack trace", async () => {
    const configDir = await makeTempConfigDir()
    const storage = createAuthStorage({ configDir, keychain: noKeychain })
    const apiUrl = "https://api.pendix.example"
    const requests: Array<{ url: string; method: string; hasSignal: boolean }> = []
    const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      requests.push({ url, method: init?.method ?? "GET", hasSignal: Boolean(init?.signal) })
      throw new TypeError(`fetch failed for ${url}: ECONNREFUSED`)
    }

    const output: string[] = []
    const result = await loginPendix({
      apiUrl,
      storage,
      fetchFn: fakeFetch,
      write: (text) => output.push(text),
    })

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("Expected offline login to fail")
    expect(result.reason).toBe("offline_no_cache")
    expect(result.message).toBe("You seem to be offline. Pendix needs internet for your first sign-in.")
    const rendered = output.join("")
    expect(rendered.trim()).toBe("You seem to be offline. Pendix needs internet for your first sign-in.")
    expect(rendered).not.toContain(apiUrl)
    expect(rendered).not.toContain("ECONNREFUSED")
    expect(rendered).not.toContain("TypeError")
    expect(rendered).not.toContain(" at ")

    const headProbes = requests.filter((req) => req.method === "HEAD")
    expect(headProbes.length).toBeGreaterThanOrEqual(1)
    expect(headProbes.every((req) => req.hasSignal)).toBe(true)
  })

  test("sign-in reports Pendix servers are not responding when internet works but Pendix API fails, without printing URL or stack trace", async () => {
    const configDir = await makeTempConfigDir()
    const storage = createAuthStorage({ configDir, keychain: noKeychain })
    const apiUrl = "https://api.pendix.example"
    const requests: Array<{ url: string; method: string; hasSignal: boolean }> = []
    const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? "GET"
      requests.push({ url, method, hasSignal: Boolean(init?.signal) })
      if (url.startsWith(apiUrl)) {
        throw new TypeError(`connect ECONNREFUSED ${apiUrl}/device/start`)
      }
      if (method === "HEAD") {
        return new Response(null, { status: 200 })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    }

    const output: string[] = []
    const result = await ensureSignedIn({
      apiUrl,
      storage,
      fetchFn: fakeFetch,
      write: (text) => output.push(text),
    })

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("Expected server-down sign-in to fail")
    expect(result.message).toBe("Pendix's servers aren't responding right now. Try again in a few minutes.")
    const rendered = output.join("")
    expect(rendered.trim()).toBe("Pendix's servers aren't responding right now. Try again in a few minutes.")
    expect(rendered).not.toContain(apiUrl)
    expect(rendered).not.toContain("ECONNREFUSED")
    expect(rendered).not.toContain("TypeError")
    expect(rendered).not.toContain(" at ")

    const headProbes = requests.filter((req) => req.method === "HEAD")
    expect(headProbes.length).toBeGreaterThanOrEqual(1)
    expect(headProbes.every((req) => req.hasSignal)).toBe(true)
  })

  test("sign-in treats a timed-out connectivity probe as offline and a 503 from /device/start as servers not responding", async () => {
    const configDir = await makeTempConfigDir()
    const storage = createAuthStorage({ configDir, keychain: noKeychain })
    const apiUrl = "https://api.pendix.example"

    const hangingProbeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith(apiUrl)) {
        throw new TypeError("network down")
      }
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
      })
    }

    const timeoutOut: string[] = []
    const timedOut = await loginPendix({
      apiUrl,
      storage,
      fetchFn: hangingProbeFetch,
      connectivityTimeoutMs: 40,
      write: (text) => timeoutOut.push(text),
    })
    expect(timedOut.ok).toBe(false)
    expect(timeoutOut.join("").trim()).toBe("You seem to be offline. Pendix needs internet for your first sign-in.")

    const server503Fetch = async (): Promise<Response> =>
      new Response("Service Unavailable", { status: 503 })
    const out503: string[] = []
    const res503 = await loginPendix({
      apiUrl,
      storage,
      fetchFn: server503Fetch,
      write: (text) => out503.push(text),
    })
    expect(res503.ok).toBe(false)
    expect(out503.join("").trim()).toBe("Pendix's servers aren't responding right now. Try again in a few minutes.")
    expect(out503.join("")).not.toContain(apiUrl)
  })

  test("a 401 from /me clears the invalid token and sends the user back to sign-in", async () => {
    const configDir = await makeTempConfigDir()
    const api = startFakeCloudApi({
      approved: true,
      deviceToken: "pdx_dev_new_valid_token",
    })
    const output: string[] = []

    try {
      const storage = createAuthStorage({ configDir, keychain: noKeychain })
      // Store an old revoked token that will get 401 from /me.
      storage.saveToken({
        device_token: "pdx_dev_revoked_token",
        refresh_token: "pdx_ref_old",
        device_id: "33333333-3333-4333-8333-333333333333",
        api_url: api.url,
      })

      const result = await ensureSignedIn({
        apiUrl: api.url,
        storage,
        env: { SSH_TTY: "/dev/pts/0" },
        write: (text) => output.push(text),
      })

      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error("Expected re-auth after 401 to succeed")
      expect(api.state.startCount).toBe(1)
      expect(output.join("")).toContain("ABCD2345")
      expect(storage.loadToken()?.device_token).toBe("pdx_dev_new_valid_token")
    } finally {
      api.stop()
    }
  })

  test("AUDIT-23: a /me cache exactly 7 days old is still usable offline", () => {    const cached: CachedMe = {
      id: "11111111-1111-4111-8111-111111111111",
      display_name: "Cache Learner",
      account_kind: "adult",
      status: "active",
      plan: "free",
      entitlements: entitlementsFor("free"),
      teach_lock: "none",
      credits: 0,
      cached_at: 0,
    }
    expect(isMeCacheUsableOffline(cached, ME_CACHE_OFFLINE_MAX_MS)).toBe(true)
    expect(isMeCacheUsableOffline(cached, ME_CACHE_OFFLINE_MAX_MS + 1)).toBe(false)
  })

  test("AUDIT-24: a token file readable by other users is never trusted", async () => {
    const configDir = await makeTempConfigDir()
    const storage = createAuthStorage({ configDir, keychain: noKeychain, platform: "darwin" })
    const token = {
      device_token: "pdx_dev_audit_world_readable_token",
      device_id: "11111111-1111-4111-8111-111111111111",
    }
    await writeFile(storage.tokenFilePath, JSON.stringify(token), "utf8")
    await chmod(storage.tokenFilePath, 0o644)
    expect((await stat(storage.tokenFilePath)).mode & 0o777).toBe(0o644)
    expect(storage.loadToken(), "a world-readable token file must not be used").toBeUndefined()

    await chmod(storage.tokenFilePath, 0o600)
    expect(storage.loadToken()?.device_token).toBe(token.device_token)
  })

  test("C4: a corrupted token file is ignored and does not crash", async () => {
    const configDir = await makeTempConfigDir()
    const storage = createAuthStorage({ configDir, keychain: noKeychain, platform: "darwin" })
    await writeFile(storage.tokenFilePath, "{not-json", "utf8")
    expect(storage.loadToken()).toBeUndefined()
    expect(storage.loadMeCache()).toBeUndefined()
  })

  test("C4: a /me 500 uses the fresh offline cache instead of failing sign-in", async () => {
    const api = startFakeCloudApi({ meStatus: 500 })
    const configDir = await makeTempConfigDir()
    try {
      const storage = createAuthStorage({ configDir, keychain: noKeychain })
      const currentTime = new Date("2026-11-25T10:00:00Z").getTime()
      storage.saveToken({ device_token: api.state.deviceToken, device_id: api.state.deviceId })
      storage.saveMeCache({
        id: "22222222-2222-4222-8222-222222222222",
        display_name: "Cache Learner",
        account_kind: "adult",
        status: "active",
        plan: "solo",
        entitlements: entitlementsFor("solo"),
        teach_lock: "none",
        credits: 3,
        cached_at: currentTime,
      })

      const result = await ensureSignedIn({
        apiUrl: api.url,
        storage,
        env: {},
        platform: "darwin",
        now: () => currentTime,
        write: () => {},
        openBrowser: async () => {
          throw new Error("Should not open the browser for a 500 with a fresh cache")
        },
      })

      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error("Expected the cached account")
      expect(result.offline).toBe(true)
      expect(result.account.display_name).toBe("Cache Learner")
    } finally {
      api.stop()
    }
  })

  test("C8: the open TUI follows a teach lock change from self to class to none", async () => {
    const api = startFakeCloudApi({ teachLock: "self" })
    const configDir = await makeTempConfigDir()
    try {
      const storage = createAuthStorage({ configDir, keychain: noKeychain })
      const result = await ensureSignedIn({
        apiUrl: api.url,
        storage,
        env: { DISPLAY: ":0" },
        platform: "darwin",
        now: () => new Date("2026-11-25T10:00:00Z").getTime(),
        write: () => {},
        openBrowser: async () => {},
        sleep: async () => {
          api.state.approved = true
        },
        backgroundRefreshIntervalMs: 20,
      })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error("Expected signed-in result")

      const seen: string[] = []
      let stop = () => {}
      const changed = new Promise<void>((resolve, reject) => {
        stop = result.startBackgroundRefresh({
          onUpdate: ({ account }) => {
            seen.push(account.teach_lock)
            if (account.teach_lock === "self") {
              api.state.teachLock = "class"
              return
            }
            if (account.teach_lock === "class") {
              api.state.teachLock = "none"
              return
            }
            stop()
            resolve()
          },
          onUnauthorized: () => reject(new Error("Unexpected sign-out")),
        })
      })

      await Promise.race([
        changed,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("The open TUI never saw the teach lock change")), 2_000),
        ),
      ])
      expect(seen).toContain("self")
      expect(seen).toContain("class")
      expect(seen).toContain("none")
    } finally {
      api.stop()
    }
  })

  test("CLI whoami prints not signed in when logged out", async () => {
    const configDir = await makeTempConfigDir()
    const child = Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "../src/index.ts"), "whoami"], {
      cwd: path.join(import.meta.dir, ".."),
      env: {
        ...process.env,
        OPENCODE_CONFIG_DIR: configDir,
        PENDIX_DISABLE_KEYCHAIN: "1",
        PENDIX_API_URL: "http://127.0.0.1:1",
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect(exitCode).toBe(1)
    expect((stdout + stderr).toLowerCase()).toContain("not signed in")
  })
})
