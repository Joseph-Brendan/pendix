import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, describe, expect, test } from "bun:test"

const root = path.resolve(import.meta.dir, "..")
const installScript = path.join(root, "scripts", "install.sh")
const dirs: string[] = []

function tempDir(prefix = "pendix-install-test-"): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(directory)
  return directory
}

afterAll(() => {
  for (const directory of dirs) rmSync(directory, { recursive: true, force: true })
})

function currentTarget(): string {
  const os = process.platform === "darwin" ? "darwin" : "linux"
  const arch = process.arch === "arm64" ? "arm64" : "x64"
  return `${os}-${arch}`
}

function fakeRelease(
  input: { readonly corruptChecksum?: boolean; readonly target?: string } = {},
): string {
  const directory = tempDir("pendix-fake-release-")
  const binary = path.join(directory, "pendix")
  writeFileSync(binary, "#!/bin/sh\nprintf 'pendix 9.9.9\\n'\n")
  chmodSync(binary, 0o755)

  const target = input.target ?? currentTarget()
  const extension = target.startsWith("linux-") ? "tar.gz" : "zip"
  const archiveName = `pendix-${target}.${extension}`
  const archive = path.join(directory, archiveName)
  if (extension === "tar.gz") {
    const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", directory, "pendix"])
    if (tar.exitCode !== 0) throw new Error(tar.stderr.toString())
  } else {
    const zip = Bun.spawnSync(["zip", "-q", archive, "pendix"], { cwd: directory })
    if (zip.exitCode !== 0) throw new Error(zip.stderr.toString())
  }
  rmSync(binary)

  const hash = createHash("sha256").update(readFileSync(archive)).digest("hex")
  writeFileSync(
    path.join(directory, "SHA256SUMS"),
    `${input.corruptChecksum ? "0".repeat(64) : hash}  ${archiveName}\n`,
  )
  return directory
}

function install(home: string, release: string, extraEnv: Record<string, string> = {}) {
  return Bun.spawnSync(["bash", installScript, "--version", "9.9.9"], {
    env: {
      ...process.env,
      HOME: home,
      SHELL: "/bin/bash",
      PENDIX_INSTALL_DIR: path.join(home, ".pendix", "bin"),
      PENDIX_RELEASE_BASE_URL: `file://${release}`,
      ...extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
}

function dockerAvailable(): boolean {
  const result = Bun.spawnSync(["docker", "info"], { stdout: "pipe", stderr: "pipe" })
  return result.exitCode === 0
}

function dockerTarget(): string {
  const result = Bun.spawnSync(["docker", "info", "--format", "{{.Architecture}}"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const architecture = result.stdout.toString().trim()
  return `linux-${architecture === "aarch64" || architecture === "arm64" ? "arm64" : "x64"}`
}

describe("scripts/install.sh", () => {
  test("installs from a local fake release and pendix --version works", () => {
    const home = tempDir()
    const release = fakeRelease()
    const result = install(home, release)

    expect(result.stderr.toString()).not.toContain("Error")
    expect(result.exitCode).toBe(0)
    const binary = path.join(home, ".pendix", "bin", "pendix")
    expect(existsSync(binary)).toBe(true)
    const version = Bun.spawnSync([binary, "--version"])
    expect(version.exitCode).toBe(0)
    expect(version.stdout.toString()).toContain("pendix 9.9.9")
    expect(result.stdout.toString()).toContain("Type pendix to start")
  })

  test("a checksum mismatch stops the install with a clear message and installs nothing", () => {
    const home = tempDir()
    const release = fakeRelease({ corruptChecksum: true })
    const result = install(home, release)

    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.toString()).toContain("Checksum mismatch")
    expect(existsSync(path.join(home, ".pendix", "bin", "pendix"))).toBe(false)
  })

  test("running install.sh twice adds PATH once", () => {
    const home = tempDir()
    const release = fakeRelease()
    expect(install(home, release).exitCode).toBe(0)
    expect(install(home, release).exitCode).toBe(0)

    const rc = readFileSync(path.join(home, ".bashrc"), "utf8")
    const pathLines = rc.split("\n").filter((line) => line.includes(path.join(home, ".pendix", "bin")))
    expect(pathLines).toHaveLength(1)
  })

  test.skipIf(!dockerAvailable())(
    "installs from a local fake release inside Ubuntu Docker and pendix --version works",
    () => {
      const release = fakeRelease({ target: dockerTarget() })
      const result = Bun.spawnSync(
        [
          "docker",
          "run",
          "--rm",
          "-v",
          `${release}:/release:ro`,
          "-v",
          `${installScript}:/install.sh:ro`,
          "ubuntu:24.04",
          "bash",
          "-lc",
          "apt-get update -qq && apt-get install -y -qq curl ca-certificates >/dev/null && PENDIX_RELEASE_BASE_URL=file:///release PENDIX_VERSION=9.9.9 HOME=/root SHELL=/bin/bash bash /install.sh --version 9.9.9 && /root/.pendix/bin/pendix --version",
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 300_000 },
      )

      expect(result.stderr.toString()).not.toContain("Checksum mismatch")
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toContain("pendix 9.9.9")
    },
    300_000,
  )
})
