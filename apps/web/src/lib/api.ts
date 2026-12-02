import type { PromptReasons, PromptScores } from "@pendix/shared/rubric"
import type { SkillRecordSection } from "@pendix/shared/skill-record"

export const API_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") ||
  (import.meta.env.DEV ? "/pendix-api" : "http://127.0.0.1:3001")

export class ApiClientError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = "ApiClientError"
    this.status = status
    this.code = code
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json")
  }

  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
  })

  const text = await res.text()
  let parsed: unknown = null
  if (text.trim()) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }

  if (!res.ok) {
    const errObj =
      typeof parsed === "object" && parsed !== null && "error" in parsed
        ? (parsed as { error?: { code?: string; message?: string } }).error
        : undefined
    const msg =
      errObj?.message ||
      (typeof parsed === "object" && parsed !== null && "message" in parsed
        ? String((parsed as { message: unknown }).message)
        : `Request failed (${res.status})`)
    throw new ApiClientError(res.status, errObj?.code ?? "REQUEST_FAILED", msg)
  }

  return parsed as T
}

export interface MeResponse {
  readonly id: string
  readonly display_name: string
  readonly email: string
  readonly account_kind: "adult" | "teen" | "pending"
  readonly status: string
  readonly role: "learner" | "mentor" | "guardian" | "admin"
  readonly mentor_status?: string | null
  readonly is_guardian?: boolean
  readonly plan: "free" | "solo" | "mentored"
  readonly credits: number
  readonly teach_lock: "none" | "self" | "class"
}

export interface ProfileResponse {
  readonly display_name: string
  readonly email: string
  readonly tz: string
  readonly session_report_emails: boolean
  readonly grading_consent: boolean
  readonly teach_lock: "none" | "self" | "class"
  readonly period_end: string | null
  readonly fair_use_remaining: number
  readonly graded_sessions_this_month: number
  readonly has_mentor: boolean
}

export interface DeviceVerifyInfo {
  readonly user_code: string | null
  readonly formatted_code: string | null
  readonly found: boolean
  readonly device_name: string | null
  readonly status: string | null
  readonly viewer: {
    readonly display_name: string
    readonly status: string
    readonly can_approve: boolean
    readonly blocked_reason: string | null
  } | null
}

export interface GuardianApprovalInfo {
  readonly teen_display_name: string
  readonly about_pendix: string
  readonly guardian_consent_version: string
  readonly expires_at: string | null
}

export interface SessionSummary {
  readonly id: string
  readonly project_title: string
  readonly model: string
  readonly source?: string
  readonly status: string
  readonly created_at: string
  readonly graded_at: string | null
  readonly score: number | null
  readonly understanding_score: number | null
  readonly report_emailed?: boolean
}

export interface DashboardTrendWeek {
  readonly week_start: string
  readonly prompt_score: number | null
  readonly understanding_score: number | null
  readonly sessions: number
}

export interface DashboardResponse {
  readonly this_week: {
    readonly prompt_score: number | null
    readonly understanding_score: number | null
    readonly graded_sessions: number
  }
  readonly trend: readonly DashboardTrendWeek[]
  readonly recent_sessions: readonly SessionSummary[]
  readonly assessment_due: {
    readonly id: string
    readonly status: string
    readonly due_at: string
    readonly week_key: string | null
  } | null
  readonly mentor: {
    readonly id: string
    readonly display_name: string
    readonly tz: string
    readonly bio: string
    readonly stacks: readonly string[]
    readonly rating: number | null
    readonly matched_at: string
  } | null
  readonly mentees: readonly {
    readonly learner_user_id: string
    readonly display_name: string
    readonly tz?: string
    readonly matched_at: string
  }[]
}

