import { Router } from 'express';
import { and, desc, eq, inArray, isNull, lt, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../src/db/index.ts';
import {
  aiAnalysisRecords,
  auditLogs,
  authSessions,
  complaintAssignments,
  complaintFeedback,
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
  workerProfiles,
} from '../../src/db/schema.ts';
import { hashPassword } from '../lib/authCrypto.ts';
import {
  type AuthenticatedRequest,
  isDatabaseConnectionError,
  requireAppUser,
  requireAuthToken,
  requireRole,
} from '../middleware/auth.ts';
import { syncWorkerKarmaAndRecordEvent } from '../services/workerKarma.ts';
import {
  canAssignComplaint,
  canVerifyComplaint,
  isValidPositiveIntId,
} from '../services/workflowGuards.ts';

const router = Router();
router.use(requireAuthToken, requireAppUser, requireRole('ADMINISTRATOR'));

// ==============================================================================
// Complaint Operational Controls (Assign, Priority, Verify, Reopen, Escalate)
// ==============================================================================

const assignSchema = z.object({
  departmentId: z.number().int().positive().optional(),
  workerUserId: z.number().int().positive(),
  notes: z.string().trim().max(500).optional(),
});

router.post('/complaints/:id/assign', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const parsed = assignSchema.safeParse(req.body);
  if (!parsed.success || !Number.isInteger(complaintId) || complaintId <= 0) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid complaint ID and worker ID required.' });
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
    if (!canAssignComplaint(complaint.status)) {
      res.status(409).json({
        error: 'INVALID_STATE',
        message: `Cannot assign a complaint that is ${complaint.status}.`,
      });
      return;
    }

    if (parsed.data.departmentId) {
      const [dept] = await db
        .select({ id: departments.id })
        .from(departments)
        .where(eq(departments.id, parsed.data.departmentId))
        .limit(1);
      if (!dept) {
        res.status(400).json({ error: 'INVALID_DEPARTMENT', message: 'Selected department does not exist.' });
        return;
      }
    }

    const [worker] = await db
      .select({ id: users.id, role: users.role, fullName: users.fullName, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, parsed.data.workerUserId))
      .limit(1);
    if (!worker || worker.role !== 'WORKER' || !worker.isActive) {
      res.status(400).json({ error: 'INVALID_WORKER', message: 'Target user must be an active WORKER.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(complaintAssignments)
        .set({ isActive: false, unassignedAt: new Date() })
        .where(
          and(
            eq(complaintAssignments.complaintId, complaintId),
            eq(complaintAssignments.isActive, true)
          )
        );

      await tx.insert(complaintAssignments).values({
        complaintId,
        workerUserId: worker.id,
        assignedByUserId: req.appUser!.id,
        isActive: true,
        notes: parsed.data.notes ?? null,
      });

      await tx
        .update(complaints)
        .set({
          status: 'ASSIGNED',
          ...(parsed.data.departmentId ? { assignedDepartmentId: parsed.data.departmentId } : {}),
          updatedAt: new Date(),
        })
        .where(eq(complaints.id, complaintId));

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: complaint.status,
        toStatus: 'ASSIGNED',
        changedByUserId: req.appUser!.id,
        reason: `Assigned to worker ${worker.fullName}${parsed.data.notes ? `: ${parsed.data.notes}` : ''}.`,
      });

      await tx.insert(notifications).values({
        userId: worker.id,
        title: `Task assigned: ${complaint.trackingCode}`,
        message: `${complaint.priority} priority — ${complaint.title}`,
        category: 'TASK_ASSIGNED',
        linkPath: '/worker/tasks',
      });

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'COMPLAINT_ASSIGNED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { workerUserId: worker.id, departmentId: parsed.data.departmentId ?? null },
      });
    });

    res.json({ ok: true, assignedWorker: worker.fullName });
  } catch (err) {
    console.error('Assign complaint error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to assign complaint.' });
  }
});

router.patch('/complaints/:id/priority', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const prioritySchema = z.object({
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
    reason: z.string().trim().min(3).max(400),
  });
  const parsed = prioritySchema.safeParse(req.body);
  if (!isValidPositiveIntId(complaintId) || !parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid complaint ID, priority, and reason are required.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(complaints)
      .where(eq(complaints.id, complaintId))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }

    const updatedFactors = [
      ...existing.priorityFactors,
      `Admin override to ${parsed.data.priority}: ${parsed.data.reason}`,
    ];

    await db.transaction(async (tx) => {
      await tx
        .update(complaints)
        .set({
          priority: parsed.data.priority,
          priorityFactors: updatedFactors,
          updatedAt: new Date(),
        })
        .where(eq(complaints.id, complaintId));

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'PRIORITY_OVERRIDDEN',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: {
          from: existing.priority,
          to: parsed.data.priority,
          reason: parsed.data.reason,
        },
      });
    });

    res.json({ ok: true, priority: parsed.data.priority });
  } catch (err) {
    console.error('Priority update error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update priority.' });
  }
});

const verifySchema = z.object({
  verificationId: z.number().int().positive().optional(),
  outcome: z.enum(['APPROVED', 'MORE_EVIDENCE_REQUESTED', 'REJECTED']),
  reason: z.string().trim().min(3).max(800),
});

/**
 * Verifies worker resolution evidence.
 * Enforces the Drainage Cleanup Follow-Up Relay lock:
 * A parent drainage complaint CANNOT be approved as RESOLVED while linked follow-up transport tasks are unfinished.
 */
