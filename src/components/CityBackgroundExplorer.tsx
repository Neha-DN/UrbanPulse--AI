import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Globe2,
  Loader2,
  MapPin,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import {
  searchGlobalCities,
  type GlobalCitySearchResult,
} from '../services/api.ts';

export interface FeaturedCityOption {
  id: string;
  city: string;
  state: string | null;
  country: string;
}

export const FEATURED_GLOBAL_CITIES: readonly FeaturedCityOption[] = [
  { id: 'bengaluru', city: 'Bengaluru', state: 'Karnataka', country: 'India' },
  { id: 'ballari', city: 'Ballari', state: 'Karnataka', country: 'India' },
  { id: 'tokyo', city: 'Tokyo', state: null, country: 'Japan' },
  { id: 'london', city: 'London', state: 'England', country: 'United Kingdom' },
  { id: 'new-york', city: 'New York', state: 'New York', country: 'United States' },
  { id: 'dubai', city: 'Dubai', state: null, country: 'United Arab Emirates' },
  { id: 'singapore', city: 'Singapore', state: null, country: 'Singapore' },
  { id: 'paris', city: 'Paris', state: 'Île-de-France', country: 'France' },
  { id: 'seoul', city: 'Seoul', state: null, country: 'South Korea' },
  { id: 'mumbai', city: 'Mumbai', state: 'Maharashtra', country: 'India' },
] as const;

interface CityBackgroundExplorerProps {
  open: boolean;
  onClose: () => void;
  activeCity: string | null;
  activeCountry: string | null;
  activeMode: 'default' | 'gps' | 'explorer';
  isLocatingGps: boolean;
  isLoadingPhoto: boolean;
  onSelectCity: (selection: {
    city: string;
    state: string | null;
    country: string;
  }) => void;
  onUseCurrentLocation: () => void;
  onResetDefault: () => void;
}

