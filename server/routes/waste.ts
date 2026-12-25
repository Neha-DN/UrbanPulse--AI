import crypto from 'crypto';
import { Router } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../src/db/index.ts';
import {
  auditLogs,
  citizenProfiles,
  complaints,
  facilityMatches,
  facilityReceipts,
  karmaTransactions,
  recoveryFacilities,
  users,
  wasteClassificationRecords,
  wasteCollectionTasks,
  wasteDeliveryRecords,
  wasteRecords,
  wasteTransportRecords,
} from '../../src/db/schema.ts';
import {
  isValidPositiveIntId,
  parseOptionalWeightKg,
} from '../services/workflowGuards.ts';
import { WASTE_MODEL_CLASSES } from '../../src/types/domain.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
  requireRole,
} from '../middleware/auth.ts';
import { getLiveModelAvailability } from '../services/aiRegistry.ts';
import {
  KARMA_RULES,
  computeCitizenAchievements,
  rankRecoveryFacilities,
  suggestRecoveryPathway,
} from '../services/domainLogic.ts';

const router = Router();

// ==============================================================================
// Recovery Facilities CRUD (Read: authenticated, Write: ADMINISTRATOR)
// ==============================================================================

const facilitySchema = z.object({
  facilityCode: z.string().trim().min(2).max(40),
  name: z.string().trim().min(3).max(160),
  facilityType: z.string().trim().min(2).max(80),
  address: z.string().trim().min(4).max(300),
  city: z.string().trim().min(2).max(120).optional().nullable().or(z.literal('')),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  acceptedMaterials: z.array(z.enum(WASTE_MODEL_CLASSES)).min(1),
  acceptedPathways: z
    .array(
      z.enum([
        'REUSABLE',
        'RECYCLABLE',
        'COMPOSTABLE',
        'RESIDUAL',
        'HAZARDOUS_SPECIAL_HANDLING',
        'NEEDS_REVIEW',
      ])
    )
    .min(1),
  capacityTonsPerDay: z.number().finite().positive().max(100000),
  availableCapacityTons: z.number().finite().min(0).max(100000),
  processingCapability: z.string().trim().min(3).max(400),
  specialHandlingAuthorized: z.boolean().default(false),
  eWasteAuthorized: z.boolean().default(false),
  operatingStatus: z
    .enum(['ACTIVE', 'LIMITED_CAPACITY', 'MAINTENANCE', 'OFFLINE'])
    .default('ACTIVE'),
  contactName: z.string().trim().max(120).optional().nullable().or(z.literal('')),
  contactPhone: z.string().trim().max(40).optional().nullable().or(z.literal('')),
  contactEmail: z.string().trim().email().max(160).optional().nullable().or(z.literal('')),
});

router.get('/facilities', requireAuthToken, requireAppUser, async (_req, res) => {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(recoveryFacilities)
      .orderBy(desc(recoveryFacilities.createdAt));
    res.json({ facilities: rows });
  } catch (err) {
    console.error('Facilities list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load recovery facilities.' });
  }
});

router.post(
  '/facilities',
  requireAuthToken,
  requireAppUser,
  requireRole('ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = facilitySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Invalid facility details.',
        issues: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    if (parsed.data.availableCapacityTons > parsed.data.capacityTonsPerDay) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Available capacity cannot exceed total daily capacity.',
      });
      return;
    }

    try {
      const db = getDb();
      const [created] = await db
        .insert(recoveryFacilities)
        .values({
          ...parsed.data,
          city: parsed.data.city?.trim() || null,
          contactName: parsed.data.contactName?.trim() || null,
          contactPhone: parsed.data.contactPhone?.trim() || null,
          contactEmail: parsed.data.contactEmail?.trim() || null,
          capacityTonsPerDay: String(parsed.data.capacityTonsPerDay),
          availableCapacityTons: String(parsed.data.availableCapacityTons),
        })
        .returning();

      await db.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'FACILITY_CREATED',
        entityType: 'RECOVERY_FACILITY',
        entityId: String(created.id),
        detailsJson: {
          facilityCode: created.facilityCode,
          name: created.name,
          city: created.city,
          acceptedMaterials: created.acceptedMaterials,
        },
      });

      res.status(201).json({ facility: created });
    } catch (err: unknown) {
      const pgCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (pgCode === '23505') {
        res.status(409).json({
          error: 'DUPLICATE_FACILITY_CODE',
          message: 'A recovery facility with that code already exists.',
        });
        return;
      }
      console.error('Facility create error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Could not create facility.' });
    }
  }
);