export interface SessionDetailPrompt {
  readonly id: string
  readonly prompt_index: number
  readonly text: string
  readonly scores: PromptScores
  readonly reasons: PromptReasons
  readonly total: number
  readonly original_scores: PromptScores
  readonly original_total: number
  readonly correction: {
    readonly feedback: string
    readonly reviewer_name: string
    readonly source: "mentor" | "group"
    readonly created_at: string
    readonly total: number
  } | null
  readonly improved_prompt: string
  readonly confidence: number
  readonly model_used: string
  readonly disputed: boolean
}

export interface SessionDetailResponse {
  readonly session: SessionSummary
  readonly prompts: readonly SessionDetailPrompt[]
  readonly understanding: {
    readonly score: number
    readonly reason: string
    readonly model_used: string
  } | null
  readonly notes: {
    readonly what_was_built: string
    readonly learned: readonly string[]
    readonly to_work_on: readonly string[]
    readonly summary: string
    readonly model_used: string
  } | null
  readonly model_used: string | null
}

export interface AssessmentSummary {
  readonly id: string
  readonly user_id: string
  readonly week_key: string | null
  readonly status: string
  readonly total_score: number | null
  readonly is_late: boolean
  readonly model_used: string | null
  readonly due_at: string
  readonly opened_at: string | null
  readonly submitted_at: string | null
  readonly created_at: string
}

export interface AssessmentQuestionItem {
  readonly question_index: number
  readonly question_kind: "why" | "what_would_break" | "how_to_check" | "multiple_choice"
  readonly reference_target: string
  readonly prompt: string
  readonly choices?: readonly string[]
  readonly answer: string | null
  readonly score: number | null
  readonly feedback: string | null
}

export interface AssessmentDetailResponse {
  readonly assessment: AssessmentSummary & {
    readonly requires_confirmation?: boolean
    readonly credit_cost?: number
    readonly credit_balance?: number
  }
  readonly questions: readonly AssessmentQuestionItem[]
}

export interface CreditLedgerItem {
  readonly id: string
  readonly amount: number
  readonly reason: string
  readonly reference_id: string | null
  readonly created_at: string
}

export interface CreditsHistoryResponse {
  readonly balance: number
  readonly ledger: readonly CreditLedgerItem[]
}

export interface BillingReceipt {
  readonly id: string
  readonly kind: string
  readonly tx_ref: string
  readonly amount_cents: number
  readonly currency: string
  readonly status: string
  readonly paid_at: string | null
  readonly created_at: string
}

export interface BillingSummaryResponse {
  readonly subscription: {
    readonly id: string
    readonly plan: string
    readonly period: string
    readonly status: string
    readonly currency: string
    readonly current_period_end: string
    readonly cancel_at_period_end: boolean
  } | null
  readonly receipts: readonly BillingReceipt[]
}

export interface DeviceItem {
  readonly id: string
  readonly name: string
  readonly last_used_at: string | null
  readonly expires_at: string | null
  readonly created_at: string
}

export interface GroupSeats {
  readonly total: number
  readonly used: number
  readonly available: number
}

export interface GroupSummary {
  readonly id: string
  readonly name: string
  readonly role: "owner" | "instructor" | "member"
  readonly seat_plan: string | null
  readonly ends_at: string | null
  readonly grade_visibility: "owner_only" | "owner_and_member" | "member_decides"
  readonly grade_shared: boolean
  readonly teach_lock: "on" | "off"
  readonly seats: GroupSeats
  readonly period_end: string | null
}

export interface GroupsResponse {
  readonly groups: readonly GroupSummary[]
}

export interface GroupMemberSummary {
  readonly user_id: string
  readonly display_name: string
  readonly email: string
  readonly role: "owner" | "instructor" | "member"
  readonly seat_plan: string | null
  readonly joined_at: string
  readonly ends_at: string | null
  readonly grade_shared: boolean
  readonly last_active_at: string
  readonly average_score: number | null
}

export interface GroupInviteSummary {
  readonly id: string
  readonly email: string
  readonly role: "owner" | "instructor" | "member"
  readonly seat_plan: string | null
  readonly expires_at: string
  readonly accepted_at: string | null
  readonly created_at: string
}

