-- UrbanPulse AI — Migration 0002: Hybrid Auth (Firebase Google Sign-In + Native Email/Password)
-- Compatible with local PostgreSQL 15–18 (including Windows) and Google Cloud SQL.
-- Safe to run multiple times (idempotent) on top of 0000_init_urbanpulse.sql (with or without 0001).
-- Preserves all 25 core tables, auth_sessions, password_reset_tokens, and any unrelated tables.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'users'
  ) THEN
    RAISE EXCEPTION 'Table public.users does not exist yet. Apply drizzle/0000_init_urbanpulse.sql first on a fresh database.';
  END IF;
END $$;

-- Ensure native auth columns exist
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_hash" text DEFAULT '' NOT NULL;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "token_version" integer NOT NULL DEFAULT 0;
ALTER TABLE "users" ALTER COLUMN "password_hash" SET DEFAULT '';

-- Ensure nullable unique firebase_uid column exists so Google Sign-In users and native users coexist cleanly
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "firebase_uid" text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND column_name = 'firebase_uid'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE "users" ALTER COLUMN "firebase_uid" DROP NOT NULL;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "users_firebase_uid_unique"
  ON "users" ("firebase_uid");

-- Ensure session & reset tables exist (idempotent)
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
