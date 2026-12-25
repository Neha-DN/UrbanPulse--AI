import { z } from 'zod';
import type { AiServiceHealthState } from '../../src/types/domain.ts';
import { detectImageMimeFromBytes } from './civicImageAnalyzer.ts';
import {
  fetchWithTimeout,
  mimeToExtension,
  normalizeServiceBaseUrl,
} from './httpBridgeUtils.ts';

const DEFAULT_HEALTH_TIMEOUT_MS = 2500;
const DEFAULT_ANALYZE_TIMEOUT_MS = 12000;

const healthResponseSchema = z.object({
  status: z.string(),
  opencv_loaded: z.boolean().optional(),
  model_name: z.string().optional(),
  model_version: z.string().nullable().optional(),
  reason: z.string().optional(),
});

const duplicateMatchSchema = z.object({
  source: z.string(),
  match_type: z.string(),
  hamming_distance: z.number().finite().min(0).optional(),
  before_dhash: z.string().optional(),
});

const analyzeResponseSchema = z.object({
  status: z.enum(['PASSED', 'FLAGGED', 'INVALID_IMAGE']),
  quality_status: z.enum(['PASSED', 'FLAGGED', 'INVALID_IMAGE']).optional(),
  model_name: z.string().optional().default('OpenCV Evidence Quality Analyzer'),
  model_version: z.string().nullable().optional().default(null),
  blur_score: z.number().finite().nullable().optional().default(null),
  brightness_score: z.number().finite().nullable().optional().default(null),
  contrast_score: z.number().finite().nullable().optional().default(null),
  dark_pixel_ratio: z.number().finite().nullable().optional().default(null),
  overexposed_pixel_ratio: z.number().finite().nullable().optional().default(null),
  processing_time_ms: z.number().finite().nonnegative().nullable().optional().default(null),
  resolution: z
    .object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .nullable()
    .optional()
    .default(null),
  file_size_bytes: z.number().int().nonnegative().optional(),
  mime_type: z.string().nullable().optional(),
  sha256_hash: z.string().nullable().optional().default(null),
  perceptual_hash: z.string().nullable().optional().default(null),
  duplicate_warning: z.boolean().optional().default(false),
  duplicate_matches: z.array(duplicateMatchSchema).optional().default([]),
  flags: z.array(z.string()).optional().default([]),
  reasons: z.array(z.string()).optional().default([]),
  disclaimer: z.string().optional(),
});

export interface KnownEvidenceHashEntry {
  label: string;
  sha256?: string | null;
  dhash?: string | null;
}

export interface EvidenceAnalyzerHealthResult {
  configured: boolean;
  reachable: boolean;
  status: 'AVAILABLE' | 'MODEL_NOT_AVAILABLE';
  healthState: AiServiceHealthState;
  modelName: string;
  modelVersion: string | null;
  reason: string;
}

export interface EvidenceAnalysisBridgeResult {
  available: boolean;
  status: 'PASSED' | 'FLAGGED' | 'INVALID_IMAGE' | 'MODEL_NOT_AVAILABLE' | 'FAILED';
  modelName: string;
  modelVersion: string | null;
  blurScore: number | null;
  brightnessScore: number | null;
  contrastScore?: number | null;
  darkPixelRatio: number | null;
  overexposedPixelRatio: number | null;
  processingTimeMs?: number | null;
  resolution: { width: number; height: number } | null;
  sha256Hash: string | null;
  perceptualHash: string | null;
  duplicateWarning: boolean;
  duplicateMatches: Array<{ source: string; matchType: string; hammingDistance?: number }>;
  flags: string[];
  reasons: string[];
  requiresHumanReview: true;
  canAutoResolve: false;
  disclaimer: string;
}

const DEFAULT_DISCLAIMER =
  'Automated OpenCV quality checks detect technical image issues only. They do not prove fraud or confirm work completion; human review is always required.';

export function getEvidenceAnalyzerBaseUrl(override?: string): string | null {
  return normalizeServiceBaseUrl(override ?? process.env['EVIDENCE_CHECKER_SERVICE_URL']);
}

