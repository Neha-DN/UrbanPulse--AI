import { z } from 'zod';
import {
  WASTE_MODEL_CLASSES,
  type AiServiceHealthState,
  type WasteMaterialClass,
} from '../../src/types/domain.ts';
import { detectImageMimeFromBytes } from './civicImageAnalyzer.ts';
import {
  fetchWithTimeout,
  mimeToExtension,
  normalizeServiceBaseUrl,
} from './httpBridgeUtils.ts';

const DEFAULT_HEALTH_TIMEOUT_MS = 2500;
const DEFAULT_PREDICT_TIMEOUT_MS = 12000;

const healthResponseSchema = z.object({
  status: z.string(),
  checkpoint_loaded: z.boolean().optional(),
  model_name: z.string().optional(),
  model_version: z.string().nullable().optional(),
  target_classes: z.array(z.string()).optional(),
  reason: z.string().optional(),
});

const predictionResponseSchema = z.object({
  status: z.enum(['COMPLETED', 'UNCERTAIN']),
  predicted_category: z.enum(WASTE_MODEL_CLASSES),
  confidence: z.number().finite().min(0).max(1),
  top_predictions: z
    .array(
      z.object({
        category: z.enum(WASTE_MODEL_CLASSES),
        confidence: z.number().finite().min(0).max(1),
      })
    )
    .optional()
    .default([]),
  probabilities: z.record(z.string(), z.number().finite().min(0).max(1)).optional(),
  model_name: z.string().optional().default('MobileNetV3-Small'),
  model_version: z.string().nullable().optional().default(null),
  uncertainty_flag: z.boolean().optional(),
  requires_manual_review: z.boolean().optional(),
  confidence_threshold: z.number().finite().min(0).max(1).optional(),
  latency_ms: z.number().finite().nonnegative().nullable().optional(),
  explanation: z.string().optional(),
});

export interface WasteClassifierHealthResult {
  configured: boolean;
  reachable: boolean;
  status: 'AVAILABLE' | 'MODEL_NOT_AVAILABLE';
  healthState: AiServiceHealthState;
  modelName: string;
  modelVersion: string | null;
  reason: string;
}

export interface WasteClassificationBridgeResult {
  available: boolean;
  status: 'COMPLETED' | 'UNCERTAIN' | 'MODEL_NOT_AVAILABLE' | 'FAILED';
  error?: string;
  modelName: string;
  modelVersion: string | null;
  predictedClass: WasteMaterialClass | null;
  confidenceScore: number | null;
  topPredictions: Array<{ category: WasteMaterialClass; confidence: number }>;
  probabilities: Record<string, number> | null;
  uncertaintyFlag: boolean;
  requiresManualReview: boolean;
  manualFallbackAllowed: boolean;
  latencyMs?: number | null;
  explanation: string;
}

export function getWasteClassifierBaseUrl(override?: string): string | null {
  return normalizeServiceBaseUrl(override ?? process.env['WASTE_CLASSIFIER_SERVICE_URL']);
}

