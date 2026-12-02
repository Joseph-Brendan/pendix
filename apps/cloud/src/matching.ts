import { mentorStackLabel } from "@pendix/shared/mentors"
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm"
import type { Logger } from "pino"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"
import {
  buildMentorMatchedLearnerEmail,
  buildMentorMatchedMentorEmail,
  buildMentorQueuedEmail,
  buildMentorWaitExtendedEmail,
  type Mailer,
} from "./mailer.js"

export const MENTOR_WAIT_DAY_MS = 24 * 60 * 60 * 1000
export const MENTOR_TZ_WINDOW_MINUTES = 3 * 60

export type MatchRequestReason = "plan" | "learner_rematch" | "mentor_release" | "mentor_suspended" | "mentor_removed"

export interface MatchingDeps {
  readonly db: CloudDatabase
  readonly mailer?: Mailer
  readonly now?: () => number
  readonly logger?: Logger
}

export interface RequestMentorMatchInput {
  readonly learnerUserId: string
  readonly reason?: MatchRequestReason
  readonly source?: "personal" | "group" | null
  readonly subscriptionId?: string | null
  readonly groupMemberId?: string | null
  readonly excludeMentorUserId?: string | null
}

export interface MentorMatchAttempt {
  readonly requestId: string
  readonly queued: boolean
  readonly matchId: string | null
  readonly mentorUserId: string | null
}

type MatchRequestRow = typeof schema.mentorMatchRequests.$inferSelect

const EXTENSION_STACKS: Readonly<Record<string, string>> = {
  py: "python",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  dart: "flutter",
  php: "php",
  rb: "ruby",
  cs: "csharp",
  sql: "sql",
}

const PACKAGE_STACKS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bdjango\b/i, "django"],
  [/\bflask\b/i, "flask"],
  [/\bfastapi\b/i, "python"],
  [/\bpandas\b/i, "python"],
  [/\bnumpy\b/i, "python"],
  [/\breact\b/i, "react"],
  [/\bnext\.?js\b/i, "nextjs"],
  [/\bvue\b/i, "javascript"],
  [/\bangular\b/i, "typescript"],
  [/\bexpress\b/i, "nodejs"],
  [/\bnest\.?js\b/i, "nodejs"],
  [/\blaravel\b/i, "laravel"],
  [/\brails\b/i, "rails"],
  [/\bspring\b/i, "spring"],
  [/\bdotnet\b|\.net\b/i, "dotnet"],
  [/\bpostgres(?:ql)?\b/i, "postgresql"],
  [/\bmongodb\b|\bmongo\b/i, "mongodb"],
  [/\bdocker\b/i, "docker"],
  [/\bkubernetes\b|\bk8s\b/i, "kubernetes"],
  [/\baws\b/i, "aws"],
  [/\bpnpm\b|\bnpm\b|\byarn\b/i, "nodejs"],
  [/\bzod\b/i, "typescript"],
  [/\bdrizzle\b/i, "typescript"],
]

function startOfUtcMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0, 0))
}

function recordsFromJson(raw: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as readonly Record<string, unknown>[]
  if (raw && typeof raw === "object" && "records" in raw && Array.isArray((raw as { records?: unknown }).records)) {
    return (raw as { records: readonly Record<string, unknown>[] }).records
  }
  return []
}

export function stacksFromSessionRecords(redactedJson: unknown): string[] {
  const stacks = new Set<string>()
  const texts: string[] = []
  const paths: string[] = []
  for (const record of recordsFromJson(redactedJson)) {
    if (record.type === "prompt") {
      if (typeof record.text === "string") texts.push(record.text)
      if (Array.isArray(record.files)) {
        for (const file of record.files) if (typeof file === "string") paths.push(file)
      }
    }
    if (record.type === "turn") {
      if (Array.isArray(record.commands)) {
        for (const command of record.commands) if (typeof command === "string") texts.push(command)
      }
      if (typeof record.reply_preview === "string") texts.push(record.reply_preview)
      if (Array.isArray(record.files_changed)) {
        for (const file of record.files_changed) {
          if (file && typeof file === "object" && "path" in file && typeof file.path === "string") {
            paths.push(file.path)
          }
        }
      }
    }
  }
  for (const filePath of paths) {
    const extension = filePath.split(".").pop()?.toLowerCase()
    if (extension && EXTENSION_STACKS[extension]) stacks.add(EXTENSION_STACKS[extension]!)
    if (filePath.includes("package.json") || filePath.includes("pyproject.toml") || filePath.includes("requirements.txt")) {
      stacks.add(filePath.includes("package.json") ? "javascript" : "python")
    }
  }
  const searchable = texts.join(" ")
  for (const [pattern, stack] of PACKAGE_STACKS) {
    if (pattern.test(searchable)) stacks.add(stack)
  }
  return [...stacks]
}