export interface GroupDetail {
  readonly id: string
  readonly name: string
  readonly role: "owner" | "instructor" | "member"
  readonly grade_visibility: "owner_only" | "owner_and_member" | "member_decides"
  readonly teach_lock: "on" | "off"
  readonly seats: GroupSeats
  readonly period_end: string | null
  readonly members: readonly GroupMemberSummary[]
  readonly invites: readonly GroupInviteSummary[]
}

export interface GroupInviteInfo {
  readonly group_id: string
  readonly group_name: string
  readonly email: string
  readonly role: "owner" | "instructor" | "member"
  readonly seat_plan: string | null
  readonly expires_at: string
  readonly accepted_at: string | null
  readonly requires_guardian: boolean
}

export interface ReviewQueueItem {
  readonly member_id: string
  readonly member_name: string
  readonly grade_id: string
  readonly session_id: string
  readonly project_title: string
  readonly prompt_index: number
  readonly prompt_text: string
  readonly scores: PromptScores
  readonly reasons: PromptReasons
  readonly total: number
  readonly confidence: number
  readonly model_used: string
  readonly disputed: boolean
}

export interface ReviewQueueResponse {
  readonly items: readonly ReviewQueueItem[]
}

export type MentorApplicationStatus =
  | "applied"
  | "test_passed"
  | "test_failed"
  | "interview_scheduled"
  | "interview_passed"
  | "rejected"
  | "probation"
  | "active"
  | "suspended"
  | "removed"

export interface MentorApplication {
  readonly id: string
  readonly user_id: string
  readonly status: MentorApplicationStatus
  readonly legal_name: string
  readonly country: string
  readonly timezone: string
  readonly languages: readonly string[]
  readonly stacks: readonly string[]
  readonly years_experience: number
  readonly profile_url: string
  readonly bio: string
  readonly weekly_availability: string
  readonly wants_teens: boolean
  readonly terms_version: string
  readonly terms_accepted_at: string | null
  readonly interview_scheduled_at: string | null
  readonly interview_meeting_link: string | null
  readonly interview_result: string | null
  readonly teen_badge_granted_at: string | null
  readonly document_uploaded: boolean
  readonly created_at: string
  readonly updated_at: string
}

export interface MentorTestSummary {
  readonly attempts_used: number
  readonly attempts_left: number
  readonly current_attempt: number | null
  readonly last_score: number | null
  readonly last_passed: boolean | null
  readonly retake_available_at: string | null
  readonly can_start: boolean
}

export interface MentorApplicationResponse {
  readonly application: MentorApplication
  readonly test: MentorTestSummary
}

export interface MentorTestPrompt {
  readonly id: string
  readonly prompt: string
  readonly context_note: string
}

export interface MentorTestStartResponse {
  readonly attempt: number
  readonly prompts: readonly MentorTestPrompt[]
}

export interface MentorTestResult {
  readonly attempt: number
  readonly exact_match_rate: number
  readonly passed: boolean
  readonly status: "test_passed" | "test_failed"
  readonly retake_available_at: string | null
}

export interface AdminMentorListItem extends MentorApplication {
  readonly email: string
  readonly display_name: string
}

export interface AdminTestComparisonPrompt {
  readonly prompt_id: string
  readonly prompt: string
  readonly context_note: string
  readonly applicant_scores: PromptScores | null
  readonly human_scores: PromptScores
  readonly matches: number
  readonly criteria: number
}

export interface AdminMentorDetail {
  readonly application: MentorApplication & {
    readonly interview_notes: string | null
    readonly reference_check_done: boolean
    readonly safeguarding_training_done: boolean
    readonly id_verified: boolean
    readonly id_document_content_type: string | null
  }
  readonly applicant: {
    readonly email: string
    readonly display_name: string
    readonly account_kind: string
  }
  readonly tests: MentorTestSummary
  readonly test_comparison: {
    readonly attempt: number
    readonly exact_match_rate: number
    readonly passed: boolean
    readonly prompts: readonly AdminTestComparisonPrompt[]
  } | null
  readonly id_document_url: string | null
  readonly id_document_content_type: string | null
}

