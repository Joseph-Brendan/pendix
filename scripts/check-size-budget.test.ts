import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { checkSizeBudget, loadSizeBudget, type SizeBudgetConfig } from "./check-size-budget"

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pendix-size-budget-test-"))
  dirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe("size budget check", () => {
  test("scripts/size-budget.json defines upstream sizes and +10% budgets for all 5 platforms", () => {
    const budget = loadSizeBudget()
    const expectedTargets = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "windows-x64"] as const
    for (const target of expectedTargets) {
      const entry = budget.targets[target]
      expect(entry, `missing target ${target}`).toBeDefined()
      expect(entry.upstreamBytes).toBeGreaterThan(100_000_000)
      expect(entry.budgetBytes).toBe(Math.floor(entry.upstreamBytes * 1.1))
    }
    expect(budget.mainPackageMaxPackedBytes).toBe(50 * 1024)
  })

  test("passes and reports actual size and budget when binary is within budget", () => {
    const dir = tempDir()
    const binDir = path.join(dir, "cli-linux-x64", "bin")
    mkdirSync(binDir, { recursive: true })
    writeFileSync(path.join(binDir, "pendix"), Buffer.alloc(1024))

    const config: SizeBudgetConfig = {
      baseline: "test",
      mainPackageMaxPackedBytes: 51200,
      targets: {
        "linux-x64": { upstreamBytes: 2000, budgetBytes: 2200 },
      },
    }
    const lines: string[] = []
    const result = checkSizeBudget({
      distDir: dir,
      targets: ["linux-x64"],
      config,
      log: (line) => lines.push(line),
    })

    expect(result.ok).toBe(true)
    expect(result.results).toHaveLength(1)
    expect(result.results[0]!.actualBytes).toBe(1024)
    expect(result.results[0]!.budgetBytes).toBe(2200)
    expect(lines.some((line) => line.includes("1,024") && line.includes("2,200"))).toBe(true)
  })

  test("fails and still prints actual size and budget when binary exceeds budget", () => {
    const dir = tempDir()
    const binDir = path.join(dir, "cli-windows-x64", "bin")
    mkdirSync(binDir, { recursive: true })
    writeFileSync(path.join(binDir, "pendix.exe"), Buffer.alloc(3000))

    const config: SizeBudgetConfig = {
      baseline: "test",
      mainPackageMaxPackedBytes: 51200,
      targets: {
        "windows-x64": { upstreamBytes: 2000, budgetBytes: 2200 },
      },
    }
    const lines: string[] = []
    const result = checkSizeBudget({
      distDir: dir,
      targets: ["windows-x64"],
      config,
      log: (line) => lines.push(line),
    })

    expect(result.ok).toBe(false)
    expect(result.results[0]!.exceeded).toBe(true)
    expect(lines.some((line) => line.includes("3,000") && line.includes("2,200") && line.includes("FAIL"))).toBe(true)
  })

  test("fails cleanly when expected binary file is missing", () => {
    const dir = tempDir()
    const config: SizeBudgetConfig = {
      baseline: "test",
      mainPackageMaxPackedBytes: 51200,
      targets: {
        "darwin-arm64": { upstreamBytes: 2000, budgetBytes: 2200 },
      },
    }
    const lines: string[] = []
    const result = checkSizeBudget({
      distDir: dir,
      targets: ["darwin-arm64"],
      config,
      log: (line) => lines.push(line),
    })

    expect(result.ok).toBe(false)
    expect(lines.some((line) => line.includes("MISSING"))).toBe(true)
  })
})
