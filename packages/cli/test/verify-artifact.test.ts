import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { verifyArtifact } from "../script/verify-artifact"

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pendix-verify-artifact-"))
  dirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe("verifyArtifact", () => {
  test("passes a clean artifact without forbidden payloads", async () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, "pendix"), "clean pendix cli binary payload")
    await expect(verifyArtifact(dir)).resolves.toBeUndefined()
  })

  test("rejects unshipped Pendix apps, grader, test tools, and OpenCode web UI payloads", async () => {
    const forbiddenSamples = [
      "@pendix/grader",
      "apps/cloud/src",
      "apps/web/src",
      "apps/vscode/src",
      "ghostty-web",
      "KaTeX_Main-Regular",
      "playwright-core",
      "vitest/dist",
    ]
    for (const marker of forbiddenSamples) {
      const dir = tempDir()
      writeFileSync(path.join(dir, "pendix"), `prefix ${marker} suffix`)
      await expect(verifyArtifact(dir)).rejects.toThrow(marker)
    }
  })
})
