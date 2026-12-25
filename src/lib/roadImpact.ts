export type RoadImpactSeverity = 'MINOR' | 'MODERATE' | 'SEVERE';
export type RoadImpactRideStatus = 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'INTERRUPTED';
export type RoadImpactConfirmationStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'FALSE_DETECTION'
  | 'CONVERTED_TO_COMPLAINT';

export const ROAD_IMPACT_ESTIMATE_DISCLAIMER =
  'Illustrative road impact estimate. Not an official government compensation rate or guaranteed reimbursement.';

export const ROAD_IMPACT_TEST_MODE_DISCLAIMER =
  'Estimated Test Compensation — Not an Official Government Claim';

export const ROAD_IMPACT_SIMULATION_DISCLAIMER =
  'SIMULATED ESTIMATE — NOT AN OFFICIAL GOVERNMENT CLAIM OR REAL REIMBURSEMENT';

export const ROAD_IMPACT_DETECTION_NOTICE =
  'Potential road impact detected — requires confirmation.';

export const DEFAULT_IMPACT_THRESHOLDS = {
  minorThresholdMs2: 4.5,
  moderateThresholdMs2: 8.5,
  severeThresholdMs2: 13.5,
  cooldownMs: 1200,
  poorAccuracyMeters: 35,
  poorStretchMinImpacts: 5,
  poorStretchRadiusMeters: 250,
} as const;

export const DEFAULT_IMPACT_COSTS_INR = {
  minorCostInr: 10,
  moderateCostInr: 50,
  severeCostInr: 200,
  poorRoadStretchCostInr: 250,
} as const;

export function getImpactUnitCostInr(
  severity: RoadImpactSeverity,
  costs: {
    minorUnitCostInr: number;
    moderateUnitCostInr: number;
    severeUnitCostInr: number;
  }
): number {
  if (severity === 'SEVERE') return Math.max(0, costs.severeUnitCostInr);
  if (severity === 'MODERATE') return Math.max(0, costs.moderateUnitCostInr);
  return Math.max(0, costs.minorUnitCostInr);
}

export interface CalibrationResult {
  baselineMeanMs2: number;
  noiseStdMs2: number;
  sampleCount: number;
  minorThresholdMs2: number;
  moderateThresholdMs2: number;
  severeThresholdMs2: number;
}

export interface RoutePointInput {
  lat: number;
  lng: number;
  ts: number;
  acc: number | null;
  spd: number | null;
}

export function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

export function computeAccelerationMagnitude(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z);
}

/**
 * Calibrates baseline stationary vibration and noise from real accelerometer readings.
 * Automatically raises thresholds above the measured stationary noise floor (3 * std)
 * so noisy idle engines do not trigger false road impact alerts.
 */
export function calibrateBaseline(
  samples: number[],
  configured: {
    minorThresholdMs2: number;
    moderateThresholdMs2: number;
    severeThresholdMs2: number;
    cooldownMs?: number;
    poorAccuracyMeters?: number;
    poorStretchMinImpacts?: number;
    poorStretchRadiusMeters?: number;
  } = DEFAULT_IMPACT_THRESHOLDS
): CalibrationResult {
  const valid = samples.filter((s) => Number.isFinite(s) && s >= 0);
  if (valid.length < 5) {
    throw new Error('At least 5 real accelerometer readings are required for calibration.');
  }

  const mean = valid.reduce((acc, v) => acc + v, 0) / valid.length;
  const variance = valid.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / valid.length;
  const std = Math.sqrt(variance);

  // Raise thresholds cleanly above idle engine noise without masking severe shocks
  const noiseFloorBuffer = Math.max(0, std * 3.5);
  const minorThresholdMs2 = roundTo(Math.max(configured.minorThresholdMs2, noiseFloorBuffer + 2.0), 3);
  const moderateThresholdMs2 = roundTo(
    Math.max(configured.moderateThresholdMs2, minorThresholdMs2 + 3.5),
    3
  );
  const severeThresholdMs2 = roundTo(
    Math.max(configured.severeThresholdMs2, moderateThresholdMs2 + 4.5),
    3
  );

  return {
    baselineMeanMs2: roundTo(mean, 3),
    noiseStdMs2: roundTo(std, 3),
    sampleCount: valid.length,
    minorThresholdMs2,
    moderateThresholdMs2,
    severeThresholdMs2,
  };
}

