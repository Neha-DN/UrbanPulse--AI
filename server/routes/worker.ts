import crypto from 'crypto';
import fs from 'node:fs';
import { Router } from 'express';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../src/db/index.ts';
import {
  aiAnalysisRecords,
  auditLogs,
  complaintAssignments,
  complaintImages,
  complaintStatusHistory,
  complaints,
  departments,
  notifications,
  slaRecords,
  users,
  verificationRecords,
  wasteCollectionTasks,
  wasteRecords,
  workerPerformanceRecords,
  workerProfiles,
} from '../../src/db/schema.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
  requireRole,
} from '../middleware/auth.ts';
import { evaluateEvidenceQuality } from '../services/domainLogic.ts';
import {
  analyzeEvidenceImageWithBridge,
  type EvidenceAnalysisBridgeResult,
  type KnownEvidenceHashEntry,
} from '../services/evidenceAnalyzerClient.ts';
import { resolveUploadPath } from '../services/upload.ts';
import {
  computeWorkerKarmaFromDb,
  deriveWorkerAchievements,
  listWorkerKarmaEvents,
} from '../services/workerKarma.ts';
import {
  SAFE_UPLOAD_KEY_REGEX,
  canWorkerStartTask,
  canWorkerSubmitResolution,
  isValidPositiveIntId,
} from '../services/workflowGuards.ts';

const router = Router();

router.use(requireAuthToken, requireAppUser, requireRole('WORKER'));

async function assertWorkerOwnsTask(workerUserId: number, complaintId: number) {
  const db = getDb();
  const [assignment] = await db
    .select()
    .from(complaintAssignments)
    .where(
      and(
        eq(complaintAssignments.complaintId, complaintId),
        eq(complaintAssignments.workerUserId, workerUserId),
        eq(complaintAssignments.isActive, true)
      )
    )
    .limit(1);
  return assignment ?? null;
}

router.get('/tasks', async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const userId = req.appUser!.id;

    const assigned = await db
      .select({
        complaintId: complaintAssignments.complaintId,
        acknowledgedAt: complaintAssignments.acknowledgedAt,
        assignmentNotes: complaintAssignments.notes,
        assignedAt: complaintAssignments.assignedAt,
      })
      .from(complaintAssignments)
      .where(
        and(
          eq(complaintAssignments.workerUserId, userId),
          eq(complaintAssignments.isActive, true)
        )
      );

    if (assigned.length === 0) {
      res.json({ tasks: [] });
      return;
    }

    const ids = assigned.map((a) => a.complaintId);
    const metaById = new Map(assigned.map((a) => [a.complaintId, a]));

    const rows = await db
      .select({
        id: complaints.id,
        trackingCode: complaints.trackingCode,
        title: complaints.title,
        description: complaints.description,
        category: complaints.category,
        priority: complaints.priority,
        status: complaints.status,
        latitude: complaints.latitude,
        longitude: complaints.longitude,
        addressText: complaints.addressText,
        wardOrZone: complaints.wardOrZone,
        locationSource: complaints.locationSource,
        slaDeadlineAt: complaints.slaDeadlineAt,
        isDrainageFollowUp: complaints.isDrainageFollowUp,
        requiresFollowUpTransport: complaints.requiresFollowUpTransport,
        parentComplaintId: complaints.parentComplaintId,
        reportedAt: complaints.reportedAt,
      })
      .from(complaints)
      .where(inArray(complaints.id, ids))
      .orderBy(desc(complaints.reportedAt));

    res.json({
      tasks: rows.map((row) => ({
        ...row,
        assignment: metaById.get(row.id) ?? null,
      })),
    });
  } catch (err) {
    console.error('Worker tasks error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load assigned tasks.' });
  }
});

router.post('/tasks/:id/acknowledge', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  if (!isValidPositiveIntId(complaintId)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid task ID.' });
    return;
  }
  const assignment = await assertWorkerOwnsTask(req.appUser!.id, complaintId);
  if (!assignment) {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Task is not assigned to your account.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db
      .select({ status: complaints.status })
      .from(complaints)
      .where(eq(complaints.id, complaintId))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Task not found.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(complaintAssignments)
        .set({ acknowledgedAt: new Date() })
        .where(eq(complaintAssignments.id, assignment.id));

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: existing.status,
        changedByUserId: req.appUser!.id,
        reason: 'Worker acknowledged the assigned task.',
      });
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Acknowledge error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to acknowledge task.' });
  }
});

