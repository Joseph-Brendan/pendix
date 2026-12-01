import { expect, test, type Page } from "@playwright/test"

const API_URL = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 4301}`

interface CapturedEmail {
  readonly to: string
  readonly text: string
}

async function fetchEmails(to: string): Promise<CapturedEmail[]> {
  const res = await fetch(`${API_URL}/__test/emails?to=${encodeURIComponent(to)}`)
  expect(res.ok).toBe(true)
  const data = (await res.json()) as { emails: CapturedEmail[] }
  return data.emails
}

function extractUrl(text: string, pattern: RegExp): string {
  const match = pattern.exec(text)
  if (!match) throw new Error(`URL not found in email: ${text}`)
  return match[0]
}

async function createUser(
  label: string,
  options: { readonly teen?: boolean } = {},
): Promise<{ email: string; password: string }> {
  const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}@example.com`
  const password = "Password123!"
  const signup = await fetch(`${API_URL}/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      display_name: `${label} User`,
      dob: options.teen ? "2010-06-10" : "1995-04-12",
      ...(options.teen ? { guardian_email: `guardian-${label}-${Date.now()}@example.com` } : {}),
      terms_version: "2026-01",
      privacy_version: "2026-01",
      tz: "Africa/Lagos",
    }),
  })
  expect(signup.status).toBe(201)
  const emails = await fetchEmails(email)
  const verifyUrl = extractUrl(emails[0]!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i)
  await fetch(verifyUrl)
  return { email, password }
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/signin")
  await page.getByLabel("Email").fill(email)
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: /^sign in$/i }).click()
  await page.waitForURL("**/")
}

test.describe("mentor application", () => {
  test("a teen cannot open the application", async ({ page }) => {
    const teen = await createUser("teen-mentor", { teen: true })
    await signIn(page, teen.email, teen.password)
    await page.goto("/mentor/apply")
    await expect(page.getByRole("heading", { name: "Mentor application" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Adults only" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Submit application" })).toHaveCount(0)
  })

  test("an adult applies and starts the 20 prompt grading test", async ({ page }) => {
    const adult = await createUser("adult-mentor")
    await signIn(page, adult.email, adult.password)
    await page.goto("/mentor/apply")
    await expect(page.getByRole("heading", { name: "Apply to mentor" })).toBeVisible()

    await page.getByLabel("Legal name").fill("Kemi Mentor")
    await page.getByLabel("Time zone").fill("Africa/Lagos")
    await page.getByLabel("Years of experience").fill("6")
    await page.getByLabel("LinkedIn or GitHub").fill("https://github.com/kemi-mentor")
    await page.getByLabel("Weekly availability").fill("10 hours per week")
    await page
      .getByLabel("Short bio")
      .fill("I mentor junior developers every week and review their code and prompts with care.")
    await page.getByLabel("TypeScript").check()
    await page.locator('input[type="file"]').setInputFiles({
      name: "id.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4 private test id"),
    })
    await page.getByRole("checkbox", { name: /mentor terms/i }).check()
    await page.getByRole("button", { name: "Submit application" }).click()

    await expect(page.getByRole("button", { name: "Start grading test" })).toBeVisible()
    await page.getByRole("button", { name: "Start grading test" }).click()
    await expect(page.getByRole("heading", { name: "Grade 20 learner prompts" })).toBeVisible()
    await expect(page.getByText(/^Prompt \d+$/)).toHaveCount(20)
  })
})
