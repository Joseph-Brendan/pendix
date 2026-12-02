import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  email_verified: boolean("email_verified").notNull().default(false),
  display_name: text("display_name").notNull(),
  image: text("image"),
  dob: text("dob").notNull().default(""),
  account_kind: text("account_kind").notNull().default("pending"),
  status: text("status").notNull().default("pending_verification"),
  country: text("country").notNull().default(""),
  tz: text("tz").notNull().default("UTC"),
  role: text("role").notNull().default("learner"),
  teach_lock: text("teach_lock").notNull().default("none"),
  session_report_emails: boolean("session_report_emails").notNull().default(true),
  message_digest_sent_at: timestamp("message_digest_sent_at", { withTimezone: true }),
  mentoring_paused_at: timestamp("mentoring_paused_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
})

export const authSessions = pgTable("auth_sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  ip_address: text("ip_address"),
  user_agent: text("user_agent"),
  user_id: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
})

export const authAccounts = pgTable("auth_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  account_id: text("account_id").notNull(),
  provider_id: text("provider_id").notNull(),
  user_id: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  access_token: text("access_token"),
  refresh_token: text("refresh_token"),
  id_token: text("id_token"),
  access_token_expires_at: timestamp("access_token_expires_at", { withTimezone: true }),
  refresh_token_expires_at: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
})

export const authVerifications = pgTable("auth_verifications", {
  id: uuid("id").defaultRandom().primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
})

export const consents = pgTable("consents", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  version: text("version").notNull(),
  granted_at: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  revoked_at: timestamp("revoked_at", { withTimezone: true }),
})

