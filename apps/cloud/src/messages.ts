import {
  MESSAGE_DIGEST_INTERVAL_MS,
  MESSAGE_MAX_CHARS,
  LATE_REPLY_FLAG_THRESHOLD,
  LATE_REPLY_WINDOW_MS,
  TEEN_CONTACT_BLOCKED_MESSAGE,
  detectContactDetails,
} from "@pendix/shared/communication"
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm"
import type { Logger } from "pino"
import { writeAuditLog } from "./audit.js"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"
import { buildMessageDigestEmail, type Mailer } from "./mailer.js"

export interface MessageDeps {
  readonly db: CloudDatabase
  readonly mailer?: Mailer
  readonly now?: () => number
  readonly webUrl?: string
  readonly logger?: Logger
}

export interface MessageThreadSummary {
  readonly id: string
  readonly match_id: string
  readonly other_user: {
    readonly id: string
    readonly display_name: string
    readonly role: string
    readonly account_kind: string
    readonly tz: string
  }
  readonly unread_count: number
  readonly teen: boolean
  readonly last_message: typeof schema.messages.$inferSelect | null
}

function otherParticipant(
  thread: typeof schema.messageThreads.$inferSelect,
  viewerUserId: string,
): string {
  return thread.mentor_user_id === viewerUserId ? thread.learner_user_id : thread.mentor_user_id
}

export async function ensureThreadsForUser(db: CloudDatabase, userId: string): Promise<void> {
  const matches = await db
    .select()
    .from(schema.matches)
    .where(
      and(
        eq(schema.matches.status, "active"),
        or(eq(schema.matches.learner_user_id, userId), eq(schema.matches.mentor_user_id, userId)),
      ),
    )
  if (matches.length === 0) return
  await db
    .insert(schema.messageThreads)
    .values(
      matches.map((match) => ({
        match_id: match.id,
        mentor_user_id: match.mentor_user_id,
        learner_user_id: match.learner_user_id,
      })),
    )
    .onConflictDoNothing()
}

async function threadSummaries(
  db: CloudDatabase,
  threads: readonly (typeof schema.messageThreads.$inferSelect)[],
  viewerUserId: string,
): Promise<readonly MessageThreadSummary[]> {
  if (threads.length === 0) return []
  const otherIds = [...new Set(threads.map((thread) => otherParticipant(thread, viewerUserId)))]
  const threadIds = threads.map((thread) => thread.id)
  const [users, unreadRows, lastMessages] = await Promise.all([
    db.select().from(schema.users).where(inArray(schema.users.id, otherIds)),
    db
      .select({
        thread_id: schema.messages.thread_id,
        unread_count: sql<number>`count(*)::int`,
      })
      .from(schema.messages)
      .where(and(inArray(schema.messages.thread_id, threadIds), eq(schema.messages.recipient_user_id, viewerUserId), isNull(schema.messages.read_at)))
      .groupBy(schema.messages.thread_id),
    db
      .select()
      .from(schema.messages)
      .where(inArray(schema.messages.thread_id, threadIds))
      .orderBy(desc(schema.messages.created_at)),
  ])
  const userById = new Map(users.map((user) => [user.id, user]))
  const unreadByThread = new Map(unreadRows.map((row) => [row.thread_id, row.unread_count]))
  const lastByThread = new Map<string, typeof schema.messages.$inferSelect>()
  for (const message of lastMessages) {
    if (!lastByThread.has(message.thread_id)) lastByThread.set(message.thread_id, message)
  }
  return threads
    .map((thread) => {
      const other = userById.get(otherParticipant(thread, viewerUserId))
      return {
        id: thread.id,
        match_id: thread.match_id,
        other_user: {
          id: other?.id ?? "",
          display_name: other?.display_name ?? "Pendix user",
          role: other?.role ?? "learner",
          account_kind: other?.account_kind ?? "adult",
          tz: other?.tz ?? "UTC",
        },
        unread_count: unreadByThread.get(thread.id) ?? 0,
        teen: other?.account_kind === "teen",
        last_message: lastByThread.get(thread.id) ?? null,
      }
    })
    .sort(
      (left, right) =>
        (right.last_message?.created_at.getTime() ?? 0) - (left.last_message?.created_at.getTime() ?? 0),
    )
}

export async function listThreadsForUser(
  db: CloudDatabase,
  userId: string,
): Promise<readonly MessageThreadSummary[]> {
  await ensureThreadsForUser(db, userId)
  const threads = await db
    .select()
    .from(schema.messageThreads)
    .where(
      or(
        eq(schema.messageThreads.mentor_user_id, userId),
        eq(schema.messageThreads.learner_user_id, userId),
      ),
    )
    .orderBy(desc(schema.messageThreads.created_at))
  return threadSummaries(db, threads, userId)
}

