import { createFlutterwaveClient } from "./billing/flutterwave.js"
import { createDatabase } from "./db/index.js"
import { loadEnv } from "./env.js"
import { processNextGradeJob } from "./jobs/grade-worker.js"
import { runWorkerScheduler } from "./jobs/scheduler.js"
import { createLogger } from "./logger.js"
import { createResendMailer } from "./mailer.js"
import { createGuardedMailer } from "./mailer-guard.js"

const POLL_INTERVAL_MS = 2_000
const SCHEDULER_INTERVAL_MS = 60_000

async function main() {
  const env = loadEnv()
  const logger = createLogger({ level: env.LOG_LEVEL })
  const database = createDatabase(env.DATABASE_URL)
  const mailer = createGuardedMailer({
    db: database.db,
    mailer: createResendMailer({
      apiKey: env.RESEND_API_KEY,
      from: env.EMAIL_FROM,
      logger,
    }),
    logger,
    now: () => Date.now(),
  })
  const flutterwave = createFlutterwaveClient({ secretKey: env.FLW_SECRET_KEY })

  let stopped = false
  const shutdown = () => {
    stopped = true
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)

  logger.info("pendix grading worker started")
  let lastSchedulerMs = 0
  const graderEnv = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, String(value)]))

  while (!stopped) {
    try {
      const nowMs = Date.now()
      if (nowMs - lastSchedulerMs >= SCHEDULER_INTERVAL_MS) {
        lastSchedulerMs = nowMs
        const scheduled = await runWorkerScheduler({
          db: database.db,
          mailer,
          webUrl: env.WEB_URL,
          apiUrl: env.API_URL,
          flutterwave,
          payoutEncryptionKey: env.PAYOUT_ENCRYPTION_KEY,
          logger,
          env: graderEnv,
          ngnPricesJson: env.NGN_PRICES_JSON,
        })
        if (scheduled.ran.length > 0 || scheduled.errors.length > 0) {
          logger.info(scheduled, "scheduler tick")
        }
      }

      const outcome = await processNextGradeJob({
        db: database.db,
        mailer,
        webUrl: env.WEB_URL,
        logger,
      })
      if (outcome) {
        logger.info(outcome, "processed grading job")
        continue
      }
    } catch (error) {
      logger.error({ err: error }, "grading worker loop error")
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }

  await database.close()
  logger.info("pendix grading worker stopped")
}

await main()
