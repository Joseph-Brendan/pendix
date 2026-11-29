ALTER TABLE "sessions" ADD COLUMN "local_session_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_user_local_session_idx" ON "sessions" ("user_id","local_session_id");