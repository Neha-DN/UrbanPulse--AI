import PDFDocument from 'pdfkit';
import {
  ROAD_IMPACT_DETECTION_NOTICE,
  ROAD_IMPACT_ESTIMATE_DISCLAIMER,
  ROAD_IMPACT_SIMULATION_DISCLAIMER,
  ROAD_IMPACT_TEST_MODE_DISCLAIMER,
} from '../../src/lib/roadImpact.ts';

export interface ReportImpactRow {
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
  severity: string;
  confirmationStatus: string;
  estimatedCostInr: number;
  linkedComplaintCode: string | null;
  notes: string | null;
}

export interface ReportRideData {
  rideCode: string;
  isTestMode?: boolean;
  isSimulationMode?: boolean;
  simulationScenario?: string | null;
  title: string | null;
  status: string;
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
  routeConsent: boolean;
  routePointCount: number;
  citizenNotes: string | null;
  impacts: ReportImpactRow[];
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

function formatDuration(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  return `${mins}m ${secs}s`;
}

export function buildRoadImpactCsv(rides: ReportRideData[], citizenName: string): string {
  const hasTestMode = rides.some((r) => Boolean(r.isTestMode));
  const hasSimMode = rides.some((r) => Boolean(r.isSimulationMode));
  const lines: Array<Array<string | number | boolean | null>> = [
    ['UrbanPulse AI — Road Impact Accountability Report (CSV)'],
    ['Disclaimer', ROAD_IMPACT_ESTIMATE_DISCLAIMER],
    ...(hasTestMode ? [['Test Mode Notice', ROAD_IMPACT_TEST_MODE_DISCLAIMER]] : []),
    ...(hasSimMode ? [['Simulation Mode Notice', ROAD_IMPACT_SIMULATION_DISCLAIMER]] : []),
    ['Detection Notice', ROAD_IMPACT_DETECTION_NOTICE],
    ['Prepared For', citizenName],
    ['Generated At (UTC)', new Date().toISOString()],
    ['Total Rides Included', rides.length],
    [],
    [
      'Ride Code',
      'Ride Status',
      'Test Mode',
      'Simulation Mode',
      'Simulation Scenario',
      'Ride Started (UTC)',
      'Ride Ended (UTC)',
      'Duration (s)',
      'Distance (km)',
      'Total Impacts',
      'Minor',
      'Moderate',
      'Severe',
      'Poor Stretch Detected',
      'Poor Stretch Included',
      'Estimated Cost (INR)',
      'GPS Route Points Saved',
      'Event Code',
      'Event Timestamp (UTC)',
      'Latitude',
      'Longitude',
      'GPS Accuracy (m)',
      'Location Approximate',
      'Speed (km/h)',
      'Road Segment',
      'Peak Accel (m/s^2)',
      'Delta Over Baseline (m/s^2)',
      'Severity',
      'Confirmation Status',
      'Event Est. Cost (INR)',
      'Linked Complaint Code',
      'Event Notes',
      'Citizen Ride Notes',
    ],
  ];

  for (const ride of rides) {
    const distKm = (ride.distanceMeters / 1000).toFixed(3);
    if (ride.impacts.length === 0) {
      lines.push([
        ride.rideCode,
        ride.status,
        ride.isTestMode ? 'YES' : 'NO',
        ride.isSimulationMode ? 'YES' : 'NO',
        ride.simulationScenario ?? '',
        ride.startedAt,
        ride.endedAt ?? '',
        ride.durationSeconds,
        distKm,
        ride.totalImpacts,
        ride.minorCount,
        ride.moderateCount,
        ride.severeCount,
        ride.poorStretchDetected,
        ride.includePoorStretchCost,
        ride.estimatedCostInr.toFixed(2),
        ride.routeConsent ? ride.routePointCount : 0,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        ride.citizenNotes ?? '',
      ]);
      continue;
    }

    for (const imp of ride.impacts) {
      lines.push([
        ride.rideCode,
        ride.status,
        ride.isTestMode ? 'YES' : 'NO',
        ride.isSimulationMode ? 'YES' : 'NO',
        ride.simulationScenario ?? '',
        ride.startedAt,
        ride.endedAt ?? '',
        ride.durationSeconds,
        distKm,
        ride.totalImpacts,
        ride.minorCount,
        ride.moderateCount,
        ride.severeCount,
        ride.poorStretchDetected,
        ride.includePoorStretchCost,
        ride.estimatedCostInr.toFixed(2),
        ride.routeConsent ? ride.routePointCount : 0,
        imp.eventCode,
        imp.recordedAt,
        imp.latitude !== null ? imp.latitude.toFixed(6) : '',
        imp.longitude !== null ? imp.longitude.toFixed(6) : '',
        imp.gpsAccuracyMeters !== null ? imp.gpsAccuracyMeters.toFixed(1) : '',
        imp.locationApproximate,
        imp.speedMps !== null ? (imp.speedMps * 3.6).toFixed(1) : '',
        imp.roadSegment ?? '',
        imp.rawPeakMs2.toFixed(3),
        imp.deltaMs2.toFixed(3),
        imp.severity,
        imp.confirmationStatus,
        imp.estimatedCostInr.toFixed(2),
        imp.linkedComplaintCode ?? '',
        imp.notes ?? '',
        ride.citizenNotes ?? '',
      ]);
    }
  }

  return lines.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

export function buildRoadImpactPdfBuffer(
  rides: ReportRideData[],
  citizenName: string
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 44 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header
    doc.fontSize(18).fillColor('#0F6A52').text('UrbanPulse AI — Road Impact Accountability Report');
    doc.moveDown(0.3);
    doc
      .fontSize(9)
      .fillColor('#475569')
      .text(`Generated (UTC): ${new Date().toISOString()}   |   Prepared for: ${citizenName}`);
    doc.moveDown(0.6);

    const hasTestMode = rides.some((r) => Boolean(r.isTestMode));
    const hasSimMode = rides.some((r) => Boolean(r.isSimulationMode));

    // Disclaimer box
    const discY = doc.y;
    const discHeight = hasSimMode ? 62 : hasTestMode ? 54 : 42;
    doc.rect(44, discY, doc.page.width - 88, discHeight).fill('#FEF3C7');
    doc
      .fontSize(8.5)
      .fillColor('#92400E')
      .text(
        `IMPORTANT NOTICE: ${ROAD_IMPACT_ESTIMATE_DISCLAIMER} ${ROAD_IMPACT_DETECTION_NOTICE} This document does not create an official legal claim or guaranteed reimbursement.${hasSimMode ? ` SOFTWARE SIMULATION: ${ROAD_IMPACT_SIMULATION_DISCLAIMER}. Synthetic data only — NOT real sensor evidence.` : hasTestMode ? ` TEST MODE: ${ROAD_IMPACT_TEST_MODE_DISCLAIMER}.` : ''}`,
        52,
        discY + 7,
        { width: doc.page.width - 104 }
      );
    doc.y = discY + discHeight + 10;

    // Combined summary totals
    const totalDistanceM = rides.reduce((s, r) => s + r.distanceMeters, 0);
    const totalDurationS = rides.reduce((s, r) => s + r.durationSeconds, 0);
    const totalImpacts = rides.reduce((s, r) => s + r.totalImpacts, 0);
    const totalMinor = rides.reduce((s, r) => s + r.minorCount, 0);
    const totalModerate = rides.reduce((s, r) => s + r.moderateCount, 0);
    const totalSevere = rides.reduce((s, r) => s + r.severeCount, 0);
    const totalCostInr = rides.reduce((s, r) => s + r.estimatedCostInr, 0);

    doc.fontSize(12).fillColor('#0F172A').text('Combined Summary');
    doc.moveDown(0.25);
    doc
      .fontSize(9.5)
      .fillColor('#334155')
      .text(
        `Rides Included: ${rides.length}   |   Distance: ${(totalDistanceM / 1000).toFixed(2)} km   |   Duration: ${formatDuration(totalDurationS)}`
      )
      .text(
        `Active Impacts: ${totalImpacts}  (Minor: ${totalMinor}, Moderate: ${totalModerate}, Severe: ${totalSevere})`
      )
      .text(
        `${hasSimMode ? 'Simulated Estimate Total (Not Official)' : hasTestMode ? 'Illustrative / Test Compensation Estimate' : 'Illustrative Estimated Impact Total'}: INR ${totalCostInr.toFixed(2)}`
      );
    doc.moveDown(0.8);

    // Methodology
    doc.fontSize(11).fillColor('#0F172A').text('Sensor Detection Methodology');
    doc.moveDown(0.2);
    doc
      .fontSize(8.5)
      .fillColor('#475569')
      .text(
        'Each ride calibrates a stationary baseline accelerometer magnitude and vibration standard deviation (m/s²) before recording. Sudden acceleration spikes exceeding the ride thresholds trigger a potential impact record after applying a cooldown deduplication window and stationary-speed filtering. GPS accuracy is recorded for each event; locations exceeding the configured accuracy threshold are flagged as Approximate.'
      );
    doc.moveDown(0.8);

    for (const ride of rides) {
      if (doc.y > doc.page.height - 160) doc.addPage();

      doc.moveTo(44, doc.y).lineTo(doc.page.width - 44, doc.y).strokeColor('#CBD5E1').stroke();
      doc.moveDown(0.4);
      doc
        .fontSize(12)
        .fillColor(ride.isSimulationMode ? '#6D28D9' : ride.isTestMode ? '#B45309' : '#0F6A52')
        .text(
          `${ride.isSimulationMode ? '[SIMULATED] ' : ride.isTestMode ? '[TEST MODE] ' : ''}${ride.rideCode}${ride.title ? ` — ${ride.title}` : ''}`
        );
      doc
        .fontSize(9)
        .fillColor('#334155')
        .text(
          `Status: ${ride.status}${ride.isSimulationMode ? ` (SOFTWARE SIMULATION${ride.simulationScenario ? ` — ${ride.simulationScenario}` : ''})` : ride.isTestMode ? ' (TEST MODE — Not an Official Claim)' : ''}   |   Started: ${ride.startedAt}   |   Ended: ${ride.endedAt ?? '—'}`
        )
        .text(
          `Distance: ${(ride.distanceMeters / 1000).toFixed(2)} km   |   Duration: ${formatDuration(ride.durationSeconds)}   |   ${ride.isSimulationMode ? 'Simulated GPS Route' : 'GPS Route Saved'}: ${ride.routeConsent ? `${ride.routePointCount} points` : 'Not consented'}`
        )
        .text(
          `Calibration: baseline ${ride.baselineMagnitudeMs2.toFixed(2)} m/s² (std ${ride.baselineNoiseStdMs2.toFixed(2)}, ${ride.calibrationSamples} samples)   |   Thresholds: M≥${ride.minorThresholdMs2.toFixed(2)}, Mod≥${ride.moderateThresholdMs2.toFixed(2)}, S≥${ride.severeThresholdMs2.toFixed(2)} m/s²   |   Cooldown: ${ride.cooldownMs} ms`
        )
        .text(
          `Impacts: ${ride.totalImpacts} (Minor ${ride.minorCount} × INR ${ride.minorUnitCostInr.toFixed(0)}, Moderate ${ride.moderateCount} × INR ${ride.moderateUnitCostInr.toFixed(0)}, Severe ${ride.severeCount} × INR ${ride.severeUnitCostInr.toFixed(0)})${ride.includePoorStretchCost && ride.poorStretchDetected ? ` + Poor Stretch INR ${ride.poorStretchUnitCostInr.toFixed(0)}` : ''}   |   ${ride.isSimulationMode ? 'Simulated Estimate' : ride.isTestMode ? 'Est. Test Compensation' : 'Total Est.'}: INR ${ride.estimatedCostInr.toFixed(2)}`
        );

      if (ride.citizenNotes) {
        doc.moveDown(0.2);
        doc.fontSize(8.5).fillColor('#475569').text(`Citizen Notes: ${ride.citizenNotes}`);
      }

      doc.moveDown(0.35);
      if (ride.impacts.length === 0) {
        doc.fontSize(8.5).fillColor('#64748B').text('No impact events recorded for this ride.');
      } else {
        for (const imp of ride.impacts) {
          if (doc.y > doc.page.height - 90) doc.addPage();
          const coordText =
            imp.latitude !== null && imp.longitude !== null
              ? `${imp.latitude.toFixed(6)}, ${imp.longitude.toFixed(6)} (±${imp.gpsAccuracyMeters !== null ? Math.round(imp.gpsAccuracyMeters) : '?'}m${imp.locationApproximate ? ', APPROX' : ''})`
              : 'No GPS fix';
          const linkedText = imp.linkedComplaintCode ? ` | Complaint: ${imp.linkedComplaintCode}` : '';
          doc
            .fontSize(8.2)
            .fillColor('#1E293B')
            .text(
              `• [${imp.severity}] ${imp.eventCode} | ${imp.recordedAt} | ${coordText} | Δ${imp.deltaMs2.toFixed(2)} m/s² (peak ${imp.rawPeakMs2.toFixed(2)}) | Status: ${imp.confirmationStatus} | Est: INR ${imp.estimatedCostInr.toFixed(2)}${linkedText}`
            );
          if (imp.roadSegment || imp.notes) {
            doc
              .fontSize(7.8)
              .fillColor('#64748B')
              .text(
                `   ${imp.roadSegment ? `Road: ${imp.roadSegment}` : ''}${imp.roadSegment && imp.notes ? ' — ' : ''}${imp.notes ? `Note: ${imp.notes}` : ''}`
              );
          }
        }
      }
      doc.moveDown(0.5);
    }

    doc.end();
  });
}
