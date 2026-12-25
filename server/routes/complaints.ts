import crypto from 'crypto';
import { Router } from 'express';
import { and, desc, eq, gte, ilike, inArray, lte, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../src/db/index.ts';
import {
  aiAnalysisRecords,
  auditLogs,
  complaintAssignments,
  complaintFeedback,
  complaintImages,
  complaintStatusHistory,
  complaints,
  departments,
  escalationRecords,
  notifications,
  recoveryFacilities,
  slaPolicies,
  slaRecords,
  users,
  verificationRecords,
  wasteRecords,
} from '../../src/db/schema.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
  requireRole,
} from '../middleware/auth.ts';
import { syncWorkerKarmaAndRecordEvent } from '../services/workerKarma.ts';
import { getModelAvailability } from '../services/aiRegistry.ts';
import { evaluateComplaintPriority, haversineDistanceKm } from '../services/domainLogic.ts';
import { SAFE_UPLOAD_KEY_REGEX, getPgErrorCode } from '../services/workflowGuards.ts';

const router = Router();

const createComplaintSchema = z.object({
  category: z.enum([
    'GARBAGE',
    'POTHOLE_ROAD_DAMAGE',
    'BLOCKED_DRAINAGE',
    'WATERLOGGING',
    'OTHER',
  ]),
  customCategoryLabel: z.string().trim().max(100).optional().nullable(),
  title: z.string().trim().min(4).max(140),
  description: z.string().trim().min(10).max(2000),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  addressText: z.string().trim().max(300).optional().nullable(),
  wardOrZone: z.string().trim().max(120).optional().nullable(),
  locationSource: z.enum(['GPS', 'MANUAL_MAP', 'SEARCH']).default('MANUAL_MAP'),
  locationAccuracyMeters: z.number().finite().min(0).max(100000).optional().nullable(),
  safetyHazard: z.boolean().optional(),
  roadObstruction: z.boolean().optional(),
  idempotencyKey: z.string().trim().max(128).optional().nullable(),
  images: z
    .array(
      z.object({
        storageKey: z.string().trim().regex(SAFE_UPLOAD_KEY_REGEX, 'Invalid uploaded image key.'),
        originalFilename: z.string().trim().max(160),
        mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
        sizeBytes: z.number().int().positive().max(8 * 1024 * 1024),
        sha256Hash: z.string().trim().max(128).optional().nullable(),
        metadataJson: z.record(z.string(), z.unknown()).optional().nullable(),
      })
    )
    .max(4)
    .optional(),
  aiAnalysis: z
    .object({
      status: z.enum(['COMPLETED', 'UNCERTAIN']),
      modelName: z.string().trim().max(120),
      predictedCategory: z
        .enum([
          'GARBAGE',
          'POTHOLE_ROAD_DAMAGE',
          'BLOCKED_DRAINAGE',
          'WATERLOGGING',
          'OTHER',
        ])
        .nullable()
        .optional(),
      severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).nullable().optional(),
      confidence: z.number().min(0).max(1).nullable().optional(),
      description: z.string().trim().max(1000).optional().nullable(),
      suggestedPriority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).nullable().optional(),
      recommendedDepartment: z.string().trim().max(120).optional().nullable(),
      uncertain: z.boolean().optional(),
    })
    .optional()
    .nullable(),
});

function defaultDepartmentCode(category: string): string {
  switch (category) {
    case 'GARBAGE':
      return 'SWM';
    case 'POTHOLE_ROAD_DAMAGE':
      return 'ROADS';
    case 'BLOCKED_DRAINAGE':
      return 'DRAINAGE';
    case 'WATERLOGGING':
      return 'FLOOD_RESPONSE';
    default:
      return 'CIVIC_GENERAL';
  }
}

/**
 * Public Read-Only City Issues Map API (NO authentication required).
 * Returns ONLY safe public civic issue fields — zero citizen names, emails, phones,
 * tokens, internal notes, or restricted images.
 */
