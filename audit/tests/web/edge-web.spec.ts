import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

const API_URL = "http://127.0.0.1:4401"

interface CapturedEmail {
  readonly to: string
  readonly text: string
}

async function fetchEmails(to: string): Promise<CapturedEmail[]> {
  const response = await fetch(`${API_URL}/__test/emails?to=${encodeURIComponent(to)}`)
  expect(response.ok).toBe(true)
  const body = (await response.json()) as { emails: CapturedEmail[] }
  return body.emails
}

function extractUrl(text: string, pattern: RegExp): string {
  const match = pattern.exec(text)
  if (!match) throw new Error(`URL not found in email: ${text}`)
  return match[0]
}

async function createAndSignInAdult(page: Page, prefix: string): Promise<{ userId: string; email: string }> {
  const email = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10_000)}@example.com`
  const password = "Password123!"
  const signup = await fetch(`${API_URL}/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      display_name: `${prefix} Learner`,
      dob: "1995-04-12",
      terms_version: "2026-01",
      privacy_version: "2026-01",
      tz: "UTC",
    }),
  })
  expect(signup.status).toBe(201)
  const { user } = (await signup.json()) as { user: { id: string } }
  const emails = await fetchEmails(email)
  const verifyUrl = extractUrl(emails[0]!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i)
  await fetch(verifyUrl)

  await page.goto("/signin")
  await page.getByLabel("Email").fill(email)
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: /^sign in$/i }).click()
  await page.waitForURL("**/")
  return { userId: user.id, email }
}

async function assertNoSeriousAxeViolations(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze()
  const serious = results.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical")
  expect(
    serious,
    `${label}: ${serious.map((violation) => `${violation.id} ${violation.help}`).join("; ")}`,
  ).toEqual([])
}

test.describe("C14 web edge cases", () => {
  test("C14: auth forms handle empty, whitespace and 10,000-character values", async ({ page }) => {
    await page.goto("/signup")
    await page.getByRole("button", { name: /create account/i }).click()
    await expect(page.getByRole("alert")).toContainText(/display name/i)

    await page.getByLabel("Display name").fill("   ")
    await page.getByRole("button", { name: /create account/i }).click()
    await expect(page.getByRole("alert")).toContainText(/display name/i)

    await page.getByLabel("Display name").fill("a".repeat(10_000))
    await page.getByLabel("Email").fill(`long-${Date.now()}@example.com`)
    await page.getByLabel("Password").fill("Password123!")
    await page.getByLabel("Date of birth").fill("1995-01-01")
    await page.getByLabel(/i agree to the terms/i).check()
    await page.getByRole("button", { name: /create account/i }).click()
    await expect(page.getByRole("alert")).toBeVisible()

    await page.goto("/signin")
    await page.getByLabel("Email").fill(" ".repeat(100))
    await page.getByLabel("Password").fill(" ".repeat(10_000))
    await page.getByRole("button", { name: /^sign in$/i }).click()
    // The browser's own type=email validation blocks this submit before React sees it.
    const emailInvalid = await page.getByLabel("Email").evaluate((element) => !(element as HTMLInputElement).checkValidity())
    expect(emailInvalid || (await page.getByRole("alert").isVisible())).toBe(true)
    expect(new URL(page.url()).pathname).toBe("/signin")
  })

  test("C14: every learner page passes an axe scan at 375px", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    const { userId } = await createAndSignInAdult(page, "axe")
    const seed = await fetch(`${API_URL}/__test/seed-sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ user_id: userId, count: 1 }),
    })
    expect(seed.status).toBe(201)
    const seeded = (await seed.json()) as { session_ids: string[] }
    const assessment = await fetch(`${API_URL}/__test/seed-assessment`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ user_id: userId, subscriber: true }),
    })
    expect(assessment.status).toBe(201)
    const seededAssessment = (await assessment.json()) as { assessment_id: string }

    const pages: Array<{ path: string; label: string }> = [
      { path: "/", label: "home" },
      { path: "/sessions", label: "sessions" },
      { path: `/sessions/${seeded.session_ids[0]}`, label: "session detail" },
      { path: "/assessments", label: "assessments" },
      { path: `/assessments/${seededAssessment.assessment_id}`, label: "assessment detail" },
      { path: "/billing", label: "billing" },
      { path: "/settings", label: "settings" },
    ]

    for (const item of pages) {
      await page.goto(item.path)
      await page.waitForLoadState("networkidle")
      await assertNoSeriousAxeViolations(page, item.label)
    }
  })

  test("AUDIT-36: the design system table is keyboard accessible at 375px", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    const { userId } = await createAndSignInAdult(page, "design")
    void userId
    await page.goto("/design")
    await page.waitForLoadState("networkidle")
    await assertNoSeriousAxeViolations(page, "design")
  })

  test("C14: a teen visiting every billing URL directly sees no purchase buttons", async ({ page }) => {
    const teenEmail = `teen-web-${Date.now()}@example.com`
    const guardianEmail = `guardian-web-${Date.now()}@example.com`
    const signup = await fetch(`${API_URL}/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: teenEmail,
        password: "Password123!",
        display_name: "Tolu Web",
        dob: "2010-06-15",
        guardian_email: guardianEmail,
        terms_version: "2026-01",
        privacy_version: "2026-01",
      }),
    })
    expect(signup.status).toBe(201)
    const emails = await fetchEmails(teenEmail)
    await fetch(extractUrl(emails[0]!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i))
    const guardianEmails = await fetchEmails(guardianEmail)
    const approvalUrl = new URL(
      extractUrl(guardianEmails[0]!.text, /https?:\/\/[^\s"'<>]+\/guardian\/approval\/[^\s"'<>]+/i),
    )
    const token = approvalUrl.pathname.split("/").pop()!
    const approve = await fetch(`${API_URL}/guardian/approval/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", consent_version: "2026-01" }),
    })
    expect(approve.status).toBe(200)

    await page.goto("/signin")
    await page.getByLabel("Email").fill(teenEmail)
    await page.getByLabel("Password").fill("Password123!")
    await page.getByRole("button", { name: /^sign in$/i }).click()
    await page.waitForURL("**/")

    for (const path of ["/billing", "/billing?status=paid", "/billing?status=failed"]) {
      await page.goto(path)
      await expect(page.getByText(/your guardian manages payments/i)).toBeVisible()
      await expect(page.getByRole("button", { name: /buy|subscribe|upgrade/i })).toHaveCount(0)
    }
  })
})
