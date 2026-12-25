import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { SupportedLanguage } from '../types/domain.ts';
import { en } from './locales/en.ts';
import { kn } from './locales/kn.ts';
import { hi } from './locales/hi.ts';
import { te } from './locales/te.ts';
import { ta } from './locales/ta.ts';
import { ml } from './locales/ml.ts';

export const LANGUAGE_STORAGE_KEY = 'urbanpulse-language';

export interface LanguageOption {
  code: SupportedLanguage;
  nativeName: string;
  englishName: string;
  shortLabel: string;
}

export const SUPPORTED_LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  { code: 'en', nativeName: 'English', englishName: 'English', shortLabel: 'EN' },
  { code: 'kn', nativeName: 'ಕನ್ನಡ', englishName: 'Kannada', shortLabel: 'KN' },
  { code: 'hi', nativeName: 'हिन्दी', englishName: 'Hindi', shortLabel: 'HI' },
  { code: 'te', nativeName: 'తెలుగు', englishName: 'Telugu', shortLabel: 'TE' },
  { code: 'ta', nativeName: 'தமிழ்', englishName: 'Tamil', shortLabel: 'TA' },
  { code: 'ml', nativeName: 'മലയാളം', englishName: 'Malayalam', shortLabel: 'ML' },
] as const;

const VALID_CODES = new Set<string>(SUPPORTED_LANGUAGE_OPTIONS.map((l) => l.code));

export function normalizeLanguage(raw: string | null | undefined): SupportedLanguage {
  if (!raw) return 'en';
  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  return (VALID_CODES.has(base) ? base : 'en') as SupportedLanguage;
}

export function getStoredLanguage(): SupportedLanguage {
  try {
    if (typeof window === 'undefined') return 'en';
    const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (stored) return normalizeLanguage(stored);
  } catch {
    // ignore storage errors
  }
  return 'en';
}

export function setStoredLanguage(lang: SupportedLanguage): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    }
  } catch {
    // ignore storage errors
  }
}

export function applyHtmlLang(lang: SupportedLanguage): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang;
  }
}

const initialLanguage = getStoredLanguage();
applyHtmlLang(initialLanguage);

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    kn: { translation: kn },
    hi: { translation: hi },
    te: { translation: te },
    ta: { translation: ta },
    ml: { translation: ml },
  },
  lng: initialLanguage,
  fallbackLng: 'en',
  supportedLngs: SUPPORTED_LANGUAGE_OPTIONS.map((l) => l.code),
  interpolation: {
    escapeValue: false,
  },
  returnEmptyString: false,
  returnNull: false,
  saveMissing: Boolean(import.meta.env?.DEV),
  missingKeyHandler: (lngs, _ns, key) => {
    if (import.meta.env?.DEV) {
      console.warn(`[i18n] Missing translation key "${key}" for language(s): ${lngs.join(', ')}`);
    }
  },
});

i18n.on('languageChanged', (lng) => {
  const normalized = normalizeLanguage(lng);
  applyHtmlLang(normalized);
  setStoredLanguage(normalized);
});

export default i18n;
