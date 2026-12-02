import { CALL_DURATION_MINUTES } from "@pendix/shared/communication"
import { and, asc, eq, gte, inArray, lt, ne } from "drizzle-orm"
import { assertGuardianOf } from "./messages.js"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"

const MINUTE_MS = 60 * 1000

export interface CallDeps {
  readonly db: CloudDatabase
  readonly now?: () => number
}

async function activeMatchForLearner(
  db: CloudDatabase,
  learnerUserId: string,
): Promise<typeof schema.matches.$inferSelect> {
  const [match] = await db
    .select()
    .from(schema.matches)
    .where(and(eq(schema.matches.learner_user_id, learnerUserId), eq(schema.matches.status, "active")))
  if (!match) {
    throw new AppError(404, "MENTOR_NOT_FOUND", "No active mentor found.")
  }
  return match
}

async function requireMentor(db: CloudDatabase, mentorUserId: string) {
  const [mentor] = await db
    .select()
    .from(schema.mentors)
    .where(
      and(
        eq(schema.mentors.user_id, mentorUserId),
        inArray(schema.mentors.status, ["probation", "active"]),
      ),
    )
  if (!mentor) {
    throw new AppError(403, "MENTOR_ONLY", "Only active mentors can manage availability.")
  }
  return mentor
}

function monthBounds(date: Date): { readonly start: Date; readonly end: Date } {
  return {
    start: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)),
    end: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)),
  }
}

export async function createMentorAvailability(
  deps: CallDeps,
  input: { readonly mentorUserId: string; readonly startsAt: string },
): Promise<typeof schema.mentorAvailability.$inferSelect> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  await requireMentor(deps.db, input.mentorUserId)
  const startsAt = new Date(input.startsAt)
  if (Number.isNaN(startsAt.getTime())) {
    throw new AppError(400, "INVALID_AVAILABILITY", "Choose a valid start time.")
  }
  if (startsAt.getTime() <= nowDate.getTime()) {
    throw new AppError(400, "INVALID_AVAILABILITY", "Choose a time in the future.")
  }
  const endsAt = new Date(startsAt.getTime() + CALL_DURATION_MINUTES * MINUTE_MS)
  const [created] = await deps.db
    .insert(schema.mentorAvailability)
    .values({
      mentor_user_id: input.mentorUserId,
      starts_at: startsAt,
      ends_at: endsAt,
      created_at: nowDate,
    })
    .onConflictDoNothing()
    .returning()
  if (created) return created
  const [existing] = await deps.db
    .select()
    .from(schema.mentorAvailability)
    .where(
      and(
        eq(schema.mentorAvailability.mentor_user_id, input.mentorUserId),
        eq(schema.mentorAvailability.starts_at, startsAt),
      ),
    )
  if (!existing) {
    throw new AppError(409, "AVAILABILITY_EXISTS", "That slot already exists.")
  }
  return existing
}

export async function listMentorAvailability(
  db: CloudDatabase,
  mentorUserId: string,
  now: Date,
): Promise<readonly (typeof schema.mentorAvailability.$inferSelect)[]> {
  const slots = await db
    .select()
    .from(schema.mentorAvailability)
    .where(
      and(
        eq(schema.mentorAvailability.mentor_user_id, mentorUserId),
        gte(schema.mentorAvailability.starts_at, now),
      ),
    )
    .orderBy(asc(schema.mentorAvailability.starts_at))
  if (slots.length === 0) return []
  const booked = await db
    .select({ id: schema.calls.mentor_availability_id })
    .from(schema.calls)
    .where(
      and(
        inArray(
          schema.calls.mentor_availability_id,
          slots.map((slot) => slot.id),
        ),
        ne(schema.calls.status, "cancelled"),
      ),
    )
  const bookedIds = new Set(booked.map((row) => row.id).filter((id): id is string => Boolean(id)))
  return slots.filter((slot) => !bookedIds.has(slot.id))
}

export async function deleteMentorAvailability(
  db: CloudDatabase,
  mentorUserId: string,
  availabilityId: string,
): Promise<void> {
  const [slot] = await db
    .select()
    .from(schema.mentorAvailability)
    .where(
      and(
        eq(schema.mentorAvailability.id, availabilityId),
        eq(schema.mentorAvailability.mentor_user_id, mentorUserId),
      ),
    )
  if (!slot) {
    throw new AppError(404, "AVAILABILITY_NOT_FOUND", "Availability slot not found.")
  }
  const [booked] = await db
    .select({ id: schema.calls.id })
    .from(schema.calls)
    .where(
      and(
        eq(schema.calls.mentor_availability_id, availabilityId),
        ne(schema.calls.status, "cancelled"),
      ),
    )
  if (booked) {
    throw new AppError(409, "AVAILABILITY_BOOKED", "This slot is already booked.")
  }
  await db.delete(schema.mentorAvailability).where(eq(schema.mentorAvailability.id, availabilityId))
}

