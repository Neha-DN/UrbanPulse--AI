import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateImpactHotspots,
  calibrateBaseline,
  classifyImpactSeverity,
  computeAccelerationMagnitude,
  computeImpactCostEstimate,
  computeRouteDistanceMeters,
  DEFAULT_IMPACT_THRESHOLDS,
  detectPoorRoadStretch,
  downsampleRoutePoints,
  getImpactUnitCostInr,
  shouldAcceptImpactEvent,
} from '../src/lib/roadImpact.ts';
import {
  buildRoadImpactCsv,
  buildRoadImpactPdfBuffer,
  type ReportRideData,
} from '../server/services/roadImpactReport.ts';

describe('Road Impact Tracker — Calibration & Filtering', () => {
  it('computes 3D acceleration magnitude accurately', () => {
    const mag = computeAccelerationMagnitude(0, 0, 9.81);
    assert.ok(Math.abs(mag - 9.81) < 0.001);
  });

  it('calibrates baseline mean and raises thresholds above idle engine noise', () => {
    const calm = calibrateBaseline([9.8, 9.82, 9.79, 9.81, 9.83, 9.8]);
    assert.ok(calm.baselineMeanMs2 >= 9.79 && calm.baselineMeanMs2 <= 9.83);
    assert.equal(calm.sampleCount, 6);
    assert.equal(calm.minorThresholdMs2, DEFAULT_IMPACT_THRESHOLDS.minorThresholdMs2);

    const noisy = calibrateBaseline([7.5, 12.1, 8.0, 11.9, 7.8, 12.2]);
    assert.ok(noisy.minorThresholdMs2 > DEFAULT_IMPACT_THRESHOLDS.minorThresholdMs2);
    assert.ok(noisy.moderateThresholdMs2 > noisy.minorThresholdMs2);
    assert.ok(noisy.severeThresholdMs2 > noisy.moderateThresholdMs2);
  });

  it('rejects calibration with fewer than 5 real samples', () => {
    assert.throws(() => calibrateBaseline([9.8, 9.9, 9.7]));
  });

  it('classifies Minor, Moderate, Severe and ignores sub-threshold shocks', () => {
    const opts = { minorThresholdMs2: 4.5, moderateThresholdMs2: 8.5, severeThresholdMs2: 13.5 };
    assert.equal(classifyImpactSeverity({ deltaMs2: 2.1, ...opts }), null);
    assert.equal(classifyImpactSeverity({ deltaMs2: 4.6, ...opts }), 'MINOR');
    assert.equal(classifyImpactSeverity({ deltaMs2: 9.0, ...opts }), 'MODERATE');
    assert.equal(classifyImpactSeverity({ deltaMs2: 15.2, ...opts }), 'SEVERE');
  });

  it('filters cooldown duplicates and stationary noise while allowing shocks when speed is null', () => {
    const base = { cooldownMs: 1200, minorThresholdMs2: 4.5 };
    assert.deepEqual(
      shouldAcceptImpactEvent({ ...base, nowMs: 1000, lastAcceptedMs: null, speedMps: 6, deltaMs2: 6.0 }),
      { accepted: true, reason: 'OK' }
    );
    assert.deepEqual(
      shouldAcceptImpactEvent({ ...base, nowMs: 1800, lastAcceptedMs: 1000, speedMps: 6, deltaMs2: 9.0 }),
      { accepted: false, reason: 'COOLDOWN' }
    );
    assert.deepEqual(
      shouldAcceptImpactEvent({ ...base, nowMs: 3000, lastAcceptedMs: 1000, speedMps: 0.2, deltaMs2: 6.0 }),
      { accepted: false, reason: 'STATIONARY' }
    );
    assert.deepEqual(
      shouldAcceptImpactEvent({ ...base, nowMs: 3000, lastAcceptedMs: 1000, speedMps: null, deltaMs2: 6.0 }),
      { accepted: true, reason: 'OK' }
    );
  });
});

