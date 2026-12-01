import { BRAND_COLOURS, BRAND_FONTS, BRAND_RADIUS } from "@pendix/shared/brand"
import { RUBRIC, RUBRIC_CRITERIA, type PromptReasons, type PromptScores } from "@pendix/shared/rubric"
import {
  SKILL_RECORD_DEFAULT_SECTIONS,
  SKILL_RECORD_FOOTER,
  SKILL_RECORD_SECTION_LABELS,
  SKILL_RECORD_SECTIONS,
  type SkillRecordSection,
} from "@pendix/shared/skill-record"
import crypto from "node:crypto"
import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm"
import {
  signToken,
  verifySignedToken,
  type SkillRecordApprovalTokenPayload,
} from "./auth.js"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"
import { buildSkillRecordApprovalEmail, type Mailer } from "./mailer.js"
import { promptTextFromRecord } from "./mentor-reviews.js"

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS
const TREND_WEEKS = 12
const SKILL_RECORD_APPROVAL_TTL_MS = 7 * DAY_MS
const SLUG_BYTES = 12

export interface SkillRecordWeek {
  readonly week_start: string
  readonly prompt_score: number | null
  readonly understanding_score: number | null
  readonly sessions: number
}

export interface SkillRecordPrompt {
  readonly prompt_index: number
  readonly text: string
  readonly scores: PromptScores
  readonly reasons: PromptReasons
  readonly total: number
  readonly improved_prompt: string
}

export interface SkillRecordSession {
  readonly session_id: string
  readonly project_title: string
  readonly public_title: string
  readonly hidden: boolean
  readonly graded_at: string
  readonly week_start: string
  readonly average_score: number | null
  readonly understanding_score: number | null
  readonly understanding_reason: string | null
  readonly prompts: readonly SkillRecordPrompt[]
}

export interface SkillRecordAssessment {
  readonly id: string
  readonly week_key: string | null
  readonly status: string
  readonly total_score: number | null
  readonly submitted_at: string | null
}

export interface SkillRecordEndorsement {
  readonly id: string
  readonly mentor_user_id: string
  readonly mentor_name: string
  readonly body: string
  readonly approved_at: string | null
  readonly created_at: string
}

export interface SkillRecordData {
  readonly user: {
    readonly id: string
    readonly display_name: string
    readonly account_kind: string
  }
  readonly record: typeof schema.skillRecords.$inferSelect
  readonly weeks: readonly SkillRecordWeek[]
  readonly sessions: readonly SkillRecordSession[]
  readonly assessments: readonly SkillRecordAssessment[]
  readonly endorsements: readonly SkillRecordEndorsement[]
  readonly total_graded_sessions: number
  readonly public_graded_sessions: number
}

function isSection(value: unknown): value is SkillRecordSection {
  return typeof value === "string" && (SKILL_RECORD_SECTIONS as readonly string[]).includes(value)
}

export function normalizeSections(raw: unknown): SkillRecordSection[] {
  if (!Array.isArray(raw)) return [...SKILL_RECORD_DEFAULT_SECTIONS]
  const seen = new Set<SkillRecordSection>()
  for (const value of raw) {
    if (isSection(value) && !seen.has(value)) seen.add(value)
  }
  return [...seen]
}

function normalizeOverrides(raw: unknown): Record<string, { title?: string; hidden?: boolean }> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const output: Record<string, { title?: string; hidden?: boolean }> = {}
  for (const [sessionId, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue
    const item = value as { title?: unknown; hidden?: unknown }
    const title = typeof item.title === "string" ? item.title.trim().slice(0, 120) : undefined
    const hidden = item.hidden === true
    if (title || hidden) output[sessionId] = { ...(title ? { title } : {}), ...(hidden ? { hidden } : {}) }
  }
  return output
}

export async function ensureSkillRecord(
  db: CloudDatabase,
  userId: string,
): Promise<typeof schema.skillRecords.$inferSelect> {
  const [existing] = await db
    .select()
    .from(schema.skillRecords)
    .where(eq(schema.skillRecords.user_id, userId))
  if (existing) return existing
  const [created] = await db
    .insert(schema.skillRecords)
    .values({
      user_id: userId,
      is_public: false,
      visible_sections: [...SKILL_RECORD_DEFAULT_SECTIONS],
      project_overrides: {},
    })
    .onConflictDoNothing()
    .returning()
  if (created) return created
  const [fallback] = await db
    .select()
    .from(schema.skillRecords)
    .where(eq(schema.skillRecords.user_id, userId))
  if (!fallback) throw new AppError(500, "SKILL_RECORD_CREATE_FAILED", "Could not create the skill record.")
  return fallback
}

