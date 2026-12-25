ALTER TABLE "road_impact_rides"
  ADD COLUMN IF NOT EXISTS "is_test_mode" boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "road_impact_rides_test_mode_idx"
  ON "road_impact_rides" ("is_test_mode");
