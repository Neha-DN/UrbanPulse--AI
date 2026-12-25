import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type { SupportedLanguage } from '../../src/types/domain.ts';

export const TRANSLATION_MODEL = 'gemini-helium';

export const SUPPORTED_AI_LANGUAGES: readonly SupportedLanguage[] = [
  'en',
  'kn',
  'hi',
  'te',
  'ta',
  'ml',
] as const;

export const LANGUAGE_DISPLAY_NAMES: Record<SupportedLanguage, string> = {
  en: 'English',
  kn: 'Kannada (ಕನ್ನಡ)',
  hi: 'Hindi (हिन्दी)',
  te: 'Telugu (తెలుగు)',
  ta: 'Tamil (தமிழ்)',
  ml: 'Malayalam (മലയാളം)',
};

const VALID_LANGS = new Set<string>(SUPPORTED_AI_LANGUAGES);

export function normalizeAiLanguage(raw: string | null | undefined): SupportedLanguage {
  if (!raw) return 'en';
  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  return (VALID_LANGS.has(base) ? base : 'en') as SupportedLanguage;
}

const MAX_CACHE_ENTRIES = 500;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

interface CacheEntry {
  value: string;
  expiresAt: number;
}

const translationCache = new Map<string, CacheEntry>();

export function buildTranslationCacheKey(text: string, targetLanguage: SupportedLanguage): string {
  return crypto
    .createHash('sha256')
    .update(`${targetLanguage}\0${text}`)
    .digest('hex');
}

function getCachedTranslation(key: string): string | null {
  const entry = translationCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    translationCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  translationCache.delete(key);
  translationCache.set(key, entry);
  return entry.value;
}

function setCachedTranslation(key: string, value: string): void {
  if (translationCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = translationCache.keys().next().value;
    if (oldestKey) translationCache.delete(oldestKey);
  }
  translationCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

export function clearTranslationCacheForTests(): void {
  translationCache.clear();
}

export function getTranslationCacheSize(): number {
  return translationCache.size;
}

function resolveGeminiApiKey(): string | null {
  const candidates = [process.env['GEMINI_API_KEY'], process.env['GeminiAPIKey']];
  for (const raw of candidates) {
    const key = raw?.trim();
    if (key && !/^MY_|^YOUR_/i.test(key)) {
      return key;
    }
  }
  return null;
}

function getDefaultGeminiClient(): GoogleGenAI | null {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const translationResponseSchema = z.object({
  translations: z.array(z.string()),
});

const TRANSLATION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    translations: {
      type: 'array',
      items: { type: 'string' },
      description: 'Translated strings in the exact same order as the input array.',
    },
  },
  required: ['translations'],
} as const;

export interface TranslateTextsResult {
  translations: string[];
  targetLanguage: SupportedLanguage;
  cacheHit: boolean;
  partialCacheHit: boolean;
  failed: boolean;
  errorCode?: string;
  translationMs: number;
}

export interface TranslationClientLike {
  interactions: {
    create: (params: Record<string, unknown>) => Promise<{ output_text?: string }>;
  };
}

/**
 * Translates an ordered array of AI-generated text strings into targetLanguage using a
 * SHA-256 LRU/TTL cache backed by Gemini (gemini-helium).
 * Never silently claims untranslated source text succeeded — sets `failed: true` on error.
 */
