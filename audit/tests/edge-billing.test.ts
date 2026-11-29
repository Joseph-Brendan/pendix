import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createUpgradeCheckout, handleSubscriptionRenewalEvent } from "../../apps/cloud/src/billing/subscriptions.js"
import { createGroupCheckout } from "../../apps/cloud/src/billing/subscriptions.js"
import { verifyAndSettlePayment } from "../../apps/cloud/src/billing/credits-checkout.js"
import { getCreditBalance, insertCreditEntry } from "../../apps/cloud/src/credits.js"
import { schema } from "../../apps/cloud/src/db/schema.js"
import {
  createActiveAdult,
  createAuditCloud,
  seedSubscription,
  uniqueEmail,
  type AuditCloud,
} from "./helpers/cloud.js"

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-11-01T10:00:00.000Z").getTime()

describe("AUDIT billing edge cases", () => {
  let cloud: AuditCloud

  beforeAll(async () => {
    cloud = await createAuditCloud({ now: () => NOW })
  })

  afterAll(async () => {
    if (cloud) await cloud.close()
  })

  async function paidCreditPayment(userId: string, credits: number): Promise<string> {
    const [payment] = await cloud.db
      .insert(schema.payments)
      .values({
        user_id: userId,
        payer_user_id: userId,
        kind: "credits",
        tx_ref: `audit_cred_${randomUUID()}`,
        flutterwave_tx_id: `flw_${randomUUID()}`,
        amount_cents: credits * 100,
        currency: "USD",
        status: "paid",
        paid_at: new Date(NOW),
        metadata: { credits },
      })
      .returning({ id: schema.payments.id })
    return payment!.id
  }

  it("AUDIT-5: refunding a credit pack removes the credits it granted", async () => {
    const buyer = await createActiveAdult(cloud)
    const admin = await createActiveAdult(cloud, { role: "admin" })
    await insertCreditEntry(cloud.db, {
      userId: buyer.userId,
      amount: 10,
      reason: "purchase",
      referenceId: "audit-pack-purchase",
    })
    const paymentId = await paidCreditPayment(buyer.userId, 10)

    const refund = await cloud.app.request(`/admin/refunds/${paymentId}`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "audit refund" }),
    })
    expect(refund.status).toBe(200)
    expect(await getCreditBalance(cloud.db, buyer.userId), "refunded credits must not stay spendable").toBe(0)
  })

  it("AUDIT-6: refunding a credit pack does not cancel an unrelated subscription", async () => {
    const buyer = await createActiveAdult(cloud)
    const admin = await createActiveAdult(cloud, { role: "admin" })
    await insertCreditEntry(cloud.db, {
      userId: buyer.userId,
      amount: 3,
      reason: "purchase",
      referenceId: "audit-pack-purchase-2",
    })
    const subscriptionId = await seedSubscription(cloud, buyer.userId, { plan: "solo" })
    const paymentId = await paidCreditPayment(buyer.userId, 3)

    const refund = await cloud.app.request(`/admin/refunds/${paymentId}`, {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "audit refund" }),
    })
    expect(refund.status).toBe(200)

    const [subscription] = await cloud.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscriptionId))
    expect(subscription?.status, "unrelated Solo subscription must stay active").toBe("active")
  })

  it("AUDIT-7: a successful renewal webhook does not renew a cancelled subscription", async () => {
    const user = await createActiveAdult(cloud)
    const end = new Date(NOW)
    const subscriptionId = await seedSubscription(cloud, user.userId, {
      plan: "solo",
      end,
      cancelAtPeriodEnd: true,
      flutterwavePlanId: "plan_solo_audit",
    })

    const result = await handleSubscriptionRenewalEvent({
      db: cloud.db,
      mailer: cloud.mailer,
      verified: {
        id: `renew_${randomUUID()}`,
        tx_ref: `renew_ref_${randomUUID()}`,
        flw_ref: "FLW-AUDIT-RENEW",
        amount_cents: 1000,
        currency: "USD",
        status: "successful",
        customer_email: user.email,
        payment_plan: "plan_solo_audit",
      },
      nowDate: new Date(NOW + 1000),
    })

    expect(result.status, "cancelled subscription must not be renewed").toBe("ignored")
    const [row] = await cloud.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.id, subscriptionId))
    expect(row?.current_period_end.getTime()).toBe(end.getTime())
  })

  it("AUDIT-8: upgrading to Mentored moves the recurring Flutterwave plan as well", async () => {
    const user = await createActiveAdult(cloud)
    const subscriptionId = await seedSubscription(cloud, user.userId, {
      plan: "solo",
      end: new Date(NOW + 15 * DAY_MS),
      flutterwavePlanId: "plan_solo_audit",
    })

    const checkout = await createUpgradeCheckout({
      db: cloud.db,
      flutterwave: cloud.flutterwave,
      user: (await cloud.db.select().from(schema.users).where(eq(schema.users.id, user.userId)))[0]!,
      apiUrl: "http://127.0.0.1:3001",
      now: () => NOW,
    })
    const transactionId = `upg_${randomUUID()}`
    cloud.flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: checkout.tx_ref,
      flw_ref: "FLW-AUDIT-UPGRADE",
      amount: checkout.amount_cents / 100,
      currency: "USD",
      status: "successful",
    })
    const settled = await verifyAndSettlePayment({
      db: cloud.db,
      flutterwave: cloud.flutterwave,
      transactionId,
      expectedTxRef: checkout.tx_ref,
      now: () => NOW + 1000,
    })
    expect(settled.status).toBe("paid")

    const [row] = await cloud.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.id, subscriptionId))
    expect(row?.plan).toBe("mentored")
    expect(
      row?.flutterwave_plan_id,
      "a Mentored subscription must not keep charging the Solo recurring plan",
    ).not.toBe("plan_solo_audit")
  })

  it("AUDIT-9: a renewal for the wrong amount or currency is not accepted as paid", async () => {
    const user = await createActiveAdult(cloud)
    const end = new Date(NOW)
    const subscriptionId = await seedSubscription(cloud, user.userId, {
      plan: "solo",
      end,
      flutterwavePlanId: "plan_solo_underpay",
    })

    const result = await handleSubscriptionRenewalEvent({
      db: cloud.db,
      mailer: cloud.mailer,
      verified: {
        id: `under_${randomUUID()}`,
        tx_ref: `under_ref_${randomUUID()}`,
        flw_ref: "FLW-AUDIT-UNDER",
        amount_cents: 1,
        currency: "EUR",
        status: "successful",
        customer_email: user.email,
        payment_plan: "plan_solo_underpay",
      },
      nowDate: new Date(NOW + 1000),
    })

    expect(result.status, "wrong amount and currency must be flagged, not renewed").not.toBe("renewed")
    const [row] = await cloud.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.id, subscriptionId))
    expect(row?.current_period_end.getTime()).toBe(end.getTime())
  })

  it("AUDIT-18: a monthly group checkout creates a recurring payment plan", async () => {
    const owner = await createActiveAdult(cloud)
    const user = (await cloud.db.select().from(schema.users).where(eq(schema.users.id, owner.userId)))[0]!
    const checkout = await createGroupCheckout({
      db: cloud.db,
      flutterwave: cloud.flutterwave,
      user,
      name: "Audit Group",
      plan: "solo",
      period: "monthly",
      seats: 5,
      apiUrl: "http://127.0.0.1:3001",
      now: () => NOW,
    })
    expect(checkout.amount_cents).toBe(4250)
    expect(
      cloud.flutterwave.checkouts.at(-1)?.payment_plan,
      "group monthly billing must be recurring, not a one-off charge",
    ).toBeTruthy()
  })

  it("AUDIT-16: deleting an account cancels its Flutterwave subscription", async () => {
    const user = await createActiveAdult(cloud)
    await seedSubscription(cloud, user.userId, {
      plan: "solo",
      flutterwaveSubscriptionId: "flw_sub_delete_audit",
    })

    const deleted = await cloud.app.request("/me", {
      method: "DELETE",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    })
    expect(deleted.status).toBe(200)
    expect(
      cloud.flutterwave.cancelledSubscriptionIds,
      "an active recurring charge must be cancelled before deleting the account",
    ).toContain("flw_sub_delete_audit")
  })

  it("AUDIT-17: complete-signup cannot reopen a closed account", async () => {
    const email = uniqueEmail("audit-closed")
    const [user] = await cloud.db
      .insert(schema.users)
      .values({
        email,
        display_name: "Closed Learner",
        dob: "1995-01-01",
        account_kind: "adult",
        status: "closed",
        email_verified: true,
      })
      .returning()
    const sessionToken = `audit_session_${randomUUID()}`
    await cloud.db.insert(schema.authSessions).values({
      user_id: user!.id,
      token: sessionToken,
      expires_at: new Date(NOW + DAY_MS),
    })

    const response = await cloud.app.request("/auth/complete-signup", {
      method: "POST",
      headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        display_name: "Closed Learner",
        dob: "1995-01-01",
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(response.status, "closed accounts must stay closed").toBeGreaterThanOrEqual(400)
    const [row] = await cloud.db.select().from(schema.users).where(eq(schema.users.id, user!.id))
    expect(row?.status).toBe("closed")
  })
})