function utcWeekStart(date: Date): Date {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = copy.getUTCDay()
  copy.setUTCDate(copy.getUTCDate() - (day === 0 ? 6 : day - 1))
  return copy
}

function roundOne(value: number): number {
  return Math.round(value * 10) / 10
}

export function buildWeeklyTrend(
  sessions: readonly SkillRecordSession[],
  now: Date,
): SkillRecordWeek[] {
  const currentWeek = utcWeekStart(now)
  const weeks: SkillRecordWeek[] = []
  for (let index = TREND_WEEKS - 1; index >= 0; index -= 1) {
    const weekStart = new Date(currentWeek.getTime() - index * WEEK_MS)
    const weekStartKey = weekStart.toISOString().slice(0, 10)
    const weekEnd = new Date(weekStart.getTime() + WEEK_MS)
    const bucket = sessions.filter((session) => {
      const graded = new Date(session.graded_at)
      return graded >= weekStart && graded < weekEnd
    })
    const promptScores = bucket.flatMap((session) => session.prompts.map((prompt) => prompt.total))
    const understandingScores = bucket
      .map((session) => session.understanding_score)
      .filter((value): value is number => typeof value === "number")
    weeks.push({
      week_start: weekStartKey,
      prompt_score:
        promptScores.length === 0
          ? null
          : roundOne(promptScores.reduce((sum, value) => sum + value, 0) / promptScores.length),
      understanding_score:
        understandingScores.length === 0
          ? null
          : roundOne(
              understandingScores.reduce((sum, value) => sum + value, 0) /
                understandingScores.length,
            ),
      sessions: bucket.length,
    })
  }
  return weeks
}

export async function getSkillRecordData(
  db: CloudDatabase,
  userId: string,
  now: Date,
): Promise<SkillRecordData> {
  const record = await ensureSkillRecord(db, userId)
  const [user] = await db
    .select({
      id: schema.users.id,
      display_name: schema.users.display_name,
      account_kind: schema.users.account_kind,
    })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
  if (!user) throw new AppError(404, "USER_NOT_FOUND", "User not found.")

  const sessions = await db
    .select()
    .from(schema.sessions)
    .where(and(eq(schema.sessions.user_id, userId), eq(schema.sessions.status, "graded")))
    .orderBy(desc(schema.sessions.graded_at), desc(schema.sessions.created_at))
  const sessionIds = sessions.map((session) => session.id)
  const [records, grades, understanding] = sessionIds.length
    ? await Promise.all([
        db
          .select()
          .from(schema.sessionRecords)
          .where(inArray(schema.sessionRecords.session_id, sessionIds)),
        db
          .select()
          .from(schema.grades)
          .where(inArray(schema.grades.session_id, sessionIds))
          .orderBy(asc(schema.grades.prompt_index)),
        db
          .select()
          .from(schema.understandingScores)
          .where(inArray(schema.understandingScores.session_id, sessionIds)),
      ])
    : [[], [], []]
  const recordBySession = new Map(records.map((row) => [row.session_id, row.redacted_json]))
  const understandingBySession = new Map(understanding.map((row) => [row.session_id, row]))
  const gradesBySession = new Map<string, (typeof schema.grades.$inferSelect)[]>()
  for (const grade of grades) {
    const list = gradesBySession.get(grade.session_id) ?? []
    list.push(grade)
    gradesBySession.set(grade.session_id, list)
  }
  const overrides = normalizeOverrides(record.project_overrides)
  const skillSessions: SkillRecordSession[] = sessions.map((session) => {
    const sessionGrades = gradesBySession.get(session.id) ?? []
    const gradedAt = session.graded_at ?? session.created_at
    const prompts = sessionGrades.map((grade) => ({
      prompt_index: grade.prompt_index,
      text: promptTextFromRecord(recordBySession.get(session.id), grade.prompt_index),
      scores: grade.scores as PromptScores,
      reasons: grade.reasons as PromptReasons,
      total: grade.total,
      improved_prompt: grade.improved_prompt,
    }))
    const average =
      prompts.length === 0 ? null : roundOne(prompts.reduce((sum, prompt) => sum + prompt.total, 0) / prompts.length)
    const understandingRow = understandingBySession.get(session.id)
    const override = overrides[session.id]
    return {
      session_id: session.id,
      project_title: session.project_title,
      public_title: override?.title || session.project_title,
      hidden: override?.hidden === true,
      graded_at: gradedAt.toISOString(),
      week_start: utcWeekStart(gradedAt).toISOString().slice(0, 10),
      average_score: average,
      understanding_score: understandingRow?.score ?? null,
      understanding_reason: understandingRow?.reason ?? null,
      prompts,
    }
  })
  const visibleSessions = skillSessions.filter((session) => !session.hidden)

  const assessments = await db
    .select()
    .from(schema.assessments)
    .where(
      and(
        eq(schema.assessments.user_id, userId),
        inArray(schema.assessments.status, ["submitted", "graded"]),
      ),
    )
    .orderBy(desc(schema.assessments.week_key), desc(schema.assessments.created_at))
  const endorsementRows = await db
    .select({
      endorsement: schema.endorsements,
      mentor_name: schema.users.display_name,
    })
    .from(schema.endorsements)
    .innerJoin(schema.users, eq(schema.endorsements.mentor_user_id, schema.users.id))
    .where(eq(schema.endorsements.skill_record_id, record.id))
    .orderBy(desc(schema.endorsements.created_at))

  return {
    user,
    record,
    weeks: buildWeeklyTrend(visibleSessions, now),
    sessions: skillSessions,
    assessments: assessments.map((assessment) => ({
      id: assessment.id,
      week_key: assessment.week_key,
      status: assessment.status,
      total_score: assessment.total_score,
      submitted_at: assessment.submitted_at ? assessment.submitted_at.toISOString() : null,
    })),
    endorsements: endorsementRows.map((row) => ({
      id: row.endorsement.id,
      mentor_user_id: row.endorsement.mentor_user_id,
      mentor_name: row.mentor_name,
      body: row.endorsement.body,
      approved_at: row.endorsement.approved_at ? row.endorsement.approved_at.toISOString() : null,
      created_at: row.endorsement.created_at.toISOString(),
    })),
    total_graded_sessions: skillSessions.length,
    public_graded_sessions: visibleSessions.length,
  }
}

