import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGE_OPTIONS, normalizeLanguage } from '../i18n/config.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { updateMyProfile } from '../services/api.ts';
import type { SupportedLanguage } from '../types/domain.ts';

interface LanguageSelectorProps {
  variant?: 'default' | 'compact' | 'inline';
  className?: string;
}

export function LanguageSelector({ variant = 'default', className = '' }: LanguageSelectorProps) {
  const { i18n, t } = useTranslation();
  const { profile, updateProfileLocal } = useAuth();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const currentLang = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language);
  const activeOption =
    SUPPORTED_LANGUAGE_OPTIONS.find((opt) => opt.code === currentLang) ?? SUPPORTED_LANGUAGE_OPTIONS[0];

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleSelect = async (code: SupportedLanguage) => {
    setOpen(false);
    if (code === currentLang) return;
    await i18n.changeLanguage(code);

    if (profile) {
      updateProfileLocal({ preferredLanguage: code });
      setSaving(true);
      try {
        await updateMyProfile({ preferredLanguage: code });
      } catch {
        // Keep immediate client language active even if account save temporarily fails.
      } finally {
        setSaving(false);
      }
    }
  };

  if (variant === 'inline') {
    return (
      <div className={`space-y-2 ${className}`}>
        <label className="flex items-center gap-2 text-xs font-semibold text-ink-soft">
          <Globe className="h-3.5 w-3.5 text-brand" />
          <span>{t('lang.language')}</span>
        </label>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {SUPPORTED_LANGUAGE_OPTIONS.map((option) => {
            const isActive = option.code === currentLang;
            return (
              <button
                key={option.code}
                type="button"
                onClick={() => void handleSelect(option.code)}
                disabled={saving}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left text-xs font-medium transition ${
                  isActive
                    ? 'border-brand bg-brand/10 text-brand shadow-sm'
                    : 'border-edge bg-surface text-ink hover:border-brand/40 hover:bg-canvas'
                }`}
                aria-pressed={isActive}
              >
                <span className="min-w-0 truncate">
                  <span className="block font-semibold">{option.nativeName}</span>
                  <span className="block text-[10px] text-ink-muted">{option.englishName}</span>
                </span>
                {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-brand" />}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-ink-muted">
          {saving
            ? t('lang.saving')
            : profile
              ? t('lang.savedToAccount')
              : t('lang.savedLocally')}
        </p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('lang.selectLanguage')}
        title={t('lang.selectLanguage')}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface text-ink transition hover:border-brand/40 hover:bg-canvas ${
          variant === 'compact'
            ? 'h-9 px-2.5 text-xs font-medium'
            : 'h-9 px-3 text-xs font-medium'
        }`}
      >
        <Globe className="h-4 w-4 shrink-0 text-brand" />
        <span className="max-w-[92px] truncate font-medium">
          {variant === 'compact' ? activeOption.shortLabel : activeOption.nativeName}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={t('lang.selectLanguage')}
          className="absolute right-0 z-50 mt-2 w-52 overflow-hidden rounded-xl border border-edge bg-surface p-1.5 shadow-xl"
        >
          <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
            {t('lang.selectLanguage')}
          </div>
          {SUPPORTED_LANGUAGE_OPTIONS.map((option) => {
            const isActive = option.code === currentLang;
            return (
              <button
                key={option.code}
                type="button"
                role="option"
                aria-selected={isActive}
                onClick={() => void handleSelect(option.code)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                  isActive
                    ? 'bg-brand/10 font-semibold text-brand'
                    : 'text-ink hover:bg-canvas'
                }`}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[13px] font-medium leading-snug">{option.nativeName}</span>
                  <span className="text-[10px] text-ink-muted">{option.englishName}</span>
                </span>
                {isActive && <Check className="h-4 w-4 shrink-0 text-brand" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