router.get('/public-map', async (req, res) => {
  try {
    const db = getDb();
    const category =
      typeof req.query['category'] === 'string' && req.query['category'].trim()
        ? req.query['category'].trim()
        : undefined;
    const status =
      typeof req.query['status'] === 'string' && req.query['status'].trim()
        ? req.query['status'].trim()
        : undefined;
    const priority =
      typeof req.query['priority'] === 'string' && req.query['priority'].trim()
        ? req.query['priority'].trim()
        : undefined;

    const validCategories = ['GARBAGE', 'POTHOLE_ROAD_DAMAGE', 'BLOCKED_DRAINAGE', 'WATERLOGGING', 'OTHER'];
    const validPriorities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
    const validStatuses = [
      'SUBMITTED',
      'AI_ANALYSIS_PENDING',
      'AWAITING_ASSIGNMENT',
      'VERIFIED',
      'ASSIGNED',
      'IN_PROGRESS',
      'AWAITING_VERIFICATION',
      'RESOLVED',
      'CLOSED',
      'ESCALATED',
    ];

    const conditions = [ne(complaints.status, 'REJECTED')];
    if (category && validCategories.includes(category)) {
      conditions.push(eq(complaints.category, category as never));
    }
    if (priority && validPriorities.includes(priority)) {
      conditions.push(eq(complaints.priority, priority as never));
    }
    if (status && validStatuses.includes(status)) {
      conditions.push(eq(complaints.status, status as never));
    }

    const latRaw = req.query['lat'];
    const lngRaw = req.query['lng'];
    const radiusRaw = req.query['radiusMeters'];
    const hasCoords = latRaw !== undefined && lngRaw !== undefined && String(latRaw) !== '' && String(lngRaw) !== '';
    const refLat = hasCoords ? Number(latRaw) : NaN;
    const refLng = hasCoords ? Number(lngRaw) : NaN;
    const validRefCoords =
      hasCoords &&
      Number.isFinite(refLat) &&
      Number.isFinite(refLng) &&
      refLat >= -90 &&
      refLat <= 90 &&
      refLng >= -180 &&
      refLng <= 180;
    const radiusMeters = radiusRaw !== undefined && String(radiusRaw) !== '' ? Number(radiusRaw) : NaN;
    const applyRadius =
      validRefCoords && Number.isFinite(radiusMeters) && radiusMeters > 0 && radiusMeters <= 100000;

    if (hasCoords && !validRefCoords) {
      res.status(400).json({
        error: 'INVALID_COORDINATES',
        message: 'Provide valid numeric lat (-90..90) and lng (-180..180).',
      });
      return;
    }

    const rows = await db
      .select({
        id: complaints.id,
        trackingCode: complaints.trackingCode,
        category: complaints.category,
        customCategoryLabel: complaints.customCategoryLabel,
        title: complaints.title,
        description: complaints.description,
        priority: complaints.priority,
        status: complaints.status,
        latitude: complaints.latitude,
        longitude: complaints.longitude,
        addressText: complaints.addressText,
        wardOrZone: complaints.wardOrZone,
        locationSource: complaints.locationSource,
        reportedAt: complaints.reportedAt,
        resolvedAt: complaints.resolvedAt,
      })
      .from(complaints)
      .where(and(...conditions))
      .orderBy(desc(complaints.reportedAt))
      .limit(500);

    const enriched = rows
      .filter((r) => Number.isFinite(r.latitude) && Number.isFinite(r.longitude))
      .map((r) => {
        if (!validRefCoords) {
          return { ...r, distanceKm: null, distanceMeters: null };
        }
        const distanceKm = haversineDistanceKm(refLat, refLng, r.latitude, r.longitude);
        const distanceMeters = Math.round(distanceKm * 1000);
        return { ...r, distanceKm, distanceMeters };
      })
      .filter((r) => !applyRadius || (r.distanceMeters !== null && r.distanceMeters <= radiusMeters));

    if (validRefCoords) {
      enriched.sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity));
    }

    res.json({
      issues: enriched,
      totalPublicIssues: rows.length,
      filteredByRadius: applyRadius ? radiusMeters : null,
      referenceLocation: validRefCoords ? { lat: refLat, lng: refLng } : null,
    });
  } catch (err) {
    console.error('Public map error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load public city issues.' });
  }
});