router.post('/complaints/:id/verify', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const parsed = verifySchema.safeParse(req.body);
  if (!isValidPositiveIntId(complaintId) || !parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid complaint ID, outcome, and verification reason are required.' });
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
    if (!canVerifyComplaint(complaint.status)) {
      res.status(409).json({
        error: 'INVALID_STATE',
        message: `Cannot verify a complaint with status ${complaint.status}.`,
      });
      return;
    }

    // Drainage follow-up completion lock
    if (parsed.data.outcome === 'APPROVED') {
      const openFollowUps = await db
        .select({ id: complaints.id, trackingCode: complaints.trackingCode, status: complaints.status })
        .from(complaints)
        .where(
          and(
            eq(complaints.parentComplaintId, complaintId),
            notInArray(complaints.status, ['RESOLVED', 'CLOSED', 'REJECTED'])
          )
        );

      if (openFollowUps.length > 0) {
        res.status(409).json({
          error: 'FOLLOW_UP_INCOMPLETE',
          message: `Cannot mark ${complaint.trackingCode} fully resolved while linked drainage follow-up task(s) remain incomplete: ${openFollowUps
            .map((f) => `${f.trackingCode} (${f.status})`)
            .join(', ')}.`,
          openFollowUps,
        });
        return;
      }
    }

    const nextStatus =
      parsed.data.outcome === 'APPROVED'
        ? 'RESOLVED'
        : parsed.data.outcome === 'MORE_EVIDENCE_REQUESTED'
        ? 'IN_PROGRESS'
        : 'IN_PROGRESS';

    await db.transaction(async (tx) => {
      if (parsed.data.verificationId) {
        const updatedVerifications = await tx
          .update(verificationRecords)
          .set({
            outcome: parsed.data.outcome,
            reviewerUserId: req.appUser!.id,
            reviewReason: parsed.data.reason,
            reviewedAt: new Date(),
          })
          .where(
            and(
              eq(verificationRecords.id, parsed.data.verificationId),
              eq(verificationRecords.complaintId, complaintId)
            )
          )
          .returning({ id: verificationRecords.id });
        if (updatedVerifications.length === 0) {
          throw new Error('VERIFICATION_MISMATCH');
        }
      } else {
        await tx.insert(verificationRecords).values({
          complaintId,
          outcome: parsed.data.outcome,
          reviewerUserId: req.appUser!.id,
          reviewReason: parsed.data.reason,
          reviewedAt: new Date(),
        });
      }

      const now = new Date();
      await tx
        .update(complaints)
        .set({
          status: nextStatus,
          ...(nextStatus === 'RESOLVED' ? { resolvedAt: now } : {}),
          ...(parsed.data.outcome === 'REJECTED' ? { rejectionReason: parsed.data.reason } : {}),
          updatedAt: now,
        })
        .where(eq(complaints.id, complaintId));

      if (nextStatus === 'RESOLVED') {
        const [sla] = await tx
          .select()
          .from(slaRecords)
          .where(eq(slaRecords.complaintId, complaintId))
          .limit(1);
        const metSla = sla ? now <= sla.dueAt : complaint.slaDeadlineAt ? now <= complaint.slaDeadlineAt : true;
        if (sla) {
          await tx
            .update(slaRecords)
            .set({
              completedAt: now,
              metSla,
              updatedAt: now,
            })
            .where(eq(slaRecords.id, sla.id));
        }

        // Update Worker CivicTrust Score (NOT citizen dashboard)
        const [activeAssignment] = await tx
          .select({ workerUserId: complaintAssignments.workerUserId })
          .from(complaintAssignments)
          .where(and(eq(complaintAssignments.complaintId, complaintId), eq(complaintAssignments.isActive, true)))
          .limit(1);

        if (activeAssignment) {
          await syncWorkerKarmaAndRecordEvent(tx, {
            workerUserId: activeAssignment.workerUserId,
            eventType: metSla ? 'VERIFIED_ON_TIME' : 'VERIFIED_LATE',
            pointsDelta: metSla ? 10 : 4,
            referenceKey: `WORKER_VERIFIED_${complaintId}_${parsed.data.verificationId ?? now.getTime()}`,
            complaintId,
            verificationId: parsed.data.verificationId ?? null,
            createdByUserId: req.appUser!.id,
            reason: metSla
              ? `Verified on-time resolution for ${complaint.trackingCode}.`
              : `Verified resolution for ${complaint.trackingCode} (completed after SLA deadline).`,
          });

          await tx.insert(notifications).values({
            userId: activeAssignment.workerUserId,
            title: `Resolution approved: ${complaint.trackingCode}`,
            message: `${parsed.data.reason} Your CivicTrust Score has been updated.`,
            category: 'VERIFICATION_OUTCOME',
            linkPath: '/worker/performance',
          });
        }
      } else {
        // Rejected / More evidence requested -> record worker accountability event
        const [activeAssignment] = await tx
          .select({ workerUserId: complaintAssignments.workerUserId })
          .from(complaintAssignments)
          .where(and(eq(complaintAssignments.complaintId, complaintId), eq(complaintAssignments.isActive, true)))
          .limit(1);

        if (activeAssignment) {
          await syncWorkerKarmaAndRecordEvent(tx, {
            workerUserId: activeAssignment.workerUserId,
            eventType: 'EVIDENCE_REJECTED',
            pointsDelta: -2,
            referenceKey: `WORKER_REJECTED_${complaintId}_${parsed.data.verificationId ?? now.getTime()}`,
            complaintId,
            verificationId: parsed.data.verificationId ?? null,
            createdByUserId: req.appUser!.id,
            reason: `Verification ${parsed.data.outcome} for ${complaint.trackingCode}: ${parsed.data.reason}`,
          });

          await tx.insert(notifications).values({
            userId: activeAssignment.workerUserId,
            title: `More evidence / rework needed: ${complaint.trackingCode}`,
            message: parsed.data.reason,
            category: 'VERIFICATION_OUTCOME',
            linkPath: '/worker/tasks',
          });
        }
      }

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: complaint.status,
        toStatus: nextStatus,
        changedByUserId: req.appUser!.id,
        reason: `Verification ${parsed.data.outcome}: ${parsed.data.reason}`,
      });

      await tx.insert(notifications).values({
        userId: complaint.reporterUserId,
        title:
          nextStatus === 'RESOLVED'
            ? `Resolved: ${complaint.trackingCode}`
            : `Update on ${complaint.trackingCode}`,
        message: parsed.data.reason,
        category: 'VERIFICATION_OUTCOME',
        linkPath: '/citizen/complaints',
      });

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: `VERIFICATION_${parsed.data.outcome}`,
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { reason: parsed.data.reason },
      });
    });

    res.json({ ok: true, status: nextStatus, outcome: parsed.data.outcome });
  } catch (err) {
    if (err instanceof Error && err.message === 'VERIFICATION_MISMATCH') {
      res.status(404).json({ error: 'VERIFICATION_NOT_FOUND', message: 'Verification record does not belong to this complaint.' });
      return;
    }
    console.error('Verify complaint error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to record verification outcome.' });
  }
});

router.post('/complaints/:id/reopen', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!isValidPositiveIntId(complaintId)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid complaint ID.' });
    return;
  }
  if (reason.length < 3) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide a reason to reopen.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(complaints)
      .where(eq(complaints.id, complaintId))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(complaints)
        .set({ status: 'IN_PROGRESS', resolvedAt: null, updatedAt: new Date() })
        .where(eq(complaints.id, complaintId));

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: 'IN_PROGRESS',
        changedByUserId: req.appUser!.id,
        reason: `Complaint reopened by administrator: ${reason}`,
      });

      const [activeAssignment] = await tx
        .select({ workerUserId: complaintAssignments.workerUserId })
        .from(complaintAssignments)
        .where(and(eq(complaintAssignments.complaintId, complaintId), eq(complaintAssignments.isActive, true)))
        .limit(1);

      if (activeAssignment) {
        await syncWorkerKarmaAndRecordEvent(tx, {
          workerUserId: activeAssignment.workerUserId,
          eventType: 'TASK_REOPENED',
          pointsDelta: -4,
          complaintId,
          createdByUserId: req.appUser!.id,
          reason: `Complaint ${existing.trackingCode} reopened: ${reason}`,
        });
        await tx.insert(notifications).values({
          userId: activeAssignment.workerUserId,
          title: `Task reopened: ${existing.trackingCode}`,
          message: reason,
          category: 'TASK_REOPENED',
          linkPath: '/worker/tasks',
        });
      }

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'COMPLAINT_REOPENED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { reason },
      });
    });

    res.json({ ok: true, status: 'IN_PROGRESS' });
  } catch (err) {
    console.error('Reopen error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to reopen complaint.' });
  }
});

// Triage verify complaint before assignment
router.post('/complaints/:id/triage-verify', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim().length >= 3
    ? req.body.reason.trim().slice(0, 500)
    : 'Verified by administrator and ready for field assignment.';
  if (!Number.isInteger(complaintId) || complaintId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Valid complaint ID required.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db.select().from(complaints).where(eq(complaints.id, complaintId)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx.update(complaints).set({ status: 'VERIFIED', updatedAt: new Date() }).where(eq(complaints.id, complaintId));
      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: 'VERIFIED',
        changedByUserId: req.appUser!.id,
        reason,
      });
      await tx.insert(notifications).values({
        userId: existing.reporterUserId,
        title: `Verified: ${existing.trackingCode}`,
        message: 'Your civic complaint has been verified and queued for field assignment.',
        category: 'COMPLAINT_VERIFIED',
        linkPath: '/citizen/complaints',
      });
      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'COMPLAINT_TRIAGE_VERIFIED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { reason },
      });
    });
    res.json({ ok: true, status: 'VERIFIED' });
  } catch (err) {
    console.error('Triage verify error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to verify complaint.' });
  }
});

// Reject invalid or duplicate complaint with recorded reason
router.post('/complaints/:id/reject', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 800) : '';
  if (!Number.isInteger(complaintId) || complaintId <= 0 || reason.length < 3) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide a clear reason to reject this complaint.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db.select().from(complaints).where(eq(complaints.id, complaintId)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(complaints)
        .set({ status: 'REJECTED', rejectionReason: reason, updatedAt: new Date() })
        .where(eq(complaints.id, complaintId));
      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: 'REJECTED',
        changedByUserId: req.appUser!.id,
        reason: `Rejected by administrator: ${reason}`,
      });
      await tx.insert(notifications).values({
        userId: existing.reporterUserId,
        title: `Closed (Rejected): ${existing.trackingCode}`,
        message: reason,
        category: 'COMPLAINT_REJECTED',
        linkPath: '/citizen/complaints',
      });
      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'COMPLAINT_REJECTED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { reason },
      });
    });
    res.json({ ok: true, status: 'REJECTED' });
  } catch (err) {
    console.error('Reject complaint error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to reject complaint.' });
  }
});

// Close resolved complaint
router.post('/complaints/:id/close', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim().length >= 3
    ? req.body.reason.trim().slice(0, 500)
    : 'Complaint formally closed after resolution verification.';
  if (!Number.isInteger(complaintId) || complaintId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Valid complaint ID required.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db.select().from(complaints).where(eq(complaints.id, complaintId)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }
    if (existing.status !== 'RESOLVED') {
      res.status(409).json({ error: 'INVALID_STATE', message: 'Only RESOLVED complaints can be closed.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx.update(complaints).set({ status: 'CLOSED', updatedAt: new Date() }).where(eq(complaints.id, complaintId));
      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: 'CLOSED',
        changedByUserId: req.appUser!.id,
        reason,
      });
      await tx.insert(notifications).values({
        userId: existing.reporterUserId,
        title: `Closed: ${existing.trackingCode}`,
        message: 'Your resolved civic issue has been formally closed. Thank you for reporting.',
        category: 'COMPLAINT_CLOSED',
        linkPath: '/citizen/complaints',
      });
      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'COMPLAINT_CLOSED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { reason },
      });
    });
    res.json({ ok: true, status: 'CLOSED' });
  } catch (err) {
    console.error('Close complaint error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to close complaint.' });
  }
});