router.post('/tasks/:id/start', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  if (!isValidPositiveIntId(complaintId)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid task ID.' });
    return;
  }
  const assignment = await assertWorkerOwnsTask(req.appUser!.id, complaintId);
  if (!assignment) {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Task is not assigned to your account.' });
    return;
  }

  const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 1000) : '';

  try {
    const db = getDb();
    const [existing] = await db
      .select({ status: complaints.status })
      .from(complaints)
      .where(eq(complaints.id, complaintId))
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Task not found.' });
      return;
    }
    if (!canWorkerStartTask(existing.status)) {
      res.status(409).json({
        error: 'INVALID_STATE',
        message: `Task cannot be started from status ${existing.status}.`,
      });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(complaints)
        .set({ status: 'IN_PROGRESS', updatedAt: new Date() })
        .where(eq(complaints.id, complaintId));

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: 'IN_PROGRESS',
        changedByUserId: req.appUser!.id,
        reason: notes || 'Field worker started work on this task.',
      });
    });

    res.json({ ok: true, status: 'IN_PROGRESS' });
  } catch (err) {
    console.error('Start task error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to start task.' });
  }
});

router.post('/tasks/:id/notes', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  if (!isValidPositiveIntId(complaintId)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid task ID.' });
    return;
  }
  const assignment = await assertWorkerOwnsTask(req.appUser!.id, complaintId);
  if (!assignment) {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Task is not assigned to your account.' });
    return;
  }

  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  if (note.length < 3 || note.length > 1000) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Progress note must be 3–1000 characters.' });
    return;
  }

  try {
    const db = getDb();
    const [c] = await db
      .select({ status: complaints.status })
      .from(complaints)
      .where(eq(complaints.id, complaintId))
      .limit(1);
    if (!c) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Task not found.' });
      return;
    }

    await db.insert(complaintStatusHistory).values({
      complaintId,
      fromStatus: c.status,
      toStatus: c.status,
      changedByUserId: req.appUser!.id,
      reason: `Worker note: ${note}`,
    });

    res.status(201).json({ ok: true });
  } catch (err) {
    console.error('Worker note error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to save note.' });
  }
});

const submitResolutionSchema = z.object({
  workerNotes: z.string().trim().min(5).max(2000),
  afterImage: z
    .object({
      storageKey: z.string().trim().regex(SAFE_UPLOAD_KEY_REGEX, 'Invalid uploaded image key.'),
      originalFilename: z.string().trim().max(160),
      mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
      sizeBytes: z.number().int().positive().max(8 * 1024 * 1024),
      sha256Hash: z.string().trim().max(128).optional().nullable(),
      clientBrightness: z.number().min(0).max(255).optional().nullable(),
      clientSharpness: z.number().min(0).max(10000).optional().nullable(),
    })
    .optional()
    .nullable(),
  remainingDebris: z.boolean().optional(),
  debrisDescription: z.string().trim().max(500).optional().nullable(),
  estimatedDebrisWeightKg: z.number().positive().max(50000).optional().nullable(),
});

/**
 * Worker submits resolution evidence for admin verification.
 * Runs preliminary quality checks (NEVER accuses fraud automatically).
 * Supports Special Drainage Follow-Up Relay: creates linked transport task when debris remains.
 */
