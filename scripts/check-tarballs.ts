#!/usr/bin/env bun

import { readdirSync, statSync } from "node:fs"
import path from "node:path"
import { loadSizeBudget } from "./check-size-budget"

export interface TarballCheckResult {
  readonly file: string
  readonly name: string
  readonly packedBytes: number
  readonly entries: string[]
  readonly ok: boolean
  readonly errors: string[]
}

export interface TarballDirectoryCheckResult {
  readonly ok: boolean
  readonly results: TarballCheckResult[]
}

const EXPECTED_MAIN_FILES = ["bin/pendix.exe", "postinstall.mjs", "README.md", "LICENSE"]
const EXPECTED_MAIN_ENTRIES = [
  "package/LICENSE",
  "package/README.md",
  "package/bin/pendix.exe",
  "package/package.json",
  "package/postinstall.mjs",
]

function listTarEntries(file: string): string[] {
  const result = Bun.spawnSync(["tar", "-tzf", file], { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`Could not list tarball ${file}: ${result.stderr.toString().trim()}`)
  }
  return result.stdout
    .toString()
    .split(/\r?\n/)
    .map((line) => line.replace(/^\.\//, "").trim())
    .filter((line) => line.length > 0 && !line.endsWith("/"))
    .sort()
}

function readTarManifest(file: string): { name?: unknown; files?: unknown } {
  const result = Bun.spawnSync(["tar", "-xOf", file, "package/package.json"], { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`Could not read package/package.json from ${file}: ${result.stderr.toString().trim()}`)
  }
  return JSON.parse(result.stdout.toString()) as { name?: unknown; files?: unknown }
}

export function checkTarball(file: string, maxMainPackedBytes = loadSizeBudget().mainPackageMaxPackedBytes): TarballCheckResult {
  const packedBytes = statSync(file).size
  const entries = listTarEntries(file)
  const manifest = readTarManifest(file)
  const name = typeof manifest.name === "string" ? manifest.name : "(unknown)"
  const errors: string[] = []

  if (name === "pendix") {
    const filesField = Array.isArray(manifest.files) ? [...manifest.files].sort() : null
    const expectedFilesSorted = [...EXPECTED_MAIN_FILES].sort()
    if (!filesField || JSON.stringify(filesField) !== JSON.stringify(expectedFilesSorted)) {
      errors.push(
        `pendix package.json "files" must be ${JSON.stringify(EXPECTED_MAIN_FILES)}, got ${JSON.stringify(manifest.files)}`,
      )
    }
    const extra = entries.filter((entry) => !EXPECTED_MAIN_ENTRIES.includes(entry))
    const missing = EXPECTED_MAIN_ENTRIES.filter((entry) => !entries.includes(entry))
    if (extra.length > 0) errors.push(`Unexpected files in pendix tarball: ${extra.join(", ")}`)
    if (missing.length > 0) errors.push(`Missing files in pendix tarball: ${missing.join(", ")}`)
    if (packedBytes >= maxMainPackedBytes) {
      errors.push(
        `pendix packed tarball size ${packedBytes} bytes exceeds 50 KB limit (${maxMainPackedBytes} bytes)`,
      )
    }
  } else if (name.startsWith("@pendix/cli-")) {
    const isWindows = name.includes("-windows-")
    const expectedBinary = isWindows ? "bin/pendix.exe" : "bin/pendix"
    const expectedEntries = [`package/${expectedBinary}`, "package/package.json"].sort()
    const filesField = Array.isArray(manifest.files) ? manifest.files : null
    if (!filesField || filesField.length !== 1 || filesField[0] !== expectedBinary) {
      errors.push(
        `${name} package.json "files" must be [${JSON.stringify(expectedBinary)}], got ${JSON.stringify(manifest.files)}`,
      )
    }
    const extra = entries.filter((entry) => !expectedEntries.includes(entry))
    const missing = expectedEntries.filter((entry) => !entries.includes(entry))
    if (extra.length > 0) errors.push(`Unexpected files in ${name} tarball: ${extra.join(", ")}`)
    if (missing.length > 0) errors.push(`Missing files in ${name} tarball: ${missing.join(", ")}`)
  } else {
    errors.push(`Unexpected npm package in release directory: ${name}`)
  }

  return {
    file,
    name,
    packedBytes,
    entries,
    ok: errors.length === 0,
    errors,
  }
}

export function checkTarballDirectory(
  directory: string,
  maxMainPackedBytes = loadSizeBudget().mainPackageMaxPackedBytes,
): TarballDirectoryCheckResult {
  const tarballs = readdirSync(directory)
    .filter((entry) => entry.endsWith(".tgz"))
    .sort()
    .map((entry) => path.join(directory, entry))

  if (tarballs.length === 0) {
    return {
      ok: false,
      results: [
        {
          file: directory,
          name: "(none)",
          packedBytes: 0,
          entries: [],
          ok: false,
          errors: [`No .tgz files found in ${directory}`],
        },
      ],
    }
  }

  const results = tarballs.map((file) => checkTarball(file, maxMainPackedBytes))
  return {
    ok: results.every((item) => item.ok),
    results,
  }
}

function main() {
  const target = Bun.argv[2] ?? path.resolve(import.meta.dir, "..", "dist", "npm")
  const resolved = path.resolve(target)
  const summary = statSync(resolved).isDirectory()
    ? checkTarballDirectory(resolved)
    : (() => {
        const single = checkTarball(resolved)
        return { ok: single.ok, results: [single] }
      })()

  for (const item of summary.results) {
    const status = item.ok ? "PASS" : "FAIL"
    console.log(
      `[${status}] ${item.name}: ${item.packedBytes.toLocaleString("en-US")} B packed, ${item.entries.length} files (${item.entries.join(", ")})`,
    )
    for (const error of item.errors) console.error(`  - ${error}`)
  }

  if (!summary.ok) process.exit(1)
}

if (import.meta.main) {
  main()
}
