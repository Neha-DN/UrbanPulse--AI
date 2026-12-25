import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { getDb } from '../../src/db/index.ts';
import { notifications } from '../../src/db/schema.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
} from '../middleware/auth.ts';

const router = Router();
router.use(requireAuthToken, requireAppUser);

router.get('/', async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, req.appUser!.id))
      .orderBy(desc(notifications.createdAt))
      .limit(100);
    res.json({ notifications: rows });
  } catch (err) {
    console.error('Notifications error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to load notifications.' });
  }
});

router.patch('/:id/read', async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Invalid notification ID.' });
    return;
  }
  try {
    const db = getDb();
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.id, id), eq(notifications.userId, req.appUser!.id)));
    res.json({ ok: true });
  } catch (err) {
    console.error('Mark read error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update notification.' });
  }
});

router.post('/mark-all-read', async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.userId, req.appUser!.id));
    res.json({ ok: true });
  } catch (err) {
    console.error('Mark all read error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to update notifications.' });
  }
});

export default router;
