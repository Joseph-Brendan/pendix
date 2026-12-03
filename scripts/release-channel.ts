#!/usr/bin/env bun

import { appendFileSync } from "node:fs"

export interface ReleaseChannel {
  readonly tag: string
  readonly version: string
  readonly distTag: "next" | "latest"
  readonly prerelease: boolean
  readonly extensions: boolean
}

const releasePattern = /^v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/

export function releaseChannel(tag: string): ReleaseChannel {
  const value = tag.trim()
  const match = releasePattern.exec(value)
  if (!match) throw new Error(`Release tags must look like v1.2.3 or v1.2.3-rc.1: ${tag}`)
  const version = match[1]!
  const prerelease = version.includes("-")
  return {
    tag: value,
    version,
    distTag: prerelease ? "next" : "latest",
    prerelease,
    extensions: !prerelease,
  }
}

if (import.meta.main) {
  const tag = Bun.argv[2]
  if (!tag) {
    console.error("Usage: bun run scripts/release-channel.ts <tag> [--github-output]")
    process.exit(1)
  }
  const result = releaseChannel(tag)
  if (Bun.argv.includes("--github-output")) {
    const file = process.env.GITHUB_OUTPUT
    if (!file) throw new Error("GITHUB_OUTPUT is not set")
    appendFileSync(
      file,
      [
        `tag=${result.tag}`,
        `version=${result.version}`,
        `dist_tag=${result.distTag}`,
        `prerelease=${result.prerelease}`,
        `extensions=${result.extensions}`,
        "",
      ].join("\n"),
    )
  } else {
    console.log(JSON.stringify(result))
  }
}
