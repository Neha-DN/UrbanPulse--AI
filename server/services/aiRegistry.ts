import fs from 'node:fs';
import { WASTE_MODEL_CLASSES, type ModelAvailabilityEntry } from '../../src/types/domain.ts';
import { CIVIC_GEMINI_MODEL, isGeminiVisionConfigured } from './civicImageAnalyzer.ts';
import { probeEvidenceAnalyzerHealth } from './evidenceAnalyzerClient.ts';
import { isValidServiceBaseUrl } from './httpBridgeUtils.ts';
import { probeWasteClassifierHealth } from './wasteClassifierClient.ts';

function isExistingFile(raw: string | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed || /^MY_|^YOUR_/i.test(trimmed)) return false;
  try {
    return fs.existsSync(trimmed);
  } catch {
    return false;
  }
}

/**
 * Synchronous conservative AI Model Registry.
 * Never reports external Python microservices as AVAILABLE without a live /health probe.
 */
export function getModelAvailability(): ModelAvailabilityEntry[] {
  const civicGeminiReady = isGeminiVisionConfigured();
  const wasteConfigured =
    isValidServiceBaseUrl(process.env['WASTE_CLASSIFIER_SERVICE_URL']) ||
    isExistingFile(process.env['WASTE_CLASSIFIER_CHECKPOINT_PATH']);
  const evidenceConfigured = isValidServiceBaseUrl(process.env['EVIDENCE_CHECKER_SERVICE_URL']);

  return [
    {
      domain: 'CIVIC_ISSUE_DETECTION',
      modelName: `Gemini Vision (${CIVIC_GEMINI_MODEL})`,
      status: civicGeminiReady ? 'AVAILABLE' : 'MODEL_NOT_AVAILABLE',
      healthState: civicGeminiReady ? 'AVAILABLE' : 'MODEL_NOT_AVAILABLE',
      configured: civicGeminiReady,
      reachable: civicGeminiReady,
      targetClasses: ['GARBAGE', 'POTHOLE_ROAD_DAMAGE', 'BLOCKED_DRAINAGE', 'WATERLOGGING', 'OTHER'],
      manualFallbackRequired: !civicGeminiReady,
      reason: civicGeminiReady
        ? `Server-side Gemini Vision (${CIVIC_GEMINI_MODEL}) is active for automatic civic issue image analysis with manual override available.`
        : 'GEMINI_API_KEY is not configured in Settings > Secrets. Manual category selection is active.',
    },
    {
      domain: 'WASTE_CLASSIFICATION',
      modelName: 'MobileNetV3-Small (8-class)',
      status: 'MODEL_NOT_AVAILABLE',
      healthState: wasteConfigured ? 'CONFIGURED' : 'MODEL_NOT_AVAILABLE',
      configured: wasteConfigured,
      reachable: false,
      targetClasses: WASTE_MODEL_CLASSES,
      manualFallbackRequired: true,
      reason: wasteConfigured
        ? 'Waste classifier configuration is present; live microservice health has not been verified yet. Manual 8-class or OTHER entry is active (OTHER is excluded from AI & auto-matching).'
        : 'No trained MobileNetV3-Small checkpoint is connected yet. Manual 8-class or OTHER entry is active (OTHER is excluded from AI & auto-matching).',
    },
    {
      domain: 'EVIDENCE_QUALITY',
      modelName: 'OpenCV Evidence Quality Analyzer',
      status: 'MODEL_NOT_AVAILABLE',
      healthState: evidenceConfigured ? 'CONFIGURED' : 'MODEL_NOT_AVAILABLE',
      configured: evidenceConfigured,
      reachable: false,
      targetClasses: ['BLUR_CHECK', 'BRIGHTNESS_CHECK', 'SIMILARITY_CHECK'],
      manualFallbackRequired: true,
      reason: evidenceConfigured
        ? 'Evidence checker URL is configured; live microservice health has not been verified yet. Preliminary browser/file checks flag items for human admin review.'
        : 'OpenCV verification service is not connected yet. Preliminary browser/file checks flag items for human admin review.',
    },
  ];
}

let cachedLiveModels: { expiresAt: number; key: string; models: ModelAvailabilityEntry[] } | null =
  null;
