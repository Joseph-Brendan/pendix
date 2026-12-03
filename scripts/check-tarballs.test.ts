import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { checkTarball, checkTarballDirectory } from "./check-tarballs"

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pendix-tarball-test-"))
  dirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeTarball(root: string, filename: string, files: Record<string, string | Buffer>): string {
  const stage = path.join(root, `stage-${filename.replace(/[^a-z0-9]/gi, "_")}`)
  const pkgRoot = path.join(stage, "package")
  mkdirSync(pkgRoot, { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(pkgRoot, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  const archive = path.join(root, filename)
  const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", stage, "package"], { stdout: "pipe", stderr: "pipe" })
  if (tar.exitCode !== 0) throw new Error(tar.stderr.toString())
  return archive
}

describe("npm tarball contents and size checks", () => {
  test("accepts a clean platform tarball containing only package.json and the binary", () => {
    const dir = tempDir()
    const tgz = makeTarball(dir, "pendix-cli-darwin-arm64-0.9.0.tgz", {
      "package.json": JSON.stringify({
        name: "@pendix/cli-darwin-arm64",
        version: "0.9.0",
        files: ["bin/pendix"],
      }),
      "bin/pendix": "binary",
    })

    const result = checkTarball(tgz)
    expect(result.ok).toBe(true)
    expect(result.entries).toEqual(["package/bin/pendix", "package/package.json"])
  })

  test("accepts a clean windows platform tarball with bin/pendix.exe", () => {
    const dir = tempDir()
    const tgz = makeTarball(dir, "pendix-cli-windows-x64-0.9.0.tgz", {
      "package.json": JSON.stringify({
        name: "@pendix/cli-windows-x64",
        version: "0.9.0",
        files: ["bin/pendix.exe"],
      }),
      "bin/pendix.exe": "binary",
    })

    const result = checkTarball(tgz)
    expect(result.ok).toBe(true)
    expect(result.entries).toEqual(["package/bin/pendix.exe", "package/package.json"])
  })

  test("fails a platform tarball that includes any extra file or misses files field", () => {
    const dir = tempDir()
    const extraFile = makeTarball(dir, "pendix-cli-linux-x64-0.9.0.tgz", {
      "package.json": JSON.stringify({
        name: "@pendix/cli-linux-x64",
        version: "0.9.0",
        files: ["bin/pendix"],
      }),
      "bin/pendix": "binary",
      "extra.txt": "should not be here",
    })
    expect(checkTarball(extraFile).ok).toBe(false)
    expect(checkTarball(extraFile).errors.join("\n")).toContain("extra.txt")

    const noFilesField = makeTarball(dir, "pendix-cli-linux-arm64-0.9.0.tgz", {
      "package.json": JSON.stringify({
        name: "@pendix/cli-linux-arm64",
        version: "0.9.0",
      }),
      "bin/pendix": "binary",
    })
    expect(checkTarball(noFilesField).ok).toBe(false)
    expect(checkTarball(noFilesField).errors.join("\n")).toContain("files")
  })

  test("accepts a tiny main pendix tarball with only launcher, package.json, README and LICENSE under 50 KB", () => {
    const dir = tempDir()
    const tgz = makeTarball(dir, "pendix-0.9.0.tgz", {
      "package.json": JSON.stringify({
        name: "pendix",
        version: "0.9.0",
        files: ["bin/pendix.exe", "postinstall.mjs", "README.md", "LICENSE"],
      }),
      "bin/pendix.exe": "echo fallback",
      "postinstall.mjs": "// launcher setup",
      "README.md": "# pendix\n",
      LICENSE: "MIT License\n",
    })

    const result = checkTarball(tgz)
    expect(result.ok).toBe(true)
    expect(result.packedBytes).toBeLessThan(50 * 1024)
  })

  test("fails the main pendix tarball if it exceeds 50 KB or contains unexpected files or misses README/LICENSE", () => {
    const dir = tempDir()
    const missingReadme = makeTarball(dir, "pendix-missing.tgz", {
      "package.json": JSON.stringify({
        name: "pendix",
        version: "0.9.0",
        files: ["bin/pendix.exe", "postinstall.mjs"],
      }),
      "bin/pendix.exe": "echo fallback",
      "postinstall.mjs": "// launcher setup",
    })
    expect(checkTarball(missingReadme).ok).toBe(false)

    // Incompressible random bytes > 50 KB packed
    const bigRandom = Buffer.alloc(65 * 1024)
    crypto.getRandomValues(bigRandom)
    const tooBig = makeTarball(dir, "pendix-big.tgz", {
      "package.json": JSON.stringify({
        name: "pendix",
        version: "0.9.0",
        files: ["bin/pendix.exe", "postinstall.mjs", "README.md", "LICENSE"],
      }),
      "bin/pendix.exe": bigRandom,
      "postinstall.mjs": "// launcher setup",
      "README.md": "# pendix\n",
      LICENSE: "MIT License\n",
    })
    const bigResult = checkTarball(tooBig)
    expect(bigResult.ok).toBe(false)
    expect(bigResult.errors.join("\n")).toContain("50 KB")
  })

  test("checks an entire directory of tarballs", () => {
    const dir = tempDir()
    makeTarball(dir, "pendix-cli-linux-x64-0.9.0.tgz", {
      "package.json": JSON.stringify({
        name: "@pendix/cli-linux-x64",
        version: "0.9.0",
        files: ["bin/pendix"],
      }),
      "bin/pendix": "binary",
    })
    makeTarball(dir, "pendix-0.9.0.tgz", {
      "package.json": JSON.stringify({
        name: "pendix",
        version: "0.9.0",
        files: ["bin/pendix.exe", "postinstall.mjs", "README.md", "LICENSE"],
      }),
      "bin/pendix.exe": "echo fallback",
      "postinstall.mjs": "// launcher",
      "README.md": "# pendix\n",
      LICENSE: "MIT\n",
    })

    const summary = checkTarballDirectory(dir)
    expect(summary.ok).toBe(true)
    expect(summary.results).toHaveLength(2)
  })
})