describe('Road Impact Tracker — Route, Stretch, Cost & Hotspots', () => {
  it('computes route distance while filtering jitter and downsamples safely', () => {
    const pts = [
      { lat: 15.156, lng: 76.928, ts: 1, acc: 5, spd: 5 },
      { lat: 15.156005, lng: 76.928005, ts: 2, acc: 5, spd: 5 }, // <2m jitter ignored
      { lat: 15.1565, lng: 76.928, ts: 3, acc: 5, spd: 5 }, // ~55m north
    ];
    const dist = computeRouteDistanceMeters(pts);
    assert.ok(dist > 45 && dist < 65);

    const many = Array.from({ length: 1000 }, (_, i) => ({
      lat: 15.15 + i * 0.0001,
      lng: 76.92,
      ts: i + 1,
      acc: 8,
      spd: 6,
    }));
    const ds = downsampleRoutePoints(many, 200);
    assert.equal(ds.length, 200);
    assert.equal(ds[0]?.ts, 1);
    assert.equal(ds[199]?.ts, 1000);
  });

  it('detects poor-road stretches and excludes false detections', () => {
    const clustered = Array.from({ length: 5 }, (_, i) => ({
      latitude: 15.156 + i * 0.0002,
      longitude: 76.928,
      confirmationStatus: 'PENDING' as const,
    }));
    assert.equal(detectPoorRoadStretch(clustered, 5, 250), true);

    const withFalse = clustered.map((e, i) =>
      i === 0 ? { ...e, confirmationStatus: 'FALSE_DETECTION' as const } : e
    );
    assert.equal(detectPoorRoadStretch(withFalse, 5, 250), false);
  });

  it('computes illustrative cost accurately with optional poor-stretch charge', () => {
    const base = computeImpactCostEstimate({
      minorCount: 3,
      moderateCount: 2,
      severeCount: 1,
      poorStretchDetected: true,
      includePoorStretchCost: false,
      minorUnitCostInr: 10,
      moderateUnitCostInr: 50,
      severeUnitCostInr: 200,
      poorStretchUnitCostInr: 250,
    });
    assert.equal(base.totalEstimatedInr, 330);

    const withStretch = computeImpactCostEstimate({
      minorCount: 3,
      moderateCount: 2,
      severeCount: 1,
      poorStretchDetected: true,
      includePoorStretchCost: true,
      minorUnitCostInr: 10,
      moderateUnitCostInr: 50,
      severeUnitCostInr: 200,
      poorStretchUnitCostInr: 250,
    });
    assert.equal(withStretch.totalEstimatedInr, 580);
  });

  it('distinguishes sensor-detected, citizen-confirmed, and admin-verified pothole hotspots', () => {
    const hotspots = aggregateImpactHotspots({
      impacts: [
        { latitude: 15.156, longitude: 76.928, severity: 'MINOR', confirmationStatus: 'PENDING', roadSegment: 'Rd A', recordedAt: '2026-12-21T01:00:00Z', linkedComplaintId: null },
        { latitude: 15.166, longitude: 76.938, severity: 'MODERATE', confirmationStatus: 'CONFIRMED', roadSegment: 'Rd B', recordedAt: '2026-12-21T01:05:00Z', linkedComplaintId: null },
        { latitude: 15.176, longitude: 76.948, severity: 'SEVERE', confirmationStatus: 'CONVERTED_TO_COMPLAINT', roadSegment: 'Rd C', recordedAt: '2026-12-21T01:10:00Z', linkedComplaintId: 42 },
      ],
      potholeComplaints: [
        { id: 42, trackingCode: 'UP-2026-TEST', status: 'VERIFIED', latitude: 15.176, longitude: 76.948 },
      ],
      clusterRadiusMeters: 100,
    });
    assert.equal(hotspots.length, 3);
    assert.equal(hotspots.find((h) => h.roadSegment === 'Rd A')?.classification, 'SENSOR_DETECTED_IMPACT');
    assert.equal(hotspots.find((h) => h.roadSegment === 'Rd B')?.classification, 'CITIZEN_CONFIRMED_ISSUE');
    assert.equal(hotspots.find((h) => h.roadSegment === 'Rd C')?.classification, 'ADMIN_VERIFIED_POTHOLE');
  });
});