export interface AdminFlagsResponse {
  readonly mentor_probation: readonly {
    readonly id: string
    readonly mentor_id: string
    readonly reason: string
    readonly details: Record<string, unknown>
    readonly created_at: string
    readonly email: string | null
    readonly display_name: string | null
    readonly rating: number | null
    readonly spot_check_agreement: number | null
  }[]
  readonly messages: readonly {
    readonly id: string
    readonly thread_id: string | null
    readonly sender_user_id: string
    readonly recipient_user_id: string
    readonly message_body: string | null
    readonly kind: string
    readonly priority: string
    readonly reason: string
    readonly created_at: string
  }[]
  readonly late_replies: readonly {
    readonly id: string
    readonly target_id: string
    readonly reason: string
    readonly details: Record<string, unknown>
    readonly created_at: string
  }[]
  readonly marketing_blocked: readonly {
    readonly id: string
    readonly target_id: string
    readonly reason: string
    readonly details: Record<string, unknown>
    readonly created_at: string
  }[]
  readonly refund_requests: readonly {
    readonly id: string
    readonly payment_id: string
    readonly reason: string
    readonly details: Record<string, unknown>
    readonly created_at: string
  }[]
  readonly refunds: readonly {
    readonly id: string
    readonly email: string
    readonly display_name: string
    readonly tx_ref: string
    readonly amount_cents: number
    readonly currency: string
    readonly status: string
    readonly created_at: string
  }[]
  readonly failed_jobs: readonly {
    readonly id: string
    readonly kind: string
    readonly attempts: number
    readonly last_error: string | null
    readonly updated_at: string
  }[]
  readonly payout_runs: readonly {
    readonly id: string
    readonly mentor_user_id: string
    readonly email: string
    readonly display_name: string
    readonly period_key: string
    readonly gross_cents: number
    readonly deductions_cents: number
    readonly rollover_cents: number
    readonly amount_cents: number
    readonly currency: string
    readonly status: string
    readonly reference: string
    readonly account_name: string
    readonly bank_name: string
    readonly bank_country: string
    readonly account_number_masked: string
    readonly transfer_id: string | null
    readonly failure_reason: string | null
    readonly created_at: string
  }[]
}

export interface MentorPayoutDetails {
  readonly country: string
  readonly currency: string
  readonly bank_code: string
  readonly bank_name: string
  readonly account_name: string
  readonly account_number_masked: string
  readonly resolved: boolean
}

export interface MentorBank {
  readonly id: string
  readonly code: string
  readonly name: string
}

export interface MentorPayout {
  readonly id: string
  readonly period_key: string
  readonly amount_cents: number
  readonly currency: string
  readonly status: string
  readonly reference: string
  readonly paid_at: string | null
  readonly created_at: string
}

export interface MentorEarningsOverview {
  readonly this_month: {
    readonly gross_cents: number
    readonly deductions_cents: number
    readonly net_cents: number
  }
  readonly payout_details: MentorPayoutDetails | null
  readonly past_payouts: readonly MentorPayout[]
}

export interface AdminPayoutEntry {
  readonly id: string
  readonly mentor_user_id: string
  readonly email: string | null
  readonly display_name: string | null
  readonly gross_cents: number
  readonly deductions_cents: number
  readonly rollover_cents: number
  readonly amount_cents: number
  readonly currency: string
  readonly status: string
  readonly reference: string
  readonly account_name: string
  readonly bank_name: string
  readonly bank_country: string
  readonly account_number_masked: string
  readonly transfer_id: string | null
  readonly failure_reason: string | null
  readonly paid_at: string | null
  readonly created_at: string
}

export interface AdminPayoutRun {
  readonly id: string
  readonly period_key: string
  readonly status: string
  readonly prepared_at: string
  readonly approved_at: string | null
  readonly sent_at: string | null
  readonly payouts: readonly AdminPayoutEntry[]
}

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

