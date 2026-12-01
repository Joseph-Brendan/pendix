import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FakeModel } from "@pendix/grader"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { insertCreditEntry } from "../src/credits.js"
import { schema } from "../src/db/schema.js"
import { runWorkerScheduler } from "../src/jobs/scheduler.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-11-28T12:00:00.000Z")
const NOW_MS = NOW.getTime()

describe("AUDIT worker scheduler", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  async function insertUser(input: {
    readonly email: string
    readonly displayName?: string
    readonly dob?: string
    readonly accountKind?: string
    readonly status?: string
    readonly tz?: string
  }) {
    const [user] = await testDb.db
      .insert(schema.users)
      .values({
        email: input.email,
        display_name: input.displayName ?? "Scheduler Learner",
        dob: input.dob ?? "1995-05-10",
        account_kind: input.accountKind ?? "adult",
        status: input.status ?? "active",
        email_verified: true,
        tz: input.tz ?? "UTC",
      })
      .returning()
    return user!
  }

  async function seedGradedSession(userId: string, index: number) {
    const [session] = await testDb.db
      .insert(schema.sessions)
      .values({
        user_id: userId,
        source: "terminal",
        project_title: `scheduler-app-${index}`,
        model: "gemini-2.5-pro",
        status: "graded",
        tier: "credit",
        graded_at: new Date(NOW_MS - 60 * 60 * 1000),
        created_at: new Date(NOW_MS - 2 * 60 * 60 * 1000),
      })
      .returning()
    await testDb.db.insert(schema.sessionRecords).values({
      session_id: session!.id,
      redacted_json: {
        records: [
          {
            type: "start",
            session_id: `scheduler-${index}`,
            time: "2026-11-28T09:00:00.000Z",
            project_name: `scheduler-app-${index}`,
            provider: "google",
            model: "gemini-2.5-pro",
            teach_mode: false,
          },
          {
            type: "prompt",
            session_id: `scheduler-${index}`,
            time: "2026-11-28T09:00:01.000Z",
            text: "Add validation to src/scheduler.ts and run the unit test.",
            files: ["src/scheduler.ts"],
          },
        ],
      },
    })
  }

  it("AUDIT-11: two workers run every scheduled job once with a fake clock", async () => {
    const birthdayTeen = await insertUser({
      email: "scheduler-birthday@example.com",
      displayName: "Birthday Teen",
      dob: "2008-11-28",
      accountKind: "teen",
    })
    await testDb.db.insert(schema.guardians).values({
      email: "scheduler-guardian@example.com",
      teen_user_id: birthdayTeen.id,
      approved_at: new Date(NOW_MS - 30 * DAY_MS),
    })

    const graceUser = await insertUser({ email: "scheduler-grace@example.com" })
    await testDb.db.insert(schema.subscriptions).values({
      user_id: graceUser.id,
      plan: "solo",
      period: "monthly",
      status: "past_due",
      current_period_start: new Date(NOW_MS - 40 * DAY_MS),
      current_period_end: new Date(NOW_MS - 10 * DAY_MS),
      grace_until: new Date(NOW_MS - 60 * 60 * 1000),
    })

    const reminderUser = await insertUser({ email: "scheduler-reminder@example.com" })
    await testDb.db.insert(schema.jobs).values({
      kind: "renewal_reminder",
      payload: {
        user_id: reminderUser.id,
        plan: "solo",
        period_end: new Date(NOW_MS + 5 * DAY_MS).toISOString(),
      },
      status: "pending",
      run_at: new Date(NOW_MS - 60 * 60 * 1000),
      created_at: new Date(NOW_MS - 60 * 60 * 1000),
      updated_at: new Date(NOW_MS - 60 * 60 * 1000),
    })

    const groupOwner = await insertUser({ email: "scheduler-group-owner@example.com" })
    const [group] = await testDb.db
      .insert(schema.groups)
      .values({ owner_user_id: groupOwner.id, name: "Scheduler Group", seat_count: 3 })
      .returning()
    const groupPeriodEnd = new Date(NOW_MS + 5 * DAY_MS)
    const [groupSub] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: groupOwner.id,
        group_id: group!.id,
        plan: "solo",
        period: "monthly",
        currency: "USD",
        status: "active",
        current_period_start: new Date(NOW_MS - 25 * DAY_MS),
        current_period_end: groupPeriodEnd,
      })
      .returning()
    await testDb.db.insert(schema.groupMembers).values({
      group_id: group!.id,
      user_id: groupOwner.id,
      role: "owner",
      seat_plan: "solo",
      ends_at: groupPeriodEnd,
      joined_at: new Date(NOW_MS - 25 * DAY_MS),
    })
    await testDb.db.insert(schema.jobs).values({
      kind: "group_renewal_reminder",
      payload: {
        group_id: group!.id,
        subscription_id: groupSub!.id,
        period_end: groupPeriodEnd.toISOString(),
      },
      status: "pending",
      run_at: new Date(NOW_MS - 60 * 60 * 1000),
      created_at: new Date(NOW_MS - 60 * 60 * 1000),
      updated_at: new Date(NOW_MS - 60 * 60 * 1000),
    })

    const weeklyUsers: Array<{ id: string; email: string }> = []
    for (const [index, email] of ["scheduler-week-a@example.com", "scheduler-week-b@example.com"].entries()) {
      const user = await insertUser({ email })
      weeklyUsers.push({ id: user.id, email })
      await insertCreditEntry(testDb.db, {
        userId: user.id,
        amount: 5,
        reason: "purchase",
        referenceId: `scheduler-week-pack-${index}`,
      })
      await seedGradedSession(user.id, index * 2 + 1)
      await seedGradedSession(user.id, index * 2 + 2)
    }

    const flutterwave = createFakeFlutterwaveClient()
    const deps = {
      db: testDb.db,
      mailer,
      webUrl: "https://app.pendix.dev",
      apiUrl: "http://127.0.0.1:3001",
      flutterwave,
      payoutEncryptionKey: "test-payout-encryption-key-32-bytes",
      now: () => NOW_MS,
      logger: createLogger({ level: "silent" }),
      modelFactory: (spec: Parameters<FakeModel["asLanguageModel"]>[0]) => new FakeModel().asLanguageModel(spec),
    }

    const [first, second] = await Promise.all([runWorkerScheduler(deps), runWorkerScheduler(deps)])
    const ran = [...first.ran, ...second.ran]
    const skipped = [...first.skipped, ...second.skipped]
    const expected = [
      "birthday_promotion",
      "grace_expiry",
      "renewal_reminders",
      "group_renewal_reminders",
      "weekly_assessments",
      "mentor_probation",
      "mentor_matching",
      "mentor_weekly_review",
      "message_maintenance",
      "mentor_earnings",
    ]
    for (const name of expected) {
      expect(ran.filter((item) => item === name), `${name} must run once`).toHaveLength(1)
      expect(skipped.filter((item) => item === name), `${name} must be skipped once`).toHaveLength(1)
    }
    expect(first.errors).toEqual([])
    expect(second.errors).toEqual([])

    const [promoted] = await testDb.db.select().from(schema.users).where(eq(schema.users.id, birthdayTeen.id))
    expect(promoted?.account_kind).toBe("adult")
    expect(mailer.sent.filter((message) => message.to === "scheduler-birthday@example.com")).toHaveLength(1)
    expect(mailer.sent.filter((message) => message.to === "scheduler-guardian@example.com")).toHaveLength(1)

    const [expired] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.user_id, graceUser.id))
    expect(expired?.status).toBe("expired")
    expect(
      mailer.sent.filter(
        (message) => message.to === "scheduler-grace@example.com" && message.subject.includes("moved to Free"),
      ),
    ).toHaveLength(1)

    expect(
      mailer.sent.filter(
        (message) => message.to === "scheduler-reminder@example.com" && message.subject.includes("ends in 5 days"),
      ),
    ).toHaveLength(1)
    expect(
      mailer.sent.filter(
        (message) => message.to === "scheduler-group-owner@example.com" && message.subject.includes("group plan"),
      ),
    ).toHaveLength(1)

    for (const user of weeklyUsers) {
      const assessments = await testDb.db
        .select()
        .from(schema.assessments)
        .where(eq(schema.assessments.user_id, user.id))
      expect(assessments, "one weekly assessment per learner").toHaveLength(1)
      expect(
        mailer.sent.filter(
          (message) => message.to === user.email && message.subject === "Your weekly check is ready",
        ),
      ).toHaveLength(1)
    }

    const runs = await testDb.db.select().from(schema.schedulerRuns)
    expect(runs.filter((run) => run.completed_at !== null)).toHaveLength(expected.length)
  })
})
