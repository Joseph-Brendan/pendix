import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FakeModel } from "../../packages/grader/src/fake-model.js"
import { getCreditBalance } from "../../apps/cloud/src/credits.js"
import { processNextGradeJob } from "../../apps/cloud/src/jobs/grade-worker.js"
import { extractApprovalToken } from "./helpers/cloud.js"
import {
  createActiveAdult,
  createAuditCloud,
  extractVerifyUrl,
  grantGradingConsent,
  sessionUploadBody,
  signIn,
  uniqueEmail,
  type AuditCloud,
} from "./helpers/cloud.js"

describe("F: Tolu teen end-to-end scenario", () => {
  let cloud: AuditCloud
  const clock = new Date("2026-11-26T10:00:00.000Z").getTime()

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => clock })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("Tolu signs up, guardian approves and pays, and Tolu grades without purchase buttons", async () => {
    const guardianEmail = uniqueEmail("tolu-guardian")
    const guardian = await createActiveAdult(cloud, { email: guardianEmail, displayName: "Tolu's Mum" })

    const teenEmail = uniqueEmail("tolu")
    const signup = await cloud.app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: teenEmail,
        password: "Password123!",
        display_name: "Tolu",
        dob: "2010-04-01",
        guardian_email: guardianEmail,
        tz: "Africa/Lagos",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const teen = (await signup.json()) as { user: { id: string; account_kind: string; status: string } }
    expect(teen.user.account_kind).toBe("teen")
    expect(teen.user.status).toBe("pending_guardian")

    const guardianMessage = cloud.mailer.sent.find(
      (message) => message.to === guardianEmail && message.text.includes("/guardian/approval/"),
    )
    expect(guardianMessage).toBeDefined()
    const approvalToken = extractApprovalToken(guardianMessage!.text)
    const approval = await cloud.app.request(`/guardian/approval/${approvalToken}`, {
      method: "POST",
      headers: { cookie: guardian.cookie, "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", consent_version: "2026-01" }),
    })
    expect(approval.status).toBe(200)

    const teenVerification = cloud.mailer.sent.find((message) => message.to === teenEmail)
    expect(teenVerification).toBeDefined()
    const verifyUrl = new URL(extractVerifyUrl(teenVerification!.text))
    await cloud.app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    const teenCookie = await signIn(cloud, teenEmail)

    // Guardian pays for the teen's credits.
    const guardianCheckout = await cloud.app.request("/billing/credits/checkout", {
      method: "POST",
      headers: { cookie: guardian.cookie, "content-type": "application/json" },
      body: JSON.stringify({ pack: "3", teen_user_id: teen.user.id }),
    })
    expect(guardianCheckout.status).toBe(201)
    const guardianCheckoutBody = (await guardianCheckout.json()) as { tx_ref: string }
    const txId = `tolu_tx_${Date.now()}`
    cloud.flutterwave.recordTransaction({
      id: txId,
      tx_ref: guardianCheckoutBody.tx_ref,
      flw_ref: "FLW-TOLU-1",
      amount: 2,
      currency: "USD",
      status: "successful",
    })
    const webhook = await cloud.app.request("/webhooks/flutterwave", {
      method: "POST",
      headers: { "content-type": "application/json", "verif-hash": "audit-test-webhook-hash" },
      body: JSON.stringify({
        event: "charge.completed",
        data: { id: txId, tx_ref: guardianCheckoutBody.tx_ref, status: "successful" },
      }),
    })
    expect(webhook.status).toBe(200)
    expect(await getCreditBalance(cloud.db, teen.user.id)).toBe(3)

    // Tolu cannot start a purchase.
    const teenCheckout = await cloud.app.request("/billing/credits/checkout", {
      method: "POST",
      headers: { cookie: teenCookie, "content-type": "application/json" },
      body: JSON.stringify({ pack: "3" }),
    })
    expect(teenCheckout.status).toBe(403)
    expect(((await teenCheckout.json()) as { error: { code: string } }).error.code).toBe("TEEN_GUARDIAN_REQUIRED")

    // Tolu grades a session with the credits the guardian bought.
    await grantGradingConsent(cloud, teenCookie)
    const upload = await cloud.app.request("/sessions", {
      method: "POST",
      headers: { cookie: teenCookie, "content-type": "application/json" },
      body: sessionUploadBody({
        sessionId: "tolu-session-1",
        prompts: [
          "Add validation to src/signup.ts so empty names return 400 and run vitest.",
          "Explain why server validation matters and add a test for the empty name.",
        ],
      }),
    })
    expect(upload.status).toBe(201)
    const sessionId = ((await upload.json()) as { id: string }).id
    expect(await getCreditBalance(cloud.db, teen.user.id)).toBe(2)
    const graded = await processNextGradeJob({
      db: cloud.db,
      mailer: cloud.mailer,
      webUrl: "https://app.pendix.dev",
      now: () => clock + 1000,
      modelFactory: (spec) => new FakeModel().asLanguageModel(spec),
    })
    expect(graded).toMatchObject({ status: "completed", sessionId })
    expect(cloud.mailer.sent.some((mail) => mail.to === teenEmail && mail.subject.startsWith("Session graded"))).toBe(
      true,
    )
  })
})
