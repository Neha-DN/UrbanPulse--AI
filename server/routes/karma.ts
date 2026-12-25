import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../src/db/index.ts';
import {
  auditLogs,
  complaintFeedback,
  complaints,
  notifications,
  users,
  workerKarmaEvents,
  workerProfiles,
} from '../../src/db/schema.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
  requireRole,
} from '../middleware/auth.ts';
import {
  computeWorkerKarmaFromDb,
  deriveWorkerAchievements,
  listWorkerKarmaEvents,
  syncWorkerKarmaAndRecordEvent,
} from '../services/workerKarma.ts';

const router = Router();
router.use(requireAuthToken, requireAppUser);

/**
 * Worker-scoped KarmaScore & accountability dashboard data.
 * Workers can ONLY inspect their own score — never another worker's.
 */
router.get('/worker/me', requireRole('WORKER'), async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const workerUserId = req.appUser!.id;
    const summary = await computeWorkerKarmaFromDb(db, workerUserId);
    if (!summary) {
      res.status(404).json({
        error: 'WORKER_PROFILE_NOT_FOUND',
        message: 'No worker profile is linked to your account yet.',
      });
      return;
    }

    const [events, feedbackRows] = await Promise.all([
      listWorkerKarmaEvents(db, workerUserId, 100),
      db
        .select({
          id: complaintFeedback.id,
          complaintId: complaintFeedback.complaintId,
          trackingCode: complaints.trackingCode,
          rating: complaintFeedback.rating,
          comment: complaintFeedback.comment,
          createdAt: complaintFeedback.createdAt,
        })
        .from(complaintFeedback)
        .innerJoin(complaints, eq(complaintFeedback.complaintId, complaints.id))
        .where(eq(complaintFeedback.workerUserId, workerUserId))
        .orderBy(desc(complaintFeedback.createdAt))
        .limit(50),
    ]);

    res.json({
      summary,
      achievements: deriveWorkerAchievements(summary),
      events,
      feedback: feedbackRows,
    });
  } catch (err) {
    console.error('Worker CivicTrust lookup error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load CivicTrust Score.' });
  }
});

/**
 * Worker can flag an event for administrator review — NEVER edit their own score.
 */
router.post('/worker/events/:eventId/dispute', requireRole('WORKER'), async (req: AuthenticatedRequest, res) => {
  const eventId = Number(req.params['eventId']);
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  if (!Number.isInteger(eventId) || eventId <= 0 || note.length < 5 || note.length > 500) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Provide a clear dispute reason (5–500 characters).',
    });
    return;
  }

  try {
    const db = getDb();
    const [evt] = await db
      .select()
      .from(workerKarmaEvents)
      .where(
        and(
          eq(workerKarmaEvents.id, eventId),
          eq(workerKarmaEvents.workerUserId, req.appUser!.id)
        )
      )
      .limit(1);

    if (!evt) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'CivicTrust Score event not found for your account.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(workerKarmaEvents)
        .set({
          disputeStatus: 'OPEN',
          disputeNote: note,
          disputedAt: new Date(),
        })
        .where(eq(workerKarmaEvents.id, eventId));

      const admins = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.role, 'ADMINISTRATOR'));
      if (admins.length > 0) {
        await tx.insert(notifications).values(
          admins.map((a) => ({
            userId: a.id,
            title: `CivicTrust Score dispute from ${req.appUser!.fullName}`,
            message: `${evt.eventType}: ${note}`,
            category: 'CIVICTRUST_DISPUTE',
            linkPath: '/admin/civic-trust',
          }))
        );
      }

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'WORKER',
        action: 'WORKER_KARMA_DISPUTED',
        entityType: 'WORKER_KARMA_EVENT',
        entityId: String(eventId),
        detailsJson: { eventType: evt.eventType, note },
      });
    });

    res.json({ ok: true, disputeStatus: 'OPEN' });
  } catch (err) {
    console.error('Worker karma dispute error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to submit dispute.' });
  }
});

/**
 * Admin: compare every worker's real KarmaScore and accountability metrics.
 */
router.get('/admin/workers', requireRole('ADMINISTRATOR'), async (_req, res) => {
  try {
    const db = getDb();
    const workers = await db
      .select({ userId: workerProfiles.userId })
      .from(workerProfiles);

    const summaries = await Promise.all(
      workers.map((w) => computeWorkerKarmaFromDb(db, w.userId))
    );
    const valid = summaries.filter((s): s is NonNullable<typeof s> => s !== null);
    valid.sort((a, b) => {
      if (a.karmaScore === null && b.karmaScore === null) return a.fullName.localeCompare(b.fullName);
      if (a.karmaScore === null) return 1;
      if (b.karmaScore === null) return -1;
      return b.karmaScore - a.karmaScore;
    });

    res.json({ workers: valid });
  } catch (err) {
    console.error('Admin worker CivicTrust list error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load worker CivicTrust Scores.' });
  }
});

/**
 * Admin: inspect detailed KarmaScore history, disputes, and feedback for a specific worker.
 */