export async function learnerStacksFromRecentSessions(
  db: CloudDatabase,
  learnerUserId: string,
): Promise<string[]> {
  const sessions = await db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(eq(schema.sessions.user_id, learnerUserId))
    .orderBy(desc(schema.sessions.created_at))
    .limit(10)
  if (sessions.length === 0) return []
  const records = await db
    .select({ redacted_json: schema.sessionRecords.redacted_json })
    .from(schema.sessionRecords)
    .where(inArray(schema.sessionRecords.session_id, sessions.map((session) => session.id)))
  const stacks = new Set<string>()
  for (const record of records) {
    for (const stack of stacksFromSessionRecords(record.redacted_json)) stacks.add(stack)
  }
  return [...stacks]
}

export function timezoneOffsetMinutes(timeZone: string, date: Date): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(date)
    const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0")
    const asUtc = Date.UTC(
      value("year"),
      value("month") - 1,
      value("day"),
      value("hour") === 24 ? 0 : value("hour"),
      value("minute"),
      value("second"),
    )
    return Math.round((asUtc - date.getTime()) / 60_000)
  } catch {
    return 0
  }
}

function withinTimeWindow(leftOffset: number, rightOffset: number): boolean {
  const raw = Math.abs(leftOffset - rightOffset)
  const circular = Math.min(raw, 24 * 60 - raw)
  return circular <= MENTOR_TZ_WINDOW_MINUTES
}

async function findMentoredSource(
  db: CloudDatabase,
  learnerUserId: string,
  nowDate: Date,
): Promise<{ source: "personal" | "group"; subscriptionId: string | null; groupMemberId: string | null } | null> {
  const [subscription] = await db
    .select()
    .from(schema.subscriptions)
    .where(
      and(
        eq(schema.subscriptions.user_id, learnerUserId),
        eq(schema.subscriptions.plan, "mentored"),
        eq(schema.subscriptions.status, "active"),
        gte(schema.subscriptions.current_period_end, nowDate),
      ),
    )
    .orderBy(desc(schema.subscriptions.current_period_end))
    .limit(1)
  if (subscription) {
    return { source: "personal", subscriptionId: subscription.id, groupMemberId: null }
  }
  const [seat] = await db
    .select()
    .from(schema.groupMembers)
    .where(
      and(
        eq(schema.groupMembers.user_id, learnerUserId),
        inArray(schema.groupMembers.role, ["owner", "member"]),
        eq(schema.groupMembers.seat_plan, "mentored"),
        or(isNull(schema.groupMembers.ends_at), gte(schema.groupMembers.ends_at, nowDate)),
      ),
    )
    .orderBy(desc(schema.groupMembers.ends_at))
    .limit(1)
  if (seat) {
    return { source: "group", subscriptionId: null, groupMemberId: seat.id }
  }
  return null
}

async function mentorActiveCounts(db: CloudDatabase): Promise<Map<string, number>> {
  const rows = await db
    .select({
      mentor_user_id: schema.matches.mentor_user_id,
      count: sql<number>`count(*)::int`,
    })
    .from(schema.matches)
    .where(eq(schema.matches.status, "active"))
    .groupBy(schema.matches.mentor_user_id)
  return new Map(rows.map((row) => [row.mentor_user_id, row.count]))
}

