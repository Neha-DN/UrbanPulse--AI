import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCitizenAchievements,
  computeWorkerPerformanceScore,
  evaluateComplaintPriority,
  evaluateEvidenceQuality,
  haversineDistanceKm,
  isValidWasteModelClass,
  KARMA_RULES,
  rankRecoveryFacilities,
  suggestRecoveryPathway,
  type FacilityCandidate,
} from '../server/services/domainLogic.ts';

describe('evaluateComplaintPriority', () => {
  it('assigns CRITICAL with transparent factors for waterlogging + safety hazard + obstruction', () => {
    const res = evaluateComplaintPriority({
      category: 'WATERLOGGING',
      description: 'Flooded lane near hospital entrance with open manhole',
      aiSeverity: 'HIGH',
      safetyHazard: true,
      roadObstruction: true,
    });
    assert.equal(res.priority, 'CRITICAL');
    assert.ok(res.score >= 6);
    assert.ok(res.factors.length >= 4);
  });

  it('assigns LOW for simple minor garbage report without hazard cues', () => {
    const res = evaluateComplaintPriority({
      category: 'GARBAGE',
      description: 'Small pile of dry litter behind bench',
    });
    assert.equal(res.priority, 'LOW');
    assert.equal(res.score, 1);
    assert.equal(res.factors.length, 1);
  });
});

describe('suggestRecoveryPathway & 8-class guard', () => {
  it('accepts strictly the 8 MobileNetV3-Small waste classes and rejects OTHER', () => {
    for (const cls of ['ORGANIC', 'PLASTIC', 'PAPER', 'METAL', 'GLASS', 'TEXTILE', 'E_WASTE', 'RESIDUAL']) {
      assert.equal(isValidWasteModelClass(cls), true);
    }
    assert.equal(isValidWasteModelClass('OTHER'), false);
    assert.equal(isValidWasteModelClass('UNKNOWN'), false);
  });

  it('routes manual OTHER to NEEDS_REVIEW with human review required', () => {
    const res = suggestRecoveryPathway({
      materialClass: null,
      isManualOther: true,
      manualOtherDescription: 'Broken ceramic planter',
    });
    assert.equal(res.pathway, 'NEEDS_REVIEW');
    assert.equal(res.needsHumanReview, true);
    assert.equal(res.contaminationWarning, false);
  });

  it('flags mixed waste as NEEDS_REVIEW with contaminationWarning', () => {
    const res = suggestRecoveryPathway({
      materialClass: 'PLASTIC',
      isManualOther: false,
      isMixed: true,
    });
    assert.equal(res.pathway, 'NEEDS_REVIEW');
    assert.equal(res.contaminationWarning, true);
    assert.equal(res.needsHumanReview, true);
  });

  it('maps clean ORGANIC to COMPOSTABLE and contaminated PAPER to RESIDUAL', () => {
    assert.equal(suggestRecoveryPathway({ materialClass: 'ORGANIC', isManualOther: false }).pathway, 'COMPOSTABLE');
    assert.equal(
      suggestRecoveryPathway({ materialClass: 'PAPER', isManualOther: false, isContaminated: true }).pathway,
      'RESIDUAL'
    );
  });

  it('routes E_WASTE strictly to HAZARDOUS_SPECIAL_HANDLING', () => {
    const res = suggestRecoveryPathway({ materialClass: 'E_WASTE', isManualOther: false });
    assert.equal(res.pathway, 'HAZARDOUS_SPECIAL_HANDLING');
    assert.equal(res.needsHumanReview, true);
    assert.equal(res.contaminationWarning, true);
  });
});