export async function getPublicSkillRecord(
  db: CloudDatabase,
  slug: string,
  now: Date,
): Promise<SkillRecordData | null> {
  const [record] = await db
    .select()
    .from(schema.skillRecords)
    .where(and(eq(schema.skillRecords.public_slug, slug), eq(schema.skillRecords.is_public, true)))
  if (!record) return null
  const [user] = await db
    .select({ account_kind: schema.users.account_kind })
    .from(schema.users)
    .where(eq(schema.users.id, record.user_id))
  if (!user) return null
  if (user.account_kind === "teen" && !record.guardian_approved_at) return null
  return getSkillRecordData(db, record.user_id, now)
}

export async function updateSkillRecordSettings(input: {
  readonly db: CloudDatabase
  readonly userId: string
  readonly visibleSections?: readonly string[]
  readonly projectOverrides?: Readonly<Record<string, { readonly title?: string; readonly hidden?: boolean }>>
}): Promise<typeof schema.skillRecords.$inferSelect> {
  const record = await ensureSkillRecord(input.db, input.userId)
  const updates: Partial<typeof schema.skillRecords.$inferInsert> = {}
  if (input.visibleSections !== undefined) {
    updates.visible_sections = normalizeSections(input.visibleSections)
  }
  if (input.projectOverrides !== undefined) {
    const ownedSessions = await input.db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(eq(schema.sessions.user_id, input.userId))
    const owned = new Set(ownedSessions.map((session) => session.id))
    for (const sessionId of Object.keys(input.projectOverrides)) {
      if (!owned.has(sessionId)) {
        throw new AppError(400, "INVALID_PROJECT_OVERRIDE", "That project does not belong to this learner.")
      }
    }
    const normalized = normalizeOverrides(input.projectOverrides)
    updates.project_overrides = normalized
  }
  if (Object.keys(updates).length === 0) return record
  const [updated] = await input.db
    .update(schema.skillRecords)
    .set(updates)
    .where(eq(schema.skillRecords.id, record.id))
    .returning()
  return updated ?? record
}

