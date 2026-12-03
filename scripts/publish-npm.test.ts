import { describe, expect, test } from "bun:test"
import {
  classifyPublishError,
  publishArgs,
  publishNpmPackages,
  viewArgs,
  type PackageTarball,
} from "./publish-npm"

const version = "0.9.0-rc.4"

function tarball(name: string, file = `${name.replaceAll("/", "-")}.tgz`): PackageTarball {
  return { name, version, file }
}

describe("npm release publishing", () => {
  test("publishes platform packages before pendix", async () => {
    const calls: string[][] = []
    const logs: string[] = []
    const result = await publishNpmPackages({
      version,
      distTag: "next",
      packages: [tarball("@pendix/cli-darwin-arm64"), tarball("@pendix/cli-linux-x64")],
      top: tarball("pendix"),
      versionExists: async () => false,
      publish: async (item, distTag) => {
        calls.push([item.name, distTag])
      },
      sleep: async () => {},
      log: (message) => logs.push(message),
    })

    expect(calls).toEqual([
      ["@pendix/cli-darwin-arm64", "next"],
      ["@pendix/cli-linux-x64", "next"],
      ["pendix", "next"],
    ])
    expect(result.published).toEqual(["@pendix/cli-darwin-arm64", "@pendix/cli-linux-x64", "pendix"])
    expect(logs.some((message) => message.includes("Publishing @pendix/cli-darwin-arm64"))).toBe(true)
  })

  test("skips versions that already exist and logs already published", async () => {
    const calls: string[][] = []
    const logs: string[] = []
    const existing = new Set([`@pendix/cli-darwin-arm64@${version}`, `pendix@${version}`])
    const result = await publishNpmPackages({
      version,
      distTag: "next",
      packages: [tarball("@pendix/cli-darwin-arm64"), tarball("@pendix/cli-linux-x64")],
      top: tarball("pendix"),
      versionExists: async (name, requested) => existing.has(`${name}@${requested}`),
      publish: async (item, distTag) => {
        calls.push([item.name, distTag])
      },
      sleep: async () => {},
      log: (message) => logs.push(message),
    })

    expect(calls).toEqual([["@pendix/cli-linux-x64", "next"]])
    expect(result.skipped).toEqual(["@pendix/cli-darwin-arm64", "pendix"])
    expect(logs).toContain(`@pendix/cli-darwin-arm64@${version} is already published`)
    expect(logs).toContain(`pendix@${version} is already published`)
  })

  test("retries up to 3 times with exponential backoff on network errors, 5xx, and 429", async () => {
    const backoffDelays: number[] = []
    let attempts = 0
    const result = await publishNpmPackages({
      version,
      distTag: "next",
      packages: [tarball("@pendix/cli-linux-x64")],
      top: tarball("pendix"),
      versionExists: async () => false,
      publish: async (item) => {
        if (item.name === "@pendix/cli-linux-x64") {
          attempts += 1
          if (attempts === 1) throw new Error("npm error code ETIMEDOUT\nnpm error network timeout")
          if (attempts === 2) throw new Error("npm error code E503\nnpm error 503 Service Unavailable")
          if (attempts === 3) throw new Error("npm error code E429\nnpm error 429 Too Many Requests")
        }
      },
      sleep: async (ms) => {
        backoffDelays.push(ms)
      },
      log: () => {},
    })

    expect(attempts).toBe(4)
    expect(backoffDelays).toHaveLength(3)
    expect(backoffDelays[1]!).toBeGreaterThan(backoffDelays[0]!)
    expect(backoffDelays[2]!).toBeGreaterThan(backoffDelays[1]!)
    expect(result.published).toEqual(["@pendix/cli-linux-x64", "pendix"])
  })

  test("stops after 3 retries (4 total attempts) on persistent 5xx and does not publish pendix", async () => {
    const calls: string[] = []
    const backoffDelays: number[] = []
    await expect(
      publishNpmPackages({
        version,
        distTag: "next",
        packages: [tarball("@pendix/cli-darwin-arm64"), tarball("@pendix/cli-linux-x64")],
        top: tarball("pendix"),
        versionExists: async () => false,
        publish: async (item) => {
          calls.push(item.name)
          throw new Error("npm error code E502\nnpm error 502 Bad Gateway")
        },
        sleep: async (ms) => {
          backoffDelays.push(ms)
        },
        log: () => {},
      }),
    ).rejects.toThrow("502")

    expect(calls).toEqual([
      "@pendix/cli-darwin-arm64",
      "@pendix/cli-darwin-arm64",
      "@pendix/cli-darwin-arm64",
      "@pendix/cli-darwin-arm64",
    ])
    expect(backoffDelays).toHaveLength(3)
  })

  test("never retries 401, 402, 403 or EOTP and fails with a clear npmjs.com fix message", async () => {
    const cases: Array<{ output: string; expectSnippet: string }> = [
      {
        output: "npm error code E401\nnpm error 401 Unauthorized - PUT https://registry.npmjs.org/pendix",
        expectSnippet: "npmjs.com",
      },
      {
        output: "npm error code E402\nnpm error 402 Payment Required - PUT https://registry.npmjs.org/@pendix/cli-linux-x64",
        expectSnippet: "npmjs.com",
      },
      {
        output: "npm error code E403\nnpm error 403 Forbidden - Two-factor authentication or granular access token required",
        expectSnippet: "npmjs.com",
      },
      {
        output: "npm error code EOTP\nnpm error This operation requires a one-time password from your authenticator.",
        expectSnippet: "2FA",
      },
    ]

    for (const entry of cases) {
      let attempts = 0
      const delays: number[] = []
      await expect(
        publishNpmPackages({
          version,
          distTag: "next",
          packages: [tarball("@pendix/cli-linux-x64")],
          top: tarball("pendix"),
          versionExists: async () => false,
          publish: async () => {
            attempts += 1
            throw new Error(entry.output)
          },
          sleep: async (ms) => {
            delays.push(ms)
          },
          log: () => {},
        }),
      ).rejects.toThrow(entry.expectSnippet)
      expect(attempts).toBe(1)
      expect(delays).toEqual([])
    }
  })

  test("treats a mid-flight retryable timeout as published if versionExists succeeds before retry", async () => {
    let publishCalls = 0
    let existsChecks = 0
    const result = await publishNpmPackages({
      version,
      distTag: "next",
      packages: [tarball("@pendix/cli-linux-x64")],
      top: tarball("pendix"),
      versionExists: async (name) => {
        if (name !== "@pendix/cli-linux-x64") return false
        existsChecks += 1
        return existsChecks >= 2
      },
      publish: async (item) => {
        if (item.name === "@pendix/cli-linux-x64") {
          publishCalls += 1
          throw new Error("npm error code ECONNRESET\nsocket hang up")
        }
      },
      sleep: async () => {},
      log: () => {},
    })

    expect(publishCalls).toBe(1)
    expect(result.published).toEqual(["@pendix/cli-linux-x64", "pendix"])
  })

  test("classifies retryable vs non-retryable publish errors accurately", () => {
    expect(classifyPublishError("npm error code E401")).toMatchObject({ retryable: false, code: "401" })
    expect(classifyPublishError("npm error code E402")).toMatchObject({ retryable: false, code: "402" })
    expect(classifyPublishError("npm error code E403")).toMatchObject({ retryable: false, code: "403" })
    expect(classifyPublishError("npm error code EOTP")).toMatchObject({ retryable: false, code: "EOTP" })
    expect(classifyPublishError("npm error code E429\nToo Many Requests")).toMatchObject({ retryable: true, code: "429" })
    expect(classifyPublishError("npm error 504 Gateway Timeout")).toMatchObject({ retryable: true, code: "5xx" })
    expect(classifyPublishError("fetch failed: ECONNRESET")).toMatchObject({ retryable: true, code: "network" })
    expect(classifyPublishError("some unknown syntax error")).toMatchObject({ retryable: false })
  })

  test("builds public publish commands with raised fetch timeouts, dist-tag, optional provenance, and optional registry", () => {
    const withProvenance = publishArgs("pendix-0.9.0-rc.4.tgz", "next", { provenance: true })
    expect(withProvenance).toContain("npm")
    expect(withProvenance).toContain("publish")
    expect(withProvenance).toContain("--access")
    expect(withProvenance).toContain("public")
    expect(withProvenance).toContain("--tag")
    expect(withProvenance).toContain("next")
    expect(withProvenance).toContain("--provenance")
    expect(withProvenance).toContain("--fetch-timeout=600000")

    const customRegistry = publishArgs("pendix-0.9.0-rc.4.tgz", "next", {
      provenance: true,
      registry: "http://127.0.0.1:4873",
    })
    expect(customRegistry).toContain("--registry=http://127.0.0.1:4873")
    expect(customRegistry).not.toContain("--provenance")

    expect(viewArgs("@pendix/cli-linux-x64", "0.9.0-rc.4")).toEqual([
      "npm",
      "view",
      "@pendix/cli-linux-x64@0.9.0-rc.4",
      "version",
      "--prefer-online",
    ])
    expect(viewArgs("@pendix/cli-linux-x64", "0.9.0-rc.4", { registry: "http://127.0.0.1:4873" })).toEqual([
      "npm",
      "view",
      "@pendix/cli-linux-x64@0.9.0-rc.4",
      "version",
      "--prefer-online",
      "--registry=http://127.0.0.1:4873",
    ])
  })
})
