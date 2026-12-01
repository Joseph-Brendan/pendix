import { randomUUID } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createFakeFlutterwaveClient, type FakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { schema } from "../src/db/schema.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import {
  approvePayoutRun,
  generateMonthlyMentorEarnings,
  getMentorPayoutDetails,
  mentorEarningsCsv,
  mentorEarningsOverview,
  mentorEarningsSummary,
  preparePayoutRun,
  saveMentorPayoutDetails,
  sendApprovedPayoutRun,
  settleTransferWebhook,
} from "../src/mentor-earnings.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const PAYOUT_KEY = "test-payout-encryption-key-32-bytes"
const PERIOD = "2026-11"
const PERIOD_START = new Date("2026-11-01T00:00:00.000Z")
const PERIOD_END = new Date("2026-12-01T00:00:00.000Z")
const NOW = new Date("2026-12-01T10:00:00.000Z").getTime()
const NEXT_PERIOD = "2026-12"
const NEXT_NOW = new Date("2027-01-01T10:00:00.000Z").getTime()

describe("mentor earnings and Flutterwave payouts", () => {
  let testDb: TestDatabase
  let flutterwave: FakeFlutterwaveClient
  let mailer: FakeMailer

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  beforeEach(async () => {
    flutterwave = createFakeFlutterwaveClient()
    mailer = createFakeMailer()
    await testDb.sql`TRUNCATE TABLE admin_flags, users CASCADE`
  })

  async function createUser(input: {
    readonly label: string
    readonly role?: string
    readonly accountKind?: "adult" | "teen"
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
    await saveMentorPayoutDetails(
      {
        db: testDb.db,
        flutterwave,
        payoutEncryptionKey: PAYOUT_KEY,
        now: () => NOW,
      },
      {
        mentorUserId: user.id,
        country: "NG",
        bankCode: "044",
        accountNumber: "0123456789",
      },
    )
    return { user, mentor: mentor! }
  }

  async function createMatch(input: {
    readonly learnerUserId: string
    readonly mentorUserId: string
    readonly matchedAt?: Date
    readonly endedAt?: Date | null
    readonly refundFlaggedAt?: Date | null
  }) {
    const [match] = await testDb.db
      .insert(schema.matches)
      .values({
        learner_user_id: input.learnerUserId,
        mentor_user_id: input.mentorUserId,
        status: input.endedAt ? "ended" : "active",
        matched_at: input.matchedAt ?? PERIOD_START,
        ended_at: input.endedAt ?? null,
        refund_flagged_at: input.refundFlaggedAt ?? null,
      })
      .returning()
    return match!
  }

  async function createMissedReview(input: {
    readonly match: typeof schema.matches.$inferSelect
    readonly dueAt: Date
  }) {
    const [review] = await testDb.db
      .insert(schema.reviews)
      .values({
        match_id: input.match.id,
        reviewer_user_id: input.match.mentor_user_id,
        learner_user_id: input.match.learner_user_id,
        week_key: input.dueAt.toISOString().slice(0, 10),
        status: "missed",
        grade_ids: [],
        feedback: "",
        due_at: input.dueAt,
        created_at: input.dueAt,
      })
      .returning()
    return review!
  }

  it("pays 3000 cents for three full-month learners and 333 cents for 10 of 30 days", async () => {
    const mentor = await createMentor("monthly-mentor")
    const fullMatches = []
    for (let index = 0; index < 3; index += 1) {
      const learner = await createUser({ label: `full-${index}` })
      fullMatches.push(
        await createMatch({
          learnerUserId: learner.id,
          mentorUserId: mentor.user.id,
          endedAt: PERIOD_END,
        }),
      )
    }
    const partialLearner = await createUser({ label: "partial" })
    const partialMatch = await createMatch({
      learnerUserId: partialLearner.id,
      mentorUserId: mentor.user.id,
      endedAt: new Date("2026-11-11T00:00:00.000Z"),
    })

    await generateMonthlyMentorEarnings({
      db: testDb.db,
      periodKey: PERIOD,
      now: () => NOW,
    })

    const rows = await testDb.db
      .select()
      .from(schema.earningsLedger)
      .where(
        and(
          eq(schema.earningsLedger.mentor_user_id, mentor.user.id),
          eq(schema.earningsLedger.reason, "monthly_earning"),
        ),
      )
    const byMatch = new Map(rows.map((row) => [row.match_id, row.delta_cents]))
    for (const match of fullMatches) expect(byMatch.get(match.id)).toBe(1000)
    expect(byMatch.get(partialMatch.id)).toBe(333)
    expect(
      fullMatches.reduce((sum, match) => sum + (byMatch.get(match.id) ?? 0), 0),
    ).toBe(3000)

    const summary = await mentorEarningsSummary(testDb.db, mentor.user.id, PERIOD)
    expect(summary.gross_cents).toBe(3333)
    expect(summary.deductions_cents).toBe(0)
    expect(summary.net_cents).toBe(3333)
  })

  it("pays nothing for a refund-flagged learner", async () => {
    const mentor = await createMentor("refund-mentor")
    const learner = await createUser({ label: "refunded-learner" })
    const match = await createMatch({
      learnerUserId: learner.id,
      mentorUserId: mentor.user.id,
      endedAt: PERIOD_END,
      refundFlaggedAt: new Date("2026-11-15T00:00:00.000Z"),
    })

    await generateMonthlyMentorEarnings({
      db: testDb.db,
      periodKey: PERIOD,
      now: () => NOW,
    })

    const rows = await testDb.db
      .select()
      .from(schema.earningsLedger)
      .where(eq(schema.earningsLedger.match_id, match.id))
    expect(rows).toHaveLength(0)
  })

  it("deducts 250 cents for each missed review", async () => {
    const mentor = await createMentor("missed-review-mentor")
    const learner = await createUser({ label: "missed-review-learner" })
    const match = await createMatch({
      learnerUserId: learner.id,
      mentorUserId: mentor.user.id,
      endedAt: PERIOD_END,
    })
    await createMissedReview({ match, dueAt: new Date("2026-11-08T23:59:59.000Z") })
    await createMissedReview({ match, dueAt: new Date("2026-11-15T23:59:59.000Z") })

    await generateMonthlyMentorEarnings({
      db: testDb.db,
      periodKey: PERIOD,
      now: () => NOW,
    })
    const summary = await mentorEarningsSummary(testDb.db, mentor.user.id, PERIOD)
    expect(summary.gross_cents).toBe(1000)
    expect(summary.deductions_cents).toBe(500)
    expect(summary.net_cents).toBe(500)

    const prepared = await preparePayoutRun({
      db: testDb.db,
      periodKey: PERIOD,
      payoutEncryptionKey: PAYOUT_KEY,
      now: () => NOW,
    })
    expect(prepared.payouts).toHaveLength(1)
    expect(prepared.payouts[0]?.gross_cents).toBe(1000)
    expect(prepared.payouts[0]?.deductions_cents).toBe(500)
    expect(prepared.payouts[0]?.amount_cents).toBe(500)
    expect(prepared.payouts[0]?.bank_country).toBe("NG")
    expect(prepared.payouts[0]?.bank_name).toBe("Access Bank")
    expect(prepared.payouts[0]?.account_name).toBe("Resolved Account")
    expect(prepared.payouts[0]?.account_number_masked).toBe("•••• 6789")
  })

  it("does not send a payout run before admin approval", async () => {
    const mentor = await createMentor("approval-mentor")
    const learner = await createUser({ label: "approval-learner" })
    await createMatch({
      learnerUserId: learner.id,
      mentorUserId: mentor.user.id,
      endedAt: PERIOD_END,
    })
    await generateMonthlyMentorEarnings({ db: testDb.db, periodKey: PERIOD, now: () => NOW })
    const prepared = await preparePayoutRun({
      db: testDb.db,
      periodKey: PERIOD,
      payoutEncryptionKey: PAYOUT_KEY,
      now: () => NOW,
    })
    expect(flutterwave.transfers).toHaveLength(0)
    await expect(
      sendApprovedPayoutRun({
        db: testDb.db,
        runId: prepared.run.id,
        flutterwave,
        mailer,
        webUrl: "http://127.0.0.1:5173",
        now: () => NOW,
        payoutEncryptionKey: PAYOUT_KEY,
      }),
    ).rejects.toMatchObject({ code: "PAYOUT_NOT_APPROVED" })
    expect(flutterwave.transfers).toHaveLength(0)
  })

  it("sends each transfer once when the same payout run is approved twice", async () => {
    const mentor = await createMentor("idempotent-mentor")
    const admin = await createUser({ label: "payout-admin", role: "admin" })
    const learner = await createUser({ label: "idempotent-learner" })
    await createMatch({
      learnerUserId: learner.id,
      mentorUserId: mentor.user.id,
      endedAt: PERIOD_END,
    })
    await generateMonthlyMentorEarnings({ db: testDb.db, periodKey: PERIOD, now: () => NOW })
    const prepared = await preparePayoutRun({
      db: testDb.db,
      periodKey: PERIOD,
      payoutEncryptionKey: PAYOUT_KEY,
      now: () => NOW,
    })

    const first = await approvePayoutRun({
      db: testDb.db,
      runId: prepared.run.id,
      adminUserId: admin.id,
      flutterwave,
      mailer,
      webUrl: "http://127.0.0.1:5173",
      now: () => NOW,
      payoutEncryptionKey: PAYOUT_KEY,
    })
    expect(first.sent).toBe(1)
    expect(flutterwave.transfers).toHaveLength(1)

    const second = await approvePayoutRun({
      db: testDb.db,
      runId: prepared.run.id,
      adminUserId: admin.id,
      flutterwave,
      mailer,
      webUrl: "http://127.0.0.1:5173",
      now: () => NOW + 60_000,
      payoutEncryptionKey: PAYOUT_KEY,
    })
    expect(second.sent).toBe(0)
    expect(flutterwave.transfers).toHaveLength(1)
  })

  it("rolls a failed transfer into the next month and emails the mentor", async () => {
    const mentor = await createMentor("rollover-mentor")
    const admin = await createUser({ label: "rollover-admin", role: "admin" })
    const learner = await createUser({ label: "rollover-learner" })
    await createMatch({
      learnerUserId: learner.id,
      mentorUserId: mentor.user.id,
      endedAt: PERIOD_END,
    })
    await generateMonthlyMentorEarnings({ db: testDb.db, periodKey: PERIOD, now: () => NOW })
    const prepared = await preparePayoutRun({
      db: testDb.db,
      periodKey: PERIOD,
      payoutEncryptionKey: PAYOUT_KEY,
      now: () => NOW,
    })
    await approvePayoutRun({
      db: testDb.db,
      runId: prepared.run.id,
      adminUserId: admin.id,
      flutterwave,
      mailer,
      webUrl: "http://127.0.0.1:5173",
      now: () => NOW,
      payoutEncryptionKey: PAYOUT_KEY,
    })
    const [novemberPayout] = await testDb.db
      .select()
      .from(schema.payouts)
      .where(eq(schema.payouts.run_id, prepared.run.id))
    expect(novemberPayout?.transfer_id).toBeTruthy()
    flutterwave.setTransferStatus(novemberPayout!.transfer_id!, "FAILED", "Account resolve failed")

    const settled = await settleTransferWebhook({
      db: testDb.db,
      flutterwave,
      mailer,
      webUrl: "http://127.0.0.1:5173",
      transferId: novemberPayout!.transfer_id!,
      now: () => NOW + 60_000,
    })
    expect(settled.status).toBe("failed")
    const [failedPayout] = await testDb.db
      .select()
      .from(schema.payouts)
      .where(eq(schema.payouts.id, novemberPayout!.id))
    expect(failedPayout?.status).toBe("failed")
    expect(failedPayout?.failure_reason).toContain("Account resolve failed")
    expect(mailer.sent.some((message) => message.to === mentor.user.email)).toBe(true)

    const next = await preparePayoutRun({
      db: testDb.db,
      periodKey: NEXT_PERIOD,
      payoutEncryptionKey: PAYOUT_KEY,
      now: () => NEXT_NOW,
    })
    expect(next.payouts).toHaveLength(1)
    expect(next.payouts[0]?.gross_cents).toBe(0)
    expect(next.payouts[0]?.rollover_cents).toBe(1000)
    expect(next.payouts[0]?.amount_cents).toBe(1000)
  })

  it("marks a payout paid from a verified transfer webhook", async () => {
    const mentor = await createMentor("webhook-mentor")
    const admin = await createUser({ label: "webhook-admin", role: "admin" })
    const learner = await createUser({ label: "webhook-learner" })
    await createMatch({
      learnerUserId: learner.id,
      mentorUserId: mentor.user.id,
      endedAt: PERIOD_END,
    })
    await generateMonthlyMentorEarnings({ db: testDb.db, periodKey: PERIOD, now: () => NOW })
    const prepared = await preparePayoutRun({
      db: testDb.db,
      periodKey: PERIOD,
      payoutEncryptionKey: PAYOUT_KEY,
      now: () => NOW,
    })
    await approvePayoutRun({
      db: testDb.db,
      runId: prepared.run.id,
      adminUserId: admin.id,
      flutterwave,
      mailer,
      webUrl: "http://127.0.0.1:5173",
      now: () => NOW,
      payoutEncryptionKey: PAYOUT_KEY,
    })
    const [payout] = await testDb.db
      .select()
      .from(schema.payouts)
      .where(eq(schema.payouts.run_id, prepared.run.id))
    flutterwave.setTransferStatus(payout!.transfer_id!, "SUCCESSFUL", "Successful")

    const settled = await settleTransferWebhook({
      db: testDb.db,
      flutterwave,
      mailer,
      webUrl: "http://127.0.0.1:5173",
      transferId: payout!.transfer_id!,
      now: () => NOW + 60_000,
    })
    expect(settled.status).toBe("paid")
    const [paid] = await testDb.db
      .select()
      .from(schema.payouts)
      .where(eq(schema.payouts.id, payout!.id))
    expect(paid?.status).toBe("paid")
    expect(paid?.paid_at).not.toBeNull()
  })

  it("encrypts account numbers in the database and masks them in responses", async () => {
    const mentor = await createMentor("encrypted-mentor")
    const [row] = await testDb.db
      .select()
      .from(schema.mentors)
      .where(eq(schema.mentors.user_id, mentor.user.id))
    expect(row?.payout_details_encrypted).toBeTruthy()
    expect(row?.payout_details_encrypted).not.toContain("0123456789")

    const details = await getMentorPayoutDetails({
      db: testDb.db,
      mentorUserId: mentor.user.id,
      payoutEncryptionKey: PAYOUT_KEY,
    })
    expect(details).toMatchObject({
      country: "NG",
      bank_name: "Access Bank",
      account_name: "Resolved Account",
      account_number_masked: "•••• 6789",
    })
    expect(details).not.toHaveProperty("account_number")
    expect(JSON.stringify(details)).not.toContain("0123456789")
    expect(flutterwave.resolvedAccounts).toHaveLength(1)
    expect(flutterwave.resolvedAccounts[0]?.account_bank).toBe("044")

    await expect(
      saveMentorPayoutDetails(
        {
          db: testDb.db,
          flutterwave,
          payoutEncryptionKey: PAYOUT_KEY,
          now: () => NOW,
        },
        {
          mentorUserId: mentor.user.id,
          country: "BJ",
          bankCode: "044",
          accountNumber: "0123456789",
        },
      ),
    ).rejects.toMatchObject({ code: "PAYOUT_COUNTRY_NOT_SUPPORTED" })
  })

  it("shows this month, past payouts and a CSV statement", async () => {
    const mentor = await createMentor("statement-mentor")
    const learner = await createUser({ label: "statement-learner" })
    await createMatch({
      learnerUserId: learner.id,
      mentorUserId: mentor.user.id,
      endedAt: PERIOD_END,
    })
    await generateMonthlyMentorEarnings({ db: testDb.db, periodKey: PERIOD, now: () => NOW })
    await preparePayoutRun({
      db: testDb.db,
      periodKey: PERIOD,
      payoutEncryptionKey: PAYOUT_KEY,
      now: () => NOW,
    })

    const overview = await mentorEarningsOverview(
      testDb.db,
      mentor.user.id,
      new Date("2026-11-20T10:00:00.000Z"),
      PAYOUT_KEY,
    )
    expect(overview.this_month.gross_cents).toBe(666)
    expect(overview.this_month.deductions_cents).toBe(0)
    expect(overview.this_month.net_cents).toBe(666)
    expect(overview.payout_details?.account_number_masked).toBe("•••• 6789")
    expect(overview.past_payouts).toHaveLength(1)
    expect(overview.past_payouts[0]?.period_key).toBe(PERIOD)

    const csv = await mentorEarningsCsv(testDb.db, mentor.user.id)
    expect(csv).toContain("monthly_earning")
    expect(csv).toContain("payout")
    expect(csv).toContain(PERIOD)
    expect(csv).not.toContain("0123456789")
  })
})
