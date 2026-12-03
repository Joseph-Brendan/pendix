#!/usr/bin/env bun

import { readdirSync } from "node:fs"
import path from "node:path"

export interface PackageTarball {
  readonly name: string
  readonly version: string
  readonly file: string
}

export interface PublishResult {
  readonly published: string[]
  readonly skipped: string[]
}

interface PublishOptions {
  readonly version: string
  readonly distTag: "next" | "latest"
  readonly packages: readonly PackageTarball[]
  readonly top: PackageTarball
  readonly versionExists: (name: string, version: string) => Promise<boolean>
  readonly publish: (item: PackageTarball, distTag: "next" | "latest") => Promise<void>
  readonly log?: (message: string) => void
}

export function publishArgs(file: string, distTag: "next" | "latest"): string[] {
  return ["npm", "publish", file, "--access", "public", "--tag", distTag]
}

export function viewArgs(name: string, version: string): string[] {
  return ["npm", "view", `${name}@${version}`, "version"]
}

export async function publishNpmPackages(options: PublishOptions): Promise<PublishResult> {
  const log = options.log ?? ((message: string) => console.log(message))
  const published: string[] = []
  const skipped: string[] = []

  async function publishOne(item: PackageTarball): Promise<void> {
    if (await options.versionExists(item.name, options.version)) {
      log(`${item.name}@${options.version} is already published`)
      skipped.push(item.name)
      return
    }
    log(`Publishing ${item.name}@${options.version} with tag ${options.distTag}`)
    await options.publish(item, options.distTag)
    published.push(item.name)
  }

  for (const item of options.packages) await publishOne(item)
  await publishOne(options.top)
  return { published, skipped }
}

function readPackage(file: string, version: string): PackageTarball {
  const result = Bun.spawnSync(["tar", "-xOf", file, "package/package.json"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  if (result.exitCode !== 0) {
    throw new Error(`Could not read package.json from ${file}: ${result.stderr.toString().trim()}`)
  }
  const manifest = JSON.parse(result.stdout.toString()) as { name?: unknown; version?: unknown }
  if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
    throw new Error(`${file} has no package name or version`)
  }
  if (manifest.version !== version) {
    throw new Error(`${file} is ${manifest.version}, expected ${version}`)
  }
  return { name: manifest.name, version: manifest.version, file }
}

async function main() {
  const [directory, version, distTag] = Bun.argv.slice(2)
  if (!directory || !version || (distTag !== "next" && distTag !== "latest")) {
    console.error("Usage: bun run scripts/publish-npm.ts <npm-dir> <version> <next|latest>")
    process.exit(1)
  }

  const files = readdirSync(directory)
    .filter((file) => file.endsWith(".tgz"))
    .sort()
    .map((file) => path.join(directory, file))
  if (files.length === 0) throw new Error(`No npm tarballs found in ${directory}`)

  const packages: PackageTarball[] = []
  let top: PackageTarball | undefined
  for (const file of files) {
    const item = readPackage(file, version)
    if (item.name === "pendix") {
      top = item
      continue
    }
    if (!item.name.startsWith("@pendix/")) throw new Error(`Unexpected package in release: ${item.name}`)
    packages.push(item)
  }
  if (!top) throw new Error("The top-level pendix package is missing")
  if (packages.length === 0) throw new Error("No platform packages were found")

  const result = await publishNpmPackages({
    version,
    distTag,
    packages,
    top,
    versionExists: async (name, requested) => {
      const check = Bun.spawnSync(viewArgs(name, requested), { stdout: "ignore", stderr: "ignore" })
      return check.exitCode === 0
    },
    publish: async (item, tag) => {
      const published = Bun.spawnSync(publishArgs(item.file, tag), {
        stdio: ["ignore", "inherit", "inherit"],
      })
      if (published.exitCode !== 0) throw new Error(`npm publish failed for ${item.name}@${item.version}`)
    },
  })
  console.log(`Published ${result.published.length}, skipped ${result.skipped.length}`)
}

if (import.meta.main) {
  await main()
}
