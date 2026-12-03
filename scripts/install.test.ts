import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, describe, expect, test } from "bun:test"

const root = path.resolve(import.meta.dir, "..")
const installScript = path.join(root, "scripts", "install.sh")
const installPs1Script = path.join(root, "scripts", "install.ps1")
const dirs: string[] = []
const servers: Array<{ stop: (closeActiveConnections?: boolean) => void }> = []

function tempDir(prefix = "pendix-install-test-"): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(directory)
  return directory
}

afterAll(() => {
  for (const server of servers) server.stop(true)
  for (const directory of dirs) rmSync(directory, { recursive: true, force: true })
})

function currentTarget(): string {
  const osName = process.platform === "darwin" ? "darwin" : "linux"
  const arch = process.arch === "arm64" ? "arm64" : "x64"
  return `${osName}-${arch}`
}

function fakeRelease(
  input: { readonly corruptChecksum?: boolean; readonly target?: string; readonly version?: string } = {},
): string {
  const directory = tempDir("pendix-fake-release-")
  const version = input.version ?? "9.9.9"
  const binary = path.join(directory, "pendix")
  writeFileSync(binary, `#!/bin/sh\nprintf 'pendix ${version}\\n'\n`)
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

function buildEnv(
  home: string,
  release: string | undefined,
  extraEnv: Record<string, string | undefined> = {},
): Record<string, string> {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    SHELL: "/bin/bash",
    PENDIX_INSTALL_DIR: path.join(home, ".pendix", "bin"),
    ...(release ? { PENDIX_RELEASE_BASE_URL: `file://${release}` } : {}),
    ...extraEnv,
  }
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined) clean[key] = value
  }
  return clean
}

function install(
  home: string,
  release: string | undefined,
  extraEnv: Record<string, string | undefined> = {},
  args: readonly string[] = ["--version", "9.9.9"],
) {
  return Bun.spawnSync(["bash", installScript, ...args], {
    env: buildEnv(home, release, extraEnv),
    stdout: "pipe",
    stderr: "pipe",
  })
}