/**
 * Interactive Map Data (real PostgreSQL complaints + recovery facilities)
 */
router.get('/map', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const role = req.appUser!.role;
    const category = typeof req.query['category'] === 'string' ? req.query['category'] : undefined;
    const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
    const priority = typeof req.query['priority'] === 'string' ? req.query['priority'] : undefined;

    const conditions = [];
    if (category) conditions.push(eq(complaints.category, category as never));
    if (status) conditions.push(eq(complaints.status, status as never));
    if (priority) conditions.push(eq(complaints.priority, priority as never));

    const mapSelect = {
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
    };

    let rows: Array<Record<string, unknown>> = [];
    if (role === 'WORKER') {
      const assigned = await db
        .select({ complaintId: complaintAssignments.complaintId })
        .from(complaintAssignments)
        .where(
          and(
            eq(complaintAssignments.workerUserId, req.appUser!.id),
            eq(complaintAssignments.isActive, true)
          )
        );
      const ids = assigned.map((a) => a.complaintId);
      if (ids.length > 0) {
        conditions.push(inArray(complaints.id, ids));
        rows = await db
          .select(mapSelect)
          .from(complaints)
          .where(and(...conditions))
          .limit(300);
      }
    } else {
      rows = await db
        .select(mapSelect)
        .from(complaints)
        .where(conditions.length ? and(...conditions) : undefined)
        .limit(500);
    }

    const facilities = await db
      .select({
        id: recoveryFacilities.id,
        facilityCode: recoveryFacilities.facilityCode,
        name: recoveryFacilities.name,
        facilityType: recoveryFacilities.facilityType,
        latitude: recoveryFacilities.latitude,
        longitude: recoveryFacilities.longitude,
        operatingStatus: recoveryFacilities.operatingStatus,
        acceptedMaterials: recoveryFacilities.acceptedMaterials,
        availableCapacityTons: recoveryFacilities.availableCapacityTons,
      })
      .from(recoveryFacilities)
      .limit(100);

    res.json({ complaints: rows, facilities });
  } catch (err) {
    console.error('Map data error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load map markers.' });
  }
});

/**
 * List complaints scoped by role (Citizens: own, Workers: assigned, Admins: all)
 */
