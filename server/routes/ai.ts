import fs from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { and, desc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../src/db/index.ts';
import {
  aiAnalysisRecords,
  complaintAssignments,
  complaintImages,
  complaints,
} from '../../src/db/schema.ts';
import {
  type AuthenticatedRequest,
  requireAppUser,
  requireAuthToken,
  requireRole,
} from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { getLiveModelAvailability } from '../services/aiRegistry.ts';
import {
  LANGUAGE_DISPLAY_NAMES,
  normalizeAiLanguage,
  SUPPORTED_AI_LANGUAGES,
  translateTextsWithCache,
} from '../services/aiTranslation.ts';
import {
  analyzeCivicIssueImage,
  CivicVisionError,
  computeImageSha256,
  detectImageMimeFromBytes,
} from '../services/civicImageAnalyzer.ts';
import {
  analyzeEvidenceImageWithBridge,
  type EvidenceAnalysisBridgeResult,
  type KnownEvidenceHashEntry,
} from '../services/evidenceAnalyzerClient.ts';
import {
  analyzeEvidenceWithGemini,
  EVIDENCE_GEMINI_MODEL,
} from '../services/evidenceGeminiAnalyzer.ts';
import { generateContextualExplanation } from '../services/geminiExplainer.ts';
import { imageUpload, resolveUploadPath } from '../services/upload.ts';
import {
  classifyWasteImageWithBridge,
  type WasteClassificationBridgeResult,
} from '../services/wasteClassifierClient.ts';
import { WASTE_MODEL_CLASSES } from '../../src/types/domain.ts';

const router = Router();

const aiInferenceLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  keyPrefix: 'ai_inference',
  message: 'Too many AI analysis requests. Please wait a minute before trying again.',
});

const aiTranslateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: 'ai_translate',
  message: 'Too many translation requests. Please wait a minute before trying again.',
});

const storageKeySchema = z.object({
  storageKey: z.string().trim().min(5).max(120),
});

interface SimpleCacheEntry<T> {
  value: T;
  expiresAt: number;
}

const wasteResultCache = new Map<string, SimpleCacheEntry<WasteClassificationBridgeResult>>();
const evidenceResultCache = new Map<string, SimpleCacheEntry<EvidenceAnalysisBridgeResult>>();

function getSimpleCache<T>(map: Map<string, SimpleCacheEntry<T>>, key: string): T | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, hit);
  return hit.value;
}

function setSimpleCache<T>(
  map: Map<string, SimpleCacheEntry<T>>,
  key: string,
  value: T,
  ttlMs: number,
  maxEntries = 200
): void {
  if (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function handleOptionalImageUpload(req: Request, res: Response, next: NextFunction) {
  const contentType = String(req.headers['content-type'] ?? '');
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    next();
    return;
  }
  imageUpload.single('file')(req, res, (err: unknown) => {
    if (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      if (code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({
          error: 'FILE_TOO_LARGE',
          message: 'Image must be 8 MB or smaller. Please choose a smaller JPEG, PNG, or WebP photo.',
        });
        return;
      }
      res.status(400).json({
        error: 'INVALID_UPLOAD',
        message: err instanceof Error ? err.message : 'Invalid image upload.',
      });
      return;
    }
    next();
  });
}

function readUploadedOrStoredImage(req: AuthenticatedRequest): {
  buffer: Buffer | null;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | null;
  filename?: string;
  errorStatus?: number;
  errorCode?: string;
  errorMessage?: string;
} {
  if (req.file?.buffer) {
    const mimeType = detectImageMimeFromBytes(req.file.buffer);
    if (!mimeType) {
      return {
        buffer: null,
        mimeType: null,
        errorStatus: 400,
        errorCode: 'INVALID_IMAGE_FILE',
        errorMessage: 'Please upload a valid JPEG, PNG, or WebP photograph.',
      };
    }
    return { buffer: req.file.buffer, mimeType, filename: req.file.originalname };
  }

  const parsed = storageKeySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return { buffer: null, mimeType: null };
  }

  const filePath = resolveUploadPath(parsed.data.storageKey);
  if (!filePath) {
    return {
      buffer: null,
      mimeType: null,
      errorStatus: 404,
      errorCode: 'IMAGE_NOT_FOUND',
      errorMessage: 'The uploaded image could not be found. Please re-upload your photo and try again.',
    };
  }

  const buffer = fs.readFileSync(filePath);
  const mimeType = detectImageMimeFromBytes(buffer);
  if (!mimeType) {
    return {
      buffer: null,
      mimeType: null,
      errorStatus: 400,
      errorCode: 'INVALID_IMAGE_FILE',
      errorMessage: 'The stored file is not a valid JPEG, PNG, or WebP image.',
    };
  }

  return { buffer, mimeType, filename: parsed.data.storageKey };
}

