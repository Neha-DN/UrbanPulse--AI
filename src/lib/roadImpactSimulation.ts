import {
  calibrateBaseline,
  classifyImpactSeverity,
  computeAccelerationMagnitude,
  computeImpactCostEstimate,
  computeRouteDistanceMeters,
  DEFAULT_IMPACT_COSTS_INR,
  DEFAULT_IMPACT_THRESHOLDS,
  detectPoorRoadStretch,
  roundTo,
  shouldAcceptImpactEvent,
  type CalibrationResult,
  type RoadImpactSeverity,
  type RoutePointInput,
} from './roadImpact.ts';

export type SimulationScenarioKey =
  | 'SMOOTH_ROAD'
  | 'SLIGHTLY_UNEVEN'
  | 'MODERATE_POTHOLES'
  | 'SEVERE_POTHOLES'
  | 'MIXED_CONDITIONS'
  | 'CUSTOM';

export type SimulationRoadCondition = 'GOOD' | 'FAIR' | 'POOR' | 'VERY_POOR';

export interface SimulatedRoutePreset {
  id: string;
  label: string;
  description: string;
  waypoints: Array<{ lat: number; lng: number }>;
}

export const CUSTOM_LOCATION_ROUTE_ID = 'SIM_CURRENT_LOCATION';

export interface CustomSimulationCenter {
  lat: number;
  lng: number;
  accuracyMeters?: number | null;
  label?: string;
}

/**
 * Clearly labeled synthetic test routes for laptop/desktop development testing only.
 * These NEVER represent a user's real GPS location.
 */
export const SIMULATED_ROUTES: SimulatedRoutePreset[] = [
  {
    id: 'SIM_BENGALURU_MG',
    label: 'Simulated Urban Loop — MG Corridor',
    description: 'Predefined 2.4 km synthetic city test loop (not real user GPS).',
    waypoints: [
      { lat: 12.9756, lng: 77.6066 },
      { lat: 12.9751, lng: 77.6118 },
      { lat: 12.9735, lng: 77.6172 },
      { lat: 12.9718, lng: 77.6209 },
      { lat: 12.9749, lng: 77.6231 },
      { lat: 12.9781, lng: 77.6164 },
      { lat: 12.9772, lng: 77.6095 },
    ],
  },
  {
    id: 'SIM_BALLARI_TRACK',
    label: 'Simulated Arterial Track — Ballari Test',
    description: 'Predefined 1.8 km synthetic arterial road segment (not real user GPS).',
    waypoints: [
      { lat: 15.1394, lng: 76.9214 },
      { lat: 15.1422, lng: 76.9248 },
      { lat: 15.1456, lng: 76.9285 },
      { lat: 15.1489, lng: 76.9321 },
      { lat: 15.1515, lng: 76.9362 },
    ],
  },
  {
    id: 'SIM_RING_CORRIDOR',
    label: 'Simulated Ring Corridor — High Speed',
    description: 'Predefined 3.1 km synthetic ring-road corridor (not real user GPS).',
    waypoints: [
      { lat: 12.9172, lng: 77.6229 },
      { lat: 12.9215, lng: 77.6305 },
      { lat: 12.9261, lng: 77.6382 },
      { lat: 12.9314, lng: 77.6448 },
      { lat: 12.9362, lng: 77.6512 },
    ],
  },
  {
    id: 'SIM_STRAIGHT_TEST',
    label: 'Simulated Straight Stretch — 1.0 km',
    description: 'Predefined linear synthetic calibration track (not real user GPS).',
    waypoints: [
      { lat: 12.9610, lng: 77.5900 },
      { lat: 12.9610, lng: 77.5992 },
    ],
  },
];

export interface SimulationConfig {
  scenario: SimulationScenarioKey;
  durationSeconds: number;
  speedKmh: number;
  minorCount: number;
  moderateCount: number;
  severeCount: number;
  roadCondition: SimulationRoadCondition;
  routeId: string;
  customCenter?: CustomSimulationCenter | null;
  intensity: number; // 0.8 to 1.4 peak multiplier
  seed: number;
  includeCooldownDuplicates: boolean;
  includeStationarySegment: boolean;
  includePoorStretchCharge: boolean;
  minorThresholdMs2: number;
  moderateThresholdMs2: number;
  severeThresholdMs2: number;
  cooldownMs: number;
  minorCostInr: number;
  moderateCostInr: number;
  severeCostInr: number;
  poorStretchCostInr: number;
  poorStretchMinImpacts: number;
  poorStretchRadiusMeters: number;
}

export const SCENARIO_PRESETS: Record<
  Exclude<SimulationScenarioKey, 'CUSTOM'>,
  {
    label: string;
    description: string;
    durationSeconds: number;
    speedKmh: number;
    minorCount: number;
    moderateCount: number;
    severeCount: number;
    roadCondition: SimulationRoadCondition;
    intensity: number;
    includeCooldownDuplicates: boolean;
    includeStationarySegment: boolean;
  }