describe('rankRecoveryFacilities', () => {
  const facilities: FacilityCandidate[] = [
    {
      id: 1,
      facilityCode: 'FAC-OFFLINE',
      name: 'Offline Recycler',
      facilityType: 'RECYCLING',
      latitude: 12.972,
      longitude: 77.595,
      acceptedMaterials: ['PLASTIC', 'PAPER', 'E_WASTE'],
      acceptedPathways: ['RECYCLABLE', 'HAZARDOUS_SPECIAL_HANDLING'],
      capacityTonsPerDay: 20,
      availableCapacityTons: 15,
      specialHandlingAuthorized: true,
      eWasteAuthorized: true,
      operatingStatus: 'OFFLINE',
    },
    {
      id: 2,
      facilityCode: 'FAC-FAR',
      name: 'Far Plastic Plant',
      facilityType: 'RECYCLING',
      latitude: 13.1,
      longitude: 77.7,
      acceptedMaterials: ['PLASTIC'],
      acceptedPathways: ['RECYCLABLE'],
      capacityTonsPerDay: 25,
      availableCapacityTons: 10,
      specialHandlingAuthorized: false,
      eWasteAuthorized: false,
      operatingStatus: 'ACTIVE',
    },
    {
      id: 3,
      facilityCode: 'FAC-NEAR',
      name: 'Near Plastic Plant',
      facilityType: 'RECYCLING',
      latitude: 12.98,
      longitude: 77.6,
      acceptedMaterials: ['PLASTIC', 'E_WASTE'],
      acceptedPathways: ['RECYCLABLE', 'HAZARDOUS_SPECIAL_HANDLING'],
      capacityTonsPerDay: 10,
      availableCapacityTons: 5,
      specialHandlingAuthorized: false,
      eWasteAuthorized: false,
      operatingStatus: 'ACTIVE',
    },
    {
      id: 4,
      facilityCode: 'FAC-EWASTE',
      name: 'Authorized E-Waste Center',
      facilityType: 'E_WASTE_DEPOT',
      latitude: 13.0,
      longitude: 77.62,
      acceptedMaterials: ['E_WASTE'],
      acceptedPathways: ['HAZARDOUS_SPECIAL_HANDLING'],
      capacityTonsPerDay: 5,
      availableCapacityTons: 2,
      specialHandlingAuthorized: true,
      eWasteAuthorized: true,
      operatingStatus: 'ACTIVE',
    },
  ];

  it('blocks automatic matching for manual OTHER', () => {
    const res = rankRecoveryFacilities({
      materialClass: null,
      isManualOther: true,
      pathway: 'NEEDS_REVIEW',
      originLat: 12.9716,
      originLon: 77.5946,
      facilities,
    });
    assert.ok(res.blockedReason);
    assert.equal(res.matches.length, 0);
  });

  it('ranks closest eligible facility first and rejects OFFLINE', () => {
    const res = rankRecoveryFacilities({
      materialClass: 'PLASTIC',
      isManualOther: false,
      pathway: 'RECYCLABLE',
      originLat: 12.9716,
      originLon: 77.5946,
      estimatedWeightKg: 50,
      facilities,
    });
    assert.equal(res.blockedReason, null);
    assert.equal(res.matches[0].facilityCode, 'FAC-NEAR');
    assert.equal(res.matches[0].isRecommended, true);
    const offline = res.matches.find((m) => m.facilityCode === 'FAC-OFFLINE');
    assert.equal(offline?.isEligible, false);
    assert.ok(offline?.rejectionReasons.some((r) => r.includes('OFFLINE')));
  });

  it('restricts E_WASTE solely to eWasteAuthorized and specialHandlingAuthorized facilities', () => {
    const res = rankRecoveryFacilities({
      materialClass: 'E_WASTE',
      isManualOther: false,
      pathway: 'HAZARDOUS_SPECIAL_HANDLING',
      originLat: 12.9716,
      originLon: 77.5946,
      estimatedWeightKg: 25,
      facilities,
    });
    assert.equal(res.matches[0].facilityCode, 'FAC-EWASTE');
    assert.equal(res.matches[0].isEligible, true);
    const unauth = res.matches.find((m) => m.facilityCode === 'FAC-NEAR');
    assert.equal(unauth?.isEligible, false);
    assert.ok(unauth?.rejectionReasons.some((r) => r.toLowerCase().includes('e-waste')));
  });

  it('rejects facilities with insufficient available capacity', () => {
    const res = rankRecoveryFacilities({
      materialClass: 'PLASTIC',
      isManualOther: false,
      pathway: 'RECYCLABLE',
      originLat: 12.9716,
      originLon: 77.5946,
      estimatedWeightKg: 8000, // 8 tons > 5t at FAC-NEAR
      facilities,
    });
    const near = res.matches.find((m) => m.facilityCode === 'FAC-NEAR');
    assert.equal(near?.isEligible, false);
    assert.ok(near?.rejectionReasons.some((r) => r.includes('capacity')));
    assert.equal(res.matches[0].facilityCode, 'FAC-FAR');
  });

  it('calculates positive Haversine distance accurately', () => {
    const d = haversineDistanceKm(12.9716, 77.5946, 12.9716, 77.6946);
    assert.ok(d > 10 && d < 12);
  });
});