// Extend SLA deadline with recorded reason
router.post('/complaints/:id/extend-sla', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const extendHours = Number(req.body?.extendHours);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
  if (!Number.isInteger(complaintId) || complaintId <= 0 || !Number.isFinite(extendHours) || extendHours < 1 || extendHours > 720 || reason.length < 3) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide valid extension hours (1–720) and reason.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db.select().from(complaints).where(eq(complaints.id, complaintId)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }

    const baseTime = existing.slaDeadlineAt ? new Date(existing.slaDeadlineAt).getTime() : Date.now();
    const newDeadline = new Date(Math.max(baseTime, Date.now()) + extendHours * 3600 * 1000);

    await db.transaction(async (tx) => {
      await tx
        .update(complaints)
        .set({ slaDeadlineAt: newDeadline, updatedAt: new Date() })
        .where(eq(complaints.id, complaintId));

      await tx
        .update(slaRecords)
        .set({
          dueAt: newDeadline,
          isBreached: false,
          updatedAt: new Date(),
        })
        .where(eq(slaRecords.complaintId, complaintId));

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: existing.status,
        changedByUserId: req.appUser!.id,
        reason: `SLA deadline extended by ${extendHours}h: ${reason}`,
      });

      const [activeAssignment] = await tx
        .select({ workerUserId: complaintAssignments.workerUserId })
        .from(complaintAssignments)
        .where(and(eq(complaintAssignments.complaintId, complaintId), eq(complaintAssignments.isActive, true)))
        .limit(1);

      if (activeAssignment) {
        await tx.insert(notifications).values({
          userId: activeAssignment.workerUserId,
          title: `SLA extended: ${existing.trackingCode}`,
          message: `New deadline: ${newDeadline.toLocaleString()} (+${extendHours}h). Reason: ${reason}`,
          category: 'SLA_EXTENDED',
          linkPath: '/worker/tasks',
        });
      }

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'SLA_EXTENDED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { extendHours, newDeadline: newDeadline.toISOString(), reason },
      });
    });

    res.json({ ok: true, slaDeadlineAt: newDeadline.toISOString() });
  } catch (err) {
    console.error('Extend SLA error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to extend SLA deadline.' });
  }
});

// Admin classification correction with recorded reason
router.patch('/complaints/:id/category', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const schema = z.object({
    category: z.enum(['GARBAGE', 'POTHOLE_ROAD_DAMAGE', 'BLOCKED_DRAINAGE', 'WATERLOGGING', 'OTHER']),
    reason: z.string().trim().min(3).max(400),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(complaintId) || complaintId <= 0 || !parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid category and reason are required.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db.select().from(complaints).where(eq(complaints.id, complaintId)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(complaints)
        .set({ category: parsed.data.category, updatedAt: new Date() })
        .where(eq(complaints.id, complaintId));

      await tx
        .update(aiAnalysisRecords)
        .set({ humanOverrideLabel: parsed.data.category })
        .where(eq(aiAnalysisRecords.complaintId, complaintId));

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: existing.status,
        changedByUserId: req.appUser!.id,
        reason: `Category corrected from ${existing.category} to ${parsed.data.category}: ${parsed.data.reason}`,
      });

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'CATEGORY_CORRECTED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { from: existing.category, to: parsed.data.category, reason: parsed.data.reason },
      });
    });

    res.json({ ok: true, category: parsed.data.category });
  } catch (err) {
    console.error('Category override error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update complaint category.' });
  }
});

router.post('/complaints/:id/escalate', async (req: AuthenticatedRequest, res) => {
  const complaintId = Number(req.params['id']);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!isValidPositiveIntId(complaintId)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid complaint ID.' });
    return;
  }
  if (reason.length < 3) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide an escalation reason.' });
    return;
  }

  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(complaints)
      .where(eq(complaints.id, complaintId))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Complaint not found.' });
      return;
    }

    const priorEscalations = await db
      .select({ id: escalationRecords.id })
      .from(escalationRecords)
      .where(eq(escalationRecords.complaintId, complaintId));
    const level = priorEscalations.length + 1;

    await db.transaction(async (tx) => {
      await tx.insert(escalationRecords).values({
        complaintId,
        escalationLevel: level,
        reason,
        escalatedByUserId: req.appUser!.id,
        escalatedToDepartmentId: existing.assignedDepartmentId,
      });

      await tx
        .update(complaints)
        .set({ status: 'ESCALATED', updatedAt: new Date() })
        .where(eq(complaints.id, complaintId));

      await tx.insert(complaintStatusHistory).values({
        complaintId,
        fromStatus: existing.status,
        toStatus: 'ESCALATED',
        changedByUserId: req.appUser!.id,
        reason: `Escalation Level ${level}: ${reason}`,
      });

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'COMPLAINT_ESCALATED',
        entityType: 'COMPLAINT',
        entityId: String(complaintId),
        detailsJson: { level, reason },
      });
    });

    res.json({ ok: true, escalationLevel: level });
  } catch (err) {
    console.error('Escalate error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to escalate complaint.' });
  }
});

/**
 * Scans overdue complaints against SLA records and auto-escalates where policy allows.
 */
router.post('/sla/check-breaches', async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const now = new Date();

    const overdueRows = await db
      .select({
        slaId: slaRecords.id,
        complaintId: slaRecords.complaintId,
        trackingCode: complaints.trackingCode,
        status: complaints.status,
        title: complaints.title,
        autoEscalate: slaPolicies.autoEscalateOnBreach,
      })
      .from(slaRecords)
      .innerJoin(complaints, eq(slaRecords.complaintId, complaints.id))
      .leftJoin(slaPolicies, eq(slaRecords.policyId, slaPolicies.id))
      .where(
        and(
          eq(slaRecords.isBreached, false),
          lt(slaRecords.dueAt, now),
          notInArray(complaints.status, ['RESOLVED', 'CLOSED', 'REJECTED'])
        )
      );

    let escalatedCount = 0;
    for (const row of overdueRows) {
      await db.transaction(async (tx) => {
        await tx
          .update(slaRecords)
          .set({ isBreached: true, breachedAt: now, updatedAt: now })
          .where(eq(slaRecords.id, row.slaId));

        if (row.autoEscalate !== false) {
          escalatedCount += 1;
          await tx
            .update(complaints)
            .set({ status: 'ESCALATED', updatedAt: now })
            .where(eq(complaints.id, row.complaintId));

          await tx.insert(escalationRecords).values({
            complaintId: row.complaintId,
            escalationLevel: 1,
            reason: 'Automatic SLA breach escalation.',
            escalatedByUserId: req.appUser!.id,
          });

          await tx.insert(complaintStatusHistory).values({
            complaintId: row.complaintId,
            fromStatus: row.status,
            toStatus: 'ESCALATED',
            changedByUserId: req.appUser!.id,
            reason: 'Automatic escalation triggered by SLA deadline breach.',
          });
        }

        const [activeAssignment] = await tx
          .select({ workerUserId: complaintAssignments.workerUserId })
          .from(complaintAssignments)
          .where(and(eq(complaintAssignments.complaintId, row.complaintId), eq(complaintAssignments.isActive, true)))
          .limit(1);

        if (activeAssignment) {
          await syncWorkerKarmaAndRecordEvent(tx, {
            workerUserId: activeAssignment.workerUserId,
            eventType: 'SLA_BREACHED',
            pointsDelta: -3,
            referenceKey: `WORKER_SLA_BREACH_${row.complaintId}`,
            complaintId: row.complaintId,
            createdByUserId: req.appUser!.id,
            reason: `SLA deadline breached on ${row.trackingCode}.`,
          });

          await tx.insert(notifications).values({
            userId: activeAssignment.workerUserId,
            title: `Overdue SLA alert: ${row.trackingCode}`,
            message: `${row.title} exceeded its SLA deadline and has been flagged.`,
            category: 'SLA_BREACH',
            linkPath: '/worker/tasks',
          });
        }

        await tx.insert(notifications).values({
          userId: req.appUser!.id,
          title: `SLA Breach: ${row.trackingCode}`,
          message: `${row.title} exceeded its SLA deadline.`,
          category: 'SLA_BREACH',
          linkPath: '/admin/complaints',
        });
      });
    }

    res.json({ breachedFound: overdueRows.length, escalatedCount });
  } catch (err) {
    console.error('SLA breach check error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to run SLA breach check.' });
  }
});

// ==============================================================================
// Departments, Workers, Users, SLA Policies & Audit Logs
// ==============================================================================

