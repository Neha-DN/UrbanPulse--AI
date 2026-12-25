import { useEffect, useMemo, useState } from 'react';
import { normalizeLanguage } from '../i18n/config.ts';
import { translateAiTexts } from '../services/api.ts';

const CLIENT_TRANSLATION_CACHE = new Map<string, string>();
const MAX_CLIENT_CACHE = 400;

function cacheKey(targetLanguage: string, text: string): string {
  return `${targetLanguage}\0${text}`;
}

function getCached(targetLanguage: string, text: string): string | null {
  return CLIENT_TRANSLATION_CACHE.get(cacheKey(targetLanguage, text)) ?? null;
}

function setCached(targetLanguage: string, text: string, value: string): void {
  if (CLIENT_TRANSLATION_CACHE.size >= MAX_CLIENT_CACHE) {
    const oldest = CLIENT_TRANSLATION_CACHE.keys().next().value;
    if (oldest) CLIENT_TRANSLATION_CACHE.delete(oldest);
  }
  CLIENT_TRANSLATION_CACHE.set(cacheKey(targetLanguage, text), value);
}

export function clearClientAiTranslationCache(): void {
  CLIENT_TRANSLATION_CACHE.clear();
}

export interface LocalizedAiTextsState {
  texts: string[];
  translating: boolean;
  failed: boolean;
  isTranslated: boolean;
}

/**
 * Translates an array of AI-generated free-text strings into the active UI language
 * via the cached server-side `/api/ai/translate` endpoint.
 *
 * Guarantees:
 * - Zero API call when `sourceLanguage === targetLanguage` or when already cached.
 * - Cancels in-flight requests cleanly on rapid language switches or unmount.
 * - Reports `failed: true` honestly when translation fails (never masks English as translated).
 * - Never modifies citizen-entered original text.
 */
export function useLocalizedAiTexts(params: {
  texts: Array<string | null | undefined>;
  sourceLanguage?: string | null;
  targetLanguage: string;
  enabled?: boolean;
}): LocalizedAiTextsState {
  const enabled = params.enabled ?? true;
  const targetLang = normalizeLanguage(params.targetLanguage);
  const sourceLang = params.sourceLanguage ? normalizeLanguage(params.sourceLanguage) : null;
  const rawList = params.texts.map((t) => (typeof t === 'string' ? t : ''));
  const serializedKey = rawList.join('\u0001');

  const needsTranslation = useMemo(() => {
    if (!enabled) return false;
    if (sourceLang && sourceLang === targetLang) return false;
    return rawList.some((s) => s.trim().length > 0 && getCached(targetLang, s) === null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, sourceLang, targetLang, serializedKey]);

  const [state, setState] = useState<{
    key: string;
    texts: string[];
    translating: boolean;
    failed: boolean;
    isTranslated: boolean;
  }>(() => ({
    key: '',
    texts: rawList,
    translating: false,
    failed: false,
    isTranslated: false,
  }));

  useEffect(() => {
    const requestKey = `${targetLang}:${sourceLang ?? 'auto'}:${serializedKey}`;
    if (!enabled) {
      setState({ key: requestKey, texts: rawList, translating: false, failed: false, isTranslated: false });
      return;
    }

    if (sourceLang && sourceLang === targetLang) {
      setState({ key: requestKey, texts: rawList, translating: false, failed: false, isTranslated: false });
      return;
    }

    const allEmpty = rawList.every((s) => !s.trim());
    if (allEmpty) {
      setState({ key: requestKey, texts: rawList, translating: false, failed: false, isTranslated: false });
      return;
    }

    const missing: string[] = [];
    const missingIdx: number[] = [];
    const resolved = rawList.map((s, idx) => {
      if (!s.trim()) return s;
      const hit = getCached(targetLang, s);
      if (hit !== null) return hit;
      missing.push(s);
      missingIdx.push(idx);
      return s;
    });

    if (missing.length === 0) {
      setState({ key: requestKey, texts: resolved, translating: false, failed: false, isTranslated: true });
      return;
    }

    const controller = new AbortController();
    setState({ key: requestKey, texts: resolved, translating: true, failed: false, isTranslated: false });

    translateAiTexts({
      texts: missing,
      targetLanguage: targetLang,
      sourceLanguage: sourceLang,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.failed) {
          setState({ key: requestKey, texts: resolved, translating: false, failed: true, isTranslated: false });
          return;
        }
        const merged = [...resolved];
        for (let i = 0; i < missing.length; i++) {
          const translated = res.translations[i] ?? missing[i];
          setCached(targetLang, missing[i], translated);
          merged[missingIdx[i]] = translated;
        }
        setState({ key: requestKey, texts: merged, translating: false, failed: false, isTranslated: true });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError') {
          return;
        }
        setState({ key: requestKey, texts: resolved, translating: false, failed: true, isTranslated: false });
      });

    return () => {
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, targetLang, sourceLang, serializedKey]);

  const currentKey = `${targetLang}:${sourceLang ?? 'auto'}:${serializedKey}`;
  if (sourceLang && sourceLang === targetLang) {
    return { texts: rawList, translating: false, failed: false, isTranslated: false };
  }
  if (!needsTranslation && state.key !== currentKey) {
    const cached = rawList.map((s) => (s.trim() ? getCached(targetLang, s) ?? s : s));
    const anyHit = rawList.some((s) => s.trim() && getCached(targetLang, s) !== null);
    return { texts: cached, translating: false, failed: false, isTranslated: anyHit };
  }
  if (state.key !== currentKey) {
    return { texts: rawList, translating: needsTranslation, failed: false, isTranslated: false };
  }
  return {
    texts: state.texts,
    translating: state.translating,
    failed: state.failed,
    isTranslated: state.isTranslated,
  };
}

export function useLocalizedAiText(params: {
  text: string | null | undefined;
  sourceLanguage?: string | null;
  targetLanguage: string;
  enabled?: boolean;
}): { text: string; translating: boolean; failed: boolean; isTranslated: boolean } {
  const res = useLocalizedAiTexts({
    texts: [params.text],
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage,
    enabled: params.enabled,
  });
  return {
    text: res.texts[0] ?? params.text ?? '',
    translating: res.translating,
    failed: res.failed,
    isTranslated: res.isTranslated,
  };
}
