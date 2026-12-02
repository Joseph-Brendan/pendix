import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"
import { getCreditBalance } from "./credits.js"
import { getEntitlements } from "./entitlements.js"
import { createFeedbackPlaybackLink, listFeedbackFiles } from "./feedback.js"
import { callsForGuardianTeen } from "./calls.js"
import { assertGuardianOf, linkedTeens, listThreadsForTeen } from "./messages.js"
import { listLearnerReviews } from "./ratings.js"

export interface GuardianDashboardDeps {
  readonly db: CloudDatabase
  readonly guardianUserId: string
  readonly apiUrl: string
  readonly authSecret: string
  readonly webUrl: string
  readonly now: Date
}

export async function getGuardianDashboard(deps: GuardianDashboardDeps) {
  const linked = await linkedTeens(deps.db, deps.guardianUserId)
  const teens = []
  for (const teen of linked) {
    if (teen.account_kind !== "teen") continue
    const [user] = await deps.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, teen.id))
    if (!user) continue
    const [guardian] = await deps.db
      .select()
      .from(schema.guardians)
      .where(
        and(
          eq(schema.guardians.guardian_user_id, deps.guardianUserId),
          eq(schema.guardians.teen_user_id, teen.id),
        ),
      )
    const [ent, credits, threads, reviews, calls] = await Promise.all([
      getEntitlements(deps.db, teen.id, deps.now),
      getCreditBalance(deps.db, teen.id),
      listThreadsForTeen(deps.db, teen.id),
      listLearnerReviews(deps.db, teen.id),
      callsForGuardianTeen(deps.db, deps.guardianUserId, teen.id, deps.now),
    ])

    const recentSessions = await deps.db
      .select()
      .from(schema.sessions)
      .where(and(eq(schema.sessions.user_id, teen.id), eq(schema.sessions.status, "graded")))
      .orderBy(desc(schema.sessions.graded_at), desc(schema.sessions.created_at))
      .limit(10)
    const sessionIds = recentSessions.map((session) => session.id)
    const [grades, understanding, countRow] = await Promise.all([
      sessionIds.length
        ? deps.db.select().from(schema.grades).where(inArray(schema.grades.session_id, sessionIds))
        : Promise.resolve([]),
      sessionIds.length
        ? deps.db
            .select()
            .from(schema.understandingScores)
            .where(inArray(schema.understandingScores.session_id, sessionIds))
        : Promise.resolve([]),
      deps.db
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.sessions)
        .where(and(eq(schema.sessions.user_id, teen.id), eq(schema.sessions.status, "graded"))),
    ])
    const scoreBySession = new Map<string, number>()
    for (const grade of grades) {
      const list = scoreBySession.get(grade.session_id)
      scoreBySession.set(grade.session_id, (list ?? 0) + grade.total)
    }
    const gradeCountBySession = new Map<string, number>()
    for (const grade of grades) {
      gradeCountBySession.set(
        grade.session_id,
        (gradeCountBySession.get(grade.session_id) ?? 0) + 1,
      )
    }
    const understandingBySession = new Map(understanding.map((row) => [row.session_id, row.score]))

    const feedback = []
    for (const review of reviews.slice(0, 3)) {
      const files = await listFeedbackFiles(deps.db, review.review.id)
      feedback.push({
        review_id: review.review.id,
        week_key: review.review.week_key,
        mentor_name: review.mentor_name,
        feedback: review.review.feedback,
        submitted_at: review.review.submitted_at ? review.review.submitted_at.toISOString() : null,
        files: files.map((file) => {
          const playback = createFeedbackPlaybackLink({
            apiUrl: deps.apiUrl,
            authSecret: deps.authSecret,
            fileId: file.id,
            now: () => deps.now.getTime(),
          })
          return {
            id: file.id,
            content_type: file.content_type,
            duration_seconds: file.duration_seconds,
            playback_url: playback.url,
            playback_expires_at: playback.expiresAt.toISOString(),
          }
        }),
      })
    }

    const [skillRecord] = await deps.db
      .select()
      .from(schema.skillRecords)
      .where(
        and(
          eq(schema.skillRecords.user_id, teen.id),
          eq(schema.skillRecords.is_public, true),
          isNull(schema.skillRecords.guardian_approved_at),
        ),
      )
    const pendingSkillRecord =
      skillRecord && skillRecord.guardian_approved_at === null
        ? {
            skill_record_id: skillRecord.id,
            public_slug: skillRecord.public_slug,
            public_url: skillRecord.public_slug
              ? `${deps.webUrl.replace(/\/$/, "")}/public/skill/${skillRecord.public_slug}`
              : null,
          }
        : null

    const [subscription] = await deps.db
      .select()
      .from(schema.subscriptions)
      .where(
        and(
          eq(schema.subscriptions.user_id, teen.id),
          inArray(schema.subscriptions.status, ["active", "grace"]),
        ),
      )
      .orderBy(desc(schema.subscriptions.created_at))
      .limit(1)
    const payments = await deps.db
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.user_id, teen.id))
      .orderBy(desc(schema.payments.created_at))
      .limit(5)

    const pendingCalls = calls.calls
      .filter((row) => row.call.status === "requested")
      .map((row) => ({
        id: row.call.id,
        scheduled_for: row.call.scheduled_for ? row.call.scheduled_for.toISOString() : null,
        status: row.call.status,
        mentor_name: row.other_display_name,
        guardian_attending: row.call.guardian_attending,
      }))

    teens.push({
      id: teen.id,
      display_name: user.display_name,
      email: user.email,
      tz: user.tz,
      status: user.status,
      paused: Boolean(user.mentoring_paused_at),
      paused_at: user.mentoring_paused_at ? user.mentoring_paused_at.toISOString() : null,
      guardian_since: guardian?.approved_at ? guardian.approved_at.toISOString() : null,
      plan: ent.plan,
      activity: {
        total_graded: Number(countRow[0]?.count ?? 0),
        recent_sessions: recentSessions.map((session) => {
          const total = scoreBySession.get(session.id) ?? 0
          const count = gradeCountBySession.get(session.id) ?? 0
          return {
            id: session.id,
            project_title: session.project_title,
            status: session.status,
            created_at: session.created_at.toISOString(),
            graded_at: session.graded_at ? session.graded_at.toISOString() : null,
            score: count > 0 ? Math.round((total / count) * 10) / 10 : null,
            understanding_score: understandingBySession.get(session.id) ?? null,
          }
        }),
      },
      messages: {
        thread_count: threads.length,
        unread_count: threads.reduce((sum, thread) => sum + thread.unread_count, 0),
        recent_threads: threads.slice(0, 3).map((thread) => ({
          id: thread.id,
          mentor_name: thread.other_user.display_name,
          unread_count: thread.unread_count,
          last_message: thread.last_message
            ? {
                body: thread.last_message.body,
                created_at: thread.last_message.created_at.toISOString(),
              }
            : null,
        })),
      },
      recorded_feedback: feedback,
      pending_approvals: {
        skill_record: pendingSkillRecord,
        call_requests: pendingCalls,
      },
      billing: {
        plan: ent.plan,
        credits,
        subscription: subscription
          ? {
              id: subscription.id,
              plan: subscription.plan,
              period: subscription.period,
              status: subscription.status,
              current_period_end: subscription.current_period_end.toISOString(),
            }
          : null,
        recent_payments: payments.map((payment) => ({
          id: payment.id,
          kind: payment.kind,
          amount_cents: payment.amount_cents,
          currency: payment.currency,
          status: payment.status,
          created_at: payment.created_at.toISOString(),
        })),
      },
    })
  }
  return { teens }
}

