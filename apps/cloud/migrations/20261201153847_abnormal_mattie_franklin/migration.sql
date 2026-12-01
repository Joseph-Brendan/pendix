CREATE TABLE "mentor_availability" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"mentor_user_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "message_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"match_id" uuid NOT NULL,
	"mentor_user_id" uuid NOT NULL,
	"learner_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "mentor_availability_id" uuid;--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "duration_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "meeting_link" text;--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "guardian_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "feedback_files" ADD COLUMN "file_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_files" ADD COLUMN "duration_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "message_flags" ADD COLUMN "thread_id" uuid;--> statement-breakpoint
ALTER TABLE "message_flags" ADD COLUMN "message_body" text;--> statement-breakpoint
ALTER TABLE "message_flags" ADD COLUMN "kind" text DEFAULT 'blocked_message' NOT NULL;--> statement-breakpoint
ALTER TABLE "message_flags" ADD COLUMN "priority" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ratings" ADD COLUMN "review_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "message_digest_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_mentor_availability_id_key" UNIQUE("mentor_availability_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mentor_availability_slot_idx" ON "mentor_availability" ("mentor_user_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "message_threads_match_idx" ON "message_threads" ("match_id");--> statement-breakpoint
CREATE UNIQUE INDEX "message_threads_pair_idx" ON "message_threads" ("mentor_user_id","learner_user_id");--> statement-breakpoint
CREATE INDEX "messages_thread_created_idx" ON "messages" ("thread_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ratings_review_idx" ON "ratings" ("review_id");--> statement-breakpoint
CREATE INDEX "ratings_mentor_created_idx" ON "ratings" ("mentor_user_id","created_at");--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_mentor_availability_id_mentor_availability_id_fkey" FOREIGN KEY ("mentor_availability_id") REFERENCES "mentor_availability"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "mentor_availability" ADD CONSTRAINT "mentor_availability_mentor_user_id_users_id_fkey" FOREIGN KEY ("mentor_user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "message_flags" ADD CONSTRAINT "message_flags_thread_id_message_threads_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "message_threads"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "message_threads" ADD CONSTRAINT "message_threads_match_id_matches_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "message_threads" ADD CONSTRAINT "message_threads_mentor_user_id_users_id_fkey" FOREIGN KEY ("mentor_user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "message_threads" ADD CONSTRAINT "message_threads_learner_user_id_users_id_fkey" FOREIGN KEY ("learner_user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_thread_id_message_threads_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "message_threads"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_review_id_reviews_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE CASCADE;