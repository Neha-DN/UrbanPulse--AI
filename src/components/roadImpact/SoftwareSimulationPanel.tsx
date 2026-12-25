import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  FileText,
  FlaskConical,
  History,
  Loader2,
  LocateFixed,
  Pause,
  Play,
  RotateCcw,
  Save,
  Square,
  XCircle,
  Zap,
} from 'lucide-react';
import { RoadImpactMap, type RoadImpactMapEvent } from '../RoadImpactMap.tsx';
import {
  formatLocalizedDate,
  tImpactSeverity,
  tSimDecision,
  tSimPlayback,
  tSimRouteLabel,
  tSimScenarioLabel,
  tSimTestName,
  tSimTestString,
} from '../../i18n/helpers.ts';
import {
  DEFAULT_IMPACT_COSTS_INR,
  DEFAULT_IMPACT_THRESHOLDS,
  downsampleRoutePoints,
  type RoadImpactSeverity,
} from '../../lib/roadImpact.ts';
import {
  buildDefaultSimulationConfig,
  CUSTOM_LOCATION_ROUTE_ID,
  generateSyntheticMotionStream,
  runDetectionPipelineOnStream,
  runTrackerAlgorithmSuite,
  SCENARIO_PRESETS,
  SIMULATED_ROUTES,
  type CustomSimulationCenter,
  type SimulationConfig,
  type SimulationPipelineResult,
  type SimulationRoadCondition,
  type SimulationScenarioKey,
  type SimulationSelfTestResult,
  type SyntheticMotionStream,
} from '../../lib/roadImpactSimulation.ts';
import {
  convertImpactToComplaint,
  downloadRideReport,
  fetchRoadImpactRides,
  saveRoadImpactBatch,
  startRoadImpactRide,
  updateRoadImpactRide,
  type RoadImpactConfig,
  type RoadImpactRideItem,
} from '../../services/roadImpactApi.ts';

type PlaybackState = 'IDLE' | 'RUNNING' | 'PAUSED' | 'COMPLETED';

function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function severityPill(sev: RoadImpactSeverity): string {
  if (sev === 'SEVERE') return 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300';
  if (sev === 'MODERATE') return 'bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300';
  return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-950/60 dark:text-yellow-300';
}

function decisionBadge(decision: string): string {
  if (decision === 'ACCEPTED') return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300';
  if (decision === 'COOLDOWN_SUPPRESSED') return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';
  if (decision === 'STATIONARY_FILTERED') return 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300';
  return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
}

