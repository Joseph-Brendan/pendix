ALTER TABLE "mentor_applications" ADD COLUMN "legal_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "country" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "timezone" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "languages" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "stacks" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "years_experience" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "profile_url" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "bio" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "weekly_availability" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "wants_teens" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "terms_version" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "id_document_content_type" text;--> statement-breakpoint
ALTER TABLE "mentor_applications" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_tests" ADD COLUMN "prompt_order" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_tests" ADD COLUMN "started_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_tests" ALTER COLUMN "exact_match_rate" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "mentor_tests" ALTER COLUMN "passed" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "mentor_tests" ALTER COLUMN "completed_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "mentor_tests" ALTER COLUMN "completed_at" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "mentor_applications_user_idx" ON "mentor_applications" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mentor_tests_user_attempt_idx" ON "mentor_tests" ("user_id","attempt");