import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import type { CloudDatabase } from "../../src/db/index.js"
import { schema } from "../../src/db/schema.js"
import { createFeedbackFile } from "../../src/feedback.js"
import type { MentorDocumentStore } from "../../src/mentor-storage.js"

const DAY_MS = 24 * 60 * 60 * 1000

export interface ScenarioUserInput {
  readonly display_name?: string
  readonly email?: string
  readonly dob?: string
  readonly country?: string
  readonly tz?: string
  readonly image?: string | null
}

export interface ScenarioMentorInput {
  readonly display_name?: string
  readonly email?: string
  readonly teen_badge?: boolean
  readonly rating?: number
  readonly tz?: string
}

export interface ScenarioMessageInput {
  readonly sender: "teen" | "mentor"
  readonly body: string
}

export interface TeenScenarioInput {
  readonly label: string
  readonly teen?: ScenarioUserInput
  readonly guardian?: { readonly display_name?: string; readonly email?: string }
  readonly mentor?: ScenarioMentorInput
  readonly second_mentor?: ScenarioMentorInput
  readonly with_match?: boolean
  readonly with_thread?: boolean
  readonly messages?: readonly ScenarioMessageInput[]
  readonly with_review?: boolean
  readonly with_feedback?: boolean
  readonly with_availability?: boolean
  readonly with_call?: boolean
  readonly with_skill_record?: boolean
  readonly with_sessions?: number
}

export interface ScenarioUser {
  readonly id: string
  readonly email: string
  readonly display_name: string
  readonly token: string
}

export interface TeenScenario {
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

function slug(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)
}

async function createUser(
  db: CloudDatabase,
  input: {
    readonly label: string
    readonly role: "learner" | "guardian" | "mentor"
    readonly account_kind: "adult" | "teen"
    readonly display_name: string
    readonly email?: string
    readonly dob?: string
    readonly country?: string
    readonly tz?: string
    readonly image?: string | null
  },
): Promise<typeof schema.users.$inferSelect> {
  const id = randomUUID()
  const email = (input.email ?? `${input.label}-${id.slice(0, 8)}@example.com`).toLowerCase()
  const [user] = await db
    .insert(schema.users)
    .values({
      id,
      email,
      email_verified: true,
      display_name: input.display_name,
      dob: input.dob ?? (input.account_kind === "teen" ? "2010-01-01" : "1990-01-01"),
      account_kind: input.account_kind,
      status: "active",
      role: input.role,
      country: input.country ?? (input.account_kind === "teen" ? "Ibadan" : "US"),
      tz: input.tz ?? "UTC",
      image: input.image ?? null,
    })
    .returning()
  return user!
}

async function createToken(db: CloudDatabase, userId: string, nowMs: number): Promise<string> {
  const token = `e2e-session-${randomUUID()}`
  await db.insert(schema.authSessions).values({
    user_id: userId,
    token,
    expires_at: new Date(nowMs + 7 * DAY_MS),
  })
  return token
}

async function createMentor(
  db: CloudDatabase,
  input: {
    readonly label: string
    readonly display_name: string
    readonly email?: string
    readonly teen_badge: boolean
    readonly rating: number
    readonly tz?: string
  },
): Promise<typeof schema.users.$inferSelect> {
  const user = await createUser(db, {
    label: input.label,
    role: "mentor",
    account_kind: "adult",
    display_name: input.display_name,
    email: input.email,
    tz: input.tz ?? "UTC",
  })
  await db.insert(schema.mentors).values({
    user_id: user.id,
    status: "active",
    capacity: 20,
    teen_badge: input.teen_badge,
    stacks: ["typescript"],
    tz: input.tz ?? "UTC",
    rating: input.rating,
  })
  return user
}

