#!/usr/bin/env bun

import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

export interface TargetBudget {
  readonly upstreamBytes: number
  readonly upstreamV2Bytes?: number
  readonly budgetBytes: number
}

export interface SizeBudgetConfig {
  readonly baseline: string
  readonly mainPackageMaxPackedBytes: number
  readonly targets: Readonly<Record<string, TargetBudget>>
}

export interface TargetCheckResult {
  readonly target: string
  readonly binaryPath: string
  readonly actualBytes: number | null
  readonly budgetBytes: number
  readonly upstreamBytes: number
  readonly exceeded: boolean
  readonly missing: boolean
}

export interface SizeBudgetCheckResult {
  readonly ok: boolean
  readonly results: TargetCheckResult[]
}

const defaultBudgetPath = path.resolve(import.meta.dir, "size-budget.json")

export function loadSizeBudget(budgetPath = defaultBudgetPath): SizeBudgetConfig {
  return JSON.parse(readFileSync(budgetPath, "utf8")) as SizeBudgetConfig
}

function formatMiB(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`
}

function formatBytes(bytes: number): string {
  return bytes.toLocaleString("en-US")
}

export function checkSizeBudget(options: {
  readonly distDir: string
  readonly targets: readonly string[]
  readonly config?: SizeBudgetConfig
  readonly log?: (line: string) => void
}): SizeBudgetCheckResult {
  const config = options.config ?? loadSizeBudget()
  const log = options.log ?? ((line: string) => console.log(line))
  const results: TargetCheckResult[] = []

  for (const target of options.targets) {
    const entry = config.targets[target]
    if (!entry) {
      throw new Error(`Unknown size budget target: ${target}`)
    }
    const exe = target.startsWith("windows-") ? "pendix.exe" : "pendix"
    const binaryPath = path.join(options.distDir, `cli-${target}`, "bin", exe)
    if (!existsSync(binaryPath)) {
      log(
        `[MISSING] ${target}: expected ${binaryPath} (budget ${formatBytes(entry.budgetBytes)} B / ${formatMiB(entry.budgetBytes)})`,
      )
      results.push({
        target,
        binaryPath,
        actualBytes: null,
        budgetBytes: entry.budgetBytes,
        upstreamBytes: entry.upstreamBytes,
        exceeded: true,
        missing: true,
      })
      continue
    }

    const actualBytes = statSync(binaryPath).size
    const exceeded = actualBytes > entry.budgetBytes
    const pct = ((actualBytes / entry.budgetBytes) * 100).toFixed(1)
    const status = exceeded ? "FAIL" : "PASS"
    log(
      `[${status}] ${target}: actual ${formatBytes(actualBytes)} B (${formatMiB(actualBytes)}) / budget ${formatBytes(entry.budgetBytes)} B (${formatMiB(entry.budgetBytes)}) [${pct}% of budget]`,
    )
    results.push({
      target,
      binaryPath,
      actualBytes,
      budgetBytes: entry.budgetBytes,
      upstreamBytes: entry.upstreamBytes,
      exceeded,
      missing: false,
    })
  }

  return {
    ok: results.length > 0 && results.every((item) => !item.exceeded && !item.missing),
    results,
  }
}

function main() {
  const args = Bun.argv.slice(2)
  let distDir = path.resolve(import.meta.dir, "..", "packages", "cli", "dist")
  let checkAll = false
  const targets: string[] = []

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === "--all") {
      checkAll = true
    } else if (arg === "--target" && args[i + 1]) {
      targets.push(args[i + 1]!)
      i += 1
    } else if (arg.startsWith("--target=")) {
      targets.push(arg.slice("--target=".length))
    } else if (arg === "--dir" && args[i + 1]) {
      distDir = path.resolve(args[i + 1]!)
      i += 1
    } else if (arg.startsWith("--dir=")) {
      distDir = path.resolve(arg.slice("--dir=".length))
    } else {
      console.error("Usage: bun run scripts/check-size-budget.ts [--all | --target <target>] [--dir <dist-dir>]")
      process.exit(1)
    }
  }

  const config = loadSizeBudget()
  const selected = checkAll || targets.length === 0 ? Object.keys(config.targets) : targets
  const result = checkSizeBudget({ distDir, targets: selected, config })
  if (!result.ok) {
    console.error("Binary size budget check failed.")
    process.exit(1)
  }
}

if (import.meta.main) {
  main()
}
