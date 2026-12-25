import crypto from 'node:crypto';
import { z } from 'zod';
import type { ComplaintCategory, SupportedLanguage } from '../../src/types/domain.ts';
import { LANGUAGE_DISPLAY_NAMES, normalizeAiLanguage } from './aiTranslation.ts';
import {
  CIVIC_GEMINI_MODEL,
  CivicVisionError,
  computeImageSha256,
  detectImageMimeFromBytes,
  extractJsonObject,
  GEMINI_REQUEST_TIMEOUT_MS,
  getSharedGeminiClient,
  isRetryableUpstreamError,
  mapGeminiError,
  withTimeout,
} from './civicImageAnalyzer.ts';

export const EVIDENCE_GEMINI_MODEL = CIVIC_GEMINI_MODEL;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const EVIDENCE_CACHE_TTL_MS = 20 * 60 * 1000;
const EVIDENCE_CACHE_MAX = 150;

export const EVIDENCE_RELEVANCE_STATUSES = [
  'RELEVANT',
  'PARTIALLY_RELEVANT',
  'POTENTIALLY_UNRELATED',
  'UNCLEAR',
] as const;

export const EVIDENCE_WORK_STATUSES = [
  'VISIBLE_PROGRESS',
  'INCOMPLETE_WORK',
  'NO_VISIBLE_CHANGE',
  'UNABLE_TO_VERIFY',
] as const;

export const EVIDENCE_IMAGE_ISSUES = [
  'BLURRY',
  'DARK',
  'OVEREXPOSED',
  'OBSTRUCTED',
  'INCOMPLETE_FRAMING',
  'LOW_RESOLUTION',
  'POTENTIALLY_UNRELATED',
] as const;

export const EVIDENCE_QUALITIES = ['GOOD', 'FAIR', 'POOR', 'UNUSABLE'] as const;

export const RECOMMENDED_ADMIN_ACTIONS = [
  'APPROVE_CANDIDATE',
  'MANUAL_REVIEW_REQUIRED',
  'REQUEST_MORE_EVIDENCE',
  'REJECT_AND_REWORK',
] as const;

export type EvidenceRelevanceStatus = (typeof EVIDENCE_RELEVANCE_STATUSES)[number];
export type EvidenceWorkStatus = (typeof EVIDENCE_WORK_STATUSES)[number];
export type EvidenceImageIssue = (typeof EVIDENCE_IMAGE_ISSUES)[number];
export type EvidenceQualityLevel = (typeof EVIDENCE_QUALITIES)[number];
export type RecommendedAdminAction = (typeof RECOMMENDED_ADMIN_ACTIONS)[number];

const rawEvidenceSchema = z.object({
  visible_content: z.string().trim().min(5).max(800),
  is_relevant_to_complaint: z.boolean(),
  relevance_status: z.enum(EVIDENCE_RELEVANCE_STATUSES),
  work_evidence_status: z.enum(EVIDENCE_WORK_STATUSES),
  before_after_comparison: z.string().trim().max(800).nullable().optional(),
  image_issues: z.array(z.string().trim()).max(10).default([]),
  evidence_quality: z.enum(EVIDENCE_QUALITIES),
  confidence: z.number().min(0).max(1),
  explanation: z.string().trim().min(5).max(1000),
  recommended_admin_action: z.enum(RECOMMENDED_ADMIN_ACTIONS),
});