const LIVE_CACHE_TTL_MS = 15_000;

/**
 * Live AI Model Registry.
 * Probes /health of WASTE_CLASSIFIER_SERVICE_URL and EVIDENCE_CHECKER_SERVICE_URL
 * and reports AVAILABLE only when the live service explicitly confirms readiness.
 */
export async function getLiveModelAvailability(opts?: {
  forceRefresh?: boolean;
  wasteBaseUrl?: string;
  evidenceBaseUrl?: string;
  timeoutMs?: number;
}): Promise<ModelAvailabilityEntry[]> {
  const wasteUrl = opts?.wasteBaseUrl ?? process.env['WASTE_CLASSIFIER_SERVICE_URL'] ?? '';
  const evidenceUrl = opts?.evidenceBaseUrl ?? process.env['EVIDENCE_CHECKER_SERVICE_URL'] ?? '';
  const cacheKey = `${wasteUrl}|${evidenceUrl}|${isGeminiVisionConfigured()}`;
  const bypassCache = Boolean(opts?.forceRefresh || opts?.wasteBaseUrl || opts?.evidenceBaseUrl);

  if (!bypassCache && cachedLiveModels && cachedLiveModels.key === cacheKey && cachedLiveModels.expiresAt > Date.now()) {
    return cachedLiveModels.models;
  }

  const civicGeminiReady = isGeminiVisionConfigured();
  const [wasteHealth, evidenceHealth] = await Promise.all([
    probeWasteClassifierHealth({ baseUrl: opts?.wasteBaseUrl, timeoutMs: opts?.timeoutMs }),
    probeEvidenceAnalyzerHealth({ baseUrl: opts?.evidenceBaseUrl, timeoutMs: opts?.timeoutMs }),
  ]);

  const models: ModelAvailabilityEntry[] = [
    {
      domain: 'CIVIC_ISSUE_DETECTION',
      modelName: `Gemini Vision (${CIVIC_GEMINI_MODEL})`,
      status: civicGeminiReady ? 'AVAILABLE' : 'MODEL_NOT_AVAILABLE',
      healthState: civicGeminiReady ? 'AVAILABLE' : 'MODEL_NOT_AVAILABLE',
      configured: civicGeminiReady,
      reachable: civicGeminiReady,
      targetClasses: ['GARBAGE', 'POTHOLE_ROAD_DAMAGE', 'BLOCKED_DRAINAGE', 'WATERLOGGING', 'OTHER'],
      manualFallbackRequired: !civicGeminiReady,
      reason: civicGeminiReady
        ? `Server-side Gemini Vision (${CIVIC_GEMINI_MODEL}) is active for automatic civic issue image analysis with manual override available.`
        : 'GEMINI_API_KEY is not configured in Settings > Secrets. Manual category selection is active.',
    },
    {
      domain: 'WASTE_CLASSIFICATION',
      modelName: wasteHealth.modelVersion
        ? `${wasteHealth.modelName} (${wasteHealth.modelVersion})`
        : 'MobileNetV3-Small (8-class)',
      status: wasteHealth.status,
      healthState: wasteHealth.healthState,
      configured: wasteHealth.configured,
      reachable: wasteHealth.reachable,
      targetClasses: WASTE_MODEL_CLASSES,
      manualFallbackRequired: wasteHealth.status !== 'AVAILABLE',
      reason: wasteHealth.reason,
    },
    {
      domain: 'EVIDENCE_QUALITY',
      modelName: evidenceHealth.modelVersion
        ? `${evidenceHealth.modelName} (${evidenceHealth.modelVersion})`
        : 'OpenCV Evidence Quality Analyzer',
      status: evidenceHealth.status,
      healthState: evidenceHealth.healthState,
      configured: evidenceHealth.configured,
      reachable: evidenceHealth.reachable,
      targetClasses: ['BLUR_CHECK', 'BRIGHTNESS_CHECK', 'SIMILARITY_CHECK'],
      manualFallbackRequired: true, // Always requires human admin review
      reason: evidenceHealth.reason,
    },
  ];

  if (!bypassCache) {
    cachedLiveModels = {
      expiresAt: Date.now() + LIVE_CACHE_TTL_MS,
      key: cacheKey,
      models,
    };
  }

  return models;
}