router.get('/departments', async (_req, res) => {
  try {
    const db = getDb();
    const [deptRows, workerRows, complaintRows, slaRows] = await Promise.all([
      db.select().from(departments).orderBy(departments.name),
      db
        .select({
          departmentId: workerProfiles.departmentId,
          isActive: users.isActive,
        })
        .from(workerProfiles)
        .innerJoin(users, eq(workerProfiles.userId, users.id)),
      db
        .select({
          assignedDepartmentId: complaints.assignedDepartmentId,
          status: complaints.status,
          slaDeadlineAt: complaints.slaDeadlineAt,
        })
        .from(complaints),
      db
        .select({
          departmentId: complaints.assignedDepartmentId,
          metSla: slaRecords.metSla,
          isBreached: slaRecords.isBreached,
        })
        .from(slaRecords)
        .innerJoin(complaints, eq(slaRecords.complaintId, complaints.id)),
    ]);

    const now = Date.now();
    const enriched = deptRows.map((d) => {
      const deptWorkers = workerRows.filter((w) => w.departmentId === d.id);
      const deptComplaints = complaintRows.filter((c) => c.assignedDepartmentId === d.id);
      const deptSla = slaRows.filter((s) => s.departmentId === d.id);

      const pendingComplaints = deptComplaints.filter((c) =>
        ['SUBMITTED', 'AI_ANALYSIS_PENDING', 'AWAITING_ASSIGNMENT', 'VERIFIED'].includes(c.status)
      ).length;
      const inProgressComplaints = deptComplaints.filter((c) =>
        ['ASSIGNED', 'IN_PROGRESS', 'AWAITING_VERIFICATION', 'ESCALATED'].includes(c.status)
      ).length;
      const resolvedComplaints = deptComplaints.filter((c) =>
        ['RESOLVED', 'CLOSED'].includes(c.status)
      ).length;
      const overdueComplaints = deptComplaints.filter(
        (c) =>
          !['RESOLVED', 'CLOSED', 'REJECTED'].includes(c.status) &&
          c.slaDeadlineAt &&
          new Date(c.slaDeadlineAt).getTime() < now
      ).length;

      const nonRejected = deptComplaints.filter((c) => c.status !== 'REJECTED').length;
      const resolutionRatePercent =
        nonRejected > 0 ? Math.round((resolvedComplaints / nonRejected) * 1000) / 10 : null;

      const slaDecided = deptSla.filter((s) => s.metSla !== null);
      const slaMet = slaDecided.filter((s) => s.metSla === true).length;
      const slaCompliancePercent =
        slaDecided.length > 0 ? Math.round((slaMet / slaDecided.length) * 1000) / 10 : null;

      return {
        ...d,
        workerCount: deptWorkers.length,
        activeWorkerCount: deptWorkers.filter((w) => w.isActive).length,
        totalComplaints: deptComplaints.length,
        pendingComplaints,
        inProgressComplaints,
        resolvedComplaints,
        overdueComplaints,
        slaBreaches: deptSla.filter((s) => s.isBreached).length,
        resolutionRatePercent,
        slaCompliancePercent,
      };
    });

    res.json({ departments: enriched });
  } catch (err) {
    console.error('Departments list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load departments.' });
  }
});

router.post('/departments', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    code: z
      .string()
      .trim()
      .min(2)
      .max(24)
      .regex(/^[A-Za-z0-9_-]+$/, 'Department code may only contain letters, numbers, underscores, or hyphens.'),
    name: z.string().trim().min(3).max(120),
    description: z.string().trim().max(400).optional(),
    defaultSlaHours: z.number().int().positive().max(720).default(24),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Invalid department fields.',
    });
    return;
  }

  const code = parsed.data.code.toUpperCase();
  try {
    const db = getDb();
    const dept = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(departments)
        .values({
          code,
          name: parsed.data.name,
          description: parsed.data.description ?? null,
          defaultSlaHours: parsed.data.defaultSlaHours,
          isActive: true,
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'DEPARTMENT_CREATED',
        entityType: 'DEPARTMENT',
        entityId: String(inserted.id),
        detailsJson: { code, name: inserted.name, defaultSlaHours: inserted.defaultSlaHours },
      });

      return inserted;
    });
    res.status(201).json({ department: dept });
  } catch (err) {
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (pgCode === '23505') {
      res.status(409).json({
        error: 'DUPLICATE_DEPARTMENT',
        message: `Department code "${code}" already exists.`,
      });
      return;
    }
    console.error('Department create error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Could not create department.' });
  }
});

router.patch('/departments/:id', async (req: AuthenticatedRequest, res) => {
  const deptId = Number(req.params['id']);
  const schema = z.object({
    name: z.string().trim().min(3).max(120).optional(),
    description: z.string().trim().max(400).optional().nullable(),
    defaultSlaHours: z.number().int().positive().max(720).optional(),
    isActive: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(deptId) || deptId <= 0 || !parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error?.issues[0]?.message ?? 'Valid department update details required.',
    });
    return;
  }

  try {
    const db = getDb();
    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(departments)
        .where(eq(departments.id, deptId))
        .limit(1);
      if (!existing) return null;

      const [row] = await tx
        .update(departments)
        .set({
          ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
          ...(parsed.data.description !== undefined ? { description: parsed.data.description || null } : {}),
          ...(parsed.data.defaultSlaHours !== undefined ? { defaultSlaHours: parsed.data.defaultSlaHours } : {}),
          ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(eq(departments.id, deptId))
        .returning();

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action:
          parsed.data.isActive !== undefined && parsed.data.isActive !== existing.isActive
            ? parsed.data.isActive
              ? 'DEPARTMENT_ACTIVATED'
              : 'DEPARTMENT_DEACTIVATED'
            : 'DEPARTMENT_UPDATED',
        entityType: 'DEPARTMENT',
        entityId: String(deptId),
        detailsJson: { code: existing.code, ...parsed.data },
      });

      return row;
    });

    if (!updated) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Department not found.' });
      return;
    }
    res.json({ department: updated });
  } catch (err) {
    console.error('Department update error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Could not update department.' });
  }
});

router.get('/workers', async (req, res) => {
  try {
    const db = getDb();
    const deptIdRaw = typeof req.query['departmentId'] === 'string' ? Number(req.query['departmentId']) : NaN;
    const filterByDept = Number.isInteger(deptIdRaw) && deptIdRaw > 0;

    const baseQuery = db
      .select({
        userId: users.id,
        fullName: users.fullName,
        email: users.email,
        phone: users.phone,
        isActive: users.isActive,
        employeeId: workerProfiles.employeeId,
        departmentId: workerProfiles.departmentId,
        departmentName: departments.name,
        assignedArea: workerProfiles.assignedArea,
        specialization: workerProfiles.specialization,
        isAvailable: workerProfiles.isAvailable,
        civicTrustScore: workerProfiles.karmaScore,
        performanceLevel: workerProfiles.karmaBadge,
      })
      .from(workerProfiles)
      .innerJoin(users, eq(workerProfiles.userId, users.id))
      .innerJoin(departments, eq(workerProfiles.departmentId, departments.id));

    const [rows, assignmentRows] = await Promise.all([
      filterByDept ? baseQuery.where(eq(workerProfiles.departmentId, deptIdRaw)) : baseQuery,
      db
        .select({
          workerUserId: complaintAssignments.workerUserId,
          status: complaints.status,
        })
        .from(complaintAssignments)
        .innerJoin(complaints, eq(complaintAssignments.complaintId, complaints.id))
        .where(eq(complaintAssignments.isActive, true)),
    ]);

    const enriched = rows.map((w) => {
      const myTasks = assignmentRows.filter((a) => a.workerUserId === w.userId);
      const activeTasks = myTasks.filter(
        (t) => !['RESOLVED', 'CLOSED', 'REJECTED'].includes(t.status)
      ).length;
      const completedTasks = myTasks.filter((t) =>
        ['RESOLVED', 'CLOSED'].includes(t.status)
      ).length;
      return {
        ...w,
        activeTasks,
        completedTasks,
      };
    });

    res.json({ workers: enriched });
  } catch (err) {
    console.error('Workers list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load workers.' });
  }
});