export interface SkillRecordResponse {
  readonly user: {
    readonly id: string
    readonly display_name: string
    readonly account_kind: string
  }
  readonly record: {
    readonly id: string
    readonly user_id: string
    readonly is_public: boolean
    readonly public_slug: string | null
    readonly guardian_approved_at: string | null
    readonly visible_sections: readonly SkillRecordSection[]
    readonly project_overrides: Readonly<
      Record<string, { readonly title?: string; readonly hidden?: boolean }>
    >
    readonly public_url: string | null
    readonly public_visible: boolean
    readonly guardian_required: boolean
    readonly pending_guardian_approval: boolean
  }
  readonly weeks: readonly SkillRecordWeek[]
  readonly sessions: readonly SkillRecordSession[]
  readonly assessments: readonly {
    readonly id: string
    readonly week_key: string | null
    readonly status: string
    readonly total_score: number | null
    readonly submitted_at: string | null
  }[]
  readonly endorsements: readonly {
    readonly id: string
    readonly mentor_user_id: string
    readonly mentor_name: string
    readonly body: string
    readonly approved_at: string | null
    readonly created_at: string
  }[]
  readonly total_graded_sessions: number
  readonly public_graded_sessions: number
}

export interface GuardianDashboardTeen {
  readonly id: string
  readonly display_name: string
  readonly email: string
  readonly tz: string
  readonly status: string
  readonly paused: boolean
  readonly paused_at: string | null
  readonly guardian_since: string | null
  readonly plan: string
  readonly activity: {
    readonly total_graded: number
    readonly recent_sessions: readonly {
      readonly id: string
      readonly project_title: string
      readonly status: string
      readonly created_at: string
      readonly graded_at: string | null
      readonly score: number | null
      readonly understanding_score: number | null
    }[]
  }
  readonly messages: {
    readonly thread_count: number
    readonly unread_count: number
    readonly recent_threads: readonly {
      readonly id: string
      readonly mentor_name: string
      readonly unread_count: number
      readonly last_message: {
        readonly body: string
        readonly created_at: string
      } | null
    }[]
  }
  readonly recorded_feedback: readonly {
    readonly review_id: string
    readonly week_key: string
    readonly mentor_name: string
    readonly feedback: string
    readonly submitted_at: string | null
    readonly files: readonly {
      readonly id: string
      readonly content_type: string
      readonly duration_seconds: number
      readonly playback_url: string
      readonly playback_expires_at: string
    }[]
  }[]
  readonly pending_approvals: {
    readonly skill_record: {
      readonly skill_record_id: string
      readonly public_slug: string | null
      readonly public_url: string | null
    } | null
    readonly call_requests: readonly {
      readonly id: string
      readonly scheduled_for: string | null
      readonly status: string
      readonly mentor_name: string
      readonly guardian_attending: boolean
    }[]
  }
  readonly billing: {
    readonly plan: string
    readonly credits: number
    readonly subscription: {
      readonly id: string
      readonly plan: string
      readonly period: string
      readonly status: string
      readonly current_period_end: string
    } | null
    readonly recent_payments: readonly {
      readonly id: string
      readonly kind: string
      readonly amount_cents: number
      readonly currency: string
      readonly status: string
      readonly created_at: string
    }[]
  }
}

export interface GuardianDashboardResponse {
  readonly teens: readonly GuardianDashboardTeen[]
}

export interface MentorReviewSummary {
  readonly id: string
  readonly match_id: string
  readonly learner_user_id: string
  readonly learner_name: string
  readonly week_key: string
  readonly status: "pending" | "submitted" | "missed"
  readonly prompt_count: number
  readonly due_at: string
  readonly submitted_at: string | null
  readonly feedback: string
}

export interface MentorReviewAssessment {
  readonly id: string
  readonly week_key: string | null
  readonly status: string
  readonly total_score: number | null
  readonly due_at: string
  readonly submitted_at: string | null
  readonly answers: readonly {
    readonly question_index: number
    readonly question_kind: string
    readonly prompt: string
    readonly choices: unknown
    readonly answer: string | null
    readonly score: number | null
    readonly feedback: string | null
  }[]
}

