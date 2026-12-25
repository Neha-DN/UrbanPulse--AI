import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type { ComplaintCategory, PriorityLevel, SupportedLanguage } from '../../src/types/domain.ts';
import { LANGUAGE_DISPLAY_NAMES, normalizeAiLanguage } from './aiTranslation.ts';

export const CIVIC_GEMINI_MODEL = 'gemini-helium';

const UNCERTAINTY_CONFIDENCE_THRESHOLD = 0.55;
const MAX_VISION_CACHE_ENTRIES = 200;
const VISION_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const GEMINI_REQUEST_TIMEOUT_MS = 30_000;

const rawGeminiResultSchema = z.object({
  is_civic_issue: z.boolean(),
  predicted_category: z.enum([
    'GARBAGE',
    'POTHOLE_ROAD_DAMAGE',
    'BLOCKED_DRAINAGE',
    'WATERLOGGING',
    'OTHER',
    'UNCLEAR',
  ]),
  confidence: z.number().min(0).max(1),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
  description: z.string().trim().min(5).max(800),
  suggested_title: z.string().trim().min(3).max(120),
  suggested_priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
  recommended_department: z.string().trim().min(2).max(120),
});

export interface CivicAnalysisTimings {
  inferenceMs: number;
  totalMs: number;
  cacheHit: boolean;
}

export interface CivicImageAnalysisResult {
  status: 'COMPLETED' | 'UNCERTAIN';
  domain: 'CIVIC_ISSUE_DETECTION';
  modelName: string;
  is_civic_issue: boolean;
  uncertain: boolean;
  predicted_category: ComplaintCategory | null;
  category_label: string;
  confidence: number;
  severity: PriorityLevel;
  description: string;
  suggested_title: string;
  suggested_priority: PriorityLevel;
  recommended_department: string;
  recommended_department_code: string;
  manualFallbackAllowed: boolean;
  explanation: string;
  language: SupportedLanguage;
  sourceLanguage: SupportedLanguage;
  timingsMs?: CivicAnalysisTimings;
}

const UNCERTAIN_SUFFIX: Record<SupportedLanguage, string> = {
  en: 'Confidence is too low or no clear civic issue was detected — please review and choose the category manually.',
  kn: 'ವಿಶ್ವಾಸಾರ್ಹತೆ ತುಂಬಾ ಕಡಿಮೆಯಾಗಿದೆ ಅಥವಾ ಸ್ಪಷ್ಟ ನಾಗರಿಕ ಸಮಸ್ಯೆ ಪತ್ತೆಯಾಗಿಲ್ಲ — ದಯವಿಟ್ಟು ಪರಿಶೀಲಿಸಿ ಮತ್ತು ವರ್ಗವನ್ನು ಹಸ್ತಚಾಲಿತವಾಗಿ ಆಯ್ಕೆಮಾಡಿ.',
  hi: 'विश्वसनीयता बहुत कम है या कोई स्पष्ट नागरिक समस्या नहीं मिली — कृपया समीक्षा करें और श्रेणी मैनुअल रूप से चुनें।',
  te: 'నమ్మకం చాలా తక్కువగా ఉంది లేదా స్పష్టమైన పౌర సమస్య గుర్తించబడలేదు — దయచేసి సమీక్షించి వర్గాన్ని మాన్యువల్‌గా ఎంచుకోండి.',
  ta: 'நம்பகத்தன்மை மிகவும் குறைவாக உள்ளது அல்லது தெளிவான குடிமைப் பிரச்சினை கண்டறியப்படவில்லை — தயவுசெய்து சரிபார்த்து வகையை கைமுறையாகத் தேர்ந்தெடுக்கவும்.',
  ml: 'വിശ്വാസ്യത വളരെ കുറവാണ് അല്ലെങ്കിൽ വ്യക്തമായ പൗര പ്രശ്നം കണ്ടെത്തിയില്ല — ദയവായി പരിശോധിച്ച് വിഭാഗം മാനുവലായി തിരഞ്ഞെടുക്കുക.',
};

interface VisionCacheEntry {
  result: CivicImageAnalysisResult;
  expiresAt: number;
}

const civicVisionCache = new Map<string, VisionCacheEntry>();

export function computeImageSha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function buildCivicVisionCacheKey(sha256: string, language: SupportedLanguage): string {
  return `${sha256}:${language}`;
}

export function getUncertainSuffix(language: SupportedLanguage): string {
  return UNCERTAIN_SUFFIX[normalizeAiLanguage(language)] ?? UNCERTAIN_SUFFIX.en;
}

