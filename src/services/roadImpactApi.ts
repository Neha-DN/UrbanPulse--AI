import i18n from '../i18n/config.ts';
import { tApiError } from '../i18n/helpers.ts';
import { authFetch } from '../lib/authClient.ts';
import type {
  HotspotCluster,
  RoadImpactConfirmationStatus,
  RoadImpactRideStatus,
  RoadImpactSeverity,
  RoutePointInput,
} from '../lib/roadImpact.ts';

export interface RoadImpactConfig {
  minorCostInr: number;
  moderateCostInr: number;
  severeCostInr: number;
  poorRoadStretchCostInr: number;
  minorThresholdMs2: number;
  moderateThresholdMs2: number;
  severeThresholdMs2: number;
  cooldownMs: number;
  poorAccuracyMeters: number;
  poorStretchMinImpacts: number;
  poorStretchRadiusMeters: number;
  disclaimer: string;
  updatedAt?: string;
}

export interface RoadImpactRideItem {
  id: number;
  rideCode: string;
  citizenUserId: number;
  status: RoadImpactRideStatus;
  isTestMode: boolean;
  isSimulationMode: boolean;
  simulationScenario: string | null;
  title: string | null;
  notes: string | null;
  routeConsent: boolean;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number;
  distanceMeters: number;
  baselineMagnitudeMs2: number;
  baselineNoiseStdMs2: number;
  calibrationSamples: number;
  minorThresholdMs2: number;
  moderateThresholdMs2: number;
  severeThresholdMs2: number;
  cooldownMs: number;
  minorCount: number;
  moderateCount: number;
  severeCount: number;
  totalImpacts: number;
  poorStretchDetected: boolean;
  includePoorStretchCost: boolean;
  minorUnitCostInr: number;
  moderateUnitCostInr: number;
  severeUnitCostInr: number;
  poorStretchUnitCostInr: number;
  estimatedCostInr: number;
  gpsRoute: RoutePointInput[];
  routePointCount: number;
  deviceInfo: string | null;
  disclaimer: string;
  createdAt: string;
  updatedAt: string;
}

export interface RoadImpactEventItem {
  id: number;
  rideId: number;
  eventCode: string;
  recordedAt: string;
  latitude: number | null;
  longitude: number | null;
  gpsAccuracyMeters: number | null;
  locationApproximate: boolean;
  speedMps: number | null;
  roadSegment: string | null;
  rawPeakMs2: number;
  deltaMs2: number;
  severity: RoadImpactSeverity;
  confirmationStatus: RoadImpactConfirmationStatus;
  estimatedCostInr: number;
  linkedComplaintId: number | null;
  linkedComplaintCode: string | null;
  notes: string | null;
  notice: string;
}

export interface RoadImpactAdminAnalytics {
  config: RoadImpactConfig;
  totals: {
    totalRides: number;
    completedRides: number;
    totalDistanceKm: number;
    totalEstimatedInr: number;
    poorStretchRides: number;
    totalActiveImpacts: number;
    minorCount: number;
    moderateCount: number;
    severeCount: number;
    sensorDetectedCount: number;
    citizenConfirmedCount: number;
    falseDetectionsCount: number;
    adminVerifiedPotholeHotspots: number;
    inspectionRecommendedCount: number;
  };
  hotspots: HotspotCluster[];
  disclaimer: string;
}

async function parseJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof data['error'] === 'string' ? data['error'] : 'API_ERROR';
    const rawMsg =
      typeof data['message'] === 'string'
        ? data['message']
        : i18n.t('ui.messages.requestFailedStatus', { status: res.status });
    const msg = tApiError(i18n.t.bind(i18n), code, rawMsg);
    const err = new Error(msg) as Error & { code?: string; status?: number; payload?: Record<string, unknown> };
    err.code = code;
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data as T;
}

export async function fetchRoadImpactConfig(): Promise<{ config: RoadImpactConfig }> {
  return parseJson(await authFetch('/api/road-impact/config'));
}