export interface MentorReviewDetail {
  readonly review: MentorReviewSummary
  readonly items: readonly ReviewQueueItem[]
  readonly assessments: readonly MentorReviewAssessment[]
  readonly feedback_min_words: number
}

export interface MentorSpotCheck {
  readonly id: string
  readonly learner_name: string
  readonly project_title: string
  readonly prompt_index: number
  readonly prompt_text: string
  readonly scores: PromptScores
  readonly reasons: PromptReasons
  readonly total: number
  readonly confidence: number
  readonly status: "assigned" | "submitted"
  readonly my_scores: PromptScores | null
  readonly agreement: number | null
  readonly submitted_at: string | null
}

export interface MessageItem {
  readonly id: string
  readonly sender_user_id: string
  readonly recipient_user_id: string
  readonly body: string
  readonly read_at: string | null
  readonly created_at: string
  readonly mine: boolean
}

export interface MessageThreadSummary {
  readonly id: string
  readonly match_id: string
  readonly other_user: {
    readonly id: string
    readonly display_name: string
    readonly role: string
    readonly account_kind: string
    readonly tz: string
  }
  readonly unread_count: number
  readonly teen: boolean
  readonly last_message: MessageItem | null
}

export interface MessageThreadDetail {
  readonly thread: {
    readonly id: string
    readonly match_id: string
    readonly mentor_user_id: string
    readonly learner_user_id: string
  }
  readonly messages: readonly MessageItem[]
}

export interface GuardianTeenSummary {
  readonly id: string
  readonly display_name: string
  readonly tz: string
  readonly account_kind: string
}

export interface MentorAvailabilitySlot {
  readonly id: string
  readonly mentor_user_id: string
  readonly starts_at: string
  readonly ends_at: string
}

export interface CallSummary {
  readonly id: string
  readonly match_id: string
  readonly mentor_availability_id: string | null
  readonly requested_by_user_id: string
  readonly guardian_attending: boolean
  readonly status: string
  readonly duration_minutes: number
  readonly scheduled_for: string | null
  readonly meeting_link: string | null
  readonly guardian_confirmed_at: string | null
  readonly confirmed_at: string | null
  readonly created_at: string
  readonly other_display_name?: string
}

export interface LearnerFeedbackFile {
  readonly id: string
  readonly file_name: string
  readonly content_type: string
  readonly size_bytes: number
  readonly duration_seconds: number
  readonly created_at: string
  readonly playback_url: string
  readonly playback_expires_at: string
}

export interface LearnerReview {
  readonly id: string
  readonly week_key: string
  readonly mentor_name: string
  readonly feedback: string
  readonly submitted_at: string | null
  readonly rating: {
    readonly id: string
    readonly score: number
    readonly comment: string | null
    readonly created_at: string
  } | null
  readonly can_rate: boolean
  readonly feedback_files: readonly LearnerFeedbackFile[]
}

export interface AdminUserSummary {
  readonly id: string
  readonly email: string
  readonly display_name: string
  readonly role: string
  readonly account_kind: string
  readonly status: string
  readonly plan: string
  readonly credits: number
  readonly groups: readonly {
    readonly group_id: string
    readonly name: string
    readonly role: string
    readonly seat_plan: string | null
    readonly ends_at: string | null
  }[]
  readonly guardian_links: readonly {
    readonly id: string
    readonly guardian_user_id: string | null
    readonly email: string
    readonly teen_user_id: string
    readonly approved_at: string | null
  }[]
}

export function formatMoney(cents: number, currency = "USD"): string {
  const major = cents / 100
  const code = currency.toUpperCase()
  if (code === "USD") {
    return `$${major % 1 === 0 ? major.toFixed(0) : major.toFixed(2)}`
  }
  return `${code} ${major.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
}