const EVIDENCE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    visible_content: {
      type: 'string',
      description: 'Concise factual description of what is actually visible in the uploaded after-work photograph.',
    },
    is_relevant_to_complaint: {
      type: 'boolean',
      description: 'True only if the uploaded photograph appears relevant to the reported civic complaint.',
    },
    relevance_status: {
      type: 'string',
      enum: [...EVIDENCE_RELEVANCE_STATUSES],
      description: 'RELEVANT, PARTIALLY_RELEVANT, POTENTIALLY_UNRELATED, or UNCLEAR.',
    },
    work_evidence_status: {
      type: 'string',
      enum: [...EVIDENCE_WORK_STATUSES],
      description: 'VISIBLE_PROGRESS, INCOMPLETE_WORK, NO_VISIBLE_CHANGE, or UNABLE_TO_VERIFY.',
    },
    before_after_comparison: {
      type: 'string',
      description: 'When a before-image is provided, carefully compare what changed between before and after (same location/angle, debris removed, pothole filled, drain cleared, or mismatch). Write an empty string if no before-image was provided.',
    },
    image_issues: {
      type: 'array',
      items: {
        type: 'string',
        enum: [...EVIDENCE_IMAGE_ISSUES],
      },
      description: 'Technical or framing issues observed in the photo. Empty array if none.',
    },
    evidence_quality: {
      type: 'string',
      enum: [...EVIDENCE_QUALITIES],
      description: 'Overall photographic evidence clarity and usability: GOOD, FAIR, POOR, or UNUSABLE.',
    },
    confidence: {
      type: 'number',
      description: 'Model confidence score between 0.0 and 1.0.',
    },
    explanation: {
      type: 'string',
      description: 'Clear 1-3 sentence explanation justifying the relevance, work evidence, and recommended human admin review action. Never declare the complaint resolved; admin approval is always required.',
    },
    recommended_admin_action: {
      type: 'string',
      enum: [...RECOMMENDED_ADMIN_ACTIONS],
      description: 'Recommendation for the human admin reviewer: APPROVE_CANDIDATE, MANUAL_REVIEW_REQUIRED, REQUEST_MORE_EVIDENCE, or REJECT_AND_REWORK.',
    },
  },
  required: [
    'visible_content',
    'is_relevant_to_complaint',
    'relevance_status',
    'work_evidence_status',
    'image_issues',
    'evidence_quality',
    'confidence',
    'explanation',
    'recommended_admin_action',
  ],
} as const;

export interface EvidenceGeminiInput {
  afterBuffer: Buffer;
  beforeBuffer?: Buffer | null;
  complaintId: number;
  trackingCode: string;
  category: ComplaintCategory | string;
  title: string;
  description: string;
  workerNotes?: string;
  language?: SupportedLanguage | string;
  bypassCache?: boolean;
  /** Optional injected client for deterministic unit tests */
  client?: {
    interactions: {
      create: (params: Record<string, unknown>) => Promise<{ output_text?: string }>;
    };
  } | null;
}

export interface EvidenceGeminiAnalysisResult {
  status: 'COMPLETED' | 'UNCERTAIN';
  domain: 'EVIDENCE_QUALITY';
  modelName: string;
  modelVersion: string;
  complaintId: number;
  trackingCode: string;
  comparedWithBefore: boolean;
  afterSha256: string;
  beforeSha256: string | null;
  visible_content: string;
  is_relevant_to_complaint: boolean;
  relevance_status: EvidenceRelevanceStatus;
  work_evidence_status: EvidenceWorkStatus;
  before_after_comparison: string | null;
  image_issues: EvidenceImageIssue[];
  evidence_quality: EvidenceQualityLevel;
  confidence: number;
  explanation: string;
  recommended_admin_action: RecommendedAdminAction;
  requires_human_review: true;
  can_auto_resolve: false;
  language: SupportedLanguage;
  sourceLanguage: SupportedLanguage;
  timingsMs: {
    inferenceMs: number;
    totalMs: number;
    cacheHit: boolean;
  };
}

interface CacheEntry {
  value: EvidenceGeminiAnalysisResult;
  expiresAt: number;
}

const evidenceGeminiCache = new Map<string, CacheEntry>();

export function clearEvidenceGeminiCacheForTests(): void {
  evidenceGeminiCache.clear();
}

