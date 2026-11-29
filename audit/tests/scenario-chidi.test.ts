import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FakeModel } from "../../packages/grader/src/fake-model.js"
import { syncFlutterwavePlans } from "../../apps/cloud/src/billing/plans-sync.js"
import { getCreditBalance } from "../../apps/cloud/src/credits.js"
import { schema } from "../../apps/cloud/src/db/schema.js"
import { processNextGradeJob } from "../../apps/cloud/src/jobs/grade-worker.js"
import { runWeeklyAssessmentScheduler } from "../../apps/cloud/src/jobs/weekly-assessments.js"
import {
  createAuditCloud,
  extractCookie,
  extractVerifyUrl,
  grantGradingConsent,
  sessionUploadBody,
  signIn,
  signUpAdult,
  uniqueEmail,
  verifyEmail,
  type AuditCloud,
} from "./helpers/cloud.js"

describe("F: Chidi end-to-end scenario", () => {
  let cloud: AuditCloud
  let clock = new Date("2026-11-26T10:00:00.000Z").getTime()
  let current: Awaited<ReturnType<typeof signUpAdult>>
  let deviceToken = ""
  let firstSessionId = ""

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => clock })
    await syncFlutterwavePlans({ db: cloud.db, flutterwave: cloud.flutterwave })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("adult signs up, codes for free, buys credits, grades, subscribes, grades free, and answers an assessment", async () => {
    // 1. Sign up and verify.
    current = await signUpAdult(cloud, { email: uniqueEmail("chidi"), displayName: "Chidi" })
    await verifyEmail(cloud, current.email)

    // 2. Terminal device sign-in.
    const start = await cloud.app.request("/device/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Chidi's terminal" }),
    })
    expect(start.status).toBe(200)
    const started = (await start.json()) as { device_code: string; user_code: string }
    const webSession = await signIn(cloud, current.email)
    const approve = await cloud.app.request("/device/approve", {
      method: "POST",
      headers: { cookie: webSession, "content-type": "application/json" },
      body: JSON.stringify({ user_code: started.user_code }),
    })
    expect(approve.status).toBe(200)
    const tokenResponse = await cloud.app.request("/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: started.device_code }),
    })
    expect(tokenResponse.status).toBe(200)
    const tokenBody = (await tokenResponse.json()) as { device_token: string }
    deviceToken = tokenBody.device_token
    expect(deviceToken).toBeTruthy()

    // 3. Free use: the agent runs, but grading needs an entitlement and is refused.
    const freeUpload = await cloud.app.request("/sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${deviceToken}`, "content-type": "application/json" },
      body: sessionUploadBody({ sessionId: "chidi-free" }),
    })
    expect(freeUpload.status).toBe(403)
    expect(((await freeUpload.json()) as { error: { code: string } }).error.code).toBe("GRADING_CONSENT_REQUIRED")

    // 4. Consent and buy a 3-credit pack.
    await grantGradingConsent(cloud, deviceToken, "bearer")
    const checkout = await cloud.app.request("/billing/credits/checkout", {
      method: "POST",
      headers: { authorization: `Bearer ${deviceToken}`, "content-type": "application/json" },
      body: JSON.stringify({ pack: "3" }),
    })
    expect(checkout.status).toBe(201)
    const checkoutBody = (await checkout.json()) as { tx_ref: string; payment_id: string }
    const txId = `chidi_tx_${Date.now()}`
    cloud.flutterwave.recordTransaction({
      id: txId,
      tx_ref: checkoutBody.tx_ref,
      flw_ref: "FLW-CHIDI-1",
      amount: 2,
      currency: "USD",
      status: "successful",
    })
    const creditWebhook = await cloud.app.request("/webhooks/flutterwave", {
      method: "POST",
      headers: { "content-type": "application/json", "verif-hash": "audit-test-webhook-hash" },
      body: JSON.stringify({
        event: "charge.completed",
        data: { id: txId, tx_ref: checkoutBody.tx_ref, status: "successful" },
      }),
    })
    expect(creditWebhook.status).toBe(200)
    expect(await getCreditBalance(cloud.db, current.userId)).toBe(3)

    // 5. Grade one session and receive the report email.
    const upload1 = await cloud.app.request("/sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${deviceToken}`, "content-type": "application/json" },
      body: sessionUploadBody({
        sessionId: "chidi-session-1",
        prompts: [
          "Add Zod validation to POST /signup in src/routes/auth.ts and return 400 on bad email.",
          "Write tests in test/auth.test.ts and run vitest.",
        ],
      }),
    })
    expect(upload1.status).toBe(201)
    firstSessionId = ((await upload1.json()) as { id: string }).id
    expect(await getCreditBalance(cloud.db, current.userId)).toBe(2)
    const grade1 = await processNextGradeJob({
      db: cloud.db,
      mailer: cloud.mailer,
      webUrl: "https://app.pendix.dev",
      now: () => clock + 1000,
      modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
    })
    expect(grade1).toMatchObject({ status: "completed", sessionId: firstSessionId, emailed: true })
    expect(cloud.mailer.sent.some((mail) => mail.to === current.email && mail.subject.startsWith("Session graded"))).toBe(
      true,
    )

    // 6. Report is on the dashboard and contains an improved prompt to copy.
    const report = await cloud.app.request(`/sessions/${firstSessionId}`, {
      headers: { authorization: `Bearer ${deviceToken}` },
    })
    expect(report.status).toBe(200)
    const reportBody = (await report.json()) as {
      prompts: Array<{ improved_prompt: string }>
      understanding: { score: number } | null
    }
    expect(reportBody.prompts.length).toBeGreaterThan(0)
    expect(reportBody.prompts[0]!.improved_prompt.length).toBeGreaterThan(10)
    expect(reportBody.understanding?.score).toBeGreaterThanOrEqual(0)

    // 7. Subscribe to Solo monthly.
    const subscribe = await cloud.app.request("/billing/subscribe", {
      method: "POST",
      headers: { authorization: `Bearer ${deviceToken}`, "content-type": "application/json" },
      body: JSON.stringify({ plan: "solo", period: "monthly" }),
    })
    expect(subscribe.status).toBe(201)
    const subscriptionCheckout = (await subscribe.json()) as { tx_ref: string; payment_plan: string }
    cloud.flutterwave.recordSubscription({
      id: "chidi_flw_sub",
      plan: subscriptionCheckout.payment_plan,
      status: "active",
      customer_email: current.email,
      amount_cents: 1000,
    })
    const subTx = `chidi_sub_tx_${Date.now()}`
    cloud.flutterwave.recordTransaction({
      id: subTx,
      tx_ref: subscriptionCheckout.tx_ref,
      flw_ref: "FLW-CHIDI-SUB",
      amount: 10,
      currency: "USD",
      status: "successful",
    })
    const subWebhook = await cloud.app.request("/webhooks/flutterwave", {
      method: "POST",
      headers: { "content-type": "application/json", "verif-hash": "audit-test-webhook-hash" },
      body: JSON.stringify({
        event: "charge.completed",
        data: { id: subTx, tx_ref: subscriptionCheckout.tx_ref, status: "successful" },
      }),
    })
    expect(subWebhook.status).toBe(200)

    // 8. Two more sessions are graded without touching the credit balance.
    for (const suffix of ["2", "3"]) {
      const upload = await cloud.app.request("/sessions", {
        method: "POST",
        headers: { authorization: `Bearer ${deviceToken}`, "content-type": "application/json" },
        body: sessionUploadBody({
          sessionId: `chidi-session-${suffix}`,
          prompts: [
            "Update src/billing/credits.ts to lock the user row before spending a credit.",
            "Add a Vitest case for two concurrent spends with one credit.",
          ],
        }),
      })
      expect(upload.status).toBe(201)
      const outcome = await processNextGradeJob({
        db: cloud.db,
        mailer: cloud.mailer,
        webUrl: "https://app.pendix.dev",
        now: () => clock + 2000,
        modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
      })
      expect(outcome).toMatchObject({ status: "completed" })
    }
    expect(await getCreditBalance(cloud.db, current.userId)).toBe(2)

    // 9. Saturday 09:00 UTC: assessment is created from the graded work.
    clock = new Date("2026-11-28T09:00:00.000Z").getTime()
    const scheduled = await runWeeklyAssessmentScheduler({
      db: cloud.db,
      mailer: cloud.mailer,
      webUrl: "https://app.pendix.dev",
      now: () => new Date(clock),
      modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
    })
    expect(scheduled.createdUserIds).toContain(current.userId)
    const [assessment] = await cloud.db
      .select()
      .from(schema.assessments)
      .where(eq(schema.assessments.user_id, current.userId))
    expect(assessment).toBeDefined()

    const opened = await cloud.app.request(`/assessments/${assessment!.id}`, {
      headers: { authorization: `Bearer ${deviceToken}` },
    })
    expect(opened.status).toBe(200)
    const openedBody = (await opened.json()) as {
      questions: Array<{ question_index: number; prompt: string; choices?: string[] }>
    }
    expect(openedBody.questions).toHaveLength(5)
    const answers = openedBody.questions.map((question) => ({
      question_index: question.question_index,
      answer: question.choices?.[0] ?? "The change validates input and a unit test proves the failure path.",
    }))
    const submitted = await cloud.app.request(`/assessments/${assessment!.id}/answers`, {
      method: "POST",
      headers: { authorization: `Bearer ${deviceToken}`, "content-type": "application/json" },
      body: JSON.stringify({ answers }),
    })
    const submittedText = await submitted.text()
    expect(submitted.status, submittedText).toBe(200)
    const submittedBody = JSON.parse(submittedText) as { assessment: { status: string; total_score: number } }
    expect(submittedBody.assessment.status).toBe("graded")
    expect(submittedBody.assessment.total_score).toBeGreaterThanOrEqual(0)
  })
})