async function installAsync(
  home: string,
  release: string | undefined,
  extraEnv: Record<string, string | undefined> = {},
  args: readonly string[] = ["--version", "9.9.9"],
) {
  const proc = Bun.spawn(["bash", installScript, ...args], {
    env: buildEnv(home, release, extraEnv),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { exitCode, stdout, stderr }
}

function runInPty(
  args: readonly string[],
  env: Record<string, string>,
): { readonly exitCode: number; readonly output: string } {
  const py = [
    "import os, pty, select, subprocess, sys",
    "master, slave = pty.openpty()",
    "proc = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, close_fds=True)",
    "os.close(slave)",
    "chunks = []",
    "while True:",
    "    r, _, _ = select.select([master], [], [], 0.2)",
    "    if r:",
    "        try:",
    "            data = os.read(master, 4096)",
    "            if not data: break",
    "            chunks.append(data)",
    "        except OSError:",
    "            break",
    "    elif proc.poll() is not None:",
    "        break",
    "os.close(master)",
    "code = proc.wait()",
    "sys.stdout.buffer.write(b''.join(chunks))",
    "sys.exit(code)",
  ].join("\n")

  const result = Bun.spawnSync(["python3", "-c", py, ...args], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    exitCode: result.exitCode,
    output: result.stdout.toString(),
  }
}

function startFakeGithubReleasesServer(releases: unknown, pretty = false): string {
  const body = JSON.stringify(releases, null, pretty ? 2 : undefined)
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    },
  })
  servers.push(server)
  return `http://127.0.0.1:${server.port}/repos/Joseph-Brendan/pendix/releases`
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

  test("colour codes never appear as raw text when output is not a terminal", () => {
    const home = tempDir()
    const okRelease = fakeRelease()
    const ok = install(home, okRelease, { NO_COLOR: undefined })
    expect(ok.exitCode).toBe(0)
    expect(ok.stdout.toString()).not.toContain("\\033")
    expect(ok.stdout.toString()).not.toContain("\x1b[")
    expect(ok.stderr.toString()).not.toContain("\\033")
    expect(ok.stderr.toString()).not.toContain("\x1b[")

    const badRelease = fakeRelease({ corruptChecksum: true })
    const failed = install(tempDir(), badRelease, { NO_COLOR: undefined })
    expect(failed.exitCode).not.toBe(0)
    expect(failed.stderr.toString()).toContain("Error:")
    expect(failed.stderr.toString()).not.toContain("\\033")
    expect(failed.stderr.toString()).not.toContain("\x1b[")
  })

  test("colour codes are suppressed in a real terminal when NO_COLOR is set, and use real ESC bytes when allowed", () => {
    const release = fakeRelease()
    const withNoColor = runInPty(
      ["bash", installScript, "--version", "9.9.9"],
      buildEnv(tempDir(), release, { NO_COLOR: "1", TERM: "xterm-256color" }),
    )
    expect(withNoColor.exitCode).toBe(0)
    expect(withNoColor.output).not.toContain("\\033")
    expect(withNoColor.output).not.toContain("\x1b[")

    const errorWithNoColor = runInPty(
      ["bash", installScript, "--bad-flag"],
      buildEnv(tempDir(), release, { NO_COLOR: "1", TERM: "xterm-256color" }),
    )
    expect(errorWithNoColor.exitCode).not.toBe(0)
    expect(errorWithNoColor.output).toContain("Error:")
    expect(errorWithNoColor.output).not.toContain("\\033")
    expect(errorWithNoColor.output).not.toContain("\x1b[")

    const withColor = runInPty(
      ["bash", installScript, "--version", "9.9.9"],
      buildEnv(tempDir(), release, { NO_COLOR: undefined, TERM: "xterm-256color" }),
    )
    expect(withColor.exitCode).toBe(0)
    expect(withColor.output).not.toContain("\\033")
    expect(withColor.output).toContain("\x1b[0;2m")
    expect(withColor.output).toContain("\x1b[0m")

    const errorWithColor = runInPty(
      ["bash", installScript, "--bad-flag"],
      buildEnv(tempDir(), release, { NO_COLOR: undefined, TERM: "xterm-256color" }),
    )
    expect(errorWithColor.exitCode).not.toBe(0)
    expect(errorWithColor.output).not.toContain("\\033")
    expect(errorWithColor.output).toContain("\x1b[0;31mError:")
  })

  test("falls back to GitHub Releases API and picks newest pre-release with test release note when only pre-releases exist", async () => {
    const githubUrl = startFakeGithubReleasesServer(
      [
        {
          tag_name: "v0.9.0-rc.5",
          draft: true,
          prerelease: true,
          author: { login: "bot" },
          assets: [{ name: "pendix-darwin-arm64.zip" }],
        },
        {
          tag_name: "v0.9.0-rc.4",
          draft: false,
          prerelease: true,
          author: { login: "bot" },
          assets: [{ name: "pendix-darwin-arm64.zip" }],
        },
        {
          tag_name: "v0.9.0-rc.3",
          draft: false,
          prerelease: true,
        },
      ],
      true,
    )

    const home = tempDir()
    const release = fakeRelease({ version: "0.9.0-rc.4" })
    const result = await installAsync(
      home,
      release,
      {
        PENDIX_VERSION: undefined,
        PENDIX_RELEASES_URL: "http://127.0.0.1:1/releases/latest",
        PENDIX_GITHUB_RELEASES_URL: githubUrl,
      },
      [],
    )

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("Installing Pendix 0.9.0-rc.4")
    expect(result.stdout.toLowerCase()).toContain("test release")
    const binary = path.join(home, ".pendix", "bin", "pendix")
    expect(Bun.spawnSync([binary, "--version"]).stdout.toString()).toContain("pendix 0.9.0-rc.4")
  })

  test("falls back to GitHub Releases API and picks latest non-pre-release when a stable release exists", async () => {
    const githubUrl = startFakeGithubReleasesServer(
      [
        {
          tag_name: "v2.0.0",
          draft: true,
          prerelease: false,
        },
        {
          tag_name: "v1.1.0-rc.1",
          draft: false,
          prerelease: true,
          author: { login: "bot", type: "User" },
          assets: [{ name: "pendix-linux-x64.tar.gz", state: "uploaded" }],
        },
        {
          prerelease: false,
          draft: false,
          tag_name: "v1.0.0",
          author: { login: "bot" },
        },
        {
          tag_name: "v0.9.0-rc.4",
          draft: false,
          prerelease: true,
        },
      ],
      false,
    )

    const home = tempDir()
    const release = fakeRelease({ version: "1.0.0" })
    const result = await installAsync(
      home,
      release,
      {
        PENDIX_VERSION: undefined,
        PENDIX_RELEASES_URL: "http://127.0.0.1:1/releases/latest",
        PENDIX_GITHUB_RELEASES_URL: githubUrl,
      },
      [],
    )

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("Installing Pendix 1.0.0")
    expect(result.stdout.toLowerCase()).not.toContain("test release")
    const binary = path.join(home, ".pendix", "bin", "pendix")
    expect(Bun.spawnSync([binary, "--version"]).stdout.toString()).toContain("pendix 1.0.0")
  })

  test("accepts a bare first version argument (including bash -s -- <version>) as well as --version", () => {
    const release = fakeRelease({ version: "0.9.0-rc.4" })

    const homeBare = tempDir()
    const bareResult = install(homeBare, release, { PENDIX_VERSION: "0.0.1" }, ["0.9.0-rc.4"])
    expect(bareResult.exitCode).toBe(0)
    expect(bareResult.stdout.toString()).toContain("Installing Pendix 0.9.0-rc.4")
    expect(existsSync(path.join(homeBare, ".pendix", "bin", "pendix"))).toBe(true)

    const homePiped = tempDir()
    const pipedResult = Bun.spawnSync(["bash", "-s", "--", "0.9.0-rc.4", "--no-modify-path"], {
      stdin: readFileSync(installScript),
      env: buildEnv(homePiped, release, { PENDIX_VERSION: undefined }),
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(pipedResult.exitCode).toBe(0)
    expect(pipedResult.stdout.toString()).toContain("Installing Pendix 0.9.0-rc.4")
    expect(existsSync(path.join(homePiped, ".pendix", "bin", "pendix"))).toBe(true)

    const homeFlag = tempDir()
    const flagResult = install(homeFlag, release, { PENDIX_VERSION: undefined }, ["--version", "0.9.0-rc.4"])
    expect(flagResult.exitCode).toBe(0)
    expect(flagResult.stdout.toString()).toContain("Installing Pendix 0.9.0-rc.4")
  })

  test("scripts/install.ps1 avoids raw ANSI escapes and supports GitHub Releases fallback and positional version", () => {
    const ps1 = readFileSync(installPs1Script, "utf8")
    expect(ps1).not.toContain("\\033")
    expect(ps1).toContain("Position = 0")
    expect(ps1).toContain("https://api.github.com/repos/Joseph-Brendan/pendix/releases")
    expect(ps1.toLowerCase()).toContain("test release")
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
          "apt-get update -qq && apt-get install -y -qq curl ca-certificates >/dev/null && PENDIX_RELEASE_BASE_URL=file:///release HOME=/root SHELL=/bin/bash bash /install.sh 9.9.9 && /root/.pendix/bin/pendix --version",
        ],
        { stdout: "pipe", stderr: "pipe", timeout: 300_000 },
      )

      expect(result.stderr.toString()).not.toContain("Checksum mismatch")
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toContain("pendix 9.9.9")
      expect(result.stdout.toString()).not.toContain("\\033")
    },
    300_000,
  )
})
