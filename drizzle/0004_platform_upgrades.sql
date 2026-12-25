ALTER TYPE "public"."complaint_status" ADD VALUE IF NOT EXISTS 'VERIFIED' BEFORE 'ASSIGNED';
--> statement-breakpoint
ALTER TYPE "public"."complaint_status" ADD VALUE IF NOT EXISTS 'CLOSED' AFTER 'RESOLVED';
--> statement-breakpoint
ALTER TABLE "worker_profiles" ADD COLUMN IF NOT EXISTS "karma_score" numeric(5, 2);
--> statement-breakpoint
ALTER TABLE "worker_profiles" ADD COLUMN IF NOT EXISTS "karma_badge" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "worker_profiles_karma_idx" ON "worker_profiles" ("karma_score");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "complaint_feedback" (
  "id" serial PRIMARY KEY NOT NULL,
  "complaint_id" integer NOT NULL UNIQUE REFERENCES "public"."complaints"("id") ON DELETE cascade,
  "citizen_user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
  "worker_user_id" integer REFERENCES "public"."users"("id") ON DELETE set null,
  "rating" integer NOT NULL,
  "comment" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "complaint_feedback_rating_range" CHECK ("rating" >= 1 AND "rating" <= 5)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "complaint_feedback_worker_idx" ON "complaint_feedback" ("worker_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "complaint_feedback_citizen_idx" ON "complaint_feedback" ("citizen_user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "worker_karma_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "worker_user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
  "event_type" text NOT NULL,
  "points_delta" numeric(6, 2) NOT NULL,
  "score_after" numeric(5, 2),
  "reference_key" text UNIQUE,
  "complaint_id" integer REFERENCES "public"."complaints"("id") ON DELETE set null,
  "verification_id" integer REFERENCES "public"."verification_records"("id") ON DELETE set null,
  "feedback_id" integer REFERENCES "public"."complaint_feedback"("id") ON DELETE set null,
  "reason" text NOT NULL,
  "created_by_user_id" integer REFERENCES "public"."users"("id") ON DELETE set null,
  "is_admin_adjustment" boolean DEFAULT false NOT NULL,
  "dispute_status" text,
  "dispute_note" text,
  "disputed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "worker_karma_events_worker_idx" ON "worker_karma_events" ("worker_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "worker_karma_events_complaint_idx" ON "worker_karma_events" ("complaint_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "worker_karma_events_created_idx" ON "worker_karma_events" ("created_at");
