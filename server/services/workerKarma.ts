import { and, desc, eq, inArray } from 'drizzle-orm';
import { getDb } from '../../src/db/index.ts';
import {
  complaintAssignments,
  complaintFeedback,
  complaintStatusHistory,
  complaints,
  departments,
  users,
  verificationRecords,
  workerKarmaEvents,
  workerProfiles,
} from '../../src/db/schema.ts';

type DbLike = ReturnType<typeof getDb> | Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

export interface WorkerKarmaBreakdown {
  workerUserId: number;
  fullName: string;
  email: string;
  employeeId: string;
  departmentId: number;
  departmentName: string;
  assignedArea: string;
  isAvailable: boolean;
  isActive: boolean;
  tasksAssigned: number;
  tasksCompleted: number;
  tasksOverdue: number;
  onTimeCompletions: number;
  onTimePercent: number | null;
  slaCompliancePercent: number | null;
  verificationApproved: number;
  verificationRejected: number;
  verificationTotalDecided: number;
  verificationSuccessPercent: number | null;
  reopenedTasks: number;
  feedbackCount: number;
  avgCitizenRating: number | null;
  baseScore: number | null;
  penaltyTotal: number;
  adminAdjustmentTotal: number;
  karmaScore: number | null;
  karmaBadge: string;
  openDisputesCount: number;
  formulaDescription: string;
}

export interface WorkerAchievement {
  id: string;
  label: string;
  description: string;
}

export function deriveWorkerAchievements(input: {
  tasksCompleted: number;
  onTimePercent: number | null;
  verificationApproved: number;
  verificationRejected: number;
  avgCitizenRating: number | null;
  feedbackCount: number;
  karmaScore: number | null;
}): WorkerAchievement[] {
  const earned: WorkerAchievement[] = [];
  if (input.tasksCompleted >= 1) {
    earned.push({
      id: 'FIRST_VERIFIED_FIX',
      label: 'First Verified Resolution',
      description: 'Completed and verified your first field complaint.',
    });
  }
  if (input.tasksCompleted >= 5) {
    earned.push({
      id: 'FIELD_VETERAN_5',
      label: 'Reliable Field Responder',
      description: 'Completed 5 or more verified municipal tasks.',
    });
  }
  if (input.tasksCompleted >= 3 && (input.onTimePercent ?? 0) >= 90) {
    earned.push({
      id: 'ON_TIME_STREAK',
      label: 'SLA Punctuality Star',
      description: 'Maintained 90%+ on-time SLA completion across 3+ tasks.',
    });
  }
  if (input.verificationApproved >= 3 && input.verificationRejected === 0) {
    earned.push({
      id: 'ZERO_REJECTIONS',
      label: 'Zero-Rework Evidence',
      description: '3+ approved verifications with zero rejected submissions.',
    });
  }
  if (input.feedbackCount >= 2 && (input.avgCitizenRating ?? 0) >= 4.5) {
    earned.push({
      id: 'CITIZEN_TRUST_HIGH',
      label: 'Top Citizen Rating',
      description: 'Average 4.5/5+ citizen rating from 2+ verified reviews.',
    });
  }
  if (input.karmaScore !== null && input.karmaScore >= 90 && input.tasksCompleted >= 3) {
    earned.push({
      id: 'CIVICTRUST_EXEMPLAR',
      label: 'CivicTrust Exemplar',
      description: 'Achieved a CivicTrust Score of 90+ with 3+ completed tasks.',
    });
  }
  return earned;
}

export function resolveWorkerKarmaBadge(score: number | null): string {
  if (score === null) return 'Unrated (No Completed Tasks)';
  if (score >= 90) return 'Exemplary Responder';
  if (score >= 75) return 'Reliable Performer';
  if (score >= 60) return 'Developing Performer';
  return 'Needs Coaching';
}

