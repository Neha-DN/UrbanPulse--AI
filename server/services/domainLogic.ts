import {
  WASTE_MODEL_CLASSES,
  type ComplaintCategory,
  type PriorityLevel,
  type RecoveryPathway,
  type WasteMaterialClass,
} from '../../src/types/domain.ts';

// ==============================================================================
// 1. Transparent Priority Factor Engine
// ==============================================================================

export interface PriorityEvaluation {
  priority: PriorityLevel;
  score: number;
  factors: string[];
}

export function evaluateComplaintPriority(input: {
  category: ComplaintCategory;
  description: string;
  aiSeverity?: 'LOW' | 'MEDIUM' | 'HIGH' | null;
  safetyHazard?: boolean;
  roadObstruction?: boolean;
}): PriorityEvaluation {
  let score = 0;
  const factors: string[] = [];
  const desc = input.description.toLowerCase();

  switch (input.category) {
    case 'WATERLOGGING':
      score += 3;
      factors.push('Waterlogging carries elevated traffic and public health risk (+3)');
      break;
    case 'BLOCKED_DRAINAGE':
      score += 2;
      factors.push('Blocked drainage can escalate into local flooding (+2)');
      break;
    case 'POTHOLE_ROAD_DAMAGE':
      score += 2;
      factors.push('Road damage poses vehicular and pedestrian safety risk (+2)');
      break;
    case 'GARBAGE':
      score += 1;
      factors.push('Garbage accumulation affects sanitation and hygiene (+1)');
      break;
    case 'OTHER':
      score += 1;
      factors.push('General civic issue queued for administrative triage (+1)');
      break;
  }

  if (input.aiSeverity === 'HIGH') {
    score += 2;
    factors.push('AI severity estimate reported HIGH (+2)');
  } else if (input.aiSeverity === 'MEDIUM') {
    score += 1;
    factors.push('AI severity estimate reported MEDIUM (+1)');
  }

  if (
    input.safetyHazard ||
    /\b(accident|injur|collapse|live wire|sewage overflow|hospital|school|open manhole|sinkhole)\b/.test(desc)
  ) {
    score += 3;
    factors.push('Public safety risk indicator identified (+3)');
  }

  if (
    input.roadObstruction ||
    /\b(blocked road|traffic jam|impassable|submerged|flooded lane|entire road)\b/.test(desc)
  ) {
    score += 2;
    factors.push('Obstruction / mobility impact reported (+2)');
  }

  let priority: PriorityLevel = 'LOW';
  if (score >= 6) priority = 'CRITICAL';
  else if (score >= 4) priority = 'HIGH';
  else if (score >= 2) priority = 'MEDIUM';

  return { priority, score, factors };
}

// ==============================================================================
// 2. Waste Recovery Pathway Suggestion Engine
// ==============================================================================

export interface PathwayRecommendation {
  pathway: RecoveryPathway;
  rationale: string;
  contaminationWarning: boolean;
  needsHumanReview: boolean;
}

