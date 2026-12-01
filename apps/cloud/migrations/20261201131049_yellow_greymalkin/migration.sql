CREATE TABLE "admin_flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"type" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"reason" text NOT NULL,
	"details" jsonb DEFAULT '{}' NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "interview_scheduled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "interview_meeting_link" text;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "interview_notes" text;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "interview_result" text;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "reference_check_done" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "safeguarding_training_done" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "id_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "teen_badge_granted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mentor_tests" ADD COLUMN "answers" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentors" ADD COLUMN "spot_check_agreement" double precision;--> statement-breakpoint
ALTER TABLE "mentors" ADD COLUMN "probation_started_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_flags_type_target_idx" ON "admin_flags" ("type","target_type","target_id");