async function chooseMentor(
  db: CloudDatabase,
  input: {
    readonly learnerUserId: string
    readonly learnerTz: string
    readonly teen: boolean
    readonly stacks: readonly string[]
    readonly nowDate: Date
    readonly excludeMentorUserId: string | null
  },
): Promise<{ mentorUserId: string; mentorName: string; mentorBio: string; stacks: string[]; rating: number | null } | null> {
  const rows = await db
    .select({
      mentor: schema.mentors,
      user: schema.users,
      application: schema.mentorApplications,
    })
    .from(schema.mentors)
    .innerJoin(schema.users, eq(schema.mentors.user_id, schema.users.id))
    .leftJoin(schema.mentorApplications, eq(schema.mentorApplications.user_id, schema.users.id))
    .where(
      and(
        inArray(schema.mentors.status, ["probation", "active"]),
        input.teen ? eq(schema.mentors.teen_badge, true) : undefined,
      ),
    )
  if (rows.length === 0) return null

  const counts = await mentorActiveCounts(db)
  const eligible = rows
    .filter((row) => row.mentor.user_id !== input.learnerUserId)
    .filter((row) => row.mentor.user_id !== input.excludeMentorUserId)
    .filter((row) => (counts.get(row.mentor.user_id) ?? 0) < row.mentor.capacity)
    .map((row) => ({
      row,
      stacks: Array.isArray(row.mentor.stacks) ? (row.mentor.stacks as string[]) : [],
      active: counts.get(row.mentor.user_id) ?? 0,
      rating: row.mentor.rating ?? 0,
    }))
  if (eligible.length === 0) return null

  const hasOverlap = eligible.some((candidate) =>
    candidate.stacks.some((stack) => input.stacks.includes(stack)),
  )
  const stackEligible = hasOverlap
    ? eligible.filter((candidate) => candidate.stacks.some((stack) => input.stacks.includes(stack)))
    : eligible
  if (stackEligible.length === 0) return null

  const learnerOffset = timezoneOffsetMinutes(input.learnerTz, input.nowDate)
  const sorted = [...stackEligible].sort((left, right) => {
    const leftZone = withinTimeWindow(learnerOffset, timezoneOffsetMinutes(left.row.mentor.tz, input.nowDate))
    const rightZone = withinTimeWindow(learnerOffset, timezoneOffsetMinutes(right.row.mentor.tz, input.nowDate))
    if (leftZone !== rightZone) return leftZone ? -1 : 1
    if (left.rating !== right.rating) return right.rating - left.rating
    if (left.active !== right.active) return left.active - right.active
    return left.row.mentor.created_at.getTime() - right.row.mentor.created_at.getTime()
  })
  const chosen = sorted[0]!
  return {
    mentorUserId: chosen.row.mentor.user_id,
    mentorName: chosen.row.user.display_name,
    mentorBio: chosen.row.application?.bio ?? "",
    stacks: chosen.stacks,
    rating: chosen.row.mentor.rating,
  }
}

async function notifyMatch(
  deps: MatchingDeps,
  learner: typeof schema.users.$inferSelect,
  mentor: {
    mentorUserId: string
    mentorName: string
    mentorBio: string
    stacks: string[]
    rating: number | null
  },
): Promise<void> {
  if (!deps.mailer) return
  try {
    await deps.mailer.send(
      buildMentorMatchedLearnerEmail({
        to: learner.email,
        learnerName: learner.display_name,
        mentorName: mentor.mentorName,
        mentorBio: mentor.mentorBio,
        stacks: mentor.stacks.map(mentorStackLabel),
        rating: mentor.rating,
      }),
    )
  } catch (error) {
    deps.logger?.warn({ err: error }, "mentor match learner email failed")
  }
  const [mentorUser] = await deps.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, mentor.mentorUserId))
  if (mentorUser) {
    try {
      await deps.mailer.send(
        buildMentorMatchedMentorEmail({
          to: mentorUser.email,
          mentorName: mentorUser.display_name,
          learnerDisplayName: learner.display_name,
        }),
      )
    } catch (error) {
      deps.logger?.warn({ err: error }, "mentor match mentor email failed")
    }
  }
}