export async function publishSkillRecord(input: {
  readonly db: CloudDatabase
  readonly userId: string
  readonly mailer?: Mailer
  readonly authSecret: string
  readonly webUrl: string
  readonly now: Date
}): Promise<typeof schema.skillRecords.$inferSelect> {
  const record = await ensureSkillRecord(input.db, input.userId)
  if (record.is_public && record.public_slug) return record
  const [user] = await input.db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, input.userId))
  if (!user) throw new AppError(404, "USER_NOT_FOUND", "User not found.")

  let slug = ""
  for (let attempt = 0; attempt < 5 && !slug; attempt += 1) {
    const candidate = crypto.randomBytes(SLUG_BYTES).toString("hex")
    const [existing] = await input.db
      .select({ id: schema.skillRecords.id })
      .from(schema.skillRecords)
      .where(eq(schema.skillRecords.public_slug, candidate))
    if (!existing) slug = candidate
  }
  if (!slug) throw new AppError(500, "SKILL_RECORD_SLUG_FAILED", "Could not create a public link.")

  if (user.account_kind === "teen") {
    const [guardian] = await input.db
      .select()
      .from(schema.guardians)
      .where(
        and(
          eq(schema.guardians.teen_user_id, input.userId),
          isNotNull(schema.guardians.approved_at),
        ),
      )
    const guardianRow = guardian ?? null
    if (!guardianRow || !guardianRow.approved_at) {
      throw new AppError(400, "GUARDIAN_REQUIRED", "A guardian must approve a public skill record for a teen.")
    }
    const token = signToken(
      {
        kind: "skill_record_approval",
        skillRecordId: record.id,
        teenUserId: input.userId,
        guardianUserId: guardianRow.guardian_user_id,
        publicSlug: slug,
        exp: input.now.getTime() + SKILL_RECORD_APPROVAL_TTL_MS,
      } satisfies SkillRecordApprovalTokenPayload,
      input.authSecret,
    )
    if (input.mailer) {
      await input.mailer.send(
        buildSkillRecordApprovalEmail({
          to: guardianRow.email,
          teenName: user.display_name,
          approvalUrl: `${input.webUrl.replace(/\/$/, "")}/guardian/skill-record?token=${encodeURIComponent(token)}`,
        }),
      )
    }
  }

  const [updated] = await input.db
    .update(schema.skillRecords)
    .set({
      is_public: true,
      public_slug: slug,
      guardian_approved_at: null,
    })
    .where(eq(schema.skillRecords.id, record.id))
    .returning()
  return updated!
}

export async function revokeSkillRecord(
  db: CloudDatabase,
  userId: string,
): Promise<typeof schema.skillRecords.$inferSelect> {
  const record = await ensureSkillRecord(db, userId)
  const [updated] = await db
    .update(schema.skillRecords)
    .set({ is_public: false, public_slug: null, guardian_approved_at: null })
    .where(eq(schema.skillRecords.id, record.id))
    .returning()
  return updated ?? record
}

export async function createEndorsement(input: {
  readonly db: CloudDatabase
  readonly mentorUserId: string
  readonly learnerUserId: string
  readonly body: string
  readonly now: Date
}): Promise<typeof schema.endorsements.$inferSelect> {
  const [match] = await input.db
    .select({ id: schema.matches.id })
    .from(schema.matches)
    .where(
      and(
        eq(schema.matches.mentor_user_id, input.mentorUserId),
        eq(schema.matches.learner_user_id, input.learnerUserId),
        eq(schema.matches.status, "active"),
      ),
    )
  if (!match) throw new AppError(403, "NOT_YOUR_LEARNER", "You can only endorse your own learners.")
  const body = input.body.trim()
  if (body.length < 10) {
    throw new AppError(400, "ENDORSEMENT_TOO_SHORT", "Write at least 10 characters.")
  }
  if (body.length > 1000) {
    throw new AppError(400, "ENDORSEMENT_TOO_LONG", "Keep the endorsement under 1000 characters.")
  }
  const record = await ensureSkillRecord(input.db, input.learnerUserId)
  const [endorsement] = await input.db
    .insert(schema.endorsements)
    .values({
      skill_record_id: record.id,
      mentor_user_id: input.mentorUserId,
      body,
      created_at: input.now,
    })
    .returning()
  return endorsement!
}

export async function approveEndorsement(input: {
  readonly db: CloudDatabase
  readonly userId: string
  readonly endorsementId: string
  readonly now: Date
}): Promise<typeof schema.endorsements.$inferSelect> {
  const [row] = await input.db
    .select({ endorsement: schema.endorsements, record: schema.skillRecords })
    .from(schema.endorsements)
    .innerJoin(schema.skillRecords, eq(schema.endorsements.skill_record_id, schema.skillRecords.id))
    .where(
      and(
        eq(schema.endorsements.id, input.endorsementId),
        eq(schema.skillRecords.user_id, input.userId),
      ),
    )
  if (!row) throw new AppError(404, "ENDORSEMENT_NOT_FOUND", "Endorsement not found.")
  const [updated] = await input.db
    .update(schema.endorsements)
    .set({ approved_at: row.endorsement.approved_at ?? input.now })
    .where(eq(schema.endorsements.id, row.endorsement.id))
    .returning()
  return updated!
}

