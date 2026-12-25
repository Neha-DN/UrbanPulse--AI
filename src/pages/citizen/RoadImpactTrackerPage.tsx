import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FileText,
  FlaskConical,
  History,
  MapPin,
  Pause,
  Play,
  ShieldAlert,
  Square,
  Trash2,
  Navigation,
  Gauge,
  X,
} from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import { RoadImpactMap, type RoadImpactMapEvent } from '../../components/RoadImpactMap.tsx';
import { SoftwareSimulationPanel } from '../../components/roadImpact/SoftwareSimulationPanel.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import {
  formatLocalizedDate,
  tHotspotClassification,
  tHotspotReason,
  tImpactSeverity,
  tRideStatus,
  tSeverity,
  tSimScenarioLabel,
  tStatus,
} from '../../i18n/helpers.ts';
import {
  calibrateBaseline,
  classifyImpactSeverity,
  computeAccelerationMagnitude,
  computeImpactCostEstimate,
  computeRouteDistanceMeters,
  DEFAULT_IMPACT_COSTS_INR,
  DEFAULT_IMPACT_THRESHOLDS,
  detectPoorRoadStretch,
  downsampleRoutePoints,
  getImpactUnitCostInr,
  ROAD_IMPACT_ESTIMATE_DISCLAIMER,
  shouldAcceptImpactEvent,
  type CalibrationResult,
  type HotspotCluster,
  type RoadImpactSeverity,
  type RoutePointInput,
} from '../../lib/roadImpact.ts';
import {
  convertImpactToComplaint,
  deleteRoadImpactEvent,
  deleteRoadImpactRide,
  downloadCombinedRideReport,
  downloadRideReport,
  fetchRoadImpactConfig,
  fetchRoadImpactHotspots,
  fetchRoadImpactRideDetail,
  fetchRoadImpactRides,
  saveRoadImpactBatch,
  startRoadImpactRide,
  updateRoadImpactEvent,
  updateRoadImpactRide,
  type RoadImpactConfig,
  type RoadImpactEventItem,
  type RoadImpactRideItem,
} from '../../services/roadImpactApi.ts';

type TabKey = 'live' | 'history' | 'map';
type SensorCheckStatus = 'UNCHECKED' | 'CHECKING' | 'READY' | 'UNAVAILABLE' | 'DENIED';

interface LiveDetectedImpact {
  localId: string;
  eventCode: string;
  recordedAt: string;
  latitude: number | null;
  longitude: number | null;
  gpsAccuracyMeters: number | null;
  locationApproximate: boolean;
  speedMps: number | null;
  rawPeakMs2: number;
  deltaMs2: number;
  severity: RoadImpactSeverity;
  synced: boolean;
}

interface RecoverySnapshot {
  rideId: number;
  rideCode: string;
  isTestMode?: boolean;
  startedAtMs: number;
  elapsedSeconds: number;
  distanceMeters: number;
  routeConsent: boolean;
  routePoints: RoutePointInput[];
  unsyncedImpacts: LiveDetectedImpact[];
}

const RECOVERY_STORAGE_KEY_PREFIX = 'urbanpulse_rit_active_session';