export async function translateTextsWithCache(params: {
  texts: string[];
  targetLanguage: SupportedLanguage;
  sourceLanguage?: string | null;
  client?: TranslationClientLike | null;
}): Promise<TranslateTextsResult> {
  const startedAt = Date.now();
  const targetLanguage = normalizeAiLanguage(params.targetLanguage);
  const sourceLang = params.sourceLanguage ? normalizeAiLanguage(params.sourceLanguage) : null;
  const inputs = params.texts.map((t) => (typeof t === 'string' ? t : ''));

  if (inputs.length === 0) {
    return {
      translations: [],
      targetLanguage,
      cacheHit: true,
      partialCacheHit: false,
      failed: false,
      translationMs: 0,
    };
  }

  // Short-circuit when source explicitly matches target
  if (sourceLang && sourceLang === targetLanguage) {
    return {
      translations: inputs,
      targetLanguage,
      cacheHit: true,
      partialCacheHit: false,
      failed: false,
      translationMs: Date.now() - startedAt,
    };
  }

  const results: Array<string | null> = new Array(inputs.length).fill(null);
  const missingTexts: string[] = [];
  const missingIndicesByText = new Map<string, number[]>();
  let cachedCount = 0;

  for (let i = 0; i < inputs.length; i++) {
    const raw = inputs[i];
    if (!raw.trim()) {
      results[i] = raw;
      cachedCount++;
      continue;
    }
    const cacheKey = buildTranslationCacheKey(raw, targetLanguage);
    const hit = getCachedTranslation(cacheKey);
    if (hit !== null) {
      results[i] = hit;
      cachedCount++;
    } else {
      const existing = missingIndicesByText.get(raw);
      if (existing) {
        existing.push(i);
      } else {
        missingIndicesByText.set(raw, [i]);
        missingTexts.push(raw);
      }
    }
  }

  if (missingTexts.length === 0) {
    return {
      translations: results.map((v, i) => v ?? inputs[i]),
      targetLanguage,
      cacheHit: true,
      partialCacheHit: false,
      failed: false,
      translationMs: Date.now() - startedAt,
    };
  }

  const ai = params.client !== undefined ? params.client : getDefaultGeminiClient();
  if (!ai) {
    return {
      translations: results.map((v, i) => v ?? inputs[i]),
      targetLanguage,
      cacheHit: false,
      partialCacheHit: cachedCount > 0,
      failed: true,
      errorCode: 'MODEL_NOT_AVAILABLE',
      translationMs: Date.now() - startedAt,
    };
  }

  const langLabel = LANGUAGE_DISPLAY_NAMES[targetLanguage];
  try {
    const interaction = await (ai as TranslationClientLike).interactions.create({
      model: TRANSLATION_MODEL,
      store: false,
      system_instruction: `You are a precise localization engine for UrbanPulse AI, a municipal civic reporting and smart waste management platform. Translate each string in the provided JSON array into natural, idiomatic ${langLabel}. Preserve numbers, percentages, measurements, tracking codes, proper nouns (UrbanPulse AI, Gemini Vision, MobileNetV3-Small, OpenCV, PostgreSQL, GPS, SLA), and factual meaning exactly. Do not add explanations, markdown, or extra items. Return the JSON object with a "translations" array of the exact same length.`,
      input: JSON.stringify({ targetLanguage: langLabel, texts: missingTexts }),
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: TRANSLATION_JSON_SCHEMA,
      },
    });

    const rawText = interaction.output_text?.trim() ?? '';
    if (!rawText) {
      throw new Error('EMPTY_TRANSLATION_RESPONSE');
    }

    const parsedJson = JSON.parse(rawText);
    const validated = translationResponseSchema.safeParse(parsedJson);
    if (!validated.success || validated.data.translations.length !== missingTexts.length) {
      throw new Error('INVALID_TRANSLATION_PAYLOAD');
    }

    for (let j = 0; j < missingTexts.length; j++) {
      const src = missingTexts[j];
      const translated = validated.data.translations[j].trim() || src;
      setCachedTranslation(buildTranslationCacheKey(src, targetLanguage), translated);
      const idxs = missingIndicesByText.get(src) ?? [];
      for (const idx of idxs) {
        results[idx] = translated;
      }
    }

    return {
      translations: results.map((v, i) => v ?? inputs[i]),
      targetLanguage,
      cacheHit: false,
      partialCacheHit: cachedCount > 0,
      failed: false,
      translationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const errorCode = /429|RESOURCE_EXHAUSTED|quota/i.test(msg)
      ? 'AI_QUOTA_EXCEEDED'
      : 'TRANSLATION_FAILED';
    return {
      translations: results.map((v, i) => v ?? inputs[i]),
      targetLanguage,
      cacheHit: false,
      partialCacheHit: cachedCount > 0,
      failed: true,
      errorCode,
      translationMs: Date.now() - startedAt,
    };
  }
}