router.patch(
  '/facilities/:id',
  requireAuthToken,
  requireAppUser,
  requireRole('ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params['id']);
    const parsed = facilitySchema.partial().safeParse(req.body);
    if (!parsed.success || !Number.isInteger(id) || id <= 0) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Invalid facility update details.',
        issues: parsed.success ? undefined : parsed.error.flatten().fieldErrors,
      });
      return;
    }

    try {
      const db = getDb();
      const [existing] = await db
        .select()
        .from(recoveryFacilities)
        .where(eq(recoveryFacilities.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Facility not found.' });
        return;
      }

      const nextCapacity =
        parsed.data.capacityTonsPerDay ?? Number(existing.capacityTonsPerDay);
      const nextAvailable =
        parsed.data.availableCapacityTons ?? Number(existing.availableCapacityTons);

      if (nextAvailable > nextCapacity) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: `Available capacity (${nextAvailable}t) cannot exceed daily capacity (${nextCapacity}t).`,
        });
        return;
      }

      const updateObj: Record<string, unknown> = {
        ...parsed.data,
        updatedAt: new Date(),
      };
      if (parsed.data.city !== undefined) updateObj['city'] = parsed.data.city?.trim() || null;
      if (parsed.data.contactName !== undefined) updateObj['contactName'] = parsed.data.contactName?.trim() || null;
      if (parsed.data.contactPhone !== undefined) updateObj['contactPhone'] = parsed.data.contactPhone?.trim() || null;
      if (parsed.data.contactEmail !== undefined) updateObj['contactEmail'] = parsed.data.contactEmail?.trim() || null;
      if (parsed.data.capacityTonsPerDay !== undefined) {
        updateObj['capacityTonsPerDay'] = String(parsed.data.capacityTonsPerDay);
      }
      if (parsed.data.availableCapacityTons !== undefined) {
        updateObj['availableCapacityTons'] = String(parsed.data.availableCapacityTons);
      }

      const [updated] = await db
        .update(recoveryFacilities)
        .set(updateObj)
        .where(eq(recoveryFacilities.id, id))
        .returning();

      await db.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'FACILITY_UPDATED',
        entityType: 'RECOVERY_FACILITY',
        entityId: String(updated.id),
        detailsJson: {
          facilityCode: updated.facilityCode,
          operatingStatus: updated.operatingStatus,
          availableCapacityTons: updated.availableCapacityTons,
        },
      });

      res.json({ facility: updated });
    } catch (err: unknown) {
      const pgCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (pgCode === '23505') {
        res.status(409).json({
          error: 'DUPLICATE_FACILITY_CODE',
          message: 'Another facility already uses that facility code.',
        });
        return;
      }
      console.error('Facility update error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update facility.' });
    }
  }
);

router.delete(
  '/facilities/:id',
  requireAuthToken,
  requireAppUser,
  requireRole('ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params['id']);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid facility ID.' });
      return;
    }

    try {
      const db = getDb();
      const [existing] = await db
        .select()
        .from(recoveryFacilities)
        .where(eq(recoveryFacilities.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Facility not found.' });
        return;
      }

      const [deliveries, receipts] = await Promise.all([
        db
          .select({ id: wasteDeliveryRecords.id })
          .from(wasteDeliveryRecords)
          .where(eq(wasteDeliveryRecords.destinationFacilityId, id))
          .limit(1),
        db
          .select({ id: facilityReceipts.id })
          .from(facilityReceipts)
          .where(eq(facilityReceipts.facilityId, id))
          .limit(1),
      ]);

      if (deliveries.length > 0 || receipts.length > 0) {
        res.status(409).json({
          error: 'FACILITY_IN_USE',
          message:
            'This facility has recorded waste deliveries or receipts and cannot be deleted. Set its status to OFFLINE instead to preserve audit history.',
        });
        return;
      }

      await db.transaction(async (tx) => {
        await tx
          .update(wasteRecords)
          .set({ matchedFacilityId: null, updatedAt: new Date() })
          .where(eq(wasteRecords.matchedFacilityId, id));
        await tx.delete(facilityMatches).where(eq(facilityMatches.facilityId, id));
        await tx.delete(recoveryFacilities).where(eq(recoveryFacilities.id, id));
        await tx.insert(auditLogs).values({
          actorUserId: req.appUser!.id,
          actorRole: 'ADMINISTRATOR',
          action: 'FACILITY_DELETED',
          entityType: 'RECOVERY_FACILITY',
          entityId: String(id),
          detailsJson: { facilityCode: existing.facilityCode, name: existing.name },
        });
      });

      res.json({ ok: true, deletedId: id });
    } catch (err) {
      console.error('Facility delete error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to delete facility.' });
    }
  }
);

// ==============================================================================
// Waste Records, 8-Class Classification & 10-Stage Movement Chain
// ==============================================================================

const createWasteSchema = z.object({
  sourceComplaintId: z.number().int().positive().optional().nullable(),
  isManualOther: z.boolean().default(false),
  materialClass: z.enum(WASTE_MODEL_CLASSES).optional().nullable(),
  manualOtherDescription: z.string().trim().max(400).optional().nullable(),
  isContaminated: z.boolean().optional(),
  isMixed: z.boolean().optional(),
  contaminationNotes: z.string().trim().max(400).optional().nullable(),
  estimatedWeightKg: z.number().positive().max(100000).optional().nullable(),
  collectionLatitude: z.number().min(-90).max(90),
  collectionLongitude: z.number().min(-180).max(180),
  aiClassification: z
    .object({
      modelName: z.string().trim().min(2).max(120).default('mobilenet_v3_small'),
      modelVersion: z.string().trim().max(80).optional().nullable(),
      status: z.enum(['COMPLETED', 'UNCERTAIN']),
      predictedClass: z.enum(WASTE_MODEL_CLASSES),
      confidenceScore: z.number().finite().min(0).max(1),
      uncertaintyFlag: z.boolean().optional(),
      classProbabilities: z.record(z.string(), z.number().finite().min(0).max(1)).optional().nullable(),
    })
    .optional()
    .nullable(),
});