export function suggestRecoveryPathway(input: {
  materialClass: WasteMaterialClass | null;
  isManualOther: boolean;
  manualOtherDescription?: string | null;
  isContaminated?: boolean;
  isMixed?: boolean;
  notes?: string | null;
}): PathwayRecommendation {
  if (input.isManualOther || input.materialClass === null) {
    return {
      pathway: 'NEEDS_REVIEW',
      rationale:
        'Manual OTHER waste is excluded from the 8-class MobileNetV3-Small model and automatic facility matching. A municipal administrator must review and route this item.',
      contaminationWarning: false,
      needsHumanReview: true,
    };
  }

  if (input.isMixed) {
    return {
      pathway: 'NEEDS_REVIEW',
      rationale:
        'Mixed-material waste cannot be reliably routed to a single-stream recovery facility without sorting or human verification.',
      contaminationWarning: true,
      needsHumanReview: true,
    };
  }

  const contaminated = Boolean(input.isContaminated);

  switch (input.materialClass) {
    case 'ORGANIC':
      return {
        pathway: contaminated ? 'NEEDS_REVIEW' : 'COMPOSTABLE',
        rationale: contaminated
          ? 'Organic material appears contaminated with non-compostables; inspect before sending to a composting facility.'
          : 'Uncontaminated organic waste is suitable for composting or anaerobic digestion facilities.',
        contaminationWarning: contaminated,
        needsHumanReview: contaminated,
      };
    case 'PAPER':
      return {
        pathway: contaminated ? 'RESIDUAL' : 'RECYCLABLE',
        rationale: contaminated
          ? 'Wet, greasy, or heavily soiled paper typically cannot enter clean paper recycling streams and defaults to residual handling.'
          : 'Clean dry paper and cardboard are candidates for paper pulping and recycling.',
        contaminationWarning: contaminated,
        needsHumanReview: false,
      };
    case 'PLASTIC':
      return {
        pathway: contaminated ? 'NEEDS_REVIEW' : 'RECYCLABLE',
        rationale: contaminated
          ? 'Contaminated plastic requires manual inspection to determine whether washing/sorting or residual processing is required.'
          : 'Segregated plastic should be routed to an accepting polymer recycling facility (subject to local resin acceptance rules).',
        contaminationWarning: contaminated,
        needsHumanReview: contaminated,
      };
    case 'METAL':
      return {
        pathway: 'RECYCLABLE',
        rationale: contaminated
          ? 'Metal remains recoverable after surface cleaning; note contamination for the receiving scrap facility.'
          : 'Ferrous and non-ferrous metals are strong candidates for scrap metal recovery.',
        contaminationWarning: contaminated,
        needsHumanReview: false,
      };
    case 'GLASS':
      return {
        pathway: 'RECYCLABLE',
        rationale: contaminated
          ? 'Glass may require rinsing or breakage screening before cullet recovery.'
          : 'Intact or sorted glass can be routed to a glass recycling or cullet facility.',
        contaminationWarning: contaminated,
        needsHumanReview: false,
      };
    case 'TEXTILE':
      return {
        pathway: contaminated ? 'RESIDUAL' : 'REUSABLE',
        rationale: contaminated
          ? 'Soiled or chemically contaminated textiles are unsuitable for reuse and should be reviewed for residual handling.'
          : 'Dry, usable textiles can be directed to reuse donation centers or fiber recovery facilities.',
        contaminationWarning: contaminated,
        needsHumanReview: false,
      };
    case 'E_WASTE':
      return {
        pathway: 'HAZARDOUS_SPECIAL_HANDLING',
        rationale:
          'Electronic waste contains regulated components and heavy metals. It must ONLY be routed to an explicitly authorized e-waste facility.',
        contaminationWarning: true,
        needsHumanReview: true,
      };
    case 'RESIDUAL':
      return {
        pathway: 'RESIDUAL',
        rationale:
          'Non-recyclable residual waste should be transported to an authorized municipal residual processing or disposal facility.',
        contaminationWarning: contaminated,
        needsHumanReview: false,
      };
  }
}

export function isValidWasteModelClass(value: unknown): value is WasteMaterialClass {
  return typeof value === 'string' && (WASTE_MODEL_CLASSES as readonly string[]).includes(value);
}

// ==============================================================================
// 3. Smart Explainable Recovery Facility Matcher
// ==============================================================================

export interface FacilityCandidate {
  id: number;
  facilityCode: string;
  name: string;
  facilityType: string;
  address?: string | null;
  city?: string | null;
  latitude: number;
  longitude: number;
  acceptedMaterials: string[];
  acceptedPathways: string[];
  capacityTonsPerDay: number;
  availableCapacityTons: number;
  specialHandlingAuthorized: boolean;
  eWasteAuthorized: boolean;
  operatingStatus: 'ACTIVE' | 'LIMITED_CAPACITY' | 'MAINTENANCE' | 'OFFLINE';
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
}

export interface FacilityMatchResult {
  facilityId: number;
  facilityCode: string;
  name: string;
  facilityType: string;
  address: string | null;
  city: string | null;
  acceptedMaterials: string[];
  capacityTonsPerDay: number;
  availableCapacityTons: number;
  operatingStatus: 'ACTIVE' | 'LIMITED_CAPACITY' | 'MAINTENANCE' | 'OFFLINE';
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  distanceKm: number;
  isEligible: boolean;
  isRecommended: boolean;
  rank: number;
  suitabilityReasons: string[];
  rejectionReasons: string[];
}

