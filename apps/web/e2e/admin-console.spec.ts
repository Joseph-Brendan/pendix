import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test, type Page } from "@playwright/test"

const API_URL = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 4301}`
const GOLDEN_PATH = fileURLToPath(new URL("../../../golden/golden-prompts.json", import.meta.url))

interface GoldenPrompt {
  readonly id: string
  readonly scores: Record<string, number>
  readonly mentor_test: boolean
}

const mentorPrompts = (JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as GoldenPrompt[]).filter(
  (prompt) => prompt.mentor_test,
)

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

function extractCookie(res: Response): string {
  const header = res.headers.get("set-cookie") ?? ""
  return header
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ")
}

async function createUser(label: string): Promise<{ email: string; password: string; cookie: string }> {
  const email = `${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}@example.com`
  const password = "Password123!"
  const signup = await fetch(`${API_URL}/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      display_name: `${label} User`,
      dob: "1994-05-10",
      terms_version: "2026-01",
      privacy_version: "2026-01",
      tz: "Africa/Lagos",
    }),
  })
  expect(signup.status).toBe(201)
  const emails = await fetchEmails(email)
  const verifyUrl = extractUrl(emails[0]!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i)
  await fetch(verifyUrl)
  const login = await fetch(`${API_URL}/auth/signin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  expect(login.status).toBe(200)
  return { email, password, cookie: extractCookie(login) }
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/signin")
  await page.getByLabel("Email").fill(email)
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: /^sign in$/i }).click()
  await page.waitForURL("**/")
}

test.describe("admin console", () => {
  test("an admin runs an applicant from test through interview to probation", async ({ page }) => {
    const admin = await createUser("admin-console")
    const promote = await fetch(`${API_URL}/__test/make-admin`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: admin.email }),
    })
    expect(promote.status).toBe(200)

    const applicant = await createUser("pipeline-applicant")
    const applyResponse = await fetch(`${API_URL}/mentor/application`, {
      method: "POST",
      headers: { cookie: applicant.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        legal_name: "Pipeline Applicant",
        country: "NG",
        timezone: "Africa/Lagos",
        languages: ["english"],
        stacks: ["typescript", "react"],
        years_experience: 5,
        profile_url: "https://github.com/pipeline-applicant",
        bio: "I mentor junior developers every week and review their code and prompts with care.",
        weekly_availability: "10 hours per week",
        wants_teens: true,
        mentor_terms_accepted: true,
        id_document: {
          file_name: "id.pdf",
          content_type: "application/pdf",
          data_base64: Buffer.from("%PDF-1.4 admin console id").toString("base64"),
        },
      }),
    })
    expect(applyResponse.status).toBe(201)

    const start = await fetch(`${API_URL}/mentor/test/start`, {
      method: "POST",
      headers: { cookie: applicant.cookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    })
    expect(start.status).toBe(200)
    const startBody = (await start.json()) as { prompts: Array<{ id: string }> }
    const humanById = new Map(mentorPrompts.map((prompt) => [prompt.id, prompt.scores]))
    const answers = startBody.prompts.map((prompt) => ({
      prompt_id: prompt.id,
      scores: humanById.get(prompt.id)!,
    }))
    const submitted = await fetch(`${API_URL}/mentor/test/submit`, {
      method: "POST",
      headers: { cookie: applicant.cookie, "content-type": "application/json" },
      body: JSON.stringify({ answers }),
    })
    expect(submitted.status).toBe(200)

    await signIn(page, admin.email, admin.password)
    await page.goto("/admin")
    await expect(page.getByRole("heading", { name: "Admin", exact: true })).toBeVisible()
    const applicantRow = page.locator("tr").filter({ hasText: applicant.email }).first()
    await expect(applicantRow).toBeVisible()
    await applicantRow.getByRole("button", { name: "Open" }).click()

    await expect(page.getByRole("heading", { name: "Pipeline Applicant" })).toBeVisible()
    await expect(page.getByText("100% exact agreement").first()).toBeVisible()
    await expect(page.getByRole("heading", { name: "Per prompt comparison" })).toBeVisible()
    await expect(page.getByTitle("Mentor ID document")).toBeVisible()

    await page.getByLabel("Date and time").fill("2026-12-05T10:00")
    await page.getByLabel("Meeting link").fill("https://meet.example.com/pipeline")
    await page.getByLabel("Interview notes").fill("Interview booked by admin console.")
    await page.getByRole("button", { name: "Schedule interview" }).click()
    await expect(page.getByText("Interview scheduled", { exact: true }).first()).toBeVisible()

    await page.getByLabel("Result notes").fill("Strong feedback, clear explanations, ready for probation.")
    await page.getByRole("button", { name: "Mark passed" }).click()
    await expect(page.getByText("Interview passed", { exact: true }).first()).toBeVisible()
    await expect(page.getByText("Probation", { exact: false }).first()).toBeVisible()
  })
})