router.get('/waste', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const role = req.appUser!.role;

    const rows =
      role === 'CITIZEN'
        ? await db
            .select()
            .from(wasteRecords)
            .where(eq(wasteRecords.reportedByUserId, req.appUser!.id))
            .orderBy(desc(wasteRecords.createdAt))
        : role === 'WORKER'
        ? await db
            .select({ record: wasteRecords })
            .from(wasteRecords)
            .innerJoin(wasteCollectionTasks, eq(wasteCollectionTasks.wasteRecordId, wasteRecords.id))
            .where(eq(wasteCollectionTasks.assignedWorkerUserId, req.appUser!.id))
            .orderBy(desc(wasteRecords.createdAt))
            .limit(200)
            .then((items) => {
              const seen = new Set<number>();
              return items
                .map((i) => i.record)
                .filter((r) => {
                  if (seen.has(r.id)) return false;
                  seen.add(r.id);
                  return true;
                });
            })
        : await db.select().from(wasteRecords).orderBy(desc(wasteRecords.createdAt)).limit(200);

    res.json({ records: rows });
  } catch (err) {
    console.error('Waste list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load waste records.' });
  }
});

router.post('/waste', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const parsed = createWasteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Invalid waste record details.',
      issues: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const data = parsed.data;

  // Enforce strict manual OTHER separation from the 8 AI model classes
  if (data.isManualOther) {
    if (!data.manualOtherDescription || data.manualOtherDescription.trim().length < 3) {
      res.status(400).json({
        error: 'MANUAL_OTHER_DESCRIPTION_REQUIRED',
        message: 'Provide a custom description when selecting manual OTHER waste.',
      });
      return;
    }
  } else if (!data.materialClass) {
    res.status(400).json({
      error: 'MATERIAL_CLASS_REQUIRED',
      message: 'Select one of the 8 waste material classes or mark as manual OTHER.',
    });
    return;
  }

  const pathwayRec = suggestRecoveryPathway({
    materialClass: data.isManualOther ? null : data.materialClass ?? null,
    isManualOther: data.isManualOther,
    manualOtherDescription: data.manualOtherDescription,
    isContaminated: data.isContaminated,
    isMixed: data.isMixed,
    notes: data.contaminationNotes,
  });

  const models = await getLiveModelAvailability();
  const modelStatus = models.find((m) => m.domain === 'WASTE_CLASSIFICATION');
  const wasteCode = `WR-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  try {
    const db = getDb();
    if (data.sourceComplaintId) {
      const [srcComplaint] = await db
        .select({ id: complaints.id, reporterUserId: complaints.reporterUserId })
        .from(complaints)
        .where(eq(complaints.id, data.sourceComplaintId))
        .limit(1);
      if (!srcComplaint) {
        res.status(404).json({ error: 'SOURCE_COMPLAINT_NOT_FOUND', message: 'Linked complaint was not found.' });
        return;
      }
      if (req.appUser!.role === 'CITIZEN' && srcComplaint.reporterUserId !== req.appUser!.id) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'You can only link waste records to your own complaints.' });
        return;
      }
    }
    const created = await db.transaction(async (tx) => {
      const [record] = await tx
        .insert(wasteRecords)
        .values({
          wasteCode,
          sourceComplaintId: data.sourceComplaintId ?? null,
          reportedByUserId: req.appUser!.id,
          materialClass: data.isManualOther ? null : data.materialClass ?? null,
          isManualOther: data.isManualOther,
          manualOtherDescription: data.isManualOther ? data.manualOtherDescription!.trim() : null,
          recoveryPathway: pathwayRec.pathway,
          pathwayRationale: pathwayRec.rationale,
          contaminationWarning: pathwayRec.contaminationWarning,
          contaminationNotes: data.contaminationNotes ?? null,
          estimatedWeightKg: data.estimatedWeightKg ? String(data.estimatedWeightKg) : null,
          collectionLatitude: data.collectionLatitude,
          collectionLongitude: data.collectionLongitude,
          currentStage: 'PATHWAY_SELECTED',
        })
        .returning();

      const validAiPrediction = !data.isManualOther && data.aiClassification ? data.aiClassification : null;
      const safeProbs: Record<string, number> | null = validAiPrediction?.classProbabilities
        ? Object.fromEntries(
            Object.entries(validAiPrediction.classProbabilities).filter(([k]) =>
              (WASTE_MODEL_CLASSES as readonly string[]).includes(k)
            )
          )
        : null;

      await tx.insert(wasteClassificationRecords).values(
        validAiPrediction
          ? {
              wasteRecordId: record.id,
              modelName: validAiPrediction.modelName,
              modelVersion: validAiPrediction.modelVersion ?? null,
              analysisStatus: validAiPrediction.status,
              predictedClass: validAiPrediction.predictedClass,
              confidenceScore: validAiPrediction.confidenceScore.toFixed(4),
              uncertaintyFlag:
                Boolean(validAiPrediction.uncertaintyFlag) || validAiPrediction.status === 'UNCERTAIN',
              classProbabilities: safeProbs && Object.keys(safeProbs).length > 0 ? safeProbs : null,
              userCorrectedClass:
                data.materialClass && data.materialClass !== validAiPrediction.predictedClass
                  ? data.materialClass
                  : null,
              userMarkedOther: false,
              notes:
                data.materialClass && data.materialClass !== validAiPrediction.predictedClass
                  ? `Model predicted ${validAiPrediction.predictedClass}; user overrode to ${data.materialClass}.`
                  : `Classified by ${validAiPrediction.modelName}.`,
            }
          : {
              wasteRecordId: record.id,
              modelName: 'mobilenet_v3_small',
              analysisStatus: modelStatus?.status === 'AVAILABLE' ? 'UNCERTAIN' : 'MODEL_NOT_AVAILABLE',
              predictedClass: null,
              confidenceScore: null,
              uncertaintyFlag: true,
              userCorrectedClass: data.isManualOther ? null : data.materialClass ?? null,
              userMarkedOther: data.isManualOther,
              notes: data.isManualOther
                ? 'Manual OTHER entered by user; excluded from MobileNetV3-Small inference and auto facility matching.'
                : modelStatus?.status === 'AVAILABLE'
                ? 'Manual classification recorded without running model inference on an image.'
                : 'Manual classification recorded while trained MobileNetV3-Small checkpoint is unavailable.',
            }
      );

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: req.appUser!.role,
        action: 'WASTE_RECORD_CREATED',
        entityType: 'WASTE_RECORD',
        entityId: String(record.id),
        detailsJson: {
          wasteCode,
          isManualOther: data.isManualOther,
          materialClass: record.materialClass,
          recoveryPathway: pathwayRec.pathway,
        },
      });

      return record;
    });

    res.status(201).json({
      record: created,
      pathwayRecommendation: pathwayRec,
      modelStatus: modelStatus?.status ?? 'MODEL_NOT_AVAILABLE',
    });
  } catch (err) {
    console.error('Create waste error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to create waste record.' });
  }
});

router.get('/waste/:id', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid waste record ID.' });
    return;
  }

  try {
    const db = getDb();
    const [record] = await db
      .select()
      .from(wasteRecords)
      .where(eq(wasteRecords.id, id))
      .limit(1);

    if (!record) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Waste record not found.' });
      return;
    }

    if (req.appUser!.role === 'CITIZEN' && record.reportedByUserId !== req.appUser!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Access restricted to your own waste records.' });
      return;
    }
    if (req.appUser!.role === 'WORKER') {
      const [task] = await db
        .select({ id: wasteCollectionTasks.id })
        .from(wasteCollectionTasks)
        .where(
          and(
            eq(wasteCollectionTasks.wasteRecordId, id),
            eq(wasteCollectionTasks.assignedWorkerUserId, req.appUser!.id)
          )
        )
        .limit(1);
      if (!task && record.reportedByUserId !== req.appUser!.id) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'This waste record is not assigned to your account.' });
        return;
      }
    }

    const [classifications, matches, collectionTasks, transports, deliveries, receipts, matchedFacility] =
      await Promise.all([
        db
          .select()
          .from(wasteClassificationRecords)
          .where(eq(wasteClassificationRecords.wasteRecordId, id))
          .orderBy(desc(wasteClassificationRecords.createdAt)),
        db
          .select({
            id: facilityMatches.id,
            facilityId: facilityMatches.facilityId,
            facilityName: recoveryFacilities.name,
            facilityCode: recoveryFacilities.facilityCode,
            facilityType: recoveryFacilities.facilityType,
            address: recoveryFacilities.address,
            city: recoveryFacilities.city,
            acceptedMaterials: recoveryFacilities.acceptedMaterials,
            capacityTonsPerDay: recoveryFacilities.capacityTonsPerDay,
            availableCapacityTons: recoveryFacilities.availableCapacityTons,
            operatingStatus: recoveryFacilities.operatingStatus,
            rank: facilityMatches.rank,
            isRecommended: facilityMatches.isRecommended,
            isEligible: facilityMatches.isEligible,
            distanceKm: facilityMatches.distanceKm,
            suitabilityReasons: facilityMatches.suitabilityReasons,
            rejectionReasons: facilityMatches.rejectionReasons,
          })
          .from(facilityMatches)
          .innerJoin(recoveryFacilities, eq(facilityMatches.facilityId, recoveryFacilities.id))
          .where(eq(facilityMatches.wasteRecordId, id))
          .orderBy(facilityMatches.rank),
        db
          .select()
          .from(wasteCollectionTasks)
          .where(eq(wasteCollectionTasks.wasteRecordId, id))
          .orderBy(desc(wasteCollectionTasks.createdAt)),
        db
          .select()
          .from(wasteTransportRecords)
          .where(eq(wasteTransportRecords.wasteRecordId, id))
          .orderBy(desc(wasteTransportRecords.createdAt)),
        db
          .select()
          .from(wasteDeliveryRecords)
          .where(eq(wasteDeliveryRecords.wasteRecordId, id))
          .orderBy(desc(wasteDeliveryRecords.submittedAt)),
        db
          .select()
          .from(facilityReceipts)
          .where(eq(facilityReceipts.wasteRecordId, id))
          .orderBy(desc(facilityReceipts.receivedAt)),
        record.matchedFacilityId
          ? db
              .select()
              .from(recoveryFacilities)
              .where(eq(recoveryFacilities.id, record.matchedFacilityId))
              .limit(1)
          : Promise.resolve([]),
      ]);

    res.json({
      record,
      matchedFacility: matchedFacility[0] ?? null,
      classifications,
      matches,
      collectionTasks,
      transports,
      deliveries,
      receipts,
    });
  } catch (err) {
    console.error('Waste detail error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load waste tracking timeline.' });
  }
});

/**
 * Explainable Smart Facility Matching (strictly blocks manual OTHER).
 */
router.post('/waste/:id/match-facilities', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid waste record ID.' });
    return;
  }

  try {
    const db = getDb();
    const [record] = await db
      .select()
      .from(wasteRecords)
      .where(eq(wasteRecords.id, id))
      .limit(1);

    if (!record) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Waste record not found.' });
      return;
    }

    if (req.appUser!.role === 'CITIZEN' && record.reportedByUserId !== req.appUser!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only match facilities for your own waste records.' });
      return;
    }
    if (req.appUser!.role === 'WORKER') {
      const [task] = await db
        .select({ id: wasteCollectionTasks.id })
        .from(wasteCollectionTasks)
        .where(
          and(
            eq(wasteCollectionTasks.wasteRecordId, id),
            eq(wasteCollectionTasks.assignedWorkerUserId, req.appUser!.id)
          )
        )
        .limit(1);
      if (!task && record.reportedByUserId !== req.appUser!.id) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'This waste record is not assigned to your account.' });
        return;
      }
    }

    if (record.isManualOther || !record.materialClass) {
      res.status(400).json({
        error: 'MANUAL_OTHER_EXCLUDED',
        message: 'OTHER is a manual category and cannot be automatically matched to a recovery facility.',
      });
      return;
    }

    const facilities = await db.select().from(recoveryFacilities);
    const evaluated = rankRecoveryFacilities({
      materialClass: record.materialClass,
      isManualOther: record.isManualOther,
      pathway: record.recoveryPathway,
      originLat: record.collectionLatitude,
      originLon: record.collectionLongitude,
      estimatedWeightKg: record.estimatedWeightKg ? Number(record.estimatedWeightKg) : undefined,
      facilities: facilities.map((f) => ({
        id: f.id,
        facilityCode: f.facilityCode,
        name: f.name,
        facilityType: f.facilityType,
        address: f.address,
        city: f.city,
        latitude: f.latitude,
        longitude: f.longitude,
        acceptedMaterials: f.acceptedMaterials,
        acceptedPathways: f.acceptedPathways,
        capacityTonsPerDay: Number(f.capacityTonsPerDay),
        availableCapacityTons: Number(f.availableCapacityTons),
        specialHandlingAuthorized: f.specialHandlingAuthorized,
        eWasteAuthorized: f.eWasteAuthorized,
        operatingStatus: f.operatingStatus,
        contactName: f.contactName,
        contactPhone: f.contactPhone,
        contactEmail: f.contactEmail,
      })),
    });

    await db.transaction(async (tx) => {
      await tx.delete(facilityMatches).where(eq(facilityMatches.wasteRecordId, id));
      if (evaluated.matches.length > 0) {
        await tx.insert(facilityMatches).values(
          evaluated.matches.map((m) => ({
            wasteRecordId: id,
            facilityId: m.facilityId,
            rank: m.rank,
            isRecommended: m.isRecommended,
            isEligible: m.isEligible,
            distanceKm: String(m.distanceKm),
            suitabilityReasons: m.suitabilityReasons,
            rejectionReasons: m.rejectionReasons,
          }))
        );
      }

      const best = evaluated.matches.find((m) => m.isRecommended);
      if (best) {
        await tx
          .update(wasteRecords)
          .set({
            matchedFacilityId: best.facilityId,
            currentStage:
              record.currentStage === 'IDENTIFIED' ||
              record.currentStage === 'CLASSIFIED' ||
              record.currentStage === 'PATHWAY_SELECTED'
                ? 'FACILITY_MATCHED'
                : record.currentStage,
            updatedAt: new Date(),
          })
          .where(eq(wasteRecords.id, id));
      }
    });

    const eligibleCount = evaluated.matches.filter((m) => m.isEligible).length;
    res.json({
      wasteCode: record.wasteCode,
      materialClass: record.materialClass,
      recoveryPathway: record.recoveryPathway,
      estimatedWeightKg: record.estimatedWeightKg ? Number(record.estimatedWeightKg) : null,
      totalFacilitiesCount: facilities.length,
      eligibleCount,
      matches: evaluated.matches,
      recommendedFacility: evaluated.matches.find((m) => m.isRecommended) ?? null,
    });
  } catch (err) {
    console.error('Facility matching error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to run facility matching.' });
  }
});

// Stage 5: Assign Collection (Admin)
router.post(
  '/waste/:id/assign-collection',
  requireAuthToken,
  requireAppUser,
  requireRole('ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params['id']);
    const workerUserId = Number(req.body?.workerUserId);
    if (!isValidPositiveIntId(id)) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid waste record ID.' });
      return;
    }
    if (!isValidPositiveIntId(workerUserId)) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Select a valid worker user ID.' });
      return;
    }

    try {
      const db = getDb();
      const [record] = await db
        .select({ id: wasteRecords.id })
        .from(wasteRecords)
        .where(eq(wasteRecords.id, id))
        .limit(1);
      if (!record) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Waste record not found.' });
        return;
      }
      const [worker] = await db
        .select({ id: users.id, role: users.role, isActive: users.isActive })
        .from(users)
        .where(eq(users.id, workerUserId))
        .limit(1);
      if (!worker || worker.role !== 'WORKER' || !worker.isActive) {
        res.status(400).json({ error: 'INVALID_WORKER', message: 'Selected user must be an active WORKER.' });
        return;
      }

      const task = await db.transaction(async (tx) => {
        const [createdTask] = await tx
          .insert(wasteCollectionTasks)
          .values({
            wasteRecordId: id,
            assignedWorkerUserId: workerUserId,
            assignedByUserId: req.appUser!.id,
            status: 'ASSIGNED',
          })
          .returning();

        await tx
          .update(wasteRecords)
          .set({ currentStage: 'COLLECTION_ASSIGNED', updatedAt: new Date() })
          .where(eq(wasteRecords.id, id));

        await tx.insert(auditLogs).values({
          actorUserId: req.appUser!.id,
          actorRole: 'ADMINISTRATOR',
          action: 'WASTE_COLLECTION_ASSIGNED',
          entityType: 'WASTE_RECORD',
          entityId: String(id),
          detailsJson: { workerUserId, taskId: createdTask.id },
        });

        return createdTask;
      });

      res.status(201).json({ task });
    } catch (err) {
      console.error('Assign collection error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to assign collection task.' });
    }
  }
);

async function assertWorkerAssignedToWaste(
  db: ReturnType<typeof getDb>,
  wasteRecordId: number,
  user: { id: number; role: string }
): Promise<boolean> {
  if (user.role === 'ADMINISTRATOR') return true;
  const [task] = await db
    .select({ id: wasteCollectionTasks.id })
    .from(wasteCollectionTasks)
    .where(
      and(
        eq(wasteCollectionTasks.wasteRecordId, wasteRecordId),
        eq(wasteCollectionTasks.assignedWorkerUserId, user.id)
      )
    )
    .limit(1);
  return Boolean(task);
}

// Stage 6: Mark Waste Collected (Assigned Worker or Admin)
router.post(
  '/waste/:id/collect',
  requireAuthToken,
  requireAppUser,
  requireRole('WORKER', 'ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params['id']);
    if (!isValidPositiveIntId(id)) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid waste record ID.' });
      return;
    }
    const weightCheck = parseOptionalWeightKg(req.body?.collectedWeightKg);
    if (!weightCheck.ok) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: weightCheck.message });
      return;
    }
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 500) : null;

    try {
      const db = getDb();
      const [record] = await db
        .select({ id: wasteRecords.id })
        .from(wasteRecords)
        .where(eq(wasteRecords.id, id))
        .limit(1);
      if (!record) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Waste record not found.' });
        return;
      }
      if (!(await assertWorkerAssignedToWaste(db, id, req.appUser!))) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'This waste collection task is not assigned to your account.' });
        return;
      }

      await db.transaction(async (tx) => {
        await tx
          .update(wasteCollectionTasks)
          .set({
            status: 'COLLECTED',
            collectedWeightKg: weightCheck.value !== null ? String(weightCheck.value) : null,
            collectionNotes: notes,
            collectedAt: new Date(),
          })
          .where(
            req.appUser!.role === 'WORKER'
              ? and(
                  eq(wasteCollectionTasks.wasteRecordId, id),
                  eq(wasteCollectionTasks.assignedWorkerUserId, req.appUser!.id)
                )
              : eq(wasteCollectionTasks.wasteRecordId, id)
          );

        await tx
          .update(wasteRecords)
          .set({ currentStage: 'COLLECTED', updatedAt: new Date() })
          .where(eq(wasteRecords.id, id));
      });

      res.json({ ok: true, stage: 'COLLECTED' });
    } catch (err) {
      console.error('Collect waste error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to mark waste collected.' });
    }
  }
);

// Stage 7: Record Transport (Assigned Worker or Admin)
router.post(
  '/waste/:id/transport',
  requireAuthToken,
  requireAppUser,
  requireRole('WORKER', 'ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params['id']);
    if (!isValidPositiveIntId(id)) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid waste record ID.' });
      return;
    }
    const vehicleRef = typeof req.body?.vehicleRef === 'string' ? req.body.vehicleRef.trim().slice(0, 80) : null;
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 500) : null;

    try {
      const db = getDb();
      const [record] = await db
        .select({ id: wasteRecords.id })
        .from(wasteRecords)
        .where(eq(wasteRecords.id, id))
        .limit(1);
      if (!record) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Waste record not found.' });
        return;
      }
      if (!(await assertWorkerAssignedToWaste(db, id, req.appUser!))) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'This waste record is not assigned to your account.' });
        return;
      }

      const transport = await db.transaction(async (tx) => {
        const [createdTransport] = await tx
          .insert(wasteTransportRecords)
          .values({
            wasteRecordId: id,
            carrierWorkerUserId: req.appUser!.id,
            vehicleRef,
            status: 'IN_TRANSIT',
            departedAt: new Date(),
            notes,
          })
          .returning();

        await tx
          .update(wasteRecords)
          .set({ currentStage: 'TRANSPORTED', updatedAt: new Date() })
          .where(eq(wasteRecords.id, id));

        return createdTransport;
      });

      res.status(201).json({ transport, stage: 'TRANSPORTED' });
    } catch (err) {
      console.error('Transport waste error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to record transport.' });
    }
  }
);

// Stage 8: Submit Delivery (Assigned Worker or Admin)
router.post(
  '/waste/:id/deliver',
  requireAuthToken,
  requireAppUser,
  requireRole('WORKER', 'ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params['id']);
    const destinationFacilityId = Number(req.body?.destinationFacilityId);
    const notes = typeof req.body?.deliveryNotes === 'string' ? req.body.deliveryNotes.trim().slice(0, 500) : null;

    if (!isValidPositiveIntId(id)) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid waste record ID.' });
      return;
    }
    if (!isValidPositiveIntId(destinationFacilityId)) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid destination facility ID required.' });
      return;
    }
    const weightCheck = parseOptionalWeightKg(req.body?.deliveredWeightKg);
    if (!weightCheck.ok) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: weightCheck.message });
      return;
    }

    try {
      const db = getDb();
      const [record] = await db
        .select({ id: wasteRecords.id })
        .from(wasteRecords)
        .where(eq(wasteRecords.id, id))
        .limit(1);
      if (!record) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Waste record not found.' });
        return;
      }
      if (!(await assertWorkerAssignedToWaste(db, id, req.appUser!))) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'This waste record is not assigned to your account.' });
        return;
      }
      const [facility] = await db
        .select({ id: recoveryFacilities.id })
        .from(recoveryFacilities)
        .where(eq(recoveryFacilities.id, destinationFacilityId))
        .limit(1);
      if (!facility) {
        res.status(404).json({ error: 'FACILITY_NOT_FOUND', message: 'Destination recovery facility not found.' });
        return;
      }

      const delivery = await db.transaction(async (tx) => {
        const [createdDelivery] = await tx
          .insert(wasteDeliveryRecords)
          .values({
            wasteRecordId: id,
            destinationFacilityId,
            submittedByWorkerUserId: req.appUser!.id,
            deliveredWeightKg: weightCheck.value !== null ? String(weightCheck.value) : null,
            deliveryNotes: notes,
          })
          .returning();

        await tx
          .update(wasteTransportRecords)
          .set({ status: 'ARRIVED', arrivedAt: new Date() })
          .where(eq(wasteTransportRecords.wasteRecordId, id));

        await tx
          .update(wasteRecords)
          .set({
            matchedFacilityId: destinationFacilityId,
            currentStage: 'DELIVERY_SUBMITTED',
            updatedAt: new Date(),
          })
          .where(eq(wasteRecords.id, id));

        return createdDelivery;
      });

      res.status(201).json({ delivery, stage: 'DELIVERY_SUBMITTED' });
    } catch (err) {
      console.error('Delivery error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to submit delivery.' });
    }
  }
);

// Stage 9: Confirm Facility Receipt (Admin)
router.post(
  '/waste/:id/confirm-receipt',
  requireAuthToken,
  requireAppUser,
  requireRole('ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params['id']);
    const facilityId = Number(req.body?.facilityId);
    const notes = typeof req.body?.receiptNotes === 'string' ? req.body.receiptNotes.trim().slice(0, 500) : null;

    if (!isValidPositiveIntId(id)) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid waste record ID.' });
      return;
    }
    if (!isValidPositiveIntId(facilityId)) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid facility ID required.' });
      return;
    }
    const weightCheck = parseOptionalWeightKg(req.body?.receivedWeightKg);
    if (!weightCheck.ok) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: weightCheck.message });
      return;
    }

    try {
      const db = getDb();
      const receiptNumber = `RCP-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      const txResult = await db.transaction(async (tx) => {
        const [record] = await tx
          .select({ id: wasteRecords.id })
          .from(wasteRecords)
          .where(eq(wasteRecords.id, id))
          .for('update')
          .limit(1);
        if (!record) {
          return { kind: 'NOT_FOUND' as const };
        }

        const [facility] = await tx
          .select({
            id: recoveryFacilities.id,
            availableCapacityTons: recoveryFacilities.availableCapacityTons,
          })
          .from(recoveryFacilities)
          .where(eq(recoveryFacilities.id, facilityId))
          .for('update')
          .limit(1);
        if (!facility) {
          return { kind: 'FACILITY_NOT_FOUND' as const };
        }

        const [existingReceipt] = await tx
          .select({ id: facilityReceipts.id, receiptNumber: facilityReceipts.receiptNumber })
          .from(facilityReceipts)
          .where(eq(facilityReceipts.wasteRecordId, id))
          .limit(1);
        if (existingReceipt) {
          return { kind: 'ALREADY_CONFIRMED' as const, existingReceipt };
        }

        const [createdReceipt] = await tx
          .insert(facilityReceipts)
          .values({
            wasteRecordId: id,
            facilityId,
            confirmedByUserId: req.appUser!.id,
            receiptNumber,
            receivedWeightKg: weightCheck.value !== null ? String(weightCheck.value) : null,
            processingStatus: 'RECEIPT_CONFIRMED',
            receiptNotes: notes,
          })
          .returning();

        // Atomically decrement available facility capacity inside row-locked transaction
        if (weightCheck.value !== null && weightCheck.value > 0) {
          const receivedTons = (weightCheck.value / 1000).toFixed(6);
          await tx
            .update(recoveryFacilities)
            .set({
              availableCapacityTons: sql`ROUND(GREATEST(0, ${recoveryFacilities.availableCapacityTons} - ${receivedTons}::numeric), 2)`,
              updatedAt: new Date(),
            })
            .where(eq(recoveryFacilities.id, facilityId));
        }

        await tx
          .update(wasteRecords)
          .set({ currentStage: 'RECEIPT_CONFIRMED', updatedAt: new Date() })
          .where(eq(wasteRecords.id, id));

        await tx.insert(auditLogs).values({
          actorUserId: req.appUser!.id,
          actorRole: 'ADMINISTRATOR',
          action: 'FACILITY_RECEIPT_CONFIRMED',
          entityType: 'WASTE_RECORD',
          entityId: String(id),
          detailsJson: {
            facilityId,
            receiptNumber,
            receivedWeightKg: weightCheck.value,
          },
        });

        return { kind: 'OK' as const, receipt: createdReceipt };
      });

      if (txResult.kind === 'NOT_FOUND') {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Waste record not found.' });
        return;
      }
      if (txResult.kind === 'FACILITY_NOT_FOUND') {
        res.status(404).json({ error: 'FACILITY_NOT_FOUND', message: 'Recovery facility not found.' });
        return;
      }
      if (txResult.kind === 'ALREADY_CONFIRMED') {
        res.status(409).json({
          error: 'RECEIPT_ALREADY_CONFIRMED',
          message: `Receipt has already been confirmed for this waste record (${txResult.existingReceipt.receiptNumber}).`,
          receiptId: txResult.existingReceipt.id,
        });
        return;
      }

      res.status(201).json({ receipt: txResult.receipt, stage: 'RECEIPT_CONFIRMED' });
    } catch (err) {
      console.error('Confirm receipt error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to confirm facility receipt.' });
    }
  }
);