export function buildCivicPrompt(language: SupportedLanguage): string {
  const lang = normalizeAiLanguage(language);
  const langName = LANGUAGE_DISPLAY_NAMES[lang];
  const langDirective =
    lang === 'en'
      ? 'Write "description" (1 concise sentence) and "suggested_title" in English.'
      : `Write ONLY "description" (1 concise sentence) and "suggested_title" naturally in ${langName}. Keep "predicted_category", "severity", "suggested_priority", and "recommended_department" strictly as the exact English enum/name values.`;
  return `Classify this civic issue photo into structured JSON: category, confidence (0..1), severity, 1-sentence visible description, short suggested_title, suggested_priority, and recommended_department. ${langDirective}`;
}

export function clearCivicAnalysisCacheForTests(): void {
  civicVisionCache.clear();
}

function getCachedVisionResult(key: string): CivicImageAnalysisResult | null {
  const entry = civicVisionCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    civicVisionCache.delete(key);
    return null;
  }
  civicVisionCache.delete(key);
  civicVisionCache.set(key, entry);
  return entry.result;
}

function setCachedVisionResult(key: string, result: CivicImageAnalysisResult): void {
  if (civicVisionCache.size >= MAX_VISION_CACHE_ENTRIES) {
    const oldestKey = civicVisionCache.keys().next().value;
    if (oldestKey) civicVisionCache.delete(oldestKey);
  }
  civicVisionCache.set(key, { result, expiresAt: Date.now() + VISION_CACHE_TTL_MS });
}

const CATEGORY_META: Record<
  ComplaintCategory,
  { label: string; departmentName: string; departmentCode: string }
> = {
  GARBAGE: {
    label: 'GARBAGE / WASTE',
    departmentName: 'Solid Waste Management',
    departmentCode: 'SWM',
  },
  POTHOLE_ROAD_DAMAGE: {
    label: 'POTHOLE / ROAD DAMAGE',
    departmentName: 'Roads & Infrastructure',
    departmentCode: 'ROADS',
  },
  BLOCKED_DRAINAGE: {
    label: 'BLOCKED DRAINAGE',
    departmentName: 'Stormwater & Drainage',
    departmentCode: 'DRAINAGE',
  },
  WATERLOGGING: {
    label: 'WATERLOGGING',
    departmentName: 'Waterlogging & Emergency Response',
    departmentCode: 'FLOOD_RESPONSE',
  },
  OTHER: {
    label: 'OTHER CIVIC ISSUE',
    departmentName: 'General Civic Works',
    departmentCode: 'CIVIC_GENERAL',
  },
};

export function resolveGeminiApiKey(): string | null {
  const candidates = [process.env['GEMINI_API_KEY'], process.env['GeminiAPIKey']];
  for (const raw of candidates) {
    const key = raw?.trim();
    if (key && !/^MY_|^YOUR_/i.test(key)) {
      return key;
    }
  }
  return null;
}

export function isGeminiVisionConfigured(): boolean {
  return Boolean(resolveGeminiApiKey());
}

let cachedGeminiClient: { apiKey: string; client: GoogleGenAI } | null = null;

export function getSharedGeminiClient(): GoogleGenAI | null {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) return null;
  if (cachedGeminiClient && cachedGeminiClient.apiKey === apiKey) {
    return cachedGeminiClient.client;
  }
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  cachedGeminiClient = { apiKey, client };
  return client;
}

function getGeminiClient(): GoogleGenAI | null {
  return getSharedGeminiClient();
}

/**
 * Validates actual image magic bytes to reject spoofed file extensions or MIME types.
 */
export function detectImageMimeFromBytes(
  buffer: Buffer
): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

