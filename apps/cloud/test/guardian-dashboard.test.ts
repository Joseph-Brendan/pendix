import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { verifyAndSettlePayment } from "../src/billing/credits-checkout.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { syncFlutterwavePlans } from "../src/billing/plans-sync.js"
import { schema } from "../src/db/schema.js"
import { getEntitlements } from "../src/entitlements.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createGuardedMailer } from "../src/mailer-guard.js"
import { createFakeMentorDocumentStore } from "../src/mentor-storage.js"
import { createWeeklyMentorReviews } from "../src/mentor-reviews.js"
import { matchMentor, retryQueuedMentorMatches } from "../src/matching.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const DAY_MS = 24 * 60 * 60 * 1000
const MONDAY = new Date("2026-12-07T10:00:00.000Z").getTime()

describe("guardian dashboard", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let flutterwave: ReturnType<typeof createFakeFlutterwaveClient>
  let app: ReturnType<typeof createApp>
  let clock = MONDAY
  const tokens = new Map<string, string>()

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    flutterwave = createFakeFlutterwaveClient()
    app = createApp({
      version: "guardian-dashboard-test",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      db: testDb.db,
      mailer,
      mentorDocumentStore: createFakeMentorDocumentStore(),
      authSecret: AUTH_SECRET,
      apiUrl: "http://127.0.0.1:3001",
      webUrl: "http://127.0.0.1:5173",
      flutterwave,
      now: () => clock,
      rateLimit: {
        ipMax: 100_000,
        ipWindowMs: 60_000,
        userMax: 100_000,
        userWindowMs: 60_000,
      },
    })
    await syncFlutterwavePlans({ db: testDb.db, flutterwave })
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  beforeEach(async () => {
    clock = MONDAY
    tokens.clear()
    mailer.clear()
    flutterwave.transfers.length = 0
    await testDb.sql`TRUNCATE TABLE admin_flags, users CASCADE`
  })

  async function tokenFor(userId: string): Promise<string> {
    const existing = tokens.get(userId)
    if (existing) return existing
    const token = `guardian-session-${randomUUID()}`
    await testDb.db.insert(schema.authSessions).values({
      user_id: userId,
      token,
      expires_at: new Date(clock + 7 * DAY_MS),
    })
    tokens.set(userId, token)
    return token
  }

  async function request(
    path: string,
    userId: string | null,
    init: { readonly method?: string; readonly body?: unknown } = {},
  ) {
    const headers = new Headers()
    if (userId) headers.set("authorization", `Bearer ${await tokenFor(userId)}`)
    if (init.body !== undefined) headers.set("content-type", "application/json")
    return app.request(path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
  }

  async function createUser(input: {
    readonly label: string
    readonly accountKind?: "adult" | "teen"
    readonly role?: string
    readonly country?: string
  }) {
    const id = randomUUID()
    const [user] = await testDb.db
      .insert(schema.users)
      .values({
        id,
        email: `${input.label}-${id}@example.com`,
        email_verified: true,
        display_name: input.label,
        dob: input.accountKind === "teen" ? "2010-01-01" : "1992-01-01",
        account_kind: input.accountKind ?? "adult",
        status: "active",
        role: input.role ?? "learner",
        country: input.country ?? "US",
        tz: "UTC",
      })
      .returning()
    return user!
  }

  async function createMentor(label: string) {
    const user = await createUser({ label, role: "mentor" })
    const [mentor] = await testDb.db
      .insert(schema.mentors)
      .values({
        user_id: user.id,
        status: "active",
        capacity: 20,
        teen_badge: true,
        stacks: ["typescript"],
        tz: "UTC",
        rating: 4.8,
      })
      .returning()
    return { user, mentor: mentor! }
  }

  async function linkGuardian(guardianUserId: string, teenUserId: string) {
    await testDb.db.insert(schema.guardians).values({
      guardian_user_id: guardianUserId,
      email: `guardian-${guardianUserId}@example.com`,
      teen_user_id: teenUserId,
      approved_at: new Date(clock),
    })
  }

  async function createMatch(learnerUserId: string, mentorUserId: string) {
    const [match] = await testDb.db
      .insert(schema.matches)
      .values({
        learner_user_id: learnerUserId,
        mentor_user_id: mentorUserId,
        status: "active",
        matched_at: new Date(clock - 20 * DAY_MS),
      })
      .returning()
    return match!
  }

  async function createGradedSession(learnerUserId: string, gradedAt: Date, projectTitle: string) {
    const [session] = await testDb.db
      .insert(schema.sessions)
      .values({
        user_id: learnerUserId,
        source: "terminal",
        project_title: projectTitle,
        model: "google/gemini-2.5-pro",
        status: "graded",
        tier: "subscriber",
        graded_at: gradedAt,
        created_at: gradedAt,
      })
      .returning()
    await testDb.db.insert(schema.grades).values({
      session_id: session!.id,
      prompt_index: 0,
      scores: { goal: 2, context: 1, constraints: 1, verification: 1, steps: 1 },
      reasons: {
        goal: "Clear goal.",
        context: "Names a file.",
        constraints: "Loose limits.",
        verification: "Vague check.",
        steps: "One step.",
      },
      total: 8,
      improved_prompt: "Add the test command.",
      confidence: 0.8,
      model_used: "google/gemini-4-argon",
      created_at: gradedAt,
    })
    await testDb.db.insert(schema.understandingScores).values({
      session_id: session!.id,
      score: 7,
      reason: "Explained the change.",
      model_used: "google/gemini-4-argon",
      created_at: gradedAt,
    })
    return session!
  }

  async function createThread(learnerUserId: string, mentorUserId: string, matchId: string) {
    const [thread] = await testDb.db
      .insert(schema.messageThreads)
      .values({
        match_id: matchId,
        learner_user_id: learnerUserId,
        mentor_user_id: mentorUserId,
        created_at: new Date(clock),
      })
      .returning()
    return thread!
  }

  async function insertMessage(input: {
    readonly threadId: string
    readonly senderUserId: string
    readonly recipientUserId: string
    readonly body: string
    readonly createdAt?: Date
  }) {
    await testDb.db.insert(schema.messages).values({
      thread_id: input.threadId,
      sender_user_id: input.senderUserId,
      recipient_user_id: input.recipientUserId,
      body: input.body,
      created_at: input.createdAt ?? new Date(clock),
    })
  }

  it("shows only the guardian's own linked teens with activity and messages", async () => {
    const guardian = await createUser({ label: "guardian-a", role: "guardian" })
    const otherGuardian = await createUser({ label: "guardian-b", role: "guardian" })
    const teenA = await createUser({ label: "teen-a", accountKind: "teen" })
    const teenB = await createUser({ label: "teen-b", accountKind: "teen" })
    const otherTeen = await createUser({ label: "other-teen", accountKind: "teen" })
    await linkGuardian(guardian.id, teenA.id)
    await linkGuardian(guardian.id, teenB.id)
    await linkGuardian(otherGuardian.id, otherTeen.id)

    const mentor = await createMentor("Guardian Mentor")
    const match = await createMatch(teenA.id, mentor.user.id)
    const thread = await createThread(teenA.id, mentor.user.id, match.id)
    await insertMessage({
      threadId: thread.id,
      senderUserId: mentor.user.id,
      recipientUserId: teenA.id,
      body: "Please show me your test command next time.",
    })
    await createGradedSession(teenA.id, new Date(clock - 3 * DAY_MS), "Guardian Project")

    const response = await request("/guardian/dashboard", guardian.id)
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      teens: Array<{
        id: string
        activity: { total_graded: number; recent_sessions: Array<{ project_title: string; score: number }> }
        messages: { thread_count: number; recent_threads: Array<{ last_message: { body: string } | null }> }
      }>
    }
    expect(body.teens.map((teen) => teen.id).sort()).toEqual([teenA.id, teenB.id].sort())
    expect(body.teens.map((teen) => teen.id)).not.toContain(otherTeen.id)
    const a = body.teens.find((teen) => teen.id === teenA.id)!
    expect(a.activity.total_graded).toBe(1)
    expect(a.activity.recent_sessions[0]?.project_title).toBe("Guardian Project")
    expect(a.activity.recent_sessions[0]?.score).toBe(8)
    expect(a.messages.thread_count).toBe(1)
    expect(a.messages.recent_threads[0]?.last_message?.body).toContain("test command")
  })

  it("lets a guardian read messages but not send", async () => {
    const guardian = await createUser({ label: "read-guardian", role: "guardian" })
    const teen = await createUser({ label: "read-teen", accountKind: "teen" })
    await linkGuardian(guardian.id, teen.id)
    const mentor = await createMentor("Read Mentor")
    const match = await createMatch(teen.id, mentor.user.id)
    const thread = await createThread(teen.id, mentor.user.id, match.id)
    await insertMessage({
      threadId: thread.id,
      senderUserId: teen.id,
      recipientUserId: mentor.user.id,
      body: "Can we review my loops?",
      createdAt: new Date(clock),
    })
    await insertMessage({
      threadId: thread.id,
      senderUserId: mentor.user.id,
      recipientUserId: teen.id,
      body: "Yes. Start with the test command.",
      createdAt: new Date(clock + 1000),
    })

    const dashboard = await request("/guardian/dashboard", guardian.id)
    const dashboardBody = (await dashboard.json()) as {
      teens: Array<{ messages: { recent_threads: Array<{ last_message: { body: string } | null }> } }>
    }
    expect(dashboardBody.teens[0]?.messages.recent_threads[0]?.last_message?.body).toBe(
      "Yes. Start with the test command.",
    )

    const read = await request(`/guardian/teens/${teen.id}/threads/${thread.id}/messages`, guardian.id)
    expect(read.status).toBe(200)
    const readBody = (await read.json()) as { messages: readonly { body: string }[] }
    expect(readBody.messages.map((message) => message.body)).toEqual([
      "Can we review my loops?",
      "Yes. Start with the test command.",
    ])

    const send = await request(`/guardian/teens/${teen.id}/threads/${thread.id}/messages`, guardian.id, {
      method: "POST",
      body: { body: "I am joining this conversation." },
    })
    expect(send.status).toBe(403)
    expect(((await send.json()) as { error: { code: string } }).error.code).toBe("GUARDIAN_READ_ONLY")
  })

  it("lets a guardian pay for a subscription and updates the teen's entitlements", async () => {
    const guardian = await createUser({ label: "pay-guardian", role: "guardian" })
    const teen = await createUser({ label: "pay-teen", accountKind: "teen" })
    await linkGuardian(guardian.id, teen.id)

    const subscribe = await request("/billing/subscribe", guardian.id, {
      method: "POST",
      body: { plan: "solo", period: "monthly", teen_user_id: teen.id },
    })
    expect(subscribe.status).toBe(201)
    const checkout = (await subscribe.json()) as {
      tx_ref: string
      amount_cents: number
      currency: string
      payment_plan: string
    }
    const transactionId = `guardian_sub_${randomUUID()}`
    flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: checkout.tx_ref,
      flw_ref: "FLW-GUARDIAN-SUB",
      amount: checkout.amount_cents / 100,
      currency: checkout.currency,
      status: "successful",
      customer_email: guardian.email,
      payment_plan: checkout.payment_plan,
    })
    const settled = await verifyAndSettlePayment({
      db: testDb.db,
      flutterwave,
      transactionId,
      expectedTxRef: checkout.tx_ref,
      fallbackPaymentPlan: checkout.payment_plan,
      now: () => clock + 1000,
    })
    expect(settled.status).toBe("paid")

    const entitlements = await getEntitlements(testDb.db, teen.id, new Date(clock + 1000))
    expect(entitlements.plan).toBe("solo")
    const dashboard = await request("/guardian/dashboard", guardian.id)
    const body = (await dashboard.json()) as {
      teens: Array<{
        plan: string
        billing: { plan: string; subscription: { plan: string; status: string } | null }
      }>
    }
    expect(body.teens[0]?.plan).toBe("solo")
    expect(body.teens[0]?.billing.subscription).toMatchObject({ plan: "solo", status: "active" })

    const cancel = await request(`/guardian/teens/${teen.id}/billing/cancel`, guardian.id, {
      method: "POST",
    })
    expect(cancel.status).toBe(200)
    expect(((await cancel.json()) as { cancel_at_period_end: boolean }).cancel_at_period_end).toBe(true)

    const refund = await request(`/guardian/teens/${teen.id}/billing/refund-request`, guardian.id, {
      method: "POST",
      body: { reason: "Changed plans after one week." },
    })
    expect(refund.status).toBe(200)
    const [refundFlag] = await testDb.db
      .select()
      .from(schema.adminFlags)
      .where(eq(schema.adminFlags.type, "guardian_refund_request"))
    expect(refundFlag?.target_type).toBe("payment")
    expect(refundFlag?.details).toMatchObject({ teen_user_id: teen.id, guardian_user_id: guardian.id })
  })

  it("stops messages and mentoring jobs while paused and restores them on resume", async () => {
    const guardian = await createUser({ label: "pause-guardian", role: "guardian" })
    const teen = await createUser({ label: "pause-teen", accountKind: "teen" })
    await linkGuardian(guardian.id, teen.id)
    const mentor = await createMentor("Pause Mentor")
    const match = await createMatch(teen.id, mentor.user.id)
    const thread = await createThread(teen.id, mentor.user.id, match.id)
    await createGradedSession(teen.id, new Date(clock - 3 * DAY_MS), "Pause Project")

    const pause = await request(`/guardian/teens/${teen.id}/pause`, guardian.id, { method: "POST" })
    expect(pause.status).toBe(200)
    const pausedDashboard = await request("/guardian/dashboard", guardian.id)
    expect(((await pausedDashboard.json()) as { teens: Array<{ paused: boolean }> }).teens[0]?.paused).toBe(true)

    const blocked = await request(`/me/messages/threads/${thread.id}`, teen.id, {
      method: "POST",
      body: { body: "Are we still meeting?" },
    })
    expect(blocked.status).toBe(403)
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe("MENTORING_PAUSED")

    const pausedReviews = await createWeeklyMentorReviews({
      db: testDb.db,
      mailer,
      now: () => clock,
    })
    expect(pausedReviews.created).toBe(0)

    const pausedSecondTeen = await createUser({ label: "pause-second-teen", accountKind: "teen" })
    await linkGuardian(guardian.id, pausedSecondTeen.id)
    await request(`/guardian/teens/${pausedSecondTeen.id}/pause`, guardian.id, { method: "POST" })
    const queued = await matchMentor({ db: testDb.db, mailer, now: () => clock }, pausedSecondTeen.id)
    expect(queued.queued).toBe(true)
    expect(queued.matchId).toBeNull()

    const resume = await request(`/guardian/teens/${teen.id}/resume`, guardian.id, { method: "POST" })
    expect(resume.status).toBe(200)
    const resumeSecond = await request(`/guardian/teens/${pausedSecondTeen.id}/resume`, guardian.id, {
      method: "POST",
    })
    expect(resumeSecond.status).toBe(200)

    const delivered = await request(`/me/messages/threads/${thread.id}`, teen.id, {
      method: "POST",
      body: { body: "Are we still meeting?" },
    })
    expect(delivered.status).toBe(201)

    const resumedReviews = await createWeeklyMentorReviews({
      db: testDb.db,
      mailer,
      now: () => clock,
    })
    expect(resumedReviews.created).toBe(1)

    const matched = await retryQueuedMentorMatches({ db: testDb.db, mailer, now: () => clock })
    expect(matched.matched).toBe(1)
  })

  it("drops marketing email to a teen and records the block", async () => {
    const teen = await createUser({ label: "marketing-teen", accountKind: "teen" })
    const adult = await createUser({ label: "marketing-adult" })
    const guarded = createGuardedMailer({
      db: testDb.db,
      mailer,
      now: () => clock,
      logger: createLogger({ level: "silent" }),
    })
    mailer.clear()

    await guarded.send({
      to: teen.email,
      subject: "New Pendix offer",
      text: "Marketing copy",
      html: "<p>Marketing copy</p>",
      marketing: true,
    })
    expect(mailer.sent).toHaveLength(0)
    const [flag] = await testDb.db
      .select()
      .from(schema.adminFlags)
      .where(eq(schema.adminFlags.type, "marketing_email_blocked"))
    expect(flag?.target_id).toBe(teen.id)

    await guarded.send({
      to: adult.email,
      subject: "New Pendix offer",
      text: "Marketing copy",
      html: "<p>Marketing copy</p>",
      marketing: true,
    })
    expect(mailer.sent).toHaveLength(1)
  })

  it("closes a teen account and withdraws consent with confirmation", async () => {
    const guardian = await createUser({ label: "close-guardian", role: "guardian" })
    const teen = await createUser({ label: "close-teen", accountKind: "teen" })
    await linkGuardian(guardian.id, teen.id)
    await createGradedSession(teen.id, new Date(clock - 3 * DAY_MS), "Close Project")

    const close = await request(`/guardian/teens/${teen.id}/close`, guardian.id, {
      method: "POST",
      body: { confirm: true },
    })
    expect(close.status).toBe(200)
    const [gone] = await testDb.db.select().from(schema.users).where(eq(schema.users.id, teen.id))
    expect(gone).toBeUndefined()
    const dashboard = await request("/guardian/dashboard", guardian.id)
    expect(((await dashboard.json()) as { teens: unknown[] }).teens).toHaveLength(0)
    const [audit] = await testDb.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "guardian.account_close"))
    expect(audit).toBeDefined()

    const consentTeen = await createUser({ label: "consent-teen", accountKind: "teen" })
    await linkGuardian(guardian.id, consentTeen.id)
    await testDb.db.insert(schema.consents).values({
      user_id: consentTeen.id,
      kind: "guardian",
      version: "2026-01",
      granted_at: new Date(clock),
    })
    const withdraw = await request(`/guardian/teens/${consentTeen.id}/withdraw-consent`, guardian.id, {
      method: "POST",
      body: { confirm: true },
    })
    expect(withdraw.status).toBe(200)
    const [consentGone] = await testDb.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, consentTeen.id))
    expect(consentGone).toBeUndefined()
    const [consentAudit] = await testDb.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "guardian.consent_withdraw"))
    expect(consentAudit).toBeDefined()
  })

  it("shows pending public record and call approvals, and lets the guardian approve the record", async () => {
    const guardian = await createUser({ label: "approval-guardian", role: "guardian" })
    const teen = await createUser({ label: "approval-teen", accountKind: "teen" })
    await linkGuardian(guardian.id, teen.id)
    const mentor = await createMentor("Approval Mentor")
    const match = await createMatch(teen.id, mentor.user.id)
    const slug = `approval-${randomUUID()}`
    const [record] = await testDb.db
      .insert(schema.skillRecords)
      .values({
        user_id: teen.id,
        is_public: true,
        public_slug: slug,
        visible_sections: ["graded_sessions"],
        project_overrides: {},
      })
      .returning()
    const [call] = await testDb.db
      .insert(schema.calls)
      .values({
        match_id: match.id,
        requested_by_user_id: guardian.id,
        guardian_attending: true,
        status: "requested",
        duration_minutes: 30,
        scheduled_for: new Date(clock + DAY_MS),
        created_at: new Date(clock),
      })
      .returning()

    const dashboard = await request("/guardian/dashboard", guardian.id)
    const body = (await dashboard.json()) as {
      teens: Array<{
        pending_approvals: {
          skill_record: { skill_record_id: string; public_slug: string } | null
          call_requests: Array<{ id: string; mentor_name: string; status: string }>
        }
      }>
    }
    expect(body.teens[0]?.pending_approvals.skill_record?.skill_record_id).toBe(record!.id)
    expect(body.teens[0]?.pending_approvals.skill_record?.public_slug).toBe(slug)
    expect(body.teens[0]?.pending_approvals.call_requests[0]?.id).toBe(call!.id)
    expect(body.teens[0]?.pending_approvals.call_requests[0]?.mentor_name).toBe("Approval Mentor")

    const approve = await request(`/guardian/teens/${teen.id}/skill-record/approve`, guardian.id, {
      method: "POST",
    })
    expect(approve.status).toBe(200)
    const [approvedRecord] = await testDb.db
      .select()
      .from(schema.skillRecords)
      .where(eq(schema.skillRecords.id, record!.id))
    expect(approvedRecord?.guardian_approved_at).not.toBeNull()
    const publicPage = await app.request(`/public/skill/${slug}`)
    expect(publicPage.status).toBe(200)
  })
})