router.post('/workers', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    email: z.string().trim().email(),
    fullName: z.string().trim().min(2).max(120).optional(),
    password: z.string().min(8, 'Password must be at least 8 characters long.').max(128).optional(),
    phone: z.string().trim().max(32).optional(),
    employeeId: z.string().trim().min(2).max(40),
    departmentId: z.number().int().positive(),
    assignedArea: z.string().trim().min(2).max(160),
    specialization: z.string().trim().max(120).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Valid worker details required.',
    });
    return;
  }

  const email = parsed.data.email.toLowerCase();

  try {
    const db = getDb();
    const [dept] = await db
      .select({ id: departments.id })
      .from(departments)
      .where(eq(departments.id, parsed.data.departmentId))
      .limit(1);
    if (!dept) {
      res.status(400).json({
        error: 'INVALID_DEPARTMENT',
        message: 'Selected department does not exist.',
      });
      return;
    }

    const [target] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    let workerUserId: number;
    let createdNew = false;

    if (!target) {
      if (!parsed.data.fullName || !parsed.data.password) {
        res.status(404).json({
          error: 'USER_NOT_FOUND',
          message:
            'No existing account matches that email. Provide Full Name and Password (8+ characters) to create a new WORKER account directly.',
        });
        return;
      }

      const passwordHash = await hashPassword(parsed.data.password);
      workerUserId = await db.transaction(async (tx) => {
        const [newUser] = await tx
          .insert(users)
          .values({
            email,
            passwordHash,
            fullName: parsed.data.fullName!,
            phone: parsed.data.phone ?? null,
            role: 'WORKER',
            roleApprovedByUserId: req.appUser!.id,
            isActive: true,
            emailVerified: true,
          })
          .returning({ id: users.id });

        await tx.insert(workerProfiles).values({
          userId: newUser.id,
          employeeId: parsed.data.employeeId,
          departmentId: parsed.data.departmentId,
          assignedArea: parsed.data.assignedArea,
          specialization: parsed.data.specialization ?? null,
        });

        await tx.insert(auditLogs).values({
          actorUserId: req.appUser!.id,
          actorRole: 'ADMINISTRATOR',
          action: 'WORKER_CREATED',
          entityType: 'USER',
          entityId: String(newUser.id),
          detailsJson: { employeeId: parsed.data.employeeId, email },
        });

        return newUser.id;
      });
      createdNew = true;
    } else {
      if (target.role === 'ADMINISTRATOR') {
        res.status(409).json({
          error: 'CANNOT_DEMOTE_ADMIN',
          message: 'An existing ADMINISTRATOR account cannot be downgraded to WORKER through this endpoint.',
        });
        return;
      }
      workerUserId = target.id;
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({
            role: 'WORKER',
            roleApprovedByUserId: req.appUser!.id,
            updatedAt: new Date(),
          })
          .where(eq(users.id, target.id));

        await tx
          .insert(workerProfiles)
          .values({
            userId: target.id,
            employeeId: parsed.data.employeeId,
            departmentId: parsed.data.departmentId,
            assignedArea: parsed.data.assignedArea,
            specialization: parsed.data.specialization ?? null,
          })
          .onConflictDoUpdate({
            target: workerProfiles.userId,
            set: {
              employeeId: parsed.data.employeeId,
              departmentId: parsed.data.departmentId,
              assignedArea: parsed.data.assignedArea,
              specialization: parsed.data.specialization ?? null,
              updatedAt: new Date(),
            },
          });

        await tx.insert(auditLogs).values({
          actorUserId: req.appUser!.id,
          actorRole: 'ADMINISTRATOR',
          action: 'WORKER_AUTHORIZED',
          entityType: 'USER',
          entityId: String(target.id),
          detailsJson: { employeeId: parsed.data.employeeId, email: target.email },
        });
      });
    }

    res.status(201).json({ ok: true, userId: workerUserId, created: createdNew });
  } catch (err) {
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (pgCode === '23505') {
      res.status(409).json({
        error: 'DUPLICATE_RECORD',
        message: 'That email or employee ID is already registered.',
      });
      return;
    }
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({
        error: 'DATABASE_UNREACHABLE',
        message: 'Could not connect to PostgreSQL to authorize worker.',
      });
      return;
    }
    console.error('Worker authorize error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to authorize worker.' });
  }
});

// Edit worker profile (department, zone, specialization, availability, contact)
router.patch('/workers/:userId', async (req: AuthenticatedRequest, res) => {
  const userId = Number(req.params['userId']);
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120).optional(),
    phone: z.string().trim().max(32).optional().nullable(),
    departmentId: z.number().int().positive().optional(),
    assignedArea: z.string().trim().min(2).max(160).optional(),
    specialization: z.string().trim().max(120).optional().nullable(),
    isAvailable: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(userId) || userId <= 0 || !parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid worker update details required.' });
    return;
  }

  try {
    const db = getDb();
    if (parsed.data.departmentId !== undefined) {
      const [dept] = await db
        .select({ id: departments.id })
        .from(departments)
        .where(eq(departments.id, parsed.data.departmentId))
        .limit(1);
      if (!dept) {
        res.status(400).json({ error: 'INVALID_DEPARTMENT', message: 'Selected department does not exist.' });
        return;
      }
    }
    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ userId: workerProfiles.userId })
        .from(workerProfiles)
        .where(eq(workerProfiles.userId, userId))
        .limit(1);
      if (!existing) throw new Error('WORKER_NOT_FOUND');

      if (parsed.data.fullName !== undefined || parsed.data.phone !== undefined) {
        await tx
          .update(users)
          .set({
            ...(parsed.data.fullName !== undefined ? { fullName: parsed.data.fullName } : {}),
            ...(parsed.data.phone !== undefined ? { phone: parsed.data.phone || null } : {}),
            updatedAt: new Date(),
          })
          .where(eq(users.id, userId));
      }

      await tx
        .update(workerProfiles)
        .set({
          ...(parsed.data.departmentId !== undefined ? { departmentId: parsed.data.departmentId } : {}),
          ...(parsed.data.assignedArea !== undefined ? { assignedArea: parsed.data.assignedArea } : {}),
          ...(parsed.data.specialization !== undefined ? { specialization: parsed.data.specialization || null } : {}),
          ...(parsed.data.isAvailable !== undefined ? { isAvailable: parsed.data.isAvailable } : {}),
          updatedAt: new Date(),
        })
        .where(eq(workerProfiles.userId, userId));

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'WORKER_PROFILE_UPDATED',
        entityType: 'USER',
        entityId: String(userId),
        detailsJson: parsed.data,
      });
    });

    res.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'WORKER_NOT_FOUND') {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Worker profile not found.' });
      return;
    }
    console.error('Worker update error:', msg);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update worker profile.' });
  }
});

// Secure admin password reset for a worker account (bcrypt hash + revokes active sessions)
router.post('/workers/:userId/reset-password', async (req: AuthenticatedRequest, res) => {
  const userId = Number(req.params['userId']);
  const schema = z.object({
    newPassword: z.string().min(8, 'New password must be at least 8 characters long.').max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(userId) || userId <= 0 || !parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error?.issues[0]?.message ?? 'Valid worker ID and password (8+ characters) required.',
    });
    return;
  }

  try {
    const db = getDb();
    const passwordHash = await hashPassword(parsed.data.newPassword);

    const result = await db.transaction(async (tx) => {
      const [target] = await tx
        .select({
          id: users.id,
          role: users.role,
          email: users.email,
          tokenVersion: users.tokenVersion,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!target || target.role !== 'WORKER') {
        return null;
      }

      await tx
        .update(users)
        .set({
          passwordHash,
          tokenVersion: target.tokenVersion + 1,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));

      await tx
        .update(authSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt)));

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'WORKER_PASSWORD_RESET',
        entityType: 'USER',
        entityId: String(userId),
        detailsJson: { email: target.email, sessionsRevoked: true },
      });

      return { id: target.id, email: target.email };
    });

    if (!result) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Worker account not found.' });
      return;
    }

    res.json({
      ok: true,
      userId: result.id,
      message: 'Worker password updated and all active worker sessions revoked.',
    });
  } catch (err) {
    console.error('Worker password reset error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to reset worker password.' });
  }
});

router.get('/users', async (_req, res) => {
  try {
    const db = getDb();
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
        emailVerified: users.emailVerified,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt))
      .limit(200);
    res.json({ users: rows });
  } catch (err) {
    console.error('Users list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load users.' });
  }
});

/**
 * Admin-controlled creation of WORKER or ADMINISTRATOR accounts with bcrypt password hashes.
 */
router.post('/users', async (req: AuthenticatedRequest, res) => {
  const schema = z
    .object({
      fullName: z.string().trim().min(2, 'Full name is required.').max(120),
      email: z.string().trim().email('Valid email address required.').max(255),
      password: z.string().min(8, 'Password must be at least 8 characters long.').max(128),
      role: z.enum(['WORKER', 'ADMINISTRATOR']),
      phone: z.string().trim().max(32).optional(),
      employeeId: z.string().trim().min(2).max(40).optional(),
      departmentId: z.number().int().positive().optional(),
      assignedArea: z.string().trim().min(2).max(160).optional(),
      specialization: z.string().trim().max(120).optional(),
    })
    .superRefine((val, ctx) => {
      if (val.role === 'WORKER') {
        if (!val.employeeId) {
          ctx.addIssue({ code: 'custom', message: 'Employee ID is required for WORKER accounts.' });
        }
        if (!val.departmentId) {
          ctx.addIssue({ code: 'custom', message: 'Department is required for WORKER accounts.' });
        }
        if (!val.assignedArea) {
          ctx.addIssue({ code: 'custom', message: 'Assigned area is required for WORKER accounts.' });
        }
      }
    });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Invalid account creation fields.',
    });
    return;
  }

  const email = parsed.data.email.toLowerCase();

  try {
    const db = getDb();
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existing) {
      res.status(409).json({
        error: 'EMAIL_ALREADY_EXISTS',
        message: 'An account with this email address already exists.',
      });
      return;
    }

    if (parsed.data.role === 'WORKER' && parsed.data.departmentId) {
      const [dept] = await db
        .select({ id: departments.id })
        .from(departments)
        .where(eq(departments.id, parsed.data.departmentId))
        .limit(1);
      if (!dept) {
        res.status(400).json({
          error: 'INVALID_DEPARTMENT',
          message: 'Selected department does not exist.',
        });
        return;
      }
    }

    const passwordHash = await hashPassword(parsed.data.password);

    const created = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          fullName: parsed.data.fullName,
          phone: parsed.data.phone ?? null,
          role: parsed.data.role,
          roleApprovedByUserId: req.appUser!.id,
          isActive: true,
          emailVerified: true,
        })
        .returning({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          role: users.role,
          isActive: users.isActive,
          emailVerified: users.emailVerified,
          createdAt: users.createdAt,
        });

      if (parsed.data.role === 'WORKER') {
        await tx.insert(workerProfiles).values({
          userId: inserted.id,
          employeeId: parsed.data.employeeId!,
          departmentId: parsed.data.departmentId!,
          assignedArea: parsed.data.assignedArea!,
          specialization: parsed.data.specialization ?? null,
        });
      }

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'USER_CREATED_BY_ADMIN',
        entityType: 'USER',
        entityId: String(inserted.id),
        detailsJson: { email, role: parsed.data.role },
      });

      return inserted;
    });

    res.status(201).json({ user: created });
  } catch (err) {
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (pgCode === '23505') {
      res.status(409).json({
        error: 'DUPLICATE_RECORD',
        message: 'Email or employee ID is already registered.',
      });
      return;
    }
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({
        error: 'DATABASE_UNREACHABLE',
        message: 'Could not connect to PostgreSQL to create the account.',
      });
      return;
    }
    console.error('Admin create user error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to create account.' });
  }
});