export async function listThreadsForTeen(
  db: CloudDatabase,
  teenUserId: string,
): Promise<readonly MessageThreadSummary[]> {
  await ensureThreadsForUser(db, teenUserId)
  const threads = await db
    .select()
    .from(schema.messageThreads)
    .where(eq(schema.messageThreads.learner_user_id, teenUserId))
    .orderBy(desc(schema.messageThreads.created_at))
  return threadSummaries(db, threads, teenUserId)
}

export async function getThreadForParticipant(
  db: CloudDatabase,
  threadId: string,
  userId: string,
): Promise<typeof schema.messageThreads.$inferSelect> {
  const [thread] = await db
    .select()
    .from(schema.messageThreads)
    .where(
      and(
        eq(schema.messageThreads.id, threadId),
        or(
          eq(schema.messageThreads.mentor_user_id, userId),
          eq(schema.messageThreads.learner_user_id, userId),
        ),
      ),
    )
  if (!thread) {
    throw new AppError(404, "THREAD_NOT_FOUND", "Message thread not found.")
  }
  return thread
}

export async function assertGuardianOf(
  db: CloudDatabase,
  guardianUserId: string,
  teenUserId: string,
): Promise<void> {
  const [link] = await db
    .select({ id: schema.guardians.id })
    .from(schema.guardians)
    .where(
      and(
        eq(schema.guardians.guardian_user_id, guardianUserId),
        eq(schema.guardians.teen_user_id, teenUserId),
        isNotNull(schema.guardians.approved_at),
      ),
    )
  if (!link) {
    throw new AppError(404, "TEEN_NOT_FOUND", "Linked teen not found.")
  }
}

export async function getThreadForGuardian(
  db: CloudDatabase,
  guardianUserId: string,
  teenUserId: string,
  threadId: string,
): Promise<typeof schema.messageThreads.$inferSelect> {
  await assertGuardianOf(db, guardianUserId, teenUserId)
  const [thread] = await db
    .select()
    .from(schema.messageThreads)
    .where(
      and(
        eq(schema.messageThreads.id, threadId),
        eq(schema.messageThreads.learner_user_id, teenUserId),
      ),
    )
  if (!thread) {
    throw new AppError(404, "THREAD_NOT_FOUND", "Message thread not found.")
  }
  return thread
}

export async function listMessagesForThread(
  db: CloudDatabase,
  threadId: string,
): Promise<readonly (typeof schema.messages.$inferSelect)[]> {
  return db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.thread_id, threadId))
    .orderBy(asc(schema.messages.created_at))
}

export async function markThreadRead(
  db: CloudDatabase,
  threadId: string,
  userId: string,
  now: Date,
): Promise<void> {
  await db
    .update(schema.messages)
    .set({ read_at: now })
    .where(
      and(
        eq(schema.messages.thread_id, threadId),
        eq(schema.messages.recipient_user_id, userId),
        isNull(schema.messages.read_at),
      ),
    )
}

export async function sendThreadMessage(
  deps: MessageDeps,
  input: {
    readonly threadId: string
    readonly senderUserId: string
    readonly body: string
  },
): Promise<{ readonly message: typeof schema.messages.$inferSelect; readonly warning: string | null }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const body = input.body.trim()
  if (body.length === 0) {
    throw new AppError(400, "MESSAGE_EMPTY", "Write a message before sending.")
  }
  if (body.length > MESSAGE_MAX_CHARS) {
    throw new AppError(400, "MESSAGE_TOO_LONG", `Messages can be at most ${MESSAGE_MAX_CHARS} characters.`)
  }
  const thread = await getThreadForParticipant(deps.db, input.threadId, input.senderUserId)
  const recipientUserId = otherParticipant(thread, input.senderUserId)
  const [learner] = await deps.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, thread.learner_user_id))
  if (!learner) {
    throw new AppError(404, "THREAD_NOT_FOUND", "Message thread not found.")
  }
  if (learner.mentoring_paused_at) {
    throw new AppError(
      403,
      "MENTORING_PAUSED",
      "Mentoring and messages are paused for this learner.",
    )
  }
  const detection = detectContactDetails(body)
  if (learner.account_kind === "teen" && detection.blocked) {
    const [flag] = await deps.db
      .insert(schema.messageFlags)
      .values({
        thread_id: thread.id,
        sender_user_id: input.senderUserId,
        recipient_user_id: recipientUserId,
        message_body: body,
        kind: "blocked_message",
        priority: "high",
        reason: detection.kinds.join(",") || "contact_details",
        created_at: nowDate,
      })
      .returning()
    await deps.db
      .insert(schema.adminFlags)
      .values({
        type: "message_blocked",
        target_type: "message_flag",
        target_id: flag!.id,
        reason: "teen_contact_details",
        details: {
          thread_id: thread.id,
          sender_user_id: input.senderUserId,
          recipient_user_id: recipientUserId,
          kinds: detection.kinds,
          message_body: body,
        },
        created_at: nowDate,
      })
      .onConflictDoNothing()
    await writeAuditLog(deps.db, {
      actorUserId: input.senderUserId,
      action: "message.blocked",
      targetType: "message_thread",
      targetId: thread.id,
      after: { kinds: detection.kinds },
      createdAt: nowDate,
    })
    throw new AppError(400, "MESSAGE_BLOCKED", TEEN_CONTACT_BLOCKED_MESSAGE)
  }
  const [message] = await deps.db
    .insert(schema.messages)
    .values({
      thread_id: thread.id,
      sender_user_id: input.senderUserId,
      recipient_user_id: recipientUserId,
      body,
      created_at: nowDate,
    })
    .returning()
  return { message: message!, warning: detection.warning }
}

