import { and, desc, eq, inArray, isNull, like, or } from "drizzle-orm"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import { writeAuditLog } from "../audit.js"
import type { FlutterwaveClient } from "../billing/flutterwave.js"
import { getCreditBalance, insertCreditEntry } from "../credits.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { getEntitlements } from "../entitlements.js"
import { AppError } from "../errors.js"
import type { Mailer } from "../mailer.js"
import { approvePayoutRun, listPayoutRunsForAdmin } from "../mentor-earnings.js"
import { requireAuth, type AuthVariables } from "../middleware/auth.js"

const CreditGrantSchema = z.object({
  amount: z.number().int().min(1).max(10_000),
  note: z.string().trim().min(3).max(300),
})

export interface AdminRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly flutterwave: FlutterwaveClient
  readonly mailer?: Mailer
  readonly payoutEncryptionKey: string
  readonly webUrl: string
  readonly now: () => number
}

function requireAdmin(user: { readonly role: string }) {
  if (user.role !== "admin") {
    throw new AppError(403, "FORBIDDEN", "Admin access required.")
  }
}

export function createAdminRoutes(deps: AdminRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)

  router.get("/admin/users", authMiddleware, async (c) => {
    const admin = c.get("user")!
    requireAdmin(admin)
    const query = c.req.query("email")?.trim().toLowerCase()
    if (!query || query.length < 3) {
      return c.json({ users: [] })
    }
    const nowDate = new Date(deps.now())
    const userRows = await deps.db
      .select()
      .from(schema.users)
      .where(like(schema.users.email, `%${query}%`))
      .limit(20)

    const users = await Promise.all(
      userRows.map(async (user) => {
        const [entitlements, credits, groups, guardianLinks] = await Promise.all([
          getEntitlements(deps.db, user.id, nowDate),
          getCreditBalance(deps.db, user.id),
          deps.db
            .select({
              group_id: schema.groups.id,
              name: schema.groups.name,
              role: schema.groupMembers.role,
              seat_plan: schema.groupMembers.seat_plan,
              ends_at: schema.groupMembers.ends_at,
            })
            .from(schema.groupMembers)
            .innerJoin(schema.groups, eq(schema.groupMembers.group_id, schema.groups.id))
            .where(eq(schema.groupMembers.user_id, user.id)),
          deps.db
            .select({
              id: schema.guardians.id,
              guardian_user_id: schema.guardians.guardian_user_id,
              email: schema.guardians.email,
              teen_user_id: schema.guardians.teen_user_id,
              approved_at: schema.guardians.approved_at,
            })
            .from(schema.guardians)
            .where(
              or(
                eq(schema.guardians.teen_user_id, user.id),
                eq(schema.guardians.guardian_user_id, user.id),
                eq(schema.guardians.email, user.email),
              ),
            ),
        ])
        return {
          id: user.id,
          email: user.email,
          display_name: user.display_name,
          role: user.role,
          account_kind: user.account_kind,
          status: user.status,
          plan: entitlements.plan,
          credits,
          groups: groups.map((group) => ({
            ...group,
            ends_at: group.ends_at ? group.ends_at.toISOString() : null,
          })),
          guardian_links: guardianLinks.map((link) => ({
            ...link,
            approved_at: link.approved_at ? link.approved_at.toISOString() : null,
          })),
        }
      }),
    )
    return c.json({ users })
  })

  router.post("/admin/users/:userId/credits", authMiddleware, async (c) => {
    const admin = c.get("user")!
    requireAdmin(admin)
    const userId = z.string().uuid().parse(c.req.param("userId"))
    const body = CreditGrantSchema.parse(await c.req.json())
    const [target] = await deps.db.select().from(schema.users).where(eq(schema.users.id, userId))
    if (!target) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.")
    }
    const nowDate = new Date(deps.now())
    const before = await getCreditBalance(deps.db, userId)
    const entry = await insertCreditEntry(deps.db, {
      userId,
      amount: body.amount,
      reason: "admin_grant",
      note: body.note,
      createdAt: nowDate,
    })
    const after = before + body.amount
    await writeAuditLog(deps.db, {
      actorUserId: admin.id,
      action: "user.credits_grant",
      targetType: "user",
      targetId: userId,
      before: { credits: before },
      after: { credits: after, amount: body.amount, note: body.note, ledger_id: entry.id },
      createdAt: nowDate,
    })
    return c.json({ user_id: userId, balance: after, granted: body.amount, note: body.note })
  })

  router.get("/admin/flags", authMiddleware, async (c) => {
    const admin = c.get("user")!
    requireAdmin(admin)

    const [probationFlags, messageFlags, lateReplyFlags, marketingBlocked, refundRequests, refunds, failedJobs, payoutRuns] = await Promise.all([
      deps.db
        .select()
        .from(schema.adminFlags)
        .where(and(eq(schema.adminFlags.type, "mentor_probation"), isNull(schema.adminFlags.resolved_at)))
        .orderBy(desc(schema.adminFlags.created_at))
        .limit(50),
      deps.db
        .select()
        .from(schema.messageFlags)
        .where(isNull(schema.messageFlags.resolved_at))
        .orderBy(desc(schema.messageFlags.created_at))
        .limit(50),
      deps.db
        .select()
        .from(schema.adminFlags)
        .where(and(eq(schema.adminFlags.type, "mentor_late_replies"), isNull(schema.adminFlags.resolved_at)))
        .orderBy(desc(schema.adminFlags.created_at))
        .limit(50),
      deps.db
        .select()
        .from(schema.adminFlags)
        .where(and(eq(schema.adminFlags.type, "marketing_email_blocked"), isNull(schema.adminFlags.resolved_at)))
        .orderBy(desc(schema.adminFlags.created_at))
        .limit(50),
      deps.db
        .select()
        .from(schema.adminFlags)
        .where(and(eq(schema.adminFlags.type, "guardian_refund_request"), isNull(schema.adminFlags.resolved_at)))
        .orderBy(desc(schema.adminFlags.created_at))
        .limit(50),
      deps.db
        .select({
          payment: schema.payments,
          email: schema.users.email,
          display_name: schema.users.display_name,
        })
        .from(schema.payments)
        .innerJoin(schema.users, eq(schema.payments.user_id, schema.users.id))
        .where(inArray(schema.payments.status, ["flagged", "refunded"]))
        .orderBy(desc(schema.payments.created_at))
        .limit(50),
      deps.db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.status, "failed"))
        .orderBy(desc(schema.jobs.updated_at))
        .limit(50),
      deps.db
        .select({
          payout: schema.payouts,
          email: schema.users.email,
          display_name: schema.users.display_name,
        })
        .from(schema.payouts)
        .innerJoin(schema.users, eq(schema.payouts.mentor_user_id, schema.users.id))
        .where(inArray(schema.payouts.status, ["pending", "approved", "processing", "failed"]))
        .orderBy(desc(schema.payouts.created_at))
        .limit(50),
    ])

    const mentorIds = probationFlags
      .map((flag) => flag.target_id)
      .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    const mentorRows = mentorIds.length
      ? await deps.db
          .select({
            mentor: schema.mentors,
            email: schema.users.email,
            display_name: schema.users.display_name,
          })
          .from(schema.mentors)
          .innerJoin(schema.users, eq(schema.mentors.user_id, schema.users.id))
          .where(inArray(schema.mentors.id, mentorIds))
      : []
    const mentorById = new Map(mentorRows.map((row) => [row.mentor.id, row]))

    return c.json({
      mentor_probation: probationFlags.map((flag) => {
        const mentor = mentorById.get(flag.target_id)
        return {
          id: flag.id,
          mentor_id: flag.target_id,
          reason: flag.reason,
          details: flag.details,
          created_at: flag.created_at.toISOString(),
          email: mentor?.email ?? null,
          display_name: mentor?.display_name ?? null,
          rating: mentor?.mentor.rating ?? null,
          spot_check_agreement: mentor?.mentor.spot_check_agreement ?? null,
        }
      }),
      messages: messageFlags.map((flag) => ({
        id: flag.id,
        thread_id: flag.thread_id,
        sender_user_id: flag.sender_user_id,
        recipient_user_id: flag.recipient_user_id,
        message_body: flag.message_body,
        kind: flag.kind,
        priority: flag.priority,
        reason: flag.reason,
        created_at: flag.created_at.toISOString(),
      })),
      late_replies: lateReplyFlags.map((flag) => ({
        id: flag.id,
        target_id: flag.target_id,
        reason: flag.reason,
        details: flag.details,
        created_at: flag.created_at.toISOString(),
      })),
      marketing_blocked: marketingBlocked.map((flag) => ({
        id: flag.id,
        target_id: flag.target_id,
        reason: flag.reason,
        details: flag.details,
        created_at: flag.created_at.toISOString(),
      })),
      refund_requests: refundRequests.map((flag) => ({
        id: flag.id,
        payment_id: flag.target_id,
        reason: flag.reason,
        details: flag.details,
        created_at: flag.created_at.toISOString(),
      })),
      refunds: refunds.map((row) => ({
        id: row.payment.id,
        user_id: row.payment.user_id,
        email: row.email,
        display_name: row.display_name,
        tx_ref: row.payment.tx_ref,
        amount_cents: row.payment.amount_cents,
        currency: row.payment.currency,
        status: row.payment.status,
        created_at: row.payment.created_at.toISOString(),
      })),
      failed_jobs: failedJobs.map((job) => ({
        id: job.id,
        kind: job.kind,
        attempts: job.attempts,
        last_error: job.last_error,
        updated_at: job.updated_at.toISOString(),
      })),
      payout_runs: payoutRuns.map((row) => ({
        id: row.payout.id,
        mentor_user_id: row.payout.mentor_user_id,
        email: row.email,
        display_name: row.display_name,
        period_key: row.payout.period_key,
        gross_cents: row.payout.gross_cents,
        deductions_cents: row.payout.deductions_cents,
        rollover_cents: row.payout.rollover_cents,
        amount_cents: row.payout.amount_cents,
        currency: row.payout.currency,
        status: row.payout.status,
        reference: row.payout.reference,
        account_name: row.payout.account_name,
        bank_name: row.payout.bank_name,
        bank_country: row.payout.bank_country,
        account_number_masked: row.payout.account_number_masked,
        transfer_id: row.payout.transfer_id,
        failure_reason: row.payout.failure_reason,
        created_at: row.payout.created_at.toISOString(),
      })),
    })
  })

  router.get("/admin/payout-runs", authMiddleware, async (c) => {
    const admin = c.get("user")!
    requireAdmin(admin)
    const runs = await listPayoutRunsForAdmin(deps.db)
    const mentorIds = [...new Set(runs.flatMap((run) => run.payouts.map((payout) => payout.mentor_user_id)))]
    const mentors = mentorIds.length
      ? await deps.db
          .select({ id: schema.users.id, email: schema.users.email, display_name: schema.users.display_name })
          .from(schema.users)
          .where(inArray(schema.users.id, mentorIds))
      : []
    const mentorById = new Map(mentors.map((mentor) => [mentor.id, mentor]))
    return c.json({
      runs: runs.map(({ run, payouts }) => ({
        id: run.id,
        period_key: run.period_key,
        status: run.status,
        prepared_at: run.prepared_at.toISOString(),
        approved_at: run.approved_at ? run.approved_at.toISOString() : null,
        sent_at: run.sent_at ? run.sent_at.toISOString() : null,
        payouts: payouts.map((payout) => {
          const mentor = mentorById.get(payout.mentor_user_id)
          return {
            id: payout.id,
            mentor_user_id: payout.mentor_user_id,
            email: mentor?.email ?? null,
            display_name: mentor?.display_name ?? null,
            gross_cents: payout.gross_cents,
            deductions_cents: payout.deductions_cents,
            rollover_cents: payout.rollover_cents,
            amount_cents: payout.amount_cents,
            currency: payout.currency,
            status: payout.status,
            reference: payout.reference,
            account_name: payout.account_name,
            bank_name: payout.bank_name,
            bank_country: payout.bank_country,
            account_number_masked: payout.account_number_masked,
            transfer_id: payout.transfer_id,
            failure_reason: payout.failure_reason,
            paid_at: payout.paid_at ? payout.paid_at.toISOString() : null,
            created_at: payout.created_at.toISOString(),
          }
        }),
      })),
    })
  })

  router.post("/admin/payout-runs/:id/approve", authMiddleware, async (c) => {
    const admin = c.get("user")!
    requireAdmin(admin)
    const runId = z.string().uuid().parse(c.req.param("id"))
    const result = await approvePayoutRun({
      db: deps.db,
      runId,
      adminUserId: admin.id,
      flutterwave: deps.flutterwave,
      mailer: deps.mailer,
      payoutEncryptionKey: deps.payoutEncryptionKey,
      webUrl: deps.webUrl,
      now: deps.now,
    })
    return c.json({
      run: {
        id: result.run.id,
        period_key: result.run.period_key,
        status: result.run.status,
        approved_at: result.run.approved_at ? result.run.approved_at.toISOString() : null,
        sent_at: result.run.sent_at ? result.run.sent_at.toISOString() : null,
      },
      sent: result.sent,
      payouts: result.payouts.map((payout) => ({
        id: payout.id,
        mentor_user_id: payout.mentor_user_id,
        amount_cents: payout.amount_cents,
        currency: payout.currency,
        status: payout.status,
        reference: payout.reference,
        transfer_id: payout.transfer_id,
        failure_reason: payout.failure_reason,
      })),
    })
  })

  return router
}
