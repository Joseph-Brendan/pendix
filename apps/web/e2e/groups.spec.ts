import { expect, test, type Page } from "@playwright/test"

const API_URL = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 4301}`

interface CapturedEmail {
  readonly to: string
  readonly subject: string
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

async function createApiUser(prefix: string) {
  const email = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}@example.com`
  const password = "Password123!"
  const signup = await fetch(`${API_URL}/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      display_name: `${prefix} User`,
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
  const login = await fetch(`${API_URL}/auth/signin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  expect(login.status).toBe(200)
  return { userId: user.id, email, password, cookie: extractCookie(login) }
}

async function createAndSignInOwner(page: Page, prefix: string) {
  const email = `${prefix}-${Date.now()}@example.com`
  const password = "Password123!"
  const signup = await fetch(`${API_URL}/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password,
      display_name: `${prefix} Owner`,
      dob: "1994-04-12",
      terms_version: "2026-01",
      privacy_version: "2026-01",
      tz: "UTC",
    }),
  })
  expect(signup.status).toBe(201)
  const emails = await fetchEmails(email)
  const verifyUrl = extractUrl(emails[0]!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i)
  await fetch(verifyUrl)
  await signInViaPage(page, email, password)
  return { email, password }
}

async function signInViaPage(page: Page, email: string, password: string) {
  await page.goto("/signin")
  await page.getByLabel("Email").fill(email)
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: /^sign in$/i }).click()
  await page.waitForURL("**/")
}

test.describe("group dashboard", () => {
  test("an owner runs a cohort, a member shares grades, and an instructor reviews the queue", async ({ page }) => {
    await createAndSignInOwner(page, "group-owner")
    const member = await createApiUser("group-member")
    const instructor = await createApiUser("group-instructor")

    const checkout = await page.evaluate(
      async (apiUrl) => {
        const res = await fetch(`${apiUrl}/billing/groups/checkout`, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "E2E Bootcamp", plan: "solo", period: "monthly", seats: 5 }),
        })
        if (!res.ok) throw new Error(await res.text())
        return (await res.json()) as { link: string }
      },
      API_URL,
    )
    const settled = await fetch(checkout.link)
    expect(settled.ok).toBe(true)

    const group = await page.evaluate(
      async (apiUrl) => {
        const res = await fetch(`${apiUrl}/groups`, { credentials: "include" })
        const body = (await res.json()) as { groups: Array<{ id: string; name: string }> }
        return body.groups[0]!
      },
      API_URL,
    )
    expect(group.name).toBe("E2E Bootcamp")

    const invite = async (email: string, role: "member" | "instructor") => {
      const res = await page.evaluate(
        async ({ apiUrl, groupId, email, role }) => {
          const response = await fetch(`${apiUrl}/groups/${groupId}/invites`, {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, role }),
          })
          return { status: response.status, body: await response.json() }
        },
        { apiUrl: API_URL, groupId: group.id, email, role },
      )
      expect(res.status).toBe(201)
      const emails = await fetchEmails(email)
      const inviteMail = emails.find((item) => /invited/i.test(item.subject))
      expect(inviteMail).toBeDefined()
      return new URL(
        extractUrl(inviteMail!.text, /https?:\/\/[^\s"'<>]+\/groups\/join\?token=[^\s"'<>]+/),
      ).searchParams.get("token")!
    }

    const memberToken = await invite(member.email, "member")
    const instructorToken = await invite(instructor.email, "instructor")

    for (const [token, cookie] of [
      [memberToken, member.cookie],
      [instructorToken, instructor.cookie],
    ] as const) {
      const accepted = await fetch(`${API_URL}/groups/invites/${encodeURIComponent(token)}/accept`, {
        method: "POST",
        headers: { cookie },
      })
      expect(accepted.status).toBe(200)
    }

    const settings = await page.evaluate(
      async ({ apiUrl, groupId }) => {
        const response = await fetch(`${apiUrl}/groups/${groupId}/settings`, {
          method: "PATCH",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ grade_visibility: "member_decides" }),
        })
        return response.status
      },
      { apiUrl: API_URL, groupId: group.id },
    )
    expect(settings).toBe(200)

    const seed = await fetch(`${API_URL}/__test/seed-sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ user_id: member.userId, count: 2 }),
    })
    expect(seed.status).toBe(201)

    await page.goto("/groups")
    await expect(page.getByRole("heading", { name: "Group", exact: true })).toBeVisible()
    await expect(page.getByText("E2E Bootcamp").first()).toBeVisible()
    await expect(page.getByText("group-member User", { exact: true })).toBeVisible()
    await expect(page.getByText("group-instructor User", { exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Review queue" })).toBeVisible()
    await expect(page.getByText(/Project Alpha 1/).first()).toBeVisible()

    await page.getByRole("button", { name: "Sign out" }).first().click()
    await page.waitForURL("**/signin**")
    await signInViaPage(page, member.email, member.password)
    await page.goto("/groups")
    await expect(page.getByText("E2E Bootcamp").first()).toBeVisible()
    await expect(page.getByText("Member", { exact: true }).first()).toBeVisible()
    const share = page.getByRole("checkbox", { name: /share my grades with instructors/i })
    await expect(share).not.toBeChecked()
    await share.click()
    await expect(share).toBeChecked()

    await page.getByRole("button", { name: "Sign out" }).first().click()
    await page.waitForURL("**/signin**")
    await signInViaPage(page, instructor.email, instructor.password)
    await page.goto("/groups")
    await expect(page.getByText("E2E Bootcamp").first()).toBeVisible()
    await expect(page.getByText("Instructor", { exact: true }).first()).toBeVisible()
    await expect(page.getByRole("heading", { name: "Review queue" })).toBeVisible()
    await expect(page.getByText(/Project Alpha 1/).first()).toBeVisible()
  })
})
