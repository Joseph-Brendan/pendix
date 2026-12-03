import { describe, expect, test } from "bun:test"
import { releaseChannel } from "./release-channel"

describe("release channel decisions", () => {
  test("a hyphenated tag is a test release", () => {
    expect(releaseChannel("v0.9.0-rc.2")).toEqual({
      tag: "v0.9.0-rc.2",
      version: "0.9.0-rc.2",
      distTag: "next",
      prerelease: true,
      extensions: false,
    })
  })

  test("a plain tag is a real release", () => {
    expect(releaseChannel("v1.0.0")).toEqual({
      tag: "v1.0.0",
      version: "1.0.0",
      distTag: "latest",
      prerelease: false,
      extensions: true,
    })
  })

  test("rejects tags that are not release versions", () => {
    expect(() => releaseChannel("v1.0")).toThrow("Release tags must look like")
    expect(() => releaseChannel("release-1.0.0")).toThrow("Release tags must look like")
  })
})
