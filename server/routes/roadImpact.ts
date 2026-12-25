import crypto from 'crypto';
import { Router } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, getPool } from '../../src/db/index.ts';
import {
  auditLogs,
  complaints,
  complaintStatusHistory,
  roadImpactCostRules,
  roadImpactEvents,
  roadImpactRides,
  slaPolicies,
  slaRecords,
  users,
} from '../../src/db/schema.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
  requireRole,
} from '../middleware/auth.ts';
import {
  type RideLifecycleStatus,
  canAcceptRideImpacts,
  canTransitionRideStatus,
  getPgErrorCode,
} from '../services/workflowGuards.ts';
import {
  aggregateImpactHotspots,
  classifyImpactSeverity,
  computeImpactCostEstimate,
  detectPoorRoadStretch,
  downsampleRoutePoints,
  getImpactUnitCostInr,
  haversineMeters,
  ROAD_IMPACT_DETECTION_NOTICE,
  ROAD_IMPACT_ESTIMATE_DISCLAIMER,
  ROAD_IMPACT_SIMULATION_DISCLAIMER,
  ROAD_IMPACT_TEST_MODE_DISCLAIMER,
  type RoadImpactConfirmationStatus,
  type RoadImpactSeverity,
} from '../../src/lib/roadImpact.ts';
import {
  buildRoadImpactCsv,
  buildRoadImpactPdfBuffer,
  type ReportRideData,
} from '../services/roadImpactReport.ts';

const router = Router();
router.use(requireAuthToken, requireAppUser);

let testModeSchemaPromise: Promise<void> | null = null;
async function ensureTestModeSchema(): Promise<void> {
  if (!testModeSchemaPromise) {
    testModeSchemaPromise = (async () => {
      const pool = getPool();
      await pool.query(
        'ALTER TABLE "road_impact_rides" ADD COLUMN IF NOT EXISTS "is_test_mode" boolean NOT NULL DEFAULT false;'
      );
      await pool.query(
        'ALTER TABLE "road_impact_rides" ADD COLUMN IF NOT EXISTS "is_simulation_mode" boolean NOT NULL DEFAULT false;'
      );
      await pool.query(
        'ALTER TABLE "road_impact_rides" ADD COLUMN IF NOT EXISTS "simulation_scenario" text;'
      );
      await pool.query(
        'CREATE INDEX IF NOT EXISTS "road_impact_rides_test_mode_idx" ON "road_impact_rides" ("is_test_mode");'
      );
      await pool.query(
        'CREATE INDEX IF NOT EXISTS "road_impact_rides_sim_mode_idx" ON "road_impact_rides" ("is_simulation_mode");'
      );
    })().catch((err) => {
      testModeSchemaPromise = null;
      throw err;
    });
  }
  await testModeSchemaPromise;
}

router.use(async (_req, res, next) => {
  try {
    await ensureTestModeSchema();
    next();
  } catch (err) {
    console.error('Road impact test-mode schema check failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to verify Road Impact database schema.' });
  }
});

const routePointSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  ts: z.number().finite().positive(),
  acc: z.number().finite().nonnegative().nullable().optional(),
  spd: z.number().finite().nonnegative().nullable().optional(),
});

const startRideSchema = z.object({
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
  isTestMode: z.boolean().default(false),
  isSimulationMode: z.boolean().default(false),
  simulationScenario: z.string().trim().max(80).nullable().optional(),
  title: z.string().trim().max(140).optional(),
  routeConsent: z.boolean().default(false),
  baselineMagnitudeMs2: z.number().finite().min(0).max(50),
  baselineNoiseStdMs2: z.number().finite().min(0).max(30),
  calibrationSamples: z.number().int().min(5).max(5000),
  minorThresholdMs2: z.number().finite().min(1).max(40).optional(),
  moderateThresholdMs2: z.number().finite().min(2).max(60).optional(),
  severeThresholdMs2: z.number().finite().min(3).max(80).optional(),
  cooldownMs: z.number().int().min(300).max(10000).optional(),
  deviceInfo: z.string().trim().max(300).optional(),
});

const updateRideSchema = z.object({
  status: z.enum(['ACTIVE', 'PAUSED', 'COMPLETED', 'INTERRUPTED']).optional(),
  title: z.string().trim().max(140).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  routeConsent: z.boolean().optional(),
  durationSeconds: z.number().int().min(0).max(604800).optional(),
  distanceMeters: z.number().finite().min(0).max(5_000_000).optional(),
  includePoorStretchCost: z.boolean().optional(),
  gpsRoute: z.array(routePointSchema).max(2000).nullable().optional(),
});

