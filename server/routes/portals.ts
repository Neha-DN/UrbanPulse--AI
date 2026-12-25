import { Router } from 'express';
import { and, count, eq } from 'drizzle-orm';
import { getDb } from '../../src/db/index.ts';
import {
  auditLogs,
  complaintAssignments,
  complaints,
  departments,
  recoveryFacilities,
  slaRecords,
  users,
  wasteRecords,
  workerKarmaEvents,
  workerProfiles,
} from '../../src/db/schema.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
  requireRole,
} from '../middleware/auth.ts';
import { computeWorkerKarmaFromDb } from '../services/workerKarma.ts';

const router = Router();

/**
 * Citizen Dashboard Summary (strictly CITIZEN role, scoped to req.appUser.id).
 * Note: CivicTrust Score is exclusively a Worker accountability & performance metric.
 */
router.get(
  '/citizen/summary',
  requireAuthToken,
  requireAppUser,
  requireRole('CITIZEN'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const userId = req.appUser!.id;

      const userComplaints = await db
        .select({ status: complaints.status })
        .from(complaints)
        .where(eq(complaints.reporterUserId, userId));

      const counts = {
        total: userComplaints.length,
        pending: userComplaints.filter((c) =>
          ['SUBMITTED', 'AI_ANALYSIS_PENDING', 'AWAITING_ASSIGNMENT'].includes(c.status)
        ).length,
        verified: userComplaints.filter((c) => c.status === 'VERIFIED').length,
        inProgress: userComplaints.filter((c) =>
          ['ASSIGNED', 'IN_PROGRESS', 'AWAITING_VERIFICATION', 'ESCALATED'].includes(c.status)
        ).length,
        resolved: userComplaints.filter((c) => c.status === 'RESOLVED').length,
        closed: userComplaints.filter((c) => c.status === 'CLOSED').length,
        rejected: userComplaints.filter((c) => c.status === 'REJECTED').length,
      };

      res.json({ counts });
    } catch (err) {
      console.error('Citizen summary error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load citizen summary.' });
    }
  }
);

/**
 * Worker Dashboard Summary (strictly WORKER role, includes live KarmaScore breakdown)
 */
router.get(
  '/worker/summary',
  requireAuthToken,
  requireAppUser,
  requireRole('WORKER'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const userId = req.appUser!.id;

      const [assignedRows, profileRows, karma] = await Promise.all([
        db
          .select({
            status: complaints.status,
            priority: complaints.priority,
            slaDeadlineAt: complaints.slaDeadlineAt,
          })
          .from(complaintAssignments)
          .innerJoin(complaints, eq(complaintAssignments.complaintId, complaints.id))
          .where(
            and(
              eq(complaintAssignments.workerUserId, userId),
              eq(complaintAssignments.isActive, true)
            )
          ),
        db
          .select({
            employeeId: workerProfiles.employeeId,
            assignedArea: workerProfiles.assignedArea,
            departmentName: departments.name,
            isAvailable: workerProfiles.isAvailable,
          })
          .from(workerProfiles)
          .innerJoin(departments, eq(workerProfiles.departmentId, departments.id))
          .where(eq(workerProfiles.userId, userId))
          .limit(1),
        computeWorkerKarmaFromDb(db, userId),
      ]);

      const now = Date.now();
      res.json({
        profile: profileRows[0] ?? null,
        counts: {
          assigned: assignedRows.length,
          active: assignedRows.filter((r) => ['ASSIGNED', 'IN_PROGRESS'].includes(r.status)).length,
          awaitingVerification: assignedRows.filter((r) => r.status === 'AWAITING_VERIFICATION').length,
          completed: assignedRows.filter((r) => ['RESOLVED', 'CLOSED'].includes(r.status)).length,
          overdue: assignedRows.filter(
            (r) =>
              !['RESOLVED', 'CLOSED', 'REJECTED'].includes(r.status) &&
              r.slaDeadlineAt &&
              new Date(r.slaDeadlineAt).getTime() < now
          ).length,
          highPriority: assignedRows.filter((r) => ['HIGH', 'CRITICAL'].includes(r.priority)).length,
        },
        karma: karma
          ? {
              karmaScore: karma.karmaScore,
              karmaBadge: karma.karmaBadge,
              slaCompliancePercent: karma.slaCompliancePercent,
              verificationSuccessPercent: karma.verificationSuccessPercent,
              avgCitizenRating: karma.avgCitizenRating,
              feedbackCount: karma.feedbackCount,
            }
          : null,
      });
    } catch (err) {
      console.error('Worker summary error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load worker summary.' });
    }
  }
);

/**
 * Administrator Dashboard Summary (strictly ADMINISTRATOR role, full real PostgreSQL KPIs)
 */
