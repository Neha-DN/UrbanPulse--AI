import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTranslationCacheKey,
  clearTranslationCacheForTests,
  normalizeAiLanguage,
  SUPPORTED_AI_LANGUAGES,
  translateTextsWithCache,
  type TranslationClientLike,
} from '../server/services/aiTranslation.ts';
import {
  buildCivicPrompt,
  buildCivicVisionCacheKey,
  computeImageSha256,
  getUncertainSuffix,
} from '../server/services/civicImageAnalyzer.ts';
import { en } from '../src/i18n/locales/en.ts';
import { hi } from '../src/i18n/locales/hi.ts';
import { kn } from '../src/i18n/locales/kn.ts';
import { ml } from '../src/i18n/locales/ml.ts';
import { ta } from '../src/i18n/locales/ta.ts';
import { te } from '../src/i18n/locales/te.ts';

describe('AI translation caching & honest fallback', () => {
  it('normalizes locale variants cleanly to supported languages', () => {
    assert.equal(normalizeAiLanguage('kn-IN'), 'kn');
    assert.equal(normalizeAiLanguage('HI'), 'hi');
    assert.equal(normalizeAiLanguage('te_IN'), 'te');
    assert.equal(normalizeAiLanguage('ta'), 'ta');
    assert.equal(normalizeAiLanguage('ml-IN'), 'ml');
    assert.equal(normalizeAiLanguage('fr-FR'), 'en');
    assert.equal(normalizeAiLanguage(undefined), 'en');
  });

  it('short-circuits with zero model calls when source matches target', async () => {
    clearTranslationCacheForTests();
    let calls = 0;
    const client: TranslationClientLike = {
      interactions: {
        create: async () => {
          calls++;
          return { output_text: JSON.stringify({ translations: ['unexpected'] }) };
        },
      },
    };

    const res = await translateTextsWithCache({
      texts: ['Overflowing garbage bin near road.'],
      targetLanguage: 'kn',
      sourceLanguage: 'kn-IN',
      client,
    });
    assert.equal(calls, 0);
    assert.equal(res.failed, false);
    assert.equal(res.cacheHit, true);
    assert.deepEqual(res.translations, ['Overflowing garbage bin near road.']);
  });

  it('caches translations per targetLanguage, deduplicates batches, and avoids repeat model calls', async () => {
    clearTranslationCacheForTests();
    let calls = 0;
    let lastRequestedCount = 0;
    const client: TranslationClientLike = {
      interactions: {
        create: async (params) => {
          calls++;
          const parsed = JSON.parse(String(params.input)) as { targetLanguage: string; texts: string[] };
          lastRequestedCount = parsed.texts.length;
          return {
            output_text: JSON.stringify({
              translations: parsed.texts.map((t) => `[${parsed.targetLanguage}] ${t}`),
            }),
          };
        },
      },
    };

    const first = await translateTextsWithCache({
      texts: ['Blocked drain', 'Blocked drain', 'Pothole ahead'],
      targetLanguage: 'kn',
      sourceLanguage: 'en',
      client,
    });
    assert.equal(calls, 1);
    assert.equal(lastRequestedCount, 2);
    assert.equal(first.failed, false);
    assert.equal(first.cacheHit, false);
    assert.equal(first.translations[0], first.translations[1]);
    assert.ok(first.translations[0].includes('Kannada'));

    // Second request in Kannada hits cache completely
    const second = await translateTextsWithCache({
      texts: ['Blocked drain', 'Pothole ahead'],
      targetLanguage: 'kn',
      sourceLanguage: 'en',
      client,
    });
    assert.equal(calls, 1);
    assert.equal(second.cacheHit, true);
    assert.equal(second.failed, false);
    assert.deepEqual(second.translations, [first.translations[0], first.translations[2]]);

    // Same text in Hindi uses a separate cache key and triggers a new translation
    assert.notEqual(
      buildTranslationCacheKey('Blocked drain', 'kn'),
      buildTranslationCacheKey('Blocked drain', 'hi')
    );
    const third = await translateTextsWithCache({
      texts: ['Blocked drain'],
      targetLanguage: 'hi',
      sourceLanguage: 'en',
      client,
    });
    assert.equal(calls, 2);
    assert.equal(third.cacheHit, false);
    assert.ok(third.translations[0].includes('Hindi'));
  });

  it('reports failed=true honestly when client is unavailable or fails', async () => {
    clearTranslationCacheForTests();
    const unavailable = await translateTextsWithCache({
      texts: ['Pothole detected on main street.'],
      targetLanguage: 'kn',
      sourceLanguage: 'en',
      client: null,
    });
    assert.equal(unavailable.failed, true);
    assert.equal(unavailable.errorCode, 'MODEL_NOT_AVAILABLE');
    assert.deepEqual(unavailable.translations, ['Pothole detected on main street.']);

    const badLength = await translateTextsWithCache({
      texts: ['First text', 'Second text'],
      targetLanguage: 'ta',
      sourceLanguage: 'en',
      client: {
        interactions: {
          create: async () => ({ output_text: JSON.stringify({ translations: ['Only one'] }) }),
        },
      },
    });
    assert.equal(badLength.failed, true);
    assert.equal(badLength.errorCode, 'TRANSLATION_FAILED');
  });
});