const impactItemSchema = z.object({
  eventCode: z.string().trim().min(4).max(64).optional(),
  recordedAt: z.string().datetime(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  gpsAccuracyMeters: z.number().finite().min(0).max(50000).nullable().optional(),
  speedMps: z.number().finite().min(0).max(120).nullable().optional(),
  roadSegment: z.string().trim().max(240).nullable().optional(),
  rawPeakMs2: z.number().finite().min(0).max(200),
  deltaMs2: z.number().finite().positive().max(200),
  notes: z.string().trim().max(600).nullable().optional(),
});

const batchImpactsSchema = z.object({
  impacts: z.array(impactItemSchema).min(1).max(200),
});

const updateImpactSchema = z.object({
  severity: z.enum(['MINOR', 'MODERATE', 'SEVERE']).optional(),
  confirmationStatus: z.enum(['PENDING', 'CONFIRMED', 'FALSE_DETECTION']).optional(),
  notes: z.string().trim().max(600).nullable().optional(),
  roadSegment: z.string().trim().max(240).nullable().optional(),
});

const updateConfigSchema = z.object({
  minorCostInr: z.number().finite().min(0).max(100000),
  moderateCostInr: z.number().finite().min(0).max(100000),
  severeCostInr: z.number().finite().min(0).max(100000),
  poorRoadStretchCostInr: z.number().finite().min(0).max(100000),
  minorThresholdMs2: z.number().finite().min(1).max(40),
  moderateThresholdMs2: z.number().finite().min(2).max(60),
  severeThresholdMs2: z.number().finite().min(3).max(80),
  cooldownMs: z.number().int().min(300).max(10000),
  poorAccuracyMeters: z.number().int().min(5).max(500),
  poorStretchMinImpacts: z.number().int().min(2).max(50),
  poorStretchRadiusMeters: z.number().int().min(30).max(2000),
  disclaimer: z.string().trim().min(10).max(500).optional(),
});

const combinedReportSchema = z.object({
  rideIds: z.array(z.number().int().positive()).min(1).max(50),
});

function genRideCode(isTestMode = false, isSimulationMode = false): string {
  const year = new Date().getUTCFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  if (isSimulationMode) return `RIT-SIM-${year}-${suffix}`;
  return isTestMode ? `RIT-TEST-${year}-${suffix}` : `RIT-${year}-${suffix}`;
}

function genEventCode(): string {
  return `IMP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function genComplaintCode(): string {
  const year = new Date().getUTCFullYear();
  return `UP-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

async function getActiveRules() {
  const db = getDb();
  const [existing] = await db
    .select()
    .from(roadImpactCostRules)
    .where(eq(roadImpactCostRules.ruleKey, 'DEFAULT'))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(roadImpactCostRules)
    .values({ ruleKey: 'DEFAULT' })
    .onConflictDoNothing()
    .returning();
  if (created) return created;

  const [retry] = await db
    .select()
    .from(roadImpactCostRules)
    .where(eq(roadImpactCostRules.ruleKey, 'DEFAULT'))
    .limit(1);
  if (!retry) throw new Error('Unable to initialize road impact configuration.');
  return retry;
}

function serializeRules(r: typeof roadImpactCostRules.$inferSelect) {
  return {
    minorCostInr: Number(r.minorCostInr),
    moderateCostInr: Number(r.moderateCostInr),
    severeCostInr: Number(r.severeCostInr),
    poorRoadStretchCostInr: Number(r.poorRoadStretchCostInr),
    minorThresholdMs2: Number(r.minorThresholdMs2),
    moderateThresholdMs2: Number(r.moderateThresholdMs2),
    severeThresholdMs2: Number(r.severeThresholdMs2),
    cooldownMs: r.cooldownMs,
    poorAccuracyMeters: r.poorAccuracyMeters,
    poorStretchMinImpacts: r.poorStretchMinImpacts,
    poorStretchRadiusMeters: r.poorStretchRadiusMeters,
    disclaimer: r.disclaimer,
    updatedAt: r.updatedAt,
  };
}

function serializeRide(r: typeof roadImpactRides.$inferSelect) {
  return {
    id: r.id,
    rideCode: r.rideCode,
    citizenUserId: r.citizenUserId,
    status: r.status,
    isTestMode: r.isTestMode,
    isSimulationMode: r.isSimulationMode,
    simulationScenario: r.simulationScenario ?? null,
    title: r.title,
    notes: r.notes,
    routeConsent: r.routeConsent,
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt ? r.endedAt.toISOString() : null,
    durationSeconds: r.durationSeconds,
    distanceMeters: r.distanceMeters,
    baselineMagnitudeMs2: Number(r.baselineMagnitudeMs2),
    baselineNoiseStdMs2: Number(r.baselineNoiseStdMs2),
    calibrationSamples: r.calibrationSamples,
    minorThresholdMs2: Number(r.minorThresholdMs2),
    moderateThresholdMs2: Number(r.moderateThresholdMs2),
    severeThresholdMs2: Number(r.severeThresholdMs2),
    cooldownMs: r.cooldownMs,
    minorCount: r.minorCount,
    moderateCount: r.moderateCount,
    severeCount: r.severeCount,
    totalImpacts: r.totalImpacts,
    poorStretchDetected: r.poorStretchDetected,
    includePoorStretchCost: r.includePoorStretchCost,
    minorUnitCostInr: Number(r.minorUnitCostInr),
    moderateUnitCostInr: Number(r.moderateUnitCostInr),
    severeUnitCostInr: Number(r.severeUnitCostInr),
    poorStretchUnitCostInr: Number(r.poorStretchUnitCostInr),
    estimatedCostInr: Number(r.estimatedCostInr),
    gpsRoute: r.routeConsent ? (r.gpsRouteJson ?? []) : [],
    routePointCount: Array.isArray(r.gpsRouteJson) ? r.gpsRouteJson.length : 0,
    deviceInfo: r.deviceInfo,
    disclaimer: r.isSimulationMode
      ? ROAD_IMPACT_SIMULATION_DISCLAIMER
      : r.isTestMode
      ? ROAD_IMPACT_TEST_MODE_DISCLAIMER
      : ROAD_IMPACT_ESTIMATE_DISCLAIMER,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function serializeEvent(
  e: typeof roadImpactEvents.$inferSelect,
  linkedComplaintCode?: string | null
) {
  return {
    id: e.id,
    rideId: e.rideId,
    eventCode: e.eventCode,
    recordedAt: e.recordedAt.toISOString(),
    latitude: e.latitude,
    longitude: e.longitude,
    gpsAccuracyMeters: e.gpsAccuracyMeters,
    locationApproximate: e.locationApproximate,
    speedMps: e.speedMps,
    roadSegment: e.roadSegment,
    rawPeakMs2: Number(e.rawPeakMs2),
    deltaMs2: Number(e.deltaMs2),
    severity: e.severity,
    confirmationStatus: e.confirmationStatus,
    estimatedCostInr: Number(e.estimatedCostInr),
    linkedComplaintId: e.linkedComplaintId,
    linkedComplaintCode: linkedComplaintCode ?? null,
    notes: e.notes,
    notice: ROAD_IMPACT_DETECTION_NOTICE,
  };
}

type DbLike =
  | ReturnType<typeof getDb>
  | Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

async function recalculateRideTotals(
  tx: DbLike,
  rideId: number,
  rules: typeof roadImpactCostRules.$inferSelect
) {
  const [ride] = await tx
    .select()
    .from(roadImpactRides)
    .where(eq(roadImpactRides.id, rideId))
    .limit(1);
  if (!ride) return null;

  const events = await tx
    .select()
    .from(roadImpactEvents)
    .where(eq(roadImpactEvents.rideId, rideId));

  let minorCount = 0;
  let moderateCount = 0;
  let severeCount = 0;
  let confirmedMinorCount = 0;
  let confirmedModerateCount = 0;
  let confirmedSevereCount = 0;

  for (const e of events) {
    if (e.confirmationStatus === 'FALSE_DETECTION') continue;
    if (e.severity === 'MINOR') minorCount += 1;
    else if (e.severity === 'MODERATE') moderateCount += 1;
    else if (e.severity === 'SEVERE') severeCount += 1;

    if (e.confirmationStatus === 'CONFIRMED' || e.confirmationStatus === 'CONVERTED_TO_COMPLAINT') {
      if (e.severity === 'MINOR') confirmedMinorCount += 1;
      else if (e.severity === 'MODERATE') confirmedModerateCount += 1;
      else if (e.severity === 'SEVERE') confirmedSevereCount += 1;
    }
  }

  const totalImpacts = minorCount + moderateCount + severeCount;
  const poorStretchDetected = detectPoorRoadStretch(
    events.map((e) => ({
      latitude: e.latitude,
      longitude: e.longitude,
      confirmationStatus: e.confirmationStatus as RoadImpactConfirmationStatus,
    })),
    rules.poorStretchMinImpacts,
    rules.poorStretchRadiusMeters
  );

  // In Test Mode or Simulation Mode, calculate illustrative estimate immediately from all
  // non-false-detection impacts. Live sensor rides remain strictly confirmed-only.
  const immediateEstimate = ride.isTestMode || ride.isSimulationMode;
  const cost = computeImpactCostEstimate({
    minorCount: immediateEstimate ? minorCount : confirmedMinorCount,
    moderateCount: immediateEstimate ? moderateCount : confirmedModerateCount,
    severeCount: immediateEstimate ? severeCount : confirmedSevereCount,
    poorStretchDetected,
    includePoorStretchCost: ride.includePoorStretchCost,
    minorUnitCostInr: Number(ride.minorUnitCostInr),
    moderateUnitCostInr: Number(ride.moderateUnitCostInr),
    severeUnitCostInr: Number(ride.severeUnitCostInr),
    poorStretchUnitCostInr: Number(ride.poorStretchUnitCostInr),
  });

  const [updated] = await tx
    .update(roadImpactRides)
    .set({
      minorCount,
      moderateCount,
      severeCount,
      totalImpacts,
      poorStretchDetected,
      estimatedCostInr: cost.totalEstimatedInr.toFixed(2),
      updatedAt: new Date(),
    })
    .where(eq(roadImpactRides.id, rideId))
    .returning();

  return updated ?? ride;
}

async function loadReportRideData(
  rideIds: number[],
  ownerFilterUserId: number | null
): Promise<ReportRideData[]> {
  const db = getDb();
  const whereClause =
    ownerFilterUserId !== null
      ? and(inArray(roadImpactRides.id, rideIds), eq(roadImpactRides.citizenUserId, ownerFilterUserId))
      : inArray(roadImpactRides.id, rideIds);

  const rides = await db
    .select()
    .from(roadImpactRides)
    .where(whereClause)
    .orderBy(desc(roadImpactRides.startedAt));

  if (rides.length === 0) return [];
  const validIds = rides.map((r) => r.id);

  const events = await db
    .select()
    .from(roadImpactEvents)
    .where(inArray(roadImpactEvents.rideId, validIds))
    .orderBy(roadImpactEvents.recordedAt);

  const complaintIds = [
    ...new Set(events.map((e) => e.linkedComplaintId).filter((id): id is number => id !== null)),
  ];
  const complaintMap = new Map<number, string>();
  if (complaintIds.length > 0) {
    const compRows = await db
      .select({ id: complaints.id, trackingCode: complaints.trackingCode })
      .from(complaints)
      .where(inArray(complaints.id, complaintIds));
    for (const c of compRows) complaintMap.set(c.id, c.trackingCode);
  }

  return rides.map((r) => {
    const rideEvents = events.filter((e) => e.rideId === r.id);
    return {
      rideCode: r.rideCode,
      isTestMode: r.isTestMode,
      isSimulationMode: r.isSimulationMode,
      simulationScenario: r.simulationScenario ?? null,
      title: r.title,
      status: r.status,
      startedAt: r.startedAt.toISOString(),
      endedAt: r.endedAt ? r.endedAt.toISOString() : null,
      durationSeconds: r.durationSeconds,
      distanceMeters: r.distanceMeters,
      baselineMagnitudeMs2: Number(r.baselineMagnitudeMs2),
      baselineNoiseStdMs2: Number(r.baselineNoiseStdMs2),
      calibrationSamples: r.calibrationSamples,
      minorThresholdMs2: Number(r.minorThresholdMs2),
      moderateThresholdMs2: Number(r.moderateThresholdMs2),
      severeThresholdMs2: Number(r.severeThresholdMs2),
      cooldownMs: r.cooldownMs,
      minorCount: r.minorCount,
      moderateCount: r.moderateCount,
      severeCount: r.severeCount,
      totalImpacts: r.totalImpacts,
      poorStretchDetected: r.poorStretchDetected,
      includePoorStretchCost: r.includePoorStretchCost,
      minorUnitCostInr: Number(r.minorUnitCostInr),
      moderateUnitCostInr: Number(r.moderateUnitCostInr),
      severeUnitCostInr: Number(r.severeUnitCostInr),
      poorStretchUnitCostInr: Number(r.poorStretchUnitCostInr),
      estimatedCostInr: Number(r.estimatedCostInr),
      routeConsent: r.routeConsent,
      routePointCount: Array.isArray(r.gpsRouteJson) ? r.gpsRouteJson.length : 0,
      citizenNotes: r.notes,
      impacts: rideEvents.map((e) => ({
        eventCode: e.eventCode,
        recordedAt: e.recordedAt.toISOString(),
        latitude: e.latitude,
        longitude: e.longitude,
        gpsAccuracyMeters: e.gpsAccuracyMeters,
        locationApproximate: e.locationApproximate,
        speedMps: e.speedMps,
        roadSegment: e.roadSegment,
        rawPeakMs2: Number(e.rawPeakMs2),
        deltaMs2: Number(e.deltaMs2),
        severity: e.severity,
        confirmationStatus: e.confirmationStatus,
        estimatedCostInr: Number(e.estimatedCostInr),
        linkedComplaintCode: e.linkedComplaintId ? (complaintMap.get(e.linkedComplaintId) ?? null) : null,
        notes: e.notes,
      })),
    };
  });
}

// ==============================================================================
// Configuration & Cost Estimation Rules
// ==============================================================================
router.get('/config', async (_req, res) => {
  try {
    const rules = await getActiveRules();
    res.json({ config: serializeRules(rules) });
  } catch (err) {
    console.error('Road impact config fetch failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to load road impact configuration.' });
  }
});

router.patch('/admin/config', requireRole('ADMINISTRATOR'), async (req: AuthenticatedRequest, res) => {
  const parsed = updateConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid configuration values.' });
    return;
  }
  const d = parsed.data;
  if (!(d.minorThresholdMs2 < d.moderateThresholdMs2 && d.moderateThresholdMs2 < d.severeThresholdMs2)) {
    res.status(400).json({
      error: 'INVALID_THRESHOLDS',
      message: 'Thresholds must satisfy: Minor < Moderate < Severe.',
    });
    return;
  }

  try {
    const db = getDb();
    await getActiveRules();
    const [updated] = await db
      .update(roadImpactCostRules)
      .set({
        minorCostInr: d.minorCostInr.toFixed(2),
        moderateCostInr: d.moderateCostInr.toFixed(2),
        severeCostInr: d.severeCostInr.toFixed(2),
        poorRoadStretchCostInr: d.poorRoadStretchCostInr.toFixed(2),
        minorThresholdMs2: d.minorThresholdMs2.toFixed(2),
        moderateThresholdMs2: d.moderateThresholdMs2.toFixed(2),
        severeThresholdMs2: d.severeThresholdMs2.toFixed(2),
        cooldownMs: d.cooldownMs,
        poorAccuracyMeters: d.poorAccuracyMeters,
        poorStretchMinImpacts: d.poorStretchMinImpacts,
        poorStretchRadiusMeters: d.poorStretchRadiusMeters,
        disclaimer: d.disclaimer ?? ROAD_IMPACT_ESTIMATE_DISCLAIMER,
        updatedByUserId: req.appUser!.id,
        updatedAt: new Date(),
      })
      .where(eq(roadImpactCostRules.ruleKey, 'DEFAULT'))
      .returning();

    await db.insert(auditLogs).values({
      actorUserId: req.appUser!.id,
      actorRole: req.appUser!.role,
      action: 'ROAD_IMPACT_CONFIG_UPDATED',
      entityType: 'ROAD_IMPACT_CONFIG',
      entityId: String(updated!.id),
      detailsJson: d,
    });

    res.json({ config: serializeRules(updated!) });
  } catch (err) {
    console.error('Road impact config update failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to update road impact configuration.' });
  }
});

// ==============================================================================
// Aggregated Hotspots & Admin Road Condition Analytics (Zero Citizen PII)
// ==============================================================================
router.get('/hotspots', async (_req, res) => {
  try {
    const db = getDb();
    const impacts = await db
      .select({
        latitude: roadImpactEvents.latitude,
        longitude: roadImpactEvents.longitude,
        severity: roadImpactEvents.severity,
        confirmationStatus: roadImpactEvents.confirmationStatus,
        roadSegment: roadImpactEvents.roadSegment,
        recordedAt: roadImpactEvents.recordedAt,
        linkedComplaintId: roadImpactEvents.linkedComplaintId,
      })
      .from(roadImpactEvents)
      .innerJoin(roadImpactRides, eq(roadImpactRides.id, roadImpactEvents.rideId))
      .where(and(eq(roadImpactRides.isTestMode, false), eq(roadImpactRides.isSimulationMode, false)))
      .orderBy(desc(roadImpactEvents.recordedAt))
      .limit(2000);

    const potholeComplaints = await db
      .select({
        id: complaints.id,
        trackingCode: complaints.trackingCode,
        status: complaints.status,
        latitude: complaints.latitude,
        longitude: complaints.longitude,
      })
      .from(complaints)
      .where(eq(complaints.category, 'POTHOLE_ROAD_DAMAGE'));

    const hotspots = aggregateImpactHotspots({
      impacts: impacts.map((i) => ({
        ...i,
        severity: i.severity as RoadImpactSeverity,
        confirmationStatus: i.confirmationStatus as RoadImpactConfirmationStatus,
      })),
      potholeComplaints,
      clusterRadiusMeters: 100,
    });

    res.json({
      hotspots,
      totalImpactsAnalyzed: impacts.length,
      notice: ROAD_IMPACT_DETECTION_NOTICE,
    });
  } catch (err) {
    console.error('Hotspots query failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to load road impact hotspots.' });
  }
});