router.patch('/users/:id/active', async (req: AuthenticatedRequest, res) => {
  const userId = Number(req.params['id']);
  const isActive = Boolean(req.body?.isActive);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Valid user ID required.' });
    return;
  }
  if (userId === req.appUser!.id && !isActive) {
    res.status(400).json({
      error: 'CANNOT_DISABLE_SELF',
      message: 'You cannot deactivate your own active administrator account.',
    });
    return;
  }

  try {
    const db = getDb();
    const updated = await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ id: users.id, tokenVersion: users.tokenVersion })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!current) return null;

      const [row] = await tx
        .update(users)
        .set({
          isActive,
          ...(isActive ? {} : { tokenVersion: current.tokenVersion + 1 }),
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId))
        .returning({ id: users.id, isActive: users.isActive });

      if (!isActive) {
        await tx
          .update(authSessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt)));
      }

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: isActive ? 'USER_ENABLED' : 'USER_DISABLED',
        entityType: 'USER',
        entityId: String(userId),
      });

      return row;
    });

    if (!updated) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'User not found.' });
      return;
    }
    res.json({ user: updated });
  } catch (err) {
    console.error('Toggle user error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update user status.' });
  }
});

router.get('/sla-policies', async (_req, res) => {
  try {
    const db = getDb();
    const rows = await db.select().from(slaPolicies).orderBy(slaPolicies.category, slaPolicies.priority);
    res.json({ policies: rows });
  } catch (err) {
    console.error('SLA policies error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load SLA policies.' });
  }
});

router.post('/sla-policies', async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    name: z.string().trim().min(3).max(120),
    category: z.enum([
      'GARBAGE',
      'POTHOLE_ROAD_DAMAGE',
      'BLOCKED_DRAINAGE',
      'WATERLOGGING',
      'OTHER',
    ]),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
    targetHours: z.number().int().positive().max(720),
    warningThresholdPercent: z.number().int().min(10).max(99).default(75),
    autoEscalateOnBreach: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid SLA policy fields.' });
    return;
  }

  try {
    const db = getDb();
    const [policy] = await db
      .insert(slaPolicies)
      .values({ ...parsed.data, updatedByUserId: req.appUser!.id })
      .onConflictDoUpdate({
        target: [slaPolicies.category, slaPolicies.priority],
        set: {
          name: parsed.data.name,
          targetHours: parsed.data.targetHours,
          warningThresholdPercent: parsed.data.warningThresholdPercent,
          autoEscalateOnBreach: parsed.data.autoEscalateOnBreach,
          updatedByUserId: req.appUser!.id,
          updatedAt: new Date(),
        },
      })
      .returning();

    res.status(201).json({ policy });
  } catch (err) {
    console.error('SLA upsert error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to save SLA policy.' });
  }
});

router.get('/audit-logs', async (_req, res) => {
  try {
    const db = getDb();
    const rows = await db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        actorRole: auditLogs.actorRole,
        actorName: users.fullName,
        detailsJson: auditLogs.detailsJson,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.actorUserId, users.id))
      .orderBy(desc(auditLogs.createdAt))
      .limit(200);
    res.json({ logs: rows });
  } catch (err) {
    console.error('Audit logs error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load audit logs.' });
  }
});

// ==============================================================================
// Real PostgreSQL Analytics Aggregations
// ==============================================================================

router.get('/analytics', async (req, res) => {
  try {
    const db = getDb();
    const deptIdRaw = typeof req.query['departmentId'] === 'string' ? Number(req.query['departmentId']) : NaN;
    const filterByDept = Number.isInteger(deptIdRaw) && deptIdRaw > 0;

    const [allComplaints, allWaste, allFacilities, allSla] = await Promise.all([
      filterByDept
        ? db
            .select({
              category: complaints.category,
              priority: complaints.priority,
              status: complaints.status,
              reportedAt: complaints.reportedAt,
              resolvedAt: complaints.resolvedAt,
            })
            .from(complaints)
            .where(eq(complaints.assignedDepartmentId, deptIdRaw))
        : db
            .select({
              category: complaints.category,
              priority: complaints.priority,
              status: complaints.status,
              reportedAt: complaints.reportedAt,
              resolvedAt: complaints.resolvedAt,
            })
            .from(complaints),
      db
        .select({
          materialClass: wasteRecords.materialClass,
          isManualOther: wasteRecords.isManualOther,
          recoveryPathway: wasteRecords.recoveryPathway,
          currentStage: wasteRecords.currentStage,
          estimatedWeightKg: wasteRecords.estimatedWeightKg,
        })
        .from(wasteRecords),
      db
        .select({
          name: recoveryFacilities.name,
          capacityTonsPerDay: recoveryFacilities.capacityTonsPerDay,
          availableCapacityTons: recoveryFacilities.availableCapacityTons,
          operatingStatus: recoveryFacilities.operatingStatus,
        })
        .from(recoveryFacilities),
      filterByDept
        ? db
            .select({
              isBreached: slaRecords.isBreached,
              metSla: slaRecords.metSla,
            })
            .from(slaRecords)
            .innerJoin(complaints, eq(slaRecords.complaintId, complaints.id))
            .where(eq(complaints.assignedDepartmentId, deptIdRaw))
        : db
            .select({
              isBreached: slaRecords.isBreached,
              metSla: slaRecords.metSla,
            })
            .from(slaRecords),
    ]);

    const byCategory = new Map<string, number>();
    const byPriority = new Map<string, number>();
    const byStatus = new Map<string, number>();

    for (const c of allComplaints) {
      byCategory.set(c.category, (byCategory.get(c.category) ?? 0) + 1);
      byPriority.set(c.priority, (byPriority.get(c.priority) ?? 0) + 1);
      byStatus.set(c.status, (byStatus.get(c.status) ?? 0) + 1);
    }

    const wasteByMaterial = new Map<string, number>();
    const wasteByPathway = new Map<string, number>();
    let totalEstimatedKg = 0;

    for (const w of allWaste) {
      const mat = w.isManualOther ? 'OTHER (Manual)' : w.materialClass ?? 'UNCLASSIFIED';
      wasteByMaterial.set(mat, (wasteByMaterial.get(mat) ?? 0) + 1);
      wasteByPathway.set(w.recoveryPathway, (wasteByPathway.get(w.recoveryPathway) ?? 0) + 1);
      if (w.estimatedWeightKg) totalEstimatedKg += Number(w.estimatedWeightKg);
    }

    const facilityUtilization = allFacilities.map((f) => {
      const cap = Number(f.capacityTonsPerDay);
      const avail = Number(f.availableCapacityTons);
      const used = Math.max(0, cap - avail);
      return {
        name: f.name,
        utilizationPercent: cap > 0 ? Math.round((used / cap) * 100) : 0,
        usedTons: Math.round(used * 100) / 100,
        capacityTons: cap,
        status: f.operatingStatus,
      };
    });

    const metCount = allSla.filter((s) => s.metSla === true).length;
    const breachedCount = allSla.filter((s) => s.isBreached).length;

    const resolvedComplaints = allComplaints.filter((c) => c.resolvedAt);
    const avgResolutionHours =
      resolvedComplaints.length > 0
        ? Math.round(
            (resolvedComplaints.reduce(
              (sum, c) =>
                sum + (new Date(c.resolvedAt!).getTime() - new Date(c.reportedAt).getTime()) / 3600000,
              0
            ) /
              resolvedComplaints.length) *
              10
          ) / 10
        : null;

    res.json({
      totals: {
        complaints: allComplaints.length,
        resolved: resolvedComplaints.length,
        wasteRecords: allWaste.length,
        totalEstimatedKg: Math.round(totalEstimatedKg * 10) / 10,
        avgResolutionHours,
        slaMet: metCount,
        slaBreached: breachedCount,
      },
      complaintsByCategory: Array.from(byCategory, ([name, value]) => ({ name, value })),
      complaintsByPriority: Array.from(byPriority, ([name, value]) => ({ name, value })),
      complaintsByStatus: Array.from(byStatus, ([name, value]) => ({ name, value })),
      wasteByMaterial: Array.from(wasteByMaterial, ([name, value]) => ({ name, value })),
      wasteByPathway: Array.from(wasteByPathway, ([name, value]) => ({ name, value })),
      facilityUtilization,
    });
  } catch (err) {
    console.error('Analytics error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to compute analytics.' });
  }
});

