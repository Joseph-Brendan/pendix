import { and, desc, eq, isNull } from "drizzle-orm"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import { cancelUserSubscription } from "../billing/subscriptions.js"
import type { FlutterwaveClient } from "../billing/flutterwave.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { deleteUserAccount } from "../account-deletion.js"
import { AppError } from "../errors.js"
import {
  approveGuardianSkillRecord,
  getGuardianDashboard,
  pauseGuardianTeen,
  resumeGuardianTeen,
} from "../guardian-dashboard.js"
import { assertGuardianOf } from "../messages.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"

const ConfirmSchema = z.object({ confirm: z.literal(true) }).strict()
const RefundRequestSchema = z
  .object({
    reason: z.string().trim().min(5).max(500),
    payment_id: z.string().uuid().optional(),
  })
  .strict()

export interface GuardianDashboardRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly flutterwave: FlutterwaveClient
  readonly authSecret: string
  readonly apiUrl: string
  readonly webUrl: string
  readonly now: () => number
}

async function teenForGuardian(
  db: CloudDatabase,
  guardianUserId: string,
  teenUserId: string,
): Promise<typeof schema.users.$inferSelect> {
  await assertGuardianOf(db, guardianUserId, teenUserId)
  const [teen] = await db.select().from(schema.users).where(eq(schema.users.id, teenUserId))
  if (!teen || teen.account_kind !== "teen") {
    throw new AppError(404, "TEEN_NOT_FOUND", "Linked teen not found.")
  }
  return teen
}

export function createGuardianDashboardRoutes(deps: GuardianDashboardRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  router.get("/guardian/dashboard", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    return c.json(
      await getGuardianDashboard({
        db: deps.db,
        guardianUserId: user.id,
        apiUrl: deps.apiUrl,
        authSecret: deps.authSecret,
        webUrl: deps.webUrl,
        now: new Date(deps.now()),
      }),
    )
  })

  router.post("/guardian/teens/:teenId/pause", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const teenId = z.string().uuid().parse(c.req.param("teenId"))
    await pauseGuardianTeen(deps.db, user.id, teenId, new Date(deps.now()))
    return c.json({ ok: true, paused: true })
  })

  router.post("/guardian/teens/:teenId/resume", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const teenId = z.string().uuid().parse(c.req.param("teenId"))
    await resumeGuardianTeen(deps.db, user.id, teenId, new Date(deps.now()))
    return c.json({ ok: true, paused: false })
  })

  router.post("/guardian/teens/:teenId/close", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const teenId = z.string().uuid().parse(c.req.param("teenId"))
    ConfirmSchema.parse(await c.req.json())
    const teen = await teenForGuardian(deps.db, user.id, teenId)
    const result = await deleteUserAccount({
      db: deps.db,
      flutterwave: deps.flutterwave,
      user: teen,
      actorUserId: user.id,
      action: "guardian.account_close",
      nowDate: new Date(deps.now()),
    })
    return c.json({ ok: true, closed: true, cancelled: result.cancelled })
  })

  router.post(
    "/guardian/teens/:teenId/withdraw-consent",
    authMiddleware,
    activeMiddleware,
    async (c) => {
      const user = c.get("user")!
      const teenId = z.string().uuid().parse(c.req.param("teenId"))
      ConfirmSchema.parse(await c.req.json())
      const teen = await teenForGuardian(deps.db, user.id, teenId)
      const nowDate = new Date(deps.now())
      await deps.db
        .update(schema.consents)
        .set({ revoked_at: nowDate })
        .where(
          and(
            eq(schema.consents.user_id, teen.id),
            eq(schema.consents.kind, "guardian"),
            isNull(schema.consents.revoked_at),
          ),
        )
      await deleteUserAccount({
        db: deps.db,
        flutterwave: deps.flutterwave,
        user: teen,
        actorUserId: user.id,
        action: "guardian.consent_withdraw",
        nowDate,
      })
      return c.json({ ok: true, closed: true })
    },
  )

  router.post(
    "/guardian/teens/:teenId/billing/cancel",
    authMiddleware,
    activeMiddleware,
    async (c) => {
      const user = c.get("user")!
      const teenId = z.string().uuid().parse(c.req.param("teenId"))
      const teen = await teenForGuardian(deps.db, user.id, teenId)
      const result = await cancelUserSubscription({
        db: deps.db,
        flutterwave: deps.flutterwave,
        userId: teen.id,
        now: deps.now,
      })
      return c.json(result)
    },
  )

  router.post(
    "/guardian/teens/:teenId/billing/refund-request",
    authMiddleware,
    activeMiddleware,
    async (c) => {
      const user = c.get("user")!
      const teenId = z.string().uuid().parse(c.req.param("teenId"))
      const body = RefundRequestSchema.parse(await c.req.json())
      const teen = await teenForGuardian(deps.db, user.id, teenId)
      const [payment] = body.payment_id
        ? await deps.db
            .select()
            .from(schema.payments)
            .where(
              and(
                eq(schema.payments.id, body.payment_id),
                eq(schema.payments.user_id, teen.id),
              ),
            )
        : await deps.db
            .select()
            .from(schema.payments)
            .where(
              and(
                eq(schema.payments.user_id, teen.id),
                eq(schema.payments.status, "paid"),
              ),
            )
            .orderBy(desc(schema.payments.created_at))
            .limit(1)
      if (!payment) {
        throw new AppError(404, "PAYMENT_NOT_FOUND", "No refundable payment found.")
      }
      await deps.db
        .insert(schema.adminFlags)
        .values({
          type: "guardian_refund_request",
          target_type: "payment",
          target_id: payment.id,
          reason: body.reason,
          details: {
            teen_user_id: teen.id,
            guardian_user_id: user.id,
            amount_cents: payment.amount_cents,
            currency: payment.currency,
          },
          created_at: new Date(deps.now()),
        })
        .onConflictDoNothing()
      return c.json({ ok: true, requested: true, payment_id: payment.id })
    },
  )

  router.post(
    "/guardian/teens/:teenId/skill-record/approve",
    authMiddleware,
    activeMiddleware,
    async (c) => {
      const user = c.get("user")!
      const teenId = z.string().uuid().parse(c.req.param("teenId"))
      const record = await approveGuardianSkillRecord(
        deps.db,
        user.id,
        teenId,
        new Date(deps.now()),
      )
      return c.json({
        ok: true,
        public_slug: record.public_slug,
        public_url: record.public_slug
          ? `${deps.webUrl.replace(/\/$/, "")}/public/skill/${record.public_slug}`
          : null,
      })
    },
  )

  return router
}
