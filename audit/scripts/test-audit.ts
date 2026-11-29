import { existsSync, mkdirSync, symlinkSync } from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"

const ROOT = path.resolve(import.meta.dirname, "../..")

function ensureLink(linkPath: string, targetPath: string) {
  if (existsSync(linkPath)) return
  mkdirSync(path.dirname(linkPath), { recursive: true })
  symlinkSync(path.relative(path.dirname(linkPath), targetPath), linkPath, "dir")
}

ensureLink(path.join(ROOT, "node_modules/@playwright/test"), path.join(ROOT, "apps/web/node_modules/@playwright/test"))
ensureLink(path.join(ROOT, "node_modules/@axe-core/playwright"), path.join(ROOT, "apps/web/node_modules/@axe-core/playwright"))

function run(command: string, args: string[], cwd = ROOT) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: "inherit", env: process.env })
    child.on("error", reject)
    child.on("exit", (code) => resolve(code ?? 1))
  })
}

const vitest = path.join(ROOT, "apps/cloud/node_modules/.bin/vitest")
const playwright = path.join(ROOT, "apps/web/node_modules/.bin/playwright")

const vitestCode = await run(vitest, ["run", "--config", "audit/vitest.config.ts"])
console.log(`\naudit vitest exit: ${vitestCode}`)

const playwrightCode = await run(playwright, ["test", "--config", "audit/playwright.config.ts"])
console.log(`\naudit playwright exit: ${playwrightCode}`)

process.exit(vitestCode === 0 && playwrightCode === 0 ? 0 : 1)
