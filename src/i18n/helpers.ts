import type { TFunction } from 'i18next';

function humanizeEnum(val: string | null | undefined): string {
  if (!val) return '';
  return val
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function tRole(t: TFunction, role: string | null | undefined): string {
  if (!role) return '';
  return t(`enums.role.${role}`, { defaultValue: humanizeEnum(role) });
}

export function tCategory(t: TFunction, category: string | null | undefined): string {
  if (!category) return t('enums.category.UNCLEAR');
  return t(`enums.category.${category}`, { defaultValue: humanizeEnum(category) });
}

export function tPriority(t: TFunction, priority: string | null | undefined): string {
  if (!priority) return t('common.na');
  return t(`enums.priority.${priority}`, { defaultValue: humanizeEnum(priority) });
}

export function tSeverity(t: TFunction, severity: string | null | undefined): string {
  if (!severity) return t('common.na');
  return t(`enums.severity.${severity}`, { defaultValue: humanizeEnum(severity) });
}

export function tStatus(t: TFunction, status: string | null | undefined): string {
  if (!status) return t('common.unknown');
  return t(`enums.status.${status}`, { defaultValue: humanizeEnum(status) });
}

export function tWasteClass(t: TFunction, wasteClass: string | null | undefined): string {
  if (!wasteClass) return t('enums.wasteClass.OTHER');
  return t(`enums.wasteClass.${wasteClass}`, { defaultValue: humanizeEnum(wasteClass) });
}

export function tWastePathway(t: TFunction, pathway: string | null | undefined): string {
  if (!pathway) return t('common.na');
  return t(`enums.recoveryPathway.${pathway}`, { defaultValue: humanizeEnum(pathway) });
}

export function tWasteStage(t: TFunction, stage: string | null | undefined): string {
  if (!stage) return t('common.na');
  return t(`enums.wasteStage.${stage}`, { defaultValue: humanizeEnum(stage) });
}

export function tVerificationOutcome(t: TFunction, outcome: string | null | undefined): string {
  if (!outcome) return t('enums.verificationOutcome.PENDING');
  return t(`enums.verificationOutcome.${outcome}`, { defaultValue: humanizeEnum(outcome) });
}

export function tAiStatus(t: TFunction, status: string | null | undefined): string {
  if (!status) return t('common.unknown');
  return t(`enums.aiStatus.${status}`, { defaultValue: humanizeEnum(status) });
}

export function tFacilityStatus(t: TFunction, status: string | null | undefined): string {
  if (!status) return t('common.unknown');
  return t(`enums.facilityStatus.${status}`, { defaultValue: humanizeEnum(status) });
}

export function tModelDomain(t: TFunction, domain: string | null | undefined): string {
  if (!domain) return '';
  return t(`enums.modelDomain.${domain}`, { defaultValue: humanizeEnum(domain) });
}

export function tDepartment(t: TFunction, name: string | null | undefined): string {
  if (!name) return t('common.notAssigned');
  return t(`enums.department.${name}`, { defaultValue: name });
}

export function tRideStatus(t: TFunction, status: string | null | undefined): string {
  if (!status) return t('common.unknown');
  return t(`enums.rideStatus.${status}`, { defaultValue: humanizeEnum(status) });
}

export function tFacilityType(t: TFunction, facilityType: string | null | undefined): string {
  if (!facilityType) return '';
  return t(`enums.facilityType.${facilityType}`, { defaultValue: facilityType });
}

export function tKarmaBadge(t: TFunction, badge: string | null | undefined): string {
  if (!badge) return '';
  return t(`enums.karmaBadge.${badge}`, { defaultValue: badge });
}

export function tModelReason(
  t: TFunction,
  domain: string | null | undefined,
  status: string | null | undefined,
  fallback?: string | null
): string {
  if (!domain || !status) return fallback ?? '';
  const key = `enums.modelReason.${domain}_${status}`;
  return t(key, { defaultValue: fallback ?? '' });
}

export function tNotificationCategory(t: TFunction, category: string | null | undefined): string {
  if (!category) return t('common.unknown');
  return t(`enums.notificationCategory.${category}`, { defaultValue: humanizeEnum(category) });
}

export function tKarmaEvent(t: TFunction, eventType: string | null | undefined): string {
  if (!eventType) return t('common.unknown');
  return t(`enums.karmaEvent.${eventType}`, { defaultValue: humanizeEnum(eventType) });
}

export function tDisputeStatus(t: TFunction, status: string | null | undefined): string {
  if (!status) return t('common.unknown');
  return t(`enums.disputeStatus.${status}`, { defaultValue: humanizeEnum(status) });
}

export function tImpactSeverity(t: TFunction, severity: string | null | undefined): string {
  if (!severity) return t('common.na');
  return t(`enums.impactSeverity.${severity}`, { defaultValue: humanizeEnum(severity) });
}

export function tApiError(
  t: TFunction,
  code: string | null | undefined,
  fallbackMessage?: string | null,
  params?: Record<string, string | number>
): string {
  if (code) {
    const key = `apiErrors.${code}`;
    const translated = t(key, { defaultValue: '', ...params });
    if (translated && translated !== key) {
      return translated;
    }
  }
  return fallbackMessage || t('common.errorGeneric');
}

export function formatLocalizedDate(
  value: string | Date | null | undefined,
  lang: string,
  options?: Intl.DateTimeFormatOptions
): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const localeMap: Record<string, string> = {
    en: 'en-IN',
    kn: 'kn-IN',
    hi: 'hi-IN',
    te: 'te-IN',
    ta: 'ta-IN',
    ml: 'ml-IN',
  };
  return date.toLocaleString(localeMap[lang] ?? 'en-IN', options ?? {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function tHotspotClassification(t: TFunction, classification: string | null | undefined): string {
  if (!classification) return t('common.unknown');
  return t(`enums.hotspotClassification.${classification}`, { defaultValue: humanizeEnum(classification) });
}

export function tHotspotReason(t: TFunction, reason: string | null | undefined): string {
  if (!reason) return '—';
  const severeMatch = reason.match(/^(\d+) severe impact\(s\) detected here/i);
  if (severeMatch) {
    return t('ui.roadImpactUi.hotspotReasonSevere', { count: Number(severeMatch[1]) });
  }
  const confirmedMatch = reason.match(/^(\d+) citizen-confirmed road impact\(s\)/i);
  if (confirmedMatch) {
    return t('ui.roadImpactUi.hotspotReasonConfirmed', { count: Number(confirmedMatch[1]) });
  }
  const repeatedMatch = reason.match(/^(\d+) repeated sensor-detected impacts within (\d+)m/i);
  if (repeatedMatch) {
    return t('ui.roadImpactUi.hotspotReasonRepeated', {
      count: Number(repeatedMatch[1]),
      radius: Number(repeatedMatch[2]),
    });
  }
  return reason;
}

export function tSimPlayback(t: TFunction, state: string): string {
  return t(`ui.roadImpactSim.playback.${state}`, { defaultValue: state });
}

export function tSimDecision(t: TFunction, decision: string): string {
  return t(`ui.roadImpactSim.decision.${decision}`, { defaultValue: humanizeEnum(decision) });
}

export function tSimRouteLabel(t: TFunction, routeId: string, fallback: string): string {
  return t(`ui.roadImpactSim.routes.${routeId}`, { defaultValue: fallback });
}

export function tSimScenarioLabel(t: TFunction, scenario: string | null | undefined): string {
  if (!scenario) return '';
  const map: Record<string, string> = {
    SMOOTH_ROAD: 'ui.roadImpactSim.scenarioSmooth',
    'Smooth Road': 'ui.roadImpactSim.scenarioSmooth',
    SLIGHTLY_UNEVEN: 'ui.roadImpactSim.scenarioUneven',
    'Slightly Uneven Road': 'ui.roadImpactSim.scenarioUneven',
    MODERATE_POTHOLES: 'ui.roadImpactSim.scenarioModerate',
    'Moderate Potholes': 'ui.roadImpactSim.scenarioModerate',
    SEVERE_POTHOLES: 'ui.roadImpactSim.scenarioSevere',
    'Severe Potholes': 'ui.roadImpactSim.scenarioSevere',
    MIXED_CONDITIONS: 'ui.roadImpactSim.scenarioMixed',
    'Mixed Road Conditions': 'ui.roadImpactSim.scenarioMixed',
    CUSTOM: 'ui.roadImpactSim.scenarioCustom',
    'Custom Simulation': 'ui.roadImpactSim.scenarioCustom',
    'Automated Tracker Test Suite': 'ui.roadImpactSim.scenarioAutoSuite',
  };
  const key = map[scenario];
  return key ? t(key) : scenario;
}

export function tSimTestName(t: TFunction, id: string, fallback: string): string {
  return t(`ui.roadImpactSim.testNames.${id}`, { defaultValue: fallback });
}

const PRIORITY_FACTOR_KEYS: Record<string, string> = {
  'Waterlogging carries elevated traffic and public health risk (+3)': 'pfWaterlogging',
  'Blocked drainage can escalate into local flooding (+2)': 'pfDrainage',
  'Blocked drainage can escalate into flooding (+2)': 'pfDrainage',
  'Road damage poses vehicular and pedestrian safety risk (+2)': 'pfRoadDamage',
  'Road damage poses safety risk (+2)': 'pfRoadDamage',
  'Garbage accumulation affects sanitation and hygiene (+1)': 'pfGarbage',
  'Garbage accumulation affects sanitation (+1)': 'pfGarbage',
  'General civic issue queued for administrative triage (+1)': 'pfOther',
  'AI severity estimate reported HIGH (+2)': 'pfAiHigh',
  'AI severity estimate reported MEDIUM (+1)': 'pfAiMedium',
  'Public safety risk indicator identified (+3)': 'pfSafety',
  'Obstruction / mobility impact reported (+2)': 'pfObstruction',
  'Linked drainage cleanup follow-up transport task': 'pfDrainageFollowUp',
  'Demo sample entry': 'pfDemoSample',
};

export function tPriorityFactor(t: TFunction, factor: string): string {
  const key = PRIORITY_FACTOR_KEYS[factor.trim()];
  return key ? t(`ui.dynamic.${key}`) : factor;
}

const PATHWAY_RATIONALE_KEYS: Record<string, string> = {
  'Manual OTHER waste is excluded from the 8-class MobileNetV3-Small model and automatic facility matching. A municipal administrator must review and route this item.': 'prManualOther',
  'Mixed-material waste cannot be reliably routed to a single-stream recovery facility without sorting or human verification.': 'prMixed',
  'Organic material appears contaminated with non-compostables; inspect before sending to a composting facility.': 'prOrganicContam',
  'Uncontaminated organic waste is suitable for composting or anaerobic digestion facilities.': 'prOrganicClean',
  'Wet, greasy, or heavily soiled paper typically cannot enter clean paper recycling streams and defaults to residual handling.': 'prPaperContam',
  'Clean dry paper and cardboard are candidates for paper pulping and recycling.': 'prPaperClean',
  'Contaminated plastic requires manual inspection to determine whether washing/sorting or residual processing is required.': 'prPlasticContam',
  'Segregated plastic should be routed to an accepting polymer recycling facility (subject to local resin acceptance rules).': 'prPlasticClean',
  'Metal remains recoverable after surface cleaning; note contamination for the receiving scrap facility.': 'prMetalContam',
  'Ferrous and non-ferrous metals are strong candidates for scrap metal recovery.': 'prMetalClean',
  'Glass may require rinsing or breakage screening before cullet recovery.': 'prGlassContam',
  'Intact or sorted glass can be routed to a glass recycling or cullet facility.': 'prGlassClean',
  'Soiled or chemically contaminated textiles are unsuitable for reuse and should be reviewed for residual handling.': 'prTextileContam',
  'Dry, usable textiles can be directed to reuse donation centers or fiber recovery facilities.': 'prTextileClean',
  'Electronic waste contains regulated components and heavy metals. It must ONLY be routed to an explicitly authorized e-waste facility.': 'prEwaste',
  'Non-recyclable residual waste should be transported to an authorized municipal residual processing or disposal facility.': 'prResidual',
  'Drainage silt/debris requires inspection prior to facility routing.': 'prDrainageSilt',
};

export function tPathwayRationale(t: TFunction, rationale: string | null | undefined): string {
  if (!rationale) return '';
  const key = PATHWAY_RATIONALE_KEYS[rationale.trim()];
  return key ? t(`ui.dynamic.${key}`) : rationale;
}

export function tFacilityReason(t: TFunction, reason: string): string {
  const s = reason.trim();
  let m = s.match(/^Facility status is ([A-Z_]+) and cannot accept loads\.$/);
  if (m) return t('ui.dynamic.frStatusRejected', { status: tFacilityStatus(t, m[1]) });
  m = s.match(/^Facility is operational \(([A-Z_]+)\)\.$/);
  if (m) return t('ui.dynamic.frOperational', { status: tFacilityStatus(t, m[1]) });
  m = s.match(/^Accepts material class ([A-Z_]+)\.$/);
  if (m) return t('ui.dynamic.frAcceptsMaterial', { material: tWasteClass(t, m[1]) });
  m = s.match(/^Does not accept material class ([A-Z_]+)\.$/);
  if (m) return t('ui.dynamic.frRejectsMaterial', { material: tWasteClass(t, m[1]) });
  m = s.match(/^Supports pathway ([A-Z_]+)\.$/);
  if (m) return t('ui.dynamic.frSupportsPathway', { pathway: tWastePathway(t, m[1]) });
  m = s.match(/^Does not support recovery pathway ([A-Z_]+)\.$/);
  if (m) return t('ui.dynamic.frRejectsPathway', { pathway: tWastePathway(t, m[1]) });
  if (s === 'Not authorized for dedicated E-waste handling.') return t('ui.dynamic.frEwasteRejected');
  if (s === 'Explicitly authorized for E-waste handling.') return t('ui.dynamic.frEwasteOk');
  if (s === 'Lacks special/hazardous handling authorization.') return t('ui.dynamic.frHazardRejected');
  if (s === 'Authorized for hazardous/special handling.') return t('ui.dynamic.frHazardOk');
  m = s.match(/^Insufficient available capacity \(([\d.]+)t available vs ([\d.]+)t needed\)\.$/);
  if (m) return t('ui.dynamic.frCapacityRejected', { available: m[1], needed: m[2] });
  m = s.match(/^Available capacity: ([\d.]+)t \/ ([\d.]+)t\.$/);
  if (m) return t('ui.dynamic.frCapacityOk', { available: m[1], total: m[2] });
  m = s.match(/^Estimated distance: ([\d.]+) km\.$/);
  if (m) return t('ui.dynamic.frDistance', { distance: m[1] });
  return reason;
}

export function tWasteClassifyMessage(t: TFunction, msg: string | null | undefined): string {
  if (!msg) return '';
  if (msg.includes('Trained MobileNetV3-Small checkpoint is not connected')) {
    return t('ui.dynamic.wasteClassifyNoCheckpoint');
  }
  if (msg.includes('External MobileNetV3-Small inference bridge is not active')) {
    return t('ui.dynamic.wasteClassifyNoBridge');
  }
  if (msg.includes('OTHER is a manual user-entered category')) {
    return t('apiErrors.MANUAL_OTHER_EXCLUDED');
  }
  return msg;
}

export function tAiLabel(t: TFunction, label: string | null | undefined): string {
  if (!label) return '—';
  const catKey = `enums.category.${label}`;
  const catVal = t(catKey, { defaultValue: '' });
  if (catVal && catVal !== catKey) return catVal;
  const wasteKey = `enums.wasteClass.${label}`;
  const wasteVal = t(wasteKey, { defaultValue: '' });
  if (wasteVal && wasteVal !== wasteKey) return wasteVal;
  return label;
}

export function tDbDiagnosticsMessage(
  t: TFunction,
  data: { ok?: boolean; serverVersion?: string | null; tablesFound?: number; tablesExpected?: number; message?: string }
): string {
  if (data.ok && data.serverVersion && typeof data.tablesFound === 'number' && typeof data.tablesExpected === 'number') {
    return t('ui.dynamic.connectedPostgresVersion', {
      version: data.serverVersion,
      tablesFound: data.tablesFound,
      tablesExpected: data.tablesExpected,
    });
  }
  if (data.ok && (!data.message || data.message === 'Connected to PostgreSQL.')) {
    return t('ui.dynamic.connectedPostgres');
  }
  if (!data.ok && (!data.message || data.message === 'Could not verify PostgreSQL connectivity.')) {
    return t('ui.dynamic.dbVerifyFailed');
  }
  return data.message ?? (data.ok ? t('ui.dynamic.connectedPostgres') : t('ui.dynamic.dbVerifyFailed'));
}

export function tSimTestString(t: TFunction, str: string): string {
  const s = str.trim();
  let m = s.match(/^(\d+) MINOR \/ (\d+) MODERATE \/ (\d+) SEVERE$/);
  if (m) {
    return t('ui.roadImpactSim.severityTuple', { minor: m[1], moderate: m[2], severe: m[3] });
  }
  m = s.match(/^Expected (.+), got (.+)$/);
  if (m) {
    return t('ui.roadImpactSim.expectedGot', {
      expected: tSimTestString(t, m[1]),
      actual: tSimTestString(t, m[2]),
    });
  }
  if (s === '0 impacts detected, >= 1 stationary filtered') return t('ui.roadImpactSim.smoothExpected');
  m = s.match(/^(\d+) impacts detected, (\d+) stationary filtered$/);
  if (m) return t('ui.roadImpactSim.smoothActual', { impacts: m[1], stationary: m[2] });
  if (s === '2 accepted, >= 1 duplicate suppressed') return t('ui.roadImpactSim.cooldownExpected');
  m = s.match(/^(\d+) accepted, (\d+) duplicate\(s\) suppressed$/);
  if (m) return t('ui.roadImpactSim.cooldownActual', { accepted: m[1], suppressed: m[2] });
  m = s.match(/^₹(\d+) \(incl\. ₹(\d+) poor-stretch\)$/);
  if (m) return t('ui.roadImpactSim.compWithStretch', { total: m[1], surcharge: m[2] });
  m = s.match(/^Calculated (₹\d+) \(expected (.+)\)$/);
  if (m) return t('ui.roadImpactSim.compDetail', { actual: m[1], expected: tSimTestString(t, m[2]) });
  m = s.match(/^(\d+)\/(\d+) impacts with bounded simulated GPS$/);
  if (m) return t('ui.roadImpactSim.gpsBoundedResult', { valid: m[1], total: m[2] });
  return str;
}

const EVIDENCE_FLAG_KEYS: Record<string, string> = {
  POTENTIALLY_BLURRY_IMAGE: 'efBlurry',
  VERY_DARK_IMAGE: 'efDark',
  OVEREXPOSED_IMAGE: 'efOverexposed',
  LOW_CONTRAST_IMAGE: 'efLowContrast',
  LOW_RESOLUTION: 'efLowResolution',
  POTENTIAL_DUPLICATE_EVIDENCE: 'efDuplicate',
  INVALID_IMAGE: 'efInvalidImage',
};

export function tEvidenceFlag(t: TFunction, flag: string): string {
  const key = EVIDENCE_FLAG_KEYS[flag.trim()];
  return key ? t(`ui.dynamic.${key}`) : flag;
}