router.get('/', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const role = req.appUser!.role;
    const category = typeof req.query['category'] === 'string' && req.query['category'] ? req.query['category'] : undefined;
    const status = typeof req.query['status'] === 'string' && req.query['status'] ? req.query['status'] : undefined;
    const priority = typeof req.query['priority'] === 'string' && req.query['priority'] ? req.query['priority'] : undefined;
    const search = typeof req.query['search'] === 'string' && req.query['search'].trim() ? req.query['search'].trim() : undefined;

    const conditions = [];
    if (role === 'CITIZEN') {
      conditions.push(eq(complaints.reporterUserId, req.appUser!.id));
    } else if (role === 'WORKER') {
      const assigned = await db
        .select({ complaintId: complaintAssignments.complaintId })
        .from(complaintAssignments)
        .where(
          and(
            eq(complaintAssignments.workerUserId, req.appUser!.id),
            eq(complaintAssignments.isActive, true)
          )
        );
      const ids = assigned.map((a) => a.complaintId);
      if (ids.length === 0) {
        res.json({ complaints: [] });
        return;
      }
      conditions.push(inArray(complaints.id, ids));
    }

    if (category) conditions.push(eq(complaints.category, category as never));
    if (status) conditions.push(eq(complaints.status, status as never));
    if (priority) conditions.push(eq(complaints.priority, priority as never));
    const deptIdRaw = typeof req.query['departmentId'] === 'string' ? Number(req.query['departmentId']) : NaN;
    if (Number.isInteger(deptIdRaw) && deptIdRaw > 0) {
      conditions.push(eq(complaints.assignedDepartmentId, deptIdRaw));
    }
    const dateFromRaw = typeof req.query['dateFrom'] === 'string' && req.query['dateFrom'] ? new Date(req.query['dateFrom']) : null;
    if (dateFromRaw && !Number.isNaN(dateFromRaw.getTime())) {
      conditions.push(gte(complaints.reportedAt, dateFromRaw));
    }
    const dateToRaw = typeof req.query['dateTo'] === 'string' && req.query['dateTo'] ? new Date(req.query['dateTo']) : null;
    if (dateToRaw && !Number.isNaN(dateToRaw.getTime())) {
      dateToRaw.setHours(23, 59, 59, 999);
      conditions.push(lte(complaints.reportedAt, dateToRaw));
    }
    if (search) {
      conditions.push(
        or(
          ilike(complaints.title, `%${search}%`),
          ilike(complaints.trackingCode, `%${search}%`),
          ilike(complaints.addressText, `%${search}%`),
          ilike(complaints.wardOrZone, `%${search}%`)
        )
      );
    }

    const rows = await db
      .select({
        id: complaints.id,
        trackingCode: complaints.trackingCode,
        category: complaints.category,
        customCategoryLabel: complaints.customCategoryLabel,
        title: complaints.title,
        description: complaints.description,
        priority: complaints.priority,
        priorityFactors: complaints.priorityFactors,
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
        resolvedAt: complaints.resolvedAt,
        rejectionReason: complaints.rejectionReason,
        departmentName: departments.name,
        reporterName: users.fullName,
      })
      .from(complaints)
      .leftJoin(departments, eq(complaints.assignedDepartmentId, departments.id))
      .leftJoin(users, eq(complaints.reporterUserId, users.id))
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(complaints.reportedAt))
      .limit(200);

    res.json({ complaints: rows });
  } catch (err) {
    console.error('Complaint list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to fetch complaints.' });
  }
});

/**
 * Create a new civic complaint (idempotent, computes priority & configurable SLA deadline).
 */