export async function probeWasteClassifierHealth(opts?: {
  baseUrl?: string;
  timeoutMs?: number;
}): Promise<WasteClassifierHealthResult> {
  const baseUrl = getWasteClassifierBaseUrl(opts?.baseUrl);
  if (!baseUrl) {
    return {
      configured: false,
      reachable: false,
      status: 'MODEL_NOT_AVAILABLE',
      healthState: 'MODEL_NOT_AVAILABLE',
      modelName: 'MobileNetV3-Small (8-class)',
      modelVersion: null,
      reason:
        'No trained MobileNetV3-Small checkpoint is connected yet. Manual 8-class or OTHER entry is active (OTHER is excluded from AI & auto-matching).',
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
        modelName: 'MobileNetV3-Small (8-class)',
        modelVersion: null,
        reason: `Waste classifier service responded with HTTP ${res.status}. Manual 8-class or OTHER entry is active.`,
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
        modelName: 'MobileNetV3-Small (8-class)',
        modelVersion: null,
        reason: 'Waste classifier service returned an invalid health payload. Manual 8-class or OTHER entry is active.',
      };
    }

    const isReady = parsed.data.status === 'AVAILABLE' && parsed.data.checkpoint_loaded === true;
    return {
      configured: true,
      reachable: true,
      status: isReady ? 'AVAILABLE' : 'MODEL_NOT_AVAILABLE',
      healthState: isReady ? 'AVAILABLE' : 'MODEL_NOT_AVAILABLE',
      modelName: parsed.data.model_name ?? 'MobileNetV3-Small (8-class)',
      modelVersion: isReady ? (parsed.data.model_version ?? null) : null,
      reason: isReady
        ? parsed.data.reason ?? 'Trained MobileNetV3-Small checkpoint is loaded and ready for inference.'
        : parsed.data.reason ??
          'Trained MobileNetV3-Small checkpoint is not loaded on the classifier service. Manual 8-class or OTHER entry is active.',
    };
  } catch {
    return {
      configured: true,
      reachable: false,
      status: 'MODEL_NOT_AVAILABLE',
      healthState: 'CONFIGURED',
      modelName: 'MobileNetV3-Small (8-class)',
      modelVersion: null,
      reason:
        'Waste classifier service URL is configured, but the microservice is not reachable. Start services/waste-classifier with a trained checkpoint or use manual selection.',
    };
  }
}

