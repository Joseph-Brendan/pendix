#!/usr/bin/env bun

import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")

export function formatChangelogSection(version: string, date: string, subjects: readonly string[]): string {
  const entries = subjects
    .map((subject) => subject.trim())
    .filter((subject) => subject.length > 0)
    .filter((subject) => !/^docs: changelog for v/i.test(subject))
  return [
    `## v${version} - ${date}`,
    "",
    "### Changes",
    "",
    ...(entries.length > 0 ? entries.map((subject) => `- ${subject}`) : ["- No changes recorded."]),
    "",
  ].join("\n")
}

export function insertChangelogSection(existing: string, section: string): string {
  const trimmed = section.trimEnd()
  if (existing.includes(trimmed.split("\n")[0] ?? "")) return existing
  const index = existing.indexOf("\n## ")
  if (index === -1) return `${existing.trimEnd()}\n\n${trimmed}\n`
  return `${existing.slice(0, index).trimEnd()}\n\n${trimmed}\n${existing.slice(index).trimStart()}\n`
}

function commitSubjects(from: string | undefined, to: string): string[] {
  const range = from ? `${from}..${to}` : to
  const args = ["log", "--no-merges", "--pretty=format:%s"]
  if (from) args.push(range)
  else args.push("-n", "200", to)
  const result = Bun.spawnSync(["git", ...args], { cwd: root })
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString().trim() || "git log failed")
  }
  return result.stdout
    .toString()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function latestTag(version: string): string | undefined {
  const result = Bun.spawnSync(["git", "tag", "--list", "v*", "--sort=-version:refname"], { cwd: root })
  if (result.exitCode !== 0) return undefined
  return result.stdout
    .toString()
    .split(/\r?\n/)
    .map((tag) => tag.trim())
    .find((tag) => tag && tag !== `v${version}`)
}

async function main() {
  const args = Bun.argv.slice(2)
  const value = (name: string) => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : args[index + 1]
  }
  const version = value("--version")?.replace(/^v/, "")
  if (!version) {
    console.error("Usage: bun run scripts/changelog.ts --version <version> [--from <tag>] [--to <ref>] [--output <file>] [--no-write]")
    process.exit(1)
  }
  const to = value("--to") ?? "HEAD"
  const from = value("--from") ?? latestTag(version)
  const date = new Date().toISOString().slice(0, 10)
  const section = formatChangelogSection(version, date, commitSubjects(from, to))

  if (!args.includes("--no-write")) {
    const changelogPath = path.join(root, "CHANGELOG.md")
    const existing = await readFile(changelogPath, "utf8")
    const next = insertChangelogSection(existing, section)
    if (next !== existing) await writeFile(changelogPath, next)
  }

  const output = value("--output")
  if (output) {
    await writeFile(path.resolve(root, output), `${section}\n`)
    console.log(`Wrote ${output}`)
  } else {
    console.log(section)
  }
}

if (import.meta.main) {
  await main()
}
