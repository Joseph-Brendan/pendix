import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { schema } from "../src/db/schema.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createFakeMentorDocumentStore } from "../src/mentor-storage.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-01T10:00:00.000Z").getTime()
const GOLDEN_PATH = fileURLToPath(new URL("../../../golden/golden-prompts.json", import.meta.url))

interface GoldenPrompt {
  readonly id: string
  readonly prompt: string
  readonly context_note: string
  readonly scores: Record<string, number>
  readonly total: number
  readonly reason: string
  readonly worked_example: boolean
  readonly mentor_test: boolean
}

const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as GoldenPrompt[]
const mentorPrompts = golden.filter((prompt) => prompt.mentor_test)
const humanById = new Map(mentorPrompts.map((prompt) => [prompt.id, prompt]))
const ID_DOCUMENT = Buffer.from("private mentor id document").toString("base64")

function extractCookie(response: Response): string {
  const header = response.headers.get("set-cookie") ?? ""
  return header
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ")
}

function extractUrl(text: string, pattern: RegExp): string {
  const match = pattern.exec(text)
  if (!match) throw new Error(`URL not found in email: ${text}`)
  return match[0]
}

function applicationBody(overrides: Record<string, unknown> = {}) {
  return {
    legal_name: "Test Mentor",
    country: "NG",
    timezone: "Africa/Lagos",
    languages: ["english"],
    stacks: ["typescript", "react"],
    years_experience: 5,
    profile_url: "https://github.com/test-mentor",
    bio: "I have mentored junior developers for five years and review code every week.",
    weekly_availability: "10 hours per week",
    wants_teens: true,
    mentor_terms_accepted: true,
    id_document: {
      file_name: "id.pdf",
      content_type: "application/pdf",
      data_base64: ID_DOCUMENT,
    },
    ...overrides,
  }
}

function answersAtRate(rate: number) {
  const wrong = Math.round((1 - rate) * mentorPrompts.length * 5)
  let remaining = wrong
  return mentorPrompts.map((prompt) => {
    const scores = { ...prompt.scores }
    for (const criterion of ["goal", "context", "constraints", "verification", "steps"] as const) {
      if (remaining <= 0) break
      scores[criterion] = (scores[criterion]! + 1) % 3
      remaining -= 1
    }
    return { prompt_id: prompt.id, scores }
  })
}

function assertNoHumanGradeData(value: unknown, pathLabel = "body") {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) assertNoHumanGradeData(item, `${pathLabel}[${index}]`)
    return
  }
  if (!value || typeof value !== "object") return
  for (const [key, item] of Object.entries(value)) {
    if (["scores", "reason", "total", "worked_example", "mentor_test", "human_scores"].includes(key)) {
      throw new Error(`Human grade field ${key} leaked at ${pathLabel}`)
    }
    assertNoHumanGradeData(item, `${pathLabel}.${key}`)
  }
}