> = {
  SMOOTH_ROAD: {
    label: 'Smooth Road',
    description: 'Calm baseline ride with gentle road vibration and zero major potholes.',
    durationSeconds: 45,
    speedKmh: 28,
    minorCount: 0,
    moderateCount: 0,
    severeCount: 0,
    roadCondition: 'GOOD',
    intensity: 1.0,
    includeCooldownDuplicates: false,
    includeStationarySegment: true,
  },
  SLIGHTLY_UNEVEN: {
    label: 'Slightly Uneven Road',
    description: 'Minor patches and expansion joints crossing the minor impact threshold.',
    durationSeconds: 60,
    speedKmh: 24,
    minorCount: 4,
    moderateCount: 1,
    severeCount: 0,
    roadCondition: 'FAIR',
    intensity: 1.0,
    includeCooldownDuplicates: false,
    includeStationarySegment: false,
  },
  MODERATE_POTHOLES: {
    label: 'Moderate Potholes',
    description: 'Repeated mid-sized road craters plus minor ripples and cooldown spikes.',
    durationSeconds: 75,
    speedKmh: 22,
    minorCount: 3,
    moderateCount: 4,
    severeCount: 0,
    roadCondition: 'POOR',
    intensity: 1.05,
    includeCooldownDuplicates: true,
    includeStationarySegment: false,
  },
  SEVERE_POTHOLES: {
    label: 'Severe Potholes',
    description: 'Deep potholes and sharp shocks triggering severe classification and poor-stretch alert.',
    durationSeconds: 90,
    speedKmh: 26,
    minorCount: 2,
    moderateCount: 3,
    severeCount: 3,
    roadCondition: 'VERY_POOR',
    intensity: 1.15,
    includeCooldownDuplicates: true,
    includeStationarySegment: false,
  },
  MIXED_CONDITIONS: {
    label: 'Mixed Road Conditions',
    description: 'Realistic test mix: stationary idle, smooth section, potholes, and duplicate echoes.',
    durationSeconds: 90,
    speedKmh: 25,
    minorCount: 3,
    moderateCount: 2,
    severeCount: 2,
    roadCondition: 'POOR',
    intensity: 1.05,
    includeCooldownDuplicates: true,
    includeStationarySegment: true,
  },
};

export function buildDefaultSimulationConfig(
  scenario: SimulationScenarioKey = 'MIXED_CONDITIONS',
  overrides?: Partial<SimulationConfig>
): SimulationConfig {
  const preset = scenario === 'CUSTOM' ? SCENARIO_PRESETS.MIXED_CONDITIONS : SCENARIO_PRESETS[scenario];
  return {
    scenario,
    durationSeconds: preset.durationSeconds,
    speedKmh: preset.speedKmh,
    minorCount: preset.minorCount,
    moderateCount: preset.moderateCount,
    severeCount: preset.severeCount,
    roadCondition: preset.roadCondition,
    routeId: SIMULATED_ROUTES[0]!.id,
    intensity: preset.intensity,
    seed: 202612,
    includeCooldownDuplicates: preset.includeCooldownDuplicates,
    includeStationarySegment: preset.includeStationarySegment,
    includePoorStretchCharge: true,
    minorThresholdMs2: DEFAULT_IMPACT_THRESHOLDS.minorThresholdMs2,
    moderateThresholdMs2: DEFAULT_IMPACT_THRESHOLDS.moderateThresholdMs2,
    severeThresholdMs2: DEFAULT_IMPACT_THRESHOLDS.severeThresholdMs2,
    cooldownMs: DEFAULT_IMPACT_THRESHOLDS.cooldownMs,
    minorCostInr: DEFAULT_IMPACT_COSTS_INR.minorCostInr,
    moderateCostInr: DEFAULT_IMPACT_COSTS_INR.moderateCostInr,
    severeCostInr: DEFAULT_IMPACT_COSTS_INR.severeCostInr,
    poorStretchCostInr: DEFAULT_IMPACT_COSTS_INR.poorRoadStretchCostInr,
    poorStretchMinImpacts: DEFAULT_IMPACT_THRESHOLDS.poorStretchMinImpacts,
    poorStretchRadiusMeters: DEFAULT_IMPACT_THRESHOLDS.poorStretchRadiusMeters,
    ...overrides,
  };
}

