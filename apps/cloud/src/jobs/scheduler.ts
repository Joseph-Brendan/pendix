import { and, eq, isNull, lte, or } from "drizzle-orm"
import type { GraderModelFactory } from "@pendix/grader"
import type { Logger } from "pino"
import {
  expireGraceSubscriptions,
  processNextGroupRenewalReminderJob,
  processNextRenewalReminderJob,
} from "../billing/subscriptions.js"
import type { FlutterwaveClient } from "../billing/flutterwave.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import type { Mailer } from "../mailer.js"
import { extendMentorWaitPeriods, retryQueuedMentorMatches } from "../matching.js"
import {
  createWeeklyMentorReviews,
  markMissedMentorReviews,
  sendMentorReviewReminders,
} from "../mentor-reviews.js"
import { flagLateMentorReplies, sendMessageDigests } from "../messages.js"
import {
  generateMonthlyMentorEarnings,
  preparePayoutRun,
  previousMonthKey,
} from "../mentor-earnings.js"
import { runBirthdayPromotionJob } from "./birthday.js"
import { runMentorProbationJob } from "./mentor-probation.js"
import { isUniqueViolation } from "./queue.js"
import { runWeeklyAssessmentScheduler } from "./weekly-assessments.js"

export const SCHEDULER_LOCK_MS = 5 * 60 * 1000
export const SCHEDULER_NAMES = {
  birthday: "birthday_promotion",
  grace: "grace_expiry",
  renewalReminders: "renewal_reminders",
  groupRenewalReminders: "group_renewal_reminders",
  weeklyAssessments: "weekly_assessments",
  mentorProbation: "mentor_probation",
  mentorMatching: "mentor_matching",
  mentorWeeklyReview: "mentor_weekly_review",
  messageMaintenance: "message_maintenance",
  mentorEarnings: "mentor_earnings",
} as const

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function hourKey(date: Date): string {
  return `${dateKey(date)}T${String(date.getUTCHours()).padStart(2, "0")}`
}

function quarterHourKey(date: Date): string {
  const minutes = Math.floor(date.getUTCMinutes() / 15) * 15
  return `${hourKey(date)}:${String(minutes).padStart(2, "0")}`
}

function fiveMinuteKey(date: Date): string {
  const minutes = Math.floor(date.getUTCMinutes() / 5) * 5
  return `${hourKey(date)}:${String(minutes).padStart(2, "0")}`
}

/**
 * Takes a durable database lock for one named run. The unique (name, run_key)
 * row means two workers can never run the same job for the same key. A row
 * whose lock expired before completing can be stolen by the next worker.
 */
export async function runScheduledOnce(deps: {
  readonly db: CloudDatabase
  readonly name: string
  readonly runKey: string
  readonly nowDate: Date
  readonly run: () => Promise<void>
}): Promise<"ran" | "skipped"> {
  const lockedUntil = new Date(deps.nowDate.getTime() + SCHEDULER_LOCK_MS)
  let acquired = false
  try {
    await deps.db.insert(schema.schedulerRuns).values({
      name: deps.name,
      run_key: deps.runKey,
      locked_until: lockedUntil,
      created_at: deps.nowDate,
    })
    acquired = true
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const [stolen] = await deps.db
      .update(schema.schedulerRuns)
      .set({ locked_until: lockedUntil })
      .where(
        and(
          eq(schema.schedulerRuns.name, deps.name),
          eq(schema.schedulerRuns.run_key, deps.runKey),
          isNull(schema.schedulerRuns.completed_at),
          or(isNull(schema.schedulerRuns.locked_until), lte(schema.schedulerRuns.locked_until, deps.nowDate)),
        ),
      )
      .returning({ id: schema.schedulerRuns.id })
    acquired = Boolean(stolen)
  }

  if (!acquired) return "skipped"

  try {
    await deps.run()
  } catch (error) {
    // Release the lock so a later tick can retry the same key.
    await deps.db
      .delete(schema.schedulerRuns)
      .where(
        and(
          eq(schema.schedulerRuns.name, deps.name),
          eq(schema.schedulerRuns.run_key, deps.runKey),
        ),
      )
    throw error
  }

  await deps.db
    .update(schema.schedulerRuns)
    .set({ completed_at: deps.nowDate, locked_until: null })
    .where(
      and(
        eq(schema.schedulerRuns.name, deps.name),
        eq(schema.schedulerRuns.run_key, deps.runKey),
      ),
    )
  return "ran"
}

export interface WorkerSchedulerDeps {
  readonly db: CloudDatabase
  readonly mailer: Mailer
  readonly webUrl: string
  readonly apiUrl: string
  readonly flutterwave: FlutterwaveClient
  readonly payoutEncryptionKey: string
  readonly now?: () => number
  readonly logger?: Logger
  readonly modelFactory?: GraderModelFactory
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly ngnPricesJson?: string
}

export interface WorkerSchedulerResult {
  readonly ran: readonly string[]
  readonly skipped: readonly string[]
  readonly errors: readonly { readonly name: string; readonly error: string }[]
}

/**
 * One scheduler for every periodic job. Called from the worker loop. Each run
 * holds a database lock keyed by the job and its time bucket, so two workers
 * never send the same reminder or run the same daily job twice.
 */