export function SoftwareSimulationPanel({
  config,
  isShellPreview,
  onSavedToHistory,
  onViewSimulationHistory,
}: {
  config: RoadImpactConfig | null;
  isShellPreview: boolean;
  onSavedToHistory: (ride: RoadImpactRideItem) => void;
  onViewSimulationHistory: (rideId?: number) => void;
}) {
  const { t, i18n } = useTranslation();

  const [simConfig, setSimConfig] = useState<SimulationConfig>(() =>
    buildDefaultSimulationConfig('MIXED_CONDITIONS', {
      minorThresholdMs2: config?.minorThresholdMs2 ?? DEFAULT_IMPACT_THRESHOLDS.minorThresholdMs2,
      moderateThresholdMs2: config?.moderateThresholdMs2 ?? DEFAULT_IMPACT_THRESHOLDS.moderateThresholdMs2,
      severeThresholdMs2: config?.severeThresholdMs2 ?? DEFAULT_IMPACT_THRESHOLDS.severeThresholdMs2,
      cooldownMs: config?.cooldownMs ?? DEFAULT_IMPACT_THRESHOLDS.cooldownMs,
      minorCostInr: config?.minorCostInr ?? DEFAULT_IMPACT_COSTS_INR.minorCostInr,
      moderateCostInr: config?.moderateCostInr ?? DEFAULT_IMPACT_COSTS_INR.moderateCostInr,
      severeCostInr: config?.severeCostInr ?? DEFAULT_IMPACT_COSTS_INR.severeCostInr,
      poorStretchCostInr: config?.poorRoadStretchCostInr ?? DEFAULT_IMPACT_COSTS_INR.poorRoadStretchCostInr,
      poorStretchMinImpacts: config?.poorStretchMinImpacts ?? DEFAULT_IMPACT_THRESHOLDS.poorStretchMinImpacts,
      poorStretchRadiusMeters: config?.poorStretchRadiusMeters ?? DEFAULT_IMPACT_THRESHOLDS.poorStretchRadiusMeters,
    })
  );

  // Sync live tracker thresholds/costs when backend config loads
  useEffect(() => {
    if (!config) return;
    setSimConfig((prev) => ({
      ...prev,
      minorThresholdMs2: config.minorThresholdMs2,
      moderateThresholdMs2: config.moderateThresholdMs2,
      severeThresholdMs2: config.severeThresholdMs2,
      cooldownMs: config.cooldownMs,
      minorCostInr: config.minorCostInr,
      moderateCostInr: config.moderateCostInr,
      severeCostInr: config.severeCostInr,
      poorStretchCostInr: config.poorRoadStretchCostInr,
      poorStretchMinImpacts: config.poorStretchMinImpacts,
      poorStretchRadiusMeters: config.poorStretchRadiusMeters,
    }));
  }, [config]);

  const [playback, setPlayback] = useState<PlaybackState>('IDLE');
  const [stream, setStream] = useState<SyntheticMotionStream | null>(null);
  const [pipelineResult, setPipelineResult] = useState<SimulationPipelineResult | null>(null);
  const [visibleSampleCount, setVisibleSampleCount] = useState(0);
  const [showResults, setShowResults] = useState(false);

  const [saving, setSaving] = useState(false);
  const [savedRide, setSavedRide] = useState<RoadImpactRideItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [selfTests, setSelfTests] = useState<SimulationSelfTestResult[] | null>(null);
  const [runningTests, setRunningTests] = useState(false);

  const [locLoading, setLocLoading] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const [currentLocation, setCurrentLocation] = useState<CustomSimulationCenter | null>(null);

  const timerRef = useRef<number | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const testSuiteRef = useRef<HTMLDivElement | null>(null);
  const autoRequestedGeoRef = useRef(false);
  const mountedRef = useRef(true);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopTimer();
    };
  }, [stopTimer]);

  const requestCurrentLocation = useCallback(
    (manual = true) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        setLocError(t('ui.roadImpactSim.geoNotSupported'));
        return;
      }

      setLocLoading(true);
      setLocError(null);

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!mountedRef.current) return;
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
            setLocLoading(false);
            setLocError(t('ui.roadImpactSim.geoError'));
            return;
          }
          const accuracyMeters =
            Number.isFinite(pos.coords.accuracy) && pos.coords.accuracy >= 0
              ? pos.coords.accuracy
              : null;
          const center: CustomSimulationCenter = { lat, lng, accuracyMeters };
          setCurrentLocation(center);
          setLocLoading(false);
          setLocError(null);
          if (manual) {
            stopTimer();
            setPlayback('IDLE');
            setStream(null);
            setPipelineResult(null);
            setVisibleSampleCount(0);
            setSavedRide(null);
            setShowResults(false);
          }
          setSimConfig((prev) => ({
            ...prev,
            routeId: CUSTOM_LOCATION_ROUTE_ID,
            customCenter: center,
          }));
        },
        (geoErr) => {
          if (!mountedRef.current) return;
          setLocLoading(false);
          if (geoErr.code === 1) {
            setLocError(t('ui.roadImpactSim.geoDenied'));
          } else if (geoErr.code === 2) {
            setLocError(t('ui.roadImpactSim.geoUnavailable'));
          } else if (geoErr.code === 3) {
            setLocError(t('ui.roadImpactSim.geoTimeout'));
          } else {
            setLocError(t('ui.roadImpactSim.geoError'));
          }
        },
        {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 60000,
        }
      );
    },
    [stopTimer, t]
  );

  // Ask for current location once when entering Software Simulation
  useEffect(() => {
    if (autoRequestedGeoRef.current) return;
    autoRequestedGeoRef.current = true;
    requestCurrentLocation(false);
  }, [requestCurrentLocation]);

  const applyScenario = (scenario: SimulationScenarioKey) => {
    stopTimer();
    setPlayback('IDLE');
    setStream(null);
    setPipelineResult(null);
    setVisibleSampleCount(0);
    setSavedRide(null);
    setShowResults(false);
    setError(null);
    setFeedback(null);
    setSimConfig((prev) =>
      buildDefaultSimulationConfig(scenario, {
        routeId: prev.routeId,
        customCenter: prev.customCenter,
        seed: prev.seed,
        includePoorStretchCharge: prev.includePoorStretchCharge,
        minorThresholdMs2: prev.minorThresholdMs2,
        moderateThresholdMs2: prev.moderateThresholdMs2,
        severeThresholdMs2: prev.severeThresholdMs2,
        cooldownMs: prev.cooldownMs,
        minorCostInr: prev.minorCostInr,
        moderateCostInr: prev.moderateCostInr,
        severeCostInr: prev.severeCostInr,
        poorStretchCostInr: prev.poorStretchCostInr,
        poorStretchMinImpacts: prev.poorStretchMinImpacts,
        poorStretchRadiusMeters: prev.poorStretchRadiusMeters,
      })
    );
  };

  const prepareRun = useCallback(() => {
    const nextStream = generateSyntheticMotionStream(simConfig);
    const nextResult = runDetectionPipelineOnStream(nextStream, simConfig);
    setStream(nextStream);
    setPipelineResult(nextResult);
    setSavedRide(null);
    setError(null);
    setFeedback(null);
    return { nextStream, nextResult };
  }, [simConfig]);

  const startPlaybackTimer = useCallback(
    (totalSamples: number) => {
      stopTimer();
      const stepMs = Math.max(120, Math.min(360, Math.floor(8000 / Math.max(1, totalSamples))));
      timerRef.current = window.setInterval(() => {
        setVisibleSampleCount((prev) => {
          const next = prev + 1;
          if (next >= totalSamples) {
            stopTimer();
            setPlayback('COMPLETED');
            setShowResults(true);
            return totalSamples;
          }
          return next;
        });
      }, stepMs);
    },
    [stopTimer]
  );

  const handleStartSimulation = () => {
    const { nextStream } = prepareRun();
    setVisibleSampleCount(1);
    setShowResults(false);
    setPlayback('RUNNING');
    startPlaybackTimer(nextStream.samples.length);
  };

  const handlePauseSimulation = () => {
    stopTimer();
    setPlayback('PAUSED');
  };

  const handleResumeSimulation = () => {
    if (!stream || visibleSampleCount >= stream.samples.length) return;
    setPlayback('RUNNING');
    startPlaybackTimer(stream.samples.length);
  };

  const handleStopSimulation = () => {
    stopTimer();
    if (!stream) return;
    setVisibleSampleCount(stream.samples.length);
    setPlayback('COMPLETED');
    setShowResults(true);
    setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  };

  const handleResetSimulation = () => {
    stopTimer();
    setPlayback('IDLE');
    setStream(null);
    setPipelineResult(null);
    setVisibleSampleCount(0);
    setSavedRide(null);
    setShowResults(false);
    setError(null);
    setFeedback(null);
  };

  const handleGenerateTestImpacts = () => {
    stopTimer();
    const { nextStream } = prepareRun();
    setVisibleSampleCount(nextStream.samples.length);
    setPlayback('COMPLETED');
    setShowResults(true);
    setFeedback(t('ui.roadImpactSim.generatedImmediateMsg'));
  };

  const handleViewResults = () => {
    if (!pipelineResult) return;
    setShowResults(true);
    setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  };

  const totalSamples = stream?.samples.length ?? 0;
  const progressRatio = totalSamples > 0 ? Math.min(1, visibleSampleCount / totalSamples) : 0;

  const visibleLog = useMemo(
    () => (pipelineResult ? pipelineResult.eventLog.slice(0, visibleSampleCount) : []),
    [pipelineResult, visibleSampleCount]
  );

  const visibleLatestSample = visibleLog.length > 0 ? visibleLog[visibleLog.length - 1] : null;

  const visibleRoutePoints = useMemo(() => {
    if (!stream) return [];
    if (playback === 'COMPLETED') return stream.routePoints;
    const endIdx = Math.max(1, Math.round(progressRatio * stream.routePoints.length));
    return stream.routePoints.slice(0, endIdx);
  }, [stream, playback, progressRatio]);

  const visibleImpacts = useMemo(() => {
    if (!pipelineResult) return [];
    const maxOffset = visibleLatestSample?.offsetMs ?? -1;
    if (playback === 'COMPLETED') return pipelineResult.detectedImpacts;
    return pipelineResult.detectedImpacts.filter((i) => i.offsetMs <= maxOffset);
  }, [pipelineResult, visibleLatestSample, playback]);

  const visibleCounts = useMemo(() => {
    const minor = visibleImpacts.filter((i) => i.severity === 'MINOR').length;
    const moderate = visibleImpacts.filter((i) => i.severity === 'MODERATE').length;
    const severe = visibleImpacts.filter((i) => i.severity === 'SEVERE').length;
    const suppressed = visibleLog.filter((e) => e.decision === 'COOLDOWN_SUPPRESSED').length;
    const stationary = visibleLog.filter((e) => e.decision === 'STATIONARY_FILTERED').length;
    const totalInr =
      minor * simConfig.minorCostInr +
      moderate * simConfig.moderateCostInr +
      severe * simConfig.severeCostInr +
      (playback === 'COMPLETED' && pipelineResult?.compensation.poorStretchIncluded
        ? simConfig.poorStretchCostInr
        : 0);
    return { minor, moderate, severe, total: minor + moderate + severe, suppressed, stationary, totalInr };
  }, [visibleImpacts, visibleLog, simConfig, playback, pipelineResult]);

  const mapEvents: RoadImpactMapEvent[] = useMemo(
    () =>
      visibleImpacts.map((imp, idx) => ({
        id: idx + 1,
        eventCode: imp.eventCode,
        recordedAt: imp.recordedAt,
        latitude: imp.latitude,
        longitude: imp.longitude,
        gpsAccuracyMeters: imp.gpsAccuracyMeters,
        locationApproximate: false,
        roadSegment: imp.roadSegment,
        deltaMs2: imp.deltaMs2,
        rawPeakMs2: imp.rawPeakMs2,
        severity: imp.severity,
        confirmationStatus: 'PENDING',
      })),
    [visibleImpacts]
  );

  const persistSimulation = async (): Promise<RoadImpactRideItem | null> => {
    if (!stream || !pipelineResult) return null;
    if (savedRide) return savedRide;
    if (isShellPreview) {
      setError(t('ui.roadImpactSim.signInToSave'));
      return null;
    }

    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const scenarioLabel =
        simConfig.scenario === 'CUSTOM'
          ? 'Custom Simulation'
          : SCENARIO_PRESETS[simConfig.scenario].label;
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `sim-${crypto.randomUUID()}`
          : `sim-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      const created = await startRoadImpactRide({
        idempotencyKey,
        isTestMode: true,
        isSimulationMode: true,
        simulationScenario: scenarioLabel,
        title: `[SIMULATED] ${scenarioLabel} — ${stream.route.label}`,
        routeConsent: true,
        baselineMagnitudeMs2: pipelineResult.calibration.baselineMeanMs2,
        baselineNoiseStdMs2: pipelineResult.calibration.noiseStdMs2,
        calibrationSamples: pipelineResult.calibration.sampleCount,
        minorThresholdMs2: pipelineResult.calibration.minorThresholdMs2,
        moderateThresholdMs2: pipelineResult.calibration.moderateThresholdMs2,
        severeThresholdMs2: pipelineResult.calibration.severeThresholdMs2,
        cooldownMs: simConfig.cooldownMs,
        deviceInfo: 'SOFTWARE_SIMULATION (no real bike or live sensors)',
      });

      if (pipelineResult.detectedImpacts.length > 0) {
        await saveRoadImpactBatch(
          created.ride.id,
          pipelineResult.detectedImpacts.map((imp) => ({
            eventCode: imp.eventCode,
            recordedAt: imp.recordedAt,
            latitude: imp.latitude,
            longitude: imp.longitude,
            gpsAccuracyMeters: imp.gpsAccuracyMeters,
            speedMps: imp.speedMps,
            roadSegment: imp.roadSegment,
            rawPeakMs2: imp.rawPeakMs2,
            deltaMs2: imp.deltaMs2,
            notes: 'SIMULATED synthetic impact event (development testing only).',
          }))
        );
      }

      const finalized = await updateRoadImpactRide(created.ride.id, {
        status: 'COMPLETED',
        durationSeconds: Math.round(simConfig.durationSeconds),
        distanceMeters: pipelineResult.distanceMeters,
        includePoorStretchCost: simConfig.includePoorStretchCharge,
        gpsRoute: downsampleRoutePoints(stream.routePoints, 600),
        notes: `SOFTWARE SIMULATION | Scenario: ${scenarioLabel} | Route: ${stream.route.label} | Seed: ${simConfig.seed} | Generated: ${stream.samples.length} samples | Suppressed cooldown: ${pipelineResult.suppressedCooldownCount} | Stationary filtered: ${pipelineResult.filteredStationaryCount}`,
      });

      setSavedRide(finalized.ride);
      onSavedToHistory(finalized.ride);
      setFeedback(t('ui.roadImpactSim.savedSuccessMsg', { code: finalized.ride.rideCode }));
      return finalized.ride;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.roadImpactSim.saveFailedMsg'));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async (format: 'csv' | 'pdf') => {
    setError(null);
    let target = savedRide;
    if (!target) {
      target = await persistSimulation();
    }
    if (!target) return;
    try {
      await downloadRideReport(target.id, target.rideCode, format);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    }
  };

  const handleRunAllTrackerTests = async () => {
    setRunningTests(true);
    setError(null);
    const results: SimulationSelfTestResult[] = [...runTrackerAlgorithmSuite()];

    let createdRide: RoadImpactRideItem | null = null;
    let firstSavedImpactId: number | null = null;

    // 8. Simulation session saves correctly to PostgreSQL
    if (isShellPreview) {
      results.push({
        id: 'db-save-simulation',
        name: t('ui.roadImpactSim.testNames.db-save-simulation'),
        expected: t('ui.roadImpactSim.testDbExpected'),
        actual: t('ui.roadImpactSim.testDbSignIn'),
        passed: false,
        detail: t('ui.roadImpactSim.testDbSignIn'),
      });
      results.push({
        id: 'ride-history-visibility',
        name: t('ui.roadImpactSim.testNames.ride-history-visibility'),
        expected: t('ui.roadImpactSim.testHistoryExpected'),
        actual: t('ui.roadImpactSim.testHistorySkipped'),
        passed: false,
        detail: t('ui.roadImpactSim.testHistorySkipped'),
      });
      results.push({
        id: 'simulation-isolation',
        name: t('ui.roadImpactSim.testNames.simulation-isolation'),
        expected: t('ui.roadImpactSim.testIsolationExpected'),
        actual: t('ui.roadImpactSim.testHistorySkipped'),
        passed: false,
        detail: t('ui.roadImpactSim.testHistorySkipped'),
      });
      setSelfTests(results);
      setRunningTests(false);
      setTimeout(() => testSuiteRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      return;
    }

    try {
      const probeCfg = buildDefaultSimulationConfig('CUSTOM', {
        durationSeconds: 30,
        minorCount: 1,
        moderateCount: 1,
        severeCount: 0,
        includeCooldownDuplicates: false,
        includeStationarySegment: false,
        seed: 9091,
        minorThresholdMs2: simConfig.minorThresholdMs2,
        moderateThresholdMs2: simConfig.moderateThresholdMs2,
        severeThresholdMs2: simConfig.severeThresholdMs2,
        cooldownMs: simConfig.cooldownMs,
        minorCostInr: simConfig.minorCostInr,
        moderateCostInr: simConfig.moderateCostInr,
        severeCostInr: simConfig.severeCostInr,
        poorStretchCostInr: simConfig.poorStretchCostInr,
      });
      const probeStream = generateSyntheticMotionStream(probeCfg);
      const probeResult = runDetectionPipelineOnStream(probeStream, probeCfg);

      const started = await startRoadImpactRide({
        idempotencyKey: `sim-autotest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        isTestMode: true,
        isSimulationMode: true,
        simulationScenario: 'Automated Tracker Test Suite',
        title: '[SIMULATION] Automated Tracker Test Run',
        routeConsent: true,
        baselineMagnitudeMs2: probeResult.calibration.baselineMeanMs2,
        baselineNoiseStdMs2: probeResult.calibration.noiseStdMs2,
        calibrationSamples: probeResult.calibration.sampleCount,
        minorThresholdMs2: probeResult.calibration.minorThresholdMs2,
        moderateThresholdMs2: probeResult.calibration.moderateThresholdMs2,
        severeThresholdMs2: probeResult.calibration.severeThresholdMs2,
        cooldownMs: probeCfg.cooldownMs,
        deviceInfo: 'SOFTWARE_SIMULATION_AUTOMATED_TEST',
      });

      const batch = await saveRoadImpactBatch(
        started.ride.id,
        probeResult.detectedImpacts.map((imp) => ({
          eventCode: imp.eventCode,
          recordedAt: imp.recordedAt,
          latitude: imp.latitude,
          longitude: imp.longitude,
          gpsAccuracyMeters: imp.gpsAccuracyMeters,
          speedMps: imp.speedMps,
          roadSegment: imp.roadSegment,
          rawPeakMs2: imp.rawPeakMs2,
          deltaMs2: imp.deltaMs2,
          notes: 'SIMULATED automated verification impact',
        }))
      );
      firstSavedImpactId = batch.impacts[0]?.id ?? null;

      const finalized = await updateRoadImpactRide(started.ride.id, {
        status: 'COMPLETED',
        durationSeconds: probeCfg.durationSeconds,
        distanceMeters: probeResult.distanceMeters,
        includePoorStretchCost: false,
        gpsRoute: downsampleRoutePoints(probeStream.routePoints, 120),
        notes: 'Automated verification run saved by Run All Tracker Tests.',
      });
      createdRide = finalized.ride;
      onSavedToHistory(finalized.ride);

      const ok =
        Boolean(createdRide.id) &&
        batch.savedCount === probeResult.detectedImpacts.length &&
        createdRide.status === 'COMPLETED';
      results.push({
        id: 'db-save-simulation',
        name: t('ui.roadImpactSim.testNames.db-save-simulation'),
        expected: t('ui.roadImpactSim.testDbSavedExpected', { count: probeResult.detectedImpacts.length }),
        actual: t('ui.roadImpactSim.testDbSavedActual', { code: createdRide.rideCode, status: createdRide.status, count: batch.savedCount }),
        passed: ok,
        detail: t('ui.roadImpactSim.testDbSavedActual', { code: createdRide.rideCode, status: createdRide.status, count: batch.savedCount }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({
        id: 'db-save-simulation',
        name: t('ui.roadImpactSim.testNames.db-save-simulation'),
        expected: t('ui.roadImpactSim.testDbExpected'),
        actual: msg,
        passed: false,
        detail: msg,
      });
    }

    // 9. Saved session appears in Ride History
    if (!createdRide) {
      results.push({
        id: 'ride-history-visibility',
        name: t('ui.roadImpactSim.testNames.ride-history-visibility'),
        expected: t('ui.roadImpactSim.testHistoryExpected'),
        actual: t('ui.roadImpactSim.testHistorySkippedTest8'),
        passed: false,
        detail: t('ui.roadImpactSim.testHistorySkippedTest8'),
      });
    } else {
      try {
        const simList = await fetchRoadImpactRides('simulation');
        const found = simList.rides.some((r) => r.id === createdRide!.id);
        results.push({
          id: 'ride-history-visibility',
          name: t('ui.roadImpactSim.testNames.ride-history-visibility'),
          expected: t('ui.roadImpactSim.testHistoryFoundExpected', { code: createdRide.rideCode }),
          actual: found
            ? t('ui.roadImpactSim.testHistoryFoundActual', { code: createdRide.rideCode, count: simList.rides.length })
            : t('ui.roadImpactSim.testHistoryMissingActual', { code: createdRide.rideCode, count: simList.rides.length }),
          passed: found,
          detail: found
            ? t('ui.roadImpactSim.testHistoryFoundActual', { code: createdRide.rideCode, count: simList.rides.length })
            : t('ui.roadImpactSim.testHistoryMissingActual', { code: createdRide.rideCode, count: simList.rides.length }),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({
          id: 'ride-history-visibility',
          name: t('ui.roadImpactSim.testNames.ride-history-visibility'),
          expected: t('ui.roadImpactSim.testHistoryFoundExpected', { code: createdRide.rideCode }),
          actual: msg,
          passed: false,
          detail: msg,
        });
      }
    }

    // 10. Simulation records are not mistaken for real rides
    if (!createdRide) {
      results.push({
        id: 'simulation-isolation',
        name: t('ui.roadImpactSim.testNames.simulation-isolation'),
        expected: t('ui.roadImpactSim.testIsolationExpected'),
        actual: t('ui.roadImpactSim.testHistorySkippedTest8'),
        passed: false,
        detail: t('ui.roadImpactSim.testHistorySkippedTest8'),
      });
    } else {
      try {
        const liveList = await fetchRoadImpactRides('live');
        const leakedIntoLive = liveList.rides.some((r) => r.id === createdRide!.id);
        let complaintBlocked = false;
        let complaintResultText = t('ui.roadImpactSim.testNoImpactProbe');
        if (firstSavedImpactId !== null) {
          try {
            await convertImpactToComplaint(firstSavedImpactId);
            complaintBlocked = false;
            complaintResultText = t('ui.roadImpactSim.testUnexpectedlyAllowed');
          } catch (convErr) {
            const code = (convErr as { code?: string; status?: number }).code ?? '';
            const status = (convErr as { status?: number }).status;
            complaintBlocked = status === 400 || code === 'SIMULATION_MODE_NO_COMPLAINT' || code === 'TEST_MODE_NO_COMPLAINT';
            complaintResultText = complaintBlocked
              ? t('ui.roadImpactSim.testBlocked', { reason: code || status })
              : t('ui.roadImpactSim.testUnexpectedError', { reason: code || status });
          }
        }
        const ok =
          createdRide.isSimulationMode === true &&
          createdRide.isTestMode === true &&
          !leakedIntoLive &&
          complaintBlocked;
        const isoActual = t('ui.roadImpactSim.testIsolationActual', {
          flag: String(createdRide.isSimulationMode),
          inLive: String(leakedIntoLive),
          complaint: complaintResultText,
        });
        results.push({
          id: 'simulation-isolation',
          name: t('ui.roadImpactSim.testNames.simulation-isolation'),
          expected: t('ui.roadImpactSim.testIsolationExpected'),
          actual: isoActual,
          passed: ok,
          detail: isoActual,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({
          id: 'simulation-isolation',
          name: t('ui.roadImpactSim.testNames.simulation-isolation'),
          expected: t('ui.roadImpactSim.testIsolationExpected'),
          actual: msg,
          passed: false,
          detail: msg,
        });
      }
    }

    setSelfTests(results);
    setRunningTests(false);
    setTimeout(() => testSuiteRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };

  const totalConfiguredImpacts = simConfig.minorCount + simConfig.moderateCount + simConfig.severeCount;
  const isUsingCurrentLocation =
    simConfig.routeId === CUSTOM_LOCATION_ROUTE_ID && Boolean(simConfig.customCenter);
  const simScenarioLabel = tSimScenarioLabel(t, simConfig.scenario);

  return (
    <div className="space-y-6">
      {/* Prominent Software Simulation Banner */}
      <div className="p-4 rounded-xl bg-violet-50 dark:bg-violet-950/40 border-2 border-violet-400 dark:border-violet-700 text-xs text-violet-950 dark:text-violet-100 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 font-bold text-sm">
          <Cpu className="w-4 h-4 shrink-0 text-violet-700 dark:text-violet-300" />
          <span>{t('ui.roadImpactSim.bannerHeadline')}</span>
        </div>
        <p className="leading-relaxed text-violet-900 dark:text-violet-200">
          {t('ui.roadImpactSim.bannerBody')}
        </p>
      </div>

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

      {/* Scenario & Configuration Panel */}
      <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-semibold flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              {t('ui.roadImpactSim.configTitle')}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t('ui.roadImpactSim.configSubtitle')}
            </p>
          </div>
          <span className="inline-flex items-center px-2 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-violet-100 text-violet-900 border border-violet-300 dark:bg-violet-950/60 dark:text-violet-200 dark:border-violet-700 w-fit">
            {t('ui.roadImpactSim.simulatedBadge')}
          </span>
        </div>

        {/* Scenario Selector Chips */}
        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            {t('ui.roadImpactSim.scenarioLabel')}
          </p>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['SMOOTH_ROAD', t('ui.roadImpactSim.scenarioSmooth')],
                ['SLIGHTLY_UNEVEN', t('ui.roadImpactSim.scenarioUneven')],
                ['MODERATE_POTHOLES', t('ui.roadImpactSim.scenarioModerate')],
                ['SEVERE_POTHOLES', t('ui.roadImpactSim.scenarioSevere')],
                ['MIXED_CONDITIONS', t('ui.roadImpactSim.scenarioMixed')],
                ['CUSTOM', t('ui.roadImpactSim.scenarioCustom')],
              ] as Array<[SimulationScenarioKey, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => applyScenario(key)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                  simConfig.scenario === key
                    ? 'bg-violet-700 text-white border-violet-700'
                    : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Simulation Input Grid */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.simDurationSec')}</span>
            <input
              type="number"
              min={15}
              max={600}
              value={simConfig.durationSeconds}
              onChange={(e) =>
                setSimConfig((p) => ({
                  ...p,
                  scenario: 'CUSTOM',
                  durationSeconds: Math.max(15, Math.min(600, Number(e.target.value) || 15)),
                }))
              }
              className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.simSpeedKmh')}</span>
            <input
              type="number"
              min={5}
              max={90}
              value={simConfig.speedKmh}
              onChange={(e) =>
                setSimConfig((p) => ({
                  ...p,
                  scenario: 'CUSTOM',
                  speedKmh: Math.max(5, Math.min(90, Number(e.target.value) || 20)),
                }))
              }
              className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.roadConditionLabel')}</span>
            <select
              value={simConfig.roadCondition}
              onChange={(e) =>
                setSimConfig((p) => ({
                  ...p,
                  scenario: 'CUSTOM',
                  roadCondition: e.target.value as SimulationRoadCondition,
                }))
              }
              className="w-full px-3 py-2 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            >
              <option value="GOOD">{t('ui.roadImpactSim.condGood')}</option>
              <option value="FAIR">{t('ui.roadImpactSim.condFair')}</option>
              <option value="POOR">{t('ui.roadImpactSim.condPoor')}</option>
              <option value="VERY_POOR">{t('ui.roadImpactSim.condVeryPoor')}</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.seedLabel')}</span>
            <input
              type="number"
              value={simConfig.seed}
              onChange={(e) => setSimConfig((p) => ({ ...p, seed: Number(e.target.value) || 1 }))}
              className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.minorCountInput')}</span>
            <input
              type="number"
              min={0}
              max={30}
              value={simConfig.minorCount}
              onChange={(e) =>
                setSimConfig((p) => ({
                  ...p,
                  scenario: 'CUSTOM',
                  minorCount: Math.max(0, Math.min(30, Number(e.target.value) || 0)),
                }))
              }
              className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.moderateCountInput')}</span>
            <input
              type="number"
              min={0}
              max={30}
              value={simConfig.moderateCount}
              onChange={(e) =>
                setSimConfig((p) => ({
                  ...p,
                  scenario: 'CUSTOM',
                  moderateCount: Math.max(0, Math.min(30, Number(e.target.value) || 0)),
                }))
              }
              className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.severeCountInput')}</span>
            <input
              type="number"
              min={0}
              max={30}
              value={simConfig.severeCount}
              onChange={(e) =>
                setSimConfig((p) => ({
                  ...p,
                  scenario: 'CUSTOM',
                  severeCount: Math.max(0, Math.min(30, Number(e.target.value) || 0)),
                }))
              }
              className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </label>
          <div className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.totalConfiguredImpacts')}</span>
            <div className="px-3 py-2 font-mono font-bold rounded-lg bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800 text-violet-900 dark:text-violet-200">
              {totalConfiguredImpacts} ({t('ui.roadImpactSim.simulatedBadge')})
            </div>
          </div>
        </div>

        {/* Current Location Prompt & Status */}
        <div className="p-3.5 rounded-lg bg-violet-50/60 dark:bg-violet-950/25 border border-violet-200 dark:border-violet-800/80 space-y-2 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <LocateFixed className="w-4 h-4 text-violet-700 dark:text-violet-300 shrink-0 mt-0.5" />
              <div className="min-w-0">
                {locLoading ? (
                  <p className="font-semibold text-violet-900 dark:text-violet-200">
                    {t('ui.roadImpactSim.detectingLocation')}
                  </p>
                ) : isUsingCurrentLocation && simConfig.customCenter ? (
                  <div className="space-y-0.5">
                    <p className="font-semibold text-emerald-800 dark:text-emerald-300 font-mono">
                      {t('ui.roadImpactSim.currentLocationActive', {
                        lat: simConfig.customCenter.lat.toFixed(6),
                        lng: simConfig.customCenter.lng.toFixed(6),
                      })}
                      {simConfig.customCenter.accuracyMeters != null && (
                        <span className="ml-2 text-slate-600 dark:text-slate-400">
                          {t('ui.roadImpactSim.currentLocationAccuracy', {
                            acc: Math.round(simConfig.customCenter.accuracyMeters),
                          })}
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300">
                      {t('ui.roadImpactSim.currentLocationNote')}
                    </p>
                  </div>
                ) : (
                  <p className="text-slate-700 dark:text-slate-300">
                    {t('ui.roadImpactSim.geoPromptHint')}
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={locLoading}
                onClick={() => requestCurrentLocation(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-violet-700 hover:bg-violet-800 text-white disabled:opacity-60"
              >
                {locLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LocateFixed className="w-3.5 h-3.5" />
                )}
                {locLoading
                  ? t('ui.roadImpactSim.detectingLocation')
                  : isUsingCurrentLocation
                  ? t('ui.roadImpactSim.refreshLocation')
                  : t('ui.roadImpactSim.useCurrentLocation')}
              </button>
              {isUsingCurrentLocation && (
                <button
                  type="button"
                  onClick={() =>
                    setSimConfig((p) => ({
                      ...p,
                      routeId: SIMULATED_ROUTES[0]!.id,
                      customCenter: null,
                    }))
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800"
                >
                  {t('ui.roadImpactSim.switchToPreset')}
                </button>
              )}
            </div>
          </div>
          {locError && (
            <p className="text-[11px] text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{locError}</span>
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-slate-500">{t('ui.roadImpactSim.simRouteLabel')}</span>
            <select
              value={simConfig.routeId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSimConfig((p) => ({
                  ...p,
                  routeId: nextId,
                  customCenter: nextId === CUSTOM_LOCATION_ROUTE_ID ? currentLocation : p.customCenter,
                }));
              }}
              className="w-full px-3 py-2 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            >
              {currentLocation && (
                <option value={CUSTOM_LOCATION_ROUTE_ID}>
                  {t('ui.roadImpactSim.currentLocationOption')}
                </option>
              )}
              {SIMULATED_ROUTES.map((r) => (
                <option key={r.id} value={r.id}>
                  {tSimRouteLabel(t, r.id, r.label)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-slate-500">
              {t('ui.roadImpactSim.intensityLabel', { value: simConfig.intensity.toFixed(2) })}
            </span>
            <input
              type="range"
              min={0.8}
              max={1.4}
              step={0.05}
              value={simConfig.intensity}
              onChange={(e) => setSimConfig((p) => ({ ...p, intensity: Number(e.target.value) }))}
              className="w-full mt-2 accent-violet-600"
            />
          </label>
        </div>

        {/* Active Detection Thresholds Readout */}
        <div className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 text-xs flex flex-wrap items-center gap-x-5 gap-y-1 font-mono">
          <span className="font-sans font-semibold text-slate-600 dark:text-slate-300">
            {t('ui.roadImpactSim.activeThresholdsTitle')}:
          </span>
          <span>{t('ui.roadImpactSim.thresholdMinor', { val: simConfig.minorThresholdMs2 })}</span>
          <span>{t('ui.roadImpactSim.thresholdModerate', { val: simConfig.moderateThresholdMs2 })}</span>
          <span>{t('ui.roadImpactSim.thresholdSevere', { val: simConfig.severeThresholdMs2 })}</span>
          <span>{t('ui.roadImpactSim.cooldownReadout', { ms: simConfig.cooldownMs })}</span>
        </div>

        <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={simConfig.includeCooldownDuplicates}
              onChange={(e) => setSimConfig((p) => ({ ...p, includeCooldownDuplicates: e.target.checked }))}
            />
            <span>{t('ui.roadImpactSim.includeCooldownDups')}</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={simConfig.includeStationarySegment}
              onChange={(e) => setSimConfig((p) => ({ ...p, includeStationarySegment: e.target.checked }))}
            />
            <span>{t('ui.roadImpactSim.includeStationaryBump')}</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={simConfig.includePoorStretchCharge}
              onChange={(e) => setSimConfig((p) => ({ ...p, includePoorStretchCharge: e.target.checked }))}
            />
            <span>{t('ui.roadImpactSim.includePoorStretch', { cost: simConfig.poorStretchCostInr })}</span>
          </label>
        </div>

        {/* All 7 Requested Simulation Controls */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={playback === 'RUNNING'}
            onClick={handleStartSimulation}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-700 hover:bg-violet-800 text-white disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            {t('ui.roadImpactSim.startSimulation')}
          </button>
          <button
            type="button"
            disabled={playback !== 'RUNNING'}
            onClick={handlePauseSimulation}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-amber-400 text-amber-800 dark:text-amber-300 disabled:opacity-40"
          >
            <Pause className="w-3.5 h-3.5" />
            {t('ui.roadImpactSim.pauseSimulation')}
          </button>
          <button
            type="button"
            disabled={playback !== 'PAUSED'}
            onClick={handleResumeSimulation}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white disabled:opacity-40"
          >
            <Play className="w-3.5 h-3.5" />
            {t('ui.roadImpactSim.resumeSimulation')}
          </button>
          <button
            type="button"
            disabled={playback !== 'RUNNING' && playback !== 'PAUSED'}
            onClick={handleStopSimulation}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white disabled:opacity-40"
          >
            <Square className="w-3.5 h-3.5" />
            {t('ui.roadImpactSim.stopSimulation')}
          </button>
          <button
            type="button"
            onClick={handleResetSimulation}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t('ui.roadImpactSim.resetSimulation')}
          </button>
          <button
            type="button"
            onClick={handleGenerateTestImpacts}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-violet-500 text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/30"
          >
            <Zap className="w-3.5 h-3.5" />
            {t('ui.roadImpactSim.generateTestImpacts')}
          </button>
          <button
            type="button"
            disabled={!pipelineResult}
            onClick={handleViewResults}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-[#0F6A52] text-[#0F6A52] dark:text-emerald-400 disabled:opacity-40"
          >
            <BarChart3 className="w-3.5 h-3.5" />
            {t('ui.roadImpactSim.viewResults')}
          </button>
          <button
            type="button"
            disabled={runningTests}
            onClick={() => void handleRunAllTrackerTests()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white disabled:opacity-50"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            {runningTests ? t('ui.roadImpactSim.runningTestsBtn') : t('ui.roadImpactSim.runAllTestsBtn')}
          </button>
        </div>
      </div>

      {/* Live Playback Telemetry, Compensation & Simulated Map */}
      {stream && pipelineResult && (
        <div className="bg-white dark:bg-[#111A22] border-2 border-violet-400 dark:border-violet-700 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-violet-100 text-violet-900 dark:bg-violet-950/60 dark:text-violet-200">
                  {t('ui.roadImpactSim.simulatedBadge')} · {tSimPlayback(t, playback)}
                </span>
                <span className="font-mono text-xs text-slate-500">
                  {t('ui.roadImpactSim.samplesCount', { current: visibleSampleCount, total: stream.samples.length })}
                </span>
              </div>
              <h3 className="font-display text-lg font-bold mt-1">{simScenarioLabel} — {tSimRouteLabel(t, stream.route.id, stream.route.label)}</h3>
            </div>
            <div className="text-right text-xs font-mono text-violet-800 dark:text-violet-300 font-semibold">
              {stream.route.id === CUSTOM_LOCATION_ROUTE_ID
                ? t('ui.roadImpactSim.currentLocationMapNote')
                : t('ui.roadImpactSim.notRealGpsLabel')}
            </div>
          </div>

          {/* Progress bar */}
          <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-violet-600 transition-all duration-150"
              style={{ width: `${Math.round(progressRatio * 100)}%` }}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
            {[
              { label: t('ui.roadImpactSim.metricDuration'), value: formatDuration(Math.round(progressRatio * simConfig.durationSeconds)) },
              { label: t('ui.roadImpactSim.metricSpeed'), value: `${visibleLatestSample ? visibleLatestSample.speedKmh.toFixed(1) : simConfig.speedKmh.toFixed(1)} km/h` },
              { label: t('ui.roadImpactSim.metricDistance'), value: `${((pipelineResult.distanceMeters * progressRatio) / 1000).toFixed(2)} km` },
              { label: t('ui.roadImpactSim.metricDelta'), value: visibleLatestSample ? `${visibleLatestSample.deltaMs2.toFixed(2)} m/s²` : '—' },
              { label: t('ui.roadImpactSim.metricDetected'), value: visibleCounts.total },
              { label: t('ui.roadImpactSim.metricEstTotal'), value: `₹${visibleCounts.totalInr.toFixed(0)}` },
              { label: t('ui.roadImpactUi.minor'), value: visibleCounts.minor },
              { label: t('ui.roadImpactUi.moderate'), value: visibleCounts.moderate },
              { label: t('ui.roadImpactUi.severe'), value: visibleCounts.severe },
              { label: t('ui.roadImpactSim.metricSuppressed'), value: visibleCounts.suppressed },
              { label: t('ui.roadImpactSim.metricStationary'), value: visibleCounts.stationary },
              { label: t('ui.roadImpactSim.metricBaseline'), value: `${pipelineResult.calibration.baselineMeanMs2.toFixed(2)} m/s²` },
            ].map((m) => (
              <div key={m.label} className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                <p className="text-[11px] text-slate-500">{m.label}</p>
                <p className="font-mono text-base font-semibold tabular-nums mt-0.5">{m.value}</p>
              </div>
            ))}
          </div>

          <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200 font-semibold">
            {t('ui.roadImpactSim.compensationDisclaimer')}
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-violet-800 dark:text-violet-300">
                {t('ui.roadImpactSim.simulatedMapHeader')}
              </span>
              {visibleLatestSample && (
                <span className="font-mono text-slate-500">
                  {t('ui.roadImpactSim.simulatedGpsPrefix')}: {visibleLatestSample.latitude.toFixed(6)}, {visibleLatestSample.longitude.toFixed(6)}
                </span>
              )}
            </div>
            <RoadImpactMap
              heightClass="h-72"
              route={visibleRoutePoints}
              currentPosition={
                visibleLatestSample
                  ? {
                      lat: visibleLatestSample.latitude,
                      lng: visibleLatestSample.longitude,
                      acc: visibleLatestSample.gpsAccuracyMeters,
                    }
                  : null
              }
              impacts={mapEvents}
            />
          </div>

          {/* Simulation Event Log showing REAL detection algorithm decisions */}
          <div className="space-y-2">
            <h4 className="font-display text-sm font-semibold flex items-center gap-2">
              <Activity className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              {t('ui.roadImpactSim.eventLogTitle', { count: visibleLog.length })}
            </h4>
            <div className="max-h-64 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-slate-500 border-b border-slate-200 dark:border-slate-800 sticky top-0">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colTime')}</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colGps')}</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colSignal')}</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colSpeed')}</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colDecision')}</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colSeverity')}</th>
                    <th className="px-3 py-2 text-right">{t('ui.roadImpactSim.colEst')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono">
                  {[...visibleLog].reverse().map((row) => {
                    const rowTs = new Date(Date.parse(stream.startedAtIso) + row.offsetMs).toISOString();
                    return (
                      <tr key={row.seq}>
                        <td className="px-3 py-2 text-slate-500">{row.seq}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {(row.offsetMs / 1000).toFixed(1)}s
                          <span className="block text-[10px] text-slate-400">
                            {formatLocalizedDate(rowTs, i18n.language, { timeStyle: 'medium' })}
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-[11px] text-slate-600 dark:text-slate-300">
                          {row.latitude.toFixed(5)}, {row.longitude.toFixed(5)}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">Δ{row.deltaMs2.toFixed(2)} m/s²</td>
                        <td className="px-3 py-2 whitespace-nowrap">{row.speedKmh.toFixed(1)} km/h</td>
                        <td className="px-3 py-2">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${decisionBadge(row.decision)}`}>
                            {tSimDecision(t, row.decision)}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          {row.detectedSeverity ? (
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${severityPill(row.detectedSeverity)}`}>
                              {tImpactSeverity(t, row.detectedSeverity)}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {row.estimatedCostInr > 0 ? `₹${row.estimatedCostInr.toFixed(0)}` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Simulation Results Dashboard */}
      {showResults && stream && pipelineResult && (
        <div
          ref={resultsRef}
          className="bg-white dark:bg-[#111A22] border-2 border-emerald-500/70 rounded-xl p-6 space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 text-[10px] font-mono font-bold uppercase rounded bg-violet-100 text-violet-900 dark:bg-violet-950/60 dark:text-violet-200">
                  {t('ui.roadImpactSim.simulatedBadge')}
                </span>
                <span className="inline-flex items-center gap-1 text-xs font-semibold">
                  <Database className="w-3.5 h-3.5 text-slate-500" />
                  {savedRide
                    ? t('ui.roadImpactSim.dbSavedStatus', { code: savedRide.rideCode })
                    : t('ui.roadImpactSim.dbNotSavedYet')}
                </span>
              </div>
              <h2 className="font-display text-xl font-bold mt-1">{t('ui.roadImpactSim.resultsTitle')}</h2>
              <p className="text-xs font-semibold text-amber-800 dark:text-amber-300 mt-0.5">
                {t('ui.roadImpactSim.compensationDisclaimer')}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={saving || Boolean(savedRide) || isShellPreview}
                onClick={() => void persistSimulation()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {savedRide ? t('ui.roadImpactSim.savedBtn') : saving ? t('common.saving') : t('ui.roadImpactSim.saveSimulation')}
              </button>
              <button
                type="button"
                onClick={() => onViewSimulationHistory(savedRide?.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-violet-500 text-violet-700 dark:text-violet-300"
              >
                <History className="w-3.5 h-3.5" />
                {t('ui.roadImpactSim.viewSimHistory')}
              </button>
              <button
                type="button"
                disabled={saving || isShellPreview}
                onClick={() => void handleExport('csv')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                {t('ui.roadImpactSim.exportCsv')}
              </button>
              <button
                type="button"
                disabled={saving || isShellPreview}
                onClick={() => void handleExport('pdf')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-50"
              >
                <FileText className="w-3.5 h-3.5" />
                {t('ui.roadImpactSim.exportPdf')}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
              <p className="text-slate-500">{t('ui.roadImpactSim.scenarioLabel')}</p>
              <p className="font-semibold mt-0.5">{simScenarioLabel}</p>
            </div>
            <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
              <p className="text-slate-500">{t('ui.roadImpactSim.simRouteLabel')}</p>
              <p className="font-semibold mt-0.5">{tSimRouteLabel(t, stream.route.id, stream.route.label)}</p>
            </div>
            <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
              <p className="text-slate-500">{t('ui.roadImpactSim.generatedEventsCount')}</p>
              <p className="font-mono font-semibold text-base mt-0.5">{stream.samples.length}</p>
            </div>
            <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
              <p className="text-slate-500">{t('ui.roadImpactSim.detectionSuccessLabel')}</p>
              <p className="font-mono font-semibold text-base mt-0.5">
                {pipelineResult.detectedImpacts.length}/{totalConfiguredImpacts}
              </p>
            </div>
          </div>

          {/* Compensation Breakdown */}
          <div className="p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-300 dark:border-amber-800 space-y-2 text-xs">
            <h3 className="font-semibold text-amber-950 dark:text-amber-200">
              {t('ui.roadImpactSim.compensationBreakdownTitle')}
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 font-mono">
              <div>
                <span className="font-sans text-slate-600 dark:text-slate-400 block">
                  {t('ui.roadImpactSim.costBreakdownMinor', { count: pipelineResult.compensation.minorCount, rate: simConfig.minorCostInr })}
                </span>
                <span className="font-semibold">₹{pipelineResult.compensation.minorTotalInr.toFixed(0)}</span>
              </div>
              <div>
                <span className="font-sans text-slate-600 dark:text-slate-400 block">
                  {t('ui.roadImpactSim.costBreakdownModerate', { count: pipelineResult.compensation.moderateCount, rate: simConfig.moderateCostInr })}
                </span>
                <span className="font-semibold">₹{pipelineResult.compensation.moderateTotalInr.toFixed(0)}</span>
              </div>
              <div>
                <span className="font-sans text-slate-600 dark:text-slate-400 block">
                  {t('ui.roadImpactSim.costBreakdownSevere', { count: pipelineResult.compensation.severeCount, rate: simConfig.severeCostInr })}
                </span>
                <span className="font-semibold">₹{pipelineResult.compensation.severeTotalInr.toFixed(0)}</span>
              </div>
              <div>
                <span className="font-sans text-slate-600 dark:text-slate-400 block">
                  {t('ui.roadImpactSim.surchargeLabel')}
                </span>
                <span className="font-semibold">
                  ₹{pipelineResult.compensation.poorStretchSurchargeInr.toFixed(0)}
                </span>
              </div>
              <div>
                <span className="font-sans text-slate-600 dark:text-slate-400 block">
                  {t('ui.roadImpactSim.metricEstTotal')}
                </span>
                <span className="font-bold text-base text-amber-900 dark:text-amber-200">
                  ₹{pipelineResult.compensation.totalEstimatedInr.toFixed(0)}
                </span>
              </div>
            </div>
          </div>

          {/* Detected Impact Timeline */}
          <div className="space-y-2">
            <h3 className="font-display text-sm font-semibold">
              {t('ui.roadImpactSim.timelineHeading', { count: pipelineResult.detectedImpacts.length })}
            </h3>
            {pipelineResult.detectedImpacts.length === 0 ? (
              <p className="text-xs text-slate-500">{t('ui.roadImpactSim.noImpactsDetectedMsg')}</p>
            ) : (
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                {pipelineResult.detectedImpacts.map((imp) => (
                  <div key={imp.eventCode} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`font-mono px-2 py-0.5 rounded font-semibold ${severityPill(imp.severity)}`}>
                          {tImpactSeverity(t, imp.severity)}
                        </span>
                        <span className="font-mono font-semibold">{imp.eventCode}</span>
                        <span className="text-slate-500">
                          Δ{imp.deltaMs2.toFixed(2)} m/s² · {formatLocalizedDate(imp.recordedAt, i18n.language)}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-slate-500">
                        {t('ui.roadImpactSim.simulatedGpsPrefix')}: {imp.latitude.toFixed(6)}, {imp.longitude.toFixed(6)} (±{imp.gpsAccuracyMeters.toFixed(1)} m)
                      </p>
                    </div>
                    <span className="font-mono font-semibold text-amber-800 dark:text-amber-300 shrink-0">
                      ₹{imp.estimatedCostInr.toFixed(0)} {t('ui.roadImpactSim.simShortTag')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Built-in Automated Tracker Test Suite (10 Real Checks) */}
      <div
        ref={testSuiteRef}
        className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#0F6A52]" />
              {t('ui.roadImpactSim.devValidatorTitle')}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {t('ui.roadImpactSim.devValidatorDesc')}
            </p>
          </div>
          <button
            type="button"
            disabled={runningTests}
            onClick={() => void handleRunAllTrackerTests()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {runningTests ? t('ui.roadImpactSim.runningTestsBtn') : t('ui.roadImpactSim.runAllTestsBtn')}
          </button>
        </div>

        {selfTests && (
          <div className="space-y-4">
            {/* Summary Strip: Total / Passed / Failed */}
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                <p className="text-slate-500">{t('ui.roadImpactSim.totalTestsLabel')}</p>
                <p className="font-mono text-lg font-bold mt-0.5">{selfTests.length}</p>
              </div>
              <div className="p-3 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                <p className="text-emerald-800 dark:text-emerald-300">{t('ui.roadImpactSim.passedTestsLabel')}</p>
                <p className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                  {selfTests.filter((r) => r.passed).length}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
                <p className="text-red-800 dark:text-red-300">{t('ui.roadImpactSim.failedTestsLabel')}</p>
                <p className="font-mono text-lg font-bold text-red-700 dark:text-red-300 mt-0.5">
                  {selfTests.filter((r) => !r.passed).length}
                </p>
              </div>
            </div>

            {/* Structured PASS / FAIL Test Report Table */}
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colTestName')}</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colExpected')}</th>
                    <th className="px-3 py-2">{t('ui.roadImpactSim.colActual')}</th>
                    <th className="px-3 py-2 text-right">{t('ui.roadImpactSim.colStatus')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {selfTests.map((res, idx) => (
                    <tr
                      key={res.id}
                      className={
                        res.passed
                          ? 'bg-emerald-50/25 dark:bg-emerald-950/10'
                          : 'bg-red-50/40 dark:bg-red-950/20'
                      }
                    >
                      <td className="px-3 py-2.5 font-mono text-slate-500">{idx + 1}</td>
                      <td className="px-3 py-2.5 font-semibold text-slate-900 dark:text-slate-100">
                        {tSimTestName(t, res.id, res.name)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {tSimTestString(t, res.expected)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-200">
                        {tSimTestString(t, res.actual)}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {res.passed ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono font-bold text-[10px] bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
                            <CheckCircle2 className="w-3 h-3" />
                            {t('ui.roadImpactSim.passBadge')}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono font-bold text-[10px] bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-300">
                            <XCircle className="w-3 h-3" />
                            {t('ui.roadImpactSim.failBadge')}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