router.get('/admin/analytics', requireRole('ADMINISTRATOR'), async (_req, res) => {
  try {
    const db = getDb();
    const rules = await getActiveRules();
    const rides = await db
      .select({
        id: roadImpactRides.id,
        status: roadImpactRides.status,
        distanceMeters: roadImpactRides.distanceMeters,
        estimatedCostInr: roadImpactRides.estimatedCostInr,
        poorStretchDetected: roadImpactRides.poorStretchDetected,
      })
      .from(roadImpactRides)
      .where(and(eq(roadImpactRides.isTestMode, false), eq(roadImpactRides.isSimulationMode, false)));

    const impacts = await db
      .select({
        latitude: roadImpactEvents.latitude,
        longitude: roadImpactEvents.longitude,
        severity: roadImpactEvents.severity,
        confirmationStatus: roadImpactEvents.confirmationStatus,
        roadSegment: roadImpactEvents.roadSegment,
        recordedAt: roadImpactEvents.recordedAt,
        linkedComplaintId: roadImpactEvents.linkedComplaintId,
      })
      .from(roadImpactEvents)
      .innerJoin(roadImpactRides, eq(roadImpactRides.id, roadImpactEvents.rideId))
      .where(and(eq(roadImpactRides.isTestMode, false), eq(roadImpactRides.isSimulationMode, false)))
      .orderBy(desc(roadImpactEvents.recordedAt))
      .limit(3000);

    const potholeComplaints = await db
      .select({
        id: complaints.id,
        trackingCode: complaints.trackingCode,
        status: complaints.status,
        latitude: complaints.latitude,
        longitude: complaints.longitude,
      })
      .from(complaints)
      .where(eq(complaints.category, 'POTHOLE_ROAD_DAMAGE'));

    const active = impacts.filter((i) => i.confirmationStatus !== 'FALSE_DETECTION');
    const hotspots = aggregateImpactHotspots({
      impacts: impacts.map((i) => ({
        ...i,
        severity: i.severity as RoadImpactSeverity,
        confirmationStatus: i.confirmationStatus as RoadImpactConfirmationStatus,
      })),
      potholeComplaints,
      clusterRadiusMeters: 100,
    });

    res.json({
      config: serializeRules(rules),
      totals: {
        totalRides: rides.length,
        completedRides: rides.filter((r) => r.status === 'COMPLETED').length,
        totalDistanceKm: Math.round((rides.reduce((s, r) => s + r.distanceMeters, 0) / 1000) * 100) / 100,
        totalEstimatedInr: Math.round(rides.reduce((s, r) => s + Number(r.estimatedCostInr), 0) * 100) / 100,
        poorStretchRides: rides.filter((r) => r.poorStretchDetected).length,
        totalActiveImpacts: active.length,
        minorCount: active.filter((i) => i.severity === 'MINOR').length,
        moderateCount: active.filter((i) => i.severity === 'MODERATE').length,
        severeCount: active.filter((i) => i.severity === 'SEVERE').length,
        sensorDetectedCount: active.filter((i) => i.confirmationStatus === 'PENDING').length,
        citizenConfirmedCount: active.filter(
          (i) => i.confirmationStatus === 'CONFIRMED' || i.confirmationStatus === 'CONVERTED_TO_COMPLAINT'
        ).length,
        falseDetectionsCount: impacts.filter((i) => i.confirmationStatus === 'FALSE_DETECTION').length,
        adminVerifiedPotholeHotspots: hotspots.filter((h) => h.classification === 'ADMIN_VERIFIED_POTHOLE')
          .length,
        inspectionRecommendedCount: hotspots.filter((h) => h.inspectionRecommended).length,
      },
      hotspots,
      disclaimer: ROAD_IMPACT_ESTIMATE_DISCLAIMER,
    });
  } catch (err) {
    console.error('Road impact admin analytics failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to load road condition analytics.' });
  }
});

