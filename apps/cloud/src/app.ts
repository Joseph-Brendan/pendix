import type { GraderModelFactory } from "@pendix/grader"
import { Hono, type Context } from "hono"
import { cors } from "hono/cors"
import type { Logger } from "pino"
import pkg from "../package.json" with { type: "json" }
import { createAuth } from "./auth.js"
import { createFlutterwaveClient, type FlutterwaveClient } from "./billing/flutterwave.js"
import type { CloudDatabase } from "./db/index.js"
import { toErrorResponse } from "./errors.js"
import { createLogger } from "./logger.js"
import { createFakeMailer, type Mailer } from "./mailer.js"
import { createGuardedMailer } from "./mailer-guard.js"
import { createLocalMentorDocumentStore, type MentorDocumentStore } from "./mentor-storage.js"
import type { AuthVariables } from "./middleware/auth.js"
import { resolveSessionUser } from "./middleware/auth.js"
import { rateLimitMiddleware, type RateLimitOptions } from "./middleware/rate-limit.js"
import { requestIdMiddleware } from "./middleware/request-id.js"
import { createAdminRoutes } from "./routes/admin.js"
import { createAssessmentsRoutes } from "./routes/assessments.js"
import { createAuthRoutes } from "./routes/auth.js"
import { createBillingRoutes } from "./routes/billing.js"
import { createCallRoutes } from "./routes/calls.js"
import { createDeviceRoutes } from "./routes/device.js"
import { createFeedbackRoutes } from "./routes/feedback.js"
import { createGroupsRoutes } from "./routes/groups.js"
import { createGuardianRoutes } from "./routes/guardian.js"
import { createGuardianDashboardRoutes } from "./routes/guardian-dashboard.js"
import { createLearnerReviewRoutes } from "./routes/learner-reviews.js"
import { createMentorRoutes } from "./routes/mentors.js"
import { createMatchingRoutes } from "./routes/matching.js"
import { createMeRoutes } from "./routes/me.js"
import { createMentorReviewRoutes } from "./routes/mentor-reviews.js"
import { createMentorEarningsRoutes } from "./routes/mentor-earnings.js"
import { createMessageRoutes } from "./routes/messages.js"
import { createReleaseRoutes, type ReleaseFetch } from "./routes/releases.js"
import { createSessionsRoutes } from "./routes/sessions.js"
import { createSkillRecordRoutes } from "./routes/skill-record.js"
import { resolveAuthSecret } from "./secrets.js"
import { captureException } from "./sentry.js"

export interface CreateAppOptions {
  readonly version?: string
  readonly nodeEnv?: string
  readonly logger?: Logger
  readonly db?: CloudDatabase
  readonly mailer?: Mailer
  readonly mentorDocumentStore?: MentorDocumentStore
  readonly authSecret?: string
  readonly apiUrl?: string
  readonly webUrl?: string
  readonly googleClientId?: string
  readonly googleClientSecret?: string
  readonly flwSecretKey?: string
  readonly flwWebhookHash?: string
  readonly payoutEncryptionKey?: string
  readonly ngnPricesJson?: string
  readonly flutterwave?: FlutterwaveClient
  readonly modelFactory?: GraderModelFactory
  readonly now?: () => number
  readonly releaseFetch?: ReleaseFetch
  readonly releaseNow?: () => number
  readonly releaseCacheTtlMs?: number
  readonly releaseRepository?: string
  readonly releaseToken?: string
  readonly trustProxy?: boolean
  readonly rateLimit?: Omit<RateLimitOptions, "resolveUserId">
  readonly resolveUserId?: (c: Context<{ Variables: AuthVariables }>) => string | undefined | Promise<string | undefined>
}