export function classifyImpactSeverity(input: {
  deltaMs2: number;
  minorThresholdMs2: number;
  moderateThresholdMs2: number;
  severeThresholdMs2: number;
}): RoadImpactSeverity | null {
  const { deltaMs2, minorThresholdMs2, moderateThresholdMs2, severeThresholdMs2 } = input;
  if (!Number.isFinite(deltaMs2) || deltaMs2 < minorThresholdMs2) return null;
  if (deltaMs2 >= severeThresholdMs2) return 'SEVERE';
  if (deltaMs2 >= moderateThresholdMs2) return 'MODERATE';
  return 'MINOR';
}

/**
 * Prevents duplicate impact counts via cooldown window and filters stationary false shocks.
 * When speedMps is null (unavailable from device GPS), does not falsely drop genuine shocks.
 */
export function shouldAcceptImpactEvent(input: {
  nowMs: number;
  lastAcceptedMs: number | null;
  cooldownMs: number;
  speedMps: number | null;
  minMovingSpeedMps?: number;
  deltaMs2: number;
  minorThresholdMs2: number;
}): { accepted: boolean; reason: 'OK' | 'BELOW_THRESHOLD' | 'COOLDOWN' | 'STATIONARY' } {
  if (!Number.isFinite(input.deltaMs2) || input.deltaMs2 < input.minorThresholdMs2) {
    return { accepted: false, reason: 'BELOW_THRESHOLD' };
  }
  if (input.lastAcceptedMs !== null && input.nowMs - input.lastAcceptedMs < input.cooldownMs) {
    return { accepted: false, reason: 'COOLDOWN' };
  }
  const minSpeed = input.minMovingSpeedMps ?? 0.7; // ~2.5 km/h
  if (input.speedMps !== null && Number.isFinite(input.speedMps) && input.speedMps < minSpeed) {
    return { accepted: false, reason: 'STATIONARY' };
  }
  return { accepted: true, reason: 'OK' };
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function downsampleRoutePoints(points: RoutePointInput[], maxPoints = 600): RoutePointInput[] {
  const valid = points.filter(
    (p) =>
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lng) &&
      p.lat >= -90 &&
      p.lat <= 90 &&
      p.lng >= -180 &&
      p.lng <= 180 &&
      Number.isFinite(p.ts)
  );
  if (valid.length <= maxPoints) return valid;
  const step = (valid.length - 1) / (maxPoints - 1);
  const result: RoutePointInput[] = [];
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? valid.length - 1 : Math.round(i * step);
    result.push(valid[idx]!);
  }
  return result;
}

export function computeRouteDistanceMeters(points: Array<{ lat: number; lng: number }>): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const step = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
    // Ignore tiny GPS jitter (<2m) and impossible single-tick teleports (>150m per sample)
    if (step >= 2 && step <= 150) {
      total += step;
    }
  }
  return roundTo(total, 1);
}

/**
 * Checks whether active (non-false) impacts cluster within radiusMeters indicating
 * a repeated poor-road stretch.
 */
export function detectPoorRoadStretch(
  events: Array<{
    latitude: number | null;
    longitude: number | null;
    confirmationStatus?: RoadImpactConfirmationStatus;
  }>,
  minImpacts = 5,
  radiusMeters = 250
): boolean {
  const valid = events.filter(
    (e) =>
      e.confirmationStatus !== 'FALSE_DETECTION' &&
      typeof e.latitude === 'number' &&
      typeof e.longitude === 'number' &&
      Number.isFinite(e.latitude) &&
      Number.isFinite(e.longitude)
  ) as Array<{ latitude: number; longitude: number }>;

  if (valid.length < minImpacts) return false;
  for (let i = 0; i < valid.length; i++) {
    const anchor = valid[i]!;
    let nearby = 0;
    for (let j = 0; j < valid.length; j++) {
      const other = valid[j]!;
      if (haversineMeters(anchor.latitude, anchor.longitude, other.latitude, other.longitude) <= radiusMeters) {
        nearby += 1;
      }
    }
    if (nearby >= minImpacts) return true;
  }
  return false;
}