// ==============================================================================
// Citizen Rides CRUD & Sensor Impact Persistence
// ==============================================================================
router.get('/rides', requireRole('CITIZEN'), async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const modeFilter = String(req.query['mode'] ?? '').toLowerCase();
    const whereClause =
      modeFilter === 'simulation'
        ? and(eq(roadImpactRides.citizenUserId, req.appUser!.id), eq(roadImpactRides.isSimulationMode, true))
        : modeFilter === 'test'
        ? and(
            eq(roadImpactRides.citizenUserId, req.appUser!.id),
            eq(roadImpactRides.isTestMode, true),
            eq(roadImpactRides.isSimulationMode, false)
          )
        : modeFilter === 'live'
        ? and(
            eq(roadImpactRides.citizenUserId, req.appUser!.id),
            eq(roadImpactRides.isTestMode, false),
            eq(roadImpactRides.isSimulationMode, false)
          )
        : eq(roadImpactRides.citizenUserId, req.appUser!.id);
    const rides = await db
      .select()
      .from(roadImpactRides)
      .where(whereClause)
      .orderBy(desc(roadImpactRides.startedAt));

    res.json({ rides: rides.map(serializeRide) });
  } catch (err) {
    console.error('List rides failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to load ride history.' });
  }
});

router.post('/rides', requireRole('CITIZEN'), async (req: AuthenticatedRequest, res) => {
  const parsed = startRideSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid ride start parameters.' });
    return;
  }

  try {
    const db = getDb();
    const rules = await getActiveRules();
    const data = parsed.data;

    // Idempotency check prevents duplicate rides on mobile retry
    if (data.idempotencyKey) {
      const [existing] = await db
        .select()
        .from(roadImpactRides)
        .where(
          and(
            eq(roadImpactRides.idempotencyKey, data.idempotencyKey),
            eq(roadImpactRides.citizenUserId, req.appUser!.id)
          )
        )
        .limit(1);
      if (existing) {
        res.status(200).json({ ride: serializeRide(existing), duplicate: true });
        return;
      }
    }

    const effectiveTestMode = data.isTestMode || data.isSimulationMode;

    // Prevent accidentally starting a second overlapping active/paused ride in the same mode
    const [activeRide] = await db
      .select()
      .from(roadImpactRides)
      .where(
        and(
          eq(roadImpactRides.citizenUserId, req.appUser!.id),
          eq(roadImpactRides.isTestMode, effectiveTestMode),
          eq(roadImpactRides.isSimulationMode, data.isSimulationMode),
          inArray(roadImpactRides.status, ['ACTIVE', 'PAUSED'])
        )
      )
      .limit(1);
    if (activeRide) {
      res.status(409).json({
        error: 'ACTIVE_RIDE_EXISTS',
        message: `You already have an active ride (${activeRide.rideCode}). Resume or end it before starting a new one.`,
        activeRideId: activeRide.id,
        activeRideCode: activeRide.rideCode,
      });
      return;
    }

    const minorT = data.minorThresholdMs2 ?? Number(rules.minorThresholdMs2);
    const modT = data.moderateThresholdMs2 ?? Number(rules.moderateThresholdMs2);
    const sevT = data.severeThresholdMs2 ?? Number(rules.severeThresholdMs2);
    if (!(minorT < modT && modT < sevT)) {
      res.status(400).json({
        error: 'INVALID_THRESHOLDS',
        message: 'Calibration thresholds must satisfy Minor < Moderate < Severe.',
      });
      return;
    }

    const [created] = await db
      .insert(roadImpactRides)
      .values({
        rideCode: genRideCode(effectiveTestMode, data.isSimulationMode),
        idempotencyKey: data.idempotencyKey ?? null,
        citizenUserId: req.appUser!.id,
        status: 'ACTIVE',
        isTestMode: effectiveTestMode,
        isSimulationMode: data.isSimulationMode,
        simulationScenario: data.isSimulationMode ? (data.simulationScenario ?? 'CUSTOM') : null,
        title: data.title || null,
        routeConsent: data.routeConsent,
        baselineMagnitudeMs2: data.baselineMagnitudeMs2.toFixed(3),
        baselineNoiseStdMs2: data.baselineNoiseStdMs2.toFixed(3),
        calibrationSamples: data.calibrationSamples,
        minorThresholdMs2: minorT.toFixed(3),
        moderateThresholdMs2: modT.toFixed(3),
        severeThresholdMs2: sevT.toFixed(3),
        cooldownMs: data.cooldownMs ?? rules.cooldownMs,
        minorUnitCostInr: rules.minorCostInr,
        moderateUnitCostInr: rules.moderateCostInr,
        severeUnitCostInr: rules.severeCostInr,
        poorStretchUnitCostInr: rules.poorRoadStretchCostInr,
        deviceInfo: data.deviceInfo ?? null,
      })
      .returning();

    res.status(201).json({ ride: serializeRide(created!) });
  } catch (err) {
    if (getPgErrorCode(err) === '23505' && parsed.data.idempotencyKey) {
      try {
        const db = getDb();
        const [existing] = await db
          .select()
          .from(roadImpactRides)
          .where(
            and(
              eq(roadImpactRides.idempotencyKey, parsed.data.idempotencyKey),
              eq(roadImpactRides.citizenUserId, req.appUser!.id)
            )
          )
          .limit(1);
        if (existing) {
          res.status(200).json({ ride: serializeRide(existing), duplicate: true });
          return;
        }
      } catch {
        // Fall through to generic 500
      }
    }
    console.error('Create ride failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to start ride in PostgreSQL.' });
  }
});

