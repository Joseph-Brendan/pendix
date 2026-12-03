import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { checkForUpdate, UPDATE_NOTICE } from "./update-check"

function tempState(): { directory: string; file: string } {
  const directory = mkdtempSync(path.join(os.tmpdir(), "pendix-update-check-"))
  return { directory, file: path.join(directory, "update-check.json") }
}

describe("daily update check", () => {
  test("shows the notice for a newer version", async () => {
    const state = tempState()
    let calls = 0
    try {
      const result = await checkForUpdate({
        currentVersion: "1.2.3",
        stateFile: state.file,
        now: () => Date.parse("2026-12-03T10:00:00Z"),
        fetchFn: async () => {
          calls += 1
          return Response.json({ version: "1.2.4" })
        },
        url: "https://api.pendix.dev/releases/latest",
      })

      expect(result.skipped).toBe(false)
      expect(result.latest?.version).toBe("1.2.4")
      expect(result.notice).toBe(UPDATE_NOTICE)
      expect(UPDATE_NOTICE).toBe("Update available: run pendix upgrade")
      expect(calls).toBe(1)
      expect(JSON.parse(readFileSync(state.file, "utf8")).checked_at).toBe(Date.parse("2026-12-03T10:00:00Z"))
    } finally {
      rmSync(state.directory, { recursive: true, force: true })
    }
  })

  test("skips the check when it already ran within a day", async () => {
    const state = tempState()
    let calls = 0
    try {
      const fetchFn = async () => {
        calls += 1
        return Response.json({ version: "1.2.4" })
      }
      await checkForUpdate({
        currentVersion: "1.2.3",
        stateFile: state.file,
        now: () => Date.parse("2026-12-03T10:00:00Z"),
        fetchFn,
        url: "https://api.pendix.dev/releases/latest",
      })
      const second = await checkForUpdate({
        currentVersion: "1.2.3",
        stateFile: state.file,
        now: () => Date.parse("2026-12-03T22:00:00Z"),
        fetchFn,
        url: "https://api.pendix.dev/releases/latest",
      })
      expect(second.skipped).toBe(true)
      expect(calls).toBe(1)

      const third = await checkForUpdate({
        currentVersion: "1.2.3",
        stateFile: state.file,
        now: () => Date.parse("2026-12-04T10:00:01Z"),
        fetchFn,
        url: "https://api.pendix.dev/releases/latest",
      })
      expect(third.skipped).toBe(false)
      expect(calls).toBe(2)
    } finally {
      rmSync(state.directory, { recursive: true, force: true })
    }
  })

  test("does not show a notice when the current version is latest", async () => {
    const state = tempState()
    try {
      const result = await checkForUpdate({
        currentVersion: "1.2.3",
        stateFile: state.file,
        now: () => Date.parse("2026-12-03T10:00:00Z"),
        fetchFn: async () => Response.json({ version: "v1.2.3" }),
        url: "https://api.pendix.dev/releases/latest",
      })
      expect(result.notice).toBeUndefined()
    } finally {
      rmSync(state.directory, { recursive: true, force: true })
    }
  })
})