const CIVIC_ANALYSIS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    is_civic_issue: {
      type: 'boolean',
      description: 'True only if the photo clearly depicts a real outdoor municipal or civic issue.',
    },
    predicted_category: {
      type: 'string',
      enum: [
        'GARBAGE',
        'POTHOLE_ROAD_DAMAGE',
        'BLOCKED_DRAINAGE',
        'WATERLOGGING',
        'OTHER',
        'UNCLEAR',
      ],
      description:
        'Use GARBAGE for waste/trash piles/overflowing bins, POTHOLE_ROAD_DAMAGE for potholes/cracked or damaged roads/sidewalks, BLOCKED_DRAINAGE for clogged drains/sewers/manholes/debris-filled gutters, WATERLOGGING for standing floodwater on streets/walkways, OTHER for other real civic issues (broken streetlight, fallen tree, exposed wires, graffiti/vandalism, leaking public pipe), and UNCLEAR if the image is blurry, dark, irrelevant, indoor, or not a civic issue.',
    },
    confidence: {
      type: 'number',
      description: 'Estimated confidence score between 0.0 and 1.0.',
    },
    severity: {
      type: 'string',
      enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
      description: 'Severity based strictly on visible extent and public safety risk.',
    },
    description: {
      type: 'string',
      description: 'Concise factual description (1 to 3 sentences) of what is actually visible in the image.',
    },
    suggested_title: {
      type: 'string',
      description: 'Short 4 to 8 word civic issue report title describing the visible problem.',
    },
    suggested_priority: {
      type: 'string',
      enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
      description: 'Recommended triage priority matching severity and safety hazard.',
    },
    recommended_department: {
      type: 'string',
      description:
        'One of: Solid Waste Management, Roads & Infrastructure, Stormwater & Drainage, Waterlogging & Emergency Response, General Civic Works.',
    },
  },
  required: [
    'is_civic_issue',
    'predicted_category',
    'confidence',
    'severity',
    'description',
    'suggested_title',
    'suggested_priority',
    'recommended_department',
  ],
} as const;

export class CivicVisionError extends Error {
  httpStatus: number;
  code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export function extractJsonObject(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new CivicVisionError(504, 'AI_TIMEOUT', timeoutMessage));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function isRetryableUpstreamError(err: unknown): boolean {
  if (err instanceof CivicVisionError && err.code === 'AI_TIMEOUT') return false;
  const msg = err instanceof Error ? err.message : String(err);
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  return /ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|temporarily unavailable|503|502|500/i.test(
    msg
  );
}

export function mapGeminiError(err: unknown): CivicVisionError {
  if (err instanceof CivicVisionError) return err;
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : String(err);
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  // Log safe non-secret upstream diagnostics for server troubleshooting
  console.error(
    `[gemini-vision] Upstream error (status=${Number.isFinite(status) ? status : 'n/a'}):`,
    msg.replace(/AIza[0-9A-Za-z_-]+/g, '[REDACTED]').slice(0, 260)
  );

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
    return new CivicVisionError(
      429,
      'AI_QUOTA_EXCEEDED',
      'Gemini API quota or rate limit exceeded. Please wait briefly and try again, or verify your key plan in Settings > Secrets.'
    );
  }
  if (status === 403 || status === 401 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
    return new CivicVisionError(
      503,
      'GEMINI_API_KEY_INVALID',
      'The configured Gemini API key was rejected. Please check GEMINI_API_KEY (or GeminiAPIKey) in Settings > Secrets.'
    );
  }
  if (status === 400 && /API_KEY/i.test(msg)) {
    return new CivicVisionError(
      503,
      'GEMINI_API_KEY_INVALID',
      'The configured Gemini API key is invalid. Please check GEMINI_API_KEY (or GeminiAPIKey) in Settings > Secrets.'
    );
  }
  if (status === 404 || /NOT_FOUND.*model/i.test(msg)) {
    return new CivicVisionError(
      502,
      'AI_MODEL_NOT_FOUND',
      'The configured Gemini Vision model is unavailable on this API endpoint. Please verify the model configuration.'
    );
  }
  if (/ETIMEDOUT|timeout|timed out|aborted/i.test(msg)) {
    return new CivicVisionError(
      504,
      'AI_TIMEOUT',
      'Gemini image analysis timed out. Please retry with a smaller or clearer JPEG, PNG, or WebP photo.'
    );
  }
  return new CivicVisionError(
    502,
    'AI_ANALYSIS_FAILED',
    'Gemini image analysis could not complete right now. Please retry.'
  );
}

/**
 * Analyzes an uploaded civic issue photograph using Gemini Vision (gemini-helium)
 * via the server-side @google/genai Interactions API.
 * Strictly validates output with Zod and never fabricates predictions.
 */