describe("mentor applications and grading test", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let documents: ReturnType<typeof createFakeMentorDocumentStore>
  let app: ReturnType<typeof createApp>
  let clock = NOW

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    documents = createFakeMentorDocumentStore()
    app = createApp({
      version: "mentor-test",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      db: testDb.db,
      mailer,
      mentorDocumentStore: documents,
      authSecret: AUTH_SECRET,
      apiUrl: "http://127.0.0.1:3001",
      webUrl: "http://127.0.0.1:5173",
      flutterwave: createFakeFlutterwaveClient(),
      now: () => clock,
      rateLimit: {
        ipMax: 100_000,
        ipWindowMs: 60_000,
        userMax: 100_000,
        userWindowMs: 60_000,
      },
    })
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  async function createUser(
    label: string,
    options: { readonly teen?: boolean; readonly admin?: boolean } = {},
  ) {
    const email = `${label}-${crypto.randomUUID()}@example.com`
    const password = "Password123!"
    const guardianEmail = `guardian-${crypto.randomUUID()}@example.com`
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        display_name: `Mentor ${label}`,
        dob: options.teen ? "2010-06-10" : "1994-05-10",
        ...(options.teen ? { guardian_email: guardianEmail } : {}),
        terms_version: "2026-01",
        privacy_version: "2026-01",
        tz: "Africa/Lagos",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const verifyMail = mailer.sent.find((item) => item.to === email)
    expect(verifyMail).toBeDefined()
    const verifyUrl = new URL(extractUrl(verifyMail!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i))
    await app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    if (options.admin) {
      await testDb.db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, user.id))
    }
    const login = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    })
    expect(login.status).toBe(200)
    mailer.clear()
    return { userId: user.id, email, password, cookie: extractCookie(login) }
  }

  async function apply(cookie: string) {
    const response = await app.request("/mentor/application", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(applicationBody()),
    })
    expect(response.status).toBe(201)
    return (await response.json()) as {
      application: { id: string; status: string }
      test: { can_start: boolean }
    }
  }

  async function startTest(cookie: string) {
    return app.request("/mentor/test/start", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    })
  }

  async function submitTest(cookie: string, rate: number) {
    return app.request("/mentor/test/submit", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ answers: answersAtRate(rate) }),
    })
  }

  it("under-18 users cannot open or submit the mentor application", async () => {
    const teen = await createUser("teen", { teen: true })

    const open = await app.request("/mentor/application", { headers: { cookie: teen.cookie } })
    expect(open.status).toBe(403)
    expect(((await open.json()) as { error: { code: string } }).error.code).toBe("MENTOR_ADULTS_ONLY")

    const submit = await app.request("/mentor/application", {
      method: "POST",
      headers: { cookie: teen.cookie, "content-type": "application/json" },
      body: JSON.stringify(applicationBody()),
    })
    expect(submit.status).toBe(403)
    expect(((await submit.json()) as { error: { code: string } }).error.code).toBe("MENTOR_ADULTS_ONLY")
  })

  it("85 percent passes, 70 percent fails with a 14 day retake gate", async () => {
    clock = NOW
    const passing = await createUser("passing")
    await apply(passing.cookie)

    const start = await startTest(passing.cookie)
    expect(start.status).toBe(200)
    const startBody = (await start.json()) as {
      attempt: number
      prompts: readonly { id: string; prompt: string; context_note: string }[]
    }
    expect(startBody.prompts).toHaveLength(20)
    expect(new Set(startBody.prompts.map((prompt) => prompt.id)).size).toBe(20)
    expect(startBody.prompts.every((prompt) => humanById.has(prompt.id))).toBe(true)

    const submitted = await submitTest(passing.cookie, 0.85)
    expect(submitted.status).toBe(200)
    const submittedBody = (await submitted.json()) as {
      exact_match_rate: number
      passed: boolean
      status: string
      retake_available_at: string | null
    }
    expect(submittedBody.exact_match_rate).toBeCloseTo(0.85)
    expect(submittedBody.passed).toBe(true)
    expect(submittedBody.status).toBe("test_passed")
    expect(submittedBody.retake_available_at).toBeNull()
    expect(mailer.sent.some((item) => item.to === passing.email && /test/i.test(item.subject))).toBe(true)

    const again = await startTest(passing.cookie)
    expect(again.status).toBe(409)
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe("TEST_ALREADY_PASSED")

    const failing = await createUser("failing")
    await apply(failing.cookie)
    expect((await startTest(failing.cookie)).status).toBe(200)
    const failed = await submitTest(failing.cookie, 0.7)
    expect(failed.status).toBe(200)
    const failedBody = (await failed.json()) as {
      exact_match_rate: number
      passed: boolean
      status: string
      retake_available_at: string
    }
    expect(failedBody.exact_match_rate).toBeCloseTo(0.7)
    expect(failedBody.passed).toBe(false)
    expect(failedBody.status).toBe("test_failed")
    expect(new Date(failedBody.retake_available_at).getTime()).toBe(clock + 14 * DAY_MS)

    const early = await startTest(failing.cookie)
    expect(early.status).toBe(403)
    const earlyBody = (await early.json()) as { error: { code: string; retake_available_at?: string } }
    expect(earlyBody.error.code).toBe("RETAKE_NOT_AVAILABLE")
    expect(earlyBody.error.retake_available_at).toBe(failedBody.retake_available_at)

    clock += 14 * DAY_MS + 1000
    const retake = await startTest(failing.cookie)
    expect(retake.status).toBe(200)
    expect(((await retake.json()) as { attempt: number }).attempt).toBe(2)
  })

  it("never includes human scores in applicant responses", async () => {
    clock = NOW
    const applicant = await createUser("no-leak")
    const application = await apply(applicant.cookie)
    assertNoHumanGradeData(application)

    const start = await startTest(applicant.cookie)
    expect(start.status).toBe(200)
    const startBody = await start.json()
    assertNoHumanGradeData(startBody)
    expect(JSON.stringify(startBody)).not.toMatch(/"scores"|"reason"|"total"|"worked_example"|"mentor_test"/i)

    const submitted = await submitTest(applicant.cookie, 1)
    expect(submitted.status).toBe(200)
    const submitBody = await submitted.json()
    assertNoHumanGradeData(submitBody)

    const status = await app.request("/mentor/application", { headers: { cookie: applicant.cookie } })
    const statusBody = await status.json()
    assertNoHumanGradeData(statusBody)
  })

  it("accepts a multipart application with the ID document", async () => {
    clock = NOW
    const applicant = await createUser("multipart")
    const form = new FormData()
    form.set("legal_name", "Multipart Mentor")
    form.set("country", "NG")
    form.set("timezone", "Africa/Lagos")
    form.set("languages", JSON.stringify(["english"]))
    form.set("stacks", JSON.stringify(["typescript", "react"]))
    form.set("years_experience", "5")
    form.set("profile_url", "https://github.com/multipart-mentor")
    form.set("bio", "I mentor junior developers every week and review their code and prompts with care.")
    form.set("weekly_availability", "10 hours per week")
    form.set("wants_teens", "true")
    form.set("mentor_terms_accepted", "true")
    form.set("id_document", new Blob([Buffer.from("multipart id document")], { type: "application/pdf" }), "id.pdf")

    const response = await app.request("/mentor/application", {
      method: "POST",
      headers: { cookie: applicant.cookie },
      body: form,
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as { application: { status: string; wants_teens: boolean } }
    expect(body.application.status).toBe("applied")
    expect(body.application.wants_teens).toBe(true)
  })

  it("returns the ID document URL only to admins", async () => {
    clock = NOW
    const applicant = await createUser("document")
    const admin = await createUser("admin", { admin: true })
    const before = documents.documents.size
    const created = await apply(applicant.cookie)
    expect(documents.documents.size).toBe(before + 1)

    const own = await app.request("/mentor/application", { headers: { cookie: applicant.cookie } })
    expect(own.status).toBe(200)
    const ownBody = (await own.json()) as Record<string, unknown>
    expect(ownBody.id_document_url).toBeUndefined()
    expect(JSON.stringify(ownBody)).not.toContain("mentor-documents")
    expect(JSON.stringify(ownBody)).not.toContain("id_document_key")

    const forbidden = await app.request(`/admin/mentor-applications/${created.application.id}`, {
      headers: { cookie: applicant.cookie },
    })
    expect(forbidden.status).toBe(403)

    const adminView = await app.request(`/admin/mentor-applications/${created.application.id}`, {
      headers: { cookie: admin.cookie },
    })
    expect(adminView.status).toBe(200)
    const adminBody = (await adminView.json()) as {
      id_document_url: string
      application: { id: string; status: string }
    }
    expect(adminBody.id_document_url).toContain(`/admin/mentor-applications/${created.application.id}/id-document`)

    const document = await app.request(adminBody.id_document_url, { headers: { cookie: admin.cookie } })
    expect(document.status).toBe(200)
    expect(Buffer.from(await document.arrayBuffer()).toString("utf8")).toBe("private mentor id document")

    const applicantDocument = await app.request(adminBody.id_document_url, { headers: { cookie: applicant.cookie } })
    expect(applicantDocument.status).toBe(403)

    const statusChange = await app.request(`/admin/mentor-applications/${created.application.id}/status`, {
      method: "PATCH",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "interview_scheduled" }),
    })
    expect(statusChange.status).toBe(200)
    expect(mailer.sent.some((item) => item.to === applicant.email && /mentor/i.test(item.subject))).toBe(true)

    const after = await app.request("/mentor/application", { headers: { cookie: applicant.cookie } })
    expect(((await after.json()) as { application: { status: string } }).application.status).toBe("interview_scheduled")
  })
})