router.get('/rides/:id', async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid ride ID.' });
    return;
  }

  try {
    const db = getDb();
    const [ride] = await db
      .select()
      .from(roadImpactRides)
      .where(eq(roadImpactRides.id, id))
      .limit(1);
    if (!ride) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Ride not found.' });
      return;
    }
    if (req.appUser!.role !== 'ADMINISTRATOR' && ride.citizenUserId !== req.appUser!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only view your own rides.' });
      return;
    }

    const events = await db
      .select()
      .from(roadImpactEvents)
      .where(eq(roadImpactEvents.rideId, ride.id))
      .orderBy(desc(roadImpactEvents.recordedAt));

    const compIds = [
      ...new Set(events.map((e) => e.linkedComplaintId).filter((cid): cid is number => cid !== null)),
    ];
    const compMap = new Map<number, string>();
    if (compIds.length > 0) {
      const comps = await db
        .select({ id: complaints.id, trackingCode: complaints.trackingCode })
        .from(complaints)
        .where(inArray(complaints.id, compIds));
      for (const c of comps) compMap.set(c.id, c.trackingCode);
    }

    res.json({
      ride: serializeRide(ride),
      impacts: events.map((e) =>
        serializeEvent(e, e.linkedComplaintId ? (compMap.get(e.linkedComplaintId) ?? null) : null)
      ),
    });
  } catch (err) {
    console.error('Get ride detail failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to load ride details.' });
  }
});

router.patch('/rides/:id', requireRole('CITIZEN'), async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid ride ID.' });
    return;
  }
  const parsed = updateRideSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid ride update payload.' });
    return;
  }

  try {
    const db = getDb();
    const rules = await getActiveRules();
    const result = await db.transaction(async (tx) => {
      const [ride] = await tx
        .select()
        .from(roadImpactRides)
        .where(eq(roadImpactRides.id, id))
        .limit(1);
      if (!ride) return { status: 404 as const };
      if (ride.citizenUserId !== req.appUser!.id) return { status: 403 as const };

      const data = parsed.data;
      if (data.status && !canTransitionRideStatus(ride.status, data.status as RideLifecycleStatus)) {
        return {
          status: 409 as const,
          message: `Ride cannot transition from ${ride.status} to ${data.status}.`,
        };
      }
      const nextConsent = data.routeConsent !== undefined ? data.routeConsent : ride.routeConsent;
      const nextRoute = !nextConsent
        ? null
        : data.gpsRoute !== undefined
        ? data.gpsRoute === null
          ? null
          : downsampleRoutePoints(
              data.gpsRoute.map((p) => ({
                lat: p.lat,
                lng: p.lng,
                ts: p.ts,
                acc: p.acc ?? null,
                spd: p.spd ?? null,
              })),
              600
            )
        : ride.gpsRouteJson;

      const endingNow =
        (data.status === 'COMPLETED' || data.status === 'INTERRUPTED') && !ride.endedAt;

      await tx
        .update(roadImpactRides)
        .set({
          status: data.status ?? ride.status,
          title: data.title !== undefined ? data.title : ride.title,
          notes: data.notes !== undefined ? data.notes : ride.notes,
          routeConsent: nextConsent,
          gpsRouteJson: nextRoute,
          durationSeconds:
            data.durationSeconds !== undefined
              ? Math.max(ride.durationSeconds, data.durationSeconds)
              : ride.durationSeconds,
          distanceMeters:
            data.distanceMeters !== undefined
              ? Math.max(ride.distanceMeters, data.distanceMeters)
              : ride.distanceMeters,
          includePoorStretchCost:
            data.includePoorStretchCost !== undefined
              ? data.includePoorStretchCost
              : ride.includePoorStretchCost,
          endedAt: endingNow ? new Date() : ride.endedAt,
          updatedAt: new Date(),
        })
        .where(eq(roadImpactRides.id, id));

      const recalculated = await recalculateRideTotals(tx, id, rules);
      return { status: 200 as const, ride: recalculated! };
    });

    if (result.status === 404) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Ride not found.' });
      return;
    }
    if (result.status === 403) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only update your own rides.' });
      return;
    }
    if (result.status === 409) {
      res.status(409).json({ error: 'INVALID_RIDE_TRANSITION', message: result.message });
      return;
    }
    res.json({ ride: serializeRide(result.ride) });
  } catch (err) {
    console.error('Update ride failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to update ride.' });
  }
});