router.post('/', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const parsed = createComplaintSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Please review the complaint form fields.',
      issues: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const data = parsed.data;
  const userId = req.appUser!.id;

  try {
    const db = getDb();

    // Idempotency guard
    if (data.idempotencyKey) {
      const [existing] = await db
        .select()
        .from(complaints)
        .where(eq(complaints.idempotencyKey, data.idempotencyKey))
        .limit(1);
      if (existing) {
        res.status(200).json({ complaint: existing, duplicatePrevented: true });
        return;
      }
    }

    const priorityEval = evaluateComplaintPriority({
      category: data.category,
      description: data.description,
      safetyHazard: data.safetyHazard,
      roadObstruction: data.roadObstruction,
    });

    const deptCode = defaultDepartmentCode(data.category);
    const [dept] = await db
      .select({ id: departments.id, defaultSlaHours: departments.defaultSlaHours })
      .from(departments)
      .where(eq(departments.code, deptCode))
      .limit(1);

    const [policy] = await db
      .select()
      .from(slaPolicies)
      .where(
        and(
          eq(slaPolicies.category, data.category),
          eq(slaPolicies.priority, priorityEval.priority),
          eq(slaPolicies.isActive, true)
        )
      )
      .limit(1);

    const targetHours = policy?.targetHours ?? dept?.defaultSlaHours ?? 24;
    const now = new Date();
    const slaDeadlineAt = new Date(now.getTime() + targetHours * 3600 * 1000);
    const trackingCode = `UP-${now.getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const modelStatus = getModelAvailability().find((m) => m.domain === 'CIVIC_ISSUE_DETECTION');

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(complaints)
        .values({
          trackingCode,
          idempotencyKey: data.idempotencyKey ?? null,
          reporterUserId: userId,
          category: data.category,
          customCategoryLabel: data.category === 'OTHER' ? data.customCategoryLabel ?? null : null,
          title: data.title,
          description: data.description,
          priority: priorityEval.priority,
          priorityFactors: priorityEval.factors,
          status: 'AWAITING_ASSIGNMENT',
          assignedDepartmentId: dept?.id ?? null,
          latitude: data.latitude,
          longitude: data.longitude,
          addressText: data.addressText ?? null,
          wardOrZone: data.wardOrZone ?? null,
          locationSource: data.locationSource,
          slaDeadlineAt,
          reportedAt: now,
        })
        .returning();

      if (data.images && data.images.length > 0) {
        await tx.insert(complaintImages).values(
          data.images.map((img, index) => ({
            complaintId: row.id,
            uploadedByUserId: userId,
            imageRole: index === 0 ? 'BEFORE' : 'ADDITIONAL',
            storageKey: img.storageKey,
            originalFilename: img.originalFilename,
            mimeType: img.mimeType,
            sizeBytes: img.sizeBytes,
            sha256Hash: img.sha256Hash ?? null,
            metadataJson: img.metadataJson ?? null,
          }))
        );
      }

      await tx.insert(complaintStatusHistory).values([
        {
          complaintId: row.id,
          fromStatus: null,
          toStatus: 'SUBMITTED',
          changedByUserId: userId,
          reason: 'Complaint submitted by citizen.',
          metadataJson: {
            locationSource: data.locationSource,
            latitude: data.latitude,
            longitude: data.longitude,
            ...(typeof data.locationAccuracyMeters === 'number'
              ? { locationAccuracyMeters: Math.round(data.locationAccuracyMeters * 10) / 10 }
              : {}),
          },
        },
        {
          complaintId: row.id,
          fromStatus: 'SUBMITTED',
          toStatus: 'AWAITING_ASSIGNMENT',
          changedByUserId: userId,
          reason: data.aiAnalysis
            ? data.aiAnalysis.status === 'COMPLETED'
              ? `Analyzed by ${data.aiAnalysis.modelName}; queued for department routing.`
              : `Analyzed by ${data.aiAnalysis.modelName} (uncertain); routed using citizen-confirmed category.`
            : modelStatus?.status === 'AVAILABLE'
            ? 'Queued for department routing.'
            : 'AI civic issue analysis unavailable. Routed using citizen-selected category.',
        },
      ]);

      await tx.insert(slaRecords).values({
        complaintId: row.id,
        policyId: policy?.id ?? null,
        targetHours,
        startedAt: now,
        dueAt: slaDeadlineAt,
      });

      const humanOverrode =
        Boolean(data.aiAnalysis?.predictedCategory) &&
        data.aiAnalysis!.predictedCategory !== data.category;

      await tx.insert(aiAnalysisRecords).values(
        data.aiAnalysis
          ? {
              complaintId: row.id,
              modelDomain: 'CIVIC_ISSUE_DETECTION',
              modelName: data.aiAnalysis.modelName,
              status: data.aiAnalysis.status,
              predictedLabel: data.aiAnalysis.predictedCategory ?? null,
              severityEstimate: data.aiAnalysis.severity ?? null,
              confidenceScore:
                typeof data.aiAnalysis.confidence === 'number'
                  ? data.aiAnalysis.confidence.toFixed(4)
                  : null,
              uncertaintyFlag: Boolean(data.aiAnalysis.uncertain || data.aiAnalysis.status === 'UNCERTAIN'),
              explanationText: data.aiAnalysis.description ?? null,
              humanOverrideLabel: humanOverrode ? data.category : null,
              rawOutputJson: {
                suggestedPriority: data.aiAnalysis.suggestedPriority ?? null,
                recommendedDepartment: data.aiAnalysis.recommendedDepartment ?? null,
                humanOverrode,
              },
            }
          : {
              complaintId: row.id,
              modelDomain: 'CIVIC_ISSUE_DETECTION',
              modelName: modelStatus?.modelName ?? 'Gemini Vision (gemini-helium)',
              status: modelStatus?.status === 'AVAILABLE' ? 'UNCERTAIN' : 'MODEL_NOT_AVAILABLE',
              predictedLabel: null,
              severityEstimate: null,
              confidenceScore: null,
              uncertaintyFlag: true,
              explanationText:
                data.images && data.images.length > 0
                  ? 'Photo submitted without AI analysis. Routed using citizen-selected category.'
                  : 'No photo uploaded for AI civic issue analysis. Routed using citizen-selected category.',
            }
      );

      // Notify administrators of new complaint
      const admins = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.role, 'ADMINISTRATOR'));
      if (admins.length > 0) {
        await tx.insert(notifications).values(
          admins.map((admin) => ({
            userId: admin.id,
            title: `New ${priorityEval.priority} complaint`,
            message: `${trackingCode}: ${data.title}`,
            category: 'COMPLAINT_CREATED',
            linkPath: '/admin/complaints',
          }))
        );
      }

      await tx.insert(auditLogs).values({
        actorUserId: userId,
        actorRole: req.appUser!.role,
        action: 'COMPLAINT_CREATED',
        entityType: 'COMPLAINT',
        entityId: String(row.id),
        detailsJson: {
          trackingCode,
          category: data.category,
          priority: priorityEval.priority,
          targetHours,
          locationSource: data.locationSource,
          latitude: data.latitude,
          longitude: data.longitude,
          ...(typeof data.locationAccuracyMeters === 'number'
            ? { locationAccuracyMeters: Math.round(data.locationAccuracyMeters * 10) / 10 }
            : {}),
        },
        ipAddress: req.ip ?? null,
      });

      return row;
    });

    res.status(201).json({ complaint: created, priorityEvaluation: priorityEval, targetHours });
  } catch (err) {
    if (getPgErrorCode(err) === '23505' && data.idempotencyKey) {
      try {
        const db = getDb();
        const [existing] = await db
          .select()
          .from(complaints)
          .where(
            and(
              eq(complaints.idempotencyKey, data.idempotencyKey),
              eq(complaints.reporterUserId, userId)
            )
          )
          .limit(1);
        if (existing) {
          res.status(200).json({ complaint: existing, duplicatePrevented: true });
          return;
        }
      } catch {
        // Fall through to generic 500
      }
    }
    console.error('Create complaint error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to submit complaint.' });
  }
});

/**
 * Detailed complaint view (RBAC + ownership enforced)
 */
router.get('/:id', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid complaint ID.' });
    return;
  }

  try {
    const db = getDb();
    const [complaint] = await db
      .select({
        id: complaints.id,
        trackingCode: complaints.trackingCode,
        reporterUserId: complaints.reporterUserId,
        parentComplaintId: complaints.parentComplaintId,
        isDrainageFollowUp: complaints.isDrainageFollowUp,
        requiresFollowUpTransport: complaints.requiresFollowUpTransport,
        category: complaints.category,
        customCategoryLabel: complaints.customCategoryLabel,
        title: complaints.title,
        description: complaints.description,
        priority: complaints.priority,
        priorityFactors: complaints.priorityFactors,
        status: complaints.status,
        assignedDepartmentId: complaints.assignedDepartmentId,
        departmentName: departments.name,
        latitude: complaints.latitude,
        longitude: complaints.longitude,
        addressText: complaints.addressText,
        wardOrZone: complaints.wardOrZone,
        locationSource: complaints.locationSource,
        slaDeadlineAt: complaints.slaDeadlineAt,
        rejectionReason: complaints.rejectionReason,
        resolvedAt: complaints.resolvedAt,
        reportedAt: complaints.reportedAt,
        reporterName: users.fullName,
        reporterEmail: users.email,
      })
      .from(complaints)
      .leftJoin(departments, eq(complaints.assignedDepartmentId, departments.id))
      .leftJoin(users, eq(complaints.reporterUserId, users.id))
      .where(eq(complaints.id, id))
      .limit(1);

    if (!complaint) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }

    const role = req.appUser!.role;
    if (role === 'CITIZEN' && complaint.reporterUserId !== req.appUser!.id) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'You can only view your own complaints.' });
      return;
    }

    const assignments = await db
      .select({
        id: complaintAssignments.id,
        workerUserId: complaintAssignments.workerUserId,
        workerName: users.fullName,
        isActive: complaintAssignments.isActive,
        acknowledgedAt: complaintAssignments.acknowledgedAt,
        notes: complaintAssignments.notes,
        assignedAt: complaintAssignments.assignedAt,
      })
      .from(complaintAssignments)
      .leftJoin(users, eq(complaintAssignments.workerUserId, users.id))
      .where(eq(complaintAssignments.complaintId, id))
      .orderBy(desc(complaintAssignments.assignedAt));

    if (
      role === 'WORKER' &&
      !assignments.some((a) => a.workerUserId === req.appUser!.id && a.isActive)
    ) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'This task is not assigned to your account.' });
      return;
    }

    const [images, history, aiRecords, verifications, escalations, sla, followUps, linkedWaste, feedbackRows] =
      await Promise.all([
        db.select().from(complaintImages).where(eq(complaintImages.complaintId, id)),
        db
          .select({
            id: complaintStatusHistory.id,
            fromStatus: complaintStatusHistory.fromStatus,
            toStatus: complaintStatusHistory.toStatus,
            reason: complaintStatusHistory.reason,
            changedByName: users.fullName,
            createdAt: complaintStatusHistory.createdAt,
          })
          .from(complaintStatusHistory)
          .leftJoin(users, eq(complaintStatusHistory.changedByUserId, users.id))
          .where(eq(complaintStatusHistory.complaintId, id))
          .orderBy(desc(complaintStatusHistory.createdAt)),
        db.select().from(aiAnalysisRecords).where(eq(aiAnalysisRecords.complaintId, id)),
        db
          .select()
          .from(verificationRecords)
          .where(eq(verificationRecords.complaintId, id))
          .orderBy(desc(verificationRecords.createdAt)),
        db
          .select()
          .from(escalationRecords)
          .where(eq(escalationRecords.complaintId, id))
          .orderBy(desc(escalationRecords.createdAt)),
        db.select().from(slaRecords).where(eq(slaRecords.complaintId, id)).limit(1),
        db
          .select({
            id: complaints.id,
            trackingCode: complaints.trackingCode,
            title: complaints.title,
            status: complaints.status,
            priority: complaints.priority,
            slaDeadlineAt: complaints.slaDeadlineAt,
          })
          .from(complaints)
          .where(eq(complaints.parentComplaintId, id)),
        db.select().from(wasteRecords).where(eq(wasteRecords.sourceComplaintId, id)),
        db.select().from(complaintFeedback).where(eq(complaintFeedback.complaintId, id)).limit(1),
      ]);

    // Never expose reporter email to workers
    const safeComplaint =
      role === 'WORKER'
        ? { ...complaint, reporterEmail: null }
        : complaint;

    res.json({
      complaint: safeComplaint,
      assignments:
        role === 'CITIZEN'
          ? assignments.map((a) => ({
              id: a.id,
              isActive: a.isActive,
              acknowledgedAt: a.acknowledgedAt,
              assignedAt: a.assignedAt,
            }))
          : assignments,
      images: images.map((img) => ({
        ...img,
        url: `/api/uploads/${img.storageKey}`,
      })),
      history,
      aiRecords,
      verifications,
      escalations,
      sla: sla[0] ?? null,
      followUps,
      linkedWaste,
      feedback: feedbackRows[0] ?? null,
    });
  } catch (err) {
    console.error('Complaint detail error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load complaint details.' });
  }
});

/**
 * Citizen submits resolution feedback (1-5 stars + optional comment) for a RESOLVED/CLOSED complaint.
 * Updates the assigned worker's CivicTrust Score automatically via real PostgreSQL records.
 */
router.post(
  '/:id/feedback',
  requireAuthToken,
  requireAppUser,
  requireRole('CITIZEN'),
  async (req: AuthenticatedRequest, res) => {
    const complaintId = Number(req.params['id']);
    const schema = z.object({
      rating: z.number().int().min(1).max(5),
      comment: z.string().trim().max(800).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!Number.isInteger(complaintId) || complaintId <= 0 || !parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Provide a star rating between 1 and 5.',
      });
      return;
    }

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
      if (complaint.reporterUserId !== req.appUser!.id) {
        res.status(403).json({
          error: 'FORBIDDEN',
          message: 'You can only submit feedback on your own complaints.',
        });
        return;
      }
      if (!['RESOLVED', 'CLOSED'].includes(complaint.status)) {
        res.status(409).json({
          error: 'NOT_RESOLVED',
          message: 'Feedback can only be submitted after the complaint is resolved.',
        });
        return;
      }

      const [existingFeedback] = await db
        .select({ id: complaintFeedback.id })
        .from(complaintFeedback)
        .where(eq(complaintFeedback.complaintId, complaintId))
        .limit(1);
      if (existingFeedback) {
        res.status(409).json({
          error: 'FEEDBACK_EXISTS',
          message: 'Feedback has already been submitted for this complaint.',
        });
        return;
      }

      const [latestAssignment] = await db
        .select({ workerUserId: complaintAssignments.workerUserId })
        .from(complaintAssignments)
        .where(eq(complaintAssignments.complaintId, complaintId))
        .orderBy(desc(complaintAssignments.assignedAt))
        .limit(1);

      const created = await db.transaction(async (tx) => {
        const [fb] = await tx
          .insert(complaintFeedback)
          .values({
            complaintId,
            citizenUserId: req.appUser!.id,
            workerUserId: latestAssignment?.workerUserId ?? null,
            rating: parsed.data.rating,
            comment: parsed.data.comment?.trim() || null,
          })
          .returning();

        if (latestAssignment?.workerUserId) {
          const delta =
            parsed.data.rating >= 4 ? parsed.data.rating - 2 : parsed.data.rating <= 2 ? parsed.data.rating - 3 : 0;
          await syncWorkerKarmaAndRecordEvent(tx, {
            workerUserId: latestAssignment.workerUserId,
            eventType: 'CITIZEN_FEEDBACK',
            pointsDelta: delta,
            referenceKey: `FEEDBACK_${fb.id}`,
            complaintId,
            feedbackId: fb.id,
            createdByUserId: req.appUser!.id,
            reason: `Citizen rated ${complaint.trackingCode} ${parsed.data.rating}/5${parsed.data.comment ? `: "${parsed.data.comment.slice(0, 120)}"` : ''}`,
          });

          await tx.insert(notifications).values({
            userId: latestAssignment.workerUserId,
            title: `Citizen feedback (${parsed.data.rating}/5): ${complaint.trackingCode}`,
            message: parsed.data.comment || 'A citizen submitted feedback on your resolved task.',
            category: 'CITIZEN_FEEDBACK',
            linkPath: '/worker/performance',
          });
        }

        await tx.insert(auditLogs).values({
          actorUserId: req.appUser!.id,
          actorRole: 'CITIZEN',
          action: 'COMPLAINT_FEEDBACK_SUBMITTED',
          entityType: 'COMPLAINT',
          entityId: String(complaintId),
          detailsJson: { rating: parsed.data.rating },
        });

        return fb;
      });

      res.status(201).json({ feedback: created });
    } catch (err) {
      if (getPgErrorCode(err) === '23505') {
        res.status(409).json({
          error: 'FEEDBACK_EXISTS',
          message: 'Feedback has already been submitted for this complaint.',
        });
        return;
      }
      console.error('Complaint feedback error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to submit feedback.' });
    }
  }
);

export default router;