export async function guardSkillRecordApproval(
  db: CloudDatabase,
  token: string,
  authSecret: string,
  now: Date,
): Promise<{
  readonly record: typeof schema.skillRecords.$inferSelect
  readonly teen: typeof schema.users.$inferSelect
}> {
  const verified = verifySignedToken<SkillRecordApprovalTokenPayload>(
    token,
    "skill_record_approval",
    authSecret,
  )
  if (verified.status === "invalid") {
    throw new AppError(400, "INVALID_SKILL_RECORD_LINK", "This approval link is not valid.")
  }
  if (now.getTime() > verified.payload.exp) {
    throw new AppError(410, "SKILL_RECORD_LINK_EXPIRED", "This approval link has expired.")
  }
  const [record] = await db
    .select()
    .from(schema.skillRecords)
    .where(eq(schema.skillRecords.id, verified.payload.skillRecordId))
  if (
    !record ||
    !record.is_public ||
    record.public_slug !== verified.payload.publicSlug ||
    record.user_id !== verified.payload.teenUserId
  ) {
    throw new AppError(404, "SKILL_RECORD_NOT_FOUND", "Skill record not found.")
  }
  const [teen] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, verified.payload.teenUserId))
  if (!teen || teen.account_kind !== "teen") {
    throw new AppError(404, "SKILL_RECORD_NOT_FOUND", "Skill record not found.")
  }
  const [guardian] = await db
    .select()
    .from(schema.guardians)
    .where(
      and(
        eq(schema.guardians.teen_user_id, teen.id),
        isNotNull(schema.guardians.approved_at),
        verified.payload.guardianUserId
          ? eq(schema.guardians.guardian_user_id, verified.payload.guardianUserId)
          : undefined,
      ),
    )
  if (!guardian || !guardian.approved_at) {
    throw new AppError(403, "GUARDIAN_REQUIRED", "A guardian must approve this link.")
  }
  return { record, teen }
}

