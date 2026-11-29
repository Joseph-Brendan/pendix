import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createRecorderStateStore, handleSessionEnd } from "../../packages/recorder/src/index.js"
import { createAuditCloud, type AuditCloud } from "./helpers/cloud.js"

describe("AUDIT upload consent and idempotency", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => new Date("2026-11-26T12:00:00.000Z").getTime() })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("AUDIT-12: a crash-truncated JSONL file is repaired or kept queued, never dropped", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "audit-truncated-session-"))
    try {
      const sessionsDir = path.join(dataDir, "sessions")
      await mkdir(sessionsDir, { recursive: true })
      const filePath = path.join(sessionsDir, "audit-crashed-session.jsonl")
      const valid = [
        JSON.stringify({
          type: "start",
          session_id: "audit-crashed-session",
          time: "2026-11-26T10:00:00.000Z",
          project_name: "crashed-app",
          provider: "google",
          model: "gemini-2.5-pro",
          teach_mode: false,
        }),
        JSON.stringify({
          type: "prompt",
          session_id: "audit-crashed-session",
          time: "2026-11-26T10:00:01.000Z",
          text: "Add validation to src/crashed.ts",
          files: ["src/crashed.ts"],
        }),
      ].join("\n")
      await writeFile(filePath, `${valid}\n{"type":"turn","session_id":"audit-crashed-session","time":`, "utf8")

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

      let uploadCalled = false
      const result = await handleSessionEnd({
        sessionId: "audit-crashed-session",
        projectKey: "crashed-app",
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
          return Response.json({ id: "remote-crashed", status: "queued" }, { status: 201 })
        },
        sleep: async () => {},
      })

      expect(uploadCalled || result.action === "queued", "the valid prefix should still be uploadable").toBe(true)
      expect(result.action).not.toBe("rejected")
      expect(stateStore.load().upload_queue.some((item) => item.local_session_id === "audit-crashed-session")).toBe(
        result.action === "queued",
      )
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
