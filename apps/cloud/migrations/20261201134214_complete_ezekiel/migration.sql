CREATE TABLE "mentor_match_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"learner_user_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"reason" text DEFAULT 'plan' NOT NULL,
	"source" text,
	"subscription_id" uuid,
	"group_member_id" uuid,
	"no_mentor_since" timestamp with time zone,
	"no_mentor_notified_at" timestamp with time zone,
	"extended_days" integer DEFAULT 0 NOT NULL,
	"last_extended_at" timestamp with time zone,
	"matched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "match_request_id" uuid;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "ended_reason" text;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "release_reason" text;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "ended_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_match_request_id_mentor_match_requests_id_fkey" FOREIGN KEY ("match_request_id") REFERENCES "mentor_match_requests"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_ended_by_user_id_users_id_fkey" FOREIGN KEY ("ended_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "mentor_match_requests" ADD CONSTRAINT "mentor_match_requests_learner_user_id_users_id_fkey" FOREIGN KEY ("learner_user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mentor_match_requests" ADD CONSTRAINT "mentor_match_requests_subscription_id_subscriptions_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "mentor_match_requests" ADD CONSTRAINT "mentor_match_requests_group_member_id_group_members_id_fkey" FOREIGN KEY ("group_member_id") REFERENCES "group_members"("id") ON DELETE SET NULL;