export async function reportMentorFromThread(
  deps: MessageDeps,
  input: {
    readonly threadId: string
    readonly reporterUserId: string
    readonly reason: string
  },
): Promise<{ readonly flagId: string }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const reason = input.reason.trim()
  if (reason.length < 10) {
    throw new AppError(400, "REPORT_REASON_TOO_SHORT", "Explain the problem in at least 10 characters.")
  }
  if (reason.length > 2000) {
    throw new AppError(400, "REPORT_REASON_TOO_LONG", "Keep the report under 2000 characters.")
  }
  const [thread] = await deps.db
    .select()
    .from(schema.messageThreads)
    .where(eq(schema.messageThreads.id, input.threadId))
  if (!thread) {
    throw new AppError(404, "THREAD_NOT_FOUND", "Message thread not found.")
  }
  if (thread.mentor_user_id === input.reporterUserId) {
    throw new AppError(403, "REPORT_NOT_ALLOWED", "Learners and guardians can report a mentor.")
  }
  const isParticipant =
    thread.mentor_user_id === input.reporterUserId || thread.learner_user_id === input.reporterUserId
  if (!isParticipant) {
    await assertGuardianOf(deps.db, input.reporterUserId, thread.learner_user_id)
  }
  const [flag] = await deps.db
    .insert(schema.messageFlags)
    .values({
      thread_id: thread.id,
      sender_user_id: input.reporterUserId,
      recipient_user_id: thread.mentor_user_id,
      message_body: reason,
      kind: "mentor_report",
      priority: "high",
      reason,
      created_at: nowDate,
    })
    .returning()
  await deps.db
    .insert(schema.adminFlags)
    .values({
      type: "mentor_report",
      target_type: "message_flag",
      target_id: flag!.id,
      reason,
      details: {
        thread_id: thread.id,
        mentor_user_id: thread.mentor_user_id,
        learner_user_id: thread.learner_user_id,
        reporter_user_id: input.reporterUserId,
      },
      created_at: nowDate,
    })
    .onConflictDoNothing()
  await writeAuditLog(deps.db, {
    actorUserId: input.reporterUserId,
    action: "mentor.report",
    targetType: "message_thread",
    targetId: thread.id,
    after: { mentor_user_id: thread.mentor_user_id, reason },
    createdAt: nowDate,
  })
  return { flagId: flag!.id }
}

export async function sendMessageDigests(deps: MessageDeps): Promise<{ readonly sent: number }> {
  if (!deps.mailer) return { sent: 0 }
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const unreadRows = await deps.db
    .select({
      recipient_user_id: schema.messages.recipient_user_id,
      unread_count: sql<number>`count(*)::int`,
    })
    .from(schema.messages)
    .where(isNull(schema.messages.read_at))
    .groupBy(schema.messages.recipient_user_id)
  if (unreadRows.length === 0) return { sent: 0 }
  const recipients = await deps.db
    .select()
    .from(schema.users)
    .where(inArray(schema.users.id, unreadRows.map((row) => row.recipient_user_id)))
  const recipientById = new Map(recipients.map((user) => [user.id, user]))
  let sent = 0
  for (const row of unreadRows) {
    const user = recipientById.get(row.recipient_user_id)
    if (!user || user.status !== "active") continue
    if (
      user.message_digest_sent_at &&
      nowDate.getTime() - user.message_digest_sent_at.getTime() < MESSAGE_DIGEST_INTERVAL_MS
    ) {
      continue
    }
    await deps.mailer.send(
      buildMessageDigestEmail({
        to: user.email,
        displayName: user.display_name,
        unreadCount: row.unread_count,
        url: `${(deps.webUrl ?? "http://127.0.0.1:5173").replace(/\/$/, "")}/messages`,
      }),
    )
    await deps.db
      .update(schema.users)
      .set({ message_digest_sent_at: nowDate })
      .where(eq(schema.users.id, user.id))
    sent += 1
  }
  return { sent }
}