export function computeWorkerKarmaFormula(input: {
  tasksCompleted: number;
  tasksOverdue: number;
  onTimePercent: number | null;
  slaCompliancePercent: number | null;
  verificationSuccessPercent: number | null;
  verificationRejected: number;
  reopenedTasks: number;
  avgCitizenRating: number | null;
  feedbackCount: number;
  adminAdjustmentTotal: number;
}): {
  baseScore: number | null;
  penaltyTotal: number;
  karmaScore: number | null;
  karmaBadge: string;
  formulaDescription: string;
} {
  const hasActivity =
    input.tasksCompleted > 0 ||
    input.tasksOverdue > 0 ||
    input.verificationRejected > 0 ||
    input.reopenedTasks > 0 ||
    input.feedbackCount > 0;

  if (!hasActivity) {
    return {
      baseScore: null,
      penaltyTotal: 0,
      karmaScore: null,
      karmaBadge: resolveWorkerKarmaBadge(null),
      formulaDescription:
        'CivicTrust Score displays — until real verified tasks, SLA records, verification outcomes, or citizen feedback exist in PostgreSQL. Fair policy: workers are never penalized for delays or resource shortages outside their control.',
    };
  }

  const slaComponent = input.slaCompliancePercent ?? 100;
  const verifComponent = input.verificationSuccessPercent ?? 100;
  const hasFeedback = input.feedbackCount > 0 && input.avgCitizenRating !== null;

  let baseScore: number;
  let formulaDescription: string;
  if (hasFeedback) {
    const feedbackPct = (input.avgCitizenRating! / 5) * 100;
    baseScore = slaComponent * 0.4 + verifComponent * 0.4 + feedbackPct * 0.2;
    formulaDescription =
      'CivicTrust Score = 40% SLA Compliance + 40% Verification Success + 20% Citizen Feedback Rating − Penalties (reopened × 4, overdue × 3, rejected evidence × 2; capped at 30) + Audited Admin Adjustments. Delays or shortages outside worker control should be waived by an administrator.';
  } else {
    baseScore = slaComponent * 0.5 + verifComponent * 0.5;
    formulaDescription =
      'CivicTrust Score = 50% SLA Compliance + 50% Verification Success (shifts to 40/40/20 when citizen feedback exists) − Penalties (reopened × 4, overdue × 3, rejected evidence × 2; capped at 30) + Audited Admin Adjustments. Delays or shortages outside worker control should be waived by an administrator.';
  }

  const penaltyTotal = Math.min(
    30,
    input.reopenedTasks * 4 + input.tasksOverdue * 3 + input.verificationRejected * 2
  );
  const rawFinal = baseScore - penaltyTotal + input.adminAdjustmentTotal;
  const karmaScore = Math.max(0, Math.min(100, Math.round(rawFinal * 100) / 100));

  return {
    baseScore: Math.round(baseScore * 100) / 100,
    penaltyTotal,
    karmaScore,
    karmaBadge: resolveWorkerKarmaBadge(karmaScore),
    formulaDescription,
  };
}

/**
 * Computes transparent backend CivicTrust Score metrics strictly from PostgreSQL task,
 * SLA, verification, feedback, and admin adjustment records.
 */
