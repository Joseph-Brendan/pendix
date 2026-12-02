import { expect, test, type Page } from "@playwright/test"

const API_URL = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 4301}`
const PASSWORD = "Password123!"

interface CapturedEmail {
  readonly to: string
  readonly subject: string
  readonly text: string
}

interface ScenarioUser {
  readonly id: string
  readonly email: string
  readonly display_name: string
  readonly token: string
}

interface TeenScenario {
  readonly teen: ScenarioUser & {
    readonly dob: string
    readonly country: string
    readonly tz: string
    readonly image: string | null
  }
  readonly guardian: ScenarioUser
  readonly mentor: ScenarioUser
  readonly second_mentor: ScenarioUser | null
  readonly match_id: string | null
  readonly thread_id: string | null
  readonly review_id: string | null
  readonly feedback_file_id: string | null
  readonly availability_id: string | null
  readonly call_id: string | null
  readonly skill_record: { readonly id: string; readonly slug: string } | null
  readonly session_ids: readonly string[]
}

interface SeedInput {
  readonly label: string
  readonly teen?: {
    readonly display_name?: string
    readonly email?: string
    readonly dob?: string
    readonly country?: string
    readonly tz?: string
    readonly image?: string | null
  }
  readonly guardian?: { readonly display_name?: string; readonly email?: string }
  readonly mentor?: {
    readonly display_name?: string
    readonly email?: string
    readonly teen_badge?: boolean
    readonly rating?: number
    readonly tz?: string
  }
  readonly second_mentor?: {
    readonly display_name?: string
    readonly email?: string
    readonly teen_badge?: boolean
    readonly rating?: number
    readonly tz?: string
  }
  readonly with_match?: boolean
  readonly with_thread?: boolean
  readonly messages?: readonly { readonly sender: "teen" | "mentor"; readonly body: string }[]
  readonly with_review?: boolean
  readonly with_feedback?: boolean
  readonly with_availability?: boolean
  readonly with_call?: boolean
  readonly with_skill_record?: boolean
  readonly with_sessions?: number
}

async function fetchEmails(to: string): Promise<CapturedEmail[]> {
  const response = await fetch(`${API_URL}/__test/emails?to=${encodeURIComponent(to)}`)
  expect(response.ok).toBe(true)
  const data = (await response.json()) as { emails: CapturedEmail[] }
  return data.emails
}

function extractUrl(text: string, pattern: RegExp): string {
  const match = pattern.exec(text)
  if (!match) throw new Error(`Could not find ${pattern} in email:\n${text}`)
  return match[0]
}

function extractCookie(response: Response): string {
  const header = response.headers.get("set-cookie") ?? ""
  return header
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ")
}

async function signup(input: {
  readonly email: string
  readonly password: string
  readonly display_name: string
  readonly dob: string
  readonly guardian_email?: string
  readonly country?: string
  readonly tz?: string
}) {
  return fetch(`${API_URL}/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...input,
      terms_version: "2026-01",
      privacy_version: "2026-01",
    }),
  })
}

async function verifyEmail(email: string): Promise<void> {
  const emails = await fetchEmails(email)
  expect(emails.length).toBeGreaterThanOrEqual(1)
  const verifyUrl = extractUrl(emails[0]!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i)
  const response = await fetch(verifyUrl)
  expect(response.ok).toBe(true)
}

async function signInCookie(email: string, password: string): Promise<string> {
  const response = await fetch(`${API_URL}/auth/signin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  expect(response.status).toBe(200)
  return extractCookie(response)
}

async function signInPage(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/signin")
  await page.getByLabel("Email").fill(email)
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: /^sign in$/i }).click()
  await page.waitForURL("**/")
}

function approvalPathFor(emails: readonly CapturedEmail[]): string {
  for (const email of emails) {
    const match = /https?:\/\/[^\s"'<>]+\/guardian\/approval\/[^\s"'<>]+/i.exec(email.text)
    if (match) return new URL(match[0]).pathname
  }
  throw new Error(`No guardian approval email found in ${emails.length} messages`)
}

async function decideApproval(path: string, decision: "approve" | "decline", cookie?: string) {
  return fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(
      decision === "approve"
        ? { decision: "approve", consent_version: "2026-01" }
        : { decision: "decline" },
    ),
  })
}

async function setClockOffset(offsetMs: number): Promise<void> {
  const response = await fetch(`${API_URL}/__test/clock`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ offset_ms: offsetMs }),
  })
  expect(response.ok).toBe(true)
}

async function seedScenario(input: SeedInput): Promise<TeenScenario> {
  const response = await fetch(`${API_URL}/__test/seed-teen-safety`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  })
  const text = await response.text()
  expect(response.status, text).toBe(201)
  return JSON.parse(text) as TeenScenario
}

async function api(
  path: string,
  options: {
    readonly method?: string
    readonly token?: string
    readonly cookie?: string
    readonly body?: unknown
  } = {},
) {
  const headers = new Headers()
  if (options.token) headers.set("authorization", `Bearer ${options.token}`)
  if (options.cookie) headers.set("cookie", options.cookie)
  if (options.body !== undefined) headers.set("content-type", "application/json")
  return fetch(`${API_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  })
}

