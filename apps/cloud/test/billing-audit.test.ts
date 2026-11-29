import { randomUUID } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { verifyAndSettlePayment } from "../src/billing/credits-checkout.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { syncFlutterwavePlans } from "../src/billing/plans-sync.js"
import {
  cancelUserSubscription,
  createGroupCheckout,
  createUpgradeCheckout,
  handleSubscriptionRenewalEvent,
  processNextGroupRenewalReminderJob,
  refundPaymentAsAdmin,
} from "../src/billing/subscriptions.js"
import { getCreditBalance, insertCreditEntry } from "../src/credits.js"
import { schema } from "../src/db/schema.js"
import { getEntitlements } from "../src/entitlements.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-11-01T10:00:00.000Z").getTime()

function extractCookie(response: Response): string {
  const header = response.headers.get("set-cookie") ?? ""
  return header
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ")
}

function extractVerifyUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i.exec(text)
  if (!match) throw new Error(`No verify URL found in email: ${text}`)
  return match[0]
}

describe("AUDIT billing idempotency, refunds, renewals, upgrades and groups", () => {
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
      version: "audit",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      db: testDb.db,
      mailer,
      authSecret: AUTH_SECRET,
      apiUrl: "http://127.0.0.1:3001",
      webUrl: "https://app.pendix.dev",
      flwWebhookHash: "test-flw-webhook-secret-hash-audit",
      flutterwave,
      now: () => clock,
      rateLimit: {
        ipMax: 100_000,
        ipWindowMs: 60_000,
        userMax: 100_000,
        userWindowMs: 60_000,
      },
    })
    await syncFlutterwavePlans({
      db: testDb.db,
      flutterwave,
      ngnPricesJson: JSON.stringify({
        solo_monthly: 1_500_000,
        solo_two_month: 2_250_000,
        solo_yearly: 10_800_000,
        mentored_monthly: 3_750_000,
        mentored_two_month: 6_750_000,
        mentored_yearly: 36_000_000,
      }),
    })
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  async function createUser(label: string, role: "learner" | "admin" = "learner") {
    const email = `${label}-${randomUUID()}@example.com`
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "Password123!",
        display_name: `Billing ${label}`,
        dob: "1995-05-10",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const message = mailer.sent.find((item) => item.to === email)
    expect(message).toBeDefined()
    const url = new URL(extractVerifyUrl(message!.text))
    await app.request(`${url.pathname}${url.search}`)

    if (role !== "learner") {
      await testDb.db.update(schema.users).set({ role }).where(eq(schema.users.id, user.id))
    }

    const login = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "Password123!" }),
    })
    expect(login.status).toBe(200)
    mailer.clear()
    return { userId: user.id, email, cookie: extractCookie(login) }
  }

  async function userRow(userId: string) {
    const [row] = await testDb.db.select().from(schema.users).where(eq(schema.users.id, userId))
    return row!
  }

  async function creditPayment(userId: string, amountCents: number, credits: number): Promise<string> {
    const [payment] = await testDb.db
      .insert(schema.payments)
      .values({
        user_id: userId,
        payer_user_id: userId,
        kind: "credits",
        tx_ref: `audit_cred_${randomUUID()}`,
        flutterwave_tx_id: `flw_${randomUUID()}`,
        amount_cents: amountCents,
        currency: "USD",
        status: "paid",
        paid_at: new Date(clock),
        metadata: { credits },
      })
      .returning({ id: schema.payments.id })
    return payment!.id
  }

  it("AUDIT-5: refunding a credit pack removes its unspent credits and never goes below zero", async () => {
    const buyer = await createUser("refund-full")
    const admin = await createUser("refund-full-admin", "admin")
    const paymentId = await creditPayment(buyer.userId, 500, 10)
    await insertCreditEntry(testDb.db, {
      userId: buyer.userId,
      amount: 10,
      reason: "purchase",
      referenceId: paymentId,
    })

    const refund = await app.request(`/admin/refunds/${paymentId}`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "audit refund" }),
    })
    expect(refund.status).toBe(200)
    expect(await getCreditBalance(testDb.db, buyer.userId), "refunded credits must not stay spendable").toBe(0)

    const ledger = await testDb.db
      .select()
      .from(schema.creditLedger)
      .where(eq(schema.creditLedger.user_id, buyer.userId))
    expect(ledger.some((row) => row.reason === "refund" && row.reference_id === paymentId && row.delta === -10)).toBe(
      true,
    )
    expect(flutterwave.refundedTransactionIds.length).toBeGreaterThan(0)
  })

  it("AUDIT-5: a partly spent pack is refunded pro rata and only the unspent credits are removed", async () => {
    const buyer = await createUser("refund-partial")
    const admin = await createUser("refund-partial-admin", "admin")
    const paymentId = await creditPayment(buyer.userId, 500, 10)
    await insertCreditEntry(testDb.db, {
      userId: buyer.userId,
      amount: 10,
      reason: "purchase",
      referenceId: paymentId,
    })
    await insertCreditEntry(testDb.db, {
      userId: buyer.userId,
      amount: -4,
      reason: "session_grade",
      referenceId: "audit-spent-session",
    })
    expect(await getCreditBalance(testDb.db, buyer.userId)).toBe(6)

    const refund = await app.request(`/admin/refunds/${paymentId}`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "partly spent pack" }),
    })
    expect(refund.status).toBe(200)
    const body = (await refund.json()) as { amount_cents: number; credits_removed: number }
    expect(body.credits_removed, "only the 6 unspent credits come back").toBe(6)
    expect(body.amount_cents, "6 of 10 credits at 500 cents is 300 cents").toBe(300)
    expect(await getCreditBalance(testDb.db, buyer.userId)).toBe(0)
  })

  it("AUDIT-6: refunding a credit pack leaves an unrelated subscription active", async () => {
    const buyer = await createUser("refund-unrelated")
    const admin = await createUser("refund-unrelated-admin", "admin")
    const paymentId = await creditPayment(buyer.userId, 200, 3)
    await insertCreditEntry(testDb.db, {
      userId: buyer.userId,
      amount: 3,
      reason: "purchase",
      referenceId: paymentId,
    })
    const [subscription] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: buyer.userId,
        plan: "solo",
        period: "monthly",
        status: "active",
        current_period_start: new Date(clock),
        current_period_end: new Date(clock + 30 * DAY_MS),
      })
      .returning()

    const refund = await app.request(`/admin/refunds/${paymentId}`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "audit refund" }),
    })
    expect(refund.status).toBe(200)
    const [after] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscription!.id))
    expect(after?.status, "unrelated Solo subscription must stay active").toBe("active")
  })

  it("AUDIT-7: cancelling stops recurring billing and a later successful renewal is ignored", async () => {
    const user = await createUser("cancel-renew")
    const end = new Date(clock + 10 * DAY_MS)
    const [subscription] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: user.userId,
        plan: "solo",
        period: "monthly",
        status: "active",
        flutterwave_plan_id: "plan_solo_audit_cancel",
        flutterwave_subscription_id: "flw_sub_cancel_audit",
        current_period_start: new Date(clock),
        current_period_end: end,
      })
      .returning()

    const cancelled = await cancelUserSubscription({
      db: testDb.db,
      flutterwave,
      userId: user.userId,
      now: () => clock,
    })
    expect(cancelled.cancel_at_period_end).toBe(true)
    expect(flutterwave.cancelledSubscriptionIds).toContain("flw_sub_cancel_audit")

    const [afterCancel] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscription!.id))
    expect(afterCancel?.cancel_at_period_end).toBe(true)
    expect(afterCancel?.status).toBe("active")

    const result = await handleSubscriptionRenewalEvent({
      db: testDb.db,
      mailer,
      verified: {
        id: `renew_${randomUUID()}`,
        tx_ref: `renew_ref_${randomUUID()}`,
        flw_ref: "FLW-AUDIT-CANCELLED",
        amount_cents: 1000,
        currency: "USD",
        status: "successful",
        customer_email: user.email,
        payment_plan: "plan_solo_audit_cancel",
      },
      nowDate: new Date(end.getTime() + 1000),
    })
    expect(result.status, "a cancelled subscription must not be renewed").toBe("ignored")

    const [afterRenewal] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscription!.id))
    expect(afterRenewal?.current_period_end.getTime()).toBe(end.getTime())
    const renewalPayments = await testDb.db
      .select()
      .from(schema.payments)
      .where(and(eq(schema.payments.user_id, user.userId), eq(schema.payments.kind, "renewal")))
    expect(renewalPayments).toHaveLength(0)
  })

  it("AUDIT-8: upgrading cancels the Solo recurring plan and moves to the Mentored plan", async () => {
    const user = await createUser("upgrade")
    const [mentoredPlan] = await testDb.db
      .select()
      .from(schema.billingPlans)
      .where(
        and(
          eq(schema.billingPlans.plan, "mentored"),
          eq(schema.billingPlans.period, "monthly"),
          eq(schema.billingPlans.currency, "USD"),
        ),
      )
    expect(mentoredPlan?.flutterwave_plan_id).toBeTruthy()

    const [subscription] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: user.userId,
        plan: "solo",
        period: "monthly",
        status: "active",
        flutterwave_plan_id: "plan_solo_audit_upgrade",
        flutterwave_subscription_id: "flw_sub_solo_upgrade",
        current_period_start: new Date(clock),
        current_period_end: new Date(clock + 15 * DAY_MS),
      })
      .returning()

    const checkout = await createUpgradeCheckout({
      db: testDb.db,
      flutterwave,
      user: await userRow(user.userId),
      apiUrl: "http://127.0.0.1:3001",
      now: () => clock,
    })
    expect(checkout.amount_cents, "half of the 500 cent monthly difference").toBe(750)

    const transactionId = `upg_${randomUUID()}`
    flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: checkout.tx_ref,
      flw_ref: "FLW-AUDIT-UPGRADE",
      amount: checkout.amount_cents / 100,
      currency: "USD",
      status: "successful",
    })
    const settled = await verifyAndSettlePayment({
      db: testDb.db,
      flutterwave,
      transactionId,
      expectedTxRef: checkout.tx_ref,
      now: () => clock + 1000,
    })
    expect(settled.status).toBe("paid")

    const [after] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscription!.id))
    expect(after?.plan).toBe("mentored")
    expect(after?.flutterwave_plan_id).toBe(mentoredPlan!.flutterwave_plan_id)
    expect(after?.flutterwave_subscription_id, "the old Solo recurring id must not stay active").toBeNull()
    expect(flutterwave.cancelledSubscriptionIds).toContain("flw_sub_solo_upgrade")

    const activeSubscriptions = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(and(eq(schema.subscriptions.user_id, user.userId), eq(schema.subscriptions.status, "active")))
    expect(activeSubscriptions, "only one recurring plan may be active").toHaveLength(1)

    const entitlements = await getEntitlements(testDb.db, user.userId, new Date(clock + 1000))
    expect(entitlements.plan).toBe("mentored")
  })

  it("AUDIT-9: a renewal with the wrong amount, currency or plan is flagged and does not extend access", async () => {
    const user = await createUser("bad-renewal")
    const [soloPlan] = await testDb.db
      .select()
      .from(schema.billingPlans)
      .where(
        and(
          eq(schema.billingPlans.plan, "solo"),
          eq(schema.billingPlans.period, "monthly"),
          eq(schema.billingPlans.currency, "USD"),
        ),
      )
    expect(soloPlan?.flutterwave_plan_id).toBeTruthy()
    const soloPlanId = soloPlan!.flutterwave_plan_id!

    const end = new Date(clock)
    const [subscription] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: user.userId,
        plan: "solo",
        period: "monthly",
        currency: "USD",
        status: "active",
        flutterwave_plan_id: soloPlanId,
        current_period_start: new Date(clock - 30 * DAY_MS),
        current_period_end: end,
      })
      .returning()

    const bad = await handleSubscriptionRenewalEvent({
      db: testDb.db,
      mailer,
      verified: {
        id: `under_${randomUUID()}`,
        tx_ref: `under_ref_${randomUUID()}`,
        flw_ref: "FLW-AUDIT-UNDER",
        amount_cents: 1,
        currency: "EUR",
        status: "successful",
        customer_email: user.email,
        payment_plan: "plan_wrong_audit",
      },
      nowDate: new Date(end.getTime() + 1000),
    })
    expect(bad.status, "wrong amount, currency and plan must be flagged").toBe("flagged")

    const [after] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscription!.id))
    expect(after?.current_period_end.getTime()).toBe(end.getTime())

    const [flagged] = await testDb.db
      .select()
      .from(schema.payments)
      .where(and(eq(schema.payments.user_id, user.userId), eq(schema.payments.status, "flagged")))
    expect(flagged?.flag_reason).toContain("amount mismatch")

    const good = await handleSubscriptionRenewalEvent({
      db: testDb.db,
      mailer,
      verified: {
        id: `good_${randomUUID()}`,
        tx_ref: `good_ref_${randomUUID()}`,
        flw_ref: "FLW-AUDIT-GOOD",
        amount_cents: soloPlan!.amount_cents,
        currency: "USD",
        status: "successful",
        customer_email: user.email,
        payment_plan: soloPlanId,
      },
      nowDate: new Date(end.getTime() - 1000),
    })
    expect(good.status).toBe("renewed")
    const [extended] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscription!.id))
    expect(extended?.current_period_end.getTime()).toBe(end.getTime() + 30 * DAY_MS)
  })

  it("AUDIT-18: groups pay one-off per period, remind 5 days before the end, and renew every seat", async () => {
    const start = new Date(clock)
    const owner = await createUser("group-owner")
    const member = await createUser("group-member")

    const checkout = await createGroupCheckout({
      db: testDb.db,
      flutterwave,
      user: await userRow(owner.userId),
      name: "Audit Group",
      plan: "solo",
      period: "monthly",
      seats: 5,
      apiUrl: "http://127.0.0.1:3001",
      now: () => clock,
    })
    expect(checkout.amount_cents).toBe(4250)
    expect(
      flutterwave.checkouts.at(-1)?.payment_plan,
      "a group period is a one-off payment, not a recurring Flutterwave plan",
    ).toBeUndefined()

    const transactionId = `grp_${randomUUID()}`
    flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: checkout.tx_ref,
      flw_ref: "FLW-AUDIT-GROUP",
      amount: checkout.amount_cents / 100,
      currency: "USD",
      status: "successful",
    })
    const settled = await verifyAndSettlePayment({
      db: testDb.db,
      flutterwave,
      transactionId,
      expectedTxRef: checkout.tx_ref,
      now: () => clock,
    })
    expect(settled.status).toBe("paid")

    const [group] = await testDb.db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.owner_user_id, owner.userId))
    expect(group?.seat_count).toBe(5)
    const [subscription] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.group_id, group!.id))
    const periodEnd = new Date(start.getTime() + 30 * DAY_MS)
    expect(subscription?.current_period_end.getTime()).toBe(periodEnd.getTime())

    const [ownerMember] = await testDb.db
      .select()
      .from(schema.groupMembers)
      .where(
        and(eq(schema.groupMembers.group_id, group!.id), eq(schema.groupMembers.user_id, owner.userId)),
      )
    expect(ownerMember?.ends_at?.getTime()).toBe(periodEnd.getTime())

    await testDb.db.insert(schema.groupMembers).values({
      group_id: group!.id,
      user_id: member.userId,
      role: "member",
      seat_plan: "solo",
      ends_at: periodEnd,
      joined_at: start,
    })

    const reminderJob = (
      await testDb.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "group_renewal_reminder"))
    ).find((job) => (job.payload as { group_id?: string }).group_id === group!.id)
    expect(reminderJob).toBeDefined()
    expect(reminderJob!.run_at.getTime()).toBe(periodEnd.getTime() - 5 * DAY_MS)

    expect((await getEntitlements(testDb.db, member.userId, new Date(periodEnd.getTime() - DAY_MS))).plan).toBe(
      "solo",
    )
    expect((await getEntitlements(testDb.db, member.userId, new Date(periodEnd.getTime() + 1000))).plan).toBe("free")

    const reminder = await processNextGroupRenewalReminderJob({
      db: testDb.db,
      mailer,
      flutterwave,
      webUrl: "https://app.pendix.dev",
      apiUrl: "http://127.0.0.1:3001",
      now: () => periodEnd.getTime() - 5 * DAY_MS + 1000,
    })
    expect(reminder?.sent).toBe(true)
    const reminderEmail = mailer.sent.find((item) => item.to === owner.email)
    expect(reminderEmail).toBeDefined()
    expect(reminderEmail!.text).toContain("checkout.flutterwave.com")

    const [renewalPayment] = await testDb.db
      .select()
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.user_id, owner.userId),
          eq(schema.payments.kind, "group_renewal"),
          eq(schema.payments.status, "pending"),
        ),
      )
    expect(renewalPayment).toBeDefined()

    const renewalTransactionId = `grp_renew_${randomUUID()}`
    flutterwave.recordTransaction({
      id: renewalTransactionId,
      tx_ref: renewalPayment!.tx_ref,
      flw_ref: "FLW-AUDIT-GROUP-RENEW",
      amount: renewalPayment!.amount_cents / 100,
      currency: renewalPayment!.currency,
      status: "successful",
    })
    const renewed = await verifyAndSettlePayment({
      db: testDb.db,
      flutterwave,
      transactionId: renewalTransactionId,
      expectedTxRef: renewalPayment!.tx_ref,
      now: () => periodEnd.getTime() - 4 * DAY_MS,
    })
    expect(renewed.status).toBe("paid")

    const [renewedSubscription] = await testDb.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscription!.id))
    const newPeriodEnd = new Date(periodEnd.getTime() + 30 * DAY_MS)
    expect(renewedSubscription?.current_period_end.getTime()).toBe(newPeriodEnd.getTime())
    expect(renewedSubscription?.status).toBe("active")

    const seats = await testDb.db
      .select()
      .from(schema.groupMembers)
      .where(eq(schema.groupMembers.group_id, group!.id))
    expect(seats).toHaveLength(2)
    for (const seat of seats) {
      expect(seat.ends_at?.getTime(), "renewal extends every seat").toBe(newPeriodEnd.getTime())
    }

    expect((await getEntitlements(testDb.db, member.userId, new Date(periodEnd.getTime() + 1000))).plan).toBe("solo")
    expect((await getEntitlements(testDb.db, member.userId, new Date(newPeriodEnd.getTime() + 1000))).plan).toBe(
      "free",
    )
  })

  it("C12: a first payment with the wrong currency is flagged and grants no credits", async () => {
    const buyer = await createUser("currency-mismatch")
    const txRef = `c12_currency_${randomUUID()}`
    const [payment] = await testDb.db
      .insert(schema.payments)
      .values({
        user_id: buyer.userId,
        payer_user_id: buyer.userId,
        kind: "credits",
        tx_ref: txRef,
        amount_cents: 500,
        currency: "USD",
        status: "pending",
        metadata: { credits: 10 },
        created_at: new Date(clock),
        updated_at: new Date(clock),
      })
      .returning()
    const transactionId = `c12_currency_tx_${randomUUID()}`
    flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: txRef,
      flw_ref: "FLW-C12-CURRENCY",
      amount: 5,
      currency: "NGN",
      status: "successful",
    })

    const settled = await verifyAndSettlePayment({
      db: testDb.db,
      flutterwave,
      transactionId,
      expectedTxRef: txRef,
      now: () => clock,
    })
    expect(settled.status).toBe("flagged")
    expect(await getCreditBalance(testDb.db, buyer.userId)).toBe(0)
    const [flagged] = await testDb.db.select().from(schema.payments).where(eq(schema.payments.id, payment!.id))
    expect(flagged?.status).toBe("flagged")
    expect(flagged?.flag_reason).toContain("currency mismatch")
  })

  it("C12: a webhook with no payment row is ignored, not settled", async () => {
    const before = await testDb.db.select().from(schema.payments)
    const transactionId = `c12_orphan_${randomUUID()}`
    const txRef = `c12_orphan_ref_${randomUUID()}`
    flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: txRef,
      flw_ref: "FLW-C12-ORPHAN",
      amount: 5,
      currency: "USD",
      status: "successful",
    })

    const settled = await verifyAndSettlePayment({
      db: testDb.db,
      flutterwave,
      transactionId,
      expectedTxRef: txRef,
      now: () => clock,
    })
    expect(settled.status).toBe("ignored")
    expect(await testDb.db.select().from(schema.payments)).toHaveLength(before.length)
  })

  it("C12: upgrade proration covers the first day and the last day", async () => {
    const user = await createUser("upgrade-proration")
    const [subscription] = await testDb.db
      .insert(schema.subscriptions)
      .values({
        user_id: user.userId,
        plan: "solo",
        period: "monthly",
        status: "active",
        flutterwave_plan_id: "plan_solo_proration",
        flutterwave_subscription_id: "flw_sub_proration",
        current_period_start: new Date(clock),
        current_period_end: new Date(clock + 30 * DAY_MS),
      })
      .returning()

    const firstDay = await createUpgradeCheckout({
      db: testDb.db,
      flutterwave,
      user: await userRow(user.userId),
      apiUrl: "http://127.0.0.1:3001",
      now: () => clock,
    })
    expect(firstDay.amount_cents, "first day pays the full 1500 cent difference").toBe(1500)

    await testDb.db
      .update(schema.subscriptions)
      .set({ current_period_end: new Date(clock + DAY_MS) })
      .where(eq(schema.subscriptions.id, subscription!.id))
    const lastDay = await createUpgradeCheckout({
      db: testDb.db,
      flutterwave,
      user: await userRow(user.userId),
      apiUrl: "http://127.0.0.1:3001",
      now: () => clock,
    })
    expect(lastDay.amount_cents, "last day pays 1/30 of the difference").toBe(50)
  })

  it("C12: refunds are allowed at 6 days 23 hours and rejected at 7 days 1 minute", async () => {
    const admin = await createUser("refund-boundary-admin", "admin")
    const adminRow = await userRow(admin.userId)

    async function paidCreditPayment(userId: string): Promise<string> {
      const [payment] = await testDb.db
        .insert(schema.payments)
        .values({
          user_id: userId,
          payer_user_id: userId,
          kind: "credits",
          tx_ref: `c12_refund_${randomUUID()}`,
          flutterwave_tx_id: `flw_${randomUUID()}`,
          amount_cents: 200,
          currency: "USD",
          status: "paid",
          paid_at: new Date(clock),
          metadata: { credits: 3 },
        })
        .returning()
      return payment!.id
    }

    const allowedBuyer = await createUser("refund-6d23h")
    const allowedPayment = await paidCreditPayment(allowedBuyer.userId)
    const allowed = await refundPaymentAsAdmin({
      db: testDb.db,
      flutterwave,
      adminUser: adminRow,
      paymentId: allowedPayment,
      now: () => clock + 6 * DAY_MS + 23 * 60 * 60 * 1000,
    })
    expect(allowed.status).toBe("refunded")

    const lateBuyer = await createUser("refund-7d1m")
    const latePayment = await paidCreditPayment(lateBuyer.userId)
    await expect(
      refundPaymentAsAdmin({
        db: testDb.db,
        flutterwave,
        adminUser: adminRow,
        paymentId: latePayment,
        now: () => clock + 7 * DAY_MS + 60_000,
      }),
    ).rejects.toMatchObject({ code: "REFUND_WINDOW_EXPIRED" })
  })
})