export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function rankRecoveryFacilities(input: {
  materialClass: WasteMaterialClass | null;
  isManualOther: boolean;
  pathway: RecoveryPathway;
  originLat: number;
  originLon: number;
  estimatedWeightKg?: number;
  facilities: FacilityCandidate[];
}): { blockedReason: string | null; matches: FacilityMatchResult[] } {
  if (input.isManualOther || !input.materialClass) {
    return {
      blockedReason:
        'Manual OTHER waste cannot be automatically matched to recovery facilities. Administrator review is required.',
      matches: [],
    };
  }

  const requiredTons = Math.max(0.001, (input.estimatedWeightKg ?? 10) / 1000);

  const evaluated = input.facilities.map((facility) => {
    const distanceKm = haversineDistanceKm(
      input.originLat,
      input.originLon,
      facility.latitude,
      facility.longitude
    );
    const suitabilityReasons: string[] = [];
    const rejectionReasons: string[] = [];

    if (facility.operatingStatus === 'OFFLINE' || facility.operatingStatus === 'MAINTENANCE') {
      rejectionReasons.push(`Facility status is ${facility.operatingStatus} and cannot accept loads.`);
    } else {
      suitabilityReasons.push(`Facility is operational (${facility.operatingStatus}).`);
    }

    if (facility.acceptedMaterials.includes(input.materialClass!)) {
      suitabilityReasons.push(`Accepts material class ${input.materialClass}.`);
    } else {
      rejectionReasons.push(`Does not accept material class ${input.materialClass}.`);
    }

    if (
      input.pathway !== 'NEEDS_REVIEW' &&
      !facility.acceptedPathways.includes(input.pathway)
    ) {
      rejectionReasons.push(`Does not support recovery pathway ${input.pathway}.`);
    } else if (input.pathway !== 'NEEDS_REVIEW') {
      suitabilityReasons.push(`Supports pathway ${input.pathway}.`);
    }

    if (input.materialClass === 'E_WASTE' && !facility.eWasteAuthorized) {
      rejectionReasons.push('Not authorized for dedicated E-waste handling.');
    } else if (input.materialClass === 'E_WASTE' && facility.eWasteAuthorized) {
      suitabilityReasons.push('Explicitly authorized for E-waste handling.');
    }

    if (input.pathway === 'HAZARDOUS_SPECIAL_HANDLING' && !facility.specialHandlingAuthorized) {
      rejectionReasons.push('Lacks special/hazardous handling authorization.');
    } else if (
      input.pathway === 'HAZARDOUS_SPECIAL_HANDLING' &&
      facility.specialHandlingAuthorized
    ) {
      suitabilityReasons.push('Authorized for hazardous/special handling.');
    }

    if (facility.availableCapacityTons < requiredTons) {
      rejectionReasons.push(
        `Insufficient available capacity (${facility.availableCapacityTons}t available vs ${requiredTons.toFixed(3)}t needed).`
      );
    } else {
      suitabilityReasons.push(
        `Available capacity: ${facility.availableCapacityTons}t / ${facility.capacityTonsPerDay}t.`
      );
    }

    suitabilityReasons.push(`Estimated distance: ${distanceKm} km.`);

    const isEligible = rejectionReasons.length === 0;
    const capacityRatio =
      facility.capacityTonsPerDay > 0
        ? Math.max(0, Math.min(1, facility.availableCapacityTons / facility.capacityTonsPerDay))
        : 0;
    const score = isEligible
      ? distanceKm + (facility.operatingStatus === 'LIMITED_CAPACITY' ? 15 : 0) - capacityRatio * 0.5
      : Number.MAX_SAFE_INTEGER;

    return {
      facilityId: facility.id,
      facilityCode: facility.facilityCode,
      name: facility.name,
      facilityType: facility.facilityType,
      address: facility.address ?? null,
      city: facility.city ?? null,
      acceptedMaterials: facility.acceptedMaterials,
      capacityTonsPerDay: facility.capacityTonsPerDay,
      availableCapacityTons: facility.availableCapacityTons,
      operatingStatus: facility.operatingStatus,
      contactName: facility.contactName ?? null,
      contactPhone: facility.contactPhone ?? null,
      contactEmail: facility.contactEmail ?? null,
      distanceKm,
      isEligible,
      suitabilityReasons,
      rejectionReasons,
      sortScore: score,
    };
  });

  evaluated.sort((a, b) => {
    if (a.isEligible !== b.isEligible) return a.isEligible ? -1 : 1;
    if (a.sortScore !== b.sortScore) return a.sortScore - b.sortScore;
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    return b.availableCapacityTons - a.availableCapacityTons;
  });

  const matches: FacilityMatchResult[] = evaluated.map((item, idx) => ({
    facilityId: item.facilityId,
    facilityCode: item.facilityCode,
    name: item.name,
    facilityType: item.facilityType,
    address: item.address,
    city: item.city,
    acceptedMaterials: item.acceptedMaterials,
    capacityTonsPerDay: item.capacityTonsPerDay,
    availableCapacityTons: item.availableCapacityTons,
    operatingStatus: item.operatingStatus,
    contactName: item.contactName,
    contactPhone: item.contactPhone,
    contactEmail: item.contactEmail,
    distanceKm: item.distanceKm,
    isEligible: item.isEligible,
    isRecommended: item.isEligible && idx === 0,
    rank: idx + 1,
    suitabilityReasons: item.suitabilityReasons,
    rejectionReasons: item.rejectionReasons,
  }));

  return { blockedReason: null, matches };
}

