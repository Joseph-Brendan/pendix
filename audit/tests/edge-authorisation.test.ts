import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { hashToken } from "../../apps/cloud/src/auth.js"
import { insertCreditEntry } from "../../apps/cloud/src/credits.js"
import { schema } from "../../apps/cloud/src/db/schema.js"
import {
  createActiveAdult,
  createAuditCloud,
  sessionUploadBody,
  signIn,
  signUpAdult,
  uniqueEmail,
  verifyEmail,
  type AuditCloud,
} from "./helpers/cloud.js"

describe("D4: cross-user authorisation", () => {
  let cloud: AuditCloud
  let alice: Awaited<ReturnType<typeof createActiveAdult>>
  let bob: Awaited<ReturnType<typeof createActiveAdult>>
  let sessionId = ""
  let gradeId = ""
  let assessmentId = ""
  let deviceId = ""

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => new Date("2026-11-26T12:00:00.000Z").getTime() })
    alice = await createActiveAdult(cloud, { displayName: "Alice" })
    bob = await createActiveAdult(cloud, { displayName: "Bob" })

    const [session] = await cloud.db
      .insert(schema.sessions)
      .values({
        user_id: alice.userId,
        source: "terminal",
        project_title: "Alice private project",
        model: "gemini-2.5-pro",
        status: "graded",
        tier: "credit",
        graded_at: new Date("2026-11-26T10:00:00.000Z"),
        created_at: new Date("2026-11-26T10:00:00.000Z"),
      })
      .returning()
    sessionId = session!.id
    await cloud.db.insert(schema.sessionRecords).values({
      session_id: sessionId,
      redacted_json: {
        records: [
          {
            type: "start",
            session_id: sessionId,
            time: "2026-11-26T10:00:00.000Z",
            project_name: "Alice private project",
            provider: "google",
            model: "gemini-2.5-pro",
            teach_mode: false,
          },
          {
            type: "prompt",
            session_id: sessionId,
            time: "2026-11-26T10:00:01.000Z",
            text: "Alice private prompt",
            files: ["src/private.ts"],
          },
        ],
      },
    })
    const [grade] = await cloud.db
      .insert(schema.grades)
      .values({
        session_id: sessionId,
        prompt_index: 0,
        scores: { goal: 2, context: 2, constraints: 2, verification: 2, steps: 2 },
        reasons: { goal: "a", context: "b", constraints: "c", verification: "d", steps: "e" },
        total: 10,
        improved_prompt: "Alice private improved prompt",
        confidence: 0.9,
        model_used: "google/gemini-4-argon",
      })
      .returning()
    gradeId = grade!.id

    const [assessment] = await cloud.db
      .insert(schema.assessments)
      .values({
        user_id: alice.userId,
        week_key: "2026-11-26",
        tier: "subscriber",
        status: "graded",
        total_score: 10,
        due_at: new Date("2026-12-03T09:00:00.000Z"),
        created_at: new Date("2026-11-26T09:00:00.000Z"),
      })
      .returning()
    assessmentId = assessment!.id
    await cloud.db.insert(schema.assessmentAnswers).values(
      Array.from({ length: 5 }, (_, index) => ({
        assessment_id: assessmentId,
        question_index: index,
        question_kind: index === 4 ? "multiple_choice" : index < 2 ? "why" : index === 2 ? "what_would_break" : "how_to_check",
        reference_target: "src/private.ts",
        prompt: `Alice question ${index}`,
        choices: index === 4 ? ["a", "b", "c"] : null,
        reference_answer: "a",
        answer: "Alice answer",
        score: 2,
        feedback: "ok",
      })),
    )

    const [device] = await cloud.db
      .insert(schema.devices)
      .values({
        user_id: alice.userId,
        name: "Alice laptop",
        token_hash: hashToken(`alice_${randomUUID()}`),
      })
      .returning()
    deviceId = device!.id

    await insertCreditEntry(cloud.db, {
      userId: alice.userId,
      amount: 3,
      reason: "purchase",
      referenceId: "alice-pack",
    })
    await cloud.db.insert(schema.payments).values({
      user_id: alice.userId,
      payer_user_id: alice.userId,
      kind: "credits",
      tx_ref: `alice_tx_${randomUUID()}`,
      amount_cents: 200,
      currency: "USD",
      status: "paid",
      paid_at: new Date("2026-11-26T10:00:00.000Z"),
    })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  it("another user cannot read a session or dispute its grade", async () => {
    expect((await cloud.app.request(`/sessions/${sessionId}`, { headers: { cookie: bob.cookie } })).status).toBe(404)
    const dispute = await cloud.app.request(`/sessions/${sessionId}/grades/${gradeId}/dispute`, {
      method: "POST",
      headers: { cookie: bob.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "attack" }),
    })
    expect(dispute.status).toBe(404)
  })

  it("another user cannot read an assessment or list it through learner_user_id", async () => {
    expect((await cloud.app.request(`/assessments/${assessmentId}`, { headers: { cookie: bob.cookie } })).status).toBe(403)
    expect(
      (await cloud.app.request(`/assessments?learner_user_id=${alice.userId}`, { headers: { cookie: bob.cookie } })).status,
    ).toBe(403)
  })

  it("another user cannot revoke a device or read credits, receipts or profile data", async () => {
    expect((await cloud.app.request(`/devices/${deviceId}`, { method: "DELETE", headers: { cookie: bob.cookie } })).status).toBe(
      404,
    )
    const credits = (await (await cloud.app.request("/me/credits", { headers: { cookie: bob.cookie } })).json()) as {
      balance: number
      ledger: unknown[]
    }
    expect(credits.balance).toBe(0)
    expect(credits.ledger).toHaveLength(0)
    const summary = (await (await cloud.app.request("/billing/summary", { headers: { cookie: bob.cookie } })).json()) as {
      receipts: unknown[]
    }
    expect(summary.receipts).toHaveLength(0)
  })

  it("a different guardian cannot buy credits for someone else's teen", async () => {
    const teenEmail = uniqueEmail("alice-teen")
    const guardianEmail = uniqueEmail("alice-teen-guardian")
    const signup = await cloud.app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: teenEmail,
        password: "Password123!",
        display_name: "Alice Teen",
        dob: "2010-01-01",
        guardian_email: guardianEmail,
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    const teen = (await signup.json()) as { user: { id: string } }
    await cloud.db
      .update(schema.guardians)
      .set({ approved_at: new Date("2026-11-26T10:00:00.000Z"), guardian_user_id: alice.userId })
      .where(eq(schema.guardians.teen_user_id, teen.user.id))

    const attempt = await cloud.app.request("/billing/credits/checkout", {
      method: "POST",
      headers: { cookie: bob.cookie, "content-type": "application/json" },
      body: JSON.stringify({ pack: "3", teen_user_id: teen.user.id }),
    })
    expect(attempt.status).toBe(403)
    expect(((await attempt.json()) as { error: { code: string } }).error.code).toBe("GUARDIAN_NOT_LINKED")
  })

  it("a non-admin cannot refund another learner's payment", async () => {
    const [payment] = await cloud.db.select().from(schema.payments).where(eq(schema.payments.user_id, alice.userId))
    const response = await cloud.app.request(`/admin/refunds/${payment!.id}`, {
      method: "POST",
      headers: { cookie: bob.cookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    })
    expect(response.status).toBe(403)
  })
})
