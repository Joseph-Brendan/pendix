import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { schema } from "../src/db/schema.js"
import { getEntitlements } from "../src/entitlements.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const WEBHOOK_HASH = "test-flw-webhook-secret-hash-groups-123"
const NOW = new Date("2026-12-01T10:00:00.000Z").getTime()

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

describe("groups, seats and instructors", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let flutterwave: ReturnType<typeof createFakeFlutterwaveClient>
  let app: ReturnType<typeof createApp>
  let clock = NOW

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    flutterwave = createFakeFlutterwaveClient()
    app = createApp({
      version: "groups-test",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      db: testDb.db,
      mailer,
      authSecret: AUTH_SECRET,
      apiUrl: "http://127.0.0.1:3001",
      webUrl: "http://127.0.0.1:5173",
      flwWebhookHash: WEBHOOK_HASH,
      flutterwave,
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

  async function createAdult(label: string) {
    const email = `${label}-${crypto.randomUUID()}@example.com`
    const password = "Password123!"
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        display_name: `Group ${label}`,
        dob: "1995-05-10",
        terms_version: "2026-01",
        privacy_version: "2026-01",
        tz: "UTC",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const mail = mailer.sent.find((item) => item.to === email)
    expect(mail).toBeDefined()
    const verifyUrl = new URL(extractUrl(mail!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i))
    await app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    const cookie = await signIn(email, password)
    return { userId: user.id, email, password, cookie }
  }

  async function createTeen(label: string, guardianEmail: string) {
    const email = `${label}-${crypto.randomUUID()}@example.com`
    const password = "Password123!"
    const signup = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        display_name: `Teen ${label}`,
        dob: "2010-06-10",
        guardian_email: guardianEmail,
        terms_version: "2026-01",
        privacy_version: "2026-01",
        tz: "UTC",
      }),
    })
    expect(signup.status).toBe(201)
    const { user } = (await signup.json()) as { user: { id: string } }
    const verifyMail = mailer.sent.find((item) => item.to === email)
    expect(verifyMail).toBeDefined()
    const verifyUrl = new URL(extractUrl(verifyMail!.text, /https?:\/\/[^\s"'<>]+verify-email[^\s"'<>]*/i))
    await app.request(`${verifyUrl.pathname}${verifyUrl.search}`)
    const cookie = await signIn(email, password)
    return { userId: user.id, email, password, cookie }
  }

  async function signIn(email: string, password: string): Promise<string> {
    const login = await app.request("/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    })
    expect(login.status).toBe(200)
    return extractCookie(login)
  }

  async function createGroup(owner: { cookie: string; userId: string }, seats = 5) {
    const checkoutRes = await app.request("/billing/groups/checkout", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Cohort Alpha", plan: "solo", period: "monthly", seats }),
    })
    expect(checkoutRes.status).toBe(201)
    const checkout = (await checkoutRes.json()) as { tx_ref: string; amount_cents: number; currency: string }
    const transactionId = `grp_${crypto.randomUUID()}`
    flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: checkout.tx_ref,
      flw_ref: `FLW-${transactionId}`,
      amount: checkout.amount_cents / 100,
      currency: checkout.currency,
      status: "successful",
    })
    const webhook = await app.request("/webhooks/flutterwave", {
      method: "POST",
      headers: { "content-type": "application/json", "verif-hash": WEBHOOK_HASH },
      body: JSON.stringify({ event: "charge.completed", data: { id: transactionId, tx_ref: checkout.tx_ref } }),
    })
    expect(webhook.status).toBe(200)

    const [group] = await testDb.db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.owner_user_id, owner.userId))
    expect(group).toBeDefined()
    return group!
  }

  async function invite(groupId: string, ownerCookie: string, email: string, role: "member" | "instructor" = "member") {
    const res = await app.request(`/groups/${groupId}/invites`, {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({ email, role }),
    })
    expect(res.status).toBe(201)
    const mail = mailer.sent.find(
      (item) => item.to === email.toLowerCase() && item.subject.toLowerCase().includes("invite"),
    )
    expect(mail, `invite email for ${email}`).toBeDefined()
    const url = new URL(extractUrl(mail!.text, /https?:\/\/[^\s"'<>]+\/groups\/join\?token=[^\s"'<>]+/))
    return url.searchParams.get("token")!
  }

  async function accept(inviteToken: string, cookie: string) {
    return app.request(`/groups/invites/${encodeURIComponent(inviteToken)}/accept`, {
      method: "POST",
      headers: { cookie },
    })
  }

  async function seedGradedSession(userId: string, title: string) {
    const createdAt = new Date(clock)
    const [session] = await testDb.db
      .insert(schema.sessions)
      .values({
        user_id: userId,
        source: "terminal",
        project_title: title,
        model: "google/gemini-2.5-pro",
        status: "graded",
        tier: "subscriber",
        graded_at: createdAt,
        created_at: createdAt,
      })
      .returning()
    await testDb.db.insert(schema.sessionRecords).values({
      session_id: session!.id,
      redacted_json: {
        records: [
          {
            type: "start",
            session_id: session!.id,
            time: createdAt.toISOString(),
            project_name: title,
            provider: "google",
            model: "gemini-2.5-pro",
            teach_mode: false,
          },
          {
            type: "prompt",
            session_id: session!.id,
            time: createdAt.toISOString(),
            text: "Fix the failing validation in src/app.ts and run the tests.",
            files: ["src/app.ts"],
          },
          {
            type: "end",
            session_id: session!.id,
            time: createdAt.toISOString(),
            reason: "quit",
          },
        ],
      },
      created_at: createdAt,
    })
    const [grade] = await testDb.db
      .insert(schema.grades)
      .values({
        session_id: session!.id,
        prompt_index: 0,
        scores: { goal: 2, context: 1, constraints: 1, verification: 1, steps: 2 },
        reasons: {
          goal: "Clear target.",
          context: "Names a file.",
          constraints: "Loose limits.",
          verification: "No test command.",
          steps: "One step.",
        },
        total: 7,
        improved_prompt: "Fix src/app.ts, keep the exports, and run bun test.",
        confidence: 0.4,
        model_used: "google/gemini-4-argon",
        created_at: createdAt,
      })
      .returning()
    return { sessionId: session!.id, gradeId: grade!.id }
  }

  it("invites three members, two join, and two of five seats are used", async () => {
    const owner = await createAdult("owner-invite")
    const group = await createGroup(owner, 5)
    const first = await createAdult("invite-one")
    const second = await createAdult("invite-two")
    const third = await createAdult("invite-three")

    const firstToken = await invite(group.id, owner.cookie, first.email)
    const secondToken = await invite(group.id, owner.cookie, second.email)
    await invite(group.id, owner.cookie, third.email)

    expect((await accept(firstToken, first.cookie)).status).toBe(200)
    expect((await accept(secondToken, second.cookie)).status).toBe(200)

    const detail = await app.request(`/groups/${group.id}`, { headers: { cookie: owner.cookie } })
    expect(detail.status).toBe(200)
    const body = (await detail.json()) as { seats: { total: number; used: number; available: number } }
    expect(body.seats).toEqual({ total: 5, used: 2, available: 3 })
  })

  it("owner_only blocks a member from their own grades and lets the owner see them", async () => {
    const owner = await createAdult("owner-only-owner")
    const member = await createAdult("owner-only-member")
    const group = await createGroup(owner, 5)
    const token = await invite(group.id, owner.cookie, member.email)
    expect((await accept(token, member.cookie)).status).toBe(200)

    const settings = await app.request(`/groups/${group.id}/settings`, {
      method: "PATCH",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ grade_visibility: "owner_only" }),
    })
    expect(settings.status).toBe(200)

    const { sessionId } = await seedGradedSession(member.userId, "Owner Only Session")

    const memberOwn = await app.request(`/sessions/${sessionId}`, { headers: { cookie: member.cookie } })
    expect(memberOwn.status).toBe(403)
    expect(((await memberOwn.json()) as { error: { code: string } }).error.code).toBe("GRADE_VISIBILITY_RESTRICTED")

    const memberList = await app.request("/sessions", { headers: { cookie: member.cookie } })
    expect(memberList.status).toBe(403)

    const ownerView = await app.request(`/groups/${group.id}/members/${member.userId}/grades`, {
      headers: { cookie: owner.cookie },
    })
    expect(ownerView.status).toBe(200)
    const ownerBody = (await ownerView.json()) as { sessions: readonly { score: number | null }[] }
    expect(ownerBody.sessions[0]?.score).toBe(7)
  })

  it("member_decides lets an instructor see grades only after the member shares", async () => {
    const owner = await createAdult("decides-owner")
    const member = await createAdult("decides-member")
    const instructor = await createAdult("decides-instructor")
    const group = await createGroup(owner, 5)
    const memberToken = await invite(group.id, owner.cookie, member.email)
    const instructorToken = await invite(group.id, owner.cookie, instructor.email, "instructor")
    expect((await accept(memberToken, member.cookie)).status).toBe(200)
    expect((await accept(instructorToken, instructor.cookie)).status).toBe(200)

    const settings = await app.request(`/groups/${group.id}/settings`, {
      method: "PATCH",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ grade_visibility: "member_decides" }),
    })
    expect(settings.status).toBe(200)

    await seedGradedSession(member.userId, "Shared Later Session")

    const beforeShare = await app.request(`/groups/${group.id}/members/${member.userId}/grades`, {
      headers: { cookie: instructor.cookie },
    })
    expect(beforeShare.status).toBe(403)

    const share = await app.request(`/groups/${group.id}/me/share-grades`, {
      method: "POST",
      headers: { cookie: member.cookie, "content-type": "application/json" },
      body: JSON.stringify({ shared: true }),
    })
    expect(share.status).toBe(200)

    const afterShare = await app.request(`/groups/${group.id}/members/${member.userId}/grades`, {
      headers: { cookie: instructor.cookie },
    })
    expect(afterShare.status).toBe(200)
    const body = (await afterShare.json()) as { sessions: readonly { score: number | null }[] }
    expect(body.sessions[0]?.score).toBe(7)
  })

  it("teach_lock on makes the member's /me show the class lock", async () => {
    const owner = await createAdult("lock-owner")
    const member = await createAdult("lock-member")
    const group = await createGroup(owner, 5)
    const token = await invite(group.id, owner.cookie, member.email)
    expect((await accept(token, member.cookie)).status).toBe(200)

    const settings = await app.request(`/groups/${group.id}/settings`, {
      method: "PATCH",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ teach_lock: "on" }),
    })
    expect(settings.status).toBe(200)

    const me = await app.request("/me", { headers: { cookie: member.cookie } })
    expect(me.status).toBe(200)
    expect(((await me.json()) as { teach_lock: string }).teach_lock).toBe("class")
  })

  it("removing a member frees the seat and drops their entitlements", async () => {
    const owner = await createAdult("remove-owner")
    const member = await createAdult("remove-member")
    const group = await createGroup(owner, 5)
    const token = await invite(group.id, owner.cookie, member.email)
    expect((await accept(token, member.cookie)).status).toBe(200)

    expect((await getEntitlements(testDb.db, member.userId, new Date(clock))).plan).toBe("solo")

    const remove = await app.request(`/groups/${group.id}/members/${member.userId}`, {
      method: "DELETE",
      headers: { cookie: owner.cookie },
    })
    expect(remove.status).toBe(200)

    const detail = await app.request(`/groups/${group.id}`, { headers: { cookie: owner.cookie } })
    const body = (await detail.json()) as { seats: { used: number; available: number } }
    expect(body.seats).toEqual({ total: 5, used: 0, available: 5 })
    expect((await getEntitlements(testDb.db, member.userId, new Date(clock))).plan).toBe("free")

    const rows = await testDb.db
      .select()
      .from(schema.groupMembers)
      .where(and(eq(schema.groupMembers.group_id, group.id), eq(schema.groupMembers.user_id, member.userId)))
    expect(rows).toHaveLength(0)
  })

  it("an invited teen cannot join until guardian approval", async () => {
    const owner = await createAdult("teen-owner")
    const group = await createGroup(owner, 5)
    const guardianEmail = `guardian-${crypto.randomUUID()}@example.com`
    const teen = await createTeen("invited", guardianEmail)
    const token = await invite(group.id, owner.cookie, teen.email)

    const blocked = await accept(token, teen.cookie)
    expect(blocked.status).toBe(403)
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe("GUARDIAN_PENDING")

    const guardianMail = mailer.sent.find((item) => item.to === guardianEmail)
    expect(guardianMail).toBeDefined()
    const approvalUrl = new URL(extractUrl(guardianMail!.text, /https?:\/\/[^\s"'<>]+\/guardian\/approval\/[^\s"'<>]+/))
    const approvalToken = approvalUrl.pathname.split("/").pop()!
    const approve = await app.request(`/guardian/approval/${approvalToken}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", consent_version: "2026-01" }),
    })
    expect(approve.status).toBe(200)

    const joined = await accept(token, teen.cookie)
    expect(joined.status).toBe(200)
  })

  it("switches a solo seat to mentored with a prorated charge and queues matching", async () => {
    const owner = await createAdult("seat-owner")
    const member = await createAdult("seat-member")
    const group = await createGroup(owner, 5)
    const token = await invite(group.id, owner.cookie, member.email)
    expect((await accept(token, member.cookie)).status).toBe(200)

    const switchRes = await app.request(`/groups/${group.id}/members/${member.userId}`, {
      method: "PATCH",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ seat_plan: "mentored" }),
    })
    expect(switchRes.status).toBe(200)
    const switched = (await switchRes.json()) as {
      member: { seat_plan: string }
      pending_seat_plan: string
      checkout: { amount_cents: number; currency: string; tx_ref: string } | null
    }
    expect(switched.member.seat_plan).toBe("solo")
    expect(switched.pending_seat_plan).toBe("mentored")
    expect(switched.checkout?.amount_cents).toBeGreaterThan(0)

    const [beforePayment] = await testDb.db
      .select()
      .from(schema.groupMembers)
      .where(and(eq(schema.groupMembers.group_id, group.id), eq(schema.groupMembers.user_id, member.userId)))
    expect(beforePayment?.seat_plan, "a paid seat does not activate before payment").toBe("solo")

    const transactionId = `seat_up_${crypto.randomUUID()}`
    flutterwave.recordTransaction({
      id: transactionId,
      tx_ref: switched.checkout!.tx_ref,
      flw_ref: `FLW-${transactionId}`,
      amount: switched.checkout!.amount_cents / 100,
      currency: switched.checkout!.currency,
      status: "successful",
    })
    const settled = await app.request("/webhooks/flutterwave", {
      method: "POST",
      headers: { "content-type": "application/json", "verif-hash": WEBHOOK_HASH },
      body: JSON.stringify({ event: "charge.completed", data: { id: transactionId, tx_ref: switched.checkout!.tx_ref } }),
    })
    expect(settled.status).toBe(200)

    const [membership] = await testDb.db
      .select()
      .from(schema.groupMembers)
      .where(and(eq(schema.groupMembers.group_id, group.id), eq(schema.groupMembers.user_id, member.userId)))
    expect(membership?.seat_plan).toBe("mentored")

    const matchingJobs = await testDb.db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.kind, "group_seat_matching"))
    expect(
      matchingJobs.some(
        (job) =>
          (job.payload as { group_id?: string; member_user_id?: string }).group_id === group.id &&
          (job.payload as { member_user_id?: string }).member_user_id === member.userId,
      ),
    ).toBe(true)
  })

  it("stores an instructor correction with who and when and keeps the original grade", async () => {
    const owner = await createAdult("review-owner")
    const member = await createAdult("review-member")
    const instructor = await createAdult("review-instructor")
    const group = await createGroup(owner, 5)
    const memberToken = await invite(group.id, owner.cookie, member.email)
    const instructorToken = await invite(group.id, owner.cookie, instructor.email, "instructor")
    expect((await accept(memberToken, member.cookie)).status).toBe(200)
    expect((await accept(instructorToken, instructor.cookie)).status).toBe(200)

    await app.request(`/groups/${group.id}/settings`, {
      method: "PATCH",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ grade_visibility: "owner_and_member" }),
    })

    const { sessionId, gradeId } = await seedGradedSession(member.userId, "Review Session")

    const queue = await app.request(`/groups/${group.id}/review-queue`, {
      headers: { cookie: instructor.cookie },
    })
    expect(queue.status).toBe(200)
    const queueBody = (await queue.json()) as { items: readonly { grade_id: string; prompt_text: string }[] }
    expect(queueBody.items.some((item) => item.grade_id === gradeId)).toBe(true)

    const before = (await testDb.db.select().from(schema.grades).where(eq(schema.grades.id, gradeId)))[0]!

    const review = await app.request(`/groups/${group.id}/review-queue/${gradeId}`, {
      method: "POST",
      headers: { cookie: instructor.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        scores: { goal: 2, context: 2, constraints: 1, verification: 1, steps: 2 },
        feedback: "Context is enough because the file is named and the change is clear.",
      }),
    })
    expect(review.status).toBe(201)
    const reviewBody = (await review.json()) as {
      correction: { reviewer_user_id: string; created_at: string; feedback: string }
    }
    expect(reviewBody.correction.reviewer_user_id).toBe(instructor.userId)
    expect(reviewBody.correction.created_at).toBeTruthy()
    expect(reviewBody.correction.feedback).toContain("Context is enough")

    const corrections = await testDb.db
      .select()
      .from(schema.corrections)
      .where(eq(schema.corrections.grade_id, gradeId))
    expect(corrections).toHaveLength(1)
    expect(corrections[0]!.reviewer_user_id).toBe(instructor.userId)
    expect(corrections[0]!.created_at.toISOString()).toBe(reviewBody.correction.created_at)

    const after = (await testDb.db.select().from(schema.grades).where(eq(schema.grades.id, gradeId)))[0]!
    expect(after.scores).toEqual(before.scores)
    expect(after.total).toBe(before.total)

    const learnerView = await app.request(`/sessions/${sessionId}`, { headers: { cookie: member.cookie } })
    expect(learnerView.status).toBe(200)
    const learnerBody = (await learnerView.json()) as {
      session: { score: number | null }
      prompts: readonly {
        scores: { context: number }
        total: number
        original_total: number
        correction: { feedback: string; reviewer_name: string } | null
      }[]
    }
    expect(learnerBody.prompts[0]?.scores.context).toBe(2)
    expect(learnerBody.prompts[0]?.total).toBe(8)
    expect(learnerBody.prompts[0]?.original_total).toBe(7)
    expect(learnerBody.prompts[0]?.correction?.feedback).toContain("Context is enough")
    expect(learnerBody.prompts[0]?.correction?.reviewer_name).toContain("review-instructor")
    expect(learnerBody.session.score).toBe(8)

    const learnerList = await app.request("/sessions", { headers: { cookie: member.cookie } })
    expect(learnerList.status).toBe(200)
    const listBody = (await learnerList.json()) as { sessions: readonly { id: string; score: number | null }[] }
    expect(listBody.sessions.find((session) => session.id === sessionId)?.score).toBe(8)
  })
})