// ==============================================================================
// Explicit Opt-In Clearly-Labeled [DEMO] Sample Data Seeder (Admin only)
// ==============================================================================

router.post('/seed-demo', async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();

    await db
      .insert(departments)
      .values([
        { code: 'SWM', name: 'Solid Waste Management', defaultSlaHours: 24 },
        { code: 'ROADS', name: 'Roads & Infrastructure', defaultSlaHours: 48 },
        { code: 'DRAINAGE', name: 'Stormwater & Drainage', defaultSlaHours: 24 },
        { code: 'FLOOD_RESPONSE', name: 'Waterlogging & Emergency Response', defaultSlaHours: 12 },
        { code: 'CIVIC_GENERAL', name: 'General Civic Works', defaultSlaHours: 48 },
      ])
      .onConflictDoNothing({ target: departments.code });

    await db
      .insert(recoveryFacilities)
      .values([
        {
          facilityCode: 'DEMO-COMPOST-01',
          name: '[DEMO] GreenCycle Composting Hub',
          facilityType: 'Composting Facility',
          address: 'Sector 7 Industrial Park (Demo Location)',
          latitude: 12.981,
          longitude: 77.605,
          acceptedMaterials: ['ORGANIC'],
          acceptedPathways: ['COMPOSTABLE'],
          capacityTonsPerDay: '40.00',
          availableCapacityTons: '24.50',
          processingCapability: 'Aerobic windrow composting & organic soil amendment recovery',
          specialHandlingAuthorized: false,
          eWasteAuthorized: false,
          operatingStatus: 'ACTIVE',
        },
        {
          facilityCode: 'DEMO-MRF-02',
          name: '[DEMO] Metro Material Recovery Center',
          facilityType: 'Material Recovery Facility',
          address: 'North Ring Road Logistics Zone (Demo Location)',
          latitude: 12.996,
          longitude: 77.571,
          acceptedMaterials: ['PLASTIC', 'PAPER', 'METAL', 'GLASS', 'TEXTILE'],
          acceptedPathways: ['RECYCLABLE', 'REUSABLE'],
          capacityTonsPerDay: '85.00',
          availableCapacityTons: '41.00',
          processingCapability: 'Dry recyclables sorting, baling, cullet & scrap recovery',
          specialHandlingAuthorized: false,
          eWasteAuthorized: false,
          operatingStatus: 'ACTIVE',
        },
        {
          facilityCode: 'DEMO-EWASTE-03',
          name: '[DEMO] Authorized E-Waste & Special Handling Plant',
          facilityType: 'Hazardous & E-Waste Facility',
          address: 'Eco-Tech Park Phase II (Demo Location)',
          latitude: 12.952,
          longitude: 77.638,
          acceptedMaterials: ['E_WASTE', 'RESIDUAL'],
          acceptedPathways: ['HAZARDOUS_SPECIAL_HANDLING', 'RESIDUAL'],
          capacityTonsPerDay: '15.00',
          availableCapacityTons: '8.20',
          processingCapability: 'Certified dismantling, battery containment, and residual handling',
          specialHandlingAuthorized: true,
          eWasteAuthorized: true,
          operatingStatus: 'ACTIVE',
        },
      ])
      .onConflictDoNothing({ target: recoveryFacilities.facilityCode });

    const existingDemoComplaints = await db
      .select({ id: complaints.id })
      .from(complaints)
      .where(inArray(complaints.trackingCode, ['DEMO-2026-GARB', 'DEMO-2026-DRAIN', 'DEMO-2026-POTHOLE']));

    if (existingDemoComplaints.length === 0) {
      const [swm] = await db.select().from(departments).where(eq(departments.code, 'SWM')).limit(1);
      const [drain] = await db.select().from(departments).where(eq(departments.code, 'DRAINAGE')).limit(1);
      const [roads] = await db.select().from(departments).where(eq(departments.code, 'ROADS')).limit(1);
      const now = new Date();
      const due24 = new Date(now.getTime() + 24 * 3600 * 1000);

      const demoItems = [
        {
          trackingCode: 'DEMO-2026-GARB',
          reporterUserId: req.appUser!.id,
          category: 'GARBAGE' as const,
          title: '[DEMO] Uncollected street garbage pile near market lane',
          description: '[DEMO DATA] Sample complaint illustrating garbage accumulation routing and waste classification.',
          priority: 'MEDIUM' as const,
          priorityFactors: ['Garbage accumulation affects sanitation (+1)', 'Demo sample entry'],
          status: 'AWAITING_ASSIGNMENT' as const,
          assignedDepartmentId: swm?.id ?? null,
          latitude: 12.9716,
          longitude: 77.5946,
          addressText: 'MG Road Market Lane (Demo Coordinates)',
          wardOrZone: 'Ward 14 (Demo)',
          slaDeadlineAt: due24,
        },
        {
          trackingCode: 'DEMO-2026-DRAIN',
          reporterUserId: req.appUser!.id,
          category: 'BLOCKED_DRAINAGE' as const,
          title: '[DEMO] Blocked stormwater drain with surface runoff',
          description: '[DEMO DATA] Sample complaint illustrating drainage clearing and linked follow-up transport relay.',
          priority: 'HIGH' as const,
          priorityFactors: ['Blocked drainage can escalate into flooding (+2)', 'Demo sample entry'],
          status: 'AWAITING_ASSIGNMENT' as const,
          assignedDepartmentId: drain?.id ?? null,
          latitude: 12.9665,
          longitude: 77.6012,
          addressText: 'Richmond Circle Drain (Demo Coordinates)',
          wardOrZone: 'Ward 19 (Demo)',
          slaDeadlineAt: due24,
        },
        {
          trackingCode: 'DEMO-2026-POTHOLE',
          reporterUserId: req.appUser!.id,
          category: 'POTHOLE_ROAD_DAMAGE' as const,
          title: '[DEMO] Deep pothole on arterial lane',
          description: '[DEMO DATA] Sample complaint illustrating road damage prioritization and manual fallback.',
          priority: 'HIGH' as const,
          priorityFactors: ['Road damage poses safety risk (+2)', 'Demo sample entry'],
          status: 'AWAITING_ASSIGNMENT' as const,
          assignedDepartmentId: roads?.id ?? null,
          latitude: 12.9784,
          longitude: 77.5805,
          addressText: 'Race Course Road (Demo Coordinates)',
          wardOrZone: 'Ward 11 (Demo)',
          slaDeadlineAt: due24,
        },
      ];

      const inserted = await db.insert(complaints).values(demoItems).returning();
      await db.insert(slaRecords).values(
        inserted.map((c) => ({
          complaintId: c.id,
          targetHours: 24,
          startedAt: now,
          dueAt: due24,
        }))
      );
      await db.insert(complaintStatusHistory).values(
        inserted.map((c) => ({
          complaintId: c.id,
          fromStatus: null,
          toStatus: 'AWAITING_ASSIGNMENT' as const,
          changedByUserId: req.appUser!.id,
          reason: '[DEMO DATA] Seeded explicitly by administrator for demonstration.',
        }))
      );
    }

    await db.insert(auditLogs).values({
      actorUserId: req.appUser!.id,
      actorRole: 'ADMINISTRATOR',
      action: 'DEMO_DATA_SEEDED',
      entityType: 'SYSTEM',
      entityId: 'demo',
      detailsJson: { labeledAsDemo: true },
    });

    res.status(201).json({
      ok: true,
      message: 'Clearly labeled [DEMO] departments, 3 recovery facilities, and 3 sample complaints seeded.',
    });
  } catch (err) {
    console.error('Demo seed error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to seed demo data.' });
  }
});

// ==============================================================================
// AI Issue Analysis, Citizen Feedback & Formula-Safe CSV Exports
// ==============================================================================

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function buildCsv(headers: string[], rows: unknown[][]): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  return lines.join('\r\n') + '\r\n';
}

