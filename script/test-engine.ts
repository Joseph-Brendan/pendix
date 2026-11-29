import { spawnSync } from "node:child_process"
import path from "node:path"

// Known upstream failures, documented in docs/known-upstream-failures.md. Bun has no exclude flag, so a negative
// lookahead runs every test except these names. Keep the list in sync with that file.
const KNOWN_UPSTREAM_FAILURES = [
  "conditional substitutions respect once",
  "conditional substitutions respect always",
  "bash: printf '%s' \"$(probe() case value in value",
  "a page whose process ends is logged once",
  "paints per-character generator colors over the parent background",
]

const pattern = `^(?!.*(?:${KNOWN_UPSTREAM_FAILURES.map(escapeRegExp).join("|")}))`

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const root = path.resolve(import.meta.dirname, "..")
const packages = ["packages/core", "packages/gui-plugins", "packages/tui"]

for (const pkg of packages) {
  console.log(`\nRunning ${pkg} without ${KNOWN_UPSTREAM_FAILURES.length} known upstream failures...`)
  const result = spawnSync("bun", ["run", "--cwd", pkg, "test", "--test-name-pattern", pattern], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}
