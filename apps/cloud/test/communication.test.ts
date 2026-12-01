import { randomUUID } from "node:crypto"
import { TEEN_CONTACT_BLOCKED_MESSAGE } from "@pendix/shared/communication"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createApp } from "../src/app.js"
import { createFakeFlutterwaveClient } from "../src/billing/flutterwave.js"
import { schema } from "../src/db/schema.js"
import { createLogger } from "../src/logger.js"
import { createFakeMailer, type FakeMailer } from "../src/mailer.js"
import { createFakeMentorDocumentStore } from "../src/mentor-storage.js"
import { flagLateMentorReplies, sendMessageDigests } from "../src/messages.js"
import { recomputeMentorRating } from "../src/ratings.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const AUTH_SECRET = "test-auth-secret-32-bytes-long-0000"
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW = new Date("2026-12-07T10:00:00.000Z").getTime()

describe("mentor and learner communication", () => {
  let testDb: TestDatabase
  let mailer: FakeMailer
  let store: ReturnType<typeof createFakeMentorDocumentStore>
  let app: ReturnType<typeof createApp>
  let clock = NOW
  const tokens = new Map<string, string>()

  beforeAll(async () => {
    testDb = await createTestDatabase()
    mailer = createFakeMailer()
    store = createFakeMentorDocumentStore()
    app = createApp({
      version: "communication-test",
      nodeEnv: "test",
      logger: createLogger({ level: "silent" }),
      db: testDb.db,
      mailer,
      mentorDocumentStore: store,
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

  beforeEach(async () => {
    clock = NOW
    tokens.clear()
    mailer.clear()
    store.documents.clear()
    await testDb.sql`TRUNCATE TABLE admin_flags, users CASCADE`
  })

  async function tokenFor(userId: string): Promise<string> {
    const existing = tokens.get(userId)
    if (existing) return existing
    const token = `session-${randomUUID()}`
    await testDb.db.insert(schema.authSessions).values({
      user_id: userId,
      token,
      expires_at: new Date(clock + 7 * DAY_MS),
    })
    tokens.set(userId, token)
    return token
  }

  async function request(
    path: string,
    userId: string | null,
    init: { readonly method?: string; readonly body?: unknown } = {},
  ) {
    const headers = new Headers()
    if (userId) headers.set("authorization", `Bearer ${await tokenFor(userId)}`)
    if (init.body !== undefined) headers.set("content-type", "application/json")
    return app.request(path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
  }

  async function errorBody(response: Response) {
    return (await response.json()) as { error?: { code?: string; message?: string } }
  }

  async function createUser(input: {
    readonly label: string
    readonly accountKind?: "adult" | "teen"
    readonly role?: string
    readonly tz?: string
  }) {
    const id = randomUUID()
    const [user] = await testDb.db
      .insert(schema.users)
      .values({
        id,
        email: `${input.label}-${id}@example.com`,
        email_verified: true,
        display_name: input.label,
        dob: input.accountKind === "teen" ? "2010-01-01" : "1992-01-01",
        account_kind: input.accountKind ?? "adult",
        status: "active",
        role: input.role ?? "learner",
        tz: input.tz ?? "Africa/Lagos",
      })
      .returning()
    return user!
  }

  async function createMentor(label: string) {
    const user = await createUser({ label, role: "mentor" })
    const [mentor] = await testDb.db
      .insert(schema.mentors)
      .values({
        user_id: user.id,
        status: "active",
        capacity: 20,
        teen_badge: true,
        stacks: ["typescript"],
        tz: "Africa/Lagos",
        rating: 4.5,
      })
      .returning()
    return { user, mentor: mentor! }
  }

  async function createMatch(learnerUserId: string, mentorUserId: string) {
    const [match] = await testDb.db
      .insert(schema.matches)
      .values({
        learner_user_id: learnerUserId,
        mentor_user_id: mentorUserId,
        status: "active",
        matched_at: new Date(clock),
      })
      .returning()
    return match!
  }

  async function createThread(match: typeof schema.matches.$inferSelect) {
    const [thread] = await testDb.db
      .insert(schema.messageThreads)
      .values({
        match_id: match.id,
        mentor_user_id: match.mentor_user_id,
        learner_user_id: match.learner_user_id,
        created_at: new Date(clock),
      })
      .returning()
    return thread!
  }

  async function createGuardianLink(guardianUserId: string, teenUserId: string) {
    const [guardian] = await testDb.db
      .insert(schema.guardians)
      .values({
        guardian_user_id: guardianUserId,
        email: `guardian-${guardianUserId}@example.com`,
        teen_user_id: teenUserId,
        approved_at: new Date(clock),
      })
      .returning()
    return guardian!
  }

  async function createReview(input: {
    readonly match: typeof schema.matches.$inferSelect
    readonly weekKey?: string
    readonly status?: string
  }) {
    const [review] = await testDb.db
      .insert(schema.reviews)
      .values({
        match_id: input.match.id,
        reviewer_user_id: input.match.mentor_user_id,
        learner_user_id: input.match.learner_user_id,
        week_key: input.weekKey ?? "2026-12-07",
        status: input.status ?? "submitted",
        grade_ids: [],
        feedback: "You explained the work clearly and checked each step. Keep naming the test command.",
        due_at: new Date(clock),
        submitted_at: input.status === "submitted" ? new Date(clock) : null,
        created_at: new Date(clock),
      })
      .returning()
    return review!
  }

  async function insertMessage(input: {
    readonly thread: typeof schema.messageThreads.$inferSelect
    readonly senderUserId: string
    readonly recipientUserId: string
    readonly body: string
    readonly createdAt: Date
    readonly readAt?: Date | null
  }) {
    const [message] = await testDb.db
      .insert(schema.messages)
      .values({
        thread_id: input.thread.id,
        sender_user_id: input.senderUserId,
        recipient_user_id: input.recipientUserId,
        body: input.body,
        read_at: input.readAt ?? null,
        created_at: input.createdAt,
      })
      .returning()
    return message!
  }

  it("blocks teen contact details and flags them, while normal coding talk passes", async () => {
    const teen = await createUser({ label: "teen", accountKind: "teen" })
    const mentor = await createMentor("Teen Mentor")
    const match = await createMatch(teen.id, mentor.user.id)
    const thread = await createThread(match)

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
      const response = await request(`/me/messages/threads/${thread.id}`, teen.id, {
        method: "POST",
        body: { body },
      })
      expect(response.status).toBe(400)
      const error = await errorBody(response)
      expect(error.error?.code).toBe("MESSAGE_BLOCKED")
      expect(error.error?.message).toBe(TEEN_CONTACT_BLOCKED_MESSAGE)
    }

    const mentorBlocked = await request(`/me/messages/threads/${thread.id}`, mentor.user.id, {
      method: "POST",
      body: { body: "Send me a message on 0803 123 4567" },
    })
    expect(mentorBlocked.status).toBe(400)

    const messages = await testDb.db.select().from(schema.messages)
    expect(messages).toHaveLength(0)
    const flags = await testDb.db.select().from(schema.messageFlags)
    expect(flags).toHaveLength(blockedBodies.length + 1)
    expect(flags.every((flag) => flag.kind === "blocked_message" && flag.priority === "high")).toBe(true)
    expect(flags.some((flag) => flag.message_body === "call me on 0803 123 4567")).toBe(true)
    expect(
      await testDb.db.select().from(schema.adminFlags).where(eq(schema.adminFlags.type, "message_blocked")),
    ).toHaveLength(blockedBodies.length + 1)

    const attachment = await request(`/me/messages/threads/${thread.id}`, teen.id, {
      method: "POST",
      body: { body: "See the attached file", attachments: [{ name: "notes.pdf" }] },
    })
    expect(attachment.status).toBe(400)

    const normal = await request(`/me/messages/threads/${thread.id}`, teen.id, {
      method: "POST",
      body: {
        body: "Install @types/node then run npm test. Check src/api.ts. The Telegram bot API returns JSON. Check the signal handling too.",
      },
    })
    expect(normal.status).toBe(201)
    const normalBody = (await normal.json()) as { warning: string | null }
    expect(normalBody.warning).toBeNull()
    expect(await testDb.db.select().from(schema.messages)).toHaveLength(1)

    const mentorThreads = await request("/me/messages/threads", mentor.user.id)
    expect(mentorThreads.status).toBe(200)
    const mentorThreadList = (await mentorThreads.json()) as {
      threads: readonly {
        id: string
        unread_count: number
        other_user: Record<string, unknown>
      }[]
    }
    expect(mentorThreadList.threads).toHaveLength(1)
    expect(mentorThreadList.threads[0]?.unread_count).toBe(1)
    expect(mentorThreadList.threads[0]?.other_user).toMatchObject({
      display_name: "teen",
      tz: "Africa/Lagos",
    })
    expect(mentorThreadList.threads[0]?.other_user).not.toHaveProperty("email")

    const readThread = await request(`/me/messages/threads/${thread.id}`, mentor.user.id)
    expect(readThread.status).toBe(200)
    const afterRead = await request("/me/messages/threads", mentor.user.id)
    expect(((await afterRead.json()) as { threads: readonly { unread_count: number }[] }).threads[0]?.unread_count).toBe(0)

    const tooLong = await request(`/me/messages/threads/${thread.id}`, teen.id, {
      method: "POST",
      body: { body: "a".repeat(2001) },
    })
    expect(tooLong.status).toBe(400)
    expect((await errorBody(tooLong)).error?.code).toBe("MESSAGE_TOO_LONG")
  })

  it("delivers adult contact details with a warning", async () => {
    const adult = await createUser({ label: "adult" })
    const mentor = await createMentor("Adult Mentor")
    const match = await createMatch(adult.id, mentor.user.id)
    const thread = await createThread(match)

    const response = await request(`/me/messages/threads/${thread.id}`, adult.id, {
      method: "POST",
      body: { body: "See https://example.com/docs and call 0803 123 4567." },
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as { warning: string | null }
    expect(body.warning).toContain("contact details")
    const [message] = await testDb.db.select().from(schema.messages)
    expect(message?.body).toContain("0803 123 4567")
    expect(await testDb.db.select().from(schema.messageFlags)).toHaveLength(0)
  })

  it("lets a guardian read the teen thread but not send", async () => {
    const teen = await createUser({ label: "guardian-teen", accountKind: "teen" })
    const mentor = await createMentor("Guardian Mentor")
    const guardian = await createUser({ label: "guardian", role: "guardian" })
    const unrelatedTeen = await createUser({ label: "other-teen", accountKind: "teen" })
    const match = await createMatch(teen.id, mentor.user.id)
    const otherMatch = await createMatch(unrelatedTeen.id, mentor.user.id)
    const thread = await createThread(match)
    const otherThread = await createThread(otherMatch)
    await createGuardianLink(guardian.id, teen.id)
    await insertMessage({
      thread,
      senderUserId: teen.id,
      recipientUserId: mentor.user.id,
      body: "Can we review my loops?",
      createdAt: new Date(clock),
    })
    await insertMessage({
      thread,
      senderUserId: mentor.user.id,
      recipientUserId: teen.id,
      body: "Yes. Start with the test command.",
      createdAt: new Date(clock + 1000),
    })

    const teens = await request("/guardian/teens", guardian.id)
    expect(teens.status).toBe(200)
    const teenList = (await teens.json()) as { teens: readonly { id: string }[] }
    expect(teenList.teens.map((item) => item.id)).toEqual([teen.id])

    const threads = await request(`/guardian/teens/${teen.id}/threads`, guardian.id)
    expect(threads.status).toBe(200)
    expect(((await threads.json()) as { threads: readonly unknown[] }).threads).toHaveLength(1)

    const read = await request(`/guardian/teens/${teen.id}/threads/${thread.id}/messages`, guardian.id)
    expect(read.status).toBe(200)
    const readBody = (await read.json()) as { messages: readonly { body: string }[] }
    expect(readBody.messages.map((message) => message.body)).toEqual([
      "Can we review my loops?",
      "Yes. Start with the test command.",
    ])

    const send = await request(`/guardian/teens/${teen.id}/threads/${thread.id}/messages`, guardian.id, {
      method: "POST",
      body: { body: "I am joining this conversation." },
    })
    expect(send.status).toBe(403)
    expect((await errorBody(send)).error?.code).toBe("GUARDIAN_READ_ONLY")

    const forbidden = await request(`/guardian/teens/${teen.id}/threads/${otherThread.id}/messages`, guardian.id)
    expect(forbidden.status).toBe(404)

    const report = await request(`/messages/threads/${thread.id}/report`, guardian.id, {
      method: "POST",
      body: { reason: "The mentor asked my teen to continue the lesson on another app." },
    })
    expect(report.status).toBe(201)
    expect(
      await testDb.db.select().from(schema.adminFlags).where(eq(schema.adminFlags.type, "mentor_report")),
    ).toHaveLength(1)
  })

  it("stores reports from a thread as high priority admin flags", async () => {
    const learner = await createUser({ label: "reporter" })
    const mentor = await createMentor("Reported Mentor")
    const match = await createMatch(learner.id, mentor.user.id)
    const thread = await createThread(match)

    const response = await request(`/messages/threads/${thread.id}/report`, learner.id, {
      method: "POST",
      body: { reason: "The mentor shared a private meeting link and asked me to move off Pendix." },
    })
    expect(response.status).toBe(201)
    const [flag] = await testDb.db
      .select()
      .from(schema.messageFlags)
      .where(and(eq(schema.messageFlags.thread_id, thread.id), eq(schema.messageFlags.kind, "mentor_report")))
    expect(flag?.priority).toBe("high")
    const [adminFlag] = await testDb.db
      .select()
      .from(schema.adminFlags)
      .where(eq(schema.adminFlags.type, "mentor_report"))
    expect(adminFlag?.reason).toContain("meeting link")

    const mentorReport = await request(`/messages/threads/${thread.id}/report`, mentor.user.id, {
      method: "POST",
      body: { reason: "This should not be allowed for the mentor." },
    })
    expect(mentorReport.status).toBe(403)
    expect((await errorBody(mentorReport)).error?.code).toBe("REPORT_NOT_ALLOWED")
  })

  it("expires signed feedback links after 24 hours", async () => {
    const learner = await createUser({ label: "feedback-learner", accountKind: "teen" })
    const mentor = await createMentor("Feedback Mentor")
    const guardian = await createUser({ label: "feedback-guardian", role: "guardian" })
    const match = await createMatch(learner.id, mentor.user.id)
    await createGuardianLink(guardian.id, learner.id)
    const review = await createReview({ match })

    const badDuration = await request(`/me/mentor/reviews/${review.id}/feedback`, mentor.user.id, {
      method: "POST",
      body: {
        file_name: "feedback.mp3",
        content_type: "audio/mpeg",
        data_base64: Buffer.from("audio").toString("base64"),
        duration_seconds: 301,
      },
    })
    expect(badDuration.status).toBe(400)
    expect((await errorBody(badDuration)).error?.code).toBe("FEEDBACK_TOO_LONG")

    const uploaded = await request(`/me/mentor/reviews/${review.id}/feedback`, mentor.user.id, {
      method: "POST",
      body: {
        file_name: "feedback.mp3",
        content_type: "audio/mpeg",
        data_base64: Buffer.from("fake audio bytes").toString("base64"),
        duration_seconds: 42,
      },
    })
    expect(uploaded.status).toBe(201)
    const uploadedBody = (await uploaded.json()) as { file: { id: string } }

    const link = await request(`/feedback/files/${uploadedBody.file.id}/link`, learner.id, { method: "POST" })
    expect(link.status).toBe(200)
    const linkBody = (await link.json()) as { url: string; expires_at: string }
    expect(new Date(linkBody.expires_at).getTime()).toBe(clock + DAY_MS)
    const url = new URL(linkBody.url)

    const guardianLink = await request(`/feedback/files/${uploadedBody.file.id}/link`, guardian.id, {
      method: "POST",
    })
    expect(guardianLink.status).toBe(200)

    const guardianReviews = await request(`/guardian/teens/${learner.id}/reviews`, guardian.id)
    expect(guardianReviews.status).toBe(200)
    const guardianReviewBody = (await guardianReviews.json()) as {
      reviews: readonly { feedback_files: readonly { id: string; playback_url: string }[] }[]
    }
    expect(guardianReviewBody.reviews[0]?.feedback_files[0]?.id).toBe(uploadedBody.file.id)
    expect(guardianReviewBody.reviews[0]?.feedback_files[0]?.playback_url).toContain("token=")

    const playback = await app.request(`${url.pathname}${url.search}`)
    expect(playback.status).toBe(200)
    expect(playback.headers.get("content-type")).toContain("audio/mpeg")
    expect(await playback.text()).toBe("fake audio bytes")

    clock += DAY_MS
    const expired = await app.request(`${url.pathname}${url.search}`)
    expect(expired.status).toBe(410)
  })

  it("blocks teen calls and requires guardian confirmation for a guardian request", async () => {
    const teen = await createUser({ label: "call-teen", accountKind: "teen" })
    const mentor = await createMentor("Call Mentor")
    const guardian = await createUser({ label: "call-guardian", role: "guardian" })
    await createMatch(teen.id, mentor.user.id)
    await createGuardianLink(guardian.id, teen.id)

    const slot = await request("/me/mentor/availability", mentor.user.id, {
      method: "POST",
      body: { starts_at: new Date(clock + DAY_MS).toISOString() },
    })
    expect(slot.status).toBe(201)
    const slotBody = (await slot.json()) as { slot: { id: string } }

    const teenBooking = await request("/me/calls", teen.id, {
      method: "POST",
      body: { availability_id: slotBody.slot.id },
    })
    expect(teenBooking.status).toBe(403)
    expect((await errorBody(teenBooking)).error?.code).toBe("TEEN_CALL_NOT_ALLOWED")

    const guardianBooking = await request(`/guardian/teens/${teen.id}/calls`, guardian.id, {
      method: "POST",
      body: { availability_id: slotBody.slot.id },
    })
    expect(guardianBooking.status).toBe(201)
    const guardianCall = (await guardianBooking.json()) as {
      call: { id: string; guardian_attending: boolean; status: string }
    }
    expect(guardianCall.call.guardian_attending).toBe(true)
    expect(guardianCall.call.status).toBe("requested")

    const guardianCalls = await request(`/guardian/teens/${teen.id}/calls`, guardian.id)
    expect(guardianCalls.status).toBe(200)
    const guardianCallsBody = (await guardianCalls.json()) as {
      calls: readonly { id: string; other_display_name: string }[]
    }
    expect(guardianCallsBody.calls[0]?.id).toBe(guardianCall.call.id)
    expect(guardianCallsBody.calls[0]?.other_display_name).toBe("Call Mentor")

    const unconfirmed = await request(`/me/calls/${guardianCall.call.id}`, mentor.user.id, {
      method: "PATCH",
      body: { meeting_link: "https://meet.example.com/weekly" },
    })
    expect(unconfirmed.status).toBe(400)
    expect((await errorBody(unconfirmed)).error?.code).toBe("GUARDIAN_CONFIRMATION_REQUIRED")

    const confirmed = await request(`/me/calls/${guardianCall.call.id}`, mentor.user.id, {
      method: "PATCH",
      body: { meeting_link: "https://meet.example.com/weekly", guardian_confirmed: true },
    })
    expect(confirmed.status).toBe(200)
    const confirmedBody = (await confirmed.json()) as {
      call: { status: string; meeting_link: string; guardian_confirmed_at: string | null }
    }
    expect(confirmedBody.call.status).toBe("scheduled")
    expect(confirmedBody.call.meeting_link).toBe("https://meet.example.com/weekly")
    expect(confirmedBody.call.guardian_confirmed_at).not.toBeNull()
  })

  it("books one adult call a month from mentor availability", async () => {
    const learner = await createUser({ label: "adult-caller" })
    const mentor = await createMentor("Adult Call Mentor")
    await createMatch(learner.id, mentor.user.id)

    const firstSlot = await request("/me/mentor/availability", mentor.user.id, {
      method: "POST",
      body: { starts_at: new Date(clock + DAY_MS).toISOString() },
    })
    const secondSlot = await request("/me/mentor/availability", mentor.user.id, {
      method: "POST",
      body: { starts_at: new Date(clock + 2 * DAY_MS).toISOString() },
    })
    expect(firstSlot.status).toBe(201)
    expect(secondSlot.status).toBe(201)
    const firstId = ((await firstSlot.json()) as { slot: { id: string } }).slot.id
    const secondId = ((await secondSlot.json()) as { slot: { id: string } }).slot.id

    const listed = await request("/me/calls", learner.id)
    expect(listed.status).toBe(200)
    const listedBody = (await listed.json()) as {
      availability: readonly { id: string }[]
      can_book: boolean
    }
    expect(listedBody.availability).toHaveLength(2)
    expect(listedBody.can_book).toBe(true)

    const first = await request("/me/calls", learner.id, {
      method: "POST",
      body: { availability_id: firstId },
    })
    expect(first.status).toBe(201)
    const mentorCalls = await request("/me/calls", mentor.user.id)
    expect(mentorCalls.status).toBe(200)
    const mentorCallsBody = (await mentorCalls.json()) as {
      calls: readonly { other_display_name?: string }[]
    }
    expect(mentorCallsBody.calls[0]?.other_display_name).toBe("adult-caller")
    const second = await request("/me/calls", learner.id, {
      method: "POST",
      body: { availability_id: secondId },
    })
    expect(second.status).toBe(409)
    expect((await errorBody(second)).error?.code).toBe("CALL_MONTHLY_LIMIT")

    const callId = ((await first.json()) as { call: { id: string } }).call.id
    const scheduled = await request(`/me/calls/${callId}`, mentor.user.id, {
      method: "PATCH",
      body: { meeting_link: "https://meet.example.com/monthly" },
    })
    expect(scheduled.status).toBe(200)
    const scheduledBody = (await scheduled.json()) as { call: { status: string } }
    expect(scheduledBody.call.status).toBe("scheduled")
  })

  it("flags a mentor after three late learner messages in a month", async () => {
    const learner = await createUser({ label: "late-learner" })
    const mentor = await createMentor("Late Mentor")
    const match = await createMatch(learner.id, mentor.user.id)
    const thread = await createThread(match)

    for (let index = 0; index < 3; index += 1) {
      await insertMessage({
        thread,
        senderUserId: learner.id,
        recipientUserId: mentor.user.id,
        body: `Late question ${index + 1}`,
        createdAt: new Date(clock),
      })
    }
    const answeredLearner = await createUser({ label: "answered-learner" })
    const answeredMatch = await createMatch(answeredLearner.id, mentor.user.id)
    const answeredThread = await createThread(answeredMatch)
    await insertMessage({
      thread: answeredThread,
      senderUserId: answeredLearner.id,
      recipientUserId: mentor.user.id,
      body: "Answered question",
      createdAt: new Date(clock),
    })
    await insertMessage({
      thread: answeredThread,
      senderUserId: mentor.user.id,
      recipientUserId: answeredLearner.id,
      body: "Answered within two days",
      createdAt: new Date(clock + 47 * HOUR_MS),
    })

    clock += 49 * HOUR_MS
    const result = await flagLateMentorReplies({ db: testDb.db, now: () => clock })
    expect(result.flagged).toBe(1)
    const [flag] = await testDb.db
      .select()
      .from(schema.adminFlags)
      .where(eq(schema.adminFlags.type, "mentor_late_replies"))
    expect(flag?.target_id).toContain(mentor.user.id)
    expect((flag?.details as { late_count?: number }).late_count).toBe(3)

    const again = await flagLateMentorReplies({ db: testDb.db, now: () => clock })
    expect(again.flagged).toBe(0)
    expect(
      await testDb.db.select().from(schema.adminFlags).where(eq(schema.adminFlags.type, "mentor_late_replies")),
    ).toHaveLength(1)
  })

  it("uses only ratings from the last 90 days and lets the learner rate a review", async () => {
    const learner = await createUser({ label: "rating-learner" })
    const mentor = await createMentor("Rating Mentor")
    const match = await createMatch(learner.id, mentor.user.id)
    const review = await createReview({ match })

    const rated = await request(`/me/learner/reviews/${review.id}/rating`, learner.id, {
      method: "POST",
      body: { score: 2, comment: "Clear feedback and a useful next step." },
    })
    expect(rated.status).toBe(201)
    const ratedBody = (await rated.json()) as { mentor_rating: number }
    expect(ratedBody.mentor_rating).toBe(2)

    const learnerReviews = await request("/me/learner/reviews", learner.id)
    expect(learnerReviews.status).toBe(200)
    const learnerReviewBody = (await learnerReviews.json()) as {
      reviews: readonly { id: string; can_rate: boolean; rating: { score: number } | null }[]
    }
    expect(learnerReviewBody.reviews[0]?.can_rate).toBe(false)
    expect(learnerReviewBody.reviews[0]?.rating?.score).toBe(2)

    await testDb.db.insert(schema.ratings).values([
      {
        match_id: match.id,
        learner_user_id: learner.id,
        mentor_user_id: mentor.user.id,
        score: 5,
        comment: "Old rating",
        created_at: new Date(clock - 100 * DAY_MS),
      },
      {
        match_id: match.id,
        learner_user_id: learner.id,
        mentor_user_id: mentor.user.id,
        score: 4,
        comment: "Recent rating",
        created_at: new Date(clock - 10 * DAY_MS),
      },
    ])
    const average = await recomputeMentorRating(testDb.db, mentor.user.id, new Date(clock))
    expect(average).toBe(3)

    const duplicate = await request(`/me/learner/reviews/${review.id}/rating`, learner.id, {
      method: "POST",
      body: { score: 5 },
    })
    expect(duplicate.status).toBe(409)

    const invalid = await request(`/me/learner/reviews/${review.id}/rating`, learner.id, {
      method: "POST",
      body: { score: 6 },
    })
    expect(invalid.status).toBe(400)
  })

  it("sends message digests at most once an hour", async () => {
    const learner = await createUser({ label: "digest-learner" })
    const mentor = await createMentor("Digest Mentor")
    const match = await createMatch(learner.id, mentor.user.id)
    const thread = await createThread(match)
    await insertMessage({
      thread,
      senderUserId: learner.id,
      recipientUserId: mentor.user.id,
      body: "First unread message",
      createdAt: new Date(clock),
    })

    const threads = await request("/me/messages/threads", mentor.user.id)
    expect(threads.status).toBe(200)
    const threadList = (await threads.json()) as {
      threads: readonly { id: string; unread_count: number }[]
    }
    expect(threadList.threads).toHaveLength(1)
    expect(threadList.threads[0]?.unread_count).toBe(1)

    const learnerThreads = await request("/me/messages/threads", learner.id)
    expect(((await learnerThreads.json()) as { threads: readonly unknown[] }).threads).toHaveLength(1)

    const first = await sendMessageDigests({
      db: testDb.db,
      mailer,
      now: () => clock,
      webUrl: "http://127.0.0.1:5173",
    })
    expect(first.sent).toBe(1)
    expect(mailer.sent).toHaveLength(1)

    clock += 30 * 60 * 1000
    await insertMessage({
      thread,
      senderUserId: learner.id,
      recipientUserId: mentor.user.id,
      body: "Second unread message",
      createdAt: new Date(clock),
    })
    const second = await sendMessageDigests({
      db: testDb.db,
      mailer,
      now: () => clock,
      webUrl: "http://127.0.0.1:5173",
    })
    expect(second.sent).toBe(0)
    expect(mailer.sent).toHaveLength(1)

    clock += 31 * 60 * 1000
    const third = await sendMessageDigests({
      db: testDb.db,
      mailer,
      now: () => clock,
      webUrl: "http://127.0.0.1:5173",
    })
    expect(third.sent).toBe(1)
    expect(mailer.sent).toHaveLength(2)
  })
})
