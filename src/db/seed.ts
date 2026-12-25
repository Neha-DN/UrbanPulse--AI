import 'dotenv/config';
import { getDb, getDatabaseConfigStatus } from './index.ts';
import { departments, slaPolicies } from './schema.ts';

/**
 * Idempotent baseline seed for departments and configurable 24-hour SLA policies.
 * Run manually once local PostgreSQL or Cloud SQL is connected: `npx tsx src/db/seed.ts`.
 * Does NOT fabricate citizen complaints, AI predictions, or worker metrics.
 */
async function seed() {
  const status = getDatabaseConfigStatus();
  if (!status.configured) {
    throw new Error('Configure SQL_HOST, SQL_DB_NAME, and SQL_USER before running seed.');
  }

  const db = getDb();

  await db
    .insert(departments)
    .values([
      {
        code: 'SWM',
        name: 'Solid Waste Management',
        description: 'Garbage accumulation, segregation oversight, collection, and facility delivery.',
        defaultSlaHours: 24,
      },
      {
        code: 'ROADS',
        name: 'Roads & Infrastructure',
        description: 'Potholes, asphalt repair, footpath damage, and road obstruction.',
        defaultSlaHours: 48,
      },
      {
        code: 'DRAINAGE',
        name: 'Stormwater & Drainage',
        description: 'Blocked drains, sewage clearing, and follow-up silt/debris transport.',
        defaultSlaHours: 24,
      },
      {
        code: 'FLOOD_RESPONSE',
        name: 'Waterlogging & Emergency Response',
        description: 'Severe waterlogging, runoff obstruction, and public safety clearance.',
        defaultSlaHours: 12,
      },
      {
        code: 'CIVIC_GENERAL',
        name: 'General Civic Works',
        description: 'Other reported urban issues pending triage and departmental routing.',
        defaultSlaHours: 48,
      },
    ])
    .onConflictDoNothing({ target: departments.code });

  await db
    .insert(slaPolicies)
    .values([
      { name: 'Garbage — High', category: 'GARBAGE', priority: 'HIGH', targetHours: 24 },
      { name: 'Garbage — Critical', category: 'GARBAGE', priority: 'CRITICAL', targetHours: 12 },
      { name: 'Garbage — Medium', category: 'GARBAGE', priority: 'MEDIUM', targetHours: 24 },
      { name: 'Drainage — High', category: 'BLOCKED_DRAINAGE', priority: 'HIGH', targetHours: 24 },
      { name: 'Drainage — Critical', category: 'BLOCKED_DRAINAGE', priority: 'CRITICAL', targetHours: 12 },
      { name: 'Waterlogging — Critical', category: 'WATERLOGGING', priority: 'CRITICAL', targetHours: 6 },
      { name: 'Waterlogging — High', category: 'WATERLOGGING', priority: 'HIGH', targetHours: 12 },
      { name: 'Pothole — High', category: 'POTHOLE_ROAD_DAMAGE', priority: 'HIGH', targetHours: 24 },
      { name: 'Other — Medium', category: 'OTHER', priority: 'MEDIUM', targetHours: 48 },
    ])
    .onConflictDoNothing();

  console.log('Seeded departments and default SLA policies.');
  process.exit(0);
}

seed().catch((err) => {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
