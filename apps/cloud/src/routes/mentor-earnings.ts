import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import type { FlutterwaveClient } from "../billing/flutterwave.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { AppError } from "../errors.js"
import {
  getMentorPayoutDetails,
  listMentorPayoutBanks,
  mentorEarningsCsv,
  mentorEarningsOverview,
  saveMentorPayoutDetails,
} from "../mentor-earnings.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"
import { and, eq, inArray } from "drizzle-orm"

const PayoutDetailsSchema = z
  .object({
    country: z.string().trim().min(2).max(2),
    bank_code: z.string().trim().min(1).max(40),
    account_number: z.string().trim().min(4).max(34),
  })
  .strict()

export interface MentorEarningsRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly flutterwave: FlutterwaveClient
  readonly payoutEncryptionKey: string
  readonly now: () => number
}

async function requireMentor(db: CloudDatabase, userId: string) {
  const [mentor] = await db
    .select({ id: schema.mentors.id })
    .from(schema.mentors)
    .where(
      and(
        eq(schema.mentors.user_id, userId),
        inArray(schema.mentors.status, ["probation", "active"]),
      ),
    )
  if (!mentor) {
    throw new AppError(403, "MENTOR_ONLY", "Only mentors can open earnings.")
  }
}

export function createMentorEarningsRoutes(deps: MentorEarningsRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  router.get("/me/mentor/payout/banks", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await requireMentor(deps.db, user.id)
    const country = c.req.query("country")?.trim().toUpperCase() ?? ""
    return c.json({ banks: await listMentorPayoutBanks(deps, country) })
  })

  router.get("/me/mentor/payout-details", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await requireMentor(deps.db, user.id)
    return c.json({
      payout_details: await getMentorPayoutDetails({
        db: deps.db,
        mentorUserId: user.id,
        payoutEncryptionKey: deps.payoutEncryptionKey,
      }),
    })
  })

  router.put("/me/mentor/payout-details", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await requireMentor(deps.db, user.id)
    const body = PayoutDetailsSchema.parse(await c.req.json())
    return c.json({
      payout_details: await saveMentorPayoutDetails(deps, {
        mentorUserId: user.id,
        country: body.country,
        bankCode: body.bank_code,
        accountNumber: body.account_number,
      }),
    })
  })

  router.get("/me/mentor/earnings", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await requireMentor(deps.db, user.id)
    return c.json(
      await mentorEarningsOverview(
        deps.db,
        user.id,
        new Date(deps.now()),
        deps.payoutEncryptionKey,
      ),
    )
  })

  router.get("/me/mentor/earnings.csv", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await requireMentor(deps.db, user.id)
    const csv = await mentorEarningsCsv(deps.db, user.id)
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="pendix-mentor-earnings.csv"',
        "cache-control": "private, no-store",
      },
    })
  })

  return router
}