export async function approveSkillRecord(
  db: CloudDatabase,
  recordId: string,
  now: Date,
): Promise<void> {
  await db
    .update(schema.skillRecords)
    .set({ guardian_approved_at: now })
    .where(eq(schema.skillRecords.id, recordId))
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function escapeXml(value: string): string {
  return escapeHtml(value)
}

function barHeight(value: number | null, max = 10): number {
  if (value === null) return 2
  return Math.max(6, Math.round((Math.min(value, max) / max) * 100))
}

function renderBarChart(
  weeks: readonly SkillRecordWeek[],
  key: "prompt_score" | "understanding_score",
  label: string,
): string {
  const bars = weeks
    .map((week) => {
      const value = week[key]
      const height = barHeight(value)
      const title = value === null ? "No score" : `${value}/10`
      const weekLabel = week.week_start.slice(5)
      const anchor =
        key === "prompt_score" && week.sessions > 0
          ? ` href="#week-${week.week_start}"`
          : ""
      return `<a class="bar-column"${anchor} title="Week of ${escapeHtml(week.week_start)}: ${escapeHtml(title)}">
        <span class="bar-value">${value === null ? "" : escapeHtml(String(value))}</span>
        <span class="bar ${value === null ? "bar-empty" : ""}" style="height:${height}%"></span>
        <span class="bar-label">${escapeHtml(weekLabel)}</span>
      </a>`
    })
    .join("")
  return `<div class="chart" role="img" aria-label="${escapeHtml(label)} for the last ${weeks.length} weeks">${bars}</div>`
}

function renderPromptEvidence(sessions: readonly SkillRecordSession[]): string {
  const weeks = new Map<string, SkillRecordSession[]>()
  for (const session of sessions) {
    const list = weeks.get(session.week_start) ?? []
    list.push(session)
    weeks.set(session.week_start, list)
  }
  const blocks = [...weeks.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([weekStart, weekSessions]) => {
      const sessionBlocks = weekSessions
        .map((session) => {
          const prompts = session.prompts
            .map(
              (prompt) => `<div class="evidence-prompt">
                <p class="evidence-text">${escapeHtml(prompt.text)}</p>
                <p class="evidence-score">${prompt.total}/10</p>
                <p class="evidence-improved"><span>Improved prompt</span> ${escapeHtml(prompt.improved_prompt)}</p>
              </div>`,
            )
            .join("")
          return `<article class="evidence-session">
            <h4>${escapeHtml(session.public_title)}</h4>
            <p class="meta">${escapeHtml(session.graded_at.slice(0, 10))}${session.average_score === null ? "" : ` · ${session.average_score}/10 prompt average`}</p>
            ${prompts}
          </article>`
        })
        .join("")
      return `<section class="evidence-week" id="week-${escapeHtml(weekStart)}">
        <h3>Week of ${escapeHtml(weekStart)}</h3>
        ${sessionBlocks}
      </section>`
    })
    .join("")
  return `<div class="evidence">${blocks}</div>`
}

export function buildPublicSkillRecordHtml(
  data: SkillRecordData,
  webUrl: string,
): string {
  const base = webUrl.replace(/\/$/, "")
  const slug = data.record.public_slug ?? ""
  const publicUrl = `${base}/public/skill/${slug}`
  const ogImage = `${base}/public/skill/${slug}/og.svg`
  const visible = new Set(normalizeSections(data.record.visible_sections))
  const sessions = data.sessions.filter((session) => !session.hidden)
  const approvedEndorsements = data.endorsements.filter((endorsement) => endorsement.approved_at !== null)
  const sections: string[] = []

  if (visible.has("prompt_trend")) {
    sections.push(`<section>
      <h2>${SKILL_RECORD_SECTION_LABELS.prompt_trend}</h2>
      ${renderBarChart(data.weeks, "prompt_score", "Prompt score by week")}
      ${renderPromptEvidence(sessions)}
    </section>`)
  }
  if (visible.has("understanding_trend")) {
    sections.push(`<section>
      <h2>${SKILL_RECORD_SECTION_LABELS.understanding_trend}</h2>
      ${renderBarChart(data.weeks, "understanding_score", "Understanding score by week")}
    </section>`)
  }
  if (visible.has("assessments")) {
    const rows = data.assessments
      .map(
        (assessment) => `<tr><td>${escapeHtml(assessment.week_key ?? "Week not set")}</td><td>${assessment.total_score === null ? "Not graded" : `${assessment.total_score}/10`}</td><td>${escapeHtml(assessment.status)}</td></tr>`,
      )
      .join("")
    sections.push(`<section>
      <h2>${SKILL_RECORD_SECTION_LABELS.assessments}</h2>
      ${data.assessments.length === 0 ? "<p class=\"meta\">No graded assessments yet.</p>" : `<table><thead><tr><th>Week</th><th>Score</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>`}
    </section>`)
  }
  if (visible.has("projects")) {
    const projects = sessions
      .map(
        (session) => `<li><strong>${escapeHtml(session.public_title)}</strong><span>${escapeHtml(session.graded_at.slice(0, 10))}${session.average_score === null ? "" : ` · ${session.average_score}/10`}</span></li>`,
      )
      .join("")
    sections.push(`<section>
      <h2>${SKILL_RECORD_SECTION_LABELS.projects}</h2>
      ${sessions.length === 0 ? "<p class=\"meta\">No graded projects yet.</p>" : `<ul class="projects">${projects}</ul>`}
    </section>`)
  }
  if (visible.has("endorsements")) {
    const endorsements = approvedEndorsements
      .map(
        (endorsement) => `<blockquote><p>${escapeHtml(endorsement.body)}</p><footer>${escapeHtml(endorsement.mentor_name)}</footer></blockquote>`,
      )
      .join("")
    sections.push(`<section>
      <h2>${SKILL_RECORD_SECTION_LABELS.endorsements}</h2>
      ${approvedEndorsements.length === 0 ? "<p class=\"meta\">No approved endorsements yet.</p>" : endorsements}
    </section>`)
  }
  if (visible.has("graded_sessions")) {
    sections.push(`<section>
      <h2>${SKILL_RECORD_SECTION_LABELS.graded_sessions}</h2>
      <p class="total">${data.public_graded_sessions} graded ${data.public_graded_sessions === 1 ? "session" : "sessions"}</p>
    </section>`)
  }

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(data.user.display_name)} | Pendix skill record</title>
  <meta name="description" content="Weekly prompt scores, understanding scores and approved mentor feedback from Pendix.">
  <meta property="og:type" content="profile">
  <meta property="og:title" content="${escapeHtml(data.user.display_name)} | Pendix skill record">
  <meta property="og:description" content="Weekly prompt scores, understanding scores and approved mentor feedback from Pendix.">
  <meta property="og:url" content="${escapeHtml(publicUrl)}">
  <meta property="og:image" content="${escapeHtml(ogImage)}">
  <meta property="og:image:type" content="image/svg+xml">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: ${BRAND_COLOURS.offWhite}; color: ${BRAND_COLOURS.ink}; font-family: ${BRAND_FONTS.ui}; line-height: 1.5; }
    main { max-width: 900px; margin: 0 auto; padding: 40px 20px 64px; }
    .brand { font-weight: 700; letter-spacing: -0.02em; margin-bottom: 28px; }
    .dot { color: ${BRAND_COLOURS.hotOrange}; }
    h1 { font-size: 34px; line-height: 1.15; margin: 0 0 8px; letter-spacing: -0.03em; }
    .intro { color: ${BRAND_COLOURS.muted}; margin: 0 0 32px; }
    section { background: ${BRAND_COLOURS.white}; border: 1px solid ${BRAND_COLOURS.line}; border-radius: ${BRAND_RADIUS.base}; padding: 24px; margin: 16px 0; }
    h2 { font-size: 20px; margin: 0 0 18px; letter-spacing: -0.02em; }
    h3 { font-size: 14px; color: ${BRAND_COLOURS.muted}; margin: 24px 0 8px; text-transform: uppercase; letter-spacing: 0.06em; }
    h4 { font-size: 16px; margin: 16px 0 4px; }
    .chart { display: flex; gap: 8px; align-items: flex-end; height: 190px; padding-top: 16px; }
    .bar-column { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 4px; text-decoration: none; color: inherit; }
    .bar { display: block; width: 100%; max-width: 34px; background: ${BRAND_COLOURS.ink}; border-radius: 4px 4px 0 0; }
    .bar-empty { background: ${BRAND_COLOURS.line}; }
    .bar-value { font-size: 10px; color: ${BRAND_COLOURS.muted}; }
    .bar-label { font-size: 9px; color: ${BRAND_COLOURS.muted}; white-space: nowrap; }
    .meta { color: ${BRAND_COLOURS.muted}; font-size: 13px; margin: 0 0 8px; }
    .evidence-session { border-top: 1px solid ${BRAND_COLOURS.line}; padding-top: 12px; margin-top: 12px; }
    .evidence-prompt { border-left: 3px solid ${BRAND_COLOURS.orangeTint}; padding-left: 12px; margin: 12px 0; }
    .evidence-text { margin: 0 0 4px; font-size: 14px; }
    .evidence-score { display: inline-block; margin: 0 0 6px; background: ${BRAND_COLOURS.orangeTint}; color: ${BRAND_COLOURS.ink}; border-radius: 999px; padding: 2px 8px; font-size: 12px; font-weight: 700; }
    .evidence-improved { font-size: 13px; color: ${BRAND_COLOURS.muted}; margin: 0; }
    .evidence-improved span { color: ${BRAND_COLOURS.ink}; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid ${BRAND_COLOURS.line}; }
    th { color: ${BRAND_COLOURS.muted}; font-size: 12px; font-weight: 600; }
    .projects { list-style: none; padding: 0; margin: 0; }
    .projects li { display: flex; justify-content: space-between; gap: 12px; padding: 8px 0; border-bottom: 1px solid ${BRAND_COLOURS.line}; font-size: 14px; }
    .projects span { color: ${BRAND_COLOURS.muted}; white-space: nowrap; }
    blockquote { margin: 0 0 12px; padding: 12px 16px; background: ${BRAND_COLOURS.offWhite}; border-left: 3px solid ${BRAND_COLOURS.hotOrange}; border-radius: 0 ${BRAND_RADIUS.base} ${BRAND_RADIUS.base} 0; }
    blockquote p { margin: 0 0 6px; font-size: 14px; }
    blockquote footer { color: ${BRAND_COLOURS.muted}; font-size: 12px; }
    .total { font-size: 44px; font-weight: 700; letter-spacing: -0.04em; margin: 0; }
    footer.public-footer { margin-top: 28px; font-size: 13px; color: ${BRAND_COLOURS.muted}; }
    a { color: ${BRAND_COLOURS.ink}; }
  </style>