router.post('/tasks/:id/submit-resolution', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  if (!isValidPositiveIntId(complaintId)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid task ID.' });
    return;
  }
  const assignment = await assertWorkerOwnsTask(req.appUser!.id, complaintId);
  if (!assignment) {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Task is not assigned to your account.' });
    return;
  }

  const parsed = submitResolutionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Please provide resolution notes (min 5 chars) and valid image metadata.',
      issues: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const data = parsed.data;

  try {
    const db = getDb();
    const [complaint] = await db
      .select()
      .from(complaints)
      .where(eq(complaints.id, complaintId))
      .limit(1);

    if (!complaint) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }
    if (!canWorkerSubmitResolution(complaint.status)) {
      res.status(409).json({
        error: 'INVALID_STATE',
        message: `Resolution evidence cannot be submitted when status is ${complaint.status}.`,
      });
      return;
    }

    const [beforeImg] = await db
      .select()
      .from(complaintImages)
      .where(and(eq(complaintImages.complaintId, complaintId), eq(complaintImages.imageRole, 'BEFORE')))
      .limit(1);

    const baseQuality = evaluateEvidenceQuality({
      hasAfterImage: Boolean(data.afterImage),
      beforeSha256: beforeImg?.sha256Hash ?? null,
      afterSha256: data.afterImage?.sha256Hash ?? null,
      afterSizeBytes: data.afterImage?.sizeBytes ?? null,
      clientBrightness: data.afterImage?.clientBrightness ?? null,
      clientSharpness: data.afterImage?.clientSharpness ?? null,
    });

    // Optional real OpenCV Evidence Quality Analysis via EVIDENCE_CHECKER_SERVICE_URL
    let openCvResult: EvidenceAnalysisBridgeResult | null = null;
    if (data.afterImage) {
      const afterPath = resolveUploadPath(data.afterImage.storageKey);
      if (afterPath) {
        const afterBuffer = fs.readFileSync(afterPath);
        let beforeBuffer: Buffer | null = null;
        if (beforeImg) {
          const bPath = resolveUploadPath(beforeImg.storageKey);
          if (bPath) {
            beforeBuffer = fs.readFileSync(bPath);
          }
        }
        const recentOtherImages = await db
          .select({
            storageKey: complaintImages.storageKey,
            sha256Hash: complaintImages.sha256Hash,
            metadataJson: complaintImages.metadataJson,
          })
          .from(complaintImages)
          .where(ne(complaintImages.complaintId, complaintId))
          .orderBy(desc(complaintImages.createdAt))
          .limit(100);
        const knownHashes: KnownEvidenceHashEntry[] = [];
        for (const r of recentOtherImages) {
          const dhash =
            r.metadataJson && typeof r.metadataJson['perceptualHash'] === 'string'
              ? r.metadataJson['perceptualHash']
              : null;
          if (r.sha256Hash || dhash) {
            knownHashes.push({ label: r.storageKey, sha256: r.sha256Hash, dhash });
          }
        }
        openCvResult = await analyzeEvidenceImageWithBridge({
          afterBuffer,
          afterFilename: data.afterImage.originalFilename,
          beforeBuffer,
          beforeFilename: beforeImg?.originalFilename,
          beforeSha256: beforeImg?.sha256Hash ?? null,
          knownHashes,
        });
      }
    }

    const mergedFlags = Array.from(
      new Set([...baseQuality.flags, ...(openCvResult?.available ? openCvResult.flags : [])])
    );
    const quality = {
      flags: mergedFlags,
      flaggedForHumanReview: mergedFlags.length > 0,
      summary: openCvResult?.available
        ? openCvResult.reasons.join(' ')
        : baseQuality.summary,
      openCvStatus: openCvResult?.status ?? 'MODEL_NOT_AVAILABLE',
      openCvAvailable: Boolean(openCvResult?.available),
      blurScore: openCvResult?.blurScore ?? data.afterImage?.clientSharpness ?? null,
      brightnessScore: openCvResult?.brightnessScore ?? data.afterImage?.clientBrightness ?? null,
      duplicateWarning: Boolean(openCvResult?.duplicateWarning),
    };

    const outcome = await db.transaction(async (tx) => {
      let afterImageId: number | null = null;
      if (data.afterImage) {
        const [insertedImg] = await tx
          .insert(complaintImages)
          .values({
            complaintId,
            uploadedByUserId: req.appUser!.id,
            imageRole: 'AFTER',
            storageKey: data.afterImage.storageKey,
            originalFilename: data.afterImage.originalFilename,
            mimeType: data.afterImage.mimeType,
            sizeBytes: data.afterImage.sizeBytes,
            sha256Hash: openCvResult?.sha256Hash ?? data.afterImage.sha256Hash ?? null,
            metadataJson: {
              clientBrightness: data.afterImage.clientBrightness ?? null,
              clientSharpness: data.afterImage.clientSharpness ?? null,
              perceptualHash: openCvResult?.perceptualHash ?? null,
              openCvStatus: openCvResult?.status ?? 'MODEL_NOT_AVAILABLE',
              openCvResolution: openCvResult?.resolution ?? null,
              openCvBlurScore: openCvResult?.blurScore ?? null,
              openCvBrightnessScore: openCvResult?.brightnessScore ?? null,
            },
          })
          .returning();
        afterImageId = insertedImg.id;
        const resolvedAfterSha = openCvResult?.sha256Hash ?? data.afterImage.sha256Hash ?? null;
        if (resolvedAfterSha) {
          await tx
            .update(aiAnalysisRecords)
            .set({ imageId: afterImageId })
            .where(
              and(
                eq(aiAnalysisRecords.complaintId, complaintId),
                eq(aiAnalysisRecords.modelDomain, 'EVIDENCE_QUALITY'),
                sql`${aiAnalysisRecords.imageId} IS NULL`,
                sql`${aiAnalysisRecords.rawOutputJson}->>'source' = 'WORKER_EVIDENCE_ANALYZE'`,
                sql`${aiAnalysisRecords.rawOutputJson}->>'afterSha256' = ${resolvedAfterSha}`
              )
            );
        }
      }

      const dhashMatch = openCvResult?.duplicateMatches.find(
        (m) => typeof m.hammingDistance === 'number'
      );
      const similarityMetric = dhashMatch
        ? Math.max(0, Math.min(1, 1 - (dhashMatch.hammingDistance ?? 64) / 64)).toFixed(4)
        : openCvResult?.duplicateWarning
        ? '1.0000'
        : null;

      const resolvedBrightness =
        openCvResult?.brightnessScore ?? data.afterImage?.clientBrightness ?? null;
      const resolvedBlur =
        openCvResult?.blurScore ?? data.afterImage?.clientSharpness ?? null;

      const [verification] = await tx
        .insert(verificationRecords)
        .values({
          complaintId,
          beforeImageId: beforeImg?.id ?? null,
          afterImageId,
          workerNotes: data.workerNotes,
          qualityFlags: quality.flags,
          brightnessMetric:
            resolvedBrightness !== null && Number.isFinite(resolvedBrightness)
              ? Math.min(99999.999, Math.max(0, resolvedBrightness)).toFixed(3)
              : null,
          blurMetric:
            resolvedBlur !== null && Number.isFinite(resolvedBlur)
              ? Math.min(99999.999, Math.max(0, resolvedBlur)).toFixed(3)
              : null,
          similarityMetric,
          flaggedForHumanReview: quality.flaggedForHumanReview,
          outcome: 'PENDING',
        })
        .returning();

      if (data.afterImage) {
        await tx.insert(aiAnalysisRecords).values({
          complaintId,
          imageId: afterImageId,
          modelDomain: 'EVIDENCE_QUALITY',
          modelName: openCvResult?.modelName ?? 'OpenCV Evidence Quality Analyzer',
          modelVersion: openCvResult?.modelVersion ?? null,
          status: openCvResult?.available
            ? openCvResult.status === 'PASSED'
              ? 'COMPLETED'
              : 'UNCERTAIN'
            : 'MODEL_NOT_AVAILABLE',
          predictedLabel: openCvResult?.available ? openCvResult.status : null,
          confidenceScore: null,
          uncertaintyFlag: !openCvResult?.available || openCvResult.status !== 'PASSED',
          explanationText: quality.summary,
          rawOutputJson: {
            source: 'WORKER_SUBMIT_RESOLUTION',
            verificationId: verification.id,
            flags: quality.flags,
            blurScore: openCvResult?.blurScore ?? null,
            brightnessScore: openCvResult?.brightnessScore ?? null,
            resolution: openCvResult?.resolution ?? null,
            duplicateWarning: Boolean(openCvResult?.duplicateWarning),
            requiresHumanReview: true,
            canAutoResolve: false,
          },
        });
      }

      let followUpComplaint = null;

      // Special Drainage Cleanup Follow-Up Relay (deduplicated on worker resubmission)
      if (complaint.category === 'BLOCKED_DRAINAGE' && data.remainingDebris) {
        const [existingFollowUp] = await tx
          .select()
          .from(complaints)
          .where(eq(complaints.parentComplaintId, complaint.id))
          .limit(1);

        if (!existingFollowUp) {
          const [swmDept] = await tx
            .select({ id: departments.id })
            .from(departments)
            .where(eq(departments.code, 'SWM'))
            .limit(1);

          const now = new Date();
          const followUpDue = new Date(now.getTime() + 24 * 3600 * 1000);
          const followUpCode = `UP-FU-${now.getFullYear()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

          const [fu] = await tx
          .insert(complaints)
          .values({
            trackingCode: followUpCode,
            reporterUserId: complaint.reporterUserId,
            parentComplaintId: complaint.id,
            isDrainageFollowUp: true,
            category: 'GARBAGE',
            title: `Follow-up debris transport for ${complaint.trackingCode}`,
            description:
              data.debrisDescription ||
              `Accumulated mud/debris left after clearing blocked drain ${complaint.trackingCode}. Requires collection and transport before parent issue can close.`,
            priority: 'HIGH',
            priorityFactors: ['Linked drainage cleanup follow-up transport task'],
            status: 'AWAITING_ASSIGNMENT',
            assignedDepartmentId: swmDept?.id ?? complaint.assignedDepartmentId,
            latitude: complaint.latitude,
            longitude: complaint.longitude,
            addressText: complaint.addressText,
            wardOrZone: complaint.wardOrZone,
            locationSource: complaint.locationSource,
            slaDeadlineAt: followUpDue,
            reportedAt: now,
          })
          .returning();

        await tx.insert(slaRecords).values({
          complaintId: fu.id,
          targetHours: 24,
          startedAt: now,
          dueAt: followUpDue,
        });

        await tx.insert(complaintStatusHistory).values({
          complaintId: fu.id,
          fromStatus: null,
          toStatus: 'AWAITING_ASSIGNMENT',
          changedByUserId: req.appUser!.id,
          reason: `Created automatically from drainage cleanup report on ${complaint.trackingCode}.`,
        });

        // Create linked WasteRecord flagged for human review/classification
        const wasteCode = `WR-${now.getFullYear()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        await tx.insert(wasteRecords).values({
          wasteCode,
          sourceComplaintId: fu.id,
          reportedByUserId: req.appUser!.id,
          materialClass: 'RESIDUAL',
          isManualOther: false,
          recoveryPathway: 'NEEDS_REVIEW',
          pathwayRationale: 'Drainage silt/debris requires inspection prior to facility routing.',
          contaminationWarning: true,
          contaminationNotes: data.debrisDescription ?? 'Drainage cleanup debris/silt',
          estimatedWeightKg: data.estimatedDebrisWeightKg ? String(data.estimatedDebrisWeightKg) : null,
          collectionLatitude: complaint.latitude,
          collectionLongitude: complaint.longitude,
          currentStage: 'IDENTIFIED',
        });

          followUpComplaint = fu;
        }
      }

      await tx
        .update(complaints)
        .set({
          status: 'AWAITING_VERIFICATION',
          requiresFollowUpTransport: Boolean(complaint.requiresFollowUpTransport || followUpComplaint),
          updatedAt: new Date(),
        })
        .where(eq(complaints.id, complaintId));

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: complaint.status,
        toStatus: 'AWAITING_VERIFICATION',
        changedByUserId: req.appUser!.id,
        reason: followUpComplaint
          ? `Resolution submitted with remaining debris. Linked follow-up transport task ${followUpComplaint.trackingCode} created.`
          : 'Resolution evidence submitted for administrator verification.',
      });

      const admins = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.role, 'ADMINISTRATOR'));
      if (admins.length > 0) {
        await tx.insert(notifications).values(
          admins.map((a) => ({
            userId: a.id,
            title: quality.flaggedForHumanReview
              ? `Evidence flagged for review: ${complaint.trackingCode}`
              : `Verification pending: ${complaint.trackingCode}`,
            message: quality.flaggedForHumanReview
              ? `Quality flags: ${quality.flags.join(', ')}`
              : `Worker submitted resolution proof for ${complaint.title}.`,
            category: 'VERIFICATION_PENDING',
            linkPath: '/admin/complaints',
          }))
        );
      }

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'WORKER',
        action: 'RESOLUTION_SUBMITTED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: {
          verificationId: verification.id,
          qualityFlags: quality.flags,
          followUpCreated: followUpComplaint?.trackingCode ?? null,
        },
        ipAddress: req.ip ?? null,
      });

      return { verification, followUpComplaint };
    });

    res.status(201).json({
      verification: outcome.verification,
      qualityAssessment: quality,
      followUpTask: outcome.followUpComplaint,
    });
  } catch (err) {
    console.error('Submit resolution error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to submit resolution proof.' });
  }
});

