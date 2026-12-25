-- UrbanPulse AI — Migration 0007: User Preferred UI Language Persistence
-- Idempotent migration adding preferred_language column to users table.
-- Never changes existing roles, passwords, complaints, or enum values.

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "preferred_language" text NOT NULL DEFAULT 'en';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_preferred_language_chk'
      AND conrelid = 'public.users'::regclass
  ) THEN
    ALTER TABLE "users"
      ADD CONSTRAINT "users_preferred_language_chk"
      CHECK ("preferred_language" IN ('en', 'kn', 'hi', 'te', 'ta', 'ml'));
  END IF;
END $$;