router.get(
  '/admin/summary',
  requireAuthToken,
  requireAppUser,
  requireRole('ADMINISTRATOR'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const deptIdRaw =
        typeof req.query['departmentId'] === 'string' && req.query['departmentId'].trim()
          ? Number(req.query['departmentId'])
          : NaN;
      const filterByDept = Number.isInteger(deptIdRaw) && deptIdRaw > 0;

      const [
        allComplaints,
        allSla,
        allFacilities,
        [wasteTotal],
        allWorkers,
        [auditTotal],
        [openDisputes],
        deptRows,
      ] = await Promise.all([
        filterByDept
          ? db
              .select({ status: complaints.status, slaDeadlineAt: complaints.slaDeadlineAt })
              .from(complaints)
              .where(eq(complaints.assignedDepartmentId, deptIdRaw))
          : db
              .select({ status: complaints.status, slaDeadlineAt: complaints.slaDeadlineAt })
              .from(complaints),
        filterByDept
          ? db
              .select({ isBreached: slaRecords.isBreached, metSla: slaRecords.metSla })
              .from(slaRecords)
              .innerJoin(complaints, eq(slaRecords.complaintId, complaints.id))
              .where(eq(complaints.assignedDepartmentId, deptIdRaw))
          : db
              .select({ isBreached: slaRecords.isBreached, metSla: slaRecords.metSla })
              .from(slaRecords),
        db
          .select({ operatingStatus: recoveryFacilities.operatingStatus })
          .from(recoveryFacilities),
        db.select({ value: count() }).from(wasteRecords),
        filterByDept
          ? db
              .select({ isActive: users.isActive })
              .from(workerProfiles)
              .innerJoin(users, eq(workerProfiles.userId, users.id))
              .where(eq(workerProfiles.departmentId, deptIdRaw))
          : db.select({ isActive: users.isActive }).from(users).where(eq(users.role, 'WORKER')),
        db.select({ value: count() }).from(auditLogs),
        db
          .select({ value: count() })
          .from(workerKarmaEvents)
          .where(eq(workerKarmaEvents.disputeStatus, 'OPEN')),
        filterByDept
          ? db
              .select({ id: departments.id, code: departments.code, name: departments.name })
              .from(departments)
              .where(eq(departments.id, deptIdRaw))
              .limit(1)
          : Promise.resolve([]),
      ]);

      const now = Date.now();
      const pendingComplaints = allComplaints.filter((c) =>
        ['SUBMITTED', 'AI_ANALYSIS_PENDING', 'AWAITING_ASSIGNMENT'].includes(c.status)
      ).length;
      const verifiedComplaints = allComplaints.filter((c) => c.status === 'VERIFIED').length;
      const assignedComplaints = allComplaints.filter((c) => c.status === 'ASSIGNED').length;
      const inProgressComplaints = allComplaints.filter((c) =>
        ['IN_PROGRESS', 'AWAITING_VERIFICATION', 'ESCALATED'].includes(c.status)
      ).length;
      const resolvedComplaints = allComplaints.filter((c) => c.status === 'RESOLVED').length;
      const closedComplaints = allComplaints.filter((c) => c.status === 'CLOSED').length;
      const overdueComplaints = allComplaints.filter(
        (c) =>
          !['RESOLVED', 'CLOSED', 'REJECTED'].includes(c.status) &&
          c.slaDeadlineAt &&
          new Date(c.slaDeadlineAt).getTime() < now
      ).length;

      const resolvedOrClosed = resolvedComplaints + closedComplaints;
      const nonRejected = allComplaints.filter((c) => c.status !== 'REJECTED').length;
      const resolutionRatePercent =
        nonRejected > 0 ? Math.round((resolvedOrClosed / nonRejected) * 1000) / 10 : null;

      const slaDecided = allSla.filter((s) => s.metSla !== null);
      const slaMet = slaDecided.filter((s) => s.metSla === true).length;
      const slaCompliancePercent =
        slaDecided.length > 0 ? Math.round((slaMet / slaDecided.length) * 1000) / 10 : null;

      res.json({
        selectedDepartment: deptRows[0] ?? null,
        metrics: {
          totalComplaints: allComplaints.length,
          pendingComplaints,
          verifiedComplaints,
          assignedComplaints,
          inProgressComplaints,
          resolvedComplaints,
          closedComplaints,
          overdueComplaints,
          slaBreaches: allSla.filter((s) => s.isBreached).length,
          activeFacilities: allFacilities.filter((f) => f.operatingStatus !== 'OFFLINE').length,
          totalFacilities: allFacilities.length,
          wasteRecords: Number(wasteTotal?.value ?? 0),
          registeredWorkers: allWorkers.length,
          activeWorkers: allWorkers.filter((w) => w.isActive).length,
          auditEvents: Number(auditTotal?.value ?? 0),
          openDisputes: Number(openDisputes?.value ?? 0),
          resolutionRatePercent,
          slaCompliancePercent,
        },
      });
    } catch (err) {
      console.error('Admin summary error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load admin summary.' });
    }
  }
);

export default router;