export function createApp(options: CreateAppOptions = {}) {
  const version = options.version ?? pkg.version
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? "development"
  const logger = options.logger ?? createLogger()
  const now = options.now ?? (() => Date.now())
  const rateLimit = options.rateLimit ?? {
    ipMax: Number(process.env.RATE_LIMIT_IP_MAX ?? 100),
    ipWindowMs: Number(process.env.RATE_LIMIT_IP_WINDOW_MS ?? 60_000),
    userMax: Number(process.env.RATE_LIMIT_USER_MAX ?? 200),
    userWindowMs: Number(process.env.RATE_LIMIT_USER_WINDOW_MS ?? 60_000),
    now,
  }

  const app = new Hono<{ Variables: AuthVariables }>()
  const configuredWebUrl = (options.webUrl ?? process.env.WEB_URL ?? "http://127.0.0.1:5173").replace(/\/$/, "")
  const allowedOrigins = new Set([configuredWebUrl])
  if (nodeEnv !== "production") {
    allowedOrigins.add("http://127.0.0.1:5173")
    allowedOrigins.add("http://localhost:5173")
  }

  app.use(
    "*",
    cors({
      origin: (origin) => {
        if (!origin) return configuredWebUrl
        if (allowedOrigins.has(origin)) return origin
        if (nodeEnv !== "production" && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
          return origin
        }
        return ""
      },
      credentials: true,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
    }),
  )

  app.use("*", requestIdMiddleware(logger))
  let resolveSessionUserId:
    | ((c: Context<{ Variables: AuthVariables }>) => Promise<string | undefined>)
    | undefined
  app.use(
    "*",
    rateLimitMiddleware({
      ...rateLimit,
      trustProxy: options.trustProxy ?? process.env.TRUST_PROXY === "true",
      resolveUserId:
        options.resolveUserId ??
        ((c) => resolveSessionUserId?.(c as Context<{ Variables: AuthVariables }>)),
    }),
  )

  app.get("/health", (c) => c.json({ ok: true, version }))
  app.route(
    "/",
    createReleaseRoutes({
      fetch: options.releaseFetch,
      now: options.releaseNow,
      cacheTtlMs: options.releaseCacheTtlMs,
      repository: options.releaseRepository,
      token: options.releaseToken,
    }),
  )

  if (options.db) {
    const authSecret = resolveAuthSecret({
      provided: options.authSecret ?? process.env.AUTH_SECRET,
      nodeEnv,
    })
    const apiUrl = options.apiUrl ?? process.env.API_URL ?? "http://127.0.0.1:3001"
    const webUrl = options.webUrl ?? process.env.WEB_URL ?? "http://127.0.0.1:5173"
    const mailer = createGuardedMailer({
      db: options.db,
      mailer: options.mailer ?? createFakeMailer(),
      logger,
      now,
    })
    const mentorDocumentStore = options.mentorDocumentStore ?? createLocalMentorDocumentStore()
    const auth = createAuth({
      db: options.db,
      mailer,
      secret: authSecret,
      baseUrl: apiUrl,
      webUrl,
      nodeEnv,
      googleClientId: options.googleClientId,
      googleClientSecret: options.googleClientSecret,
    })

    resolveSessionUserId = async (c) => {
      const user = await resolveSessionUser(c, { auth, db: options.db!, now })
      return user?.id
    }

    const flutterwave =
      options.flutterwave ??
      createFlutterwaveClient({
        secretKey: options.flwSecretKey ?? process.env.FLW_SECRET_KEY ?? "",
      })
    const flwWebhookHash = options.flwWebhookHash ?? process.env.FLW_WEBHOOK_HASH ?? ""
    const payoutEncryptionKey =
      options.payoutEncryptionKey ?? process.env.PAYOUT_ENCRYPTION_KEY ?? ""
    const ngnPricesJson = options.ngnPricesJson ?? process.env.NGN_PRICES_JSON

    app.route("/", createAuthRoutes({ auth, db: options.db, mailer, authSecret, webUrl, now }))
    app.route("/", createDeviceRoutes({ auth, db: options.db, mailer, authSecret, apiUrl, webUrl, now }))
    app.route("/", createGuardianRoutes({ auth, db: options.db, mailer, authSecret, webUrl, now }))
    app.route(
      "/",
      createGuardianDashboardRoutes({
        auth,
        db: options.db,
        flutterwave,
        authSecret,
        apiUrl,
        webUrl,
        now,
      }),
    )
    app.route("/", createMeRoutes({ auth, db: options.db, now, flutterwave }))
    app.route("/", createMatchingRoutes({ auth, db: options.db, now }))
    app.route("/", createMentorReviewRoutes({ auth, db: options.db, mailer, now }))
    app.route(
      "/",
      createSkillRecordRoutes({
        auth,
        db: options.db,
        mailer,
        authSecret,
        webUrl,
        now,
      }),
    )
    app.route(
      "/",
      createMentorEarningsRoutes({
        auth,
        db: options.db,
        flutterwave,
        payoutEncryptionKey,
        now,
      }),
    )
    app.route("/", createMessageRoutes({ auth, db: options.db, now }))
    app.route(
      "/",
      createFeedbackRoutes({
        auth,
        db: options.db,
        authSecret,
        apiUrl,
        store: mentorDocumentStore,
        now,
      }),
    )
    app.route("/", createCallRoutes({ auth, db: options.db, now }))
    app.route(
      "/",
      createLearnerReviewRoutes({
        auth,
        db: options.db,
        authSecret,
        apiUrl,
        now,
      }),
    )
    app.route("/", createAdminRoutes({
      auth,
      db: options.db,
      flutterwave,
      mailer,
      payoutEncryptionKey,
      webUrl,
      now,
    }))
    app.route("/", createSessionsRoutes({ auth, db: options.db, now }))
    app.route(
      "/",
      createMentorRoutes({
        auth,
        db: options.db,
        mailer,
        authSecret,
        webUrl,
        mentorDocumentStore,
        now,
      }),
    )
    app.route(
      "/",
      createGroupsRoutes({
        auth,
        db: options.db,
        mailer,
        authSecret,
        apiUrl,
        webUrl,
        ngnPricesJson,
        flutterwave,
        now,
      }),
    )
    app.route("/", createAssessmentsRoutes({ auth, db: options.db, now, modelFactory: options.modelFactory }))
    app.route(
      "/",
      createBillingRoutes({
        auth,
        db: options.db,
        mailer,
        flutterwave,
        flwWebhookHash,
        apiUrl,
        webUrl,
        ngnPricesJson,
        now,
      }),
    )
  }

  app.notFound((c) =>
    c.json(
      {
        error: {
          code: "NOT_FOUND",
          message: "Route not found",
        },
      },
      404,
    ),
  )

  app.onError((error, c) => {
    const requestId = c.get("requestId")
    const reqLogger = c.get("logger") ?? logger.child({ requestId })
    const { status, body } = toErrorResponse(error, nodeEnv)

    if (status >= 500) {
      reqLogger.error({ err: error, status }, "unhandled error")
      captureException(error, { requestId })
    } else {
      reqLogger.warn({ status, code: body.error.code }, body.error.message)
    }

    return c.json(body, status)
  })

  return app
}
