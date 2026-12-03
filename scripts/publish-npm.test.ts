import { describe, expect, test } from "bun:test"
import { publishArgs, publishNpmPackages, viewArgs, type PackageTarball } from "./publish-npm"

const version = "0.9.0-rc.2"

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
    const existing = new Set([
      "@pendix/cli-darwin-arm64@0.9.0-rc.2",
      "pendix@0.9.0-rc.2",
    ])
    const result = await publishNpmPackages({
      version,
      distTag: "next",
      packages: [tarball("@pendix/cli-darwin-arm64"), tarball("@pendix/cli-linux-x64")],
      top: tarball("pendix"),
      versionExists: async (name, requested) => existing.has(`${name}@${requested}`),
      publish: async (item, distTag) => {
        calls.push([item.name, distTag])
      },
      log: (message) => logs.push(message),
    })

    expect(calls).toEqual([["@pendix/cli-linux-x64", "next"]])
    expect(result.skipped).toEqual(["@pendix/cli-darwin-arm64", "pendix"])
    expect(logs).toContain("@pendix/cli-darwin-arm64@0.9.0-rc.2 is already published")
    expect(logs).toContain("pendix@0.9.0-rc.2 is already published")
  })

  test("does not publish pendix when a platform package fails", async () => {
    const calls: string[] = []
    await expect(
      publishNpmPackages({
        version,
        distTag: "next",
        packages: [tarball("@pendix/cli-darwin-arm64"), tarball("@pendix/cli-linux-x64")],
        top: tarball("pendix"),
        versionExists: async () => false,
        publish: async (item) => {
          calls.push(item.name)
          if (item.name === "@pendix/cli-darwin-arm64") throw new Error("publish failed")
        },
        log: () => {},
      }),
    ).rejects.toThrow("publish failed")
    expect(calls).toEqual(["@pendix/cli-darwin-arm64"])
  })

  test("builds public publish commands with the chosen dist-tag", () => {
    expect(publishArgs("pendix-0.9.0-rc.2.tgz", "next")).toEqual([
      "npm",
      "publish",
      "pendix-0.9.0-rc.2.tgz",
      "--access",
      "public",
      "--tag",
      "next",
    ])
    expect(viewArgs("@pendix/cli-linux-x64", "0.9.0-rc.2")).toEqual([
      "npm",
      "view",
      "@pendix/cli-linux-x64@0.9.0-rc.2",
      "version",
    ])
  })
})
