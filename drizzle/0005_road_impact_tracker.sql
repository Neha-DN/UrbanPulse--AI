-- Migration 0005: Road Impact Tracker
-- Adds configurable estimation rules, citizen rides, and real sensor-detected impact events.

DO $$ BEGIN
  CREATE TYPE "public"."road_impact_severity" AS ENUM('MINOR', 'MODERATE', 'SEVERE');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "public"."road_impact_ride_status" AS ENUM('ACTIVE', 'PAUSED', 'COMPLETED', 'INTERRUPTED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "public"."road_impact_confirmation" AS ENUM('PENDING', 'CONFIRMED', 'FALSE_DETECTION', 'CONVERTED_TO_COMPLAINT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "road_impact_cost_rules" (
  "id" serial PRIMARY KEY NOT NULL,
  "rule_key" text NOT NULL UNIQUE DEFAULT 'DEFAULT',
  "minor_cost_inr" numeric(8, 2) NOT NULL DEFAULT '10.00',
  "moderate_cost_inr" numeric(8, 2) NOT NULL DEFAULT '50.00',
  "severe_cost_inr" numeric(8, 2) NOT NULL DEFAULT '200.00',
  "poor_road_stretch_cost_inr" numeric(8, 2) NOT NULL DEFAULT '250.00',
  "minor_threshold_ms2" numeric(6, 2) NOT NULL DEFAULT '4.50',
  "moderate_threshold_ms2" numeric(6, 2) NOT NULL DEFAULT '8.50',
  "severe_threshold_ms2" numeric(6, 2) NOT NULL DEFAULT '13.50',
  "cooldown_ms" integer NOT NULL DEFAULT 1200,
  "poor_accuracy_meters" integer NOT NULL DEFAULT 35,
  "poor_stretch_min_impacts" integer NOT NULL DEFAULT 5,
  "poor_stretch_radius_meters" integer NOT NULL DEFAULT 250,
  "disclaimer" text NOT NULL DEFAULT 'Illustrative road impact estimate. Not an official government compensation rate or guaranteed reimbursement.',
  "updated_by_user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

INSERT INTO "road_impact_cost_rules" ("rule_key")
VALUES ('DEFAULT')
ON CONFLICT ("rule_key") DO NOTHING;

CREATE TABLE IF NOT EXISTS "road_impact_rides" (
  "id" serial PRIMARY KEY NOT NULL,
  "ride_code" text NOT NULL UNIQUE,
  "idempotency_key" text UNIQUE,
  "citizen_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "status" "road_impact_ride_status" NOT NULL DEFAULT 'ACTIVE',
  "title" text,
  "notes" text,
  "route_consent" boolean NOT NULL DEFAULT false,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ended_at" timestamp with time zone,
  "duration_seconds" integer NOT NULL DEFAULT 0,
  "distance_meters" double precision NOT NULL DEFAULT 0,
  "baseline_magnitude_ms2" numeric(6, 3) NOT NULL DEFAULT '9.810',
  "baseline_noise_std_ms2" numeric(6, 3) NOT NULL DEFAULT '0.200',
  "calibration_samples" integer NOT NULL DEFAULT 0,
  "minor_threshold_ms2" numeric(6, 3) NOT NULL DEFAULT '4.500',
  "moderate_threshold_ms2" numeric(6, 3) NOT NULL DEFAULT '8.500',
  "severe_threshold_ms2" numeric(6, 3) NOT NULL DEFAULT '13.500',
  "cooldown_ms" integer NOT NULL DEFAULT 1200,
  "minor_count" integer NOT NULL DEFAULT 0,
  "moderate_count" integer NOT NULL DEFAULT 0,
  "severe_count" integer NOT NULL DEFAULT 0,
  "total_impacts" integer NOT NULL DEFAULT 0,
  "poor_stretch_detected" boolean NOT NULL DEFAULT false,
  "include_poor_stretch_cost" boolean NOT NULL DEFAULT false,
  "minor_unit_cost_inr" numeric(8, 2) NOT NULL DEFAULT '10.00',
  "moderate_unit_cost_inr" numeric(8, 2) NOT NULL DEFAULT '50.00',
  "severe_unit_cost_inr" numeric(8, 2) NOT NULL DEFAULT '200.00',
  "poor_stretch_unit_cost_inr" numeric(8, 2) NOT NULL DEFAULT '250.00',
  "estimated_cost_inr" numeric(10, 2) NOT NULL DEFAULT '0.00',
  "gps_route_json" jsonb,
  "device_info" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "road_impact_rides_duration_nonneg" CHECK ("duration_seconds" >= 0),
  CONSTRAINT "road_impact_rides_distance_nonneg" CHECK ("distance_meters" >= 0),
  CONSTRAINT "road_impact_rides_cost_nonneg" CHECK ("estimated_cost_inr" >= 0)
);

CREATE INDEX IF NOT EXISTS "road_impact_rides_citizen_idx" ON "road_impact_rides" ("citizen_user_id");
CREATE INDEX IF NOT EXISTS "road_impact_rides_status_idx" ON "road_impact_rides" ("status");
CREATE INDEX IF NOT EXISTS "road_impact_rides_started_idx" ON "road_impact_rides" ("started_at");

CREATE TABLE IF NOT EXISTS "road_impact_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "ride_id" integer NOT NULL REFERENCES "road_impact_rides"("id") ON DELETE CASCADE,
  "citizen_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "event_code" text NOT NULL UNIQUE,
  "recorded_at" timestamp with time zone NOT NULL,
  "latitude" double precision,
  "longitude" double precision,
  "gps_accuracy_meters" double precision,
  "location_approximate" boolean NOT NULL DEFAULT false,
  "speed_mps" double precision,
  "road_segment" text,
  "raw_peak_ms2" numeric(7, 3) NOT NULL,
  "delta_ms2" numeric(7, 3) NOT NULL,
  "severity" "road_impact_severity" NOT NULL,
  "confirmation_status" "road_impact_confirmation" NOT NULL DEFAULT 'PENDING',
  "estimated_cost_inr" numeric(8, 2) NOT NULL DEFAULT '0.00',
  "linked_complaint_id" integer REFERENCES "complaints"("id") ON DELETE SET NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "road_impact_events_delta_positive" CHECK ("delta_ms2" > 0),
  CONSTRAINT "road_impact_events_cost_nonneg" CHECK ("estimated_cost_inr" >= 0),
  CONSTRAINT "road_impact_events_lat_range" CHECK ("latitude" IS NULL OR ("latitude" >= -90 AND "latitude" <= 90)),
  CONSTRAINT "road_impact_events_lng_range" CHECK ("longitude" IS NULL OR ("longitude" >= -180 AND "longitude" <= 180))
);

CREATE INDEX IF NOT EXISTS "road_impact_events_ride_idx" ON "road_impact_events" ("ride_id");
CREATE INDEX IF NOT EXISTS "road_impact_events_citizen_idx" ON "road_impact_events" ("citizen_user_id");
CREATE INDEX IF NOT EXISTS "road_impact_events_geo_idx" ON "road_impact_events" ("latitude", "longitude");
CREATE INDEX IF NOT EXISTS "road_impact_events_severity_idx" ON "road_impact_events" ("severity");
CREATE INDEX IF NOT EXISTS "road_impact_events_status_idx" ON "road_impact_events" ("confirmation_status");