export async function classifyWasteImageWithBridge(input: {
  buffer: Buffer;
  mimeType?: string;
  filename?: string;
  isManualOther?: boolean;
  baseUrl?: string;
  timeoutMs?: number;
}): Promise<WasteClassificationBridgeResult> {
  if (input.isManualOther) {
    return {
      available: false,
      status: 'FAILED',
      error: 'MANUAL_OTHER_EXCLUDED',
      modelName: 'MobileNetV3-Small',
      modelVersion: null,
      predictedClass: null,
      confidenceScore: null,
      topPredictions: [],
      probabilities: null,
      uncertaintyFlag: true,
      requiresManualReview: true,
      manualFallbackAllowed: true,
      explanation:
        'OTHER is a manual user-entered category and cannot be processed as an AI model class or auto-matched to a facility.',
    };
  }

  const detectedMime = detectImageMimeFromBytes(input.buffer);
  if (!detectedMime) {
    return {
      available: false,
      status: 'FAILED',
      error: 'INVALID_IMAGE_FILE',
      modelName: 'MobileNetV3-Small',
      modelVersion: null,
      predictedClass: null,
      confidenceScore: null,
      topPredictions: [],
      probabilities: null,
      uncertaintyFlag: true,
      requiresManualReview: true,
      manualFallbackAllowed: true,
      explanation: 'Please upload a valid JPEG, PNG, or WebP photograph.',
    };
  }

  const baseUrl = getWasteClassifierBaseUrl(input.baseUrl);
  if (!baseUrl) {
    return {
      available: false,
      status: 'MODEL_NOT_AVAILABLE',
      error: 'MODEL_NOT_AVAILABLE',
      modelName: 'MobileNetV3-Small',
      modelVersion: null,
      predictedClass: null,
      confidenceScore: null,
      topPredictions: [],
      probabilities: null,
      uncertaintyFlag: true,
      requiresManualReview: true,
      manualFallbackAllowed: true,
      explanation:
        'Trained MobileNetV3-Small checkpoint is not connected. Select one of the 8 material classes manually, or choose OTHER with a custom description.',
    };
  }

  try {
    const form = new FormData();
    const safeName = (input.filename ?? `waste${mimeToExtension(detectedMime)}`).replace(/[^A-Za-z0-9._-]/g, '_');
    const bytes = new Uint8Array(input.buffer);
    form.append('file', new Blob([bytes], { type: detectedMime }), safeName);
    form.append('is_manual_other', 'false');

    const res = await fetchWithTimeout(
      `${baseUrl}/predict`,
      { method: 'POST', body: form },
      input.timeoutMs ?? DEFAULT_PREDICT_TIMEOUT_MS
    );

    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;

    if (res.status === 503 || raw?.['status'] === 'MODEL_NOT_AVAILABLE') {
      return {
        available: false,
        status: 'MODEL_NOT_AVAILABLE',
        error: 'MODEL_NOT_AVAILABLE',
        modelName: 'MobileNetV3-Small',
        modelVersion: null,
        predictedClass: null,
        confidenceScore: null,
        topPredictions: [],
        probabilities: null,
        uncertaintyFlag: true,
        requiresManualReview: true,
        manualFallbackAllowed: true,
        explanation:
          typeof raw?.['explanation'] === 'string' && raw['explanation'].trim()
            ? raw['explanation']
            : 'Trained MobileNetV3-Small checkpoint is not loaded on the classifier service. Use manual 8-class selection or OTHER with a custom description.',
      };
    }

    if (!res.ok) {
      return {
        available: false,
        status: 'FAILED',
        error: typeof raw?.['error'] === 'string' ? raw['error'] : 'CLASSIFIER_ERROR',
        modelName: 'MobileNetV3-Small',
        modelVersion: null,
        predictedClass: null,
        confidenceScore: null,
        topPredictions: [],
        probabilities: null,
        uncertaintyFlag: true,
        requiresManualReview: true,
        manualFallbackAllowed: true,
        explanation:
          typeof raw?.['explanation'] === 'string' && raw['explanation'].trim()
            ? raw['explanation']
            : `Waste classifier service returned HTTP ${res.status}. Please select the material class manually.`,
      };
    }

    const parsed = predictionResponseSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        available: false,
        status: 'FAILED',
        error: 'INVALID_CLASSIFIER_RESPONSE',
        modelName: 'MobileNetV3-Small',
        modelVersion: null,
        predictedClass: null,
        confidenceScore: null,
        topPredictions: [],
        probabilities: null,
        uncertaintyFlag: true,
        requiresManualReview: true,
        manualFallbackAllowed: true,
        explanation:
          'Waste classifier returned an unexpected payload format. Please select the material class manually.',
      };
    }

    const isUncertain =
      parsed.data.status === 'UNCERTAIN' || Boolean(parsed.data.uncertainty_flag);

    // Filter probabilities strictly to the 8 valid model classes
    const safeProbs: Record<string, number> = {};
    if (parsed.data.probabilities) {
      const allowed = new Set<string>(WASTE_MODEL_CLASSES);
      for (const [k, v] of Object.entries(parsed.data.probabilities)) {
        if (allowed.has(k)) {
          safeProbs[k] = Number(v.toFixed(4));
        }
      }
    }

    return {
      available: true,
      status: isUncertain ? 'UNCERTAIN' : 'COMPLETED',
      modelName: parsed.data.model_name,
      modelVersion: parsed.data.model_version ?? null,
      predictedClass: parsed.data.predicted_category,
      confidenceScore: Number(parsed.data.confidence.toFixed(4)),
      topPredictions: parsed.data.top_predictions,
      probabilities: Object.keys(safeProbs).length > 0 ? safeProbs : null,
      uncertaintyFlag: isUncertain,
      requiresManualReview: isUncertain || Boolean(parsed.data.requires_manual_review),
      manualFallbackAllowed: true,
      latencyMs: parsed.data.latency_ms ?? null,
      explanation:
        parsed.data.explanation ??
        `Classified as ${parsed.data.predicted_category} (${(parsed.data.confidence * 100).toFixed(1)}% confidence). Confirm manually if needed.`,
    };
  } catch {
    return {
      available: false,
      status: 'MODEL_NOT_AVAILABLE',
      error: 'MODEL_NOT_AVAILABLE',
      modelName: 'MobileNetV3-Small',
      modelVersion: null,
      predictedClass: null,
      confidenceScore: null,
      topPredictions: [],
      probabilities: null,
      uncertaintyFlag: true,
      requiresManualReview: true,
      manualFallbackAllowed: true,
      explanation:
        'External MobileNetV3-Small inference bridge is not active in this runtime. Use manual 8-class selection or OTHER with a custom description.',
    };
  }
}