export async function probeEvidenceAnalyzerHealth(opts?: {
  baseUrl?: string;
  timeoutMs?: number;
}): Promise<EvidenceAnalyzerHealthResult> {
  const baseUrl = getEvidenceAnalyzerBaseUrl(opts?.baseUrl);
  if (!baseUrl) {
    return {
      configured: false,
      reachable: false,
      status: 'MODEL_NOT_AVAILABLE',
      healthState: 'MODEL_NOT_AVAILABLE',
      modelName: 'OpenCV Evidence Quality Analyzer',
      modelVersion: null,
      reason:
        'OpenCV verification service is not connected yet. Preliminary browser/file checks flag items for human admin review.',
    };
  }

  try {
    const res = await fetchWithTimeout(
      `${baseUrl}/health`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      opts?.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS
    );

    if (!res.ok) {
      return {
        configured: true,
        reachable: true,
        status: 'MODEL_NOT_AVAILABLE',
        healthState: res.status >= 500 ? 'ERROR' : 'DEGRADED',
        modelName: 'OpenCV Evidence Quality Analyzer',
        modelVersion: null,
        reason: `OpenCV evidence checker responded with HTTP ${res.status}. Preliminary browser/file checks remain active.`,
      };
    }

    const raw = await res.json().catch(() => null);
    const parsed = healthResponseSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        configured: true,
        reachable: true,
        status: 'MODEL_NOT_AVAILABLE',
        healthState: 'DEGRADED',
        modelName: 'OpenCV Evidence Quality Analyzer',
        modelVersion: null,
        reason: 'OpenCV evidence checker returned an invalid health payload. Preliminary browser/file checks remain active.',
      };
    }

    const isReady = parsed.data.status === 'AVAILABLE' && parsed.data.opencv_loaded === true;
    return {
      configured: true,
      reachable: true,
      status: isReady ? 'AVAILABLE' : 'MODEL_NOT_AVAILABLE',
      healthState: isReady ? 'AVAILABLE' : 'MODEL_NOT_AVAILABLE',
      modelName: parsed.data.model_name ?? 'OpenCV Evidence Quality Analyzer',
      modelVersion: isReady ? (parsed.data.model_version ?? null) : null,
      reason: isReady
        ? parsed.data.reason ?? 'OpenCV evidence quality analyzer is live and verified.'
        : parsed.data.reason ??
          'OpenCV runtime is not ready on the evidence checker service. Preliminary browser/file checks remain active.',
    };
  } catch {
    return {
      configured: true,
      reachable: false,
      status: 'MODEL_NOT_AVAILABLE',
      healthState: 'CONFIGURED',
      modelName: 'OpenCV Evidence Quality Analyzer',
      modelVersion: null,
      reason:
        'Evidence checker URL is configured, but the OpenCV microservice is not reachable. Start services/evidence-analyzer or rely on manual admin review.',
    };
  }
}

