-- UrbanPulse AI — Migration 0001: Native Backend Authentication
-- Compatible with local PostgreSQL 15–18 (including Windows) and Google Cloud SQL.
-- Replaces Firebase UID identity with bcrypt password hashes, JWT session revocation,
-- and hashed email password reset tokens while preserving all 25 existing tables
-- and any unrelated tables already present in your `urbanpulse` database.
-- Safe to run multiple times (idempotent).

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'users'
  ) THEN
    RAISE EXCEPTION 'Table public.users does not exist yet. Apply drizzle/0000_init_urbanpulse.sql first on a fresh database.';
  END IF;
END $$;

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_hash" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "token_version" integer NOT NULL DEFAULT 0;

-- Remove obsolete Firebase column if present on an existing Stage 1 database
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'firebase_uid'
  ) THEN
    ALTER TABLE "users" DROP COLUMN "firebase_uid";
  END IF;
END $$;

-- Enforce NOT NULL safely once any legacy rows (without passwords) hold empty string
-- Note: Empty password_hash intentionally cannot log in until reset or set via admin.
UPDATE "users" SET "password_hash" = '' WHERE "password_hash" IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND column_name = 'password_hash'
      AND is_nullable = 'YES'
  ) THEN
    ALTER TABLE "users" ALTER COLUMN "password_hash" SET NOT NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "auth_sessions" (
  "id" serial PRIMARY KEY NOT NULL,
  "jti" text NOT NULL UNIQUE,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "user_agent" text,
  "ip_address" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "auth_sessions_user_idx" ON "auth_sessions" ("user_id");
CREATE INDEX IF NOT EXISTS "auth_sessions_expires_idx" ON "auth_sessions" ("expires_at");

CREATE TABLE IF NOT EXISTS "password_reset_tokens" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "token_hash" text NOT NULL UNIQUE,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "requested_ip" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "password_reset_tokens_user_idx" ON "password_reset_tokens" ("user_id");
CREATE INDEX IF NOT EXISTS "password_reset_tokens_expires_idx" ON "password_reset_tokens" ("expires_at");