router.get('/waste-tasks', async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const tasks = await db
      .select({
        taskId: wasteCollectionTasks.id,
        taskStatus: wasteCollectionTasks.status,
        collectedWeightKg: wasteCollectionTasks.collectedWeightKg,
        collectionNotes: wasteCollectionTasks.collectionNotes,
        collectedAt: wasteCollectionTasks.collectedAt,
        wasteRecordId: wasteRecords.id,
        wasteCode: wasteRecords.wasteCode,
        materialClass: wasteRecords.materialClass,
        isManualOther: wasteRecords.isManualOther,
        manualOtherDescription: wasteRecords.manualOtherDescription,
        recoveryPathway: wasteRecords.recoveryPathway,
        currentStage: wasteRecords.currentStage,
        estimatedWeightKg: wasteRecords.estimatedWeightKg,
        collectionLatitude: wasteRecords.collectionLatitude,
        collectionLongitude: wasteRecords.collectionLongitude,
        matchedFacilityId: wasteRecords.matchedFacilityId,
      })
      .from(wasteCollectionTasks)
      .innerJoin(wasteRecords, eq(wasteCollectionTasks.wasteRecordId, wasteRecords.id))
      .where(eq(wasteCollectionTasks.assignedWorkerUserId, req.appUser!.id))
      .orderBy(desc(wasteCollectionTasks.createdAt));

    res.json({ tasks });
  } catch (err) {
    console.error('Worker waste tasks error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load waste tasks.' });
  }
});