interface LateReplyResult {
  readonly flagged: number
  readonly lateCounts: Readonly<Record<string, number>>
}

export async function flagLateMentorReplies(deps: MessageDeps): Promise<LateReplyResult> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const monthStart = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1))
  const monthEnd = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() + 1, 1))
  const monthKey = monthStart.toISOString().slice(0, 7)

  const learnerMessages = await deps.db
    .select({ message: schema.messages, thread: schema.messageThreads })
    .from(schema.messages)
    .innerJoin(schema.messageThreads, eq(schema.messages.thread_id, schema.messageThreads.id))
    .innerJoin(schema.users, eq(schema.messageThreads.learner_user_id, schema.users.id))
    .where(
      and(
        eq(schema.messages.sender_user_id, schema.messageThreads.learner_user_id),
        isNull(schema.users.mentoring_paused_at),
        gte(schema.messages.created_at, monthStart),
        lt(schema.messages.created_at, monthEnd),
      ),
    )
  if (learnerMessages.length === 0) return { flagged: 0, lateCounts: {} }

  const threadIds = [...new Set(learnerMessages.map((row) => row.thread.id))]
  const allMessages = await deps.db
    .select()
    .from(schema.messages)
    .where(
      and(
        inArray(schema.messages.thread_id, threadIds),
        gte(schema.messages.created_at, monthStart),
        lte(schema.messages.created_at, nowDate),
      ),
    )
  const byThread = new Map<string, (typeof schema.messages.$inferSelect)[]>()
  for (const message of allMessages) {
    const list = byThread.get(message.thread_id) ?? []
    list.push(message)
    byThread.set(message.thread_id, list)
  }

  const lateCounts: Record<string, number> = {}
  for (const row of learnerMessages) {
    const sentAt = row.message.created_at.getTime()
    if (nowDate.getTime() - sentAt < LATE_REPLY_WINDOW_MS) continue
    const replies = (byThread.get(row.thread.id) ?? []).filter(
      (message) =>
        message.sender_user_id === row.thread.mentor_user_id &&
        message.created_at.getTime() > sentAt,
    )
    const answeredInTime = replies.some(
      (message) => message.created_at.getTime() - sentAt <= LATE_REPLY_WINDOW_MS,
    )
    if (answeredInTime) continue
    lateCounts[row.thread.mentor_user_id] = (lateCounts[row.thread.mentor_user_id] ?? 0) + 1
  }

  let flagged = 0
  for (const [mentorUserId, lateCount] of Object.entries(lateCounts)) {
    if (lateCount < LATE_REPLY_FLAG_THRESHOLD) continue
    const targetId = `${mentorUserId}:${monthKey}`
    const [created] = await deps.db
      .insert(schema.adminFlags)
      .values({
        type: "mentor_late_replies",
        target_type: "mentor_month",
        target_id: targetId,
        reason: "three_late_replies",
        details: { mentor_user_id: mentorUserId, month: monthKey, late_count: lateCount },
        created_at: nowDate,
      })
      .onConflictDoNothing()
      .returning({ id: schema.adminFlags.id })
    if (!created) continue
    flagged += 1
    await writeAuditLog(deps.db, {
      action: "mentor.late_replies_flag",
      targetType: "mentor",
      targetId: mentorUserId,
      after: { month: monthKey, late_count: lateCount },
      createdAt: nowDate,
    })
  }
  return { flagged, lateCounts }
}

export async function linkedTeens(db: CloudDatabase, guardianUserId: string) {
  return db
    .select({
      id: schema.users.id,
      display_name: schema.users.display_name,
      tz: schema.users.tz,
      account_kind: schema.users.account_kind,
    })
    .from(schema.guardians)
    .innerJoin(schema.users, eq(schema.guardians.teen_user_id, schema.users.id))
    .where(
      and(
        eq(schema.guardians.guardian_user_id, guardianUserId),
        isNotNull(schema.guardians.approved_at),
      ),
    )
}
