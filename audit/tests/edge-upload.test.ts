import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { entitlementsFor } from "../../packages/shared/src/plans.js"
import { createRecorderStateStore, handleSessionEnd } from "../../packages/recorder/src/index.js"
import { schema } from "../../apps/cloud/src/db/schema.js"
import { insertCreditEntry } from "../../apps/cloud/src/credits.js"
import {
  createActiveAdult,
  createAuditCloud,
  grantGradingConsent,
  sessionUploadBody,
  type AuditCloud,
} from "./helpers/cloud.js"

describe("AUDIT upload consent and idempotency", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => new Date("2026-11-26T12:00:00.000Z").getTime() })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("AUDIT-4: retrying the same local session must not create a second session or charge again", async () => {
    const user = await createActiveAdult(cloud)
    await grantGradingConsent(cloud, user.cookie)
    await insertCreditEntry(cloud.db, {
      userId: user.userId,
      amount: 3,
      reason: "purchase",
      referenceId: "audit-pack-3",
    })

    const body = sessionUploadBody({ sessionId: "audit-same-local-session" })
    const first = await cloud.app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body,
    })
    expect(first.status).toBe(201)

    const second = await cloud.app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body,
    })

    expect(second.status, "same local_session_id must be idempotent").toBe(409)
    const rows = await cloud.db.select().from(schema.sessions).where(eq(schema.sessions.user_id, user.userId))
    expect(rows, "one local session must produce one cloud session").toHaveLength(1)
    const balance = await cloud.db
      .select({ id: schema.creditLedger.id })
      .from(schema.creditLedger)
      .where(eq(schema.creditLedger.user_id, user.userId))
    expect(balance.length).toBe(2) // purchase + exactly one session charge
  })

  it("C7: exactly 2 MB is accepted and 2 MB plus one byte is rejected", async () => {
    const user = await createActiveAdult(cloud)
    await grantGradingConsent(cloud, user.cookie)
    await insertCreditEntry(cloud.db, { userId: user.userId, amount: 3, reason: "purchase", referenceId: "audit-2mb" })
    const base = JSON.parse(sessionUploadBody({ sessionId: "audit-2mb" })) as {
      records: Array<{ type: string; text?: string }>
    }
    const prompt = base.records.find((record) => record.type === "prompt")!
    const baseText = JSON.stringify(base)
    const limit = 2 * 1024 * 1024
    const diff = limit - Buffer.byteLength(baseText, "utf8")
    expect(diff).toBeGreaterThan(0)
    prompt.text = `${prompt.text}${"a".repeat(diff)}`
    const exact = JSON.stringify(base)
    expect(Buffer.byteLength(exact, "utf8")).toBe(limit)
    const accepted = await cloud.app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: exact,
    })
    expect(accepted.status).toBe(201)

    prompt.text = `${prompt.text}b`
    const over = JSON.stringify(base)
    expect(Buffer.byteLength(over, "utf8")).toBe(limit + 1)
    const rejected = await cloud.app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: over,
    })
    expect(rejected.status).toBe(413)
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