export async function analyzeCivicIssueImage(params: {
  buffer: Buffer;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  language?: SupportedLanguage | string;
  bypassCache?: boolean;
}): Promise<CivicImageAnalysisResult> {
  const startedAt = Date.now();
  const language = normalizeAiLanguage(params.language);

  const verifiedMime = detectImageMimeFromBytes(params.buffer);
  if (!verifiedMime) {
    throw new CivicVisionError(
      400,
      'INVALID_IMAGE_FILE',
      'The uploaded file is not a valid JPEG, PNG, or WebP image.'
    );
  }

  const imageHash = computeImageSha256(params.buffer);
  const cacheKey = buildCivicVisionCacheKey(imageHash, language);
  if (!params.bypassCache) {
    const cached = getCachedVisionResult(cacheKey);
    if (cached) {
      return {
        ...cached,
        timingsMs: {
          inferenceMs: 0,
          totalMs: Date.now() - startedAt,
          cacheHit: true,
        },
      };
    }
  }

  const ai = getGeminiClient();
  if (!ai) {
    throw new CivicVisionError(
      503,
      'MODEL_NOT_AVAILABLE',
      'Gemini image analysis is unavailable because neither GEMINI_API_KEY nor GeminiAPIKey is configured in Settings > Secrets.'
    );
  }

  const base64Data = params.buffer.toString('base64');
  const promptText = buildCivicPrompt(language);
  let rawText = '';
  let lastErr: unknown = null;
  const inferenceStartedAt = Date.now();

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: CIVIC_GEMINI_MODEL,
          store: false,
          system_instruction:
            'You are an urban civic issue classifier for UrbanPulse AI. Inspect ONLY what is visible. Classify into GARBAGE, POTHOLE_ROAD_DAMAGE, BLOCKED_DRAINAGE, WATERLOGGING, OTHER, or UNCLEAR. If blurry, dark, obstructed, or unrelated, set is_civic_issue=false, predicted_category=UNCLEAR, and lower confidence. Be concise (1 sentence). Keep enums in English; write description and suggested_title in the requested language.',
          input: [
            {
              type: 'image',
              mime_type: verifiedMime,
              resolution: 'low',
              data: base64Data,
            },
            {
              type: 'text',
              text: promptText,
            },
          ],
          generation_config: {
            thinking_level: 'minimal',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: CIVIC_ANALYSIS_JSON_SCHEMA,
          },
        }),
        GEMINI_REQUEST_TIMEOUT_MS,
        'Gemini image analysis timed out. Please retry with a JPEG, PNG, or WebP photo.'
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
      'Gemini returned an empty response for this image. Please retry or select a category manually.'
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(extractJsonObject(rawText));
  } catch {
    throw new CivicVisionError(
      502,
      'AI_INVALID_JSON',
      'Gemini returned malformed JSON. Please retry or select a category manually.'
    );
  }

  const validated = rawGeminiResultSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new CivicVisionError(
      502,
      'AI_SCHEMA_VALIDATION_FAILED',
      'The AI response did not match the required civic issue format. Please retry or select a category manually.'
    );
  }

  const data = validated.data;
  const confidence = Math.round(data.confidence * 1000) / 1000;
  const isUncertain =
    !data.is_civic_issue ||
    data.predicted_category === 'UNCLEAR' ||
    confidence < UNCERTAINTY_CONFIDENCE_THRESHOLD;

  const resolvedCategory: ComplaintCategory | null =
    isUncertain || data.predicted_category === 'UNCLEAR'
      ? null
      : (data.predicted_category as ComplaintCategory);

  const meta = resolvedCategory
    ? CATEGORY_META[resolvedCategory]
    : {
        label: 'UNCLEAR / MANUAL REVIEW',
        departmentName: data.recommended_department || 'General Civic Works',
        departmentCode: 'CIVIC_GENERAL',
      };

  const explanation = isUncertain
    ? `${data.description} ${getUncertainSuffix(language)}`
    : `${data.description}`;

  const result: CivicImageAnalysisResult = {
    status: isUncertain ? 'UNCERTAIN' : 'COMPLETED',
    domain: 'CIVIC_ISSUE_DETECTION',
    modelName: `Gemini Vision (${CIVIC_GEMINI_MODEL})`,
    is_civic_issue: data.is_civic_issue,
    uncertain: isUncertain,
    predicted_category: resolvedCategory,
    category_label: meta.label,
    confidence,
    severity: data.severity,
    description: data.description,
    suggested_title: data.suggested_title,
    suggested_priority: data.suggested_priority,
    recommended_department: meta.departmentName,
    recommended_department_code: meta.departmentCode,
    manualFallbackAllowed: true,
    explanation,
    language,
    sourceLanguage: language,
    timingsMs: {
      inferenceMs,
      totalMs: Date.now() - startedAt,
      cacheHit: false,
    },
  };

  setCachedVisionResult(cacheKey, result);
  return result;
}