// ==============================================================================
// 4. Preliminary Evidence Quality Flagging (NEVER Accuses Fraud Automatically)
// ==============================================================================

export interface EvidenceQualityInput {
  hasAfterImage: boolean;
  beforeSha256?: string | null;
  afterSha256?: string | null;
  afterSizeBytes?: number | null;
  clientBrightness?: number | null; // 0..255 mean luminance
  clientSharpness?: number | null; // Laplacian variance proxy
}

export interface EvidenceQualityResult {
  flags: string[];
  flaggedForHumanReview: boolean;
  summary: string;
}

export function evaluateEvidenceQuality(input: EvidenceQualityInput): EvidenceQualityResult {
  const flags: string[] = [];

  if (!input.hasAfterImage) {
    flags.push('MISSING_AFTER_IMAGE');
  } else {
    if (
      input.beforeSha256 &&
      input.afterSha256 &&
      input.beforeSha256 === input.afterSha256
    ) {
      flags.push('IDENTICAL_FILE_HASH_TO_BEFORE_IMAGE');
    }

    if (typeof input.afterSizeBytes === 'number' && input.afterSizeBytes < 8_000) {
      flags.push('VERY_SMALL_IMAGE_FILE');
    }

    if (typeof input.clientBrightness === 'number' && Number.isFinite(input.clientBrightness)) {
      if (input.clientBrightness < 32) {
        flags.push('VERY_DARK_IMAGE');
      } else if (input.clientBrightness > 245) {
        flags.push('OVEREXPOSED_IMAGE');
      }
    }

    if (typeof input.clientSharpness === 'number' && Number.isFinite(input.clientSharpness)) {
      if (input.clientSharpness < 45) {
        flags.push('POTENTIALLY_BLURRY_IMAGE');
      }
    }
  }

  const flaggedForHumanReview = flags.length > 0;
  const summary = flaggedForHumanReview
    ? 'Preliminary automated quality checks raised flags for human administrator review. These checks do not prove fraud.'
    : 'No preliminary image-quality warnings detected. Final resolution still requires administrator review.';

  return { flags, flaggedForHumanReview, summary };
}

// ==============================================================================
// 5. Transparent Citizen KarmaScore Rules & Worker Performance Formula
// ==============================================================================

export const KARMA_RULES = {
  VALID_REPORT: { code: 'VALID_REPORT', points: 10, label: 'Valid civic issue report verified' },
  COMPLETE_LOCATION_EVIDENCE: {
    code: 'COMPLETE_LOCATION_EVIDENCE',
    points: 5,
    label: 'Submitted photo and GPS location details',
  },
  RESOLVED_COMPLAINT: {
    code: 'RESOLVED_COMPLAINT',
    points: 15,
    label: 'Reported civic issue resolved and verified',
  },
  RECOVERY_CONFIRMED: {
    code: 'RECOVERY_CONFIRMED',
    points: 20,
    label: 'Segregated waste delivery & recovery confirmed',
  },
  DUPLICATE_REPORT_PENALTY: {
    code: 'DUPLICATE_REPORT_PENALTY',
    points: -5,
    label: 'Confirmed repeated duplicate report (admin reviewed)',
  },
} as const;

export function computeWorkerPerformanceScore(input: {
  tasksCompleted: number;
  tasksOverdue: number;
  reopenedTasks: number;
  slaCompliancePercent: number;
  verificationSuccessPercent: number;
}): number | null {
  if (input.tasksCompleted === 0 && input.tasksOverdue === 0) {
    return null; // No arbitrary score without actual task records
  }
  const base =
    input.slaCompliancePercent * 0.5 + input.verificationSuccessPercent * 0.5;
  const penalty = Math.min(25, input.reopenedTasks * 4 + input.tasksOverdue * 3);
  return Math.max(0, Math.min(100, Math.round((base - penalty) * 100) / 100));
}

export function computeCitizenAchievements(input: {
  verifiedReports: number;
  resolvedReports: number;
  recoveryContributions: number;
}): string[] {
  const badges: string[] = [];
  if (input.verifiedReports >= 1) badges.push('Civic Contributor');
  if (input.resolvedReports >= 5) badges.push('Clean Street Champion');
  if (input.recoveryContributions >= 1) badges.push('Responsible Waste Reporter');
  if (input.recoveryContributions >= 5) badges.push('Verified Recovery Contributor');
  return badges;
}