async function persistAiLog(entry: typeof aiAnalysisRecords.$inferInsert): Promise<number | null> {
  try {
    const db = getDb();
    const [inserted] = await db
      .insert(aiAnalysisRecords)
      .values(entry)
      .returning({ id: aiAnalysisRecords.id });
    return inserted?.id ?? null;
  } catch (err) {
    console.warn('AI analysis audit log skipped:', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Exposes honest, live-probed availability for each separate AI service domain.
 */
router.get('/status', async (req, res) => {
  const forceRefresh = req.query['refresh'] === '1';
  const models = await getLiveModelAvailability({ forceRefresh });
  res.json({ models });
});

/**
 * Automatic civic issue image analysis powered by server-side Gemini Vision (gemini-helium).
 * Accepts either a multipart image (`file`) OR JSON `{ storageKey }` referencing an uploaded photo.
 */
router.post(
  '/civic-detect',
  requireAuthToken,
  requireAppUser,
  aiInferenceLimiter,
  handleOptionalImageUpload,
  async (req: AuthenticatedRequest, res: Response) => {
    const routeStartedAt = Date.now();
    const readStartedAt = Date.now();
    const img = readUploadedOrStoredImage(req);
    const readMs = Date.now() - readStartedAt;
    if (img.errorStatus) {
      res.status(img.errorStatus).json({ error: img.errorCode, message: img.errorMessage });
      return;
    }
    if (!img.buffer || !img.mimeType) {
      res.status(400).json({
        error: 'IMAGE_REQUIRED',
        message: 'Please upload a civic issue photo before running AI analysis.',
      });
      return;
    }

    const language = normalizeAiLanguage(
      typeof req.body?.language === 'string' ? req.body.language : 'en'
    );

    try {
      const result = await analyzeCivicIssueImage({
        buffer: img.buffer,
        mimeType: img.mimeType,
        language,
        bypassCache: req.body?.bypassCache === true || req.body?.bypassCache === 'true',
      });
      void persistAiLog({
        complaintId: null,
        modelDomain: 'CIVIC_ISSUE_DETECTION',
        modelName: result.modelName,
        status: result.status,
        predictedLabel: result.predicted_category,
        severityEstimate: result.severity,
        confidenceScore:
          typeof result.confidence === 'number' ? result.confidence.toFixed(4) : null,
        uncertaintyFlag: Boolean(result.uncertain || result.status === 'UNCERTAIN'),
        explanationText: result.explanation,
        rawOutputJson: {
          source: 'STANDALONE_CIVIC_DETECT',
          suggestedPriority: result.suggested_priority,
          recommendedDepartment: result.recommended_department,
          isCivicIssue: result.is_civic_issue,
          sourceLanguage: result.sourceLanguage,
          cacheHit: Boolean(result.timingsMs?.cacheHit),
        },
      });
      res.json({
        ...result,
        timingsMs: {
          readMs,
          inferenceMs: result.timingsMs?.inferenceMs ?? 0,
          totalMs: Date.now() - routeStartedAt,
          cacheHit: Boolean(result.timingsMs?.cacheHit),
        },
      });
    } catch (err) {
      if (err instanceof CivicVisionError) {
        await persistAiLog({
          complaintId: null,
          modelDomain: 'CIVIC_ISSUE_DETECTION',
          modelName: 'Gemini Vision (gemini-helium)',
          status: err.code === 'MODEL_NOT_AVAILABLE' ? 'MODEL_NOT_AVAILABLE' : 'FAILED',
          predictedLabel: null,
          confidenceScore: null,
          uncertaintyFlag: true,
          explanationText: err.message,
          rawOutputJson: { source: 'STANDALONE_CIVIC_DETECT', error: err.code },
        });
        res.status(err.httpStatus).json({
          status: err.code === 'MODEL_NOT_AVAILABLE' ? 'MODEL_NOT_AVAILABLE' : 'FAILED',
          error: err.code,
          domain: 'CIVIC_ISSUE_DETECTION',
          predicted_category: null,
          confidence: null,
          manualFallbackAllowed: true,
          explanation: err.message,
          message: err.message,
        });
        return;
      }
      console.error('Civic vision analysis error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        status: 'FAILED',
        error: 'AI_ANALYSIS_FAILED',
        domain: 'CIVIC_ISSUE_DETECTION',
        predicted_category: null,
        confidence: null,
        manualFallbackAllowed: true,
        explanation: 'Could not analyze this image right now. Please retry or select the category manually.',
        message: 'Could not analyze this image right now. Please retry or select the category manually.',
      });
    }
  }
);

/**
 * Waste Material Classification via connected MobileNetV3-Small microservice (8 classes).
 * Strictly excludes manual OTHER from AI classification and automatic facility matching.
 * Supports:
 * - multipart `file` upload or JSON `{ storageKey }` for real classification
 * - empty body (status/readiness check) returning honest availability without fabricating predictions
 */
router.post(
  '/waste-classify',
  requireAuthToken,
  requireAppUser,
  aiInferenceLimiter,
  handleOptionalImageUpload,
  async (req: AuthenticatedRequest, res: Response) => {
    const rawManualOther = req.body?.isManualOther;
    const isManualOther =
      rawManualOther === true || String(rawManualOther ?? '').toLowerCase() === 'true';

    if (isManualOther) {
      res.status(400).json({
        error: 'MANUAL_OTHER_EXCLUDED',
        message:
          'OTHER is a manual user-entered category and cannot be processed as an AI model class or auto-matched to a facility.',
        allowedModelClasses: WASTE_MODEL_CLASSES,
      });
      return;
    }

    const routeStartedAt = Date.now();
    const readStartedAt = Date.now();
    const img = readUploadedOrStoredImage(req);
    const readMs = Date.now() - readStartedAt;
    if (img.errorStatus) {
      res.status(img.errorStatus).json({ error: img.errorCode, message: img.errorMessage });
      return;
    }

    // Check-only call (no image supplied)
    if (!img.buffer || !img.mimeType) {
      const models = await getLiveModelAvailability();
      const waste = models.find((m) => m.domain === 'WASTE_CLASSIFICATION');
      if (!waste || waste.status !== 'AVAILABLE') {
        res.status(503).json({
          status: 'MODEL_NOT_AVAILABLE',
          domain: 'WASTE_CLASSIFICATION',
          modelName: waste?.modelName ?? 'MobileNetV3-Small',
          targetClasses: WASTE_MODEL_CLASSES,
          predictedClass: null,
          confidenceScore: null,
          uncertaintyFlag: true,
          sourceLanguage: 'en',
          explanation:
            waste?.reason ??
            'Trained MobileNetV3-Small checkpoint is not connected. Select one of the 8 material classes manually, or choose OTHER with a custom description.',
          manualFallbackAllowed: true,
          timingsMs: { readMs, inferenceMs: 0, totalMs: Date.now() - routeStartedAt, cacheHit: false },
        });
        return;
      }

      res.status(400).json({
        status: 'IMAGE_REQUIRED',
        error: 'IMAGE_REQUIRED',
        domain: 'WASTE_CLASSIFICATION',
        modelName: waste.modelName,
        targetClasses: WASTE_MODEL_CLASSES,
        predictedClass: null,
        confidenceScore: null,
        uncertaintyFlag: true,
        sourceLanguage: 'en',
        message: 'MobileNetV3-Small service is ready. Upload a waste photograph to classify it.',
        explanation: 'MobileNetV3-Small service is ready. Upload a waste photograph to classify it.',
        manualFallbackAllowed: true,
        timingsMs: { readMs, inferenceMs: 0, totalMs: Date.now() - routeStartedAt, cacheHit: false },
      });
      return;
    }

    const imageHash = computeImageSha256(img.buffer);
    const cachedWaste = getSimpleCache(wasteResultCache, imageHash);
    let result: WasteClassificationBridgeResult;
    let cacheHit = false;
    let inferenceMs = 0;

    if (cachedWaste) {
      result = cachedWaste;
      cacheHit = true;
    } else {
      const infStart = Date.now();
      result = await classifyWasteImageWithBridge({
        buffer: img.buffer,
        mimeType: img.mimeType,
        filename: img.filename,
        isManualOther: false,
      });
      inferenceMs = Date.now() - infStart;
      if (result.status === 'COMPLETED' || result.status === 'UNCERTAIN') {
        setSimpleCache(wasteResultCache, imageHash, result, 10 * 60 * 1000);
      }
    }

    await persistAiLog({
      complaintId: null,
      modelDomain: 'WASTE_CLASSIFICATION',
      modelName: result.modelName,
      modelVersion: result.modelVersion,
      status: result.status,
      predictedLabel: result.predictedClass,
      confidenceScore:
        typeof result.confidenceScore === 'number' ? result.confidenceScore.toFixed(4) : null,
      uncertaintyFlag: result.uncertaintyFlag,
      explanationText: result.explanation,
      rawOutputJson: {
        source: 'STANDALONE_WASTE_CLASSIFY',
        topPredictions: result.topPredictions,
        probabilities: result.probabilities,
        cacheHit,
      },
    });

    const httpStatus =
      result.status === 'MODEL_NOT_AVAILABLE'
        ? 503
        : result.status === 'FAILED'
        ? result.error === 'MANUAL_OTHER_EXCLUDED' || result.error === 'INVALID_IMAGE_FILE'
          ? 400
          : 502
        : 200;

    res.status(httpStatus).json({
      ...result,
      sourceLanguage: 'en',
      domain: 'WASTE_CLASSIFICATION',
      targetClasses: WASTE_MODEL_CLASSES,
      timingsMs: {
        readMs,
        inferenceMs,
        totalMs: Date.now() - routeStartedAt,
        cacheHit,
      },
    });
  }
);

/**
 * OpenCV Evidence Quality Check endpoint (Worker & Admin).
 * Checks blur, brightness/exposure, resolution, integrity, and duplicate hashes via
 * EVIDENCE_CHECKER_SERVICE_URL/analyze. Always enforces human review.
 */
router.post(
  '/evidence-check',
  requireAuthToken,
  requireAppUser,
  requireRole('WORKER', 'ADMINISTRATOR'),
  aiInferenceLimiter,
  handleOptionalImageUpload,
  async (req: AuthenticatedRequest, res: Response) => {
    const routeStartedAt = Date.now();
    const readStartedAt = Date.now();
    const img = readUploadedOrStoredImage(req);
    const readMs = Date.now() - readStartedAt;
    if (img.errorStatus) {
      res.status(img.errorStatus).json({ error: img.errorCode, message: img.errorMessage });
      return;
    }
    if (!img.buffer || !img.mimeType) {
      res.status(400).json({
        error: 'IMAGE_REQUIRED',
        message: 'Upload an evidence photograph or provide a storageKey to run OpenCV quality verification.',
      });
      return;
    }

    const complaintIdRaw = Number(req.body?.complaintId);
    const hasComplaintId = Number.isInteger(complaintIdRaw) && complaintIdRaw > 0;
    let beforeBuffer: Buffer | null = null;
    let beforeFilename: string | undefined;
    let beforeSha256: string | null = null;
    const knownHashes: KnownEvidenceHashEntry[] = [];

    try {
      const db = getDb();
      if (hasComplaintId) {
        if (req.appUser!.role === 'WORKER') {
          const [assignment] = await db
            .select({ id: complaintAssignments.id })
            .from(complaintAssignments)
            .where(
              and(
                eq(complaintAssignments.complaintId, complaintIdRaw),
                eq(complaintAssignments.workerUserId, req.appUser!.id),
                eq(complaintAssignments.isActive, true)
              )
            )
            .limit(1);
          if (!assignment) {
            res.status(403).json({
              error: 'FORBIDDEN',
              message: 'You can only inspect evidence for tasks assigned to your account.',
            });
            return;
          }
        }

        const [beforeRow] = await db
          .select()
          .from(complaintImages)
          .where(
            and(
              eq(complaintImages.complaintId, complaintIdRaw),
              eq(complaintImages.imageRole, 'BEFORE')
            )
          )
          .limit(1);

        if (beforeRow) {
          beforeSha256 = beforeRow.sha256Hash ?? null;
          const bPath = resolveUploadPath(beforeRow.storageKey);
          if (bPath) {
            beforeBuffer = fs.readFileSync(bPath);
            beforeFilename = beforeRow.originalFilename;
          }
        }
      }

      const recentImages = await db
        .select({
          storageKey: complaintImages.storageKey,
          sha256Hash: complaintImages.sha256Hash,
          metadataJson: complaintImages.metadataJson,
        })
        .from(complaintImages)
        .where(
          hasComplaintId
            ? ne(complaintImages.complaintId, complaintIdRaw)
            : undefined
        )
        .orderBy(desc(complaintImages.createdAt))
        .limit(100);

      for (const row of recentImages) {
        const dhash =
          row.metadataJson && typeof row.metadataJson['perceptualHash'] === 'string'
            ? row.metadataJson['perceptualHash']
            : null;
        if (row.sha256Hash || dhash) {
          knownHashes.push({ label: row.storageKey, sha256: row.sha256Hash, dhash });
        }
      }
    } catch (err) {
      console.warn('Could not load comparison hashes for evidence check:', err instanceof Error ? err.message : err);
    }

    const imageHash = computeImageSha256(img.buffer);
    const cacheKey = `${imageHash}:${hasComplaintId ? complaintIdRaw : 'standalone'}:${beforeSha256 ?? ''}`;
    const cachedEvidence = getSimpleCache(evidenceResultCache, cacheKey);
    let result: EvidenceAnalysisBridgeResult;
    let cacheHit = false;
    let inferenceMs = 0;

    if (cachedEvidence) {
      result = cachedEvidence;
      cacheHit = true;
    } else {
      const infStart = Date.now();
      result = await analyzeEvidenceImageWithBridge({
        afterBuffer: img.buffer,
        afterFilename: img.filename,
        beforeBuffer,
        beforeFilename,
        beforeSha256,
        knownHashes,
      });
      inferenceMs = Date.now() - infStart;
      if (result.status === 'PASSED' || result.status === 'FLAGGED') {
        setSimpleCache(evidenceResultCache, cacheKey, result, 5 * 60 * 1000);
      }
    }

    await persistAiLog({
      complaintId: hasComplaintId ? complaintIdRaw : null,
      modelDomain: 'EVIDENCE_QUALITY',
      modelName: result.modelName,
      modelVersion: result.modelVersion,
      status:
        result.status === 'PASSED'
          ? 'COMPLETED'
          : result.status === 'FLAGGED'
          ? 'UNCERTAIN'
          : result.status === 'MODEL_NOT_AVAILABLE'
          ? 'MODEL_NOT_AVAILABLE'
          : 'FAILED',
      predictedLabel: result.status,
      confidenceScore: null,
      uncertaintyFlag: result.status !== 'PASSED',
      explanationText: result.reasons.join(' '),
      rawOutputJson: {
        source: 'EVIDENCE_CHECK_ENDPOINT',
        blurScore: result.blurScore,
        brightnessScore: result.brightnessScore,
        resolution: result.resolution,
        perceptualHash: result.perceptualHash,
        duplicateWarning: result.duplicateWarning,
        flags: result.flags,
        requiresHumanReview: true,
        canAutoResolve: false,
        cacheHit,
      },
    });

    const httpStatus =
      result.status === 'MODEL_NOT_AVAILABLE' ? 503 : result.status === 'FAILED' ? 502 : 200;

    res.status(httpStatus).json({
      ...result,
      sourceLanguage: 'en',
      domain: 'EVIDENCE_QUALITY',
      timingsMs: {
        readMs,
        inferenceMs,
        totalMs: Date.now() - routeStartedAt,
        cacheHit,
      },
    });
  }
);

/**
 * Genuine Gemini Vision Photographic Evidence Analysis endpoint (Worker & Admin).
 * Sends actual after-image (plus before-image when available) and complaint context
 * to server-side Gemini Vision (`gemini-helium`). Persists structured results in PostgreSQL
 * `ai_analysis_records`. Never auto-resolves complaints — admin approval remains mandatory.
 */
router.post(
  '/evidence-analyze',
  requireAuthToken,
  requireAppUser,
  requireRole('WORKER', 'ADMINISTRATOR'),
  aiInferenceLimiter,
  handleOptionalImageUpload,
  async (req: AuthenticatedRequest, res: Response) => {
    const routeStartedAt = Date.now();
    const readStartedAt = Date.now();
    const img = readUploadedOrStoredImage(req);
    const readMs = Date.now() - readStartedAt;

    if (img.errorStatus) {
      res.status(img.errorStatus).json({
        status: 'FAILED',
        error: img.errorCode,
        message: img.errorMessage,
        requires_human_review: true,
        can_auto_resolve: false,
      });
      return;
    }

    if (!img.buffer || !img.mimeType) {
      res.status(400).json({
        status: 'FAILED',
        error: 'IMAGE_REQUIRED',
        message: 'Please upload a valid JPEG, PNG, or WebP evidence photograph before running Gemini AI analysis.',
        requires_human_review: true,
        can_auto_resolve: false,
      });
      return;
    }

    const complaintIdRaw = Number(req.body?.complaintId);
    if (!Number.isInteger(complaintIdRaw) || complaintIdRaw <= 0) {
      res.status(400).json({
        status: 'FAILED',
        error: 'INVALID_ID',
        message: 'A valid complaint ID is required for photographic evidence analysis.',
        requires_human_review: true,
        can_auto_resolve: false,
      });
      return;
    }

    const workerNotes =
      typeof req.body?.workerNotes === 'string' ? req.body.workerNotes.trim().slice(0, 2000) : '';
    const language = normalizeAiLanguage(
      typeof req.body?.language === 'string' ? req.body.language : 'en'
    );
    const bypassCache = req.body?.bypassCache === true || req.body?.bypassCache === 'true';
    const rawStorageKey =
      typeof req.body?.storageKey === 'string' && req.body.storageKey.trim().length > 0
        ? req.body.storageKey.trim().slice(0, 120)
        : null;

    let complaint: {
      id: number;
      trackingCode: string;
      category: string;
      title: string;
      description: string;
    } | null = null;
    let beforeBuffer: Buffer | null = null;
    let linkedImageId: number | null = null;

    try {
      const db = getDb();

      if (req.appUser!.role === 'WORKER') {
        const [assignment] = await db
          .select({ id: complaintAssignments.id })
          .from(complaintAssignments)
          .where(
            and(
              eq(complaintAssignments.complaintId, complaintIdRaw),
              eq(complaintAssignments.workerUserId, req.appUser!.id),
              eq(complaintAssignments.isActive, true)
            )
          )
          .limit(1);
        if (!assignment) {
          res.status(403).json({
            status: 'FAILED',
            error: 'FORBIDDEN',
            message: 'You can only analyze evidence for tasks assigned to your account.',
            requires_human_review: true,
            can_auto_resolve: false,
          });
          return;
        }
      }

      const [found] = await db
        .select({
          id: complaints.id,
          trackingCode: complaints.trackingCode,
          category: complaints.category,
          title: complaints.title,
          description: complaints.description,
        })
        .from(complaints)
        .where(eq(complaints.id, complaintIdRaw))
        .limit(1);

      if (!found) {
        res.status(404).json({
          status: 'FAILED',
          error: 'NOT_FOUND',
          message: 'The linked complaint record could not be found.',
          requires_human_review: true,
          can_auto_resolve: false,
        });
        return;
      }
      complaint = found;

      const [beforeRow] = await db
        .select({ storageKey: complaintImages.storageKey })
        .from(complaintImages)
        .where(
          and(
            eq(complaintImages.complaintId, complaintIdRaw),
            eq(complaintImages.imageRole, 'BEFORE')
          )
        )
        .orderBy(desc(complaintImages.createdAt))
        .limit(1);

      if (beforeRow?.storageKey) {
        const beforePath = resolveUploadPath(beforeRow.storageKey);
        if (beforePath) {
          try {
            beforeBuffer = fs.readFileSync(beforePath);
          } catch (readErr) {
            console.warn(
              'Could not read BEFORE evidence photo for comparison:',
              readErr instanceof Error ? readErr.message : readErr
            );
          }
        }
      }

      if (rawStorageKey) {
        const [matchedImg] = await db
          .select({ id: complaintImages.id })
          .from(complaintImages)
          .where(
            and(
              eq(complaintImages.complaintId, complaintIdRaw),
              eq(complaintImages.storageKey, rawStorageKey)
            )
          )
          .limit(1);
        linkedImageId = matchedImg?.id ?? null;
      }
    } catch (dbErr) {
      console.error('Database error loading evidence context:', dbErr instanceof Error ? dbErr.message : dbErr);
      res.status(500).json({
        status: 'FAILED',
        error: 'DATABASE_ERROR',
        message: 'Could not load complaint context from PostgreSQL for evidence analysis.',
        requires_human_review: true,
        can_auto_resolve: false,
      });
      return;
    }

    try {
      const result = await analyzeEvidenceWithGemini({
        afterBuffer: img.buffer,
        beforeBuffer,
        complaintId: complaint.id,
        trackingCode: complaint.trackingCode,
        category: complaint.category,
        title: complaint.title,
        description: complaint.description,
        workerNotes,
        language,
        bypassCache,
      });

      const analysisRecordId = await persistAiLog({
        complaintId: complaint.id,
        imageId: linkedImageId,
        modelDomain: 'EVIDENCE_QUALITY',
        modelName: result.modelName,
        modelVersion: result.modelVersion,
        status: result.status,
        predictedLabel: result.recommended_admin_action,
        confidenceScore: result.confidence.toFixed(4),
        uncertaintyFlag: result.status !== 'COMPLETED',
        explanationText: result.explanation,
        rawOutputJson: {
          source: 'WORKER_EVIDENCE_ANALYZE',
          visible_content: result.visible_content,
          is_relevant_to_complaint: result.is_relevant_to_complaint,
          relevance_status: result.relevance_status,
          work_evidence_status: result.work_evidence_status,
          before_after_comparison: result.before_after_comparison,
          image_issues: result.image_issues,
          evidence_quality: result.evidence_quality,
          recommended_admin_action: result.recommended_admin_action,
          comparedWithBefore: result.comparedWithBefore,
          afterSha256: result.afterSha256,
          beforeSha256: result.beforeSha256,
          workerNotes: workerNotes.slice(0, 500),
          sourceLanguage: result.sourceLanguage,
          requiresHumanReview: true,
          canAutoResolve: false,
          cacheHit: Boolean(result.timingsMs?.cacheHit),
        },
      });

      res.json({
        ...result,
        analysisRecordId,
        timingsMs: {
          readMs,
          inferenceMs: result.timingsMs.inferenceMs,
          totalMs: Date.now() - routeStartedAt,
          cacheHit: result.timingsMs.cacheHit,
        },
      });
    } catch (err) {
      if (err instanceof CivicVisionError) {
        await persistAiLog({
          complaintId: complaint.id,
          imageId: linkedImageId,
          modelDomain: 'EVIDENCE_QUALITY',
          modelName: `Gemini Vision (${EVIDENCE_GEMINI_MODEL})`,
          modelVersion: EVIDENCE_GEMINI_MODEL,
          status: err.code === 'MODEL_NOT_AVAILABLE' ? 'MODEL_NOT_AVAILABLE' : 'FAILED',
          predictedLabel: null,
          confidenceScore: null,
          uncertaintyFlag: true,
          explanationText: err.message,
          rawOutputJson: {
            source: 'WORKER_EVIDENCE_ANALYZE',
            error: err.code,
            requiresHumanReview: true,
            canAutoResolve: false,
          },
        });
        res.status(err.httpStatus).json({
          status: err.code === 'MODEL_NOT_AVAILABLE' ? 'MODEL_NOT_AVAILABLE' : 'FAILED',
          error: err.code,
          domain: 'EVIDENCE_QUALITY',
          message: err.message,
          explanation: err.message,
          requires_human_review: true,
          can_auto_resolve: false,
        });
        return;
      }

      console.error('Gemini evidence analysis error:', err instanceof Error ? err.message : err);
      res.status(502).json({
        status: 'FAILED',
        error: 'AI_ANALYSIS_FAILED',
        domain: 'EVIDENCE_QUALITY',
        message: 'Could not analyze this evidence photograph right now. Please retry.',
        explanation: 'Could not analyze this evidence photograph right now. Please retry.',
        requires_human_review: true,
        can_auto_resolve: false,
      });
    }
  }
);

const explainSchema = z.object({
  topic: z.enum(['PRIORITY', 'WASTE_PATHWAY', 'DRAINAGE_RELAY']),
  context: z.string().trim().min(5).max(1200),
  language: z.enum(['en', 'kn', 'hi', 'te', 'ta', 'ml']).optional(),
});

/**
 * Contextual language-model explanation ONLY (never replaces trained CV models).
 */
router.post('/explain', requireAuthToken, requireAppUser, aiInferenceLimiter, async (req, res) => {
  const parsed = explainSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide a topic and context text.' });
    return;
  }

  try {
    const targetLang = normalizeAiLanguage(parsed.data.language ?? 'en');
    const langName = LANGUAGE_DISPLAY_NAMES[targetLang] ?? 'English';
    const prompt = `Topic: ${parsed.data.topic}\nContext: ${parsed.data.context}\nRespond strictly in ${langName}. Provide a concise, factual explanation and practical next step.`;
    const result = await generateContextualExplanation(prompt, targetLang);
    if (!result.available) {
      res.status(503).json({
        error: 'GEMINI_NOT_CONFIGURED',
        message: 'Contextual text assistant is unavailable because neither GEMINI_API_KEY nor GeminiAPIKey is configured.',
        disclaimer: result.disclaimer,
      });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('Gemini explanation error:', err instanceof Error ? err.message : err);
    res.status(502).json({
      error: 'AI_EXPLANATION_FAILED',
      message: 'Could not generate contextual explanation right now.',
    });
  }
});

const translateSchema = z.object({
  texts: z.array(z.string().max(1500)).min(1).max(20),
  targetLanguage: z.enum(SUPPORTED_AI_LANGUAGES as unknown as [string, ...string[]]),
  sourceLanguage: z.string().trim().max(16).optional(),
});

/**
 * Cached server-side translation endpoint for AI-generated free text ONLY.
 * Never overwrites citizen-entered original text. Reports `failed: true` honestly if unavailable.
 */
router.post('/translate', requireAuthToken, requireAppUser, aiTranslateLimiter, async (req, res) => {
  const parsed = translateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Provide an array of 1-20 text strings and a valid targetLanguage.',
    });
    return;
  }

  const targetLanguage = normalizeAiLanguage(parsed.data.targetLanguage);
  const result = await translateTextsWithCache({
    texts: parsed.data.texts,
    targetLanguage,
    sourceLanguage: parsed.data.sourceLanguage ?? null,
  });

  if (result.failed) {
    res.status(result.errorCode === 'MODEL_NOT_AVAILABLE' ? 503 : result.errorCode === 'AI_QUOTA_EXCEEDED' ? 429 : 502).json(result);
    return;
  }

  res.json(result);
});

export default router;