router.get('/ai-analyses', async (_req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const rows = await db
      .select({
        id: aiAnalysisRecords.id,
        complaintId: aiAnalysisRecords.complaintId,
        trackingCode: complaints.trackingCode,
        complaintTitle: complaints.title,
        modelDomain: aiAnalysisRecords.modelDomain,
        modelName: aiAnalysisRecords.modelName,
        modelVersion: aiAnalysisRecords.modelVersion,
        status: aiAnalysisRecords.status,
        predictedLabel: aiAnalysisRecords.predictedLabel,
        severityEstimate: aiAnalysisRecords.severityEstimate,
        confidenceScore: aiAnalysisRecords.confidenceScore,
        uncertaintyFlag: aiAnalysisRecords.uncertaintyFlag,
        explanationText: aiAnalysisRecords.explanationText,
        humanOverrideLabel: aiAnalysisRecords.humanOverrideLabel,
        createdAt: aiAnalysisRecords.createdAt,
      })
      .from(aiAnalysisRecords)
      .leftJoin(complaints, eq(aiAnalysisRecords.complaintId, complaints.id))
      .orderBy(desc(aiAnalysisRecords.createdAt))
      .limit(200);

    res.json({ analyses: rows });
  } catch (err) {
    console.error('Admin AI analyses list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load AI analysis records.' });
  }
});

router.get('/feedback', async (_req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const rows = await db
      .select({
        id: complaintFeedback.id,
        complaintId: complaintFeedback.complaintId,
        trackingCode: complaints.trackingCode,
        complaintTitle: complaints.title,
        citizenUserId: complaintFeedback.citizenUserId,
        workerUserId: complaintFeedback.workerUserId,
        rating: complaintFeedback.rating,
        comment: complaintFeedback.comment,
        createdAt: complaintFeedback.createdAt,
      })
      .from(complaintFeedback)
      .innerJoin(complaints, eq(complaintFeedback.complaintId, complaints.id))
      .orderBy(desc(complaintFeedback.createdAt))
      .limit(200);

    const userIds = Array.from(
      new Set(
        rows.flatMap((r) => (r.workerUserId ? [r.citizenUserId, r.workerUserId] : [r.citizenUserId]))
      )
    );
    const userRows =
      userIds.length > 0
        ? await db
            .select({ id: users.id, fullName: users.fullName })
            .from(users)
            .where(inArray(users.id, userIds))
        : [];
    const nameMap = new Map(userRows.map((u) => [u.id, u.fullName]));

    const feedback = rows.map((r) => ({
      id: r.id,
      complaintId: r.complaintId,
      trackingCode: r.trackingCode,
      complaintTitle: r.complaintTitle,
      citizenName: nameMap.get(r.citizenUserId) ?? 'Citizen',
      workerName: r.workerUserId ? nameMap.get(r.workerUserId) ?? null : null,
      rating: r.rating,
      comment: r.comment,
      createdAt: r.createdAt,
    }));

    const averageRating =
      feedback.length > 0
        ? Math.round((feedback.reduce((sum, f) => sum + f.rating, 0) / feedback.length) * 100) / 100
        : null;

    res.json({ feedback, averageRating });
  } catch (err) {
    console.error('Admin feedback list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load citizen feedback.' });
  }
});

router.get('/export', async (req: AuthenticatedRequest, res) => {
  const entity = typeof req.query['entity'] === 'string' ? req.query['entity'] : '';
  const allowed = new Set(['complaints', 'workers', 'feedback', 'audit', 'waste']);
  if (!allowed.has(entity)) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Valid export entity required: complaints, workers, feedback, audit, or waste.',
    });
    return;
  }

  try {
    const db = getDb();
    let csv = '';

    if (entity === 'complaints') {
      const rows = await db
        .select({
          trackingCode: complaints.trackingCode,
          title: complaints.title,
          category: complaints.category,
          priority: complaints.priority,
          status: complaints.status,
          addressText: complaints.addressText,
          wardOrZone: complaints.wardOrZone,
          latitude: complaints.latitude,
          longitude: complaints.longitude,
          slaDeadlineAt: complaints.slaDeadlineAt,
          reportedAt: complaints.reportedAt,
          resolvedAt: complaints.resolvedAt,
        })
        .from(complaints)
        .orderBy(desc(complaints.reportedAt))
        .limit(5000);
      csv = buildCsv(
        ['Tracking Code', 'Title', 'Category', 'Priority', 'Status', 'Address', 'Ward/Zone', 'Latitude', 'Longitude', 'SLA Deadline', 'Reported At', 'Resolved At'],
        rows.map((r) => [
          r.trackingCode,
          r.title,
          r.category,
          r.priority,
          r.status,
          r.addressText,
          r.wardOrZone,
          r.latitude,
          r.longitude,
          r.slaDeadlineAt?.toISOString() ?? '',
          r.reportedAt.toISOString(),
          r.resolvedAt?.toISOString() ?? '',
        ])
      );
    } else if (entity === 'workers') {
      const rows = await db
        .select({
          employeeId: workerProfiles.employeeId,
          fullName: users.fullName,
          email: users.email,
          departmentName: departments.name,
          assignedArea: workerProfiles.assignedArea,
          isAvailable: workerProfiles.isAvailable,
          isActive: users.isActive,
          civicTrustScore: workerProfiles.karmaScore,
          performanceLevel: workerProfiles.karmaBadge,
        })
        .from(workerProfiles)
        .innerJoin(users, eq(workerProfiles.userId, users.id))
        .innerJoin(departments, eq(workerProfiles.departmentId, departments.id))
        .orderBy(workerProfiles.employeeId);
      csv = buildCsv(
        ['Employee ID', 'Full Name', 'Email', 'Department', 'Assigned Area', 'Available', 'Active', 'CivicTrust Score', 'Performance Level'],
        rows.map((r) => [
          r.employeeId,
          r.fullName,
          r.email,
          r.departmentName,
          r.assignedArea,
          r.isAvailable ? 'YES' : 'NO',
          r.isActive ? 'YES' : 'NO',
          r.civicTrustScore ?? '',
          r.performanceLevel ?? 'Unrated',
        ])
      );
    } else if (entity === 'feedback') {
      const rows = await db
        .select({
          trackingCode: complaints.trackingCode,
          title: complaints.title,
          rating: complaintFeedback.rating,
          comment: complaintFeedback.comment,
          createdAt: complaintFeedback.createdAt,
        })
        .from(complaintFeedback)
        .innerJoin(complaints, eq(complaintFeedback.complaintId, complaints.id))
        .orderBy(desc(complaintFeedback.createdAt))
        .limit(5000);
      csv = buildCsv(
        ['Tracking Code', 'Complaint Title', 'Rating (1-5)', 'Comment', 'Submitted At'],
        rows.map((r) => [r.trackingCode, r.title, r.rating, r.comment ?? '', r.createdAt.toISOString()])
      );
    } else if (entity === 'waste') {
      const rows = await db
        .select({
          wasteCode: wasteRecords.wasteCode,
          materialClass: wasteRecords.materialClass,
          recoveryPathway: wasteRecords.recoveryPathway,
          currentStage: wasteRecords.currentStage,
          estimatedWeightKg: wasteRecords.estimatedWeightKg,
          contaminationWarning: wasteRecords.contaminationWarning,
          createdAt: wasteRecords.createdAt,
        })
        .from(wasteRecords)
        .orderBy(desc(wasteRecords.createdAt))
        .limit(5000);
      csv = buildCsv(
        ['Waste Code', 'Material Class', 'Recovery Pathway', 'Current Stage', 'Est Weight (kg)', 'Contamination Flag', 'Created At'],
        rows.map((r) => [
          r.wasteCode,
          r.materialClass,
          r.recoveryPathway,
          r.currentStage,
          r.estimatedWeightKg ?? '',
          r.contaminationWarning ? 'YES' : 'NO',
          r.createdAt.toISOString(),
        ])
      );
    } else if (entity === 'audit') {
      const rows = await db
        .select({
          id: auditLogs.id,
          actorRole: auditLogs.actorRole,
          action: auditLogs.action,
          entityType: auditLogs.entityType,
          entityId: auditLogs.entityId,
          createdAt: auditLogs.createdAt,
        })
        .from(auditLogs)
        .orderBy(desc(auditLogs.createdAt))
        .limit(5000);
      csv = buildCsv(
        ['Audit ID', 'Actor Role', 'Action', 'Entity Type', 'Entity ID', 'Timestamp'],
        rows.map((r) => [r.id, r.actorRole ?? '', r.action, r.entityType, r.entityId ?? '', r.createdAt.toISOString()])
      );
    }

    await db.insert(auditLogs).values({
      actorUserId: req.appUser!.id,
      actorRole: 'ADMINISTRATOR',
      action: 'ADMIN_REPORT_EXPORTED',
      entityType: 'REPORT',
      entityId: entity,
      detailsJson: { format: 'CSV' },
    });

    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="urbanpulse-${entity}-${stamp}.csv"`);
    res.send(csv);
  } catch (err) {
    console.error('Admin CSV export error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to generate CSV export.' });
  }
});

export default router;