router.delete('/rides/:id', requireRole('CITIZEN'), async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid ride ID.' });
    return;
  }

  try {
    const db = getDb();
    const [ride] = await db
      .select()
      .from(roadImpactRides)
      .where(eq(roadImpactRides.id, id))
      .limit(1);
    if (!ride) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Ride not found.' });
      return;
    }
    if (ride.citizenUserId !== req.appUser!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only delete your own rides.' });
      return;
    }

    await db.delete(roadImpactRides).where(eq(roadImpactRides.id, id));
    await db.insert(auditLogs).values({
      actorUserId: req.appUser!.id,
      actorRole: req.appUser!.role,
      action: 'ROAD_IMPACT_RIDE_DELETED',
      entityType: 'ROAD_IMPACT_RIDE',
      entityId: String(id),
      detailsJson: { rideCode: ride.rideCode },
    });

    res.json({ ok: true, deletedId: id });
  } catch (err) {
    console.error('Delete ride failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to delete ride.' });
  }
});

router.post('/rides/:id/impacts', requireRole('CITIZEN'), async (req: AuthenticatedRequest, res) => {
  const rideId = Number(req.params['id']);
  if (!Number.isInteger(rideId) || rideId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid ride ID.' });
    return;
  }
  const parsed = batchImpactsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid impact payload.' });
    return;
  }

  try {
    const db = getDb();
    const rules = await getActiveRules();
    const outcome = await db.transaction(async (tx) => {
      const [ride] = await tx
        .select()
        .from(roadImpactRides)
        .where(eq(roadImpactRides.id, rideId))
        .limit(1);
      if (!ride) return { status: 404 as const };
      if (ride.citizenUserId !== req.appUser!.id) return { status: 403 as const };
      if (!canAcceptRideImpacts(ride.status)) {
        return {
          status: 409 as const,
          message: `Cannot append new sensor impacts to a ${ride.status} ride.`,
        };
      }

      const minorT = Number(ride.minorThresholdMs2);
      const modT = Number(ride.moderateThresholdMs2);
      const sevT = Number(ride.severeThresholdMs2);

      const existingCodes = await tx
        .select({ eventCode: roadImpactEvents.eventCode, recordedAt: roadImpactEvents.recordedAt })
        .from(roadImpactEvents)
        .where(eq(roadImpactEvents.rideId, rideId));
      const knownCodes = new Set(existingCodes.map((e) => e.eventCode));
      const timestamps = existingCodes.map((e) => e.recordedAt.getTime());

      const inserted: Array<typeof roadImpactEvents.$inferSelect> = [];
      let skippedCount = 0;

      for (const item of parsed.data.impacts) {
        const code = item.eventCode ?? genEventCode();
        if (knownCodes.has(code)) {
          skippedCount += 1;
          continue;
        }
        const tsMs = new Date(item.recordedAt).getTime();
        const severity = classifyImpactSeverity({
          deltaMs2: item.deltaMs2,
          minorThresholdMs2: minorT,
          moderateThresholdMs2: modT,
          severeThresholdMs2: sevT,
        });
        if (!severity) {
          skippedCount += 1;
          continue;
        }

        // Server-side cooldown duplicate check
        const tooClose = timestamps.some((t) => Math.abs(t - tsMs) < ride.cooldownMs);
        if (tooClose) {
          skippedCount += 1;
          continue;
        }

        const acc = item.gpsAccuracyMeters ?? null;
        const hasCoords = typeof item.latitude === 'number' && typeof item.longitude === 'number';
        const locationApproximate = !hasCoords || acc === null || acc > rules.poorAccuracyMeters;

        const initialCostInr =
          ride.isTestMode || ride.isSimulationMode
            ? getImpactUnitCostInr(severity, {
                minorUnitCostInr: Number(ride.minorUnitCostInr),
                moderateUnitCostInr: Number(ride.moderateUnitCostInr),
                severeUnitCostInr: Number(ride.severeUnitCostInr),
              })
            : 0;

        const [row] = await tx
          .insert(roadImpactEvents)
          .values({
            rideId,
            citizenUserId: req.appUser!.id,
            eventCode: code,
            recordedAt: new Date(tsMs),
            latitude: hasCoords ? item.latitude! : null,
            longitude: hasCoords ? item.longitude! : null,
            gpsAccuracyMeters: acc,
            locationApproximate,
            speedMps: item.speedMps ?? null,
            roadSegment: item.roadSegment ?? null,
            rawPeakMs2: item.rawPeakMs2.toFixed(3),
            deltaMs2: item.deltaMs2.toFixed(3),
            severity,
            confirmationStatus: 'PENDING',
            // Test mode calculates illustrative compensation immediately; live rides accrue on confirmation.
            estimatedCostInr: initialCostInr.toFixed(2),
            notes: item.notes ?? null,
          })
          .onConflictDoNothing()
          .returning();

        if (row) {
          inserted.push(row);
          knownCodes.add(code);
          timestamps.push(tsMs);
        } else {
          skippedCount += 1;
        }
      }

      const updatedRide = await recalculateRideTotals(tx, rideId, rules);
      return { status: 200 as const, inserted, skippedCount, ride: updatedRide! };
    });

    if (outcome.status === 404) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Ride not found.' });
      return;
    }
    if (outcome.status === 403) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only save impacts to your own rides.' });
      return;
    }
    if (outcome.status === 409) {
      res.status(409).json({ error: 'RIDE_FINALIZED', message: outcome.message });
      return;
    }

    res.status(201).json({
      savedCount: outcome.inserted.length,
      skippedCount: outcome.skippedCount,
      impacts: outcome.inserted.map((e) => serializeEvent(e)),
      ride: serializeRide(outcome.ride),
    });
  } catch (err) {
    console.error('Save impacts failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to save detected impacts.' });
  }
});

router.patch('/impacts/:impactId', requireRole('CITIZEN'), async (req: AuthenticatedRequest, res) => {
  const impactId = Number(req.params['impactId']);
  if (!Number.isInteger(impactId) || impactId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid impact ID.' });
    return;
  }
  const parsed = updateImpactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid impact update payload.' });
    return;
  }

  try {
    const db = getDb();
    const rules = await getActiveRules();
    const result = await db.transaction(async (tx) => {
      const [impact] = await tx
        .select()
        .from(roadImpactEvents)
        .where(eq(roadImpactEvents.id, impactId))
        .limit(1);
      if (!impact) return { status: 404 as const };
      if (impact.citizenUserId !== req.appUser!.id) return { status: 403 as const };

      const [ride] = await tx
        .select()
        .from(roadImpactRides)
        .where(eq(roadImpactRides.id, impact.rideId))
        .limit(1);
      if (!ride) return { status: 404 as const };

      const nextSeverity = (parsed.data.severity ?? impact.severity) as RoadImpactSeverity;
      const nextStatus =
        impact.confirmationStatus === 'CONVERTED_TO_COMPLAINT'
          ? 'CONVERTED_TO_COMPLAINT'
          : (parsed.data.confirmationStatus ?? impact.confirmationStatus);
      const isConfirmed =
        nextStatus === 'CONFIRMED' || nextStatus === 'CONVERTED_TO_COMPLAINT';
      const shouldPrice =
        ride.isTestMode || ride.isSimulationMode
          ? nextStatus !== 'FALSE_DETECTION'
          : isConfirmed;
      const nextCost = !shouldPrice
        ? 0
        : getImpactUnitCostInr(nextSeverity, {
            minorUnitCostInr: Number(ride.minorUnitCostInr),
            moderateUnitCostInr: Number(ride.moderateUnitCostInr),
            severeUnitCostInr: Number(ride.severeUnitCostInr),
          });

      const [updatedEvent] = await tx
        .update(roadImpactEvents)
        .set({
          severity: nextSeverity,
          confirmationStatus: nextStatus,
          estimatedCostInr: nextCost.toFixed(2),
          notes: parsed.data.notes !== undefined ? parsed.data.notes : impact.notes,
          roadSegment:
            parsed.data.roadSegment !== undefined ? parsed.data.roadSegment : impact.roadSegment,
          updatedAt: new Date(),
        })
        .where(eq(roadImpactEvents.id, impactId))
        .returning();

      const updatedRide = await recalculateRideTotals(tx, ride.id, rules);
      return { status: 200 as const, event: updatedEvent!, ride: updatedRide! };
    });

    if (result.status === 404) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Impact event not found.' });
      return;
    }
    if (result.status === 403) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only update your own impact events.' });
      return;
    }

    res.json({ impact: serializeEvent(result.event), ride: serializeRide(result.ride) });
  } catch (err) {
    console.error('Update impact failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to update impact event.' });
  }
});