export async function runWorkerScheduler(deps: WorkerSchedulerDeps): Promise<WorkerSchedulerResult> {
  const nowFn = deps.now ?? (() => Date.now())
  const nowDate = new Date(nowFn())
  const ran: string[] = []
  const skipped: string[] = []
  const errors: { name: string; error: string }[] = []

  const jobs: Array<{ readonly name: string; readonly runKey: string; readonly run: () => Promise<void> }> = [
    {
      name: SCHEDULER_NAMES.birthday,
      runKey: dateKey(nowDate),
      run: async () => {
        await runBirthdayPromotionJob({ db: deps.db, mailer: deps.mailer, now: () => nowDate })
      },
    },
    {
      name: SCHEDULER_NAMES.grace,
      runKey: hourKey(nowDate),
      run: async () => {
        await expireGraceSubscriptions(deps.db, deps.mailer, nowDate)
      },
    },
    {
      name: SCHEDULER_NAMES.renewalReminders,
      runKey: fiveMinuteKey(nowDate),
      run: async () => {
        let processed = 0
        while (processed < 1000) {
          const result = await processNextRenewalReminderJob({
            db: deps.db,
            mailer: deps.mailer,
            webUrl: deps.webUrl,
            now: nowFn,
          })
          if (!result) break
          processed += 1
        }
      },
    },
    {
      name: SCHEDULER_NAMES.groupRenewalReminders,
      runKey: fiveMinuteKey(nowDate),
      run: async () => {
        let processed = 0
        while (processed < 1000) {
          const result = await processNextGroupRenewalReminderJob({
            db: deps.db,
            mailer: deps.mailer,
            flutterwave: deps.flutterwave,
            webUrl: deps.webUrl,
            apiUrl: deps.apiUrl,
            ngnPricesJson: deps.ngnPricesJson,
            now: nowFn,
          })
          if (!result) break
          processed += 1
        }
      },
    },
    {
      name: SCHEDULER_NAMES.weeklyAssessments,
      runKey: quarterHourKey(nowDate),
      run: async () => {
        await runWeeklyAssessmentScheduler({
          db: deps.db,
          mailer: deps.mailer,
          webUrl: deps.webUrl,
          now: () => nowDate,
          env: deps.env,
          modelFactory: deps.modelFactory,
          logger: deps.logger,
        })
      },
    },
    {
      name: SCHEDULER_NAMES.mentorProbation,
      runKey: dateKey(nowDate),
      run: async () => {
        await runMentorProbationJob({
          db: deps.db,
          mailer: deps.mailer,
          now: () => nowDate.getTime(),
          logger: deps.logger,
        })
      },
    },
    {
      name: SCHEDULER_NAMES.mentorMatching,
      runKey: hourKey(nowDate),
      run: async () => {
        await retryQueuedMentorMatches({
          db: deps.db,
          mailer: deps.mailer,
          now: () => nowDate.getTime(),
          logger: deps.logger,
        })
        await extendMentorWaitPeriods({
          db: deps.db,
          mailer: deps.mailer,
          now: () => nowDate.getTime(),
          logger: deps.logger,
        })
      },
    },
    {
      name: SCHEDULER_NAMES.mentorWeeklyReview,
      runKey: dateKey(nowDate),
      run: async () => {
        await createWeeklyMentorReviews({
          db: deps.db,
          mailer: deps.mailer,
          now: () => nowDate.getTime(),
          logger: deps.logger,
        })
        await sendMentorReviewReminders({
          db: deps.db,
          mailer: deps.mailer,
          now: () => nowDate.getTime(),
          logger: deps.logger,
        })
        await markMissedMentorReviews({
          db: deps.db,
          mailer: deps.mailer,
          now: () => nowDate.getTime(),
          logger: deps.logger,
        })
      },
    },
    {
      name: SCHEDULER_NAMES.messageMaintenance,
      runKey: hourKey(nowDate),
      run: async () => {
        await sendMessageDigests({
          db: deps.db,
          mailer: deps.mailer,
          now: () => nowDate.getTime(),
          webUrl: deps.webUrl,
          logger: deps.logger,
        })
        await flagLateMentorReplies({
          db: deps.db,
          now: () => nowDate.getTime(),
          logger: deps.logger,
        })
      },
    },
    {
      name: SCHEDULER_NAMES.mentorEarnings,
      runKey: dateKey(nowDate),
      run: async () => {
        const periodKey = previousMonthKey(nowDate)
        await generateMonthlyMentorEarnings({
          db: deps.db,
          periodKey,
          now: () => nowDate.getTime(),
        })
        if (nowDate.getUTCDate() >= 5) {
          await preparePayoutRun({
            db: deps.db,
            periodKey,
            payoutEncryptionKey: deps.payoutEncryptionKey,
            now: () => nowDate.getTime(),
            logger: deps.logger,
          })
        }
      },
    },
  ]

  for (const job of jobs) {
    try {
      const outcome = await runScheduledOnce({
        db: deps.db,
        name: job.name,
        runKey: job.runKey,
        nowDate,
        run: job.run,
      })
      if (outcome === "ran") ran.push(job.name)
      else skipped.push(job.name)
    } catch (error) {
      errors.push({ name: job.name, error: error instanceof Error ? error.message : String(error) })
      deps.logger?.error({ err: error, schedulerJob: job.name }, "scheduled job failed")
    }
  }

  return { ran, skipped, errors }
}
