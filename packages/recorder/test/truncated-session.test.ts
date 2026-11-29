import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { entitlementsFor } from "@pendix/shared/plans"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createRecorderStateStore,
  handleSessionEnd,
  readSessionRecords,
} from "../src/index.js"

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pendix-truncated-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true })
})

function validRecords(sessionId: string): string[] {
  return [
    JSON.stringify({
      type: "start",
      session_id: sessionId,
      time: "2026-11-26T10:00:00.000Z",
      project_name: "crash-app",
      provider: "google",
      model: "gemini-2.5-pro",
      teach_mode: false,
    }),
    JSON.stringify({
      type: "prompt",
      session_id: sessionId,
      time: "2026-11-26T10:00:01.000Z",
      text: "Add validation to src/crash.ts",
      files: ["src/crash.ts"],
    }),
  ]
}

function recorderState(dataDir: string) {
  const stateStore = createRecorderStateStore(dataDir)
  stateStore.save({
    ...stateStore.load(),
    grading_consent: {
      granted: true,
      version: "2026-01",
      granted_at: "2026-11-26T09:00:00.000Z",
      synced: true,
    },
  })
  return stateStore
}

describe("AUDIT crash-truncated JSON Lines sessions", () => {
  it("AUDIT-12: keeps every valid line, drops only the broken last line, logs the count, and still uploads", async () => {
    const dataDir = await tempDir()
    const sessionsDir = path.join(dataDir, "sessions")
    await mkdir(sessionsDir, { recursive: true })
    const sessionId = "audit-crashed-session"
    const filePath = path.join(sessionsDir, `${sessionId}.jsonl`)
    await writeFile(
      filePath,
      `${validRecords(sessionId).join("\n")}\n{"type":"turn","session_id":"${sessionId}","time":`,
      "utf8",
    )

    const warnings: string[] = []
    vi.spyOn(console, "warn").mockImplementation((message: unknown) => {
      warnings.push(String(message))
    })

    const records = await readSessionRecords(filePath)
    expect(records.length, "both complete records survive").toBe(2)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("Dropped 1 truncated final line")
    expect(warnings[0]).toContain("kept 2 valid records")

    const stateStore = recorderState(dataDir)
    let uploadedBody = ""
    const result = await handleSessionEnd({
      sessionId,
      projectKey: "crash-app",
      dataDir,
      stateStore,
      apiUrl: "http://127.0.0.1:3001",
      authToken: "pdx_dev_audit_token",
      account: {
        plan: "solo",
        credits: 0,
        entitlements: entitlementsFor("solo"),
      },
      now: () => new Date("2026-11-26T10:05:00.000Z").getTime(),
      fetchFn: async (_url, init) => {
        uploadedBody = String(init?.body ?? "")
        return Response.json({ id: "remote-crashed", status: "queued" }, { status: 201 })
      },
      sleep: async () => {},
    })

    expect(result.action).toBe("uploaded")
    expect(uploadedBody).toContain("src/crash.ts")
    expect(uploadedBody).not.toContain('"type":"turn"')
    expect(stateStore.load().upload_queue).toHaveLength(0)
  })

  it("AUDIT-12: a broken middle line keeps the session queued instead of dropping it", async () => {
    const dataDir = await tempDir()
    const sessionsDir = path.join(dataDir, "sessions")
    await mkdir(sessionsDir, { recursive: true })
    const sessionId = "audit-middle-break"
    const filePath = path.join(sessionsDir, `${sessionId}.jsonl`)
    const [start, prompt] = validRecords(sessionId)
    await writeFile(filePath, `${start}\n{"broken":\n${prompt}\n`, "utf8")

    const stateStore = recorderState(dataDir)
    let uploadCalled = false
    const result = await handleSessionEnd({
      sessionId,
      projectKey: "crash-app",
      dataDir,
      stateStore,
      apiUrl: "http://127.0.0.1:3001",
      authToken: "pdx_dev_audit_token",
      account: {
        plan: "solo",
        credits: 0,
        entitlements: entitlementsFor("solo"),
      },
      now: () => new Date("2026-11-26T10:05:00.000Z").getTime(),
      fetchFn: async () => {
        uploadCalled = true
        return Response.json({ id: "remote-broken" }, { status: 201 })
      },
      sleep: async () => {},
    })

    expect(uploadCalled).toBe(false)
    expect(result.action).toBe("queued")
    expect(stateStore.load().upload_queue.some((item) => item.local_session_id === sessionId)).toBe(true)
    expect(stateStore.load().upload_queue.find((item) => item.local_session_id === sessionId)?.attempts).toBe(1)
  })
})