describe('Road Impact Tracker — PDF & CSV Accountability Reports', () => {
  const sampleRide: ReportRideData = {
    rideCode: 'RIT-2026-TEST01',
    title: 'Unit Test Ride',
    status: 'COMPLETED',
    startedAt: '2026-12-21T01:00:00.000Z',
    endedAt: '2026-12-21T01:15:00.000Z',
    durationSeconds: 900,
    distanceMeters: 4200,
    baselineMagnitudeMs2: 9.81,
    baselineNoiseStdMs2: 0.18,
    calibrationSamples: 45,
    minorThresholdMs2: 4.5,
    moderateThresholdMs2: 8.5,
    severeThresholdMs2: 13.5,
    cooldownMs: 1200,
    minorCount: 1,
    moderateCount: 0,
    severeCount: 1,
    totalImpacts: 2,
    poorStretchDetected: false,
    includePoorStretchCost: false,
    minorUnitCostInr: 10,
    moderateUnitCostInr: 50,
    severeUnitCostInr: 200,
    poorStretchUnitCostInr: 250,
    estimatedCostInr: 210,
    routeConsent: true,
    routePointCount: 120,
    citizenNotes: '=SUM(A1:A2) test formula sanitization',
    impacts: [
      {
        eventCode: 'IMP-AAAA1111',
        recordedAt: '2026-12-21T01:04:00.000Z',
        latitude: 15.156,
        longitude: 76.928,
        gpsAccuracyMeters: 8.2,
        locationApproximate: false,
        speedMps: 7.5,
        roadSegment: 'Test Rd',
        rawPeakMs2: 24.5,
        deltaMs2: 14.69,
        severity: 'SEVERE',
        confirmationStatus: 'CONFIRMED',
        estimatedCostInr: 200,
        linkedComplaintCode: 'UP-2026-XYZ',
        notes: 'Deep pothole near divider',
      },
    ],
  };

  it('generates formula-safe CSV containing mandatory disclaimers and ride data', () => {
    const csv = buildRoadImpactCsv([sampleRide], 'Test Citizen');
    assert.ok(csv.includes('Illustrative road impact estimate'));
    assert.ok(csv.includes('RIT-2026-TEST01'));
    assert.ok(csv.includes('IMP-AAAA1111'));
    assert.ok(csv.includes("'=SUM(A1:A2)"));
  });

  it('generates a valid PDF binary buffer using pdfkit', async () => {
    const buf = await buildRoadImpactPdfBuffer([sampleRide], 'Test Citizen');
    assert.ok(Buffer.isBuffer(buf));
    assert.ok(buf.length > 1000);
    assert.equal(buf.subarray(0, 5).toString('utf8'), '%PDF-');
  });

  it('calculates severity unit costs and clearly labels Test Mode CSV and PDF exports', async () => {
    const costs = { minorUnitCostInr: 10, moderateUnitCostInr: 50, severeUnitCostInr: 200 };
    assert.equal(getImpactUnitCostInr('MINOR', costs), 10);
    assert.equal(getImpactUnitCostInr('MODERATE', costs), 50);
    assert.equal(getImpactUnitCostInr('SEVERE', costs), 200);

    const testRide: ReportRideData = {
      ...sampleRide,
      rideCode: 'RIT-TEST-2026-ABCDEF',
      isTestMode: true,
    };
    const csv = buildRoadImpactCsv([testRide], 'Test Citizen');
    assert.ok(csv.includes('Test Mode Notice'));
    assert.ok(csv.includes('Estimated Test Compensation'));
    assert.ok(csv.includes('Not an Official Government Claim'));
    assert.ok(csv.includes('"YES"'));

    const pdfBuf = await buildRoadImpactPdfBuffer([testRide], 'Test Citizen');
    assert.ok(Buffer.isBuffer(pdfBuf));
    assert.ok(pdfBuf.length > 1000);
    assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');
  });

  it('passes all built-in software simulation self-tests and labels simulated CSV/PDF exports', async () => {
    const {
      runTrackerAlgorithmSuite,
      runSimulationSelfTests,
      buildDefaultSimulationConfig,
      generateSyntheticMotionStream,
      runDetectionPipelineOnStream,
    } = await import('../src/lib/roadImpactSimulation.ts');

    const algoSuite = runTrackerAlgorithmSuite();
    assert.equal(algoSuite.length, 7, `Expected 7 pure tracker suite tests, got ${algoSuite.length}`);
    for (const check of algoSuite) {
      assert.ok(check.expected.length > 0);
      assert.ok(check.actual.length > 0);
      assert.equal(check.passed, true, `Tracker suite test failed: ${check.name} (${check.detail})`);
    }

    const results = runSimulationSelfTests();
    assert.ok(results.length >= 8, `Expected at least 8 self-tests, got ${results.length}`);
    for (const check of results) {
      assert.equal(check.passed, true, `Self-test failed: ${check.name} (${check.detail})`);
    }

    const cfg = buildDefaultSimulationConfig('MIXED_CONDITIONS');
    const stream = generateSyntheticMotionStream(cfg);
    const out = runDetectionPipelineOnStream(stream, cfg);
    assert.ok(stream.samples.length > 0);
    assert.ok(stream.routePoints.length > 0);
    assert.ok(out.detectedImpacts.length > 0);

    const simRide: ReportRideData = {
      ...sampleRide,
      rideCode: 'RIT-SIM-2026-ABCDEF',
      isTestMode: true,
      isSimulationMode: true,
      simulationScenario: 'MIXED_CONDITIONS',
    };
    const csv = buildRoadImpactCsv([simRide], 'Test Citizen');
    assert.ok(csv.includes('Simulation Mode Notice'));
    assert.ok(csv.includes('Simulation Scenario'));
    assert.ok(csv.includes('SIMULATED'));
    assert.ok(csv.includes('"YES"'));

    const pdfBuf = await buildRoadImpactPdfBuffer([simRide], 'Test Citizen');
    assert.ok(Buffer.isBuffer(pdfBuf));
    assert.ok(pdfBuf.length > 1000);
    assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');
  });
});