// Stage 10: Confirm Recovery / Processing & Award Citizen Karma (Admin)
router.post(
  '/waste/:id/confirm-recovery',
  requireAuthToken,
  requireAppUser,
  requireRole('ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params['id']);
    if (!isValidPositiveIntId(id)) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid waste record ID.' });
      return;
    }

    try {
      const db = getDb();
      const [record] = await db
        .select()
        .from(wasteRecords)
        .where(eq(wasteRecords.id, id))
        .limit(1);
      if (!record) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Waste record not found.' });
        return;
      }

      await db.transaction(async (tx) => {
        await tx
          .update(facilityReceipts)
          .set({ processingStatus: 'RECOVERY_CONFIRMED', recoveryConfirmedAt: new Date() })
          .where(eq(facilityReceipts.wasteRecordId, id));

        await tx
          .update(wasteRecords)
          .set({ currentStage: 'RECOVERY_CONFIRMED', updatedAt: new Date() })
          .where(eq(wasteRecords.id, id));

        // Award KarmaScore once using unique referenceKey
        const refKey = `WASTE_RECOVERY_${id}`;
        const existingTx = await tx
          .select({ id: karmaTransactions.id })
          .from(karmaTransactions)
          .where(eq(karmaTransactions.referenceKey, refKey))
          .limit(1);

        if (existingTx.length === 0) {
          const [cp] = await tx
            .select()
            .from(citizenProfiles)
            .where(eq(citizenProfiles.userId, record.reportedByUserId))
            .limit(1);

          if (cp) {
            await tx.insert(karmaTransactions).values({
              userId: record.reportedByUserId,
              txType: 'EARNED',
              pointsDelta: KARMA_RULES.RECOVERY_CONFIRMED.points,
              ruleCode: KARMA_RULES.RECOVERY_CONFIRMED.code,
              referenceKey: refKey,
              wasteRecordId: id,
              reason: KARMA_RULES.RECOVERY_CONFIRMED.label,
              approvedByUserId: req.appUser!.id,
            });

            const newRecovery = cp.recoveryContributionsCount + 1;
            const achievements = computeCitizenAchievements({
              verifiedReports: cp.verifiedReportsCount,
              resolvedReports: cp.verifiedReportsCount,
              recoveryContributions: newRecovery,
            });

            await tx
              .update(citizenProfiles)
              .set({
                karmaScore: cp.karmaScore + KARMA_RULES.RECOVERY_CONFIRMED.points,
                recoveryContributionsCount: newRecovery,
                achievements,
                updatedAt: new Date(),
              })
              .where(eq(citizenProfiles.id, cp.id));
          }
        }
      });

      res.json({ ok: true, stage: 'RECOVERY_CONFIRMED' });
    } catch (err) {
      console.error('Confirm recovery error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to confirm recovery.' });
    }
  }
);

export default router;