export function buildEvidenceCacheKey(params: {
  complaintId: number;
  afterSha256: string;
  beforeSha256: string | null;
  workerNotes: string;
  language: SupportedLanguage;
}): string {
  const notesHash = crypto
    .createHash('sha256')
    .update(params.workerNotes.trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
  return `${params.complaintId}:${params.afterSha256}:${params.beforeSha256 ?? 'none'}:${notesHash}:${params.language}`;
}

export function buildEvidencePrompt(params: {
  complaintId: number;
  trackingCode: string;
  category: string;
  title: string;
  description: string;
  workerNotes: string;
  hasBeforeImage: boolean;
  language: SupportedLanguage;
}): string {
  const lang = normalizeAiLanguage(params.language);
  const langName = LANGUAGE_DISPLAY_NAMES[lang];
  const langDirective =
    lang === 'en'
      ? 'Write "visible_content", "before_after_comparison", and "explanation" in clear, concise English.'
      : `Write ONLY "visible_content", "before_after_comparison", and "explanation" naturally in ${langName}. Keep all enum fields ("relevance_status", "work_evidence_status", "image_issues", "evidence_quality", "recommended_admin_action") strictly as the exact English enum values specified in the schema.`;

  const comparisonNote = params.hasBeforeImage
    ? 'Image 1 is the original BEFORE photograph reported by the citizen. Image 2 is the AFTER photograph uploaded by the field worker. Carefully compare Image 1 and Image 2: check if they appear to show the same location/scene, describe concrete visible changes or lack of change, and note if the camera angle differs too much to confirm.'
    : 'Only the worker AFTER photograph is provided (no BEFORE photograph is on file). Do not invent comparisons with a missing before-photo; set before_after_comparison to an empty string and evaluate the visible state honestly against the reported issue.';

  return [
    `Inspect this field worker photographic evidence for municipal complaint verification.`,
    `Complaint ID: #${params.complaintId} (${params.trackingCode})`,
    `Reported Category: ${params.category}`,
    `Reported Title: ${params.title}`,
    `Reported Description: ${params.description}`,
    `Worker's Claimed Resolution Notes: ${params.workerNotes.trim() || '(none provided yet)'}`,
    comparisonNote,
    `Assess: (1) what is visible, (2) whether it is relevant to the complaint, (3) whether there is visible evidence of claimed work, (4) whether the image is unclear, incomplete, or potentially unrelated, (5) evidence quality and confidence (0..1), and (6) recommended human admin review action.`,
    `Never claim the complaint is automatically resolved or approved — human administrator verification is always mandatory.`,
    langDirective,
  ].join('\n');
}

function getDefaultGeminiClient() {
  return getSharedGeminiClient();
}

const VALID_ISSUE_SET = new Set<string>(EVIDENCE_IMAGE_ISSUES);

/**
 * Sends actual uploaded evidence bytes (and optional before-image bytes) plus
 * complaint context to Gemini Vision (gemini-helium) for structured verification assistance.
 * Always enforces human administrator review and never fabricates results.
 */
export async function analyzeEvidenceWithGemini(
  input: EvidenceGeminiInput
): Promise<EvidenceGeminiAnalysisResult> {
  const startedAt = Date.now();
  const language = normalizeAiLanguage(input.language);

  if (!input.afterBuffer || input.afterBuffer.length === 0) {
    throw new CivicVisionError(
      400,
      'IMAGE_REQUIRED',
      'Please upload a JPEG, PNG, or WebP evidence photograph first.'
    );
  }
  if (input.afterBuffer.length > MAX_IMAGE_BYTES) {
    throw new CivicVisionError(
      400,
      'FILE_TOO_LARGE',
      'Evidence image must be 8 MB or smaller.'
    );
  }
  const afterMime = detectImageMimeFromBytes(input.afterBuffer);
  if (!afterMime) {
    throw new CivicVisionError(
      400,
      'INVALID_IMAGE_FILE',
      'The uploaded evidence file is not a valid JPEG, PNG, or WebP image.'
    );
  }

  let beforeMime: 'image/jpeg' | 'image/png' | 'image/webp' | null = null;
  let validBeforeBuffer: Buffer | null = null;
  if (input.beforeBuffer && input.beforeBuffer.length > 0 && input.beforeBuffer.length <= MAX_IMAGE_BYTES) {
    const detected = detectImageMimeFromBytes(input.beforeBuffer);
    if (detected) {
      beforeMime = detected;
      validBeforeBuffer = input.beforeBuffer;
    }
  }

  const afterSha256 = computeImageSha256(input.afterBuffer);
  const beforeSha256 = validBeforeBuffer ? computeImageSha256(validBeforeBuffer) : null;
  const workerNotes = (input.workerNotes ?? '').trim().slice(0, 2000);
  const cacheKey = buildEvidenceCacheKey({
    complaintId: input.complaintId,
    afterSha256,
    beforeSha256,
    workerNotes,
    language,
  });

  if (!input.bypassCache && !input.client) {
    const hit = evidenceGeminiCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return {
        ...hit.value,
        timingsMs: {
          inferenceMs: 0,
          totalMs: Date.now() - startedAt,
          cacheHit: true,
        },
      };
    }
  }

  const ai = input.client === undefined ? getDefaultGeminiClient() : input.client;
  if (!ai) {
    throw new CivicVisionError(
      503,
      'MODEL_NOT_AVAILABLE',
      'Gemini Vision evidence analysis is unavailable because GEMINI_API_KEY is not configured on the server.'
    );
  }

  const contentBlocks: Array<Record<string, unknown>> = [];
  if (validBeforeBuffer && beforeMime) {
    contentBlocks.push({
      type: 'text',
      text: 'IMAGE 1 — Original BEFORE photo submitted with the citizen complaint:',
    });
    contentBlocks.push({
      type: 'image',
      mime_type: beforeMime,
      resolution: 'low',
      data: validBeforeBuffer.toString('base64'),
    });
    contentBlocks.push({
      type: 'text',
      text: 'IMAGE 2 — Worker AFTER photo submitted as resolution evidence:',
    });
  } else {
    contentBlocks.push({
      type: 'text',
      text: 'Worker AFTER photo submitted as resolution evidence (no BEFORE photo available):',
    });
  }

  contentBlocks.push({
    type: 'image',
    mime_type: afterMime,
    resolution: 'low',
    data: input.afterBuffer.toString('base64'),
  });
  contentBlocks.push({
    type: 'text',
    text: buildEvidencePrompt({
      complaintId: input.complaintId,
      trackingCode: input.trackingCode,
      category: String(input.category),
      title: input.title,
      description: input.description,
      workerNotes,
      hasBeforeImage: Boolean(validBeforeBuffer && beforeMime),
      language,
    }),
  });

  const inferenceStartedAt = Date.now();
  let rawText = '';
  let lastErr: unknown = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: EVIDENCE_GEMINI_MODEL,
          store: false,
          system_instruction:
            'You are a concise municipal photographic evidence inspector for UrbanPulse AI. Describe ONLY what is visible. Compare before/after when both are supplied. Never approve or resolve automatically; human admin review is mandatory. Flag blurry, dark, obstructed, incomplete, or unrelated images honestly. Keep responses short (1 concise sentence per text field), enums in English, and prose in the requested language.',
          input: contentBlocks,
          generation_config: {
            thinking_level: 'minimal',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: EVIDENCE_JSON_SCHEMA,
          },
        } as never),
        GEMINI_REQUEST_TIMEOUT_MS,
        'Gemini evidence analysis timed out. Please retry with a clearer JPEG, PNG, or WebP photo.'
      );

      rawText = interaction.output_text?.trim() ?? '';
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && isRetryableUpstreamError(err)) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      throw mapGeminiError(err);
    }
  }

  const inferenceMs = Date.now() - inferenceStartedAt;
  if (lastErr) {
    throw mapGeminiError(lastErr);
  }
  if (!rawText) {
    throw new CivicVisionError(
      502,
      'AI_EMPTY_RESPONSE',
      'Gemini returned an empty response for this evidence photograph. Please retry.'
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(extractJsonObject(rawText));
  } catch {
    throw new CivicVisionError(
      502,
      'AI_INVALID_JSON',
      'Gemini returned malformed JSON while analyzing this evidence photo. Please retry.'
    );
  }

  const validated = rawEvidenceSchema.safeParse(parsedJson);
  if (!validated.success) {
    console.error('[gemini-evidence] Schema mismatch:', validated.error.flatten().fieldErrors);
    throw new CivicVisionError(
      502,
      'AI_SCHEMA_VALIDATION_FAILED',
      'Gemini response did not match the required evidence inspection format. Please retry.'
    );
  }

  const data = validated.data;
  const normalizedIssues = Array.from(
    new Set(
      data.image_issues
        .map((i) => i.toUpperCase())
        .filter((i): i is EvidenceImageIssue => VALID_ISSUE_SET.has(i))
    )
  );
  const confidence = Math.round(data.confidence * 1000) / 1000;
  const isUncertain =
    !data.is_relevant_to_complaint ||
    data.relevance_status === 'POTENTIALLY_UNRELATED' ||
    data.relevance_status === 'UNCLEAR' ||
    data.work_evidence_status === 'UNABLE_TO_VERIFY' ||
    data.evidence_quality === 'POOR' ||
    data.evidence_quality === 'UNUSABLE' ||
    confidence < 0.55;

  // Enforce human-in-the-loop safety invariant: never allow APPROVE_CANDIDATE when uncertain/unrelated
  let recommendedAction: RecommendedAdminAction = data.recommended_admin_action;
  if (recommendedAction === 'APPROVE_CANDIDATE' && isUncertain) {
    recommendedAction =
      data.relevance_status === 'POTENTIALLY_UNRELATED'
        ? 'REJECT_AND_REWORK'
        : 'MANUAL_REVIEW_REQUIRED';
  }

  const result: EvidenceGeminiAnalysisResult = {
    status: isUncertain ? 'UNCERTAIN' : 'COMPLETED',
    domain: 'EVIDENCE_QUALITY',
    modelName: `Gemini Vision (${EVIDENCE_GEMINI_MODEL})`,
    modelVersion: EVIDENCE_GEMINI_MODEL,
    complaintId: input.complaintId,
    trackingCode: input.trackingCode,
    comparedWithBefore: Boolean(validBeforeBuffer && beforeMime),
    afterSha256,
    beforeSha256,
    visible_content: data.visible_content,
    is_relevant_to_complaint: data.is_relevant_to_complaint,
    relevance_status: data.relevance_status,
    work_evidence_status: data.work_evidence_status,
    before_after_comparison:
      validBeforeBuffer && data.before_after_comparison?.trim()
        ? data.before_after_comparison.trim()
        : null,
    image_issues: normalizedIssues,
    evidence_quality: data.evidence_quality,
    confidence,
    explanation: data.explanation,
    recommended_admin_action: recommendedAction,
    requires_human_review: true,
    can_auto_resolve: false,
    language,
    sourceLanguage: language,
    timingsMs: {
      inferenceMs,
      totalMs: Date.now() - startedAt,
      cacheHit: false,
    },
  };

  if (!input.client) {
    if (evidenceGeminiCache.size >= EVIDENCE_CACHE_MAX) {
      const oldest = evidenceGeminiCache.keys().next().value;
      if (oldest) evidenceGeminiCache.delete(oldest);
    }
    evidenceGeminiCache.set(cacheKey, {
      value: result,
      expiresAt: Date.now() + EVIDENCE_CACHE_TTL_MS,
    });
  }

  return result;
}
