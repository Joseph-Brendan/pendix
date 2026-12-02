import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

const EXPECTED_S10_TABLES: Record<string, readonly string[]> = {
  users: [
    "id",
    "email",
    "display_name",
    "dob",
    "account_kind",
    "status",
    "country",
    "tz",
    "role",
    "message_digest_sent_at",
    "mentoring_paused_at",
    "created_at",
  ],
  consents: ["id", "user_id", "kind", "version", "granted_at", "revoked_at"],
  guardians: ["id", "guardian_user_id", "email", "teen_user_id", "approved_at"],
  devices: ["id", "user_id", "token_hash", "revoked_at", "created_at"],
  sessions: ["id", "user_id", "local_session_id", "source", "project_title", "model", "status", "tier", "graded_at", "created_at"],
  session_records: ["id", "session_id", "redacted_json", "created_at"],
  grades: ["id", "session_id", "prompt_index", "scores", "reasons", "total", "improved_prompt", "confidence", "model_used"],
  corrections: [
    "id",
    "grade_id",
    "review_id",
    "reviewer_user_id",
    "original_scores",
    "scores",
    "feedback",
    "created_at",
  ],
  session_notes: ["id", "session_id", "what_was_built", "learned", "to_work_on", "model_used"],
  understanding_scores: ["id", "session_id", "score", "reason", "model_used"],
  assessments: ["id", "user_id", "status", "total_score", "due_at", "created_at"],
  assessment_answers: ["id", "assessment_id", "question_index", "question_kind", "prompt", "answer", "score", "feedback"],
  credit_ledger: ["id", "user_id", "delta", "reason", "reference_id", "note", "created_at"],
  payments: ["id", "user_id", "tx_ref", "flutterwave_tx_id", "flutterwave_flw_ref", "amount_cents", "currency", "status"],
  billing_plans: ["id", "plan", "period", "currency", "amount_cents", "flutterwave_plan_id"],
  subscriptions: ["id", "user_id", "group_id", "plan", "period", "status", "current_period_end"],
  groups: ["id", "owner_user_id", "name", "grade_visibility", "teach_lock", "created_at"],
  group_members: ["id", "group_id", "user_id", "role", "seat_plan", "grade_shared_at", "joined_at"],
  group_invites: ["id", "group_id", "email", "role", "seat_plan", "expires_at", "accepted_at"],
  mentors: [
    "id",
    "user_id",
    "status",
    "capacity",
    "teen_badge",
    "rating",
    "stacks",
    "tz",
    "spot_check_agreement",
    "probation_started_at",
    "payout_details_encrypted",
  ],
  mentor_applications: [
    "id",
    "user_id",
    "status",
    "legal_name",
    "country",
    "timezone",
    "languages",
    "stacks",
    "years_experience",
    "profile_url",
    "bio",
    "weekly_availability",
    "wants_teens",
    "terms_version",
    "terms_accepted_at",
    "interview_scheduled_at",
    "interview_meeting_link",
    "interview_notes",
    "interview_result",
    "reference_check_done",
    "safeguarding_training_done",
    "id_verified",
    "teen_badge_granted_at",
    "id_document_key",
    "id_document_content_type",
    "created_at",
    "updated_at",
  ],
  mentor_tests: [
    "id",
    "user_id",
    "attempt",
    "exact_match_rate",
    "passed",
    "prompt_order",
    "answers",
    "started_at",
    "completed_at",
  ],
  mentor_match_requests: [
    "id",
    "learner_user_id",
    "status",
    "reason",
    "source",
    "subscription_id",
    "group_member_id",
    "exclude_mentor_user_id",
    "no_mentor_since",
    "no_mentor_notified_at",
    "extended_days",
    "last_extended_at",
    "matched_at",
    "created_at",
    "updated_at",
  ],
  matches: [
    "id",
    "match_request_id",
    "learner_user_id",
    "mentor_user_id",
    "status",
    "matched_at",
    "ended_at",
    "ended_reason",
    "release_reason",
    "ended_by_user_id",
  ],
  reviews: [
    "id",
    "match_id",
    "reviewer_user_id",
    "learner_user_id",
    "week_key",
    "status",
    "grade_ids",
    "feedback",
    "due_at",
    "reminder_sent_at",
    "submitted_at",
  ],
  spot_checks: [
    "id",
    "correction_id",
    "original_mentor_user_id",
    "reviewer_user_id",
    "learner_user_id",
    "status",
    "scores",
    "feedback",
    "agreement",
    "submitted_at",
    "created_at",
  ],
  messages: ["id", "thread_id", "sender_user_id", "recipient_user_id", "body", "read_at", "created_at"],
  message_threads: ["id", "match_id", "mentor_user_id", "learner_user_id", "created_at"],
  message_flags: [
    "id",
    "thread_id",
    "sender_user_id",
    "recipient_user_id",
    "message_body",
    "kind",
    "priority",
    "reason",
    "resolved_at",
    "created_at",
  ],
  feedback_files: [
    "id",
    "review_id",
    "uploader_user_id",
    "storage_key",
    "file_name",
    "content_type",
    "size_bytes",
    "duration_seconds",
  ],
  mentor_availability: ["id", "mentor_user_id", "starts_at", "ends_at", "created_at"],
  calls: [
    "id",
    "match_id",
    "mentor_availability_id",
    "requested_by_user_id",
    "guardian_attending",
    "status",
    "duration_minutes",
    "scheduled_for",
    "meeting_link",
    "guardian_confirmed_at",
    "confirmed_at",
  ],
  ratings: [
    "id",
    "review_id",
    "match_id",
    "learner_user_id",
    "mentor_user_id",
    "score",
    "comment",
    "created_at",
  ],
  earnings_ledger: [
    "id",
    "mentor_user_id",
    "match_id",
    "period_key",
    "delta_cents",
    "reason",
    "reference_id",
    "created_at",
  ],
  payout_runs: [
    "id",
    "period_key",
    "status",
    "prepared_at",
    "approved_by_user_id",
    "approved_at",
    "sent_at",
    "created_at",
  ],
  payouts: [
    "id",
    "run_id",
    "mentor_user_id",
    "period_key",
    "gross_cents",
    "deductions_cents",
    "rollover_cents",
    "amount_cents",
    "currency",
    "reference",
    "status",
    "account_name",
    "bank_name",
    "bank_code",
    "bank_country",
    "account_number_masked",
    "payout_details_encrypted",
    "approved_by_user_id",
    "approved_at",
    "transfer_id",
    "failure_reason",
    "paid_at",
  ],
  skill_records: [
    "id",
    "user_id",
    "is_public",
    "public_slug",
    "guardian_approved_at",
    "visible_sections",
    "project_overrides",
  ],
  endorsements: ["id", "skill_record_id", "mentor_user_id", "body", "approved_at", "created_at"],
  jobs: ["id", "kind", "payload", "status", "attempts", "run_at", "created_at", "locked_until", "lease_owner"],
  scheduler_runs: ["id", "name", "run_key", "locked_until", "completed_at", "created_at"],
  audit_log: ["id", "actor_user_id", "action", "target_type", "target_id", "before", "after", "created_at"],
  admin_flags: ["id", "type", "target_type", "target_id", "reason", "details", "resolved_at", "created_at"],
}

describe("database migrations and S10 schema", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  it("applies migrations to an empty database and creates every S10 table and column", async () => {
    const rows = await testDb.sql<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = ${testDb.schemaName}
      ORDER BY table_name, ordinal_position
    `

    const columnsByTable = new Map<string, Set<string>>()
    for (const row of rows) {
      let cols = columnsByTable.get(row.table_name)
      if (!cols) {
        cols = new Set()
        columnsByTable.set(row.table_name, cols)
      }
      cols.add(row.column_name)
    }

    for (const [table, expectedColumns] of Object.entries(EXPECTED_S10_TABLES)) {
      const actualColumns = columnsByTable.get(table)
      expect(actualColumns, `missing table ${table}`).toBeDefined()
      for (const column of expectedColumns) {
        expect(actualColumns!.has(column), `missing column ${table}.${column}`).toBe(true)
      }
    }
  })
})