export const guardians = pgTable("guardians", {
  id: uuid("id").defaultRandom().primaryKey(),
  guardian_user_id: uuid("guardian_user_id").references(() => users.id, { onDelete: "set null" }),
  email: text("email").notNull(),
  teen_user_id: uuid("teen_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  token_hash: text("token_hash"),
  expires_at: timestamp("expires_at", { withTimezone: true }),
  approved_at: timestamp("approved_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const devices = pgTable("devices", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull().default(""),
  token_hash: text("token_hash").notNull().unique(),
  refresh_token_hash: text("refresh_token_hash").unique(),
  expires_at: timestamp("expires_at", { withTimezone: true }),
  refresh_expires_at: timestamp("refresh_expires_at", { withTimezone: true }),
  last_used_at: timestamp("last_used_at", { withTimezone: true }),
  revoked_at: timestamp("revoked_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const deviceCodes = pgTable("device_codes", {
  id: uuid("id").defaultRandom().primaryKey(),
  device_code: text("device_code").notNull().unique(),
  user_code: text("user_code").notNull().unique(),
  user_id: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("pending"),
  last_polled_at: timestamp("last_polled_at", { withTimezone: true }),
  polling_interval: integer("polling_interval"),
  client_id: text("client_id"),
  scope: text("scope"),
  device_name: text("device_name").notNull().default(""),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    user_id: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    local_session_id: text("local_session_id"),
    source: text("source").notNull(),
    project_title: text("project_title").notNull().default(""),
    model: text("model").notNull().default(""),
    status: text("status").notNull().default("uploaded"),
    tier: text("tier"),
    graded_at: timestamp("graded_at", { withTimezone: true }),
    report_emailed_at: timestamp("report_emailed_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("sessions_user_local_session_idx").on(table.user_id, table.local_session_id)],
)

export const sessionRecords = pgTable("session_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  session_id: uuid("session_id")
    .notNull()
    .unique()
    .references(() => sessions.id, { onDelete: "cascade" }),
  redacted_json: jsonb("redacted_json").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const grades = pgTable("grades", {
  id: uuid("id").defaultRandom().primaryKey(),
  session_id: uuid("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  prompt_index: integer("prompt_index").notNull(),
  scores: jsonb("scores").notNull(),
  reasons: jsonb("reasons").notNull(),
  total: integer("total").notNull(),
  improved_prompt: text("improved_prompt").notNull(),
  confidence: doublePrecision("confidence").notNull(),
  model_used: text("model_used").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const corrections = pgTable("corrections", {
  id: uuid("id").defaultRandom().primaryKey(),
  grade_id: uuid("grade_id")
    .notNull()
    .references(() => grades.id, { onDelete: "cascade" }),
  review_id: uuid("review_id").references(() => reviews.id, { onDelete: "set null" }),
  reviewer_user_id: uuid("reviewer_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  original_scores: jsonb("original_scores"),
  scores: jsonb("scores").notNull(),
  feedback: text("feedback").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const sessionNotes = pgTable("session_notes", {
  id: uuid("id").defaultRandom().primaryKey(),
  session_id: uuid("session_id")
    .notNull()
    .unique()
    .references(() => sessions.id, { onDelete: "cascade" }),
  what_was_built: text("what_was_built").notNull(),
  learned: jsonb("learned").notNull(),
  to_work_on: jsonb("to_work_on").notNull(),
  summary: text("summary").notNull().default(""),
  model_used: text("model_used").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const understandingScores = pgTable("understanding_scores", {
  id: uuid("id").defaultRandom().primaryKey(),
  session_id: uuid("session_id")
    .notNull()
    .unique()
    .references(() => sessions.id, { onDelete: "cascade" }),
  score: integer("score").notNull(),
  reason: text("reason").notNull(),
  model_used: text("model_used").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const assessments = pgTable(
  "assessments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    user_id: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    week_key: text("week_key"),
    tier: text("tier").notNull().default("credit"),
    model_used: text("model_used"),
    status: text("status").notNull().default("available"),
    total_score: integer("total_score"),
    is_late: boolean("is_late").notNull().default(false),
    due_at: timestamp("due_at", { withTimezone: true }).notNull(),
    opened_at: timestamp("opened_at", { withTimezone: true }),
    submitted_at: timestamp("submitted_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("assessments_user_week_idx").on(table.user_id, table.week_key)],
)

export const assessmentAnswers = pgTable("assessment_answers", {
  id: uuid("id").defaultRandom().primaryKey(),
  assessment_id: uuid("assessment_id")
    .notNull()
    .references(() => assessments.id, { onDelete: "cascade" }),
  question_index: integer("question_index").notNull(),
  question_kind: text("question_kind").notNull(),
  reference_target: text("reference_target").notNull().default(""),
  prompt: text("prompt").notNull(),
  choices: jsonb("choices"),
  reference_answer: text("reference_answer"),
  answer: text("answer"),
  score: integer("score"),
  feedback: text("feedback"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

// Insert-only ledger for grading/assessment credits.
export const creditLedger = pgTable("credit_ledger", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  delta: integer("delta").notNull(),
  reason: text("reason").notNull(),
  reference_id: text("reference_id"),
  note: text("note"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const payments = pgTable("payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  payer_user_id: uuid("payer_user_id").references(() => users.id, { onDelete: "set null" }),
  kind: text("kind").notNull().default("credits"),
  tx_ref: text("tx_ref").notNull().unique(),
  flutterwave_tx_id: text("flutterwave_tx_id"),
  flutterwave_flw_ref: text("flutterwave_flw_ref"),
  amount_cents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  status: text("status").notNull().default("pending"),
  flag_reason: text("flag_reason"),
  metadata: jsonb("metadata").notNull().default({}),
  paid_at: timestamp("paid_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
})

export const billingPlans = pgTable(
  "billing_plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    plan: text("plan").notNull(),
    period: text("period").notNull(),
    currency: text("currency").notNull().default("USD"),
    amount_cents: integer("amount_cents").notNull(),
    flutterwave_plan_id: text("flutterwave_plan_id"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("billing_plans_plan_period_currency_idx").on(table.plan, table.period, table.currency)],
)

export const groups = pgTable("groups", {
  id: uuid("id").defaultRandom().primaryKey(),
  owner_user_id: uuid("owner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  grade_visibility: text("grade_visibility").notNull().default("owner_and_member"),
  teach_lock: text("teach_lock").notNull().default("none"),
  seat_count: integer("seat_count").notNull().default(0),
  pending_seat_removals: integer("pending_seat_removals").notNull().default(0),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const subscriptions = pgTable("subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  group_id: uuid("group_id").references(() => groups.id, { onDelete: "set null" }),
  plan: text("plan").notNull(),
  period: text("period").notNull(),
  currency: text("currency").notNull().default("USD"),
  status: text("status").notNull().default("active"),
  flutterwave_subscription_id: text("flutterwave_subscription_id"),
  flutterwave_plan_id: text("flutterwave_plan_id"),
  current_period_start: timestamp("current_period_start", { withTimezone: true }).defaultNow().notNull(),
  current_period_end: timestamp("current_period_end", { withTimezone: true }).notNull(),
  grace_until: timestamp("grace_until", { withTimezone: true }),
  cancel_at_period_end: boolean("cancel_at_period_end").notNull().default(false),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
})

export const groupMembers = pgTable(
  "group_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    group_id: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    user_id: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    seat_plan: text("seat_plan"),
    ends_at: timestamp("ends_at", { withTimezone: true }),
    grade_shared_at: timestamp("grade_shared_at", { withTimezone: true }),
    joined_at: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("group_members_group_user_idx").on(table.group_id, table.user_id)],
)

export const groupInvites = pgTable("group_invites", {
  id: uuid("id").defaultRandom().primaryKey(),
  group_id: uuid("group_id")
    .notNull()
    .references(() => groups.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role").notNull().default("member"),
  seat_plan: text("seat_plan"),
  token_hash: text("token_hash"),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  accepted_at: timestamp("accepted_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const mentors = pgTable("mentors", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("applied"),
  capacity: integer("capacity").notNull().default(5),
  teen_badge: boolean("teen_badge").notNull().default(false),
  rating: doublePrecision("rating"),
  stacks: jsonb("stacks").notNull().default([]),
  tz: text("tz").notNull().default("UTC"),
  spot_check_agreement: doublePrecision("spot_check_agreement"),
  probation_started_at: timestamp("probation_started_at", { withTimezone: true }),
  payout_details_encrypted: text("payout_details_encrypted"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const mentorApplications = pgTable(
  "mentor_applications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    user_id: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("applied"),
    legal_name: text("legal_name").notNull().default(""),
    country: text("country").notNull().default(""),
    timezone: text("timezone").notNull().default("UTC"),
    languages: jsonb("languages").notNull().default([]),
    stacks: jsonb("stacks").notNull().default([]),
    years_experience: integer("years_experience").notNull().default(0),
    profile_url: text("profile_url").notNull().default(""),
    bio: text("bio").notNull().default(""),
    weekly_availability: text("weekly_availability").notNull().default(""),
    wants_teens: boolean("wants_teens").notNull().default(false),
    terms_version: text("terms_version").notNull().default(""),
    terms_accepted_at: timestamp("terms_accepted_at", { withTimezone: true }),
    interview_scheduled_at: timestamp("interview_scheduled_at", { withTimezone: true }),
    interview_meeting_link: text("interview_meeting_link"),
    interview_notes: text("interview_notes"),
    interview_result: text("interview_result"),
    reference_check_done: boolean("reference_check_done").notNull().default(false),
    safeguarding_training_done: boolean("safeguarding_training_done").notNull().default(false),
    id_verified: boolean("id_verified").notNull().default(false),
    teen_badge_granted_at: timestamp("teen_badge_granted_at", { withTimezone: true }),
    id_document_key: text("id_document_key"),
    id_document_content_type: text("id_document_content_type"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("mentor_applications_user_idx").on(table.user_id)],
)

export const mentorTests = pgTable(
  "mentor_tests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    user_id: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull().default(1),
    exact_match_rate: doublePrecision("exact_match_rate").notNull().default(0),
    passed: boolean("passed").notNull().default(false),
    prompt_order: jsonb("prompt_order").notNull().default([]),
    answers: jsonb("answers").notNull().default([]),
    started_at: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    completed_at: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("mentor_tests_user_attempt_idx").on(table.user_id, table.attempt)],
)

export const mentorMatchRequests = pgTable("mentor_match_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  learner_user_id: uuid("learner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("queued"),
  reason: text("reason").notNull().default("plan"),
  source: text("source"),
  subscription_id: uuid("subscription_id").references(() => subscriptions.id, { onDelete: "set null" }),
  group_member_id: uuid("group_member_id").references(() => groupMembers.id, { onDelete: "set null" }),
  exclude_mentor_user_id: uuid("exclude_mentor_user_id").references(() => users.id, { onDelete: "set null" }),
  no_mentor_since: timestamp("no_mentor_since", { withTimezone: true }),
  no_mentor_notified_at: timestamp("no_mentor_notified_at", { withTimezone: true }),
  extended_days: integer("extended_days").notNull().default(0),
  last_extended_at: timestamp("last_extended_at", { withTimezone: true }),
  matched_at: timestamp("matched_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
})

export const matches = pgTable("matches", {
  id: uuid("id").defaultRandom().primaryKey(),
  match_request_id: uuid("match_request_id").references(() => mentorMatchRequests.id, { onDelete: "set null" }),
  learner_user_id: uuid("learner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  mentor_user_id: uuid("mentor_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("active"),
  matched_at: timestamp("matched_at", { withTimezone: true }).defaultNow().notNull(),
  ended_at: timestamp("ended_at", { withTimezone: true }),
  ended_reason: text("ended_reason"),
  release_reason: text("release_reason"),
  ended_by_user_id: uuid("ended_by_user_id").references(() => users.id, { onDelete: "set null" }),
  refund_flagged_at: timestamp("refund_flagged_at", { withTimezone: true }),
})

export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    match_id: uuid("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    reviewer_user_id: uuid("reviewer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    learner_user_id: uuid("learner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    week_key: text("week_key").notNull().default(""),
    status: text("status").notNull().default("pending"),
    grade_ids: jsonb("grade_ids").notNull().default([]),
    feedback: text("feedback").notNull().default(""),
    due_at: timestamp("due_at", { withTimezone: true }).notNull(),
    reminder_sent_at: timestamp("reminder_sent_at", { withTimezone: true }),
    submitted_at: timestamp("submitted_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("reviews_match_week_idx").on(table.match_id, table.week_key)],
)

export const spotChecks = pgTable(
  "spot_checks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    correction_id: uuid("correction_id")
      .notNull()
      .unique()
      .references(() => corrections.id, { onDelete: "cascade" }),
    original_mentor_user_id: uuid("original_mentor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reviewer_user_id: uuid("reviewer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    learner_user_id: uuid("learner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("assigned"),
    scores: jsonb("scores"),
    feedback: text("feedback"),
    agreement: doublePrecision("agreement"),
    submitted_at: timestamp("submitted_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("spot_checks_correction_idx").on(table.correction_id)],
)

export const messageThreads = pgTable(
  "message_threads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    match_id: uuid("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    mentor_user_id: uuid("mentor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    learner_user_id: uuid("learner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("message_threads_match_idx").on(table.match_id),
    uniqueIndex("message_threads_pair_idx").on(table.mentor_user_id, table.learner_user_id),
  ],
)

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    thread_id: uuid("thread_id")
      .notNull()
      .references(() => messageThreads.id, { onDelete: "cascade" }),
    sender_user_id: uuid("sender_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    recipient_user_id: uuid("recipient_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    read_at: timestamp("read_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("messages_thread_created_idx").on(table.thread_id, table.created_at)],
)

export const messageFlags = pgTable("message_flags", {
  id: uuid("id").defaultRandom().primaryKey(),
  thread_id: uuid("thread_id").references(() => messageThreads.id, { onDelete: "set null" }),
  sender_user_id: uuid("sender_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  recipient_user_id: uuid("recipient_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  message_body: text("message_body"),
  kind: text("kind").notNull().default("blocked_message"),
  priority: text("priority").notNull().default("normal"),
  reason: text("reason").notNull(),
  resolved_at: timestamp("resolved_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const feedbackFiles = pgTable("feedback_files", {
  id: uuid("id").defaultRandom().primaryKey(),
  review_id: uuid("review_id")
    .notNull()
    .references(() => reviews.id, { onDelete: "cascade" }),
  uploader_user_id: uuid("uploader_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  storage_key: text("storage_key").notNull(),
  file_name: text("file_name").notNull().default(""),
  content_type: text("content_type").notNull(),
  size_bytes: integer("size_bytes").notNull(),
  duration_seconds: integer("duration_seconds").notNull().default(0),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const mentorAvailability = pgTable(
  "mentor_availability",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    mentor_user_id: uuid("mentor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    starts_at: timestamp("starts_at", { withTimezone: true }).notNull(),
    ends_at: timestamp("ends_at", { withTimezone: true }).notNull(),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("mentor_availability_slot_idx").on(table.mentor_user_id, table.starts_at)],
)

export const calls = pgTable("calls", {
  id: uuid("id").defaultRandom().primaryKey(),
  match_id: uuid("match_id")
    .notNull()
    .references(() => matches.id, { onDelete: "cascade" }),
  mentor_availability_id: uuid("mentor_availability_id")
    .unique()
    .references(() => mentorAvailability.id, { onDelete: "set null" }),
  requested_by_user_id: uuid("requested_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  guardian_attending: boolean("guardian_attending").notNull().default(false),
  status: text("status").notNull().default("requested"),
  duration_minutes: integer("duration_minutes").notNull().default(30),
  scheduled_for: timestamp("scheduled_for", { withTimezone: true }),
  meeting_link: text("meeting_link"),
  guardian_confirmed_at: timestamp("guardian_confirmed_at", { withTimezone: true }),
  confirmed_at: timestamp("confirmed_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const ratings = pgTable(
  "ratings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    review_id: uuid("review_id").references(() => reviews.id, { onDelete: "cascade" }),
    match_id: uuid("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    learner_user_id: uuid("learner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mentor_user_id: uuid("mentor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    comment: text("comment"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("ratings_review_idx").on(table.review_id),
    index("ratings_mentor_created_idx").on(table.mentor_user_id, table.created_at),
  ],
)

// Insert-only ledger for mentor earnings (integer cents).
export const earningsLedger = pgTable(
  "earnings_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    mentor_user_id: uuid("mentor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    match_id: uuid("match_id").references(() => matches.id, { onDelete: "set null" }),
    period_key: text("period_key").notNull().default(""),
    delta_cents: integer("delta_cents").notNull(),
    reason: text("reason").notNull(),
    reference_id: text("reference_id"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("earnings_ledger_mentor_period_idx").on(table.mentor_user_id, table.period_key),
    uniqueIndex("earnings_ledger_period_idx")
      .on(table.mentor_user_id, table.reason, table.reference_id, table.period_key)
      .where(sql`${table.period_key} <> ''`),
  ],
)

export const payoutRuns = pgTable(
  "payout_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    period_key: text("period_key").notNull(),
    status: text("status").notNull().default("prepared"),
    prepared_at: timestamp("prepared_at", { withTimezone: true }).notNull(),
    approved_by_user_id: uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approved_at: timestamp("approved_at", { withTimezone: true }),
    sent_at: timestamp("sent_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("payout_runs_period_idx").on(table.period_key)],
)

export const payouts = pgTable(
  "payouts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    run_id: uuid("run_id").references(() => payoutRuns.id, { onDelete: "cascade" }),
    mentor_user_id: uuid("mentor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    period_key: text("period_key").notNull().default(""),
    gross_cents: integer("gross_cents").notNull().default(0),
    deductions_cents: integer("deductions_cents").notNull().default(0),
    rollover_cents: integer("rollover_cents").notNull().default(0),
    amount_cents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    reference: text("reference").notNull().unique(),
    status: text("status").notNull().default("pending"),
    account_name: text("account_name").notNull().default(""),
    bank_name: text("bank_name").notNull().default(""),
    bank_code: text("bank_code").notNull().default(""),
    bank_country: text("bank_country").notNull().default(""),
    account_number_masked: text("account_number_masked").notNull().default(""),
    payout_details_encrypted: text("payout_details_encrypted").notNull().default(""),
    approved_by_user_id: uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approved_at: timestamp("approved_at", { withTimezone: true }),
    transfer_id: text("transfer_id"),
    failure_reason: text("failure_reason"),
    paid_at: timestamp("paid_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("payouts_mentor_period_idx").on(table.mentor_user_id, table.period_key)],
)

export const skillRecords = pgTable("skill_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  user_id: uuid("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  is_public: boolean("is_public").notNull().default(false),
  public_slug: text("public_slug").unique(),
  guardian_approved_at: timestamp("guardian_approved_at", { withTimezone: true }),
  visible_sections: jsonb("visible_sections").notNull().default([]),
  project_overrides: jsonb("project_overrides").notNull().default({}),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const endorsements = pgTable("endorsements", {
  id: uuid("id").defaultRandom().primaryKey(),
  skill_record_id: uuid("skill_record_id")
    .notNull()
    .references(() => skillRecords.id, { onDelete: "cascade" }),
  mentor_user_id: uuid("mentor_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  approved_at: timestamp("approved_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const jobs = pgTable("jobs", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").notNull(),
  payload: jsonb("payload").notNull().default({}),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  last_error: text("last_error"),
  locked_until: timestamp("locked_until", { withTimezone: true }),
  lease_owner: text("lease_owner"),
  run_at: timestamp("run_at", { withTimezone: true }).defaultNow().notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
})

export const schedulerRuns = pgTable(
  "scheduler_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    run_key: text("run_key").notNull(),
    locked_until: timestamp("locked_until", { withTimezone: true }),
    completed_at: timestamp("completed_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("scheduler_runs_name_run_key_idx").on(table.name, table.run_key)],
)

export const auditLog = pgTable("audit_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  actor_user_id: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  target_type: text("target_type").notNull(),
  target_id: text("target_id").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
})

export const adminFlags = pgTable(
  "admin_flags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: text("type").notNull(),
    target_type: text("target_type").notNull(),
    target_id: text("target_id").notNull(),
    reason: text("reason").notNull(),
    details: jsonb("details").notNull().default({}),
    resolved_at: timestamp("resolved_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("admin_flags_type_target_idx").on(table.type, table.target_type, table.target_id)],
)

export const schema = {
  users,
  authSessions,
  authAccounts,
  authVerifications,
  consents,
  guardians,
  devices,
  deviceCodes,
  sessions,
  sessionRecords,
  grades,
  corrections,
  sessionNotes,
  understandingScores,
  assessments,
  assessmentAnswers,
  creditLedger,
  payments,
  billingPlans,
  groups,
  subscriptions,
  groupMembers,
  groupInvites,
  mentors,
  mentorApplications,
  mentorTests,
  mentorMatchRequests,
  matches,
  reviews,
  spotChecks,
  messageThreads,
  messages,
  messageFlags,
  feedbackFiles,
  mentorAvailability,
  calls,
  ratings,
  earningsLedger,
  payoutRuns,
  payouts,
  skillRecords,
  endorsements,
  jobs,
  schedulerRuns,
  auditLog,
  adminFlags,
}
