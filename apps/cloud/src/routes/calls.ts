import { and, eq, inArray } from "drizzle-orm"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import {
  availabilityForLearner,
  bookLearnerCall,
  callsForGuardianTeen,
  createMentorAvailability,
  deleteMentorAvailability,
  listCallsForUser,
  listMentorAvailability,
  requestGuardianCall,
  updateCallByMentor,
} from "../calls.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { AppError } from "../errors.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"

const AvailabilitySchema = z
  .object({
    starts_at: z.string().trim().min(1),
  })
  .strict()

const BookCallSchema = z
  .object({
    availability_id: z.string().uuid(),
  })
  .strict()

const UpdateCallSchema = z
  .object({
    meeting_link: z.string().trim().url().optional(),
    guardian_confirmed: z.boolean().optional(),
  })
  .strict()

export interface CallRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly now: () => number
}

function serializeCall(
  call: typeof schema.calls.$inferSelect,
  otherDisplayName?: string,
) {
  return {
    id: call.id,
    match_id: call.match_id,
    mentor_availability_id: call.mentor_availability_id,
    requested_by_user_id: call.requested_by_user_id,
    guardian_attending: call.guardian_attending,
    status: call.status,
    duration_minutes: call.duration_minutes,
    scheduled_for: call.scheduled_for ? call.scheduled_for.toISOString() : null,
    meeting_link: call.meeting_link,
    guardian_confirmed_at: call.guardian_confirmed_at
      ? call.guardian_confirmed_at.toISOString()
      : null,
    confirmed_at: call.confirmed_at ? call.confirmed_at.toISOString() : null,
    created_at: call.created_at.toISOString(),
    ...(otherDisplayName ? { other_display_name: otherDisplayName } : {}),
  }
}

function serializeSlot(slot: typeof schema.mentorAvailability.$inferSelect) {
  return {
    id: slot.id,
    mentor_user_id: slot.mentor_user_id,
    starts_at: slot.starts_at.toISOString(),
    ends_at: slot.ends_at.toISOString(),
  }
}

async function requireMentorRole(db: CloudDatabase, userId: string) {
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
    throw new AppError(403, "MENTOR_ONLY", "Only mentors can manage availability.")
  }
}

export function createCallRoutes(deps: CallRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  router.get("/me/mentor/availability", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await requireMentorRole(deps.db, user.id)
    return c.json({
      slots: (await listMentorAvailability(deps.db, user.id, new Date(deps.now()))).map(serializeSlot),
    })
  })

  router.post("/me/mentor/availability", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await requireMentorRole(deps.db, user.id)
    const body = AvailabilitySchema.parse(await c.req.json())
    const slot = await createMentorAvailability(
      { db: deps.db, now: deps.now },
      { mentorUserId: user.id, startsAt: body.starts_at },
    )
    return c.json({ slot: serializeSlot(slot) }, 201)
  })

  router.delete("/me/mentor/availability/:id", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    await requireMentorRole(deps.db, user.id)
    const id = z.string().uuid().parse(c.req.param("id"))
    await deleteMentorAvailability(deps.db, user.id, id)
    return c.json({ ok: true })
  })

  router.get("/me/calls", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const [mentor] = await deps.db
      .select({ id: schema.mentors.id })
      .from(schema.mentors)
      .where(
        and(
          eq(schema.mentors.user_id, user.id),
          inArray(schema.mentors.status, ["probation", "active"]),
        ),
      )
    const calls = await listCallsForUser(deps.db, user.id)
    const availability = mentor
      ? await listMentorAvailability(deps.db, user.id, new Date(deps.now()))
      : await availabilityForLearner(deps.db, user.id, new Date(deps.now()))
    return c.json({
      calls: calls.map((row) => serializeCall(row.call, row.other_display_name)),
      availability: availability.map(serializeSlot),
      can_book: user.account_kind === "adult" && !mentor,
    })
  })

  router.post("/me/calls", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const body = BookCallSchema.parse(await c.req.json())
    const call = await bookLearnerCall(
      { db: deps.db, now: deps.now },
      { learnerUserId: user.id, availabilityId: body.availability_id },
    )
    return c.json({ call: serializeCall(call) }, 201)
  })

  router.patch("/me/calls/:id", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = UpdateCallSchema.parse(await c.req.json())
    const call = await updateCallByMentor(
      { db: deps.db, now: deps.now },
      {
        callId: id,
        mentorUserId: user.id,
        meetingLink: body.meeting_link,
        guardianConfirmed: body.guardian_confirmed,
      },
    )
    return c.json({ call: serializeCall(call) })
  })

  router.get("/guardian/teens/:teenId/calls", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const teenId = z.string().uuid().parse(c.req.param("teenId"))
    const result = await callsForGuardianTeen(deps.db, user.id, teenId, new Date(deps.now()))
    return c.json({
      calls: result.calls.map((row) => serializeCall(row.call, row.other_display_name)),
      availability: result.availability.map(serializeSlot),
    })
  })

  router.post("/guardian/teens/:teenId/calls", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const teenId = z.string().uuid().parse(c.req.param("teenId"))
    const body = BookCallSchema.parse(await c.req.json())
    const call = await requestGuardianCall(
      { db: deps.db, now: deps.now },
      { guardianUserId: user.id, teenUserId: teenId, availabilityId: body.availability_id },
    )
    return c.json({ call: serializeCall(call) }, 201)
  })

  return router
}
