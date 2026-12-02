import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { runTests } from "@vscode/test-electron"

const FAKE_BINARY = `#!/usr/bin/env node
const fs = require("node:fs")
const path = require("node:path")
const dir = process.env.PENDIX_FAKE_DIR
const log = process.env.PENDIX_FAKE_LOG
const args = process.argv.slice(2)
if (log) fs.appendFileSync(log, args.length > 0 ? args.join(" ") + "\\n" : "terminal\\n")
if (args[0] === "--version") {
  process.stdout.write("pendix 9.9.9\\n")
  process.exit(0)
}
if (args[0] === "whoami") {
  process.stdout.write(fs.readFileSync(path.join(dir, "whoami.json"), "utf8"))
  process.exit(0)
}
if (args[0] === "sessions") {
  process.stdout.write(fs.readFileSync(path.join(dir, "sessions.json"), "utf8"))
  process.exit(0)
}
process.exit(0)
`

function vscodeExecutable(): string | undefined {
  const candidates = [
    process.env.VSCODE_EXECUTABLE_PATH,
    "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
  ].filter((value): value is string => Boolean(value))
  return candidates.find((candidate) => existsSync(candidate))
}

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, "../..")
  const extensionTestsPath = path.resolve(__dirname, "./suite/index.js")
  const workspacePath = path.resolve(extensionDevelopmentPath, "test/fixtures/workspace")
  const fakeDir = mkdtempSync(path.join(os.tmpdir(), "pendix-vscode-test-"))
  const binDir = path.join(fakeDir, "bin")
  const logPath = path.join(fakeDir, "calls.log")
  mkdirSync(binDir)

  if (process.platform === "win32") {
    const scriptPath = path.join(binDir, "pendix.js")
    writeFileSync(scriptPath, FAKE_BINARY)
    writeFileSync(path.join(binDir, "pendix.cmd"), `@echo off\r\nnode "%~dp0pendix.js" %*\r\n`)
  } else {
    const scriptPath = path.join(binDir, "pendix")
    writeFileSync(scriptPath, FAKE_BINARY)
    chmodSync(scriptPath, 0o755)
  }

  writeFileSync(
    path.join(fakeDir, "whoami.json"),
    `${JSON.stringify({
      signed_in: true,
      offline: false,
      id: "user-1",
      display_name: "Tomi Teen",
      plan: "solo",
      credits: 7,
      account_kind: "teen",
      teach_lock: "none",
      entitlements: {},
    })}\n`,
  )
  writeFileSync(
    path.join(fakeDir, "sessions.json"),
    `${JSON.stringify({
      sessions: [5, 4, 3, 2, 1].map((score) => ({
        id: `s${score}`,
        project: `Project ${score}`,
        status: "graded",
        score,
        reportEmailed: false,
        time: new Date(Date.now() - score * 1000).toISOString(),
      })),
    })}\n`,
  )

  const env = {
    ...process.env,
    PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
    PENDIX_FAKE_DIR: fakeDir,
    PENDIX_FAKE_LOG: logPath,
  }

  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      vscodeExecutablePath: vscodeExecutable(),
      launchArgs: [workspacePath, "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes"],
      extensionTestsEnv: env,
    })
  } finally {
    rmSync(fakeDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
