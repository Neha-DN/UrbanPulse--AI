ALTER TABLE "road_impact_rides"
  ADD COLUMN IF NOT EXISTS "is_simulation_mode" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "simulation_scenario" text;

CREATE INDEX IF NOT EXISTS "road_impact_rides_sim_mode_idx"
  ON "road_impact_rides" ("is_simulation_mode");