export async function updateRoadImpactConfig(
  payload: Omit<RoadImpactConfig, 'updatedAt'>
): Promise<{ config: RoadImpactConfig }> {
  return parseJson(
    await authFetch('/api/road-impact/admin/config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  );
}

export async function fetchRoadImpactRides(
  mode?: 'live' | 'test' | 'simulation'
): Promise<{ rides: RoadImpactRideItem[] }> {
  const qs = mode ? `?mode=${mode}` : '';
  return parseJson(await authFetch(`/api/road-impact/rides${qs}`));
}

export async function startRoadImpactRide(payload: {
  idempotencyKey?: string;
  isTestMode?: boolean;
  isSimulationMode?: boolean;
  simulationScenario?: string | null;
  title?: string;
  routeConsent: boolean;
  baselineMagnitudeMs2: number;
  baselineNoiseStdMs2: number;
  calibrationSamples: number;
  minorThresholdMs2?: number;
  moderateThresholdMs2?: number;
  severeThresholdMs2?: number;
  cooldownMs?: number;
  deviceInfo?: string;
}): Promise<{ ride: RoadImpactRideItem; duplicate?: boolean }> {
  return parseJson(
    await authFetch('/api/road-impact/rides', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  );
}

export async function fetchRoadImpactRideDetail(
  rideId: number
): Promise<{ ride: RoadImpactRideItem; impacts: RoadImpactEventItem[] }> {
  return parseJson(await authFetch(`/api/road-impact/rides/${rideId}`));
}

export async function updateRoadImpactRide(
  rideId: number,
  payload: {
    status?: RoadImpactRideStatus;
    title?: string | null;
    notes?: string | null;
    routeConsent?: boolean;
    durationSeconds?: number;
    distanceMeters?: number;
    includePoorStretchCost?: boolean;
    gpsRoute?: RoutePointInput[] | null;
  }
): Promise<{ ride: RoadImpactRideItem }> {
  return parseJson(
    await authFetch(`/api/road-impact/rides/${rideId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  );
}

export async function deleteRoadImpactRide(rideId: number): Promise<{ ok: boolean; deletedId: number }> {
  return parseJson(
    await authFetch(`/api/road-impact/rides/${rideId}`, {
      method: 'DELETE',
    })
  );
}

export async function saveRoadImpactBatch(
  rideId: number,
  impacts: Array<{
    eventCode?: string;
    recordedAt: string;
    latitude?: number | null;
    longitude?: number | null;
    gpsAccuracyMeters?: number | null;
    speedMps?: number | null;
    roadSegment?: string | null;
    rawPeakMs2: number;
    deltaMs2: number;
    notes?: string | null;
  }>
): Promise<{
  savedCount: number;
  skippedCount: number;
  impacts: RoadImpactEventItem[];
  ride: RoadImpactRideItem;
}> {
  return parseJson(
    await authFetch(`/api/road-impact/rides/${rideId}/impacts`, {
      method: 'POST',
      body: JSON.stringify({ impacts }),
    })
  );
}

export async function updateRoadImpactEvent(
  impactId: number,
  payload: {
    severity?: RoadImpactSeverity;
    confirmationStatus?: 'PENDING' | 'CONFIRMED' | 'FALSE_DETECTION';
    notes?: string | null;
    roadSegment?: string | null;
  }
): Promise<{ impact: RoadImpactEventItem; ride: RoadImpactRideItem }> {
  return parseJson(
    await authFetch(`/api/road-impact/impacts/${impactId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  );
}

export async function deleteRoadImpactEvent(
  impactId: number
): Promise<{ ok: boolean; deletedId: number; ride: RoadImpactRideItem }> {
  return parseJson(
    await authFetch(`/api/road-impact/impacts/${impactId}`, {
      method: 'DELETE',
    })
  );
}

export async function convertImpactToComplaint(impactId: number): Promise<{
  duplicate: boolean;
  complaint: { id: number; trackingCode: string; status: string };
  message: string;
}> {
  return parseJson(
    await authFetch(`/api/road-impact/impacts/${impactId}/convert-complaint`, {
      method: 'POST',
    })
  );
}

export async function fetchRoadImpactHotspots(): Promise<{
  hotspots: HotspotCluster[];
  totalImpactsAnalyzed: number;
  notice: string;
}> {
  return parseJson(await authFetch('/api/road-impact/hotspots'));
}

export async function fetchRoadImpactAdminAnalytics(): Promise<RoadImpactAdminAnalytics> {
  return parseJson(await authFetch('/api/road-impact/admin/analytics'));
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadRideReport(
  rideId: number,
  rideCode: string,
  format: 'pdf' | 'csv'
): Promise<void> {
  const res = await authFetch(`/api/road-impact/rides/${rideId}/report?format=${format}`);
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(
      tApiError(
        i18n.t.bind(i18n),
        err.error,
        err.message ?? i18n.t('ui.messages.reportDownloadFailed', { format: format.toUpperCase() })
      )
    );
  }
  const blob = await res.blob();
  triggerBlobDownload(blob, `road-impact-${rideCode}.${format}`);
}

export async function downloadCombinedRideReport(
  rideIds: number[],
  format: 'pdf' | 'csv'
): Promise<void> {
  const res = await authFetch(`/api/road-impact/reports/combined?format=${format}`, {
    method: 'POST',
    body: JSON.stringify({ rideIds }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(
      tApiError(
        i18n.t.bind(i18n),
        err.error,
        err.message ?? i18n.t('ui.messages.reportDownloadFailed', { format: format.toUpperCase() })
      )
    );
  }
  const blob = await res.blob();
  triggerBlobDownload(blob, `road-impact-combined-${new Date().toISOString().slice(0, 10)}.${format}`);
}