export async function pauseGuardianTeen(
  db: CloudDatabase,
  guardianUserId: string,
  teenUserId: string,
  now: Date,
): Promise<void> {
  await assertGuardianOf(db, guardianUserId, teenUserId)
  const [teen] = await db.select().from(schema.users).where(eq(schema.users.id, teenUserId))
  if (!teen || teen.account_kind !== "teen") {
    throw new AppError(404, "TEEN_NOT_FOUND", "Linked teen not found.")
  }
  await db
    .update(schema.users)
    .set({ mentoring_paused_at: now, updated_at: now })
    .where(eq(schema.users.id, teenUserId))
}

export async function resumeGuardianTeen(
  db: CloudDatabase,
  guardianUserId: string,
  teenUserId: string,
  now: Date,
): Promise<void> {
  await assertGuardianOf(db, guardianUserId, teenUserId)
  await db
    .update(schema.users)
    .set({ mentoring_paused_at: null, updated_at: now })
    .where(eq(schema.users.id, teenUserId))
}

export async function approveGuardianSkillRecord(
  db: CloudDatabase,
  guardianUserId: string,
  teenUserId: string,
  now: Date,
): Promise<typeof schema.skillRecords.$inferSelect> {
  await assertGuardianOf(db, guardianUserId, teenUserId)
  const [record] = await db
    .select()
    .from(schema.skillRecords)
    .where(
      and(
        eq(schema.skillRecords.user_id, teenUserId),
        eq(schema.skillRecords.is_public, true),
      ),
    )
  if (!record) throw new AppError(404, "SKILL_RECORD_NOT_FOUND", "Skill record not found.")
  const [updated] = await db
    .update(schema.skillRecords)
    .set({ guardian_approved_at: now })
    .where(eq(schema.skillRecords.id, record.id))
    .returning()
  return updated!
}
