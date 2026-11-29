import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, test } from "bun:test"
import { findLatestRecentSessionId } from "../src/pendix-auth/session-end"

const dirs: string[] = []
async function temp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pendix-session-end-"))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

async function writeSession(dataDir: string, id: string, includePrompt: boolean) {
  const sessions = path.join(dataDir, "sessions")
  await mkdir(sessions, { recursive: true })
  const records = [
    {
      type: "start",
      session_id: id,
      time: "2026-11-26T10:00:00.000Z",
      project_name: "app",
      provider: "google",
      model: "gemini-2.5-pro",
      teach_mode: false,
    },
    ...(includePrompt
      ? [
          {
            type: "prompt",
            session_id: id,
            time: "2026-11-26T10:00:01.000Z",
            text: "Update src/app.ts",
            files: ["src/app.ts"],
          },
        ]
      : []),
  ]
  await writeFile(path.join(sessions, `${id}.jsonl`), `${records.map((record) => JSON.stringify(record)).join("\n")}\n`)
}

describe("session end grading prompt", () => {
  test("finds the newest recent session with a prompt and skips uploaded or empty sessions", async () => {
    const dataDir = await temp()
    await writeSession(dataDir, "old", true)
    await writeSession(dataDir, "empty", false)
    await writeSession(dataDir, "uploaded", true)
    await writeSession(dataDir, "recent", true)
    const startedAt = Date.now() - 10_000
    const id = await findLatestRecentSessionId(dataDir, startedAt, new Set(["uploaded"]))
    expect(id).toBe("recent")
  })

  test("returns undefined when there is no session directory", async () => {
    expect(await findLatestRecentSessionId(await temp(), Date.now(), new Set())).toBeUndefined()
  })
})