export async function bookLearnerCall(
  deps: CallDeps,
  input: { readonly learnerUserId: string; readonly availabilityId: string },
): Promise<typeof schema.calls.$inferSelect> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const [learner] = await deps.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, input.learnerUserId))
  if (!learner) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found.")
  }
  if (learner.account_kind !== "adult") {
    throw new AppError(
      403,
      "TEEN_CALL_NOT_ALLOWED",
      "Teens cannot book calls. A guardian can request a call they attend.",
    )
  }
  const match = await activeMatchForLearner(deps.db, input.learnerUserId)
  const [slot] = await deps.db
    .select()
    .from(schema.mentorAvailability)
    .where(
      and(
        eq(schema.mentorAvailability.id, input.availabilityId),
        eq(schema.mentorAvailability.mentor_user_id, match.mentor_user_id),
        gte(schema.mentorAvailability.starts_at, nowDate),
      ),
    )
  if (!slot) {
    throw new AppError(404, "AVAILABILITY_NOT_FOUND", "Availability slot not found.")
  }
  const [taken] = await deps.db
    .select({ id: schema.calls.id })
    .from(schema.calls)
    .where(
      and(
        eq(schema.calls.mentor_availability_id, slot.id),
        ne(schema.calls.status, "cancelled"),
      ),
    )
  if (taken) {
    throw new AppError(409, "CALL_SLOT_TAKEN", "This slot is already booked.")
  }
  const bounds = monthBounds(slot.starts_at)
  const [existing] = await deps.db
    .select({ id: schema.calls.id })
    .from(schema.calls)
    .innerJoin(schema.matches, eq(schema.calls.match_id, schema.matches.id))
    .where(
      and(
        eq(schema.matches.learner_user_id, input.learnerUserId),
        gte(schema.calls.scheduled_for, bounds.start),
        lt(schema.calls.scheduled_for, bounds.end),
        ne(schema.calls.status, "cancelled"),
      ),
    )
  if (existing) {
    throw new AppError(409, "CALL_MONTHLY_LIMIT", "You can book one call each month.")
  }
  const [call] = await deps.db
    .insert(schema.calls)
    .values({
      match_id: match.id,
      mentor_availability_id: slot.id,
      requested_by_user_id: input.learnerUserId,
      guardian_attending: false,
      status: "requested",
      duration_minutes: CALL_DURATION_MINUTES,
      scheduled_for: slot.starts_at,
      created_at: nowDate,
    })
    .returning()
  return call!
}

export async function requestGuardianCall(
  deps: CallDeps,
  input: {
    readonly guardianUserId: string
    readonly teenUserId: string
    readonly availabilityId: string
  },
): Promise<typeof schema.calls.$inferSelect> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  await assertGuardianOf(deps.db, input.guardianUserId, input.teenUserId)
  const [teen] = await deps.db.select().from(schema.users).where(eq(schema.users.id, input.teenUserId))
  if (!teen || teen.account_kind !== "teen") {
    throw new AppError(404, "TEEN_NOT_FOUND", "Linked teen not found.")
  }
  const match = await activeMatchForLearner(deps.db, input.teenUserId)
  const [slot] = await deps.db
    .select()
    .from(schema.mentorAvailability)
    .where(
      and(
        eq(schema.mentorAvailability.id, input.availabilityId),
        eq(schema.mentorAvailability.mentor_user_id, match.mentor_user_id),
        gte(schema.mentorAvailability.starts_at, nowDate),
      ),
    )
  if (!slot) {
    throw new AppError(404, "AVAILABILITY_NOT_FOUND", "Availability slot not found.")
  }
  const [taken] = await deps.db
    .select({ id: schema.calls.id })
    .from(schema.calls)
    .where(
      and(
        eq(schema.calls.mentor_availability_id, slot.id),
        ne(schema.calls.status, "cancelled"),
      ),
    )
  if (taken) {
    throw new AppError(409, "CALL_SLOT_TAKEN", "This slot is already booked.")
  }
  const [call] = await deps.db
    .insert(schema.calls)
    .values({
      match_id: match.id,
      mentor_availability_id: slot.id,
      requested_by_user_id: input.guardianUserId,
      guardian_attending: true,
      status: "requested",
      duration_minutes: CALL_DURATION_MINUTES,
      scheduled_for: slot.starts_at,
      created_at: nowDate,
    })
    .returning()
  return call!
}

