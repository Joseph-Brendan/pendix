import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

const API_URL = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 4301}`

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

async function createAndSignInAdult(page: Page): Promise<void> {
  const email = `design-${Date.now()}-${Math.floor(Math.random() * 10_000)}@example.com`
  const password = "Password123!"
  const signup = await fetch(`${API_URL}/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      display_name: "Design Learner",
      dob: "1995-04-12",
      terms_version: "2026-01",
      privacy_version: "2026-01",
      tz: "UTC",
    }),
  })
  expect(signup.status).toBe(201)
  const emails = await fetchEmails(email)
  const verifyUrl = extractUrl(emails[0]!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i)
  await fetch(verifyUrl)

  await page.goto("/signin")
  await page.getByLabel("Email").fill(email)
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: /^sign in$/i }).click()
  await page.waitForURL("**/")
}

async function assertNoSeriousAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze()
  const serious = results.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  )
  expect(
    serious,
    serious.map((violation) => `${violation.id} ${violation.help}`).join("; "),
  ).toEqual([])
}

test("AUDIT-36: the design system table is keyboard accessible at 375px", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await createAndSignInAdult(page)
  await page.goto("/design")
  await page.waitForLoadState("networkidle")
  await assertNoSeriousAxeViolations(page)

  const scrollable = page.locator(".overflow-x-auto").first()
  await expect(scrollable).toHaveAttribute("tabindex", "0")
})