async function attemptMatch(deps: MatchingDeps, request: MatchRequestRow): Promise<MentorMatchAttempt> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const [learner] = await deps.db.select().from(schema.users).where(eq(schema.users.id, request.learner_user_id))
  if (!learner) {
    throw new AppError(404, "LEARNER_NOT_FOUND", "Learner not found.")
  }
  if (learner.mentoring_paused_at) {
    return { requestId: request.id, queued: true, matchId: null, mentorUserId: null }
  }
  const stacks = await learnerStacksFromRecentSessions(deps.db, learner.id)
  const chosen = await chooseMentor(deps.db, {
    learnerUserId: learner.id,
    learnerTz: learner.tz,
    teen: learner.account_kind === "teen",
    stacks,
    nowDate,
    excludeMentorUserId: request.exclude_mentor_user_id ?? null,
  })

  if (!chosen) {
    if (!request.no_mentor_notified_at) {
      await deps.db
        .update(schema.mentorMatchRequests)
        .set({ no_mentor_notified_at: nowDate, updated_at: nowDate })
        .where(eq(schema.mentorMatchRequests.id, request.id))
      if (deps.mailer) {
        try {
          await deps.mailer.send(
            buildMentorQueuedEmail({ to: learner.email, learnerName: learner.display_name }),
          )
        } catch (error) {
          deps.logger?.warn({ err: error }, "mentor queue email failed")
        }
      }
    }
    return { requestId: request.id, queued: true, matchId: null, mentorUserId: null }
  }

  const matchId = await deps.db.transaction(async (tx) => {
    const [match] = await tx
      .insert(schema.matches)
      .values({
        match_request_id: request.id,
        learner_user_id: learner.id,
        mentor_user_id: chosen.mentorUserId,
        status: "active",
        matched_at: nowDate,
      })
      .returning()
    await tx
      .update(schema.mentorMatchRequests)
      .set({ status: "matched", matched_at: nowDate, updated_at: nowDate })
      .where(eq(schema.mentorMatchRequests.id, request.id))
    return match!.id
  })

  await notifyMatch(deps, learner, chosen)
  return {
    requestId: request.id,
    queued: false,
    matchId,
    mentorUserId: chosen.mentorUserId,
  }
}

export async function requestMentorMatch(
  deps: MatchingDeps,
  input: RequestMentorMatchInput,
): Promise<MentorMatchAttempt> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const [active] = await deps.db
    .select()
    .from(schema.matches)
    .where(
      and(
        eq(schema.matches.learner_user_id, input.learnerUserId),
        eq(schema.matches.status, "active"),
      ),
    )
    .limit(1)
  if (active) {
    return {
      requestId: active.match_request_id ?? "",
      queued: false,
      matchId: active.id,
      mentorUserId: active.mentor_user_id,
    }
  }

  const reason = input.reason ?? "plan"
  if (reason === "learner_rematch") {
    const [countRow] = await deps.db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.mentorMatchRequests)
      .where(
        and(
          eq(schema.mentorMatchRequests.learner_user_id, input.learnerUserId),
          eq(schema.mentorMatchRequests.reason, "learner_rematch"),
          gte(schema.mentorMatchRequests.created_at, startOfUtcMonth(nowDate)),
        ),
      )
    if ((countRow?.count ?? 0) > 0) {
      throw new AppError(
        429,
        "REMATCH_LIMIT_REACHED",
        "You can ask for a new mentor only once per calendar month.",
      )
    }
  }

  const source = await findMentoredSource(deps.db, input.learnerUserId, nowDate)
  const [existingQueued] = await deps.db
    .select()
    .from(schema.mentorMatchRequests)
    .where(
      and(
        eq(schema.mentorMatchRequests.learner_user_id, input.learnerUserId),
        eq(schema.mentorMatchRequests.status, "queued"),
      ),
    )
    .orderBy(desc(schema.mentorMatchRequests.created_at))
    .limit(1)

  let request: MatchRequestRow
  if (existingQueued) {
    const [updated] = await deps.db
      .update(schema.mentorMatchRequests)
      .set({
        reason,
        source: input.source ?? source?.source ?? existingQueued.source,
        subscription_id: input.subscriptionId ?? source?.subscriptionId ?? existingQueued.subscription_id,
        group_member_id: input.groupMemberId ?? source?.groupMemberId ?? existingQueued.group_member_id,
        exclude_mentor_user_id: input.excludeMentorUserId ?? existingQueued.exclude_mentor_user_id,
        updated_at: nowDate,
      })
      .where(eq(schema.mentorMatchRequests.id, existingQueued.id))
      .returning()
    request = updated!
    return attemptMatch(deps, request)
  }

  const [created] = await deps.db
    .insert(schema.mentorMatchRequests)
    .values({
      learner_user_id: input.learnerUserId,
      status: "queued",
      reason,
      source: input.source ?? source?.source ?? null,
      subscription_id: input.subscriptionId ?? source?.subscriptionId ?? null,
      group_member_id: input.groupMemberId ?? source?.groupMemberId ?? null,
      exclude_mentor_user_id: input.excludeMentorUserId ?? null,
      no_mentor_since: nowDate,
      created_at: nowDate,
      updated_at: nowDate,
    })
    .returning()
  return attemptMatch(deps, created!)
}