describe('Civic vision localization & cache keys', () => {
  it('builds localized prompts for all 6 languages while preserving English enums', () => {
    for (const lang of SUPPORTED_AI_LANGUAGES) {
      const prompt = buildCivicPrompt(lang);
      assert.ok(prompt.includes('description'));
      if (lang === 'en') {
        assert.ok(prompt.includes('English'));
      } else {
        assert.ok(prompt.includes('predicted_category'));
        assert.ok(prompt.includes('strictly as the exact English enum/name values'));
      }
    }
    assert.ok(buildCivicPrompt('kn').includes('Kannada'));
    assert.ok(buildCivicPrompt('hi').includes('Hindi'));
    assert.ok(buildCivicPrompt('te').includes('Telugu'));
    assert.ok(buildCivicPrompt('ta').includes('Tamil'));
    assert.ok(buildCivicPrompt('ml').includes('Malayalam'));
  });

  it('provides distinct localized uncertainty suffixes for all 6 languages', () => {
    const suffixes = SUPPORTED_AI_LANGUAGES.map((l) => getUncertainSuffix(l));
    assert.equal(new Set(suffixes).size, 6);
    for (const s of suffixes) {
      assert.ok(s.length > 10);
    }
  });

  it('isolates SHA-256 vision cache keys by language', () => {
    const hashA = computeImageSha256(Buffer.from('photo-bytes-A'));
    const hashB = computeImageSha256(Buffer.from('photo-bytes-B'));
    assert.equal(hashA.length, 64);
    assert.notEqual(hashA, hashB);
    assert.notEqual(
      buildCivicVisionCacheKey(hashA, 'en'),
      buildCivicVisionCacheKey(hashA, 'kn')
    );
    assert.equal(
      buildCivicVisionCacheKey(hashA, 'kn'),
      buildCivicVisionCacheKey(hashA, 'kn')
    );
  });
});

describe('All 6 locales contain new AI localization and evidence flag keys', () => {
  const locales = { en, kn, hi, te, ta, ml };
  const requiredKeys = [
    'translatingAiText',
    'aiTranslationFallback',
    'translateAiNote',
    'analysisTimeLabel',
    'analysisCachedTag',
    'efBlurry',
    'efDark',
    'efOverexposed',
    'efLowContrast',
    'efLowResolution',
    'efDuplicate',
    'efInvalidImage',
  ] as const;

  it('defines non-empty localized values in every language', () => {
    for (const [code, dict] of Object.entries(locales)) {
      const dynamic = dict.ui.dynamic as Record<string, string>;
      for (const k of requiredKeys) {
        assert.ok(
          typeof dynamic[k] === 'string' && dynamic[k].trim().length > 0,
          `Missing or empty ui.dynamic.${k} in locale ${code}`
        );
      }
      assert.ok(dynamic.analysisTimeLabel.includes('{{seconds}}'));
      if (code !== 'en') {
        assert.notEqual(dynamic.efBlurry, en.ui.dynamic.efBlurry, `efBlurry not localized in ${code}`);
        assert.notEqual(
          dynamic.aiTranslationFallback,
          en.ui.dynamic.aiTranslationFallback,
          `aiTranslationFallback not localized in ${code}`
        );
      }
    }
  });
});