export async function analyzeEvidenceImageWithBridge(input: {
  afterBuffer: Buffer;
  afterFilename?: string;
  beforeBuffer?: Buffer | null;
  beforeFilename?: string;
  beforeSha256?: string | null;
  knownHashes?: KnownEvidenceHashEntry[];
  baseUrl?: string;
  timeoutMs?: number;
}): Promise<EvidenceAnalysisBridgeResult> {
  const baseUrl = getEvidenceAnalyzerBaseUrl(input.baseUrl);
  if (!baseUrl) {
    return {
      available: false,
      status: 'MODEL_NOT_AVAILABLE',
      modelName: 'OpenCV Evidence Quality Analyzer',
      modelVersion: null,
      blurScore: null,
      brightnessScore: null,
      darkPixelRatio: null,
      overexposedPixelRatio: null,
      resolution: null,
      sha256Hash: null,
      perceptualHash: null,
      duplicateWarning: false,
      duplicateMatches: [],
      flags: [],
      reasons: ['OpenCV evidence verification service is not configured. Preliminary checks used; human review required.'],
      requiresHumanReview: true,
      canAutoResolve: false,
      disclaimer: DEFAULT_DISCLAIMER,
    };
  }

  const afterMime = detectImageMimeFromBytes(input.afterBuffer) ?? 'application/octet-stream';

  try {
    const form = new FormData();
    const safeAfterName = (input.afterFilename ?? `after${mimeToExtension(afterMime)}`).replace(
      /[^A-Za-z0-9._-]/g,
      '_'
    );
    form.append('file', new Blob([new Uint8Array(input.afterBuffer)], { type: afterMime }), safeAfterName);

    if (input.beforeBuffer && input.beforeBuffer.length > 0) {
      const beforeMime = detectImageMimeFromBytes(input.beforeBuffer) ?? 'image/jpeg';
      const safeBeforeName = (input.beforeFilename ?? `before${mimeToExtension(beforeMime)}`).replace(
        /[^A-Za-z0-9._-]/g,
        '_'
      );
      form.append(
        'before_file',
        new Blob([new Uint8Array(input.beforeBuffer)], { type: beforeMime }),
        safeBeforeName
      );
    }

    if (input.beforeSha256) {
      form.append('before_sha256', input.beforeSha256);
    }

    if (input.knownHashes && input.knownHashes.length > 0) {
      form.append('known_hashes', JSON.stringify(input.knownHashes.slice(0, 200)));
    }

    const res = await fetchWithTimeout(
      `${baseUrl}/analyze`,
      { method: 'POST', body: form },
      input.timeoutMs ?? DEFAULT_ANALYZE_TIMEOUT_MS
    );

    if (!res.ok) {
      return {
        available: false,
        status: 'FAILED',
        modelName: 'OpenCV Evidence Quality Analyzer',
        modelVersion: null,
        blurScore: null,
        brightnessScore: null,
        darkPixelRatio: null,
        overexposedPixelRatio: null,
        resolution: null,
        sha256Hash: null,
        perceptualHash: null,
        duplicateWarning: false,
        duplicateMatches: [],
        flags: [],
        reasons: [`OpenCV evidence checker returned HTTP ${res.status}. Preliminary checks used; human review required.`],
        requiresHumanReview: true,
        canAutoResolve: false,
        disclaimer: DEFAULT_DISCLAIMER,
      };
    }

    const raw = await res.json().catch(() => null);
    const parsed = analyzeResponseSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        available: false,
        status: 'FAILED',
        modelName: 'OpenCV Evidence Quality Analyzer',
        modelVersion: null,
        blurScore: null,
        brightnessScore: null,
        darkPixelRatio: null,
        overexposedPixelRatio: null,
        resolution: null,
        sha256Hash: null,
        perceptualHash: null,
        duplicateWarning: false,
        duplicateMatches: [],
        flags: [],
        reasons: ['OpenCV evidence checker returned an unexpected payload format. Preliminary checks used; human review required.'],
        requiresHumanReview: true,
        canAutoResolve: false,
        disclaimer: DEFAULT_DISCLAIMER,
      };
    }

    return {
      available: true,
      status: parsed.data.status,
      modelName: parsed.data.model_name,
      modelVersion: parsed.data.model_version ?? null,
      blurScore: parsed.data.blur_score ?? null,
      brightnessScore: parsed.data.brightness_score ?? null,
      contrastScore: parsed.data.contrast_score ?? null,
      darkPixelRatio: parsed.data.dark_pixel_ratio ?? null,
      overexposedPixelRatio: parsed.data.overexposed_pixel_ratio ?? null,
      processingTimeMs: parsed.data.processing_time_ms ?? null,
      resolution: parsed.data.resolution ?? null,
      sha256Hash: parsed.data.sha256_hash ?? null,
      perceptualHash: parsed.data.perceptual_hash ?? null,
      duplicateWarning: parsed.data.duplicate_warning,
      duplicateMatches: parsed.data.duplicate_matches.map((m) => ({
        source: m.source,
        matchType: m.match_type,
        hammingDistance: m.hamming_distance,
      })),
      flags: parsed.data.flags,
      reasons: parsed.data.reasons,
      // Honesty guarantee: never allow automated OpenCV checks to auto-approve resolutions
      requiresHumanReview: true,
      canAutoResolve: false,
      disclaimer: parsed.data.disclaimer ?? DEFAULT_DISCLAIMER,
    };
  } catch {
    return {
      available: false,
      status: 'MODEL_NOT_AVAILABLE',
      modelName: 'OpenCV Evidence Quality Analyzer',
      modelVersion: null,
      blurScore: null,
      brightnessScore: null,
      darkPixelRatio: null,
      overexposedPixelRatio: null,
      resolution: null,
      sha256Hash: null,
      perceptualHash: null,
      duplicateWarning: false,
      duplicateMatches: [],
      flags: [],
      reasons: ['OpenCV evidence verification service is unreachable. Preliminary checks used; human review required.'],
      requiresHumanReview: true,
      canAutoResolve: false,
      disclaimer: DEFAULT_DISCLAIMER,
    };
  }
}
