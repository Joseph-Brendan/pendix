import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createRecorderStateStore, type QueuedSessionUpload } from "../src/index.js"

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pendix-two-windows-"))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

function queued(id: string): QueuedSessionUpload {
  return {
    local_session_id: id,
    project_key: "shared-project",
    queued_at: "2026-11-26T10:00:00.000Z",
    attempts: 0,
  }
}

describe("C5 two Pendix windows on one project", () => {
  it("keeps both windows' queued sessions and removes only the caller's own", async () => {
    const dir = await tempDir()
    const windowA = createRecorderStateStore(dir)
    const windowB = createRecorderStateStore(dir)

    windowA.save({ ...windowA.load(), upload_queue: [queued("session-a")] })
    const seenByB = windowB.load()
    windowB.save({ ...seenByB, upload_queue: [...seenByB.upload_queue, queued("session-b")] })

    const openedLater = createRecorderStateStore(dir).load()
    expect(openedLater.upload_queue.map((item) => item.local_session_id).sort()).toEqual([
      "session-a",
      "session-b",
    ])

    // Window A uploads its own session after seeing the merged queue.
    const seenByA = windowA.load()
    windowA.save({
      ...seenByA,
      upload_queue: seenByA.upload_queue.filter((item) => item.local_session_id !== "session-a"),
    })

    const afterUpload = createRecorderStateStore(dir).load()
    expect(afterUpload.upload_queue.map((item) => item.local_session_id)).toEqual(["session-b"])
  })

  it("keeps another window's consent and uploaded metadata", async () => {
    const dir = await tempDir()
    const windowA = createRecorderStateStore(dir)
    const windowB = createRecorderStateStore(dir)

    windowA.save({
      ...windowA.load(),
      grading_consent: {
        granted: true,
        version: "2026-01",
        granted_at: "2026-11-26T09:00:00.000Z",
        synced: true,
      },
    })
    windowB.save({
      ...windowB.load(),
      uploaded_sessions: {
        "session-b": {
          remote_id: "remote-b",
          uploaded_at: "2026-11-26T10:00:00.000Z",
          status: "queued",
        },
      },
    })

    const merged = createRecorderStateStore(dir).load()
    expect(merged.grading_consent?.granted).toBe(true)
    expect(merged.uploaded_sessions["session-b"]?.remote_id).toBe("remote-b")
  })
})