async function apiJson<T>(path: string, options: Parameters<typeof api>[1] = {}): Promise<T> {
  const response = await api(path, options)
  const text = await response.text()
  expect(response.ok, `${path} returned ${response.status}: ${text}`).toBe(true)
  return JSON.parse(text) as T
}

async function userExists(email: string): Promise<boolean> {
  const response = await fetch(`${API_URL}/__test/user-exists?email=${encodeURIComponent(email)}`)
  expect(response.ok).toBe(true)
  return ((await response.json()) as { exists: boolean }).exists
}

test.afterEach(async () => {
  await setClockOffset(0)
})

test.describe("S6 teen safeguards", () => {
  test("S6.1 guardian approval gates the account, expires after seven days, and decline deletes the teen", async () => {
    const stamp = Date.now()
    const teenEmail = `s6-teen-${stamp}@example.com`
    const guardianEmail = `s6-guardian-${stamp}@example.com`

    const sameEmail = await signup({
      email: teenEmail,
      password: PASSWORD,
      display_name: "Tomi Teen",
      dob: "2010-06-15",
      guardian_email: teenEmail,
    })
    expect(sameEmail.status).toBe(400)
    expect(((await sameEmail.json()) as { error: { code: string } }).error.code).toBe(
      "INVALID_GUARDIAN_EMAIL",
    )

    const created = await signup({
      email: teenEmail,
      password: PASSWORD,
      display_name: "Tomi Teen",
      dob: "2010-06-15",
      guardian_email: guardianEmail,
    })
    expect(created.status).toBe(201)
    const { user } = (await created.json()) as { user: { id: string; status: string } }
    expect(user.status).toBe("pending_guardian")

    await verifyEmail(teenEmail)
    const teenCookie = await signInCookie(teenEmail, PASSWORD)
    const blocked = await api("/sessions", { cookie: teenCookie })
    expect(blocked.status).toBe(403)
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe("GUARDIAN_PENDING")

    const approvalPath = approvalPathFor(await fetchEmails(guardianEmail))
    const info = await fetch(`${API_URL}${approvalPath}`)
    expect(info.status).toBe(200)
    expect(((await info.json()) as { teen_display_name: string }).teen_display_name).toBe("Tomi Teen")

    await setClockOffset(8 * 24 * 60 * 60 * 1000)
    try {
      const expired = await fetch(`${API_URL}${approvalPath}`)
      expect(expired.status).toBe(410)
      expect(((await expired.json()) as { error: { code: string } }).error.code).toBe(
        "APPROVAL_LINK_EXPIRED",
      )
    } finally {
      await setClockOffset(0)
    }

    const approved = await decideApproval(approvalPath, "approve")
    expect(approved.status).toBe(200)
    const active = await api("/sessions", { cookie: teenCookie })
    expect(active.status).toBe(200)

    const secondTeenEmail = `s6-decline-teen-${stamp}@example.com`
    const secondGuardianEmail = `s6-decline-guardian-${stamp}@example.com`
    const second = await signup({
      email: secondTeenEmail,
      password: PASSWORD,
      display_name: "Zara Teen",
      dob: "2010-08-12",
      guardian_email: secondGuardianEmail,
    })
    expect(second.status).toBe(201)
    const secondApprovalPath = approvalPathFor(await fetchEmails(secondGuardianEmail))
    const declined = await decideApproval(secondApprovalPath, "decline")
    expect(declined.status).toBe(200)
    expect(await userExists(secondTeenEmail)).toBe(false)
  })

  test("S6.2 a guardian pays and the teen sees no purchase buttons", async ({ page }) => {
    const stamp = Date.now()
    const guardianEmail = `s6-pay-guardian-${stamp}@example.com`
    const teenEmail = `s6-pay-teen-${stamp}@example.com`

    const guardianSignup = await signup({
      email: guardianEmail,
      password: PASSWORD,
      display_name: "Grace Guardian",
      dob: "1988-02-20",
    })
    expect(guardianSignup.status).toBe(201)
    await verifyEmail(guardianEmail)
    const guardianCookie = await signInCookie(guardianEmail, PASSWORD)

    const teenSignup = await signup({
      email: teenEmail,
      password: PASSWORD,
      display_name: "Paying Teen",
      dob: "2010-04-09",
      guardian_email: guardianEmail,
    })
    expect(teenSignup.status).toBe(201)
    const teen = (await teenSignup.json()) as { user: { id: string } }
    await verifyEmail(teenEmail)
    const teenCookie = await signInCookie(teenEmail, PASSWORD)

    const approvalPath = approvalPathFor(await fetchEmails(guardianEmail))
    const approved = await decideApproval(approvalPath, "approve", guardianCookie)
    expect(approved.status).toBe(200)

    const teenCheckout = await api("/billing/credits/checkout", {
      method: "POST",
      cookie: teenCookie,
      body: { pack: "3" },
    })
    expect(teenCheckout.status).toBe(403)
    expect(((await teenCheckout.json()) as { error: { code: string } }).error.code).toBe(
      "TEEN_GUARDIAN_REQUIRED",
    )

    const guardianCheckout = await apiJson<{ link: string }>("/billing/credits/checkout", {
      method: "POST",
      cookie: guardianCookie,
      body: { pack: "3", teen_user_id: teen.user.id },
    })
    expect(guardianCheckout.link).toContain("/__test/fake-checkout")
    const settled = await fetch(guardianCheckout.link)
    expect(settled.ok).toBe(true)

    const teenMe = await apiJson<{ credits: number }>("/me", { cookie: teenCookie })
    expect(teenMe.credits).toBe(3)

    await signInPage(page, teenEmail, PASSWORD)
    await page.goto("/billing")
    await expect(page.getByText(/your guardian manages payments/i)).toBeVisible()
    await expect(page.getByRole("button", { name: /buy|subscribe|upgrade|purchase|checkout/i })).toHaveCount(0)
  })

  test("S6.3 a mentor sees only the teen display name, even across every mentor endpoint", async () => {
    const stamp = Date.now()
    const teenEmail = `amina.okafor.${stamp}@example.com`
    const teenImage = `https://cdn.example.com/greenfield-school/amina-okafor-${stamp}.jpg`
    const scenario = await seedScenario({
      label: `s6-mentor-view-${stamp}`,
      teen: {
        display_name: "Tomi T.",
        email: teenEmail,
        dob: "2010-03-14",
        country: "Ibadan",
        tz: "Africa/Lagos",
        image: teenImage,
      },
      with_match: true,
      with_thread: true,
      messages: [
        { sender: "teen", body: "Please review my loop code." },
        { sender: "mentor", body: "Start with the test command." },
      ],
      with_review: true,
      with_feedback: true,
      with_availability: true,
      with_call: true,
    })

    const mentorPaths = [
      "/me",
      "/me/profile",
      "/me/dashboard",
      "/me/credits",
      "/billing/summary",
      "/devices",
      "/me/messages/threads",
      `/me/messages/threads/${scenario.thread_id}`,
      "/me/mentor/availability",
      "/me/calls",
      "/me/mentor/reviews",
      `/me/mentor/reviews/${scenario.review_id}`,
      `/me/mentor/reviews/${scenario.review_id}/feedback`,
      "/me/mentor/spot-checks",
      "/me/mentor/earnings",
      "/me/mentor/earnings.csv",
      "/me/mentor/payout/banks",
      "/me/mentor/payout-details",
    ]

    const bodies: string[] = []
    for (const path of mentorPaths) {
      const response = await api(path, { token: scenario.mentor.token })
      const body = await response.text()
      if (response.ok) bodies.push(body)
    }
    expect(bodies.length).toBeGreaterThanOrEqual(8)

    const combined = bodies.join("\n").toLowerCase()
    for (const forbidden of [
      "amina",
      "okafor",
      teenEmail.toLowerCase(),
      "2010-03-14",
      "ibadan",
      "greenfield",
      teenImage.toLowerCase(),
    ]) {
      expect(combined, `mentor response leaked ${forbidden}`).not.toContain(forbidden)
    }

    const dashboard = await apiJson<{
      mentees: readonly { readonly learner_user_id: string; readonly display_name: string }[]
    }>("/me/dashboard", { token: scenario.mentor.token })
    const mentee = dashboard.mentees.find((item) => item.learner_user_id === scenario.teen.id)
    expect(mentee?.display_name).toBe("Tomi T.")
    expect(JSON.stringify(mentee)).not.toContain("Ibadan")
    expect(JSON.stringify(mentee)).not.toContain("2010-03-14")
  })

  test("S6.4 teen contact details are blocked, stored nowhere, and flagged to admin", async () => {
    const scenario = await seedScenario({
      label: "s6-message-filter",
      with_match: true,
      with_thread: true,
      messages: [],
    })
    const threadPath = `/me/messages/threads/${scenario.thread_id}`
    const blockedBodies = [
      "call me on 0803 123 4567",
      "my email is a@b.com",
      "add me @tolu_codes",
      "whatsapp zero eight zero three",
      "whatsapp me",
      "zero eight zero three",
      "see https://example.com/help",
      "visit example.com/help",
    ]

    for (const body of blockedBodies) {
      const response = await api(threadPath, {
        method: "POST",
        token: scenario.teen.token,
        body: { body },
      })
      expect(response.status, body).toBe(400)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("MESSAGE_BLOCKED")
    }

    const attachment = await api(threadPath, {
      method: "POST",
      token: scenario.teen.token,
      body: { body: "See the attached file", attachments: [{ name: "notes.pdf" }] },
    })
    expect(attachment.status).toBe(400)

    const normal = await api(threadPath, {
      method: "POST",
      token: scenario.teen.token,
      body: { body: "Can we review my loop code and run the test command?" },
    })
    expect(normal.status).toBe(201)

    const thread = await apiJson<{ messages: readonly { readonly body: string }[] }>(threadPath, {
      token: scenario.teen.token,
    })
    expect(thread.messages.map((message) => message.body)).toEqual([
      "Can we review my loop code and run the test command?",
    ])

    const flags = await apiJson<{
      flags: readonly { readonly thread_id: string; readonly kind: string; readonly priority: string }[]
    }>(`/__test/message-flags?thread_id=${scenario.thread_id}`)
    expect(flags.flags).toHaveLength(blockedBodies.length)
    expect(flags.flags.every((flag) => flag.kind === "blocked_message" && flag.priority === "high")).toBe(true)

    const adminFlags = await apiJson<{
      flags: readonly { readonly details: { readonly thread_id?: string } }[]
    }>("/__test/admin-flags?type=message_blocked")
    expect(adminFlags.flags.filter((flag) => flag.details.thread_id === scenario.thread_id)).toHaveLength(
      blockedBodies.length,
    )
  })

  test("S6.5 every teen thread is stored, and a guardian can read but cannot post", async () => {
    const scenario = await seedScenario({
      label: "s6-guardian-read",
      with_match: true,
      with_thread: true,
      messages: [
        { sender: "teen", body: "Can we review my loops?" },
        { sender: "mentor", body: "Yes. Start with the test command." },
      ],
    })

    const threads = await apiJson<{ threads: readonly { readonly id: string }[] }>(
      `/guardian/teens/${scenario.teen.id}/threads`,
      { token: scenario.guardian.token },
    )
    expect(threads.threads.map((thread) => thread.id)).toContain(scenario.thread_id)

    const read = await apiJson<{ messages: readonly { readonly body: string }[] }>(
      `/guardian/teens/${scenario.teen.id}/threads/${scenario.thread_id}/messages`,
      { token: scenario.guardian.token },
    )
    expect(read.messages.map((message) => message.body)).toEqual([
      "Can we review my loops?",
      "Yes. Start with the test command.",
    ])

    const post = await api(`/guardian/teens/${scenario.teen.id}/threads/${scenario.thread_id}/messages`, {
      method: "POST",
      token: scenario.guardian.token,
      body: { body: "I am joining this conversation." },
    })
    expect(post.status).toBe(403)
    expect(((await post.json()) as { error: { code: string } }).error.code).toBe("GUARDIAN_READ_ONLY")

    const after = await apiJson<{ messages: readonly unknown[] }>(
      `/guardian/teens/${scenario.teen.id}/threads/${scenario.thread_id}/messages`,
      { token: scenario.guardian.token },
    )
    expect(after.messages).toHaveLength(2)
  })

  test("S6.6 teens cannot book live calls, guardians can attend a call, and recorded feedback is available", async () => {
    const scenario = await seedScenario({
      label: "s6-calls-feedback",
      with_match: true,
      with_thread: true,
      messages: [],
      with_review: true,
      with_feedback: true,
      with_availability: true,
    })

    const teenCalls = await apiJson<{ can_book: boolean }>("/me/calls", { token: scenario.teen.token })
    expect(teenCalls.can_book).toBe(false)

    const teenBook = await api("/me/calls", {
      method: "POST",
      token: scenario.teen.token,
      body: { availability_id: scenario.availability_id },
    })
    expect(teenBook.status).toBe(403)
    expect(((await teenBook.json()) as { error: { code: string } }).error.code).toBe(
      "TEEN_CALL_NOT_ALLOWED",
    )

    const requested = await apiJson<{ call: { readonly guardian_attending: boolean; readonly id: string } }>(
      `/guardian/teens/${scenario.teen.id}/calls`,
      {
        method: "POST",
        token: scenario.guardian.token,
        body: { availability_id: scenario.availability_id },
      },
    )
    expect(requested.call.guardian_attending).toBe(true)

    const guardianCalls = await apiJson<{ calls: readonly { readonly id: string }[] }>(
      `/guardian/teens/${scenario.teen.id}/calls`,
      { token: scenario.guardian.token },
    )
    expect(guardianCalls.calls.map((call) => call.id)).toContain(requested.call.id)

    const learnerReviews = await apiJson<{
      reviews: readonly { readonly feedback_files: readonly { readonly playback_url: string }[] }[]
    }>("/me/learner/reviews", { token: scenario.teen.token })
    expect(learnerReviews.reviews[0]?.feedback_files).toHaveLength(1)
    expect(learnerReviews.reviews[0]?.feedback_files[0]?.playback_url).toContain("/feedback/files/")

    const guardianReviews = await apiJson<{
      reviews: readonly { readonly feedback_files: readonly unknown[] }[]
    }>(`/guardian/teens/${scenario.teen.id}/reviews`, { token: scenario.guardian.token })
    expect(guardianReviews.reviews[0]?.feedback_files).toHaveLength(1)
  })

  test("S6.7 a teen is matched only to a mentor with the teen badge", async () => {
    const scenario = await seedScenario({
      label: "s6-teen-badge",
      with_match: false,
      with_thread: false,
      teen: { tz: "Pacific/Kiritimati" },
      mentor: {
        display_name: "Badge Mentor",
        teen_badge: true,
        rating: 4.1,
        tz: "Pacific/Kiritimati",
      },
      second_mentor: {
        display_name: "No Badge Mentor",
        teen_badge: false,
        rating: 5,
        tz: "Pacific/Kiritimati",
      },
    })

    const matched = await apiJson<{ mentorUserId: string | null; queued: boolean }>("/__test/match-teen", {
      method: "POST",
      body: { teen_id: scenario.teen.id },
    })
    expect(matched.queued).toBe(false)
    expect(matched.mentorUserId).toBe(scenario.mentor.id)
    expect(matched.mentorUserId).not.toBe(scenario.second_mentor?.id)
  })

  test("S6.8 a public teen skill record stays hidden until guardian approval and shows display name only", async () => {
    const stamp = Date.now()
    const teenEmail = `s6-skill-teen-${stamp}@example.com`
    const scenario = await seedScenario({
      label: `s6-skill-${stamp}`,
      teen: {
        display_name: "Tomi T.",
        email: teenEmail,
        dob: "2010-03-14",
        country: "Ibadan",
        tz: "Africa/Lagos",
        image: "https://cdn.example.com/greenfield-school/photo.jpg",
      },
      with_match: false,
      with_thread: false,
      with_skill_record: true,
      with_sessions: 1,
    })

    const publicPath = `/public/skill/${scenario.skill_record!.slug}`
    const hidden = await fetch(`${API_URL}${publicPath}`)
    expect(hidden.status).toBe(404)

    const approved = await api(`/guardian/teens/${scenario.teen.id}/skill-record/approve`, {
      method: "POST",
      token: scenario.guardian.token,
    })
    expect(approved.status).toBe(200)

    const visible = await fetch(`${API_URL}${publicPath}`)
    expect(visible.status).toBe(200)
    const html = await visible.text()
    expect(html).toContain("Tomi T.")
    expect(html.toLowerCase()).not.toContain(teenEmail.toLowerCase())
    expect(html).not.toContain("2010-03-14")
    expect(html).not.toContain("Ibadan")
    expect(html).not.toContain("Greenfield")
  })

  test("S6.9 marketing email to a teen is dropped and logged, while adult marketing is delivered", async () => {
    const scenario = await seedScenario({
      label: "s6-marketing",
      with_match: false,
      with_thread: false,
    })
    await fetch(`${API_URL}/__test/emails/clear`, { method: "POST" })

    const teenSend = await apiJson<{ sent: boolean }>("/__test/send-marketing", {
      method: "POST",
      body: { to: scenario.teen.email, subject: "Teen coding offer" },
    })
    expect(teenSend.sent).toBe(false)
    expect(await fetchEmails(scenario.teen.email)).toHaveLength(0)

    const adultSend = await apiJson<{ sent: boolean }>("/__test/send-marketing", {
      method: "POST",
      body: { to: scenario.guardian.email, subject: "Guardian coding offer" },
    })
    expect(adultSend.sent).toBe(true)
    expect(await fetchEmails(scenario.guardian.email)).toHaveLength(1)

    const flags = await apiJson<{
      flags: readonly { readonly target_id: string; readonly type: string }[]
    }>("/__test/admin-flags?type=marketing_email_blocked")
    expect(flags.flags.some((flag) => flag.target_id === scenario.teen.id)).toBe(true)
  })

  test("S6.10 a guardian can pause and resume, close an account, and withdraw consent", async () => {
    const scenario = await seedScenario({
      label: "s6-pause-close",
      with_match: true,
      with_thread: true,
      messages: [],
    })
    const threadPath = `/me/messages/threads/${scenario.thread_id}`

    expect((await api(`/guardian/teens/${scenario.teen.id}/pause`, {
      method: "POST",
      token: scenario.guardian.token,
    })).status).toBe(200)

    const paused = await api(threadPath, {
      method: "POST",
      token: scenario.teen.token,
      body: { body: "Are we still meeting?" },
    })
    expect(paused.status).toBe(403)
    expect(((await paused.json()) as { error: { code: string } }).error.code).toBe("MENTORING_PAUSED")

    expect((await api(`/guardian/teens/${scenario.teen.id}/resume`, {
      method: "POST",
      token: scenario.guardian.token,
    })).status).toBe(200)

    const resumed = await api(threadPath, {
      method: "POST",
      token: scenario.teen.token,
      body: { body: "Are we still meeting?" },
    })
    expect(resumed.status).toBe(201)

    const closed = await api(`/guardian/teens/${scenario.teen.id}/close`, {
      method: "POST",
      token: scenario.guardian.token,
      body: { confirm: true },
    })
    expect(closed.status).toBe(200)
    expect(await userExists(scenario.teen.email)).toBe(false)

    const consentScenario = await seedScenario({
      label: "s6-consent-close",
      with_match: false,
      with_thread: false,
    })
    const withdrawn = await api(`/guardian/teens/${consentScenario.teen.id}/withdraw-consent`, {
      method: "POST",
      token: consentScenario.guardian.token,
      body: { confirm: true },
    })
    expect(withdrawn.status).toBe(200)
    expect(await userExists(consentScenario.teen.email)).toBe(false)
  })

  test("S6.11 teen data is excluded from grader training exports", async () => {
    const stamp = Date.now()
    const teenEmail = `s6-export-teen-${stamp}@example.com`
    const seeded = await apiJson<{
      adult_session_id: string
      teen_session_id: string
      rows: readonly { readonly session_id: string }[]
      jsonl: string
    }>("/__test/seed-training-export", {
      method: "POST",
      body: { teen_email: teenEmail, teen_display_name: "Tomi Export" },
    })

    expect(seeded.rows).toHaveLength(1)
    expect(seeded.rows[0]?.session_id).toBe(seeded.adult_session_id)
    expect(seeded.jsonl).not.toContain(seeded.teen_session_id)
    expect(seeded.jsonl).not.toContain(teenEmail)
    expect(seeded.jsonl).not.toContain("Tomi Export")
    expect(seeded.jsonl).not.toContain("teen secret export prompt")
  })
})
