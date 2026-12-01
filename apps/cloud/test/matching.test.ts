import { randomUUID } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { verifyAndSettlePayment } from "../src/billing/credits-checkout.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { schema } from "../src/db/schema.js"
import { getEntitlements } from "../src/entitlements.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createFakeMentorDocumentStore } from "../src/mentor-storage.js"
import {
  extendMentorWaitPeriods,
  matchMentor,
  releaseLearner,
  requestLearnerRematch,
} from "../src/matching.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-01T10:00:00.000Z").getTime()

function extractCookie(response: Response): string {
  const header = response.headers.get("set-cookie") ?? ""
  return header
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ")
}

function extractUrl(text: string, pattern: RegExp): string {
  const match = pattern.exec(text)
  if (!match) throw new Error(`URL not found in email: ${text}`)
  return match[0]
}

describe("mentor matching", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let flutterwave: ReturnType<typeof createFakeFlutterwaveClient>
  let app: ReturnType<typeof createApp>
  let clock = NOW

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    flutterwave = createFakeFlutterwaveClient()
    app = createApp({
      version: "matching-test",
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
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  beforeEach(async () => {
    clock = NOW
    mailer.clear()
    await testDb.sql`TRUNCATE TABLE users CASCADE`
  })

  async function createUser(input: {
    readonly label: string
    readonly accountKind?: "adult" | "teen"
    readonly tz?: string
    readonly role?: string
  }) {
    const id = randomUUID()
    const email = `${input.label}-${id}@example.com`
    const [user] = await testDb.db
      .insert(schema.users)
      .values({
        id,
        email,
        display_name: input.label,
        dob: input.accountKind === "teen" ? "2010-01-01" : "1992-01-01",
        account_kind: input.accountKind ?? "adult",
        status: "active",
        role: input.role ?? "learner",
        tz: input.tz ?? "Africa/Lagos",
      })
      .returning()
    return user!
  }

  async function createMentor(input: {
    readonly label: string
    readonly status: "probation" | "active"
    readonly capacity: number
    readonly teenBadge?: boolean
    readonly stacks: string[]
    readonly tz?: string
    readonly rating?: number
  }) {
    const user = await createUser({
      label: input.label,
      tz: input.tz ?? "Africa/Lagos",
      role: "mentor",
    })
    const [mentor] = await testDb.db
      .insert(schema.mentors)
      .values({
        user_id: user.id,
        status: input.status,
        capacity: input.capacity,
        teen_badge: input.teenBadge ?? false,
        stacks: input.stacks,
        tz: input.tz ?? "Africa/Lagos",
        rating: input.rating ?? null,
      })
      .returning()
    const [application] = await testDb.db
      .insert(schema.mentorApplications)
      .values({
        user_id: user.id,
        status: input.status,
        legal_name: input.label,
        country: "NG",
        timezone: input.tz ?? "Africa/Lagos",
        languages: ["english"],
        stacks: input.stacks,
        bio: `${input.label} mentors developers in ${input.stacks.join(", ")}.`,
        wants_teens: input.teenBadge ?? false,
        terms_version: "2026-01",
        terms_accepted_at: new Date(clock),
      })
      .returning()
    return { user, mentor: mentor!, application: application! }
  }

  async function createLearner(input: {
    readonly label: string
    readonly teen?: boolean
    readonly tz?: string
  }) {
    const user = await createUser({
      label: input.label,
      accountKind: input.teen ? "teen" : "adult",
      tz: input.tz ?? "Africa/Lagos",
    })
    const [subscription] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: user.id,
        plan: "mentored",
        period: "monthly",
        currency: "USD",
        status: "active",
        current_period_start: new Date(clock),
        current_period_end: new Date(clock + 30 * DAY_MS),
      })
      .returning()
    return { user, subscription: subscription! }
  }

  async function seedSession(
    learnerUserId: string,
    input: { readonly files?: string[]; readonly text?: string; readonly commands?: string[] },
  ) {
    const [session] = await testDb.db
      .insert(schema.sessions)
      .values({
        user_id: learnerUserId,
        source: "terminal",
        project_title: "Matching project",
        model: "google/gemini-2.5-pro",
        status: "graded",
        tier: "subscriber",
        graded_at: new Date(clock),
        created_at: new Date(clock),
      })
      .returning()
    const files = input.files ?? []
    await testDb.db.insert(schema.sessionRecords).values({
      session_id: session!.id,
      redacted_json: {
        records: [
          {
            type: "prompt",
            session_id: session!.id,
            time: new Date(clock).toISOString(),
            text: input.text ?? "Build the feature.",
            files,
          },
          {
            type: "turn",
            session_id: session!.id,
            time: new Date(clock).toISOString(),
            tools: { edit: 1 },
            files_changed: files.map((path) => ({ path, lines_added: 2, lines_removed: 0 })),
            commands: input.commands ?? [],
            errored: false,
            reply_preview: "",
          },
        ],
      },
      created_at: new Date(clock),
    })
  }

  async function activeMatch(learnerUserId: string) {
    const [match] = await testDb.db
      .select()
      .from(schema.matches)
      .where(and(eq(schema.matches.learner_user_id, learnerUserId), eq(schema.matches.status, "active")))
    return match
  }

  it("creates a match request when a personal mentored plan is paid", async () => {
    clock = NOW
    const learner = await createUser({ label: "paid-mentored-learner" })
    const txRef = `mentored_${randomUUID()}`
    const transactionId = `flw_${randomUUID()}`
    await testDb.db.insert(schema.payments).values({
      user_id: learner.id,
      payer_user_id: learner.id,
      kind: "subscription",
      tx_ref: txRef,
      amount_cents: 4500,
      currency: "USD",
      status: "pending",
      metadata: { plan: "mentored", period: "two_month" },
      created_at: new Date(clock),
      updated_at: new Date(clock),
    })
    flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: txRef,
      flw_ref: `FLW-${transactionId}`,
      amount: 45,
      currency: "USD",
      status: "successful",
    })

    const settled = await verifyAndSettlePayment({
      db: testDb.db,
      flutterwave,
      mailer,
      transactionId,
      expectedTxRef: txRef,
      now: () => clock,
    })
    expect(settled.status).toBe("paid")

    const [request] = await testDb.db
      .select()
      .from(schema.mentorMatchRequests)
      .where(eq(schema.mentorMatchRequests.learner_user_id, learner.id))
    expect(request).toBeDefined()
    expect(request?.status).toBe("queued")
    expect(request?.source).toBe("personal")
  })

  it("Python learner gets the Python mentor over the JavaScript mentor", async () => {
    clock = NOW
    const learner = await createLearner({ label: "python-learner" })
    await seedSession(learner.user.id, { files: ["src/app.py"], text: "Use pandas for this report." })
    const pythonMentor = await createMentor({
      label: "Python Mentor",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 5,
    })
    await createMentor({
      label: "JavaScript Mentor",
      status: "active",
      capacity: 20,
      stacks: ["javascript"],
      rating: 5,
    })

    const result = await matchMentor(
      { db: testDb.db, mailer, now: () => clock },
      learner.user.id,
    )
    expect(result.queued).toBe(false)
    expect(result.mentorUserId).toBe(pythonMentor.user.id)
    expect((await activeMatch(learner.user.id))?.mentor_user_id).toBe(pythonMentor.user.id)
    expect(mailer.sent.some((message) => message.to === learner.user.email)).toBe(true)
    expect(mailer.sent.some((message) => message.to === pythonMentor.user.email)).toBe(true)
  })

  it("never matches a teen to a mentor without the teen badge", async () => {
    clock = NOW
    const learner = await createLearner({ label: "teen-learner", teen: true })
    await seedSession(learner.user.id, { files: ["src/app.py"] })
    await createMentor({
      label: "Best No Badge",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 5,
      teenBadge: false,
    })
    const safeMentor = await createMentor({
      label: "Teen Badge Mentor",
      status: "probation",
      capacity: 5,
      stacks: ["python"],
      rating: 3,
      teenBadge: true,
    })

    const result = await matchMentor(
      { db: testDb.db, mailer, now: () => clock },
      learner.user.id,
    )
    expect(result.queued).toBe(false)
    expect(result.mentorUserId).toBe(safeMentor.user.id)
  })

  it("skips a probation mentor who already has 5 learners", async () => {
    clock = NOW
    const learner = await createLearner({ label: "capacity-learner" })
    await seedSession(learner.user.id, { files: ["src/app.py"] })
    const fullMentor = await createMentor({
      label: "Full Probation",
      status: "probation",
      capacity: 5,
      stacks: ["python"],
      rating: 5,
    })
    const freeMentor = await createMentor({
      label: "Free Active",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 4,
    })
    for (let index = 0; index < 5; index += 1) {
      const dummy = await createUser({ label: `full-slot-${index}` })
      await testDb.db.insert(schema.matches).values({
        learner_user_id: dummy.id,
        mentor_user_id: fullMentor.user.id,
        status: "active",
        matched_at: new Date(clock),
      })
    }

    const result = await matchMentor(
      { db: testDb.db, mailer, now: () => clock },
      learner.user.id,
    )
    expect(result.queued).toBe(false)
    expect(result.mentorUserId).toBe(freeMentor.user.id)
  })

  it("rejects a second learner rematch in the same calendar month", async () => {
    clock = NOW
    const learner = await createLearner({ label: "rematch-learner" })
    await seedSession(learner.user.id, { files: ["src/app.py"] })
    const firstMentor = await createMentor({
      label: "First Mentor",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 5,
    })
    const secondMentor = await createMentor({
      label: "Second Mentor",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 4,
    })

    expect(
      (await matchMentor({ db: testDb.db, mailer, now: () => clock }, learner.user.id)).mentorUserId,
    ).toBe(firstMentor.user.id)

    const rematched = await requestLearnerRematch(
      { db: testDb.db, mailer, now: () => clock },
      learner.user.id,
    )
    expect(rematched.queued).toBe(false)
    expect(rematched.mentorUserId).toBe(secondMentor.user.id)

    await expect(
      requestLearnerRematch({ db: testDb.db, mailer, now: () => clock }, learner.user.id),
    ).rejects.toMatchObject({ status: 429, code: "REMATCH_LIMIT_REACHED" })
  })

  it("queues a learner with no mentor and extends the period after 3 days", async () => {
    clock = NOW
    const learner = await createLearner({ label: "queued-learner" })
    const originalEnd = learner.subscription.current_period_end.getTime()

    const queued = await matchMentor({ db: testDb.db, mailer, now: () => clock }, learner.user.id)
    expect(queued.queued).toBe(true)
    expect(mailer.sent.some((message) => message.to === learner.user.email && /queue/i.test(message.subject))).toBe(
      true,
    )

    clock += 3 * DAY_MS
    const extended = await extendMentorWaitPeriods({ db: testDb.db, mailer, now: () => clock })
    expect(extended.days).toBe(3)

    const [subscription] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, learner.subscription.id))
    expect(subscription?.current_period_end.getTime()).toBe(originalEnd + 3 * DAY_MS)
    const [request] = await testDb.db
      .select()
      .from(schema.mentorMatchRequests)
      .where(eq(schema.mentorMatchRequests.learner_user_id, learner.user.id))
    expect(request?.status).toBe("queued")
    expect(request?.extended_days).toBe(3)
  })

  it("extends a group seat period when no mentor is available", async () => {
    clock = NOW
    const owner = await createUser({ label: "group-owner" })
    const learner = await createUser({ label: "group-seat-learner" })
    const [group] = await testDb.db
      .insert(schema.groups)
      .values({ owner_user_id: owner.id, name: "Mentored Cohort", seat_count: 5 })
      .returning()
    const [groupSubscription] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: owner.id,
        group_id: group!.id,
        plan: "mentored",
        period: "monthly",
        currency: "USD",
        status: "active",
        current_period_start: new Date(clock),
        current_period_end: new Date(clock + 30 * DAY_MS),
      })
      .returning()
    const [member] = await testDb.db
      .insert(schema.groupMembers)
      .values({
        group_id: group!.id,
        user_id: learner.id,
        role: "member",
        seat_plan: "mentored",
        ends_at: new Date(clock + 30 * DAY_MS),
      })
      .returning()

    const queued = await matchMentor({ db: testDb.db, mailer, now: () => clock }, learner.id)
    expect(queued.queued).toBe(true)

    clock += 3 * DAY_MS
    await extendMentorWaitPeriods({ db: testDb.db, mailer, now: () => clock })
    const [extendedMember] = await testDb.db
      .select()
      .from(schema.groupMembers)
      .where(eq(schema.groupMembers.id, member!.id))
    expect(extendedMember?.ends_at?.getTime()).toBe(NOW + 33 * DAY_MS)
    expect((await getEntitlements(testDb.db, learner.id, new Date(NOW + 32 * DAY_MS))).plan).toBe("mentored")
    expect((await getEntitlements(testDb.db, learner.id, new Date(NOW + 33 * DAY_MS + 1000))).plan).toBe("free")
    expect(groupSubscription?.current_period_end.getTime()).toBe(NOW + 30 * DAY_MS)
  })

  it("lets a mentor release a learner with a reason and rematches them", async () => {
    clock = NOW
    const learner = await createLearner({ label: "released-learner" })
    await seedSession(learner.user.id, { files: ["src/app.py"] })
    const firstMentor = await createMentor({
      label: "Releasing Mentor",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 5,
    })
    const secondMentor = await createMentor({
      label: "Next Mentor",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 4,
    })
    expect(
      (await matchMentor({ db: testDb.db, mailer, now: () => clock }, learner.user.id)).mentorUserId,
    ).toBe(firstMentor.user.id)

    const released = await releaseLearner(
      { db: testDb.db, mailer, now: () => clock },
      {
        mentorUserId: firstMentor.user.id,
        learnerUserId: learner.user.id,
        reason: "Schedule conflict for the next month.",
      },
    )
    expect(released.queued).toBe(false)
    expect(released.mentorUserId).toBe(secondMentor.user.id)

    const [oldMatch] = await testDb.db
      .select()
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.learner_user_id, learner.user.id),
          eq(schema.matches.mentor_user_id, firstMentor.user.id),
        ),
      )
    expect(oldMatch?.status).toBe("ended")
    expect(oldMatch?.ended_reason).toBe("mentor_release")
    expect(oldMatch?.release_reason).toContain("Schedule conflict")
  })

  it("suspending a mentor rematches their learners", async () => {
    clock = NOW
    const learner = await createLearner({ label: "suspended-learner" })
    await seedSession(learner.user.id, { files: ["src/app.py"] })
    const suspendedMentor = await createMentor({
      label: "Suspended Mentor",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 5,
    })
    const replacement = await createMentor({
      label: "Replacement Mentor",
      status: "active",
      capacity: 20,
      stacks: ["python"],
      rating: 4,
    })

    expect(
      (await matchMentor({ db: testDb.db, mailer, now: () => clock }, learner.user.id)).mentorUserId,
    ).toBe(suspendedMentor.user.id)

    const adminEmail = `admin-${randomUUID()}@example.com`
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: adminEmail,
        password: "Password123!",
        display_name: "Matching Admin",
        dob: "1990-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const { user: adminUser } = (await signup.json()) as { user: { id: string } }
    const adminMail = mailer.sent.find((message) => message.to === adminEmail)
    const verifyUrl = new URL(
      extractUrl(adminMail!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i),
    )
    await app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    await testDb.db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, adminUser.id))
    const login = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: adminEmail, password: "Password123!" }),
    })
    const adminCookie = extractCookie(login)

    const suspend = await app.request(
      `/admin/mentor-applications/${suspendedMentor.application.id}/status`,
      {
        method: "PATCH",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ status: "suspended" }),
      },
    )
    expect(suspend.status).toBe(200)

    const [oldMatch] = await testDb.db
      .select()
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.learner_user_id, learner.user.id),
          eq(schema.matches.mentor_user_id, suspendedMentor.user.id),
        ),
      )
    expect(oldMatch?.status).toBe("ended")
    expect(oldMatch?.ended_reason).toBe("mentor_suspended")
    expect((await activeMatch(learner.user.id))?.mentor_user_id).toBe(replacement.user.id)
  })
})