router.delete('/impacts/:impactId', requireRole('CITIZEN'), async (req: AuthenticatedRequest, res) => {
  const impactId = Number(req.params['impactId']);
  if (!Number.isInteger(impactId) || impactId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid impact ID.' });
    return;
  }

  try {
    const db = getDb();
    const rules = await getActiveRules();
    const result = await db.transaction(async (tx) => {
      const [impact] = await tx
        .select()
        .from(roadImpactEvents)
        .where(eq(roadImpactEvents.id, impactId))
        .limit(1);
      if (!impact) return { status: 404 as const };
      if (impact.citizenUserId !== req.appUser!.id) return { status: 403 as const };
      if (impact.confirmationStatus === 'CONVERTED_TO_COMPLAINT' && impact.linkedComplaintId) {
        return {
          status: 409 as const,
          message: 'This impact is already linked to a submitted civic complaint and cannot be deleted.',
        };
      }

      await tx.delete(roadImpactEvents).where(eq(roadImpactEvents.id, impactId));
      const updatedRide = await recalculateRideTotals(tx, impact.rideId, rules);
      return { status: 200 as const, ride: updatedRide! };
    });

    if (result.status === 404) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Impact event not found.' });
      return;
    }
    if (result.status === 403) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only delete your own impact events.' });
      return;
    }
    if (result.status === 409) {
      res.status(409).json({ error: 'IMPACT_LINKED', message: result.message });
      return;
    }

    res.json({ ok: true, deletedId: impactId, ride: serializeRide(result.ride) });
  } catch (err) {
    console.error('Delete impact failed:', err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Unable to delete impact event.' });
  }
});

// Convert confirmed impact into an UrbanPulse AI POTHOLE_ROAD_DAMAGE complaint (deduplicated within 60m)
router.post(
  '/impacts/:impactId/convert-complaint',
  requireRole('CITIZEN'),
  async (req: AuthenticatedRequest, res) => {
    const impactId = Number(req.params['impactId']);
    if (!Number.isInteger(impactId) || impactId <= 0) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid impact ID.' });
      return;
    }

    try {
      const db = getDb();
      const rules = await getActiveRules();
      const result = await db.transaction(async (tx) => {
        const [impact] = await tx
          .select()
          .from(roadImpactEvents)
          .where(eq(roadImpactEvents.id, impactId))
          .limit(1);
        if (!impact) return { status: 404 as const };
        if (impact.citizenUserId !== req.appUser!.id) return { status: 403 as const };
        const [parentRideCheck] = await tx
          .select({
            isTestMode: roadImpactRides.isTestMode,
            isSimulationMode: roadImpactRides.isSimulationMode,
          })
          .from(roadImpactRides)
          .where(eq(roadImpactRides.id, impact.rideId))
          .limit(1);
        if (parentRideCheck?.isSimulationMode) {
          return {
            status: 400 as const,
            errorCode: 'SIMULATION_MODE_NO_COMPLAINT',
            message: 'Software simulation impacts cannot be converted into official municipal complaints or claims.',
          };
        }
        if (parentRideCheck?.isTestMode) {
          return {
            status: 400 as const,
            errorCode: 'TEST_MODE_NO_COMPLAINT',
            message: 'Test mode sessions cannot be converted into official municipal complaints or claims.',
          };
        }
        if (impact.confirmationStatus === 'FALSE_DETECTION') {
          return { status: 400 as const, errorCode: 'BAD_REQUEST', message: 'False detections cannot be converted into complaints.' };
        }
        if (impact.linkedComplaintId) {
          const [existingLinked] = await tx
            .select({ id: complaints.id, trackingCode: complaints.trackingCode, status: complaints.status })
            .from(complaints)
            .where(eq(complaints.id, impact.linkedComplaintId))
            .limit(1);
          if (existingLinked) {
            return { status: 200 as const, duplicate: true, complaint: existingLinked };
          }
        }
        if (impact.latitude === null || impact.longitude === null) {
          return {
            status: 400 as const,
            message:
              'This impact has no recorded GPS coordinates. Report the pothole manually using the Report Issue page.',
          };
        }

        // Deduplicate against existing non-rejected pothole complaints within 60 meters
        const openPotholes = await tx
          .select({
            id: complaints.id,
            trackingCode: complaints.trackingCode,
            status: complaints.status,
            latitude: complaints.latitude,
            longitude: complaints.longitude,
          })
          .from(complaints)
          .where(
            and(
              eq(complaints.category, 'POTHOLE_ROAD_DAMAGE'),
              inArray(complaints.status, [
                'SUBMITTED',
                'AI_ANALYSIS_PENDING',
                'AWAITING_ASSIGNMENT',
                'VERIFIED',
                'ASSIGNED',
                'IN_PROGRESS',
                'AWAITING_VERIFICATION',
                'ESCALATED',
              ])
            )
          );

        const nearby = openPotholes.find(
          (c) => haversineMeters(c.latitude, c.longitude, impact.latitude!, impact.longitude!) <= 60
        );
        if (nearby) {
          const [parentRide] = await tx
            .select()
            .from(roadImpactRides)
            .where(eq(roadImpactRides.id, impact.rideId))
            .limit(1);
          const confirmedCost = !parentRide
            ? Number(impact.estimatedCostInr)
            : impact.severity === 'SEVERE'
            ? Number(parentRide.severeUnitCostInr)
            : impact.severity === 'MODERATE'
            ? Number(parentRide.moderateUnitCostInr)
            : Number(parentRide.minorUnitCostInr);
          await tx
            .update(roadImpactEvents)
            .set({
              linkedComplaintId: nearby.id,
              confirmationStatus: 'CONVERTED_TO_COMPLAINT',
              estimatedCostInr: confirmedCost.toFixed(2),
              updatedAt: new Date(),
            })
            .where(eq(roadImpactEvents.id, impact.id));
          await recalculateRideTotals(tx, impact.rideId, rules);
          return { status: 200 as const, duplicate: true, complaint: nearby };
        }

        const priority =
          impact.severity === 'SEVERE'
            ? 'HIGH'
            : impact.severity === 'MODERATE'
            ? 'MEDIUM'
            : 'LOW';

        const [policy] = await tx
          .select()
          .from(slaPolicies)
          .where(
            and(
              eq(slaPolicies.category, 'POTHOLE_ROAD_DAMAGE'),
              eq(slaPolicies.priority, priority),
              eq(slaPolicies.isActive, true)
            )
          )
          .limit(1);
        const targetHours = policy?.targetHours ?? 24;
        const dueAt = new Date(Date.now() + targetHours * 3600_000);

        const trackingCode = genComplaintCode();
        const [complaint] = await tx
          .insert(complaints)
          .values({
            trackingCode,
            idempotencyKey: `rit-impact-${impact.id}`,
            reporterUserId: req.appUser!.id,
            category: 'POTHOLE_ROAD_DAMAGE',
            title: `Potential Road Damage (${impact.severity}) — ${impact.roadSegment || 'Sensor-Tagged Location'}`,
            description: `Submitted from Road Impact Tracker (${impact.eventCode}). Citizen-confirmed potential road impact: delta ${Number(impact.deltaMs2).toFixed(2)} m/s² (peak ${Number(impact.rawPeakMs2).toFixed(2)} m/s²), GPS accuracy ${impact.gpsAccuracyMeters !== null ? `±${Math.round(impact.gpsAccuracyMeters)}m` : 'unknown'}${impact.locationApproximate ? ' (approximate)' : ''}.${impact.notes ? ` Note: ${impact.notes}` : ''}`,
            priority,
            priorityFactors: [
              `Converted from citizen-confirmed ${impact.severity} road impact (${impact.eventCode})`,
              `Measured acceleration delta: ${Number(impact.deltaMs2).toFixed(2)} m/s² above calibrated baseline`,
              impact.locationApproximate
                ? 'GPS accuracy flagged as approximate — verify exact spot on inspection'
                : `GPS accuracy: ±${Math.round(impact.gpsAccuracyMeters ?? 0)}m`,
            ],
            status: 'AWAITING_ASSIGNMENT',
            latitude: impact.latitude,
            longitude: impact.longitude,
            addressText: impact.roadSegment ?? null,
            locationSource: 'GPS',
            slaDeadlineAt: dueAt,
          })
          .returning();

        await tx.insert(slaRecords).values({
          complaintId: complaint!.id,
          policyId: policy?.id ?? null,
          targetHours,
          dueAt,
        });

        await tx.insert(complaintStatusHistory).values({
          complaintId: complaint!.id,
          fromStatus: null,
          toStatus: 'AWAITING_ASSIGNMENT',
          changedByUserId: req.appUser!.id,
          reason: `Created from Road Impact Tracker event ${impact.eventCode}.`,
        });

        const [parentRide] = await tx
          .select()
          .from(roadImpactRides)
          .where(eq(roadImpactRides.id, impact.rideId))
          .limit(1);
        const confirmedCost = !parentRide
          ? Number(impact.estimatedCostInr)
          : impact.severity === 'SEVERE'
          ? Number(parentRide.severeUnitCostInr)
          : impact.severity === 'MODERATE'
          ? Number(parentRide.moderateUnitCostInr)
          : Number(parentRide.minorUnitCostInr);

        await tx
          .update(roadImpactEvents)
          .set({
            linkedComplaintId: complaint!.id,
            confirmationStatus: 'CONVERTED_TO_COMPLAINT',
            estimatedCostInr: confirmedCost.toFixed(2),
            updatedAt: new Date(),
          })
          .where(eq(roadImpactEvents.id, impact.id));
        await recalculateRideTotals(tx, impact.rideId, rules);

        await tx.insert(auditLogs).values({
          actorUserId: req.appUser!.id,
          actorRole: req.appUser!.role,
          action: 'ROAD_IMPACT_CONVERTED_TO_COMPLAINT',
          entityType: 'COMPLAINT',
          entityId: String(complaint!.id),
          detailsJson: { impactId: impact.id, eventCode: impact.eventCode, trackingCode },
        });

        return {
          status: 201 as const,
          duplicate: false,
          complaint: { id: complaint!.id, trackingCode: complaint!.trackingCode, status: complaint!.status },
        };
      });

      if (result.status === 404) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Impact event not found.' });
        return;
      }
      if (result.status === 403) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'You can only convert your own impacts.' });
        return;
      }
      if (result.status === 400) {
        res.status(400).json({ error: result.errorCode ?? 'BAD_REQUEST', message: result.message });
        return;
      }
      res.status(result.status).json({
        duplicate: result.duplicate,
        complaint: result.complaint,
        message: result.duplicate
          ? `Linked to existing pothole complaint ${result.complaint.trackingCode} at this location to avoid duplicates.`
          : `Created pothole complaint ${result.complaint.trackingCode}.`,
      });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        try {
          const db = getDb();
          const [existing] = await db
            .select({ id: complaints.id, trackingCode: complaints.trackingCode, status: complaints.status })
            .from(complaints)
            .where(eq(complaints.idempotencyKey, `rit-impact-${impactId}`))
            .limit(1);
          if (existing) {
            res.status(200).json({
              duplicate: true,
              complaint: existing,
              message: `Linked to existing pothole complaint ${existing.trackingCode} at this location to avoid duplicates.`,
            });
            return;
          }
        } catch {
          // Fall through to generic 500
        }
      }
      console.error('Convert impact to complaint failed:', err);
      res.status(500).json({ error: 'DB_ERROR', message: 'Unable to convert impact into a complaint.' });
    }
  }
);