export function computeImpactCostEstimate(input: {
  minorCount: number;
  moderateCount: number;
  severeCount: number;
  poorStretchDetected: boolean;
  includePoorStretchCost: boolean;
  minorUnitCostInr: number;
  moderateUnitCostInr: number;
  severeUnitCostInr: number;
  poorStretchUnitCostInr: number;
}): {
  minorTotalInr: number;
  moderateTotalInr: number;
  severeTotalInr: number;
  poorStretchInr: number;
  totalEstimatedInr: number;
} {
  const minorTotalInr = roundTo(Math.max(0, input.minorCount) * Math.max(0, input.minorUnitCostInr), 2);
  const moderateTotalInr = roundTo(
    Math.max(0, input.moderateCount) * Math.max(0, input.moderateUnitCostInr),
    2
  );
  const severeTotalInr = roundTo(
    Math.max(0, input.severeCount) * Math.max(0, input.severeUnitCostInr),
    2
  );
  const poorStretchInr =
    input.poorStretchDetected && input.includePoorStretchCost
      ? roundTo(Math.max(0, input.poorStretchUnitCostInr), 2)
      : 0;
  return {
    minorTotalInr,
    moderateTotalInr,
    severeTotalInr,
    poorStretchInr,
    totalEstimatedInr: roundTo(minorTotalInr + moderateTotalInr + severeTotalInr + poorStretchInr, 2),
  };
}

export interface HotspotCluster {
  clusterId: string;
  latitude: number;
  longitude: number;
  roadSegment: string | null;
  totalImpacts: number;
  minorCount: number;
  moderateCount: number;
  severeCount: number;
  sensorDetectedCount: number;
  citizenConfirmedCount: number;
  linkedComplaints: Array<{ trackingCode: string; status: string }>;
  classification: 'ADMIN_VERIFIED_POTHOLE' | 'CITIZEN_CONFIRMED_ISSUE' | 'SENSOR_DETECTED_IMPACT';
  inspectionRecommended: boolean;
  inspectionReason: string | null;
  lastRecordedAt: string;
}

/**
 * Aggregates real recorded impact events and links nearby POTHOLE_ROAD_DAMAGE complaints.
 * Explicitly distinguishes sensor-detected impacts, citizen-confirmed issues, and
 * administrator-verified potholes.
 */
