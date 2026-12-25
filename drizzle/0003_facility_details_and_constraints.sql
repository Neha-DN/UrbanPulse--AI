ALTER TABLE "recovery_facilities" ADD COLUMN IF NOT EXISTS "city" text;
--> statement-breakpoint
ALTER TABLE "recovery_facilities" ADD COLUMN IF NOT EXISTS "contact_email" text;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_facilities_capacity_positive') THEN
    ALTER TABLE "recovery_facilities" ADD CONSTRAINT "recovery_facilities_capacity_positive" CHECK ("capacity_tons_per_day" > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_facilities_available_range') THEN
    ALTER TABLE "recovery_facilities" ADD CONSTRAINT "recovery_facilities_available_range" CHECK ("available_capacity_tons" >= 0 AND "available_capacity_tons" <= "capacity_tons_per_day");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_facilities_lat_range') THEN
    ALTER TABLE "recovery_facilities" ADD CONSTRAINT "recovery_facilities_lat_range" CHECK ("latitude" >= -90 AND "latitude" <= 90);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recovery_facilities_lng_range') THEN
    ALTER TABLE "recovery_facilities" ADD CONSTRAINT "recovery_facilities_lng_range" CHECK ("longitude" >= -180 AND "longitude" <= 180);
  END IF;
END $$;