// ==============================================================================
// Accountability Report Generation (PDF & CSV)
// ==============================================================================
router.get('/rides/:id/report', async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params['id']);
  const format = String(req.query['format'] ?? 'pdf').toLowerCase();
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid ride ID.' });
    return;
  }
  if (format !== 'pdf' && format !== 'csv') {
    res.status(400).json({ error: 'INVALID_FORMAT', message: 'Format must be pdf or csv.' });
    return;
  }

  try {
    const ownerFilter = req.appUser!.role === 'ADMINISTRATOR' ? null : req.appUser!.id;
    const rides = await loadReportRideData([id], ownerFilter);
    if (rides.length === 0) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Ride not found or access denied.' });
      return;
    }

    const db = getDb();
    const [ownerRow] = await db
      .select({ fullName: users.fullName })
      .from(roadImpactRides)
      .innerJoin(users, eq(users.id, roadImpactRides.citizenUserId))
      .where(eq(roadImpactRides.id, id))
      .limit(1);
    const citizenName = ownerRow?.fullName ?? req.appUser!.fullName;
    const rideCode = rides[0]!.rideCode;

    if (format === 'csv') {
      const csv = buildRoadImpactCsv(rides, citizenName);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="road-impact-${rideCode}.csv"`);
      res.send(csv);
      return;
    }

    const pdf = await buildRoadImpactPdfBuffer(rides, citizenName);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="road-impact-${rideCode}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('Single ride report failed:', err);
    res.status(500).json({ error: 'REPORT_ERROR', message: 'Unable to generate accountability report.' });
  }
});

router.post('/reports/combined', requireRole('CITIZEN'), async (req: AuthenticatedRequest, res) => {
  const format = String(req.query['format'] ?? 'pdf').toLowerCase();
  if (format !== 'pdf' && format !== 'csv') {
    res.status(400).json({ error: 'INVALID_FORMAT', message: 'Format must be pdf or csv.' });
    return;
  }
  const parsed = combinedReportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Select 1 to 50 valid ride IDs.' });
    return;
  }

  try {
    const rides = await loadReportRideData(parsed.data.rideIds, req.appUser!.id);
    if (rides.length === 0) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'No matching rides found.' });
      return;
    }

    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'csv') {
      const csv = buildRoadImpactCsv(rides, req.appUser!.fullName);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="road-impact-combined-${stamp}.csv"`);
      res.send(csv);
      return;
    }

    const pdf = await buildRoadImpactPdfBuffer(rides, req.appUser!.fullName);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="road-impact-combined-${stamp}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('Combined report failed:', err);
    res.status(500).json({ error: 'REPORT_ERROR', message: 'Unable to generate combined report.' });
  }
});

export default router;