export async function computeWorkerKarmaFromDb(
  db: DbLike,
  workerUserId: number
): Promise<WorkerKarmaBreakdown | null> {
  const [workerRow] = await db
    .select({
      workerUserId: users.id,
      fullName: users.fullName,
      email: users.email,
      isActive: users.isActive,
      employeeId: workerProfiles.employeeId,
      departmentId: workerProfiles.departmentId,
      departmentName: departments.name,
      assignedArea: workerProfiles.assignedArea,
      isAvailable: workerProfiles.isAvailable,
    })
    .from(workerProfiles)
    .innerJoin(users, eq(workerProfiles.userId, users.id))
    .innerJoin(departments, eq(workerProfiles.departmentId, departments.id))
    .where(eq(workerProfiles.userId, workerUserId))
    .limit(1);

  if (!workerRow) return null;

  const assignments = await db
    .select({
      complaintId: complaintAssignments.complaintId,
      status: complaints.status,
      slaDeadlineAt: complaints.slaDeadlineAt,
      resolvedAt: complaints.resolvedAt,
    })
    .from(complaintAssignments)
    .innerJoin(complaints, eq(complaintAssignments.complaintId, complaints.id))
    .where(eq(complaintAssignments.workerUserId, workerUserId));

  // Deduplicate by complaintId (in case reassigned back)
  const uniqueMap = new Map<number, (typeof assignments)[number]>();
  for (const row of assignments) {
    uniqueMap.set(row.complaintId, row);
  }
  const uniqueTasks = Array.from(uniqueMap.values());
  const complaintIds = uniqueTasks.map((t) => t.complaintId);

  const completed = uniqueTasks.filter((t) => t.status === 'RESOLVED' || t.status === 'CLOSED');
  const now = Date.now();
  const overdue = uniqueTasks.filter(
    (t) =>
      !['RESOLVED', 'CLOSED', 'REJECTED'].includes(t.status) &&
      t.slaDeadlineAt &&
      new Date(t.slaDeadlineAt).getTime() < now
  );
  const onTime = completed.filter(
    (t) => t.resolvedAt && t.slaDeadlineAt && new Date(t.resolvedAt) <= new Date(t.slaDeadlineAt)
  );

  const onTimePercent =
    completed.length > 0 ? Math.round((onTime.length / completed.length) * 10000) / 100 : null;
  const slaCompliancePercent = onTimePercent;

  let verifApproved = 0;
  let verifRejected = 0;
  let reopenedTasks = 0;

  if (complaintIds.length > 0) {
    const verifs = await db
      .select({ outcome: verificationRecords.outcome })
      .from(verificationRecords)
      .where(inArray(verificationRecords.complaintId, complaintIds));
    for (const v of verifs) {
      if (v.outcome === 'APPROVED') verifApproved += 1;
      else if (v.outcome === 'REJECTED' || v.outcome === 'MORE_EVIDENCE_REQUESTED') verifRejected += 1;
    }

    const reopenRows = await db
      .select({ fromStatus: complaintStatusHistory.fromStatus, toStatus: complaintStatusHistory.toStatus })
      .from(complaintStatusHistory)
      .where(
        and(
          inArray(complaintStatusHistory.complaintId, complaintIds),
          inArray(complaintStatusHistory.fromStatus, ['RESOLVED', 'CLOSED'])
        )
      );
    reopenedTasks = reopenRows.filter((r) => r.toStatus === 'IN_PROGRESS').length;
  }

  const verifTotalDecided = verifApproved + verifRejected;
  const verificationSuccessPercent =
    verifTotalDecided > 0 ? Math.round((verifApproved / verifTotalDecided) * 10000) / 100 : null;

  const feedbackRows = await db
    .select({ rating: complaintFeedback.rating })
    .from(complaintFeedback)
    .where(eq(complaintFeedback.workerUserId, workerUserId));
  const feedbackCount = feedbackRows.length;
  const avgCitizenRating =
    feedbackCount > 0
      ? Math.round((feedbackRows.reduce((s, r) => s + r.rating, 0) / feedbackCount) * 100) / 100
      : null;

  const eventRows = await db
    .select({
      pointsDelta: workerKarmaEvents.pointsDelta,
      isAdminAdjustment: workerKarmaEvents.isAdminAdjustment,
      disputeStatus: workerKarmaEvents.disputeStatus,
    })
    .from(workerKarmaEvents)
    .where(eq(workerKarmaEvents.workerUserId, workerUserId));

  const adminAdjustmentTotal = Math.round(
    eventRows
      .filter((e) => e.isAdminAdjustment)
      .reduce((sum, e) => sum + Number(e.pointsDelta), 0) * 100
  ) / 100;
  const openDisputesCount = eventRows.filter((e) => e.disputeStatus === 'OPEN').length;

  const formula = computeWorkerKarmaFormula({
    tasksCompleted: completed.length,
    tasksOverdue: overdue.length,
    onTimePercent,
    slaCompliancePercent,
    verificationSuccessPercent,
    verificationRejected: verifRejected,
    reopenedTasks,
    avgCitizenRating,
    feedbackCount,
    adminAdjustmentTotal,
  });

  return {
    ...workerRow,
    tasksAssigned: uniqueTasks.length,
    tasksCompleted: completed.length,
    tasksOverdue: overdue.length,
    onTimeCompletions: onTime.length,
    onTimePercent,
    slaCompliancePercent,
    verificationApproved: verifApproved,
    verificationRejected: verifRejected,
    verificationTotalDecided: verifTotalDecided,
    verificationSuccessPercent,
    reopenedTasks,
    feedbackCount,
    avgCitizenRating,
    baseScore: formula.baseScore,
    penaltyTotal: formula.penaltyTotal,
    adminAdjustmentTotal,
    karmaScore: formula.karmaScore,
    karmaBadge: formula.karmaBadge,
    openDisputesCount,
    formulaDescription: formula.formulaDescription,
  };
}

/**
 * Recalculates a worker's live KarmaScore, persists it onto worker_profiles,
 * and optionally inserts an immutable event record (deduplicated via referenceKey).
 */