</head>
<body>
  <main>
    <div class="brand"><span class="dot">●</span> pendix</div>
    <h1>${escapeHtml(data.user.display_name)}</h1>
    <p class="intro">Skill record with graded prompts, understanding checks and mentor feedback.</p>
    ${sections.join("\n")}
    <footer class="public-footer"><a href="${escapeHtml(base)}/public/rubric">${SKILL_RECORD_FOOTER}</a></footer>
  </main>
</body>
</html>`
}

export function buildSkillRecordOgSvg(data: SkillRecordData): string {
  const visible = new Set(normalizeSections(data.record.visible_sections))
  const showTrend = visible.has("prompt_trend")
  const showCount = visible.has("graded_sessions")
  const weeks = data.weeks
  const maxWidth = 1000
  const barGap = 12
  const barWidth = Math.floor((maxWidth - barGap * (weeks.length - 1)) / weeks.length)
  const bars = weeks
    .map((week, index) => {
      const value = showTrend ? week.prompt_score : null
      const height = Math.round(((value ?? 0) / 10) * 240)
      const x = 100 + index * (barWidth + barGap)
      const y = 480 - height
      const fill = index === weeks.length - 1 ? BRAND_COLOURS.hotOrange : BRAND_COLOURS.ink
      return `<rect x="${x}" y="${y}" width="${barWidth}" height="${Math.max(6, height)}" rx="6" fill="${value === null ? BRAND_COLOURS.line : fill}"/>`
    })
    .join("")
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${BRAND_COLOURS.offWhite}"/>
  <text x="100" y="96" font-family="Inter, Arial, sans-serif" font-size="28" font-weight="700" fill="${BRAND_COLOURS.ink}"><tspan fill="${BRAND_COLOURS.hotOrange}">●</tspan> pendix</text>
  <text x="100" y="180" font-family="Inter, Arial, sans-serif" font-size="54" font-weight="700" fill="${BRAND_COLOURS.ink}">${escapeXml(data.user.display_name)}</text>
  <text x="100" y="226" font-family="Inter, Arial, sans-serif" font-size="24" fill="${BRAND_COLOURS.muted}">${showTrend ? "Prompt score by week" : "Learning progress on Pendix"}</text>
  ${bars}
  <line x1="100" y1="500" x2="1100" y2="500" stroke="${BRAND_COLOURS.line}" stroke-width="2"/>
  <rect x="100" y="540" width="250" height="48" rx="24" fill="${BRAND_COLOURS.orangeTint}"/>
  <text x="124" y="572" font-family="Inter, Arial, sans-serif" font-size="20" font-weight="700" fill="${BRAND_COLOURS.ink}">${showCount ? `${data.public_graded_sessions} graded ${data.public_graded_sessions === 1 ? "session" : "sessions"}` : "Pendix skill record"}</text>
  <text x="100" y="620" font-family="Inter, Arial, sans-serif" font-size="18" fill="${BRAND_COLOURS.muted}">${SKILL_RECORD_FOOTER}</text>
</svg>`
}