router.get('/admin/workers/:workerUserId', requireRole('ADMINISTRATOR'), async (req, res) => {
  const workerUserId = Number(req.params['workerUserId']);
  if (!Number.isInteger(workerUserId) || workerUserId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Valid worker user ID required.' });
    return;
  }

  try {
    const db = getDb();
    const summary = await computeWorkerKarmaFromDb(db, workerUserId);
    if (!summary) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Worker profile not found.' });
      return;
    }

    const [events, feedback] = await Promise.all([
      listWorkerKarmaEvents(db, workerUserId, 150),
      db
        .select({
          id: complaintFeedback.id,
          complaintId: complaintFeedback.complaintId,
          trackingCode: complaints.trackingCode,
          rating: complaintFeedback.rating,
          comment: complaintFeedback.comment,
          createdAt: complaintFeedback.createdAt,
        })
        .from(complaintFeedback)
        .innerJoin(complaints, eq(complaintFeedback.complaintId, complaints.id))
        .where(eq(complaintFeedback.workerUserId, workerUserId))
        .orderBy(desc(complaintFeedback.createdAt))
        .limit(100),
    ]);

    res.json({
      summary,
      achievements: deriveWorkerAchievements(summary),
      events,
      feedback,
    });
  } catch (err) {
    console.error('Admin worker CivicTrust detail error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load worker CivicTrust Score details.' });
  }
});

/**
 * Admin: submit an audited KarmaScore adjustment (reward or penalty correction).
 */
router.post('/admin/workers/:workerUserId/adjust', requireRole('ADMINISTRATOR'), async (req: AuthenticatedRequest, res) => {
  const workerUserId = Number(req.params['workerUserId']);
  const schema = z.object({
    pointsDelta: z.number().finite().min(-30).max(30),
    reason: z.string().trim().min(5).max(400),
    complaintId: z.number().int().positive().optional().nullable(),
    resolveEventId: z.number().int().positive().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(workerUserId) || workerUserId <= 0 || !parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Valid worker ID, points adjustment (-30 to +30), and reason (5+ chars) are required.',
    });
    return;
  }

  try {
    const db = getDb();
    const updated = await db.transaction(async (tx) => {
      const [worker] = await tx
        .select({ userId: workerProfiles.userId })
        .from(workerProfiles)
        .where(eq(workerProfiles.userId, workerUserId))
        .limit(1);
      if (!worker) throw new Error('WORKER_NOT_FOUND');

      if (parsed.data.resolveEventId) {
        await tx
          .update(workerKarmaEvents)
          .set({ disputeStatus: 'RESOLVED' })
          .where(
            and(
              eq(workerKarmaEvents.id, parsed.data.resolveEventId),
              eq(workerKarmaEvents.workerUserId, workerUserId)
            )
          );
      }

      const result = await syncWorkerKarmaAndRecordEvent(tx, {
        workerUserId,
        eventType: parsed.data.pointsDelta >= 0 ? 'ADMIN_REWARD' : 'ADMIN_PENALTY',
        pointsDelta: parsed.data.pointsDelta,
        reason: parsed.data.reason,
        complaintId: parsed.data.complaintId ?? null,
        createdByUserId: req.appUser!.id,
        isAdminAdjustment: true,
      });

      await tx.insert(notifications).values({
        userId: workerUserId,
        title: `CivicTrust Score adjusted (${parsed.data.pointsDelta >= 0 ? '+' : ''}${parsed.data.pointsDelta})`,
        message: parsed.data.reason,
        category: 'CIVICTRUST_ADJUSTED',
        linkPath: '/worker/performance',
      });

      await tx.insert(auditLogs).values({
        actorUserId: req.appUser!.id,
        actorRole: 'ADMINISTRATOR',
        action: 'WORKER_KARMA_ADJUSTED',
        entityType: 'WORKER',
        entityId: String(workerUserId),
        detailsJson: {
          pointsDelta: parsed.data.pointsDelta,
          reason: parsed.data.reason,
          complaintId: parsed.data.complaintId ?? null,
          resolvedDisputeEventId: parsed.data.resolveEventId ?? null,
        },
      });

      return result;
    });

    res.status(201).json({ ok: true, summary: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'WORKER_NOT_FOUND') {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Worker profile not found.' });
      return;
    }
    console.error('Admin worker CivicTrust adjust error:', msg);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to adjust worker CivicTrust Score.' });
  }
});

/**
 * Admin: mark a disputed event as reviewed without altering the score.
 */
router.post('/admin/events/:eventId/resolve-dispute', requireRole('ADMINISTRATOR'), async (req: AuthenticatedRequest, res) => {
  const eventId = Number(req.params['eventId']);
  const status = req.body?.status === 'REVIEWED' ? 'REVIEWED' : 'RESOLVED';
  if (!Number.isInteger(eventId) || eventId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Valid event ID required.' });
    return;
  }

  try {
    const db = getDb();
    const [evt] = await db
      .select()
      .from(workerKarmaEvents)
      .where(eq(workerKarmaEvents.id, eventId))
      .limit(1);
    if (!evt) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'CivicTrust Score event not found.' });
      return;
    }

    await db
      .update(workerKarmaEvents)
      .set({ disputeStatus: status })
      .where(eq(workerKarmaEvents.id, eventId));

    await db.insert(auditLogs).values({
      actorUserId: req.appUser!.id,
      actorRole: 'ADMINISTRATOR',
      action: 'WORKER_KARMA_DISPUTE_UPDATED',
      entityType: 'WORKER_KARMA_EVENT',
      entityId: String(eventId),
      detailsJson: { status },
    });

    res.json({ ok: true, disputeStatus: status });
  } catch (err) {
    console.error('Resolve dispute error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update dispute status.' });
  }
});

export default router;