export async function matchMentor(deps: MatchingDeps, learnerUserId: string): Promise<MentorMatchAttempt> {
  return requestMentorMatch(deps, { learnerUserId, reason: "plan" })
}

async function endActiveMatch(
  db: CloudDatabase,
  input: {
    readonly learnerUserId: string
    readonly mentorUserId?: string
    readonly reason: string
    readonly releaseReason?: string
    readonly endedByUserId?: string | null
    readonly nowDate: Date
  },
): Promise<typeof schema.matches.$inferSelect[]> {
  return db
    .update(schema.matches)
    .set({
      status: "ended",
      ended_at: input.nowDate,
      ended_reason: input.reason,
      release_reason: input.releaseReason ?? null,
      ended_by_user_id: input.endedByUserId ?? null,
    })
    .where(
      and(
        eq(schema.matches.learner_user_id, input.learnerUserId),
        eq(schema.matches.status, "active"),
        input.mentorUserId ? eq(schema.matches.mentor_user_id, input.mentorUserId) : undefined,
      ),
    )
    .returning()
}

export async function requestLearnerRematch(
  deps: MatchingDeps,
  learnerUserId: string,
): Promise<MentorMatchAttempt> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const [active] = await deps.db
    .select()
    .from(schema.matches)
    .where(and(eq(schema.matches.learner_user_id, learnerUserId), eq(schema.matches.status, "active")))
    .limit(1)
  if (!active) {
    throw new AppError(409, "NO_ACTIVE_MENTOR", "You do not have an active mentor to rematch.")
  }
  await endActiveMatch(deps.db, {
    learnerUserId,
    reason: "learner_rematch",
    endedByUserId: learnerUserId,
    nowDate,
  })
  return requestMentorMatch(deps, {
    learnerUserId,
    reason: "learner_rematch",
    excludeMentorUserId: active.mentor_user_id,
  })
}

export async function releaseLearner(
  deps: MatchingDeps,
  input: { readonly mentorUserId: string; readonly learnerUserId: string; readonly reason: string },
): Promise<MentorMatchAttempt> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const ended = await endActiveMatch(deps.db, {
    learnerUserId: input.learnerUserId,
    mentorUserId: input.mentorUserId,
    reason: "mentor_release",
    releaseReason: input.reason,
    endedByUserId: input.mentorUserId,
    nowDate,
  })
  if (ended.length === 0) {
    throw new AppError(404, "MATCH_NOT_FOUND", "No active match found for this learner.")
  }
  return requestMentorMatch(deps, {
    learnerUserId: input.learnerUserId,
    reason: "mentor_release",
    excludeMentorUserId: input.mentorUserId,
  })
}