export function CityBackgroundExplorer({
  open,
  onClose,
  activeCity,
  activeCountry,
  activeMode,
  isLocatingGps,
  isLoadingPhoto,
  onSelectCity,
  onUseCurrentLocation,
  onResetDefault,
}: CityBackgroundExplorerProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<GlobalCitySearchResult[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      searchAbortRef.current?.abort();
      return;
    }

    const trimmed = query.trim();
    if (!trimmed) {
      searchAbortRef.current?.abort();
      setResults([]);
      setSearching(false);
      setSearchError(null);
      setHasSearched(false);
      return;
    }

    if (trimmed.length < 2) {
      searchAbortRef.current?.abort();
      setResults([]);
      setSearching(false);
      setSearchError(null);
      setHasSearched(false);
      return;
    }

    const debounceId = window.setTimeout(() => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      setSearching(true);
      setSearchError(null);

      searchGlobalCities(trimmed, { signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          setResults(res.results);
          setHasSearched(true);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (
            typeof err === 'object' &&
            err !== null &&
            (err as { name?: unknown }).name === 'AbortError'
          ) {
            return;
          }
          setResults([]);
          setHasSearched(true);
          setSearchError(t('landing.cityExplorer.searchError'));
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setSearching(false);
          }
        });
    }, 320);

    return () => {
      window.clearTimeout(debounceId);
    };
  }, [open, query, t]);

  if (!open) return null;

  const isSelected = (city: string, country: string) =>
    Boolean(
      activeCity &&
        activeCountry &&
        activeCity.toLowerCase() === city.toLowerCase() &&
        activeCountry.toLowerCase() === country.toLowerCase()
    );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="city-explorer-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-[#0F1720]/95 border border-white/15 text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-white/10">
          <div className="min-w-0">
            <h2
              id="city-explorer-title"
              className="font-display text-base sm:text-lg font-bold text-white flex items-center gap-2"
            >
              <Globe2 className="w-4 h-4 text-emerald-300 shrink-0" />
              <span className="truncate">{t('landing.cityExplorer.title')}</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-300/90">
              {t('landing.cityExplorer.subtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search Input */}
        <div className="px-5 pt-4 pb-3 space-y-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('landing.cityExplorer.searchPlaceholder')}
              className="w-full pl-9 pr-9 py-2.5 text-sm rounded-xl bg-slate-900/90 border border-white/15 text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/60"
            />
            {searching ? (
              <Loader2 className="w-4 h-4 text-emerald-300 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
            ) : query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label={t('common.clear')}
                className="p-1 text-slate-400 hover:text-white absolute right-2 top-1/2 -translate-y-1/2"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : null}
          </div>

          {query.trim().length === 1 && (
            <p className="text-[11px] text-slate-400">
              {t('landing.cityExplorer.minCharsHint')}
            </p>
          )}
        </div>

        {/* Results / Featured Cities */}
        <div className="px-5 pb-4 overflow-y-auto flex-1 space-y-4">
          {searchError && (
            <div className="p-3 rounded-xl bg-red-950/50 border border-red-400/30 text-xs text-red-100 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-300" />
              <span>{searchError}</span>
            </div>
          )}

          {query.trim().length >= 2 && hasSearched && !searching && !searchError && (
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {t('landing.cityExplorer.searchResultsLabel')}
              </p>
              {results.length === 0 ? (
                <p className="text-xs text-slate-300 py-3">
                  {t('landing.cityExplorer.noResults', { query: query.trim() })}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {results.map((item) => {
                    const selected = isSelected(item.city, item.country);
                    return (
                      <button
                        key={`${item.city}-${item.country}-${item.lat}-${item.lng}`}
                        type="button"
                        disabled={isLoadingPhoto}
                        onClick={() => {
                          onSelectCity({
                            city: item.city,
                            state: item.state,
                            country: item.country,
                          });
                          onClose();
                        }}
                        className={`w-full text-left px-3.5 py-2.5 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
                          selected
                            ? 'bg-[#0F6A52]/40 border-emerald-400/60 text-white'
                            : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-100'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold truncate">
                            {item.city}, {item.country}
                          </p>
                          {item.state && (
                            <p className="text-[11px] text-slate-300/85 truncate">
                              {item.state}
                            </p>
                          )}
                        </div>
                        <MapPin className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Quick-pick global cities */}
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t('landing.cityExplorer.featuredLabel')}
            </p>
            <div className="grid grid-cols-2 gap-2">
              {FEATURED_GLOBAL_CITIES.map((item) => {
                const selected = isSelected(item.city, item.country);
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={isLoadingPhoto}
                    onClick={() => {
                      onSelectCity({
                        city: item.city,
                        state: item.state,
                        country: item.country,
                      });
                      onClose();
                    }}
                    className={`text-left px-3 py-2.5 rounded-xl border transition-colors ${
                      selected
                        ? 'bg-[#0F6A52]/45 border-emerald-400/60 text-white'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-100'
                    }`}
                  >
                    <p className="text-xs sm:text-sm font-semibold truncate">{item.city}</p>
                    <p className="text-[11px] text-slate-300/80 truncate">{item.country}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            {t('landing.cityExplorer.privacyNote')}
          </p>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-white/10 bg-slate-950/40">
          <button
            type="button"
            disabled={isLocatingGps}
            onClick={() => {
              onUseCurrentLocation();
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors disabled:opacity-60"
          >
            {isLocatingGps ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <MapPin className="w-3.5 h-3.5 shrink-0" />
            )}
            {activeMode === 'explorer'
              ? t('landing.cityExplorer.returnToCurrent')
              : t('landing.cityExplorer.useCurrentLocation')}
          </button>

          <button
            type="button"
            disabled={activeMode === 'default' && !activeCity}
            onClick={() => {
              onResetDefault();
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-white/20 text-slate-200 hover:bg-white/10 transition-colors disabled:opacity-40"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            {t('landing.cityExplorer.resetDefault')}
          </button>
        </div>
      </div>
    </div>
  );
}