export async function seedTeenScenario(input: {
  readonly db: CloudDatabase
  readonly store: MentorDocumentStore
  readonly nowMs: number
  readonly input: TeenScenarioInput
}): Promise<TeenScenario> {
  const { db, store, nowMs } = input
  const nowDate = new Date(nowMs)
  const label = input.input.label

  const teenUser = await createUser(db, {
    label: `${slug(label)}-teen`,
    role: "learner",
    account_kind: "teen",
    display_name: input.input.teen?.display_name ?? "Tomi Teen",
    email: input.input.teen?.email,
    dob: input.input.teen?.dob,
    country: input.input.teen?.country,
    tz: input.input.teen?.tz,
    image: input.input.teen?.image,
  })
  const guardianUser = await createUser(db, {
    label: `${slug(label)}-guardian`,
    role: "guardian",
    account_kind: "adult",
    display_name: input.input.guardian?.display_name ?? "Grace Guardian",
    email: input.input.guardian?.email,
  })
  const mentorUser = await createMentor(db, {
    label: `${slug(label)}-mentor`,
    display_name: input.input.mentor?.display_name ?? "Mentor Mo",
    email: input.input.mentor?.email,
    teen_badge: input.input.mentor?.teen_badge ?? true,
    rating: input.input.mentor?.rating ?? 4.8,
    tz: input.input.mentor?.tz,
  })
  const secondMentorUser = input.input.second_mentor
    ? await createMentor(db, {
        label: `${slug(label)}-second-mentor`,
        display_name: input.input.second_mentor.display_name ?? "Second Mentor",
        email: input.input.second_mentor.email,
        teen_badge: input.input.second_mentor.teen_badge ?? false,
        rating: input.input.second_mentor.rating ?? 4.5,
        tz: input.input.second_mentor.tz,
      })
    : null

  await db.insert(schema.guardians).values({
    guardian_user_id: guardianUser.id,
    email: guardianUser.email,
    teen_user_id: teenUser.id,
    approved_at: nowDate,
  })

  const withMatch = input.input.with_match ?? true
  let matchId: string | null = null
  let threadId: string | null = null
  let reviewId: string | null = null
  let feedbackFileId: string | null = null
  let availabilityId: string | null = null
  let callId: string | null = null
  const sessionIds: string[] = []

  if (withMatch) {
    const [match] = await db
      .insert(schema.matches)
      .values({
        learner_user_id: teenUser.id,
        mentor_user_id: mentorUser.id,
        status: "active",
        matched_at: new Date(nowMs - 20 * DAY_MS),
      })
      .returning()
    matchId = match!.id
  }

  if (withMatch && (input.input.with_thread ?? true)) {
    const [thread] = await db
      .insert(schema.messageThreads)
      .values({
        match_id: matchId!,
        learner_user_id: teenUser.id,
        mentor_user_id: mentorUser.id,
        created_at: nowDate,
      })
      .returning()
    threadId = thread!.id
    const messages = input.input.messages ?? [
      { sender: "teen" as const, body: "Can we review my loops?" },
      { sender: "mentor" as const, body: "Yes. Start with the test command." },
    ]
    for (const [index, message] of messages.entries()) {
      await db.insert(schema.messages).values({
        thread_id: threadId,
        sender_user_id: message.sender === "teen" ? teenUser.id : mentorUser.id,
        recipient_user_id: message.sender === "teen" ? mentorUser.id : teenUser.id,
        body: message.body,
        created_at: new Date(nowMs + index),
      })
    }
  }

  if (withMatch && input.input.with_review) {
    const [reviewSession] = await db
      .insert(schema.sessions)
      .values({
        user_id: teenUser.id,
        source: "terminal",
        project_title: "Teen Review Project",
        model: "google/gemini-2.5-pro",
        status: "graded",
        tier: "subscriber",
        graded_at: nowDate,
        created_at: nowDate,
      })
      .returning()
    await db.insert(schema.sessionRecords).values({
      session_id: reviewSession!.id,
      redacted_json: {
        records: [
          {
            type: "prompt",
            text: "Review the loop and name the exact test command.",
            files: [],
          },
        ],
      },
      created_at: nowDate,
    })
    const [reviewGrade] = await db
      .insert(schema.grades)
      .values({
        session_id: reviewSession!.id,
        prompt_index: 0,
        scores: { goal: 1, context: 1, constraints: 1, verification: 1, steps: 1 },
        reasons: {
          goal: "Goal.",
          context: "Context.",
          constraints: "Constraints.",
          verification: "Verification.",
          steps: "Steps.",
        },
        total: 5,
        improved_prompt: "Name the test command and the expected result.",
        confidence: 0.5,
        model_used: "google/gemini-4-argon",
        created_at: nowDate,
      })
      .returning()
    const [review] = await db
      .insert(schema.reviews)
      .values({
        match_id: matchId!,
        reviewer_user_id: mentorUser.id,
        learner_user_id: teenUser.id,
        week_key: new Date(nowMs - 7 * DAY_MS).toISOString().slice(0, 10),
        status: "submitted",
        grade_ids: [reviewGrade!.id],
        feedback: "Clear progress. Keep naming the exact test command.",
        due_at: new Date(nowMs - DAY_MS),
        submitted_at: nowDate,
        created_at: nowDate,
      })
      .returning()
    reviewId = review!.id
    if (input.input.with_feedback) {
      const file = await createFeedbackFile(
        { db, store, now: () => nowMs },
        {
          reviewId: review!.id,
          uploaderUserId: mentorUser.id,
          fileName: "Weekly feedback.mp3",
          contentType: "audio/mpeg",
          dataBase64: Buffer.from("ID3-e2e-feedback").toString("base64"),
          durationSeconds: 30,
        },
      )
      feedbackFileId = file.id
    }
  }

  if (withMatch && (input.input.with_availability || input.input.with_call)) {
    const startsAt = new Date(nowMs + 2 * DAY_MS)
    const [slot] = await db
      .insert(schema.mentorAvailability)
      .values({
        mentor_user_id: mentorUser.id,
        starts_at: startsAt,
        ends_at: new Date(startsAt.getTime() + 30 * 60 * 1000),
        created_at: nowDate,
      })
      .returning()
    availabilityId = slot!.id
    if (input.input.with_call) {
      const [call] = await db
        .insert(schema.calls)
        .values({
          match_id: matchId!,
          mentor_availability_id: slot!.id,
          requested_by_user_id: guardianUser.id,
          guardian_attending: true,
          status: "requested",
          duration_minutes: 30,
          scheduled_for: startsAt,
          created_at: nowDate,
        })
        .returning()
      callId = call!.id
    }
  }

  if (input.input.with_skill_record) {
    await db.insert(schema.skillRecords).values({
      user_id: teenUser.id,
      is_public: true,
      public_slug: `teen-skill-${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      visible_sections: ["graded_sessions"],
      project_overrides: {},
      created_at: nowDate,
    })
  }

  for (let index = 0; index < (input.input.with_sessions ?? 0); index += 1) {
    const [session] = await db
      .insert(schema.sessions)
      .values({
        user_id: teenUser.id,
        source: "terminal",
        project_title: `Teen Project ${index + 1}`,
        model: "google/gemini-2.5-pro",
        status: "graded",
        tier: "subscriber",
        graded_at: new Date(nowMs - DAY_MS),
        created_at: new Date(nowMs - DAY_MS),
      })
      .returning()
    sessionIds.push(session!.id)
  }

  const [skillRecord] = await db
    .select()
    .from(schema.skillRecords)
    .where(eq(schema.skillRecords.user_id, teenUser.id))

  return {
    teen: {
      id: teenUser.id,
      email: teenUser.email,
      display_name: teenUser.display_name,
      dob: teenUser.dob,
      country: teenUser.country,
      tz: teenUser.tz,
      image: teenUser.image,
      token: await createToken(db, teenUser.id, nowMs),
    },
    guardian: {
      id: guardianUser.id,
      email: guardianUser.email,
      display_name: guardianUser.display_name,
      token: await createToken(db, guardianUser.id, nowMs),
    },
    mentor: {
      id: mentorUser.id,
      email: mentorUser.email,
      display_name: mentorUser.display_name,
      token: await createToken(db, mentorUser.id, nowMs),
    },
    second_mentor: secondMentorUser
      ? {
          id: secondMentorUser.id,
          email: secondMentorUser.email,
          display_name: secondMentorUser.display_name,
          token: await createToken(db, secondMentorUser.id, nowMs),
        }
      : null,
    match_id: matchId,
    thread_id: threadId,
    review_id: reviewId,
    feedback_file_id: feedbackFileId,
    availability_id: availabilityId,
    call_id: callId,
    skill_record: skillRecord
      ? { id: skillRecord.id, slug: skillRecord.public_slug ?? "" }
      : null,
    session_ids: sessionIds,
  }
}

export async function seedTrainingExportScenario(input: {
  readonly db: CloudDatabase
  readonly nowMs: number
  readonly teenEmail: string
  readonly teenDisplayName: string
}): Promise<{ readonly adultSessionId: string; readonly teenSessionId: string }> {
  const adult = await createUser(input.db, {
    label: "export-adult",
    role: "learner",
    account_kind: "adult",
    display_name: "Adult Export",
  })
  const teen = await createUser(input.db, {
    label: "export-teen",
    role: "learner",
    account_kind: "teen",
    display_name: input.teenDisplayName,
    email: input.teenEmail,
  })
  const reviewer = await createUser(input.db, {
    label: "export-reviewer",
    role: "mentor",
    account_kind: "adult",
    display_name: "Export Reviewer",
  })
  const nowDate = new Date(input.nowMs)

  async function seedCorrection(
    learnerUserId: string,
    prompt: string,
  ): Promise<string> {
    const [session] = await input.db
      .insert(schema.sessions)
      .values({
        user_id: learnerUserId,
        source: "terminal",
        project_title: prompt,
        model: "google/gemini-2.5-pro",
        status: "graded",
        tier: "subscriber",
        graded_at: nowDate,
        created_at: nowDate,
      })
      .returning()
    await input.db.insert(schema.sessionRecords).values({
      session_id: session!.id,
      redacted_json: {
        records: [{ type: "prompt", text: prompt, files: [] }],
      },
      created_at: nowDate,
    })
    const [grade] = await input.db
      .insert(schema.grades)
      .values({
        session_id: session!.id,
        prompt_index: 0,
        scores: { goal: 1, context: 1, constraints: 1, verification: 1, steps: 1 },
        reasons: {
          goal: "Goal.",
          context: "Context.",
          constraints: "Constraints.",
          verification: "Verification.",
          steps: "Steps.",
        },
        total: 5,
        improved_prompt: "Improve the prompt.",
        confidence: 0.5,
        model_used: "google/gemini-4-argon",
        created_at: nowDate,
      })
      .returning()
    await input.db.insert(schema.corrections).values({
      grade_id: grade!.id,
      reviewer_user_id: reviewer.id,
      original_scores: grade!.scores,
      scores: { goal: 2, context: 2, constraints: 2, verification: 2, steps: 2 },
      feedback: "Tighten the verification step.",
      created_at: nowDate,
    })
    return session!.id
  }

  const adultSessionId = await seedCorrection(adult.id, "adult export prompt")
  const teenSessionId = await seedCorrection(teen.id, "teen secret export prompt")
  return { adultSessionId, teenSessionId }
}