export async function rematchMentorLearners(
  deps: MatchingDeps,
  mentorUserId: string,
  reason: "mentor_suspended" | "mentor_removed",
): Promise<{ readonly rematched: number; readonly queued: number }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const active = await deps.db
    .select()
    .from(schema.matches)
    .where(and(eq(schema.matches.mentor_user_id, mentorUserId), eq(schema.matches.status, "active")))
  let rematched = 0
  let queued = 0
  for (const match of active) {
    await endActiveMatch(deps.db, {
      learnerUserId: match.learner_user_id,
      mentorUserId,
      reason,
      releaseReason: reason === "mentor_suspended" ? "Mentor suspended" : "Mentor removed",
      nowDate,
    })
    const result = await requestMentorMatch(deps, {
      learnerUserId: match.learner_user_id,
      reason,
      excludeMentorUserId: mentorUserId,
    })
    if (result.queued) queued += 1
    else rematched += 1
  }
  return { rematched, queued }
}

async function extendLearnerPeriod(
  db: CloudDatabase,
  request: MatchRequestRow,
  days: number,
  nowDate: Date,
): Promise<boolean> {
  const subscriptionId = request.subscription_id
  if (subscriptionId) {
    const [subscription] = await db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscriptionId))
    if (!subscription) return false
    const base = Math.max(nowDate.getTime(), subscription.current_period_end.getTime())
    await db
      .update(schema.subscriptions)
      .set({ current_period_end: new Date(base + days * MENTOR_WAIT_DAY_MS), updated_at: nowDate })
      .where(eq(schema.subscriptions.id, subscriptionId))
    return true
  }
  const groupMemberId = request.group_member_id
  if (groupMemberId) {
    const [member] = await db
      .select()
      .from(schema.groupMembers)
      .where(eq(schema.groupMembers.id, groupMemberId))
    if (!member) return false
    const base = Math.max(nowDate.getTime(), member.ends_at?.getTime() ?? 0)
    await db
      .update(schema.groupMembers)
      .set({ ends_at: new Date(base + days * MENTOR_WAIT_DAY_MS) })
      .where(eq(schema.groupMembers.id, groupMemberId))
    return true
  }
  return false
}

export async function extendMentorWaitPeriods(
  deps: MatchingDeps,
): Promise<{ readonly requests: number; readonly days: number }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const queued = await deps.db
    .select()
    .from(schema.mentorMatchRequests)
    .where(
      and(
        eq(schema.mentorMatchRequests.status, "queued"),
        isNotNull(schema.mentorMatchRequests.no_mentor_since),
      ),
    )
  let requests = 0
  let days = 0
  for (const request of queued) {
    const since = request.no_mentor_since
    if (!since) continue
    const elapsed = Math.floor((nowDate.getTime() - since.getTime()) / MENTOR_WAIT_DAY_MS)
    const delta = elapsed - request.extended_days
    if (delta <= 0) continue
    const extended = await extendLearnerPeriod(deps.db, request, delta, nowDate)
    if (!extended) continue
    await deps.db
      .update(schema.mentorMatchRequests)
      .set({
        extended_days: request.extended_days + delta,
        last_extended_at: nowDate,
        updated_at: nowDate,
      })
      .where(eq(schema.mentorMatchRequests.id, request.id))
    requests += 1
    days += delta
    if (deps.mailer) {
      const [learner] = await deps.db.select().from(schema.users).where(eq(schema.users.id, request.learner_user_id))
      if (learner) {
        try {
          await deps.mailer.send(
            buildMentorWaitExtendedEmail({
              to: learner.email,
              learnerName: learner.display_name,
              days: delta,
            }),
          )
        } catch (error) {
          deps.logger?.warn({ err: error }, "mentor wait extension email failed")
        }
      }
    }
  }
  return { requests, days }
}

export async function retryQueuedMentorMatches(
  deps: MatchingDeps,
): Promise<{ readonly matched: number; readonly queued: number }> {
  const queued = await deps.db
    .select()
    .from(schema.mentorMatchRequests)
    .where(eq(schema.mentorMatchRequests.status, "queued"))
    .orderBy(asc(schema.mentorMatchRequests.created_at))
  let matched = 0
  let stillQueued = 0
  for (const request of queued) {
    const result = await attemptMatch(deps, request)
    if (result.queued) stillQueued += 1
    else matched += 1
  }
  return { matched, queued: stillQueued }
}
