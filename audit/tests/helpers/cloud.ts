import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { createApp } from "../../../apps/cloud/src/app.js"
import { FakeModel } from "../../../packages/grader/src/fake-model.js"
import { createFakeFlutterwaveClient, type FakeFlutterwaveClient } from "../../../apps/cloud/src/billing/flutterwave.js"
import { schema } from "../../../apps/cloud/src/db/schema.js"
import { createLogger } from "../../../apps/cloud/src/logger.js"
import { createFakeMailer, type FakeMailer } from "../../../apps/cloud/src/mailer.js"
import { createTestDatabase, type TestDatabase } from "../../../apps/cloud/test/helpers/db.js"

export const AUDIT_AUTH_SECRET = "audit-test-auth-secret-32-bytes-long-v2"
export const AUDIT_WEBHOOK_HASH = "audit-test-webhook-hash"

export function extractCookie(response: Response): string {
  const header = response.headers.get("set-cookie") ?? ""
  return header
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ")
}

export function extractVerifyUrl(text: string): string {
  const match = /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i.exec(text)
  if (!match) throw new Error(`No verify URL found in email: ${text}`)
  return match[0]
}

export function extractApprovalToken(text: string): string {
  const match = /approval\/([A-Za-z0-9._-]+)/.exec(text)
  if (!match?.[1]) throw new Error(`No approval token found in email: ${text}`)
  return match[1]
}

export interface AuditCloud {
  readonly app: ReturnType<typeof createApp>
  readonly testDb: TestDatabase
  readonly db: TestDatabase["db"]
  readonly mailer: FakeMailer
  readonly flutterwave: FakeFlutterwaveClient
  readonly close: () => Promise<void>
}

export async function createAuditCloud(options: {
  readonly now?: () => number
  readonly nodeEnv?: string
  readonly authSecret?: string
  readonly apiUrl?: string
  readonly webUrl?: string
  readonly logger?: ReturnType<typeof createLogger>
  readonly modelFactory?: (spec: { provider: "google" | "deepseek"; model: string }) => unknown
} = {}): Promise<AuditCloud> {
  const testDb = await createTestDatabase()
  const mailer = createFakeMailer()
  const flutterwave = createFakeFlutterwaveClient()
  const app = createApp({
    version: "audit",
    nodeEnv: options.nodeEnv ?? "test",
    logger: options.logger ?? createLogger({ level: "silent" }),
    db: testDb.db,
    mailer,
    authSecret: options.authSecret ?? AUDIT_AUTH_SECRET,
    apiUrl: options.apiUrl ?? "http://127.0.0.1:3001",
    webUrl: options.webUrl ?? "http://127.0.0.1:5173",
    flwWebhookHash: AUDIT_WEBHOOK_HASH,
    flutterwave,
    modelFactory:
      options.modelFactory ??
      ((spec) => new FakeModel().asLanguageModel(spec)),
    now: options.now ?? (() => Date.now()),
    rateLimit: {
      ipMax: 100_000,
      ipWindowMs: 60_000,
      userMax: 100_000,
      userWindowMs: 60_000,
    },
  })

  return {
    app,
    testDb,
    db: testDb.db,
    mailer,
    flutterwave,
    close: () => testDb.close(),
  }
}

export function uniqueEmail(prefix: string): string {
  return `${prefix}-${randomUUID()}@example.com`
}

export async function signUpAdult(
  cloud: Pick<AuditCloud, "app" | "mailer">,
  input: { readonly email?: string; readonly password?: string; readonly displayName?: string; readonly country?: string; readonly tz?: string } = {},
): Promise<{ readonly email: string; readonly userId: string }> {
  const email = input.email ?? uniqueEmail("audit-adult")
  const response = await cloud.app.request("/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: input.password ?? "Password123!",
      display_name: input.displayName ?? "Audit Adult",
      dob: "1995-05-10",
      country: input.country,
      tz: input.tz ?? "UTC",
      terms_version: "2026-01",
      privacy_version: "2026-01",
    }),
  })
  if (response.status !== 201) throw new Error(`Adult signup failed: ${response.status} ${await response.text()}`)
  const body = (await response.json()) as { user: { id: string } }
  return { email, userId: body.user.id }
}

export async function verifyEmail(
  cloud: Pick<AuditCloud, "app" | "mailer">,
  email: string,
): Promise<void> {
  const emailMessage = cloud.mailer.sent.find((item) => item.to === email)
  if (!emailMessage) throw new Error(`No verification email for ${email}`)
  const verifyUrl = new URL(extractVerifyUrl(emailMessage.text))
  const response = await cloud.app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
  if (response.status >= 400) throw new Error(`Email verification failed: ${response.status}`)
}