interface DeviceMotionConstructor {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function genLocalEventCode(): string {
  const chars = '0123456789ABCDEF';
  let out = 'IMP-';
  for (let i = 0; i < 8; i++) out += chars[Math.floor(Math.random() * 16)];
  return out;
}

function severityBadgeClass(sev: RoadImpactSeverity): string {
  if (sev === 'SEVERE') return 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300';
  if (sev === 'MODERATE') return 'bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300';
  return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-950/60 dark:text-yellow-300';
}

export function RoadImpactTrackerPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t, i18n } = useTranslation();
  const { profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const modeParam = searchParams.get('mode');
  const isSimulationMode = modeParam === 'simulation';
  const isTestMode = modeParam === 'test';
  const recoveryStorageKey = profile?.id
    ? `${RECOVERY_STORAGE_KEY_PREFIX}_${profile.id}`
    : null;
  const [tab, setTab] = useState<TabKey>('live');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'live' | 'test' | 'simulation'>('all');
  const [config, setConfig] = useState<RoadImpactConfig | null>(null);
  const [rides, setRides] = useState<RoadImpactRideItem[]>([]);
  const [hotspots, setHotspots] = useState<HotspotCluster[]>([]);
  const [selectedRideDetail, setSelectedRideDetail] = useState<{
    ride: RoadImpactRideItem;
    impacts: RoadImpactEventItem[];
  } | null>(null);
  const [testSummaryDetail, setTestSummaryDetail] = useState<{
    ride: RoadImpactRideItem;
    impacts: RoadImpactEventItem[];
  } | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [selectedRideIds, setSelectedRideIds] = useState<number[]>([]);

  const setMode = useCallback(
    (mode: 'live' | 'test' | 'simulation') => {
      const next = new URLSearchParams(searchParams);
      if (mode === 'simulation') {
        next.set('mode', 'simulation');
      } else if (mode === 'test') {
        next.set('mode', 'test');
      } else {
        next.delete('mode');
      }
      setSearchParams(next, { replace: true });
      setTab('live');
      setShowClearConfirm(false);
      setError(null);
    },
    [searchParams, setSearchParams]
  );

  const setTestMode = useCallback(
    (enabled: boolean) => setMode(enabled ? 'test' : 'live'),
    [setMode]
  );

  // Capability & Permission State
  const isSecure = typeof window !== 'undefined' ? window.isSecureContext : true;
  const hasMotionApi = typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
  const hasGpsApi = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  const isIosMotionPrompt =
    hasMotionApi &&
    typeof (window.DeviceMotionEvent as unknown as DeviceMotionConstructor)?.requestPermission ===
      'function';

  const [motionStatus, setMotionStatus] = useState<SensorCheckStatus>('UNCHECKED');
  const [gpsStatus, setGpsStatus] = useState<SensorCheckStatus>('UNCHECKED');
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [backgroundWarning, setBackgroundWarning] = useState<string | null>(null);

  // Live sensor readings (never fabricated — null until real event fires)
  const [currentGps, setCurrentGps] = useState<{
    lat: number;
    lng: number;
    acc: number | null;
    spd: number | null;
    ts: number;
  } | null>(null);
  const [liveAccelMag, setLiveAccelMag] = useState<number | null>(null);
  const [liveDeltaMs2, setLiveDeltaMs2] = useState<number | null>(null);

  // Calibration state
  const [calibrating, setCalibrating] = useState(false);
  const [calibrationSamplesCount, setCalibrationSamplesCount] = useState(0);
  const [calibration, setCalibration] = useState<CalibrationResult | null>(null);
  const [phoneMountedConfirmed, setPhoneMountedConfirmed] = useState(false);
  const [rideTitle, setRideTitle] = useState('');
  const [routeConsent, setRouteConsent] = useState(true);
  const [cooldownMsInput, setCooldownMsInput] = useState<number>(DEFAULT_IMPACT_THRESHOLDS.cooldownMs);
  const [minorOffsetInput, setMinorOffsetInput] = useState<number>(DEFAULT_IMPACT_THRESHOLDS.minorThresholdMs2);
  const [moderateOffsetInput, setModerateOffsetInput] = useState<number>(
    DEFAULT_IMPACT_THRESHOLDS.moderateThresholdMs2
  );
  const [severeOffsetInput, setSevereOffsetInput] = useState<number>(DEFAULT_IMPACT_THRESHOLDS.severeThresholdMs2);

  // Active Ride state
  const [activeRide, setActiveRide] = useState<RoadImpactRideItem | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [distanceMeters, setDistanceMeters] = useState(0);
  const [routePoints, setRoutePoints] = useState<RoutePointInput[]>([]);
  const [liveImpacts, setLiveImpacts] = useState<LiveDetectedImpact[]>([]);
  const [rideNotesInput, setRideNotesInput] = useState('');
  const [recoverableSession, setRecoverableSession] = useState<RecoverySnapshot | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Mutable refs for high-frequency sensor callbacks
  const activeRideRef = useRef<RoadImpactRideItem | null>(null);
  const isPausedRef = useRef(false);
  const currentGpsRef = useRef<typeof currentGps>(null);
  const routePointsRef = useRef<RoutePointInput[]>([]);
  const lastImpactMsRef = useRef<number | null>(null);
  const calibrationBufRef = useRef<number[]>([]);
  const calibratingRef = useRef(false);
  const geoWatchIdRef = useRef<number | null>(null);
  const motionHandlerRef = useRef<((e: DeviceMotionEvent) => void) | null>(null);
  const timerRef = useRef<number | null>(null);
  const unsyncedImpactsRef = useRef<LiveDetectedImpact[]>([]);
  const elapsedSecondsRef = useRef(0);
  const distanceMetersRef = useRef(0);

  useEffect(() => {
    activeRideRef.current = activeRide;
  }, [activeRide]);
  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);
  useEffect(() => {
    currentGpsRef.current = currentGps;
  }, [currentGps]);
  useEffect(() => {
    elapsedSecondsRef.current = elapsedSeconds;
  }, [elapsedSeconds]);
  useEffect(() => {
    distanceMetersRef.current = distanceMeters;
  }, [distanceMeters]);

  const loadConfigAndHistory = useCallback(() => {
    if (isShellPreview) return;
    fetchRoadImpactConfig()
      .then((res) => {
        setConfig(res.config);
        setCooldownMsInput(res.config.cooldownMs);
        setMinorOffsetInput(res.config.minorThresholdMs2);
        setModerateOffsetInput(res.config.moderateThresholdMs2);
        setSevereOffsetInput(res.config.severeThresholdMs2);
      })
      .catch(() => null);

    fetchRoadImpactRides()
      .then((res) => setRides(res.rides))
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadRidesFailed')));

    fetchRoadImpactHotspots()
      .then((res) => setHotspots(res.hotspots))
      .catch(() => null);
  }, [isShellPreview]);

  useEffect(() => {
    loadConfigAndHistory();
  }, [loadConfigAndHistory]);

  // Detect any interrupted real ride session stored locally for this user
  useEffect(() => {
    if (isShellPreview || !recoveryStorageKey) {
      setRecoverableSession(null);
      return;
    }
    try {
      const raw = localStorage.getItem(recoveryStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as RecoverySnapshot;
        if (parsed && typeof parsed.rideId === 'number') {
          setRecoverableSession(parsed);
          return;
        }
      }
      setRecoverableSession(null);
    } catch {
      localStorage.removeItem(recoveryStorageKey);
      setRecoverableSession(null);
    }
  }, [isShellPreview, recoveryStorageKey]);

  // Warn if browser moves tab into background during active recording
  useEffect(() => {
    const onVisibility = () => {
      if (activeRideRef.current && !isPausedRef.current && document.visibilityState === 'hidden') {
        setBackgroundWarning(t('ui.messages.backgroundWarning'));
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const persistRecoverySnapshot = useCallback(
    (ride: RoadImpactRideItem, extraImpacts?: LiveDetectedImpact[]) => {
      try {
        const snap: RecoverySnapshot = {
          rideId: ride.id,
          rideCode: ride.rideCode,
          isTestMode: ride.isTestMode,
          startedAtMs: new Date(ride.startedAt).getTime(),
          elapsedSeconds: elapsedSecondsRef.current,
          distanceMeters: distanceMetersRef.current,
          routeConsent: ride.routeConsent,
          routePoints: downsampleRoutePoints(routePointsRef.current, 600),
          unsyncedImpacts: extraImpacts ?? unsyncedImpactsRef.current,
        };
        if (recoveryStorageKey) {
          localStorage.setItem(recoveryStorageKey, JSON.stringify(snap));
        }
      } catch {
        // Ignore storage quota errors
      }
    },
    [recoveryStorageKey]
  );

  const flushImpacts = useCallback(async (
    rideId: number
  ): Promise<{ ok: boolean; remaining: number; error?: string }> => {
    const pending = unsyncedImpactsRef.current.filter((i) => !i.synced);
    if (pending.length === 0) return { ok: true, remaining: 0 };
    try {
      await saveRoadImpactBatch(
        rideId,
        pending.map((p) => ({
          eventCode: p.eventCode,
          recordedAt: p.recordedAt,
          latitude: p.latitude,
          longitude: p.longitude,
          gpsAccuracyMeters: p.gpsAccuracyMeters,
          speedMps: p.speedMps,
          rawPeakMs2: p.rawPeakMs2,
          deltaMs2: p.deltaMs2,
        }))
      );
      const syncedCodes = new Set(pending.map((p) => p.eventCode));
      unsyncedImpactsRef.current = unsyncedImpactsRef.current.map((i) =>
        syncedCodes.has(i.eventCode) ? { ...i, synced: true } : i
      );
      setLiveImpacts((prev) =>
        prev.map((i) => (syncedCodes.has(i.eventCode) ? { ...i, synced: true } : i))
      );
      if (activeRideRef.current) {
        persistRecoverySnapshot(activeRideRef.current);
      }
      const remaining = unsyncedImpactsRef.current.filter((i) => !i.synced).length;
      return { ok: remaining === 0, remaining };
    } catch (err) {
      // Keep unsynced in memory + recovery snapshot so real events are not lost
      const remaining = unsyncedImpactsRef.current.filter((i) => !i.synced).length;
      return {
        ok: false,
        remaining,
        error: err instanceof Error ? err.message : t('ui.messages.syncImpactsFailed'),
      };
    }
  }, [persistRecoverySnapshot]);

  const stopHardwareListeners = useCallback(() => {
    if (geoWatchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(geoWatchIdRef.current);
      geoWatchIdRef.current = null;
    }
    if (motionHandlerRef.current) {
      window.removeEventListener('devicemotion', motionHandlerRef.current);
      motionHandlerRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopHardwareListeners();
    };
  }, [stopHardwareListeners]);

  const attachSensorStreams = useCallback((attachGps = true) => {
    if (motionHandlerRef.current) {
      window.removeEventListener('devicemotion', motionHandlerRef.current);
    }

    const handleMotion = (event: DeviceMotionEvent) => {
      const accel = event.accelerationIncludingGravity ?? event.acceleration;
      if (!accel) return;
      const x = typeof accel.x === 'number' ? accel.x : null;
      const y = typeof accel.y === 'number' ? accel.y : null;
      const z = typeof accel.z === 'number' ? accel.z : null;
      if (x === null || y === null || z === null) return;

      const mag = computeAccelerationMagnitude(x, y, z);
      setLiveAccelMag(Math.round(mag * 100) / 100);

      if (calibratingRef.current) {
        calibrationBufRef.current.push(mag);
        setCalibrationSamplesCount(calibrationBufRef.current.length);
        return;
      }

      const ride = activeRideRef.current;
      if (!ride || isPausedRef.current) return;

      const delta = Math.abs(mag - ride.baselineMagnitudeMs2);
      setLiveDeltaMs2(Math.round(delta * 100) / 100);

      const nowMs = Date.now();
      const gps = currentGpsRef.current;
      const check = shouldAcceptImpactEvent({
        nowMs,
        lastAcceptedMs: lastImpactMsRef.current,
        cooldownMs: ride.cooldownMs,
        speedMps: gps?.spd ?? null,
        deltaMs2: delta,
        minorThresholdMs2: ride.minorThresholdMs2,
      });
      if (!check.accepted) return;

      const severity = classifyImpactSeverity({
        deltaMs2: delta,
        minorThresholdMs2: ride.minorThresholdMs2,
        moderateThresholdMs2: ride.moderateThresholdMs2,
        severeThresholdMs2: ride.severeThresholdMs2,
      });
      if (!severity) return;

      lastImpactMsRef.current = nowMs;
      const poorAccThreshold = config?.poorAccuracyMeters ?? DEFAULT_IMPACT_THRESHOLDS.poorAccuracyMeters;
      const newImpact: LiveDetectedImpact = {
        localId: `${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
        eventCode: genLocalEventCode(),
        recordedAt: new Date(nowMs).toISOString(),
        latitude: gps?.lat ?? null,
        longitude: gps?.lng ?? null,
        gpsAccuracyMeters: gps?.acc ?? null,
        locationApproximate: !gps || gps.acc === null || gps.acc > poorAccThreshold,
        speedMps: gps?.spd ?? null,
        rawPeakMs2: Math.round(mag * 1000) / 1000,
        deltaMs2: Math.round(delta * 1000) / 1000,
        severity,
        synced: false,
      };

      unsyncedImpactsRef.current = [newImpact, ...unsyncedImpactsRef.current];
      setLiveImpacts((prev) => [newImpact, ...prev]);
      persistRecoverySnapshot(ride);
      void flushImpacts(ride.id);
    };

    motionHandlerRef.current = handleMotion;
    window.addEventListener('devicemotion', handleMotion);

    if (geoWatchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(geoWatchIdRef.current);
      geoWatchIdRef.current = null;
    }
    if (!attachGps || !hasGpsApi) return;

    geoWatchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const pt = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          acc: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
          spd:
            typeof pos.coords.speed === 'number' && Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0
              ? pos.coords.speed
              : null,
          ts: pos.timestamp || Date.now(),
        };
        setCurrentGps(pt);
        setGpsStatus('READY');

        if (activeRideRef.current && !isPausedRef.current) {
          routePointsRef.current = [...routePointsRef.current, pt];
          const dist = computeRouteDistanceMeters(routePointsRef.current);
          setDistanceMeters(dist);
          if (activeRideRef.current.routeConsent) {
            setRoutePoints(downsampleRoutePoints(routePointsRef.current, 600));
          }
          persistRecoverySnapshot(activeRideRef.current);
        }
      },
      (geoErr) => {
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setGpsStatus('DENIED');
          setPermissionMessage(t('ui.messages.gpsPermDeniedSettings'));
        } else {
          setGpsStatus('UNAVAILABLE');
          setPermissionMessage(t('ui.messages.gpsUnavailableMsg', { message: geoErr.message }));
        }
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  }, [config?.poorAccuracyMeters, flushImpacts, hasGpsApi, persistRecoverySnapshot]);

  // Step 1: Real hardware & permission verification (checks accelerometer & GPS independently)
  const checkSensorsAndPermissions = async () => {
    setError(null);
    setPermissionMessage(null);

    if (!isSecure) {
      setMotionStatus('UNAVAILABLE');
      setGpsStatus('UNAVAILABLE');
      setPermissionMessage(t('ui.messages.httpsRequiredSensors'));
      return;
    }

    const notes: string[] = [];
    let motionOk = false;
    let gpsOk = false;

    // 1. Check Accelerometer (DeviceMotion) independently
    if (!hasMotionApi) {
      setMotionStatus('UNAVAILABLE');
      notes.push(t('ui.messages.motionApiMissing'));
    } else {
      setMotionStatus('CHECKING');
      let motionPermGranted = true;
      try {
        const dm = window.DeviceMotionEvent as unknown as DeviceMotionConstructor;
        if (typeof dm?.requestPermission === 'function') {
          const perm = await dm.requestPermission();
          if (perm !== 'granted') {
            motionPermGranted = false;
            setMotionStatus('DENIED');
            notes.push(t('ui.messages.motionPermDenied'));
          }
        }
      } catch (err) {
        motionPermGranted = false;
        setMotionStatus('DENIED');
        notes.push(err instanceof Error ? err.message : t('ui.messages.motionPermFailed'));
      }

      if (motionPermGranted) {
        // Verify at least one real DeviceMotion event with numeric axes fires within 3 seconds
        const firstSample = await new Promise<number | null>((resolve) => {
          let resolved = false;
          const onSample = (ev: DeviceMotionEvent) => {
            const a = ev.accelerationIncludingGravity ?? ev.acceleration;
            if (a && typeof a.x === 'number' && typeof a.y === 'number' && typeof a.z === 'number') {
              resolved = true;
              window.removeEventListener('devicemotion', onSample);
              resolve(computeAccelerationMagnitude(a.x, a.y, a.z));
            }
          };
          window.addEventListener('devicemotion', onSample);
          window.setTimeout(() => {
            if (!resolved) {
              window.removeEventListener('devicemotion', onSample);
              resolve(null);
            }
          }, 3000);
        });

        if (firstSample === null) {
          setMotionStatus('UNAVAILABLE');
          notes.push(t('ui.messages.noLiveAccel'));
        } else {
          motionOk = true;
          setLiveAccelMag(Math.round(firstSample * 100) / 100);
          setMotionStatus('READY');
        }
      }
    }

    // 2. Check GPS Geolocation independently (never left stuck in UNCHECKED/CHECKING)
    if (!hasGpsApi) {
      setGpsStatus('UNAVAILABLE');
      notes.push(t('ui.messages.gpsApiMissing'));
    } else {
      setGpsStatus('CHECKING');
      await new Promise<void>((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const pt = {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              acc: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
              spd:
                typeof pos.coords.speed === 'number' &&
                Number.isFinite(pos.coords.speed) &&
                pos.coords.speed >= 0
                  ? pos.coords.speed
                  : null,
              ts: pos.timestamp || Date.now(),
            };
            setCurrentGps(pt);
            currentGpsRef.current = pt;
            setGpsStatus('READY');
            gpsOk = true;
            resolve();
          },
          (geoErr) => {
            setGpsStatus(geoErr.code === geoErr.PERMISSION_DENIED ? 'DENIED' : 'UNAVAILABLE');
            notes.push(
              geoErr.code === geoErr.PERMISSION_DENIED
                ? t('ui.messages.gpsPermDenied')
                : t('ui.messages.gpsFixFailed', { message: geoErr.message })
            );
            resolve();
          },
          { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
        );
      });
    }

    if (notes.length > 0) {
      setPermissionMessage(notes.join(' '));
    }

    if (motionOk) {
      attachSensorStreams(gpsOk);
    }
  };

  // Step 2: Stationary Baseline Calibration (real 4-second live accelerometer window)
  const runCalibration = async () => {
    setError(null);
    setFeedback(null);
    if (motionStatus !== 'READY' || gpsStatus !== 'READY') {
      setError(t('ui.messages.verifySensorsFirst'));
      return;
    }

    calibrationBufRef.current = [];
    setCalibrationSamplesCount(0);
    calibratingRef.current = true;
    setCalibrating(true);

    await new Promise<void>((resolve) => window.setTimeout(resolve, 4000));

    calibratingRef.current = false;
    setCalibrating(false);

    try {
      const result = calibrateBaseline(calibrationBufRef.current, {
        minorThresholdMs2: minorOffsetInput,
        moderateThresholdMs2: moderateOffsetInput,
        severeThresholdMs2: severeOffsetInput,
        cooldownMs: cooldownMsInput,
        poorAccuracyMeters: config?.poorAccuracyMeters ?? DEFAULT_IMPACT_THRESHOLDS.poorAccuracyMeters,
        poorStretchMinImpacts: config?.poorStretchMinImpacts ?? DEFAULT_IMPACT_THRESHOLDS.poorStretchMinImpacts,
        poorStretchRadiusMeters: config?.poorStretchRadiusMeters ?? DEFAULT_IMPACT_THRESHOLDS.poorStretchRadiusMeters,
      });
      setCalibration(result);
      setFeedback(
        t('ui.messages.calibrationCompleteMsg', {
          count: result.sampleCount,
          mean: result.baselineMeanMs2,
          std: result.noiseStdMs2,
        })
      );
    } catch (err) {
      setCalibration(null);
      setError(err instanceof Error ? err.message : t('ui.messages.insufficientSamples'));
    }
  };

  // Step 3: Start Ride (strictly blocks if sensors/calibration missing)
  const handleStartRide = async () => {
    setError(null);
    setFeedback(null);
    if (isShellPreview) {
      setError(t('ui.messages.signInCitizenRide'));
      return;
    }
    if (motionStatus !== 'READY' || gpsStatus !== 'READY') {
      setError(t('ui.messages.sensorsNotActive'));
      return;
    }
    if (!calibration) {
      setError(t('ui.messages.runCalibrationFirst'));
      return;
    }
    if (!phoneMountedConfirmed) {
      setError(t('ui.messages.confirmMountFirst'));
      return;
    }

    setBusy(true);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `rit-${crypto.randomUUID()}`
          : `rit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const res = await startRoadImpactRide({
        idempotencyKey,
        isTestMode,
        title: rideTitle.trim() || (isTestMode ? t('ui.roadImpactTest.defaultRideTitle') : undefined),
        routeConsent,
        baselineMagnitudeMs2: calibration.baselineMeanMs2,
        baselineNoiseStdMs2: calibration.noiseStdMs2,
        calibrationSamples: calibration.sampleCount,
        minorThresholdMs2: calibration.minorThresholdMs2,
        moderateThresholdMs2: calibration.moderateThresholdMs2,
        severeThresholdMs2: calibration.severeThresholdMs2,
        cooldownMs: cooldownMsInput,
        deviceInfo: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 260) : undefined,
      });
      if (isTestMode) {
        setTestSummaryDetail(null);
      }

      routePointsRef.current = currentGps ? [currentGps] : [];
      unsyncedImpactsRef.current = [];
      lastImpactMsRef.current = null;
      setRoutePoints(routeConsent && currentGps ? [currentGps] : []);
      setLiveImpacts([]);
      setElapsedSeconds(0);
      setDistanceMeters(0);
      setIsPaused(false);
      isPausedRef.current = false;
      setBackgroundWarning(null);
      activeRideRef.current = res.ride;
      setActiveRide(res.ride);
      persistRecoverySnapshot(res.ride, []);

      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      timerRef.current = window.setInterval(() => {
        if (!isPausedRef.current) {
          setElapsedSeconds((prev) => prev + 1);
        }
      }, 1000);

      attachSensorStreams(gpsStatus === 'READY');
      setFeedback(t('ui.messages.rideStartedMsg', { code: res.ride.rideCode }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.startRideFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handlePauseRide = async () => {
    if (!activeRide) return;
    isPausedRef.current = true;
    setIsPaused(true);
    try {
      const flushResult = await flushImpacts(activeRide.id);
      const res = await updateRoadImpactRide(activeRide.id, {
        status: 'PAUSED',
        durationSeconds: elapsedSecondsRef.current,
        distanceMeters: distanceMetersRef.current,
        gpsRoute: activeRide.routeConsent ? downsampleRoutePoints(routePointsRef.current, 600) : null,
      });
      activeRideRef.current = res.ride;
      setActiveRide(res.ride);
      if (!flushResult.ok) {
        setError(t('ui.messages.ridePausedSyncWarn', { count: flushResult.remaining, error: flushResult.error ?? '' }));
      } else {
        setFeedback(t('ui.messages.ridePausedMsg'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.syncPausedFailed'));
    }
  };

  const handleResumeRide = async () => {
    if (!activeRide) return;
    setBackgroundWarning(null);
    isPausedRef.current = false;
    setIsPaused(false);
    try {
      const res = await updateRoadImpactRide(activeRide.id, { status: 'ACTIVE' });
      activeRideRef.current = res.ride;
      setActiveRide(res.ride);
      setFeedback(t('ui.messages.rideResumedMsg'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.syncResumedFailed'));
    }
  };

  const handleEndRide = async () => {
    if (!activeRide) return;
    setBusy(true);
    setError(null);
    try {
      const flushResult = await flushImpacts(activeRide.id);
      if (!flushResult.ok && flushResult.remaining > 0) {
        setError(
          t('ui.messages.cannotFinalizeUnsynced', {
            count: flushResult.remaining,
            error: flushResult.error ?? t('ui.messages.networkErrorFallback'),
          })
        );
        return;
      }

      const res = await updateRoadImpactRide(activeRide.id, {
        status: 'COMPLETED',
        notes: rideNotesInput.trim() || null,
        durationSeconds: elapsedSecondsRef.current,
        distanceMeters: distanceMetersRef.current,
        gpsRoute: activeRide.routeConsent ? downsampleRoutePoints(routePointsRef.current, 600) : null,
      });
      stopHardwareListeners();
      if (recoveryStorageKey) localStorage.removeItem(recoveryStorageKey);
      setRecoverableSession(null);

      const detail = await fetchRoadImpactRideDetail(res.ride.id);
      if (res.ride.isTestMode) {
        setTestSummaryDetail(detail);
        setTab('live');
      } else {
        setSelectedRideDetail(detail);
        setTab('history');
      }
      activeRideRef.current = null;
      isPausedRef.current = false;
      setActiveRide(null);
      setIsPaused(false);
      setRideNotesInput('');
      setCalibration(null);
      setFeedback(
        res.ride.isTestMode
          ? t('ui.roadImpactTest.testFinalizedMsg', { code: res.ride.rideCode })
          : t('ui.messages.rideFinalizedMsg', { code: res.ride.rideCode })
      );
      loadConfigAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.finalizeRideFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleRecoverSession = async (finalizeAsInterrupted: boolean) => {
    if (!recoverableSession) return;
    setBusy(true);
    setError(null);
    try {
      if (recoverableSession.unsyncedImpacts.length > 0) {
        await saveRoadImpactBatch(
          recoverableSession.rideId,
          recoverableSession.unsyncedImpacts.map((p) => ({
            eventCode: p.eventCode,
            recordedAt: p.recordedAt,
            latitude: p.latitude,
            longitude: p.longitude,
            gpsAccuracyMeters: p.gpsAccuracyMeters,
            speedMps: p.speedMps,
            rawPeakMs2: p.rawPeakMs2,
            deltaMs2: p.deltaMs2,
          }))
        );
      }
      const res = await updateRoadImpactRide(recoverableSession.rideId, {
        status: finalizeAsInterrupted ? 'INTERRUPTED' : 'PAUSED',
        durationSeconds: recoverableSession.elapsedSeconds,
        distanceMeters: recoverableSession.distanceMeters,
        gpsRoute: recoverableSession.routeConsent
          ? downsampleRoutePoints(recoverableSession.routePoints, 600)
          : null,
      });
      if (recoveryStorageKey) localStorage.removeItem(recoveryStorageKey);
      setRecoverableSession(null);
      const detail = await fetchRoadImpactRideDetail(res.ride.id);
      setSelectedRideDetail(detail);
      setTab('history');
      setFeedback(
        t('ui.messages.recoveredSessionMsg', {
          code: res.ride.rideCode,
          state: finalizeAsInterrupted
            ? t('ui.messages.stateSavedInterrupted')
            : t('ui.messages.statePaused'),
        })
      );
      loadConfigAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.recoverRideFailed'));
    } finally {
      setBusy(false);
    }
  };

  const liveCounts = useMemo(() => {
    const minor = liveImpacts.filter((i) => i.severity === 'MINOR').length;
    const moderate = liveImpacts.filter((i) => i.severity === 'MODERATE').length;
    const severe = liveImpacts.filter((i) => i.severity === 'SEVERE').length;
    const stretch = detectPoorRoadStretch(
      liveImpacts.map((i) => ({ latitude: i.latitude, longitude: i.longitude })),
      config?.poorStretchMinImpacts ?? DEFAULT_IMPACT_THRESHOLDS.poorStretchMinImpacts,
      config?.poorStretchRadiusMeters ?? DEFAULT_IMPACT_THRESHOLDS.poorStretchRadiusMeters
    );
    const useTestBilling = Boolean(activeRide?.isTestMode || isTestMode);
    // Live rides accrue illustrative cost only once confirmed; Test Mode displays live estimated test compensation immediately.
    const est = computeImpactCostEstimate({
      minorCount: useTestBilling ? minor : 0,
      moderateCount: useTestBilling ? moderate : 0,
      severeCount: useTestBilling ? severe : 0,
      poorStretchDetected: stretch,
      includePoorStretchCost: useTestBilling && Boolean(activeRide?.includePoorStretchCost),
      minorUnitCostInr: activeRide?.minorUnitCostInr ?? config?.minorCostInr ?? DEFAULT_IMPACT_COSTS_INR.minorCostInr,
      moderateUnitCostInr:
        activeRide?.moderateUnitCostInr ?? config?.moderateCostInr ?? DEFAULT_IMPACT_COSTS_INR.moderateCostInr,
      severeUnitCostInr:
        activeRide?.severeUnitCostInr ?? config?.severeCostInr ?? DEFAULT_IMPACT_COSTS_INR.severeCostInr,
      poorStretchUnitCostInr:
        activeRide?.poorStretchUnitCostInr ??
        config?.poorRoadStretchCostInr ??
        DEFAULT_IMPACT_COSTS_INR.poorRoadStretchCostInr,
    });
    return { minor, moderate, severe, total: minor + moderate + severe, est: est.totalEstimatedInr, stretch };
  }, [liveImpacts, activeRide, config, isTestMode]);

  const handleClearTestSession = async () => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      stopHardwareListeners();
      const targetRideId = activeRide?.isTestMode
        ? activeRide.id
        : testSummaryDetail?.ride.isTestMode
        ? testSummaryDetail.ride.id
        : null;
      if (targetRideId) {
        await deleteRoadImpactRide(targetRideId);
        setSelectedRideIds((prev) => prev.filter((id) => id !== targetRideId));
        if (selectedRideDetail?.ride.id === targetRideId) setSelectedRideDetail(null);
      }
      if (recoveryStorageKey) {
        try {
          const raw = localStorage.getItem(recoveryStorageKey);
          if (raw) {
            const parsed = JSON.parse(raw) as RecoverySnapshot;
            if (parsed.isTestMode || parsed.rideId === targetRideId) {
              localStorage.removeItem(recoveryStorageKey);
              setRecoverableSession(null);
            }
          }
        } catch {
          localStorage.removeItem(recoveryStorageKey);
          setRecoverableSession(null);
        }
      }
      activeRideRef.current = null;
      isPausedRef.current = false;
      unsyncedImpactsRef.current = [];
      routePointsRef.current = [];
      lastImpactMsRef.current = null;
      setActiveRide(null);
      setIsPaused(false);
      setLiveImpacts([]);
      setRoutePoints([]);
      setElapsedSeconds(0);
      setDistanceMeters(0);
      setRideNotesInput('');
      setCalibration(null);
      setTestSummaryDetail(null);
      setBackgroundWarning(null);
      setShowClearConfirm(false);
      setFeedback(t('ui.roadImpactTest.sessionClearedMsg'));
      loadConfigAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.roadImpactTest.clearFailedMsg'));
    } finally {
      setBusy(false);
    }
  };

  const filteredRides = useMemo(() => {
    if (historyFilter === 'simulation') return rides.filter((r) => Boolean(r.isSimulationMode));
    if (historyFilter === 'test') return rides.filter((r) => r.isTestMode && !r.isSimulationMode);
    if (historyFilter === 'live') return rides.filter((r) => !r.isTestMode && !r.isSimulationMode);
    return rides;
  }, [rides, historyFilter]);

  const activeUnitCosts = useMemo(
    () => ({
      minorUnitCostInr: activeRide?.minorUnitCostInr ?? config?.minorCostInr ?? DEFAULT_IMPACT_COSTS_INR.minorCostInr,
      moderateUnitCostInr:
        activeRide?.moderateUnitCostInr ?? config?.moderateCostInr ?? DEFAULT_IMPACT_COSTS_INR.moderateCostInr,
      severeUnitCostInr:
        activeRide?.severeUnitCostInr ?? config?.severeCostInr ?? DEFAULT_IMPACT_COSTS_INR.severeCostInr,
    }),
    [activeRide, config]
  );

  const testSummaryQuality = useMemo(() => {
    if (!testSummaryDetail) return null;
    const total = testSummaryDetail.impacts.length;
    const withExactGps = testSummaryDetail.impacts.filter(
      (i) => i.latitude !== null && i.longitude !== null && !i.locationApproximate
    ).length;
    const withApproxGps = testSummaryDetail.impacts.filter(
      (i) => i.latitude !== null && i.longitude !== null && i.locationApproximate
    ).length;
    const noGps = total - withExactGps - withApproxGps;
    return { total, withExactGps, withApproxGps, noGps };
  }, [testSummaryDetail]);

  const poorAccThreshold = config?.poorAccuracyMeters ?? DEFAULT_IMPACT_THRESHOLDS.poorAccuracyMeters;
  const activeModeMismatch = Boolean(
    !isSimulationMode && activeRide && !activeRide.isSimulationMode && activeRide.isTestMode !== isTestMode
  );

  const handleOpenRideDetail = async (rideId: number) => {
    setError(null);
    try {
      const detail = await fetchRoadImpactRideDetail(rideId);
      setSelectedRideDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.loadRideDetailsFailed'));
    }
  };

  const handleImpactUpdate = async (
    impactId: number,
    payload: {
      severity?: RoadImpactSeverity;
      confirmationStatus?: 'PENDING' | 'CONFIRMED' | 'FALSE_DETECTION';
      notes?: string | null;
      roadSegment?: string | null;
    }
  ) => {
    setError(null);
    try {
      const res = await updateRoadImpactEvent(impactId, payload);
      setSelectedRideDetail((prev) =>
        prev && prev.ride.id === res.ride.id
          ? {
              ride: res.ride,
              impacts: prev.impacts.map((i) => (i.id === impactId ? res.impact : i)),
            }
          : prev
      );
      loadConfigAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.updateImpactFailed'));
    }
  };

  const handleImpactDelete = async (impactId: number) => {
    setError(null);
    try {
      const res = await deleteRoadImpactEvent(impactId);
      setSelectedRideDetail((prev) =>
        prev && prev.ride.id === res.ride.id
          ? {
              ride: res.ride,
              impacts: prev.impacts.filter((i) => i.id !== impactId),
            }
          : prev
      );
      loadConfigAndHistory();
      setFeedback(t('ui.messages.falseDetectionDeleted'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.deleteImpactFailed'));
    }
  };

  const handleConvertComplaint = async (impactId: number) => {
    setError(null);
    setFeedback(null);
    try {
      const res = await convertImpactToComplaint(impactId);
      setFeedback(res.message);
      if (selectedRideDetail) {
        const refreshed = await fetchRoadImpactRideDetail(selectedRideDetail.ride.id);
        setSelectedRideDetail(refreshed);
      }
      loadConfigAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.convertImpactFailed'));
    }
  };

  const handleDeleteRide = async (rideId: number) => {
    setError(null);
    try {
      await deleteRoadImpactRide(rideId);
      setSelectedRideIds((prev) => prev.filter((id) => id !== rideId));
      if (selectedRideDetail?.ride.id === rideId) setSelectedRideDetail(null);
      setFeedback(t('ui.messages.rideDeleted'));
      loadConfigAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.deleteRideFailed'));
    }
  };

  const mapEventsForDetail: RoadImpactMapEvent[] = (selectedRideDetail?.impacts ?? []).map((i) => ({
    id: i.id,
    eventCode: i.eventCode,
    recordedAt: i.recordedAt,
    latitude: i.latitude,
    longitude: i.longitude,
    gpsAccuracyMeters: i.gpsAccuracyMeters,
    locationApproximate: i.locationApproximate,
    roadSegment: i.roadSegment,
    deltaMs2: i.deltaMs2,
    rawPeakMs2: i.rawPeakMs2,
    severity: i.severity,
    confirmationStatus: i.confirmationStatus,
    linkedComplaintCode: i.linkedComplaintCode,
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
              {isSimulationMode
                ? t('ui.roadImpactSim.pageTitle')
                : isTestMode
                ? t('ui.roadImpactTest.pageTitle')
                : t('citizen.roadImpactTitle')}
            </h1>
            {isSimulationMode && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-mono font-bold uppercase tracking-wider rounded bg-violet-100 text-violet-900 border border-violet-400 dark:bg-violet-950/60 dark:text-violet-200 dark:border-violet-700">
                <Cpu className="w-3 h-3" />
                {t('ui.roadImpactSim.simulatedBadge')}
              </span>
            )}
            {isTestMode && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-mono font-bold uppercase tracking-wider rounded bg-amber-100 text-amber-900 border border-amber-400 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700">
                <FlaskConical className="w-3 h-3" />
                {t('ui.roadImpactTest.badge')}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {isSimulationMode
              ? t('ui.roadImpactSim.pageSubtitle')
              : isTestMode
              ? t('ui.roadImpactTest.pageSubtitle')
              : t('citizen.roadImpactSubtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isSimulationMode ? (
            <button
              type="button"
              onClick={() => setMode('live')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Activity className="w-3.5 h-3.5" />
              {t('ui.roadImpactSim.exitBtn')}
            </button>
          ) : isTestMode ? (
            <>
              <button
                type="button"
                onClick={() => setMode('simulation')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-violet-500 text-violet-800 dark:text-violet-200 bg-violet-50/70 dark:bg-violet-950/30 hover:bg-violet-100 dark:hover:bg-violet-950/60 whitespace-nowrap"
              >
                <Cpu className="w-3.5 h-3.5" />
                {t('ui.roadImpactSim.launchBtn')}
              </button>
              <button
                type="button"
                onClick={() => setTestMode(false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Activity className="w-3.5 h-3.5" />
                {t('ui.roadImpactTest.exitBtn')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setTestMode(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-amber-500 text-amber-800 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/60 whitespace-nowrap"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                {t('ui.roadImpactTest.launchBtn')}
              </button>
              <button
                type="button"
                onClick={() => setMode('simulation')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-violet-500 text-violet-800 dark:text-violet-200 bg-violet-50/70 dark:bg-violet-950/30 hover:bg-violet-100 dark:hover:bg-violet-950/60 whitespace-nowrap"
              >
                <Cpu className="w-3.5 h-3.5" />
                {t('ui.roadImpactSim.launchBtn')}
              </button>
            </>
          )}
          <Link
            to="/citizen/report"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <MapPin className="w-3.5 h-3.5" />
            {t('ui.roadImpactUi.reportManually')}
          </Link>
        </div>
      </div>

      {/* Prominent Mode Banner & Disclaimer */}
      {isSimulationMode ? null : isTestMode ? (
        <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border-2 border-amber-400 dark:border-amber-700 text-xs text-amber-950 dark:text-amber-100 space-y-1.5">
          <div className="flex items-center gap-2 font-bold text-sm">
            <FlaskConical className="w-4 h-4 shrink-0 text-amber-700 dark:text-amber-300" />
            <span>{t('ui.roadImpactTest.disclaimerHeadline')}</span>
          </div>
          <p className="leading-relaxed text-amber-900 dark:text-amber-200">
            {t('ui.roadImpactTest.bannerBody')}
          </p>
        </div>
      ) : (
        <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
          <strong>{t('citizen.disclaimerTitle')}:</strong> {t('citizen.disclaimerBody')}
        </div>
      )}

      {/* Mode Mismatch Notice if an active ride is running in the other mode */}
      {activeModeMismatch && activeRide && (
        <div className="p-3.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-xs text-blue-900 dark:text-blue-200 flex flex-wrap items-center justify-between gap-2">
          <span>
            {t('ui.roadImpactTest.activeRideOtherMode', {
              code: activeRide.rideCode,
              mode: activeRide.isTestMode ? t('ui.roadImpactTest.badge') : t('ui.roadImpactTest.liveModeLabel'),
            })}
          </span>
          <button
            type="button"
            onClick={() => setTestMode(activeRide.isTestMode)}
            className="px-3 py-1.5 font-semibold rounded-lg bg-blue-700 text-white"
          >
            {t('ui.roadImpactTest.switchToActiveRide')}
          </button>
        </div>
      )}

      {/* Clear Test Session Confirmation Dialog (no window.confirm) */}
      {showClearConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-700 rounded-xl p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-red-700 dark:text-red-400">
                <Trash2 className="w-5 h-5 shrink-0" />
                <h2 className="font-display text-lg font-bold">
                  {t('ui.roadImpactTest.clearConfirmTitle')}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label={t('common.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {t('ui.roadImpactTest.clearConfirmBody')}
            </p>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowClearConfirm(false)}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleClearTestSession}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                {t('ui.roadImpactTest.clearConfirmAction')}
              </button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 text-sm text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{feedback}</span>
        </div>
      )}

      {!isSimulationMode && backgroundWarning && (
        <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{backgroundWarning}</span>
        </div>
      )}

      {!isSimulationMode && recoverableSession && !activeRide && (
        <div className="p-4 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
          <div>
            <p className="font-semibold flex items-center gap-2">
              {recoverableSession.isTestMode && (
                <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-amber-200 text-amber-900 dark:bg-amber-900/60 dark:text-amber-200">
                  {t('ui.roadImpactTest.badge')}
                </span>
              )}
              <span>{t('ui.roadImpactUi.interruptedDetected', { code: recoverableSession.rideCode })}</span>
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {recoverableSession.unsyncedImpacts.length} · {(recoverableSession.distanceMeters / 1000).toFixed(2)} km
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleRecoverSession(true)}
              className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white"
            >
              {t('ui.roadImpactUi.saveInterruptedRide')}
            </button>
            <button
              type="button"
              onClick={() => {
                if (recoveryStorageKey) localStorage.removeItem(recoveryStorageKey);
                setRecoverableSession(null);
              }}
              className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
            >
              {t('ui.complaints.dismiss')}
            </button>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        {[
          { key: 'live' as TabKey, label: t('ui.roadImpactUi.tabLive'), icon: Activity },
          { key: 'history' as TabKey, label: t('ui.roadImpactUi.tabHistory', { count: rides.length }), icon: History },
          { key: 'map' as TabKey, label: t('ui.roadImpactUi.tabMap'), icon: MapPin },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
                tab === item.key
                  ? 'bg-[#0F6A52] text-white'
                  : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: LIVE RIDE TRACKER OR SOFTWARE SIMULATION MODE */}
      {tab === 'live' && isSimulationMode && (
        <SoftwareSimulationPanel
          config={config}
          isShellPreview={isShellPreview}
          onSavedToHistory={() => {
            loadConfigAndHistory();
          }}
          onViewSimulationHistory={(rideId) => {
            setHistoryFilter('simulation');
            setTab('history');
            if (rideId) {
              void handleOpenRideDetail(rideId);
            }
          }}
        />
      )}

      {tab === 'live' && !isSimulationMode && (
        <div className="space-y-6">
          {/* Sensor & GPS Check Panel */}
          {!activeRide && (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold">{t('ui.roadImpactUi.sensorStepTitle')}</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('ui.roadImpactUi.sensorStepDesc')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={checkSensorsAndPermissions}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white whitespace-nowrap shrink-0"
                >
                  {t('ui.roadImpactUi.checkSensorsBtn')}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                  <p className="text-slate-500">{t('ui.roadImpactUi.connectionHttps')}</p>
                  <p className="font-mono font-semibold mt-1">{isSecure ? 'SECURE' : 'INSECURE'}</p>
                  {isTestMode && (
                    <p className="text-[11px] text-slate-500 mt-1">
                      {t('ui.roadImpactTest.deviceApiAvailability')}:{' '}
                      <span className="font-mono font-semibold">
                        {hasMotionApi ? t('ui.roadImpactTest.supported') : t('ui.roadImpactTest.unsupported')}
                      </span>
                    </p>
                  )}
                </div>
                <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                  <p className="text-slate-500">{t('ui.roadImpactUi.accelerometerLabel')}</p>
                  <p className="font-mono font-semibold mt-1">
                    {motionStatus}
                    {liveAccelMag !== null ? ` (${liveAccelMag.toFixed(2)} m/s²)` : ''}
                  </p>
                </div>
                <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                  <p className="text-slate-500">{t('ui.roadImpactUi.gpsGeolocationLabel')}</p>
                  <p className="font-mono font-semibold mt-1">
                    {gpsStatus}
                    {currentGps?.acc !== null && currentGps?.acc !== undefined
                      ? ` (±${Math.round(currentGps.acc)} m)`
                      : ''}
                  </p>
                  {currentGps?.acc !== null &&
                    currentGps?.acc !== undefined &&
                    currentGps.acc > poorAccThreshold && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-1">
                        {t('ui.roadImpactTest.poorAccuracyWarning')}
                      </p>
                    )}
                </div>
                <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                  <p className="text-slate-500">{t('ui.roadImpactTest.calibrationStatusLabel')}</p>
                  <p className="font-mono font-semibold mt-1">
                    {calibrating
                      ? t('ui.roadImpactTest.statusCalibrating', { count: calibrationSamplesCount })
                      : calibration
                      ? t('ui.roadImpactTest.statusCalibrated')
                      : t('ui.roadImpactTest.statusUncalibrated')}
                  </p>
                </div>
              </div>

              {isTestMode && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                    <p className="text-slate-500">{t('ui.roadImpactUi.speed')}</p>
                    <p className="font-mono font-semibold mt-1">
                      {currentGps?.spd !== null && currentGps?.spd !== undefined
                        ? `${(currentGps.spd * 3.6).toFixed(1)} km/h`
                        : t('ui.roadImpactTest.notAvailable')}
                    </p>
                  </div>
                  <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                    <p className="text-slate-500">{t('ui.roadImpactUi.gpsAccuracy')}</p>
                    <p className="font-mono font-semibold mt-1">
                      {currentGps?.acc !== null && currentGps?.acc !== undefined
                        ? `±${Math.round(currentGps.acc)} m`
                        : t('ui.roadImpactTest.notAvailable')}
                    </p>
                  </div>
                  <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                    <p className="text-slate-500">{t('ui.roadImpactTest.currentCoordinates')}</p>
                    <p className="font-mono font-semibold mt-1">
                      {currentGps
                        ? `${currentGps.lat.toFixed(6)}, ${currentGps.lng.toFixed(6)}`
                        : t('ui.roadImpactTest.awaitingGpsPermission')}
                    </p>
                  </div>
                </div>
              )}

              {isIosMotionPrompt && motionStatus !== 'READY' && (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {t('ui.roadImpactUi.sensorStepDesc')}
                </p>
              )}

              {permissionMessage && (
                <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-2">
                  <p>{permissionMessage}</p>
                  <Link to="/citizen/report" className="inline-block font-semibold underline">
                    {t('ui.roadImpactUi.reportManually')} →
                  </Link>
                </div>
              )}

              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {t('citizen.disclaimerBody')}
              </p>

              {/* Step 2: Calibration & Threshold Settings */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-semibold">{t('ui.roadImpactUi.calibrationTitle')}</h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {t('ui.roadImpactUi.calibrationDesc')}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={calibrating || motionStatus !== 'READY' || gpsStatus !== 'READY'}
                    onClick={runCalibration}
                    className="px-4 py-2 text-xs font-semibold rounded-lg border border-[#0F6A52] text-[#0F6A52] dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {calibrating
                      ? t('ui.roadImpactUi.samplingCount', { count: calibrationSamplesCount })
                      : calibration
                      ? t('ui.roadImpactUi.recalibrate')
                      : t('ui.roadImpactUi.startCalibration')}
                  </button>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-500">{t('ui.roadImpactConfig.minorDeltaShort')}</span>
                    <input
                      type="number"
                      step="0.5"
                      min="1"
                      max="30"
                      value={minorOffsetInput}
                      onChange={(e) => setMinorOffsetInput(Number(e.target.value))}
                      className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500">{t('ui.roadImpactConfig.moderateDeltaShort')}</span>
                    <input
                      type="number"
                      step="0.5"
                      min="2"
                      max="40"
                      value={moderateOffsetInput}
                      onChange={(e) => setModerateOffsetInput(Number(e.target.value))}
                      className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500">{t('ui.roadImpactConfig.severeDeltaShort')}</span>
                    <input
                      type="number"
                      step="0.5"
                      min="3"
                      max="60"
                      value={severeOffsetInput}
                      onChange={(e) => setSevereOffsetInput(Number(e.target.value))}
                      className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500">{t('ui.roadImpactConfig.cooldownMs')}</span>
                    <input
                      type="number"
                      step="100"
                      min="300"
                      max="10000"
                      value={cooldownMsInput}
                      onChange={(e) => setCooldownMsInput(Number(e.target.value))}
                      className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    />
                  </label>
                </div>

                {calibration && (
                  <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200">
                    {t('ui.roadImpactConfig.calibratedBaseline', {
                      mean: calibration.baselineMeanMs2,
                      std: calibration.noiseStdMs2,
                      count: calibration.sampleCount,
                      minor: calibration.minorThresholdMs2,
                      moderate: calibration.moderateThresholdMs2,
                      severe: calibration.severeThresholdMs2,
                    })}
                  </div>
                )}
              </div>

              {/* Step 3: Start Ride Options */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <input
                  type="text"
                  value={rideTitle}
                  onChange={(e) => setRideTitle(e.target.value)}
                  placeholder={t('ui.roadImpactUi.rideLabelPlaceholder')}
                  className="w-full px-3.5 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={routeConsent}
                    onChange={(e) => setRouteConsent(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>{t('ui.roadImpactUi.routeConsentLabel')}</span>
                </label>
                <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={phoneMountedConfirmed}
                    onChange={(e) => setPhoneMountedConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>{t('ui.roadImpactUi.phoneMountedLabel')}</span>
                </label>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={
                      busy ||
                      isShellPreview ||
                      motionStatus !== 'READY' ||
                      gpsStatus !== 'READY' ||
                      !calibration ||
                      !phoneMountedConfirmed
                    }
                    onClick={handleStartRide}
                    className={`inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg text-white disabled:opacity-50 ${
                      isTestMode ? 'bg-amber-600 hover:bg-amber-700' : 'bg-[#0F6A52] hover:bg-[#0B5240]'
                    }`}
                  >
                    <Play className="w-4 h-4" />
                    {isTestMode ? t('ui.roadImpactTest.startTestRide') : t('ui.roadImpactUi.startRideRecording')}
                  </button>
                  {isTestMode && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setShowClearConfirm(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {t('ui.roadImpactTest.clearTestSession')}
                    </button>
                  )}
                </div>
                {isTestMode && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-300">
                    {t('ui.roadImpactTest.mobileHardwareNote')}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Active Ride Live Monitoring */}
          {activeRide && (
            <div
              className={`bg-white dark:bg-[#111A22] rounded-xl p-6 space-y-5 border-2 ${
                activeRide.isTestMode ? 'border-amber-500' : 'border-[#0F6A52]'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeRide.isTestMode && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-amber-100 text-amber-900 border border-amber-400 dark:bg-amber-950/60 dark:text-amber-300">
                        <FlaskConical className="w-3 h-3" />
                        {t('ui.roadImpactTest.badge')}
                      </span>
                    )}
                    <p
                      className={`font-mono text-xs ${
                        activeRide.isTestMode
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-[#0F6A52] dark:text-emerald-400'
                      }`}
                    >
                      {activeRide.rideCode} · {isPaused ? tRideStatus(t, 'PAUSED') : tRideStatus(t, 'ACTIVE')}
                    </p>
                  </div>
                  <h2 className="font-display text-xl font-bold mt-0.5">
                    {activeRide.title ||
                      (activeRide.isTestMode ? t('ui.roadImpactTest.defaultRideTitle') : t('ui.roadImpactUi.tabLive'))}
                  </h2>
                </div>
                <div className="flex flex-wrap gap-2">
                  {isPaused ? (
                    <button
                      type="button"
                      onClick={handleResumeRide}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white"
                    >
                      <Play className="w-3.5 h-3.5" />{' '}
                      {activeRide.isTestMode ? t('ui.roadImpactTest.resumeTest') : t('citizen.resumeRide')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handlePauseRide}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-amber-400 text-amber-800 dark:text-amber-300"
                    >
                      <Pause className="w-3.5 h-3.5" />{' '}
                      {activeRide.isTestMode ? t('ui.roadImpactTest.pauseTest') : t('citizen.pauseRide')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleEndRide}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white"
                  >
                    <Square className="w-3.5 h-3.5" />{' '}
                    {activeRide.isTestMode ? t('ui.roadImpactTest.stopTestRide') : t('citizen.stopRide')}
                  </button>
                  {activeRide.isTestMode && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setShowClearConfirm(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> {t('ui.roadImpactTest.clearTestSession')}
                    </button>
                  )}
                </div>
              </div>

              {activeRide.isTestMode && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200 font-medium">
                  {t('ui.roadImpactTest.disclaimerHeadline')}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                {[
                  { label: t('ui.roadImpactUi.duration'), value: formatDuration(elapsedSeconds) },
                  { label: t('ui.adminUi.distanceKm'), value: `${(distanceMeters / 1000).toFixed(2)} km` },
                  {
                    label: t('ui.roadImpactUi.gpsAccuracy'),
                    value:
                      currentGps?.acc !== null && currentGps?.acc !== undefined
                        ? `±${Math.round(currentGps.acc)} m`
                        : '—',
                  },
                  {
                    label: t('ui.roadImpactUi.speed'),
                    value:
                      currentGps?.spd !== null && currentGps?.spd !== undefined
                        ? `${(currentGps.spd * 3.6).toFixed(1)} km/h`
                        : '—',
                  },
                  { label: t('ui.roadImpactUi.totalImpacts'), value: liveCounts.total },
                  {
                    label: activeRide.isTestMode
                      ? t('ui.roadImpactTest.estTestCompShort')
                      : t('ui.roadImpactUi.estCostConfirmed'),
                    value: `₹${liveCounts.est.toFixed(0)}`,
                  },
                  { label: t('ui.roadImpactUi.minor'), value: liveCounts.minor },
                  { label: t('ui.roadImpactUi.moderate'), value: liveCounts.moderate },
                  { label: t('ui.roadImpactUi.severe'), value: liveCounts.severe },
                  { label: 'Δ (m/s²)', value: liveDeltaMs2 !== null ? liveDeltaMs2.toFixed(2) : '—' },
                  { label: t('ui.roadImpactUi.sensorStatus'), value: isPaused ? tRideStatus(t, 'PAUSED') : motionStatus },
                  { label: t('ui.roadImpactUi.gpsStatus'), value: gpsStatus },
                ].map((m) => (
                  <div
                    key={m.label}
                    className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800"
                  >
                    <p className="text-[11px] text-slate-500">{m.label}</p>
                    <p className="font-mono text-base font-semibold tabular-nums mt-0.5">{m.value}</p>
                  </div>
                ))}
              </div>

              {activeRide.isTestMode && (
                <div className="text-xs font-mono text-slate-600 dark:text-slate-400">
                  {t('ui.roadImpactTest.currentCoordinates')}:{' '}
                  {currentGps
                    ? `${currentGps.lat.toFixed(6)}, ${currentGps.lng.toFixed(6)}`
                    : t('ui.roadImpactTest.awaitingGpsPermission')}{' '}
                  · {t('ui.roadImpactTest.calibrationStatusLabel')}: {activeRide.baselineMagnitudeMs2.toFixed(2)} m/s²
                </div>
              )}

              {liveCounts.stretch && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200">
                  {t('ui.roadImpactConfig.stretchClusterWarning', { cost: activeRide.poorStretchUnitCostInr })}
                </div>
              )}

              <textarea
                rows={2}
                value={rideNotesInput}
                onChange={(e) => setRideNotesInput(e.target.value)}
                placeholder={t('ui.roadImpactConfig.rideNotesPlaceholder')}
                className="w-full px-3.5 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />

              <RoadImpactMap
                heightClass="h-72"
                route={routePoints}
                currentPosition={
                  currentGps ? { lat: currentGps.lat, lng: currentGps.lng, acc: currentGps.acc } : null
                }
                impacts={liveImpacts.map((i, idx) => ({
                  id: idx + 1,
                  eventCode: i.eventCode,
                  recordedAt: i.recordedAt,
                  latitude: i.latitude,
                  longitude: i.longitude,
                  gpsAccuracyMeters: i.gpsAccuracyMeters,
                  locationApproximate: i.locationApproximate,
                  roadSegment: null,
                  deltaMs2: i.deltaMs2,
                  rawPeakMs2: i.rawPeakMs2,
                  severity: i.severity,
                  confirmationStatus: 'PENDING',
                }))}
              />

              {liveImpacts.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-500">
                    {t('ui.messages.detectedEventsLive', { notice: t('ui.messages.detectionNotice') })}
                  </h3>
                  <div className="max-h-64 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                    {liveImpacts.map((imp) => {
                      const estCost = getImpactUnitCostInr(imp.severity, activeUnitCosts);
                      return (
                        <div key={imp.localId} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className={`font-mono px-2 py-0.5 rounded font-semibold ${severityBadgeClass(imp.severity)}`}>
                                {tImpactSeverity(t, imp.severity)}
                              </span>
                              <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                                {imp.eventCode}
                              </span>
                              <span className="font-mono text-slate-600 dark:text-slate-300">
                                Δ{imp.deltaMs2.toFixed(2)} m/s²
                                {activeRide.isTestMode ? ` ${t('ui.roadImpactUi.peakSuffix', { peak: imp.rawPeakMs2.toFixed(2) })}` : ''}
                              </span>
                              <span className="text-slate-500">
                                {new Date(imp.recordedAt).toLocaleTimeString(i18n.language)}
                                {imp.locationApproximate ? ` · ${t('ui.messages.approximateGpsTag')}` : ''}
                              </span>
                            </div>
                            {activeRide.isTestMode && (
                              <p className="font-mono text-[11px] text-slate-500">
                                {imp.latitude !== null && imp.longitude !== null
                                  ? `${imp.latitude.toFixed(6)}, ${imp.longitude.toFixed(6)} (±${imp.gpsAccuracyMeters !== null ? Math.round(imp.gpsAccuracyMeters) : '?'} m)`
                                  : t('ui.roadImpactUi.noGpsRecorded')}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-3 font-mono text-[11px] shrink-0">
                            {activeRide.isTestMode && (
                              <span className="font-semibold text-amber-800 dark:text-amber-300">
                                {t('ui.roadImpactTest.estTestCompValue', { amount: estCost.toFixed(0) })}
                              </span>
                            )}
                            <span className="text-slate-500">
                              {imp.synced ? t('ui.messages.savedStatus') : t('ui.messages.pendingSyncStatus')}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Post-Test Results Summary Card (shown in Test Mode after stopping a test ride) */}
          {isTestMode && !activeRide && testSummaryDetail && (
            <div className="bg-white dark:bg-[#111A22] border-2 border-amber-400 dark:border-amber-700 rounded-xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-amber-100 text-amber-900 border border-amber-400 dark:bg-amber-950/60 dark:text-amber-300">
                      <FlaskConical className="w-3 h-3" />
                      {t('ui.roadImpactTest.badge')}
                    </span>
                    <span className="font-mono text-xs text-slate-500">
                      {testSummaryDetail.ride.rideCode}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {t('ui.roadImpactTest.savedInDb')}
                    </span>
                  </div>
                  <h2 className="font-display text-xl font-bold mt-1">
                    {t('ui.roadImpactTest.summaryTitle')}
                  </h2>
                  <p className="text-xs font-medium text-amber-800 dark:text-amber-300 mt-0.5">
                    {t('ui.roadImpactTest.disclaimerHeadline')}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      downloadRideReport(
                        testSummaryDetail.ride.id,
                        testSummaryDetail.ride.rideCode,
                        'csv'
                      ).catch((e) => setError(e.message))
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5" /> {t('common.exportCsv')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadRideReport(
                        testSummaryDetail.ride.id,
                        testSummaryDetail.ride.rideCode,
                        'pdf'
                      ).catch((e) => setError(e.message))
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white"
                  >
                    <FileText className="w-3.5 h-3.5" /> {t('citizen.exportPdf')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHistoryFilter('test');
                      setSelectedRideDetail(testSummaryDetail);
                      setTab('history');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-[#0F6A52] text-[#0F6A52] dark:text-emerald-400"
                  >
                    <History className="w-3.5 h-3.5" /> {t('ui.roadImpactTest.viewInHistory')}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setShowClearConfirm(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> {t('ui.roadImpactTest.clearTestSession')}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {[
                  { label: t('ui.roadImpactUi.duration'), value: formatDuration(testSummaryDetail.ride.durationSeconds) },
                  { label: t('ui.adminUi.distanceKm'), value: `${(testSummaryDetail.ride.distanceMeters / 1000).toFixed(2)} km` },
                  { label: t('ui.roadImpactUi.totalImpacts'), value: testSummaryDetail.ride.totalImpacts },
                  { label: t('ui.roadImpactUi.minor'), value: testSummaryDetail.ride.minorCount },
                  { label: t('ui.roadImpactUi.moderate'), value: testSummaryDetail.ride.moderateCount },
                  { label: t('ui.roadImpactUi.severe'), value: testSummaryDetail.ride.severeCount },
                  {
                    label: t('ui.roadImpactTest.estTestCompShort'),
                    value: `₹${testSummaryDetail.ride.estimatedCostInr.toFixed(0)}`,
                  },
                ].map((m) => (
                  <div
                    key={m.label}
                    className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800"
                  >
                    <p className="text-[11px] text-slate-500">{m.label}</p>
                    <p className="font-mono text-base font-semibold tabular-nums mt-0.5">{m.value}</p>
                  </div>
                ))}
              </div>

              {/* Optional Poor-Road Stretch Surcharge Toggle for Test Estimate */}
              {testSummaryDetail.ride.poorStretchDetected && (
                <label className="flex items-center gap-2 text-xs p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={testSummaryDetail.ride.includePoorStretchCost}
                    onChange={async (e) => {
                      setError(null);
                      try {
                        const res = await updateRoadImpactRide(testSummaryDetail.ride.id, {
                          includePoorStretchCost: e.target.checked,
                        });
                        setTestSummaryDetail((prev) => (prev ? { ...prev, ride: res.ride } : null));
                        loadConfigAndHistory();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : t('common.error'));
                      }
                    }}
                  />
                  {t('ui.roadImpactUi.poorStretchOpt')} (+₹
                  {testSummaryDetail.ride.poorStretchUnitCostInr.toFixed(0)})
                </label>
              )}

              {/* Sensor & GPS Data Quality Summary */}
              {testSummaryQuality && (
                <div className="p-4 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                  <h3 className="font-semibold text-slate-800 dark:text-slate-100">
                    {t('ui.roadImpactTest.dataQualityTitle')}
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono">
                    <div>
                      <span className="text-slate-500 block font-sans text-[11px]">
                        {t('ui.roadImpactTest.gpsPointsRecorded')}
                      </span>
                      <span className="font-semibold">{testSummaryDetail.ride.routePointCount}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block font-sans text-[11px]">
                        {t('ui.roadImpactTest.baselineUsed')}
                      </span>
                      <span className="font-semibold">
                        {testSummaryDetail.ride.baselineMagnitudeMs2.toFixed(2)} m/s² (σ{' '}
                        {testSummaryDetail.ride.baselineNoiseStdMs2.toFixed(2)})
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block font-sans text-[11px]">
                        {t('ui.roadImpactTest.impactsExactGps')}
                      </span>
                      <span className="font-semibold">{testSummaryQuality.withExactGps}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block font-sans text-[11px]">
                        {t('ui.roadImpactTest.impactsApproxOrNoGps')}
                      </span>
                      <span className="font-semibold">
                        {testSummaryQuality.withApproxGps + testSummaryQuality.noGps}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Route Map for Test Session (no complaint conversion callback) */}
              <RoadImpactMap
                heightClass="h-72"
                route={testSummaryDetail.ride.gpsRoute}
                impacts={testSummaryDetail.impacts.map((i) => ({
                  id: i.id,
                  eventCode: i.eventCode,
                  recordedAt: i.recordedAt,
                  latitude: i.latitude,
                  longitude: i.longitude,
                  gpsAccuracyMeters: i.gpsAccuracyMeters,
                  locationApproximate: i.locationApproximate,
                  roadSegment: i.roadSegment,
                  deltaMs2: i.deltaMs2,
                  rawPeakMs2: i.rawPeakMs2,
                  severity: i.severity,
                  confirmationStatus: i.confirmationStatus,
                }))}
              />

              {/* Impact Timeline */}
              <div className="space-y-2">
                <h3 className="font-display text-sm font-semibold">
                  {t('ui.roadImpactTest.timelineTitle', { count: testSummaryDetail.impacts.length })}
                </h3>
                {testSummaryDetail.impacts.length === 0 ? (
                  <p className="text-xs text-slate-500">{t('ui.roadImpactUi.noImpactsInRide')}</p>
                ) : (
                  <div className="max-h-64 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                    {testSummaryDetail.impacts.map((imp) => (
                      <div key={imp.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`font-mono px-2 py-0.5 rounded font-semibold ${severityBadgeClass(imp.severity)}`}>
                              {tImpactSeverity(t, imp.severity)}
                            </span>
                            <span className="font-mono font-semibold">{imp.eventCode}</span>
                            <span className="text-slate-500">
                              Δ{imp.deltaMs2.toFixed(2)} m/s² · {formatLocalizedDate(imp.recordedAt, i18n.language)}
                            </span>
                          </div>
                          <p className="font-mono text-[11px] text-slate-500">
                            {imp.latitude !== null && imp.longitude !== null
                              ? `${imp.latitude.toFixed(6)}, ${imp.longitude.toFixed(6)} (±${imp.gpsAccuracyMeters !== null ? Math.round(imp.gpsAccuracyMeters) : '?'} m${imp.locationApproximate ? ` · ${t('ui.messages.approximateGpsTag')}` : ''})`
                              : t('ui.roadImpactUi.noGpsRecorded')}
                          </p>
                        </div>
                        <span className="font-mono font-semibold text-amber-800 dark:text-amber-300 shrink-0">
                          {t('ui.roadImpactTest.estTestCompValue', { amount: imp.estimatedCostInr.toFixed(0) })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Illustrative Cost Table */}
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <h3 className="font-display text-sm font-semibold flex items-center gap-2">
              <Gauge className="w-4 h-4 text-[#0F6A52]" />
              {t('ui.roadImpactUi.estimationRulesTitle')}
            </h3>
            <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117]">
                <span className="text-slate-500">{t('ui.locationPicker.minorImpact')}</span>
                <p className="font-mono font-semibold text-base mt-0.5">
                  ₹{config?.minorCostInr ?? DEFAULT_IMPACT_COSTS_INR.minorCostInr}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117]">
                <span className="text-slate-500">{t('ui.locationPicker.moderateImpact')}</span>
                <p className="font-mono font-semibold text-base mt-0.5">
                  ₹{config?.moderateCostInr ?? DEFAULT_IMPACT_COSTS_INR.moderateCostInr}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117]">
                <span className="text-slate-500">{t('ui.locationPicker.severeImpact')}</span>
                <p className="font-mono font-semibold text-base mt-0.5">
                  ₹{config?.severeCostInr ?? DEFAULT_IMPACT_COSTS_INR.severeCostInr}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117]">
                <span className="text-slate-500">{t('ui.roadImpactUi.poorStretchOpt')}</span>
                <p className="font-mono font-semibold text-base mt-0.5">
                  ₹{config?.poorRoadStretchCostInr ?? DEFAULT_IMPACT_COSTS_INR.poorRoadStretchCostInr}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: RIDE HISTORY & DETAILS */}
      {tab === 'history' && (
        <div className="space-y-6">
          {selectedRideIds.length > 0 && (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span>
                <strong>{selectedRideIds.length}</strong>
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => downloadCombinedRideReport(selectedRideIds, 'pdf').catch((e) => setError(e.message))}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold rounded-lg bg-[#0F6A52] text-white"
                >
                  <FileText className="w-3.5 h-3.5" /> {t('ui.roadImpactUi.combinedPdf')}
                </button>
                <button
                  type="button"
                  onClick={() => downloadCombinedRideReport(selectedRideIds, 'csv').catch((e) => setError(e.message))}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22]"
                >
                  <Download className="w-3.5 h-3.5" /> {t('ui.roadImpactUi.combinedCsv')}
                </button>
              </div>
            </div>
          )}

          {/* History Mode Filter Chips */}
          {!isShellPreview && rides.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {([
                { key: 'all', label: t('ui.roadImpactTest.filterAll', { count: rides.length }) },
                {
                  key: 'live',
                  label: t('ui.roadImpactTest.filterLive', {
                    count: rides.filter((r) => !r.isTestMode && !r.isSimulationMode).length,
                  }),
                },
                {
                  key: 'test',
                  label: t('ui.roadImpactTest.filterTest', {
                    count: rides.filter((r) => r.isTestMode && !r.isSimulationMode).length,
                  }),
                },
                {
                  key: 'simulation',
                  label: t('ui.roadImpactSim.filterSim', {
                    count: rides.filter((r) => Boolean(r.isSimulationMode)).length,
                  }),
                },
              ] as const).map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setHistoryFilter(chip.key)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                    historyFilter === chip.key
                      ? chip.key === 'simulation'
                        ? 'bg-violet-700 text-white border-violet-700'
                        : 'bg-[#0F6A52] text-white border-[#0F6A52]'
                      : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          )}

          {isShellPreview || filteredRides.length === 0 ? (
            <EmptyState
              title={t('citizen.noRidesYet')}
              description={t('citizen.roadImpactSubtitle')}
            />
          ) : (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">#</th>
                    <th className="px-4 py-3">{t('ui.roadImpactUi.tabHistory', { count: filteredRides.length })}</th>
                    <th className="px-4 py-3">{t('common.date')}</th>
                    <th className="px-4 py-3">{t('ui.adminUi.distanceKm')}</th>
                    <th className="px-4 py-3">{t('ui.roadImpactUi.duration')}</th>
                    <th className="px-4 py-3">{t('ui.adminUi.colImpacts')}</th>
                    <th className="px-4 py-3">{t('citizen.estimatedCost')}</th>
                    <th className="px-4 py-3 text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredRides.map((r) => {
                    const checked = selectedRideIds.includes(r.id);
                    return (
                      <tr key={r.id}>
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setSelectedRideIds((prev) =>
                                e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id)
                              )
                            }
                            aria-label={r.rideCode}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs font-semibold">{r.rideCode}</span>
                            {r.isSimulationMode ? (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-violet-100 text-violet-900 border border-violet-300 dark:bg-violet-950/60 dark:text-violet-200 dark:border-violet-700">
                                {t('ui.roadImpactSim.simulatedBadge')}
                              </span>
                            ) : r.isTestMode ? (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700">
                                {t('ui.roadImpactTest.badge')}
                              </span>
                            ) : null}
                          </div>
                          <div className="text-xs text-slate-500">
                            {r.title || tRideStatus(t, r.status)}
                            {r.isSimulationMode && r.simulationScenario ? ` · ${tSimScenarioLabel(t, r.simulationScenario)}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs font-mono">
                          {formatLocalizedDate(r.startedAt, i18n.language, { dateStyle: 'medium' })}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">
                          {(r.distanceMeters / 1000).toFixed(2)} km
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">
                          {formatDuration(r.durationSeconds)}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">
                          {r.totalImpacts} ({r.minorCount}/{r.moderateCount}/{r.severeCount})
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums font-semibold">
                          ₹{r.estimatedCostInr.toFixed(0)}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2 text-xs">
                          <button
                            type="button"
                            onClick={() => handleOpenRideDetail(r.id)}
                            className="font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                          >
                            {t('common.viewDetails')}
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadRideReport(r.id, r.rideCode, 'pdf').catch((e) => setError(e.message))}
                            className="font-semibold text-slate-700 dark:text-slate-300 hover:underline"
                          >
                            PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadRideReport(r.id, r.rideCode, 'csv').catch((e) => setError(e.message))}
                            className="font-semibold text-slate-700 dark:text-slate-300 hover:underline"
                          >
                            CSV
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteRide(r.id)}
                            className="font-semibold text-red-600 hover:underline"
                          >
                            {t('common.delete')}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Ride Detail Review Drawer */}
          {selectedRideDetail && (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-mono text-xs text-slate-500">
                      {selectedRideDetail.ride.rideCode} · {tRideStatus(t, selectedRideDetail.ride.status)}
                    </p>
                    {selectedRideDetail.ride.isSimulationMode ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-violet-100 text-violet-900 border border-violet-400 dark:bg-violet-950/60 dark:text-violet-200 dark:border-violet-700">
                        <Cpu className="w-3 h-3" />
                        {t('ui.roadImpactSim.simulatedBadge')}
                      </span>
                    ) : selectedRideDetail.ride.isTestMode ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-amber-100 text-amber-900 border border-amber-400 dark:bg-amber-950/60 dark:text-amber-300">
                        <FlaskConical className="w-3 h-3" />
                        {t('ui.roadImpactTest.badge')}
                      </span>
                    ) : null}
                  </div>
                  <h2 className="font-display text-lg font-bold">
                    {selectedRideDetail.ride.title || t('ui.roadImpactUi.tabHistory', { count: rides.length })}
                  </h2>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      downloadRideReport(
                        selectedRideDetail.ride.id,
                        selectedRideDetail.ride.rideCode,
                        'pdf'
                      ).catch((e) => setError(e.message))
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white"
                  >
                    <FileText className="w-3.5 h-3.5" /> {t('citizen.exportPdf')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadRideReport(
                        selectedRideDetail.ride.id,
                        selectedRideDetail.ride.rideCode,
                        'csv'
                      ).catch((e) => setError(e.message))
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5" /> {t('common.exportCsv')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRideDetail(null)}
                    className="px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
                  >
                    {t('common.close')}
                  </button>
                </div>
              </div>

              {selectedRideDetail.ride.poorStretchDetected && (
                <label className="flex items-center gap-2 text-xs p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedRideDetail.ride.includePoorStretchCost}
                    onChange={async (e) => {
                      setError(null);
                      try {
                        const res = await updateRoadImpactRide(selectedRideDetail.ride.id, {
                          includePoorStretchCost: e.target.checked,
                        });
                        setSelectedRideDetail((prev) => (prev ? { ...prev, ride: res.ride } : null));
                        loadConfigAndHistory();
                      } catch (err) {
                        setError(
                          err instanceof Error
                            ? err.message
                            : t('common.error')
                        );
                      }
                    }}
                  />
                  {t('ui.roadImpactUi.poorStretchOpt')} (+₹
                  {selectedRideDetail.ride.poorStretchUnitCostInr.toFixed(0)})
                </label>
              )}

              {selectedRideDetail.ride.isSimulationMode ? (
                <div className="p-3 rounded-lg bg-violet-50 dark:bg-violet-950/35 border border-violet-300 dark:border-violet-700 text-xs text-violet-950 dark:text-violet-200">
                  <strong>{t('ui.roadImpactSim.compensationDisclaimer')}.</strong>{' '}
                  {t('ui.roadImpactTest.noComplaintConversionNote')}
                </div>
              ) : selectedRideDetail.ride.isTestMode ? (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200">
                  <strong>{t('ui.roadImpactTest.disclaimerHeadline')}.</strong>{' '}
                  {t('ui.roadImpactTest.noComplaintConversionNote')}
                </div>
              ) : null}

              <RoadImpactMap
                heightClass="h-72"
                route={selectedRideDetail.ride.gpsRoute}
                impacts={mapEventsForDetail}
                onConvertToComplaint={
                  selectedRideDetail.ride.isTestMode || selectedRideDetail.ride.isSimulationMode
                    ? undefined
                    : handleConvertComplaint
                }
              />

              <div className="space-y-3">
                <h3 className="font-display text-sm font-semibold">
                  {t('ui.roadImpactUi.reviewImpactsCount', { count: selectedRideDetail.impacts.length })}
                </h3>
                {selectedRideDetail.impacts.length === 0 ? (
                  <p className="text-xs text-slate-500">{t('ui.roadImpactUi.noImpactsInRide')}</p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                    {selectedRideDetail.impacts.map((imp) => (
                      <div key={imp.id} className="p-4 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`font-mono px-2 py-0.5 rounded font-semibold ${severityBadgeClass(imp.severity)}`}>
                              {tSeverity(t, imp.severity)}
                            </span>
                            <span className="font-mono font-semibold">{imp.eventCode}</span>
                            <span className="text-slate-500">
                              Δ{imp.deltaMs2.toFixed(2)} m/s² · {formatLocalizedDate(imp.recordedAt, i18n.language)}
                            </span>
                            {imp.locationApproximate && (
                              <span className="text-amber-700 dark:text-amber-400 font-medium">
                                {t('ui.roadImpactUi.approximateGps')}
                              </span>
                            )}
                          </div>
                          <span className="font-mono font-semibold">
                            {tStatus(t, imp.confirmationStatus)} · ₹{imp.estimatedCostInr.toFixed(0)}
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-slate-500">
                          {imp.latitude !== null && imp.longitude !== null
                            ? `${imp.latitude.toFixed(6)}, ${imp.longitude.toFixed(6)} (±${imp.gpsAccuracyMeters !== null ? Math.round(imp.gpsAccuracyMeters) : '?'} m)`
                            : t('ui.roadImpactUi.noGpsRecorded')}
                          {imp.linkedComplaintCode ? ` · ${imp.linkedComplaintCode}` : ''}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <select
                            value={imp.severity}
                            onChange={(e) =>
                              handleImpactUpdate(imp.id, { severity: e.target.value as RoadImpactSeverity })
                            }
                            className="px-2 py-1 rounded bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                          >
                            <option value="MINOR">{t('ui.roadImpactUi.minor')}</option>
                            <option value="MODERATE">{t('ui.roadImpactUi.moderate')}</option>
                            <option value="SEVERE">{t('ui.roadImpactUi.severe')}</option>
                          </select>
                          {imp.confirmationStatus !== 'CONVERTED_TO_COMPLAINT' && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleImpactUpdate(imp.id, { confirmationStatus: 'CONFIRMED' })}
                                className="px-2.5 py-1 rounded bg-[#0F6A52] text-white font-semibold"
                              >
                                {t('common.confirm')}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleImpactUpdate(imp.id, { confirmationStatus: 'FALSE_DETECTION' })}
                                className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 font-semibold"
                              >
                                {t('common.reject')}
                              </button>
                              {!selectedRideDetail.ride.isTestMode && !selectedRideDetail.ride.isSimulationMode && (
                                <button
                                  type="button"
                                  onClick={() => handleConvertComplaint(imp.id)}
                                  className="px-2.5 py-1 rounded border border-[#0F6A52] text-[#0F6A52] dark:text-emerald-400 font-semibold"
                                >
                                  {t('ui.locationPicker.convertToPothole')}
                                </button>
                              )}
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => handleImpactDelete(imp.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-red-600 hover:underline font-semibold"
                          >
                            <Trash2 className="w-3 h-3" /> {t('common.delete')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: ROAD IMPACT MAP & HOTSPOTS */}
      {tab === 'map' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-semibold">{t('ui.roadImpactUi.hotspotsTitle')}</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {t('ui.roadImpactUi.hotspotsSubtitle')}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  fetchRoadImpactHotspots()
                    .then((r) => setHotspots(r.hotspots))
                    .catch((e) => setError(e.message))
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
              >
                <Navigation className="w-3.5 h-3.5" /> {t('common.refresh')}
              </button>
            </div>
            <RoadImpactMap heightClass="h-96" hotspots={hotspots} impacts={mapEventsForDetail} />
          </div>

          {hotspots.length === 0 ? (
            <EmptyState
              title={t('ui.roadImpactUi.noHotspotsTitle')}
              description={t('ui.roadImpactUi.noHotspotsDesc')}
            />
          ) : (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{t('ui.adminUi.colCoordsSegment')}</th>
                    <th className="px-4 py-3">{t('ui.adminUi.colClassification')}</th>
                    <th className="px-4 py-3">{t('ui.adminUi.colImpacts')}</th>
                    <th className="px-4 py-3">{t('ui.adminUi.colLinkedComplaints')}</th>
                    <th className="px-4 py-3">{t('ui.adminUi.colRecommendation')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {hotspots.map((h) => (
                    <tr key={h.clusterId}>
                      <td className="px-4 py-3 text-xs">
                        <div className="font-mono">
                          {h.latitude.toFixed(5)}, {h.longitude.toFixed(5)}
                        </div>
                        <div className="text-slate-500">{h.roadSegment ?? '—'}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">{tHotspotClassification(t, h.classification)}</td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">
                        {h.totalImpacts} ({h.minorCount}/{h.moderateCount}/{h.severeCount})
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">
                        {h.linkedComplaints.length > 0
                          ? h.linkedComplaints.map((c) => `${c.trackingCode} (${tStatus(t, c.status)})`).join(', ')
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
                        {tHotspotReason(t, h.inspectionReason)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