router.get('/performance', async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const userId = req.appUser!.id;

    const [karma, reviews, events] = await Promise.all([
      computeWorkerKarmaFromDb(db, userId),
      db
        .select()
        .from(workerPerformanceRecords)
        .where(eq(workerPerformanceRecords.workerUserId, userId))
        .orderBy(desc(workerPerformanceRecords.createdAt)),
      listWorkerKarmaEvents(db, userId, 100),
    ]);

    res.json({
      profile: karma
        ? {
            employeeId: karma.employeeId,
            assignedArea: karma.assignedArea,
            departmentName: karma.departmentName,
            isAvailable: karma.isAvailable,
          }
        : null,
      achievements: karma ? deriveWorkerAchievements(karma) : [],
      liveMetrics: karma
        ? {
            tasksAssigned: karma.tasksAssigned,
            tasksCompleted: karma.tasksCompleted,
            tasksOverdue: karma.tasksOverdue,
            onTimePercent: karma.onTimePercent,
            slaCompliancePercent: karma.slaCompliancePercent,
            verificationSuccessPercent: karma.verificationSuccessPercent,
            verificationRejected: karma.verificationRejected,
            reopenedTasks: karma.reopenedTasks,
            avgCitizenRating: karma.avgCitizenRating,
            feedbackCount: karma.feedbackCount,
            computedScore: karma.karmaScore,
            karmaBadge: karma.karmaBadge,
          }
        : null,
      summary: karma,
      events,
      reviews,
    });
  } catch (err) {
    console.error('Worker performance error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load performance metrics.' });
  }
});

/**
 * Worker toggles their own field availability status in PostgreSQL.
 */
router.patch('/availability', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({ isAvailable: z.boolean() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Boolean isAvailable is required.' });
    return;
  }

  try {
    const db = getDb();
    const userId = req.appUser!.id;
    const [updated] = await db
      .update(workerProfiles)
      .set({ isAvailable: parsed.data.isAvailable, updatedAt: new Date() })
      .where(eq(workerProfiles.userId, userId))
      .returning({ isAvailable: workerProfiles.isAvailable });

    if (!updated) {
      res.status(404).json({ error: 'WORKER_PROFILE_NOT_FOUND', message: 'No worker profile linked to this account.' });
      return;
    }

    await db.insert(auditLogs).values({
      actorUserId: userId,
      actorRole: 'WORKER',
      action: 'WORKER_AVAILABILITY_UPDATED',
      entityType: 'WORKER',
      entityId: String(userId),
      detailsJson: { isAvailable: updated.isAvailable },
      ipAddress: req.ip ?? null,
    });

    res.json({ ok: true, isAvailable: updated.isAvailable });
  } catch (err) {
    console.error('Worker availability update error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update availability.' });
  }
});

export default router;