export function buildRubricHtml(): string {
  const rows = RUBRIC_CRITERIA.map((criterion) => {
    const definition = RUBRIC[criterion]
    return `<tr><td><strong>${escapeHtml(definition.label)}</strong></td><td>${escapeHtml(definition.levels[0])}</td><td>${escapeHtml(definition.levels[1])}</td><td>${escapeHtml(definition.levels[2])}</td></tr>`
  }).join("")
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>How Pendix grades prompts | Pendix</title>
  <meta name="description" content="The Pendix rubric for grading coding prompts. Five criteria, each scored from 0 to 2.">
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: ${BRAND_COLOURS.offWhite}; color: ${BRAND_COLOURS.ink}; font-family: ${BRAND_FONTS.ui}; line-height: 1.55; }
    main { max-width: 900px; margin: 0 auto; padding: 48px 20px 64px; }
    .brand { font-weight: 700; letter-spacing: -0.02em; margin-bottom: 28px; }
    .dot { color: ${BRAND_COLOURS.hotOrange}; }
    h1 { font-size: 36px; line-height: 1.15; margin: 0 0 12px; letter-spacing: -0.03em; }
    .intro { color: ${BRAND_COLOURS.muted}; font-size: 16px; margin: 0 0 28px; max-width: 700px; }
    .card { background: ${BRAND_COLOURS.white}; border: 1px solid ${BRAND_COLOURS.line}; border-radius: ${BRAND_RADIUS.base}; padding: 24px; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { text-align: left; vertical-align: top; padding: 12px 10px; border-bottom: 1px solid ${BRAND_COLOURS.line}; }
    th { color: ${BRAND_COLOURS.muted}; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; }
    td { color: ${BRAND_COLOURS.ink}; }
    td:first-child { min-width: 130px; }
    .note { margin-top: 20px; color: ${BRAND_COLOURS.muted}; font-size: 13px; }
    footer { margin-top: 28px; color: ${BRAND_COLOURS.muted}; font-size: 13px; }
    a { color: ${BRAND_COLOURS.ink}; }
  </style>
</head>
<body>
  <main>
    <div class="brand"><span class="dot">●</span> pendix</div>
    <h1>How Pendix grades prompts</h1>
    <p class="intro">Every prompt gets five scores from 0 to 2. The total is out of 10. Confidence is recorded separately and does not change the score.</p>
    <div class="card">
      <table>
        <thead><tr><th>Criterion</th><th>0</th><th>1</th><th>2</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="note">A good prompt says what to build, where it lives, what must not change, how to verify it, and the next sensible step.</p>
    </div>
    <footer>${SKILL_RECORD_FOOTER}</footer>
  </main>
</body>
</html>`
}