// ============================================================================
// Deterministic PRNG (Mulberry32)
// ============================================================================
export function createSeededRng(seed: number): () => number {
  let state = (Math.floor(seed) || 1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// Route Interpolation (SIMULATED GPS only)
// ============================================================================
export function getSimulatedRouteById(routeId: string): SimulatedRoutePreset {
  return SIMULATED_ROUTES.find((r) => r.id === routeId) ?? SIMULATED_ROUTES[0]!;
}

/**
 * Generates a closed ~2.0 km synthetic test loop centered on the user's current GPS coordinates.
 * Only the center anchor comes from browser geolocation; all motion and impacts remain simulated.
 */
export function createSimulatedRouteAroundLocation(
  center: CustomSimulationCenter
): SimulatedRoutePreset {
  const safeLat = Math.max(-89.9, Math.min(89.9, Number.isFinite(center.lat) ? center.lat : 12.9756));
  const safeLng = Math.max(-180, Math.min(180, Number.isFinite(center.lng) ? center.lng : 77.6066));
  const metersPerDegLat = 111320;
  const metersPerDegLng = metersPerDegLat * Math.max(0.2, Math.cos((safeLat * Math.PI) / 180));

  const offsetsMeters: Array<{ north: number; east: number }> = [
    { north: 0, east: 0 },
    { north: 180, east: 320 },
    { north: 420, east: 280 },
    { north: 520, east: -60 },
    { north: 310, east: -340 },
    { north: -40, east: -290 },
    { north: -120, east: -40 },
    { north: 0, east: 0 },
  ];

  const waypoints = offsetsMeters.map(({ north, east }) => ({
    lat: roundTo(Math.max(-89.9, Math.min(89.9, safeLat + north / metersPerDegLat)), 6),
    lng: roundTo(Math.max(-180, Math.min(180, safeLng + east / metersPerDegLng)), 6),
  }));

  return {
    id: CUSTOM_LOCATION_ROUTE_ID,
    label: center.label?.trim() || 'Simulated Loop — Your Current Location',
    description: 'Synthetic ~2.0 km test loop anchored at your current GPS location (impacts are simulated).',
    waypoints,
  };
}

export function interpolateRoutePosition(
  route: SimulatedRoutePreset,
  progress: number
): { lat: number; lng: number } {
  const pts = route.waypoints;
  if (pts.length === 0) return { lat: 12.9756, lng: 77.6066 };
  if (pts.length === 1) return { ...pts[0]! };
  const clamped = Math.max(0, Math.min(1, progress));
  const totalSegs = pts.length - 1;
  const scaled = clamped * totalSegs;
  const segIndex = Math.min(totalSegs - 1, Math.floor(scaled));
  const localT = scaled - segIndex;
  const a = pts[segIndex]!;
  const b = pts[segIndex + 1]!;
  return {
    lat: roundTo(a.lat + (b.lat - a.lat) * localT, 6),
    lng: roundTo(a.lng + (b.lng - a.lng) * localT, 6),
  };
}

// ============================================================================
// STAGE 1: Synthetic Motion Data Generation
// ============================================================================
export interface SyntheticMotionSample {
  seq: number;
  offsetMs: number;
  recordedAt: string;
  ax: number;
  ay: number;
  az: number;
  magnitudeMs2: number;
  speedMps: number;
  latitude: number;
  longitude: number;
  gpsAccuracyMeters: number;
  intendedEvent:
    | 'BASELINE'
    | 'STATIONARY_NOISE'
    | 'MINOR'
    | 'MODERATE'
    | 'SEVERE'
    | 'COOLDOWN_DUPLICATE';
  label: string;
}

export interface SyntheticMotionStream {
  route: SimulatedRoutePreset;
  startedAtIso: string;
  calibrationSamples: number[];
  samples: SyntheticMotionSample[];
  routePoints: RoutePointInput[];
  plannedImpactCounts: { minor: number; moderate: number; severe: number; duplicates: number };
}

function getRoadNoiseAmplitude(condition: SimulationRoadCondition): number {
  if (condition === 'VERY_POOR') return 0.9;
  if (condition === 'POOR') return 0.6;
  if (condition === 'FAIR') return 0.35;
  return 0.16;
}

export function generateSyntheticMotionStream(
  config: SimulationConfig,
  startTimeMs = Date.now()
): SyntheticMotionStream {
  const rng = createSeededRng(config.seed);
  const route =
    config.routeId === CUSTOM_LOCATION_ROUTE_ID &&
    config.customCenter &&
    Number.isFinite(config.customCenter.lat) &&
    Number.isFinite(config.customCenter.lng)
      ? createSimulatedRouteAroundLocation(config.customCenter)
      : getSimulatedRouteById(config.routeId);
  const durationMs = Math.max(10, Math.min(600, Math.round(config.durationSeconds))) * 1000;
  const baseSpeedMps = Math.max(1.5, Math.min(35, config.speedKmh / 3.6));
  const noiseAmp = getRoadNoiseAmplitude(config.roadCondition);

  // Generate 25 stationary baseline samples around 1g (9.81 m/s^2)
  const calibrationSamples: number[] = [];
  for (let i = 0; i < 25; i++) {
    const jitter = (rng() - 0.5) * 0.24;
    calibrationSamples.push(roundTo(computeAccelerationMagnitude(0.05 * (rng() - 0.5), 0.05 * (rng() - 0.5), 9.81 + jitter), 3));
  }

  // Build planned shock list (deterministic order shuffled via seeded RNG)
  interface PlannedShock {
    kind: 'MINOR' | 'MODERATE' | 'SEVERE';
  }
  const shocks: PlannedShock[] = [];
  const minorN = Math.max(0, Math.min(40, Math.round(config.minorCount)));
  const modN = Math.max(0, Math.min(40, Math.round(config.moderateCount)));
  const sevN = Math.max(0, Math.min(40, Math.round(config.severeCount)));
  for (let i = 0; i < minorN; i++) shocks.push({ kind: 'MINOR' });
  for (let i = 0; i < modN; i++) shocks.push({ kind: 'MODERATE' });
  for (let i = 0; i < sevN; i++) shocks.push({ kind: 'SEVERE' });

  for (let i = shocks.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shocks[i]!;
    shocks[i] = shocks[j]!;
    shocks[j] = tmp;
  }

  const samples: SyntheticMotionSample[] = [];
  const routePoints: RoutePointInput[] = [];
  let seq = 1;

  // Optional stationary start segment (tests that stationary bumps do NOT trigger false positives)
  const stationaryOffsetEnd = config.includeStationarySegment ? Math.min(6000, Math.floor(durationMs * 0.12)) : 0;
  if (config.includeStationarySegment) {
    const pos0 = interpolateRoutePosition(route, 0);
    samples.push({
      seq: seq++,
      offsetMs: 0,
      recordedAt: new Date(startTimeMs).toISOString(),
      ax: 0,
      ay: 0,
      az: 9.81,
      magnitudeMs2: 9.81,
      speedMps: 0,
      latitude: pos0.lat,
      longitude: pos0.lng,
      gpsAccuracyMeters: 6,
      intendedEvent: 'BASELINE',
      label: 'Simulated stationary baseline',
    });
    // Inject a stationary shock to prove stationary-speed filtering rejects it
    const stMs = Math.min(2500, Math.max(1500, stationaryOffsetEnd - 1500));
    const stDelta = roundTo(config.minorThresholdMs2 + 2.2, 3);
    const stAz = roundTo(9.81 + stDelta, 3);
    samples.push({
      seq: seq++,
      offsetMs: stMs,
      recordedAt: new Date(startTimeMs + stMs).toISOString(),
      ax: 0,
      ay: 0,
      az: stAz,
      magnitudeMs2: roundTo(computeAccelerationMagnitude(0, 0, stAz), 3),
      speedMps: 0.15,
      latitude: pos0.lat,
      longitude: pos0.lng,
      gpsAccuracyMeters: 6,
      intendedEvent: 'STATIONARY_NOISE',
      label: 'Simulated stationary bump (should be filtered)',
    });
  }

  // Spread driving baseline & GPS samples smoothly across the route
  const movingStartMs = stationaryOffsetEnd;
  const movingSpanMs = Math.max(4000, durationMs - movingStartMs);
  const routeStepCount = Math.max(12, Math.min(80, Math.round(config.durationSeconds / 2)));

  for (let i = 0; i <= routeStepCount; i++) {
    const t = i / routeStepCount;
    const offsetMs = movingStartMs + Math.round(t * movingSpanMs);
    const pos = interpolateRoutePosition(route, t);
    const spd = roundTo(baseSpeedMps * (0.9 + rng() * 0.2), 2);
    const acc = roundTo(5 + rng() * 9, 1);
    routePoints.push({
      lat: pos.lat,
      lng: pos.lng,
      ts: startTimeMs + offsetMs,
      acc,
      spd,
    });

    // Add background baseline motion points periodically
    if (i % 4 === 0) {
      const jitter = (rng() - 0.5) * 2 * noiseAmp;
      const ax = roundTo((rng() - 0.5) * noiseAmp * 0.6, 3);
      const ay = roundTo((rng() - 0.5) * noiseAmp * 0.6, 3);
      const az = roundTo(9.81 + jitter, 3);
      samples.push({
        seq: seq++,
        offsetMs,
        recordedAt: new Date(startTimeMs + offsetMs).toISOString(),
        ax,
        ay,
        az,
        magnitudeMs2: roundTo(computeAccelerationMagnitude(ax, ay, az), 3),
        speedMps: spd,
        latitude: pos.lat,
        longitude: pos.lng,
        gpsAccuracyMeters: acc,
        intendedEvent: 'BASELINE',
        label: 'Simulated normal road vibration',
      });
    }
  }

  // Schedule planned impact peaks safely spaced >= cooldownMs + 700ms apart
  const minGapMs = Math.max(config.cooldownMs + 700, 2000);
  const effectiveSlotSpan = Math.max(shocks.length * minGapMs, movingSpanMs - 2000);
  let duplicateCount = 0;

  shocks.forEach((shock, idx) => {
    const frac = shocks.length === 1 ? 0.5 : (idx + 0.5) / shocks.length;
    const rawOffset = movingStartMs + 800 + Math.round(frac * Math.min(effectiveSlotSpan, movingSpanMs - 1600));
    const offsetMs = Math.min(durationMs - 500, Math.max(movingStartMs + 500, rawOffset));
    const routeProgress = Math.max(0, Math.min(1, (offsetMs - movingStartMs) / movingSpanMs));
    const pos = interpolateRoutePosition(route, routeProgress);
    const spd = roundTo(baseSpeedMps * (0.92 + rng() * 0.16), 2);
    const acc = roundTo(5 + rng() * 10, 1);

    // Choose realistic delta cleanly inside the target band (scaled by intensity)
    const intensity = Math.max(0.8, Math.min(1.4, config.intensity));
    let targetDelta: number;
    if (shock.kind === 'MINOR') {
      const span = Math.max(0.8, config.moderateThresholdMs2 - config.minorThresholdMs2 - 0.9);
      targetDelta = config.minorThresholdMs2 + 0.5 + rng() * span * Math.min(1, intensity * 0.85);
      targetDelta = Math.min(config.moderateThresholdMs2 - 0.35, targetDelta);
    } else if (shock.kind === 'MODERATE') {
      const span = Math.max(0.8, config.severeThresholdMs2 - config.moderateThresholdMs2 - 1.0);
      targetDelta = config.moderateThresholdMs2 + 0.6 + rng() * span * Math.min(1, intensity * 0.85);
      targetDelta = Math.min(config.severeThresholdMs2 - 0.35, targetDelta);
    } else {
      targetDelta = config.severeThresholdMs2 + 1.2 + rng() * 4.5 * intensity;
    }

    const az = roundTo(9.81 + targetDelta, 3);
    samples.push({
      seq: seq++,
      offsetMs,
      recordedAt: new Date(startTimeMs + offsetMs).toISOString(),
      ax: roundTo((rng() - 0.5) * 0.4, 3),
      ay: roundTo((rng() - 0.5) * 0.4, 3),
      az,
      magnitudeMs2: roundTo(computeAccelerationMagnitude(0, 0, az), 3),
      speedMps: spd,
      latitude: pos.lat,
      longitude: pos.lng,
      gpsAccuracyMeters: acc,
      intendedEvent: shock.kind,
      label: `Simulated ${shock.kind.toLowerCase()} impact peak`,
    });

    // Optional duplicate echo within cooldown window (tests cooldown suppression!)
    if (config.includeCooldownDuplicates && idx % 2 === 0) {
      const dupOffset = offsetMs + Math.max(250, Math.floor(config.cooldownMs * 0.4));
      if (dupOffset < durationMs) {
        const dupAz = roundTo(9.81 + Math.max(config.minorThresholdMs2 + 0.6, targetDelta * 0.72), 3);
        duplicateCount += 1;
        samples.push({
          seq: seq++,
          offsetMs: dupOffset,
          recordedAt: new Date(startTimeMs + dupOffset).toISOString(),
          ax: 0.1,
          ay: 0.1,
          az: dupAz,
          magnitudeMs2: roundTo(computeAccelerationMagnitude(0.1, 0.1, dupAz), 3),
          speedMps: spd,
          latitude: pos.lat,
          longitude: pos.lng,
          gpsAccuracyMeters: acc,
          intendedEvent: 'COOLDOWN_DUPLICATE',
          label: 'Simulated duplicate shock inside cooldown window',
        });
      }
    }
  });

  // Sort chronologically by offsetMs and assign sequential numbers
  samples.sort((a, b) => a.offsetMs - b.offsetMs || a.seq - b.seq);
  samples.forEach((s, idx) => {
    s.seq = idx + 1;
  });

  return {
    route,
    startedAtIso: new Date(startTimeMs).toISOString(),
    calibrationSamples,
    samples,
    routePoints,
    plannedImpactCounts: {
      minor: minorN,
      moderate: modN,
      severe: sevN,
      duplicates: duplicateCount,
    },
  };
}

// ============================================================================
// STAGE 2 & 3: Pass Synthetic Stream Through REAL Impact Detection & Classification
// ============================================================================
export type DetectionDecision =
  | 'ACCEPTED'
  | 'BELOW_THRESHOLD'
  | 'COOLDOWN_SUPPRESSED'
  | 'STATIONARY_FILTERED';

export interface SimulationEventLogEntry {
  seq: number;
  eventCode: string;
  offsetMs: number;
  recordedAt: string;
  magnitudeMs2: number;
  deltaMs2: number;
  speedKmh: number;
  latitude: number;
  longitude: number;
  gpsAccuracyMeters: number;
  intendedEvent: SyntheticMotionSample['intendedEvent'];
  decision: DetectionDecision;
  detectedSeverity: RoadImpactSeverity | null;
  estimatedCostInr: number;
  label: string;
}

export interface DetectedSimulatedImpact {
  eventCode: string;
  recordedAt: string;
  offsetMs: number;
  latitude: number;
  longitude: number;
  gpsAccuracyMeters: number;
  speedMps: number;
  rawPeakMs2: number;
  deltaMs2: number;
  severity: RoadImpactSeverity;
  estimatedCostInr: number;
  roadSegment: string;
}

export interface SimulationCompensationBreakdown {
  minorCount: number;
  moderateCount: number;
  severeCount: number;
  minorTotalInr: number;
  moderateTotalInr: number;
  severeTotalInr: number;
  poorStretchDetected: boolean;
  poorStretchIncluded: boolean;
  poorStretchSurchargeInr: number;
  totalEstimatedInr: number;
}

export interface SimulationPipelineResult {
  calibration: CalibrationResult;
  eventLog: SimulationEventLogEntry[];
  detectedImpacts: DetectedSimulatedImpact[];
  suppressedCooldownCount: number;
  filteredStationaryCount: number;
  belowThresholdCount: number;
  distanceMeters: number;
  compensation: SimulationCompensationBreakdown;
}

function genSimEventCode(seq: number, seed: number): string {
  const hash = Math.abs((seq * 2654435761 + Math.floor(seed)) >>> 0)
    .toString(16)
    .toUpperCase()
    .padStart(6, '0')
    .slice(0, 6);
  return `SIM-${String(seq).padStart(3, '0')}-${hash}`;
}

export function runDetectionPipelineOnStream(
  stream: SyntheticMotionStream,
  config: SimulationConfig
): SimulationPipelineResult {
  // Real existing calibration function
  const calibration = calibrateBaseline(stream.calibrationSamples, {
    minorThresholdMs2: config.minorThresholdMs2,
    moderateThresholdMs2: config.moderateThresholdMs2,
    severeThresholdMs2: config.severeThresholdMs2,
    cooldownMs: config.cooldownMs,
    poorAccuracyMeters: DEFAULT_IMPACT_THRESHOLDS.poorAccuracyMeters,
    poorStretchMinImpacts: config.poorStretchMinImpacts,
    poorStretchRadiusMeters: config.poorStretchRadiusMeters,
  });

  let lastAcceptedMs: number | null = null;
  let suppressedCooldownCount = 0;
  let filteredStationaryCount = 0;
  let belowThresholdCount = 0;

  const eventLog: SimulationEventLogEntry[] = [];
  const detectedImpacts: DetectedSimulatedImpact[] = [];

  for (const sample of stream.samples) {
    const deltaMs2 = roundTo(Math.abs(sample.magnitudeMs2 - calibration.baselineMeanMs2), 3);
    const tsMs = new Date(sample.recordedAt).getTime();

    // Real existing acceptance & noise/cooldown/stationary filter
    const gate = shouldAcceptImpactEvent({
      nowMs: tsMs,
      lastAcceptedMs,
      cooldownMs: config.cooldownMs,
      speedMps: sample.speedMps,
      deltaMs2,
      minorThresholdMs2: calibration.minorThresholdMs2,
    });

    let decision: DetectionDecision;
    let detectedSeverity: RoadImpactSeverity | null = null;
    let estCost = 0;
    const eventCode = genSimEventCode(sample.seq, config.seed);

    if (!gate.accepted) {
      if (gate.reason === 'COOLDOWN') {
        decision = 'COOLDOWN_SUPPRESSED';
        suppressedCooldownCount += 1;
      } else if (gate.reason === 'STATIONARY') {
        decision = 'STATIONARY_FILTERED';
        filteredStationaryCount += 1;
      } else {
        decision = 'BELOW_THRESHOLD';
        belowThresholdCount += 1;
      }
    } else {
      // Real existing severity classifier
      detectedSeverity = classifyImpactSeverity({
        deltaMs2,
        minorThresholdMs2: calibration.minorThresholdMs2,
        moderateThresholdMs2: calibration.moderateThresholdMs2,
        severeThresholdMs2: calibration.severeThresholdMs2,
      });

      if (!detectedSeverity) {
        decision = 'BELOW_THRESHOLD';
        belowThresholdCount += 1;
      } else {
        decision = 'ACCEPTED';
        lastAcceptedMs = tsMs;
        estCost =
          detectedSeverity === 'SEVERE'
            ? config.severeCostInr
            : detectedSeverity === 'MODERATE'
            ? config.moderateCostInr
            : config.minorCostInr;

        detectedImpacts.push({
          eventCode,
          recordedAt: sample.recordedAt,
          offsetMs: sample.offsetMs,
          latitude: sample.latitude,
          longitude: sample.longitude,
          gpsAccuracyMeters: sample.gpsAccuracyMeters,
          speedMps: sample.speedMps,
          rawPeakMs2: sample.magnitudeMs2,
          deltaMs2,
          severity: detectedSeverity,
          estimatedCostInr: estCost,
          roadSegment: `${stream.route.label} [SIMULATED]`,
        });
      }
    }

    eventLog.push({
      seq: sample.seq,
      eventCode,
      offsetMs: sample.offsetMs,
      recordedAt: sample.recordedAt,
      magnitudeMs2: sample.magnitudeMs2,
      deltaMs2,
      speedKmh: roundTo(sample.speedMps * 3.6, 1),
      latitude: sample.latitude,
      longitude: sample.longitude,
      gpsAccuracyMeters: sample.gpsAccuracyMeters,
      intendedEvent: sample.intendedEvent,
      decision,
      detectedSeverity,
      estimatedCostInr: estCost,
      label: sample.label,
    });
  }

  // STAGE 4: Compensation calculation using real existing functions
  const minorCount = detectedImpacts.filter((i) => i.severity === 'MINOR').length;
  const moderateCount = detectedImpacts.filter((i) => i.severity === 'MODERATE').length;
  const severeCount = detectedImpacts.filter((i) => i.severity === 'SEVERE').length;
  const poorStretchDetected = detectPoorRoadStretch(
    detectedImpacts.map((i) => ({ latitude: i.latitude, longitude: i.longitude })),
    config.poorStretchMinImpacts,
    config.poorStretchRadiusMeters
  );
  const comp = computeImpactCostEstimate({
    minorCount,
    moderateCount,
    severeCount,
    poorStretchDetected,
    includePoorStretchCost: config.includePoorStretchCharge,
    minorUnitCostInr: config.minorCostInr,
    moderateUnitCostInr: config.moderateCostInr,
    severeUnitCostInr: config.severeCostInr,
    poorStretchUnitCostInr: config.poorStretchCostInr,
  });

  const distanceMeters = computeRouteDistanceMeters(stream.routePoints);

  return {
    calibration,
    eventLog,
    detectedImpacts,
    suppressedCooldownCount,
    filteredStationaryCount,
    belowThresholdCount,
    distanceMeters,
    compensation: {
      minorCount,
      moderateCount,
      severeCount,
      minorTotalInr: comp.minorTotalInr,
      moderateTotalInr: comp.moderateTotalInr,
      severeTotalInr: comp.severeTotalInr,
      poorStretchDetected,
      poorStretchIncluded: poorStretchDetected && config.includePoorStretchCharge,
      poorStretchSurchargeInr: comp.poorStretchInr,
      totalEstimatedInr: comp.totalEstimatedInr,
    },
  };
}

// ============================================================================
// STAGE 5: Built-in Developer Validation Suite (runnable in UI and Node tests)
// ============================================================================
export interface SimulationSelfTestResult {
  id: string;
  name: string;
  expected: string;
  actual: string;
  passed: boolean;
  detail: string;
}

export function runTrackerAlgorithmSuite(): SimulationSelfTestResult[] {
  const results: SimulationSelfTestResult[] = [];
  const fixedStart = 1766484000000;

  // 1. Minor impact correctly detected
  try {
    const cfg = buildDefaultSimulationConfig('CUSTOM', {
      durationSeconds: 30,
      minorCount: 2,
      moderateCount: 0,
      severeCount: 0,
      includeCooldownDuplicates: false,
      includeStationarySegment: false,
      seed: 101,
    });
    const res = runDetectionPipelineOnStream(generateSyntheticMotionStream(cfg, fixedStart), cfg);
    const expected = '2 MINOR / 0 MODERATE / 0 SEVERE';
    const actual = `${res.compensation.minorCount} MINOR / ${res.compensation.moderateCount} MODERATE / ${res.compensation.severeCount} SEVERE`;
    const ok = res.compensation.minorCount === 2 && res.compensation.moderateCount === 0 && res.compensation.severeCount === 0;
    results.push({
      id: 'minor-detection',
      name: 'Minor impact correctly detected',
      expected,
      actual,
      passed: ok,
      detail: `Expected ${expected}, got ${actual}`,
    });
  } catch (err) {
    const actual = String(err);
    results.push({
      id: 'minor-detection',
      name: 'Minor impact correctly detected',
      expected: '2 MINOR / 0 MODERATE / 0 SEVERE',
      actual,
      passed: false,
      detail: actual,
    });
  }

  // 2. Moderate impact correctly detected
  try {
    const cfg = buildDefaultSimulationConfig('CUSTOM', {
      durationSeconds: 30,
      minorCount: 0,
      moderateCount: 2,
      severeCount: 0,
      includeCooldownDuplicates: false,
      includeStationarySegment: false,
      seed: 102,
    });
    const res = runDetectionPipelineOnStream(generateSyntheticMotionStream(cfg, fixedStart), cfg);
    const expected = '0 MINOR / 2 MODERATE / 0 SEVERE';
    const actual = `${res.compensation.minorCount} MINOR / ${res.compensation.moderateCount} MODERATE / ${res.compensation.severeCount} SEVERE`;
    const ok = res.compensation.moderateCount === 2 && res.compensation.minorCount === 0 && res.compensation.severeCount === 0;
    results.push({
      id: 'moderate-detection',
      name: 'Moderate impact correctly detected',
      expected,
      actual,
      passed: ok,
      detail: `Expected ${expected}, got ${actual}`,
    });
  } catch (err) {
    const actual = String(err);
    results.push({
      id: 'moderate-detection',
      name: 'Moderate impact correctly detected',
      expected: '0 MINOR / 2 MODERATE / 0 SEVERE',
      actual,
      passed: false,
      detail: actual,
    });
  }

  // 3. Severe impact correctly detected
  try {
    const cfg = buildDefaultSimulationConfig('CUSTOM', {
      durationSeconds: 30,
      minorCount: 0,
      moderateCount: 0,
      severeCount: 2,
      includeCooldownDuplicates: false,
      includeStationarySegment: false,
      seed: 103,
    });
    const res = runDetectionPipelineOnStream(generateSyntheticMotionStream(cfg, fixedStart), cfg);
    const expected = '0 MINOR / 0 MODERATE / 2 SEVERE';
    const actual = `${res.compensation.minorCount} MINOR / ${res.compensation.moderateCount} MODERATE / ${res.compensation.severeCount} SEVERE`;
    const ok = res.compensation.severeCount === 2 && res.compensation.minorCount === 0 && res.compensation.moderateCount === 0;
    results.push({
      id: 'severe-detection',
      name: 'Severe impact correctly detected',
      expected,
      actual,
      passed: ok,
      detail: `Expected ${expected}, got ${actual}`,
    });
  } catch (err) {
    const actual = String(err);
    results.push({
      id: 'severe-detection',
      name: 'Severe impact correctly detected',
      expected: '0 MINOR / 0 MODERATE / 2 SEVERE',
      actual,
      passed: false,
      detail: actual,
    });
  }

  // 4. Smooth road produces zero impacts (including stationary zero-speed filter)
  try {
    const cfg = buildDefaultSimulationConfig('SMOOTH_ROAD', {
      includeStationarySegment: true,
      seed: 105,
    });
    const res = runDetectionPipelineOnStream(generateSyntheticMotionStream(cfg, fixedStart), cfg);
    const expected = '0 impacts detected, >= 1 stationary filtered';
    const actual = `${res.detectedImpacts.length} impacts detected, ${res.filteredStationaryCount} stationary filtered`;
    const ok = res.detectedImpacts.length === 0 && res.filteredStationaryCount >= 1;
    results.push({
      id: 'smooth-road-zero-impacts',
      name: 'Smooth road produces zero impacts',
      expected,
      actual,
      passed: ok,
      detail: actual,
    });
  } catch (err) {
    const actual = String(err);
    results.push({
      id: 'smooth-road-zero-impacts',
      name: 'Smooth road produces zero impacts',
      expected: '0 impacts detected, >= 1 stationary filtered',
      actual,
      passed: false,
      detail: actual,
    });
  }

  // 5. Cooldown prevents duplicate detections
  try {
    const cfg = buildDefaultSimulationConfig('CUSTOM', {
      durationSeconds: 45,
      minorCount: 0,
      moderateCount: 2,
      severeCount: 0,
      includeCooldownDuplicates: true,
      includeStationarySegment: false,
      seed: 104,
    });
    const stream = generateSyntheticMotionStream(cfg, fixedStart);
    const res = runDetectionPipelineOnStream(stream, cfg);
    const expected = '2 accepted, >= 1 duplicate suppressed';
    const actual = `${res.detectedImpacts.length} accepted, ${res.suppressedCooldownCount} duplicate(s) suppressed`;
    const ok = res.suppressedCooldownCount >= 1 && res.detectedImpacts.length === 2;
    results.push({
      id: 'cooldown-suppression',
      name: 'Cooldown prevents duplicate detections',
      expected,
      actual,
      passed: ok,
      detail: actual,
    });
  } catch (err) {
    const actual = String(err);
    results.push({
      id: 'cooldown-suppression',
      name: 'Cooldown prevents duplicate detections',
      expected: '2 accepted, >= 1 duplicate suppressed',
      actual,
      passed: false,
      detail: actual,
    });
  }

  // 6. Compensation calculation is correct
  try {
    const cfg = buildDefaultSimulationConfig('CUSTOM', {
      durationSeconds: 60,
      minorCount: 2,
      moderateCount: 2,
      severeCount: 1,
      includeCooldownDuplicates: false,
      includeStationarySegment: false,
      includePoorStretchCharge: true,
      poorStretchMinImpacts: 5,
      poorStretchRadiusMeters: 5000,
      seed: 106,
    });
    const res = runDetectionPipelineOnStream(generateSyntheticMotionStream(cfg, fixedStart), cfg);
    const baseExpected = 2 * 10 + 2 * 50 + 1 * 200; // 320
    const totalExpected = res.compensation.poorStretchDetected ? baseExpected + 250 : baseExpected;
    const expected = `₹${totalExpected}${res.compensation.poorStretchDetected ? ' (incl. ₹250 poor-stretch)' : ''}`;
    const actual = `₹${res.compensation.totalEstimatedInr}`;
    const ok = res.compensation.totalEstimatedInr === totalExpected;
    results.push({
      id: 'compensation-math',
      name: 'Compensation calculation is correct',
      expected,
      actual,
      passed: ok,
      detail: `Calculated ${actual} (expected ${expected})`,
    });
  } catch (err) {
    const actual = String(err);
    results.push({
      id: 'compensation-math',
      name: 'Compensation calculation is correct',
      expected: '₹320 base (+₹250 poor-stretch if detected)',
      actual,
      passed: false,
      detail: actual,
    });
  }

  // 7. Simulated GPS points are associated with detected impacts
  try {
    const cfg = buildDefaultSimulationConfig('MIXED_CONDITIONS', { seed: 107 });
    const stream = generateSyntheticMotionStream(cfg, fixedStart);
    const res = runDetectionPipelineOnStream(stream, cfg);
    const lats = stream.route.waypoints.map((w) => w.lat);
    const lngs = stream.route.waypoints.map((w) => w.lng);
    const minLat = Math.min(...lats) - 0.001;
    const maxLat = Math.max(...lats) + 0.001;
    const minLng = Math.min(...lngs) - 0.001;
    const maxLng = Math.max(...lngs) + 0.001;
    const validCount = res.detectedImpacts.filter(
      (i) =>
        Number.isFinite(i.latitude) &&
        Number.isFinite(i.longitude) &&
        i.latitude >= minLat &&
        i.latitude <= maxLat &&
        i.longitude >= minLng &&
        i.longitude <= maxLng
    ).length;
    const ok = res.detectedImpacts.length > 0 && validCount === res.detectedImpacts.length;
    const expected = `${res.detectedImpacts.length}/${res.detectedImpacts.length} impacts with bounded simulated GPS`;
    const actual = `${validCount}/${res.detectedImpacts.length} impacts with bounded simulated GPS`;
    results.push({
      id: 'gps-association',
      name: 'Simulated GPS points are associated with detected impacts',
      expected,
      actual,
      passed: ok,
      detail: actual,
    });
  } catch (err) {
    const actual = String(err);
    results.push({
      id: 'gps-association',
      name: 'Simulated GPS points are associated with detected impacts',
      expected: 'All detected impacts have valid simulated GPS',
      actual,
      passed: false,
      detail: actual,
    });
  }

  return results;
}

export function runSimulationSelfTests(): SimulationSelfTestResult[] {
  const results = runTrackerAlgorithmSuite();
  const fixedStart = 1766484000000;

  // 8. Seed repeatability produces identical streams
  try {
    const cfg = buildDefaultSimulationConfig('MIXED_CONDITIONS', { seed: 7777 });
    const a = generateSyntheticMotionStream(cfg, fixedStart);
    const b = generateSyntheticMotionStream(cfg, fixedStart);
    const ok =
      a.samples.length === b.samples.length &&
      a.samples.every((s, idx) => s.magnitudeMs2 === b.samples[idx]?.magnitudeMs2 && s.offsetMs === b.samples[idx]?.offsetMs);
    const expected = `Identical sample sequences (${a.samples.length} samples)`;
    const actual = ok
      ? `Matched ${a.samples.length}/${b.samples.length} samples`
      : 'Generated samples differed across identical seed runs';
    results.push({
      id: 'seed-repeatability',
      name: 'Deterministic seed repeatability',
      expected,
      actual,
      passed: ok,
      detail: actual,
    });
  } catch (err) {
    const actual = String(err);
    results.push({
      id: 'seed-repeatability',
      name: 'Deterministic seed repeatability',
      expected: 'Identical sample sequences across identical seed runs',
      actual,
      passed: false,
      detail: actual,
    });
  }

  return results;
}
