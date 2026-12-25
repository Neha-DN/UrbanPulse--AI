import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../../src/db/index.ts';
import { complaintAssignments, complaintImages, complaints } from '../../src/db/schema.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
} from '../middleware/auth.ts';
import {
  imageUpload,
  resolveUploadPath,
  saveUploadedImageBuffer,
} from '../services/upload.ts';

const router = Router();

/**
 * Serves locally uploaded evidence images strictly to authorized users
 * using path-traversal confinement and complaint ownership enforcement.
 */
router.get('/:storageKey', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const storageKey = String(req.params['storageKey'] ?? '');
  const filePath = resolveUploadPath(storageKey);
  if (!filePath) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Evidence image not found.' });
    return;
  }

  try {
    if (req.appUser!.role !== 'ADMINISTRATOR') {
      const db = getDb();
      const [img] = await db
        .select({
          complaintId: complaintImages.complaintId,
          uploadedByUserId: complaintImages.uploadedByUserId,
          reporterUserId: complaints.reporterUserId,
        })
        .from(complaintImages)
        .innerJoin(complaints, eq(complaintImages.complaintId, complaints.id))
        .where(eq(complaintImages.storageKey, storageKey))
        .limit(1);

      if (img) {
        const userId = req.appUser!.id;
        const isOwner = img.reporterUserId === userId || img.uploadedByUserId === userId;
        if (!isOwner) {
          if (req.appUser!.role === 'WORKER') {
            const [assignment] = await db
              .select({ id: complaintAssignments.id })
              .from(complaintAssignments)
              .where(
                and(
                  eq(complaintAssignments.complaintId, img.complaintId),
                  eq(complaintAssignments.workerUserId, userId),
                  eq(complaintAssignments.isActive, true)
                )
              )
              .limit(1);
            if (!assignment) {
              res.status(403).json({ error: 'FORBIDDEN', message: 'Access to this evidence image is restricted.' });
              return;
            }
          } else {
            res.status(403).json({ error: 'FORBIDDEN', message: 'Access to this evidence image is restricted.' });
            return;
          }
        }
      }
    }
  } catch (err) {
    console.error('Upload ownership check error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to verify image access.' });
    return;
  }

  res.sendFile(filePath);
});

/**
 * Standalone multipart upload helper returning safe metadata for attaching to reports/deliveries.
 */
router.post(
  '/',
  requireAuthToken,
  requireAppUser,
  imageUpload.single('file'),
  (req: AuthenticatedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'FILE_REQUIRED', message: 'Please attach a JPEG, PNG, or WebP image.' });
      return;
    }

    try {
      const saved = saveUploadedImageBuffer(req.file);
      res.status(201).json({
        file: saved,
        url: `/api/uploads/${saved.storageKey}`,
      });
    } catch (err) {
      res.status(400).json({
        error: 'UPLOAD_FAILED',
        message: err instanceof Error ? err.message : 'Unable to save image.',
      });
    }
  }
);

export default router;