export async function updateCallByMentor(
  deps: CallDeps,
  input: {
    readonly callId: string
    readonly mentorUserId: string
    readonly meetingLink?: string
    readonly guardianConfirmed?: boolean
  },
): Promise<typeof schema.calls.$inferSelect> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const [row] = await deps.db
    .select({ call: schema.calls, match: schema.matches })
    .from(schema.calls)
    .innerJoin(schema.matches, eq(schema.calls.match_id, schema.matches.id))
    .where(eq(schema.calls.id, input.callId))
  if (!row || row.match.mentor_user_id !== input.mentorUserId) {
    throw new AppError(404, "CALL_NOT_FOUND", "Call not found.")
  }
  const meetingLink = input.meetingLink?.trim()
  if (meetingLink) {
    let parsed: URL
    try {
      parsed = new URL(meetingLink)
    } catch {
      throw new AppError(400, "INVALID_MEETING_LINK", "Add a valid meeting link.")
    }
    if (!/^https?:$/.test(parsed.protocol)) {
      throw new AppError(400, "INVALID_MEETING_LINK", "Add a valid meeting link.")
    }
  }
  if (row.call.guardian_attending && meetingLink && input.guardianConfirmed !== true) {
    throw new AppError(
      400,
      "GUARDIAN_CONFIRMATION_REQUIRED",
      "Confirm the guardian will attend before adding the meeting link.",
    )
  }
  const guardianConfirmedAt =
    row.call.guardian_attending && input.guardianConfirmed === true
      ? (row.call.guardian_confirmed_at ?? nowDate)
      : row.call.guardian_confirmed_at
  const canSchedule =
    Boolean(meetingLink) && (!row.call.guardian_attending || input.guardianConfirmed === true)
  const [updated] = await deps.db
    .update(schema.calls)
    .set({
      ...(meetingLink ? { meeting_link: meetingLink } : {}),
      guardian_confirmed_at: guardianConfirmedAt,
      ...(canSchedule ? { status: "scheduled", confirmed_at: nowDate } : {}),
    })
    .where(eq(schema.calls.id, row.call.id))
    .returning()
  return updated!
}

export async function listCallsForUser(
  db: CloudDatabase,
  userId: string,
): Promise<readonly { call: typeof schema.calls.$inferSelect; other_display_name: string }[]> {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId))
  if (!user) return []
  const [mentor] = await db
    .select({ id: schema.mentors.id })
    .from(schema.mentors)
    .where(
      and(
        eq(schema.mentors.user_id, userId),
        inArray(schema.mentors.status, ["probation", "active"]),
      ),
    )
  if (mentor) {
    const rows = await db
      .select({ call: schema.calls, other_display_name: schema.users.display_name })
      .from(schema.calls)
      .innerJoin(schema.matches, eq(schema.calls.match_id, schema.matches.id))
      .innerJoin(schema.users, eq(schema.matches.learner_user_id, schema.users.id))
      .where(eq(schema.matches.mentor_user_id, userId))
      .orderBy(asc(schema.calls.scheduled_for))
    return rows
  }
  const rows = await db
    .select({ call: schema.calls, other_display_name: schema.users.display_name })
    .from(schema.calls)
    .innerJoin(schema.matches, eq(schema.calls.match_id, schema.matches.id))
    .innerJoin(schema.users, eq(schema.matches.mentor_user_id, schema.users.id))
    .where(eq(schema.matches.learner_user_id, userId))
    .orderBy(asc(schema.calls.scheduled_for))
  return rows
}

export async function callsForGuardianTeen(
  db: CloudDatabase,
  guardianUserId: string,
  teenUserId: string,
  now: Date,
): Promise<{
  readonly calls: readonly { call: typeof schema.calls.$inferSelect; other_display_name: string }[]
  readonly availability: readonly (typeof schema.mentorAvailability.$inferSelect)[]
}> {
  await assertGuardianOf(db, guardianUserId, teenUserId)
  const [match] = await db
    .select()
    .from(schema.matches)
    .where(and(eq(schema.matches.learner_user_id, teenUserId), eq(schema.matches.status, "active")))
  if (!match) return { calls: [], availability: [] }
  const calls = await db
    .select({ call: schema.calls, other_display_name: schema.users.display_name })
    .from(schema.calls)
    .innerJoin(schema.matches, eq(schema.calls.match_id, schema.matches.id))
    .innerJoin(schema.users, eq(schema.matches.mentor_user_id, schema.users.id))
    .where(eq(schema.calls.match_id, match.id))
    .orderBy(asc(schema.calls.scheduled_for))
  return {
    calls,
    availability: await listMentorAvailability(db, match.mentor_user_id, now),
  }
}

export async function availabilityForLearner(
  db: CloudDatabase,
  learnerUserId: string,
  now: Date,
): Promise<readonly (typeof schema.mentorAvailability.$inferSelect)[]> {
  const [match] = await db
    .select()
    .from(schema.matches)
    .where(and(eq(schema.matches.learner_user_id, learnerUserId), eq(schema.matches.status, "active")))
  if (!match) return []
  return listMentorAvailability(db, match.mentor_user_id, now)
}