describe('evaluateEvidenceQuality', () => {
  it('flags missing after image', () => {
    const res = evaluateEvidenceQuality({ hasAfterImage: false });
    assert.equal(res.flaggedForHumanReview, true);
    assert.ok(res.flags.includes('MISSING_AFTER_IMAGE'));
  });

  it('flags identical SHA-256 hash, dark, blurry images without accusing fraud', () => {
    const res = evaluateEvidenceQuality({
      hasAfterImage: true,
      beforeSha256: 'abc123',
      afterSha256: 'abc123',
      afterSizeBytes: 5000,
      clientBrightness: 15,
      clientSharpness: 20,
    });
    assert.equal(res.flaggedForHumanReview, true);
    assert.ok(res.flags.includes('IDENTICAL_FILE_HASH_TO_BEFORE_IMAGE'));
    assert.ok(res.flags.includes('VERY_SMALL_IMAGE_FILE'));
    assert.ok(res.flags.includes('VERY_DARK_IMAGE'));
    assert.ok(res.flags.includes('POTENTIALLY_BLURRY_IMAGE'));
    assert.ok(res.summary.includes('do not prove fraud'));
  });

  it('passes clean distinct evidence photo', () => {
    const res = evaluateEvidenceQuality({
      hasAfterImage: true,
      beforeSha256: 'before-hash',
      afterSha256: 'after-hash',
      afterSizeBytes: 240_000,
      clientBrightness: 128,
      clientSharpness: 180,
    });
    assert.equal(res.flaggedForHumanReview, false);
    assert.equal(res.flags.length, 0);
  });
});

describe('Karma & Worker performance helpers', () => {
  it('returns null performance score when zero tasks exist', () => {
    assert.equal(
      computeWorkerPerformanceScore({
        tasksCompleted: 0,
        tasksOverdue: 0,
        reopenedTasks: 0,
        slaCompliancePercent: 100,
        verificationSuccessPercent: 100,
      }),
      null
    );
  });

  it('applies capped penalties to worker score', () => {
    const score = computeWorkerPerformanceScore({
      tasksCompleted: 10,
      tasksOverdue: 2,
      reopenedTasks: 1,
      slaCompliancePercent: 90,
      verificationSuccessPercent: 90,
    });
    assert.equal(score, 80); // 90 - (4 + 6)
    const heavilyPenalized = computeWorkerPerformanceScore({
      tasksCompleted: 10,
      tasksOverdue: 10,
      reopenedTasks: 10,
      slaCompliancePercent: 50,
      verificationSuccessPercent: 50,
    });
    assert.equal(heavilyPenalized, 25); // 50 - max 25 cap
  });

  it('computes citizen achievements and keeps Karma rule points defined', () => {
    const badges = computeCitizenAchievements({
      verifiedReports: 2,
      resolvedReports: 5,
      recoveryContributions: 5,
    });
    assert.equal(badges.length, 4);
    assert.equal(KARMA_RULES.RECOVERY_CONFIRMED.points, 20);
  });
});
