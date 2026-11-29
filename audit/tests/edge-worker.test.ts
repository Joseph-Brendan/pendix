import { readFileSync } from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FakeModel } from "../../packages/grader/src/fake-model.js"
import { insertCreditEntry } from "../../apps/cloud/src/credits.js"
import { claimNextJob } from "../../apps/cloud/src/jobs/queue.js"
import { GRADE_SESSION_JOB_KIND, processNextGradeJob } from "../../apps/cloud/src/jobs/grade-worker.js"
import {
  createActiveAdult,
  createAuditCloud,
  grantGradingConsent,
  sessionUploadBody,
  type AuditCloud,
} from "./helpers/cloud.js"

const ROOT = path.resolve(import.meta.dirname, "../..")

describe("AUDIT worker durability and scheduled jobs", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => new Date("2026-11-26T12:00:00.000Z").getTime() })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("AUDIT-10: a job claimed by a worker that dies is retried after its lease expires", async () => {
    const user = await createActiveAdult(cloud)
    await grantGradingConsent(cloud, user.cookie)
    await insertCreditEntry(cloud.db, {
      userId: user.userId,
      amount: 1,
      reason: "purchase",
      referenceId: "audit-worker-crash",
    })
    const upload = await cloud.app.request("/sessions", {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: sessionUploadBody({ sessionId: "audit-worker-crash" }),
    })
    expect(upload.status).toBe(201)

    const claimed = await claimNextJob(cloud.db, GRADE_SESSION_JOB_KIND, new Date("2026-11-26T12:01:00.000Z"))
    expect(claimed?.status).toBe("running")

    // The worker dies here. Ten minutes later another worker polls the queue.
    const recovered = await processNextGradeJob({
      db: cloud.db,
      mailer: cloud.mailer,
      webUrl: "https://app.pendix.dev",
      now: () => new Date("2026-11-26T12:11:00.000Z").getTime(),
      modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
    })

    expect(recovered, "a dead worker's job must not stay running forever").not.toBeNull()
  })

  it("AUDIT-11: the worker process schedules the birthday and grace-expiry jobs", () => {
    const worker = readFileSync(path.join(ROOT, "apps/cloud/src/worker.ts"), "utf8")
    expect(worker).toContain("runBirthdayPromotionJob")
    expect(worker).toContain("expireGraceSubscriptions")
  })
})