export async function syncWorkerKarmaAndRecordEvent(
  db: DbLike,
  params: {
    workerUserId: number;
    eventType: string;
    pointsDelta: number;
    reason: string;
    referenceKey?: string;
    complaintId?: number | null;
    verificationId?: number | null;
    feedbackId?: number | null;
    createdByUserId?: number | null;
    isAdminAdjustment?: boolean;
  }
): Promise<WorkerKarmaBreakdown | null> {
  if (params.referenceKey) {
    const existing = await db
      .select({ id: workerKarmaEvents.id })
      .from(workerKarmaEvents)
      .where(eq(workerKarmaEvents.referenceKey, params.referenceKey))
      .limit(1);
    if (existing.length > 0) {
      return computeWorkerKarmaFromDb(db, params.workerUserId);
    }
  }

  // Insert adjustment first so it is included in the recalculated score
  let insertedId: number | null = null;
  if (params.isAdminAdjustment) {
    const [inserted] = await db
      .insert(workerKarmaEvents)
      .values({
        workerUserId: params.workerUserId,
        eventType: params.eventType,
        pointsDelta: params.pointsDelta.toFixed(2),
        scoreAfter: null,
        referenceKey: params.referenceKey ?? null,
        complaintId: params.complaintId ?? null,
        verificationId: params.verificationId ?? null,
        feedbackId: params.feedbackId ?? null,
        reason: params.reason,
        createdByUserId: params.createdByUserId ?? null,
        isAdminAdjustment: true,
      })
      .returning({ id: workerKarmaEvents.id });
    insertedId = inserted.id;
  }

  const breakdown = await computeWorkerKarmaFromDb(db, params.workerUserId);
  if (!breakdown) return null;

  await db
    .update(workerProfiles)
    .set({
      karmaScore: breakdown.karmaScore !== null ? breakdown.karmaScore.toFixed(2) : null,
      karmaBadge: breakdown.karmaBadge,
      updatedAt: new Date(),
    })
    .where(eq(workerProfiles.userId, params.workerUserId));

  if (params.isAdminAdjustment && insertedId !== null) {
    await db
      .update(workerKarmaEvents)
      .set({ scoreAfter: breakdown.karmaScore !== null ? breakdown.karmaScore.toFixed(2) : null })
      .where(eq(workerKarmaEvents.id, insertedId));
  } else {
    await db.insert(workerKarmaEvents).values({
      workerUserId: params.workerUserId,
      eventType: params.eventType,
      pointsDelta: params.pointsDelta.toFixed(2),
      scoreAfter: breakdown.karmaScore !== null ? breakdown.karmaScore.toFixed(2) : null,
      referenceKey: params.referenceKey ?? null,
      complaintId: params.complaintId ?? null,
      verificationId: params.verificationId ?? null,
      feedbackId: params.feedbackId ?? null,
      reason: params.reason,
      createdByUserId: params.createdByUserId ?? null,
      isAdminAdjustment: false,
    });
  }

  return breakdown;
}

export async function listWorkerKarmaEvents(db: DbLike, workerUserId: number, limit = 100) {
  return db
    .select({
      id: workerKarmaEvents.id,
      workerUserId: workerKarmaEvents.workerUserId,
      eventType: workerKarmaEvents.eventType,
      pointsDelta: workerKarmaEvents.pointsDelta,
      scoreAfter: workerKarmaEvents.scoreAfter,
      complaintId: workerKarmaEvents.complaintId,
      trackingCode: complaints.trackingCode,
      verificationId: workerKarmaEvents.verificationId,
      feedbackId: workerKarmaEvents.feedbackId,
      reason: workerKarmaEvents.reason,
      isAdminAdjustment: workerKarmaEvents.isAdminAdjustment,
      createdByName: users.fullName,
      disputeStatus: workerKarmaEvents.disputeStatus,
      disputeNote: workerKarmaEvents.disputeNote,
      disputedAt: workerKarmaEvents.disputedAt,
      createdAt: workerKarmaEvents.createdAt,
    })
    .from(workerKarmaEvents)
    .leftJoin(complaints, eq(workerKarmaEvents.complaintId, complaints.id))
    .leftJoin(users, eq(workerKarmaEvents.createdByUserId, users.id))
    .where(eq(workerKarmaEvents.workerUserId, workerUserId))
    .orderBy(desc(workerKarmaEvents.createdAt))
    .limit(limit);
}
