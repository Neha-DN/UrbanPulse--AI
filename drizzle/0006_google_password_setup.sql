-- UrbanPulse AI — Migration 0006: Secure Password Setup for Google Sign-In Accounts
-- Compatible with PostgreSQL 15–18 and Google Cloud SQL.
-- Safe to run multiple times (idempotent) on top of 0002_hybrid_google_auth.sql through 0005.
-- Preserves all existing user IDs, roles, complaints, relationships, and records.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'users'
  ) THEN
    RAISE EXCEPTION 'Table public.users does not exist yet. Apply drizzle/0000_init_urbanpulse.sql through 0002_hybrid_google_auth.sql first.';
  END IF;
END $$;

-- Ensure password_hash stays non-null with empty-string default for Google-only accounts
ALTER TABLE "users" ALTER COLUMN "password_hash" SET DEFAULT '';

-- Ensure firebase_uid remains nullable so password-only, Google-only, and dual-auth users coexist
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

-- Enforce case-insensitive email uniqueness (guards against duplicate accounts differing only by case)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM (
      SELECT lower("email") AS norm_email
      FROM "users"
      GROUP BY lower("email")
      HAVING count(*) > 1
    ) dupes
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "users_email_lower_unique"
      ON "users" (lower("email"));
  ELSE
    RAISE NOTICE 'Skipped users_email_lower_unique index creation because case-insensitive duplicate emails already exist. Resolve duplicates manually and re-run this migration.';
  END IF;
END $$;

-- Ensure every user account has at least one authentication credential (either a password hash or linked Google UID)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_has_auth_method_chk'
      AND conrelid = 'public.users'::regclass
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM "users"
      WHERE "password_hash" = '' AND "firebase_uid" IS NULL
    ) THEN
      ALTER TABLE "users"
        ADD CONSTRAINT "users_has_auth_method_chk"
        CHECK ("password_hash" <> '' OR "firebase_uid" IS NOT NULL);
    ELSE
      RAISE NOTICE 'Skipped users_has_auth_method_chk because an account exists with neither password_hash nor firebase_uid.';
    END IF;
  END IF;
END $$;

-- Speed up audit queries for credential lifecycle events
CREATE INDEX IF NOT EXISTS "audit_logs_action_created_idx"
  ON "audit_logs" ("action", "created_at");