export async function signIn(
  cloud: Pick<AuditCloud, "app">,
  email: string,
  password = "Password123!",
): Promise<string> {
  const response = await cloud.app.request("/auth/signin", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  if (response.status !== 200) throw new Error(`Sign-in failed: ${response.status} ${await response.text()}`)
  return extractCookie(response)
}

export async function createActiveAdult(
  cloud: Pick<AuditCloud, "app" | "mailer" | "db">,
  input: { readonly email?: string; readonly country?: string; readonly tz?: string; readonly role?: "learner" | "admin" | "mentor" } = {},
): Promise<{ readonly email: string; readonly userId: string; readonly cookie: string }> {
  const user = await signUpAdult(cloud, input)
  await verifyEmail(cloud, user.email)
  if (input.role && input.role !== "learner") {
    await cloud.db.update(schema.users).set({ role: input.role }).where(eq(schema.users.id, user.userId))
  }
  const cookie = await signIn(cloud, user.email)
  return { ...user, cookie }
}

export async function grantGradingConsent(
  cloud: Pick<AuditCloud, "app">,
  cookieOrToken: string,
  kind: "cookie" | "bearer" = "cookie",
): Promise<void> {
  const response = await cloud.app.request("/consents/grading", {
    method: "POST",
    headers:
      kind === "bearer"
        ? { authorization: `Bearer ${cookieOrToken}`, "content-type": "application/json" }
        : { cookie: cookieOrToken, "content-type": "application/json" },
    body: JSON.stringify({ granted: true, version: "2026-01" }),
  })
  if (response.status !== 201) throw new Error(`Consent failed: ${response.status} ${await response.text()}`)
}

export function sessionUploadBody(input: {
  readonly sessionId: string
  readonly prompts?: readonly string[]
  readonly projectTitle?: string
  readonly source?: "terminal" | "claude-code" | "codex" | "other"
}): string {
  const prompts = input.prompts ?? [
    "Add Zod validation to POST /signup in src/routes/auth.ts and return 400 on bad email.",
    "Write unit tests in test/auth.test.ts for valid and invalid signup emails using Vitest.",
  ]
  const base = new Date("2026-11-26T10:00:00.000Z").getTime()
  return JSON.stringify({
    source: input.source ?? "terminal",
    local_session_id: input.sessionId,
    project_title: input.projectTitle ?? "audit-app",
    model: "gemini-2.5-pro",
    records: [
      {
        type: "start",
        session_id: input.sessionId,
        time: new Date(base).toISOString(),
        project_name: input.projectTitle ?? "audit-app",
        provider: "google",
        model: "gemini-2.5-pro",
        teach_mode: false,
      },
      ...prompts.map((text, index) => ({
        type: "prompt",
        session_id: input.sessionId,
        time: new Date(base + (index + 1) * 1000).toISOString(),
        text,
        files: ["src/routes/auth.ts"],
      })),
      {
        type: "end",
        session_id: input.sessionId,
        time: new Date(base + (prompts.length + 1) * 1000).toISOString(),
        reason: "quit",
      },
    ],
  })
}

export async function seedSubscription(
  cloud: Pick<AuditCloud, "db">,
  userId: string,
  input: {
    readonly plan?: "solo" | "mentored"
    readonly period?: "monthly" | "two_month" | "yearly"
    readonly status?: string
    readonly start?: Date
    readonly end?: Date
    readonly cancelAtPeriodEnd?: boolean
    readonly flutterwavePlanId?: string | null
    readonly flutterwaveSubscriptionId?: string | null
  } = {},
): Promise<string> {
  const start = input.start ?? new Date("2026-11-01T00:00:00.000Z")
  const end = input.end ?? new Date(start.getTime() + 30 * 24 * 60 * 60 * 1000)
  const [row] = await cloud.db
    .insert(schema.subscriptions)
    .values({
      user_id: userId,
      plan: input.plan ?? "solo",
      period: input.period ?? "monthly",
      status: input.status ?? "active",
      current_period_start: start,
      current_period_end: end,
      cancel_at_period_end: input.cancelAtPeriodEnd ?? false,
      flutterwave_plan_id: input.flutterwavePlanId ?? null,
      flutterwave_subscription_id: input.flutterwaveSubscriptionId ?? null,
    })
    .returning({ id: schema.subscriptions.id })
  return row!.id
}