export function aggregateImpactHotspots(input: {
  impacts: Array<{
    latitude: number | null;
    longitude: number | null;
    severity: RoadImpactSeverity;
    confirmationStatus: RoadImpactConfirmationStatus;
    roadSegment: string | null;
    recordedAt: string | Date;
    linkedComplaintId: number | null;
  }>;
  potholeComplaints: Array<{
    id: number;
    trackingCode: string;
    status: string;
    latitude: number;
    longitude: number;
  }>;
  clusterRadiusMeters?: number;
}): HotspotCluster[] {
  const radius = input.clusterRadiusMeters ?? 100;
  const activeImpacts = input.impacts.filter(
    (i) =>
      i.confirmationStatus !== 'FALSE_DETECTION' &&
      typeof i.latitude === 'number' &&
      typeof i.longitude === 'number' &&
      Number.isFinite(i.latitude) &&
      Number.isFinite(i.longitude)
  );

  interface MutableCluster {
    sumLat: number;
    sumLng: number;
    count: number;
    roadSegments: Map<string, number>;
    minorCount: number;
    moderateCount: number;
    severeCount: number;
    sensorDetectedCount: number;
    citizenConfirmedCount: number;
    linkedComplaintIds: Set<number>;
    lastMs: number;
  }

  const clusters: MutableCluster[] = [];

  for (const impact of activeImpacts) {
    const lat = impact.latitude as number;
    const lng = impact.longitude as number;
    const ts = new Date(impact.recordedAt).getTime();

    let match: MutableCluster | null = null;
    for (const c of clusters) {
      const cLat = c.sumLat / c.count;
      const cLng = c.sumLng / c.count;
      if (haversineMeters(cLat, cLng, lat, lng) <= radius) {
        match = c;
        break;
      }
    }

    if (!match) {
      match = {
        sumLat: 0,
        sumLng: 0,
        count: 0,
        roadSegments: new Map(),
        minorCount: 0,
        moderateCount: 0,
        severeCount: 0,
        sensorDetectedCount: 0,
        citizenConfirmedCount: 0,
        linkedComplaintIds: new Set(),
        lastMs: 0,
      };
      clusters.push(match);
    }

    match.sumLat += lat;
    match.sumLng += lng;
    match.count += 1;
    if (impact.roadSegment && impact.roadSegment.trim()) {
      const seg = impact.roadSegment.trim();
      match.roadSegments.set(seg, (match.roadSegments.get(seg) ?? 0) + 1);
    }
    if (impact.severity === 'MINOR') match.minorCount += 1;
    else if (impact.severity === 'MODERATE') match.moderateCount += 1;
    else match.severeCount += 1;

    if (
      impact.confirmationStatus === 'CONFIRMED' ||
      impact.confirmationStatus === 'CONVERTED_TO_COMPLAINT'
    ) {
      match.citizenConfirmedCount += 1;
    } else {
      match.sensorDetectedCount += 1;
    }

    if (impact.linkedComplaintId) {
      match.linkedComplaintIds.add(impact.linkedComplaintId);
    }
    if (ts > match.lastMs) match.lastMs = ts;
  }

  return clusters
    .map((c, idx) => {
      const lat = roundTo(c.sumLat / c.count, 6);
      const lng = roundTo(c.sumLng / c.count, 6);

      const linkedMap = new Map<number, { trackingCode: string; status: string }>();
      for (const comp of input.potholeComplaints) {
        const isDirect = c.linkedComplaintIds.has(comp.id);
        const isNearby = haversineMeters(lat, lng, comp.latitude, comp.longitude) <= radius;
        if (isDirect || isNearby) {
          linkedMap.set(comp.id, { trackingCode: comp.trackingCode, status: comp.status });
        }
      }
      const linkedComplaints = [...linkedMap.values()];
      const hasAdminVerified = linkedComplaints.some((lc) =>
        ['VERIFIED', 'ASSIGNED', 'IN_PROGRESS', 'AWAITING_VERIFICATION', 'RESOLVED', 'CLOSED'].includes(
          lc.status
        )
      );

      let classification: HotspotCluster['classification'] = 'SENSOR_DETECTED_IMPACT';
      if (hasAdminVerified) classification = 'ADMIN_VERIFIED_POTHOLE';
      else if (c.citizenConfirmedCount > 0) classification = 'CITIZEN_CONFIRMED_ISSUE';

      const inspectionRecommended =
        !hasAdminVerified && (c.severeCount >= 1 || c.count >= 3 || c.citizenConfirmedCount >= 1);
      let inspectionReason: string | null = null;
      if (inspectionRecommended) {
        if (c.severeCount >= 1) {
          inspectionReason = `${c.severeCount} severe impact(s) detected here — field road inspection recommended.`;
        } else if (c.citizenConfirmedCount >= 1) {
          inspectionReason = `${c.citizenConfirmedCount} citizen-confirmed road impact(s) awaiting municipal verification.`;
        } else {
          inspectionReason = `${c.count} repeated sensor-detected impacts within ${radius}m — possible damaged road stretch.`;
        }
      }

      let topSegment: string | null = null;
      let topCount = 0;
      for (const [seg, cnt] of c.roadSegments.entries()) {
        if (cnt > topCount) {
          topSegment = seg;
          topCount = cnt;
        }
      }

      return {
        clusterId: `HS-${idx + 1}`,
        latitude: lat,
        longitude: lng,
        roadSegment: topSegment,
        totalImpacts: c.count,
        minorCount: c.minorCount,
        moderateCount: c.moderateCount,
        severeCount: c.severeCount,
        sensorDetectedCount: c.sensorDetectedCount,
        citizenConfirmedCount: c.citizenConfirmedCount,
        linkedComplaints,
        classification,
        inspectionRecommended,
        inspectionReason,
        lastRecordedAt: new Date(c.lastMs || Date.now()).toISOString(),
      };
    })
    .sort((a, b) => b.severeCount - a.severeCount || b.totalImpacts - a.totalImpacts);
}
