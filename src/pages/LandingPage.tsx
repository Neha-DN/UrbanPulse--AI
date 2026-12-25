import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowRight,
  Database,
  ShieldCheck,
  Cpu,
  CheckCircle2,
  AlertCircle,
  Globe2,
  MapPin,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import defaultSmartCityHero from '../assets/images/indian_smart_city_hero_1797696350035.jpg';
import citizenPortalImg from '../assets/images/portal_citizen_1797691008842.jpg';
import workerPortalImg from '../assets/images/portal_worker_1797691009087.jpg';
import adminPortalImg from '../assets/images/portal_admin_1797691010001.jpg';
import {
  fetchCityBackground,
  fetchCityPhotoByName,
  fetchSystemReadiness,
  testDatabaseConnectivity,
} from '../services/api.ts';
import type { SystemReadinessResponse } from '../types/domain.ts';
import { CityBackgroundExplorer } from '../components/CityBackgroundExplorer.tsx';
import { LanguageSelector } from '../components/LanguageSelector.tsx';
import { tWasteClass } from '../i18n/helpers.ts';

const CITIZEN_IMAGE = citizenPortalImg;
const WORKER_IMAGE = workerPortalImg;
const ADMIN_IMAGE = adminPortalImg;

const WASTE_CLASSES = [
  'ORGANIC',
  'PLASTIC',
  'PAPER',
  'METAL',
  'GLASS',
  'TEXTILE',
  'E_WASTE',
  'RESIDUAL',
] as const;

type LocationStatus = 'default' | 'locating' | 'loadingPhoto' | 'resolved' | 'denied' | 'unavailable';
type BackgroundMode = 'default' | 'gps' | 'explorer';

export function LandingPage() {
  const { t } = useTranslation();
  const [readiness, setReadiness] = useState<SystemReadinessResponse | null>(null);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [dbTestResult, setDbTestResult] = useState<{
    status: 'idle' | 'testing' | 'ok' | 'error';
    message?: string;
  }>({ status: 'idle' });

  const cityReqAbortRef = useRef<AbortController | null>(null);
  const cityReqSeqRef = useRef(0);

  const [explorerOpen, setExplorerOpen] = useState(false);
  const [backgroundMode, setBackgroundMode] = useState<BackgroundMode>('default');
  const [locationStatus, setLocationStatus] = useState<LocationStatus>('default');
  const [selectedCity, setSelectedCity] = useState<string | null>(null);
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);
  const [locationLabelOverride, setLocationLabelOverride] = useState<string | null>(null);
  const [locationLabelKey, setLocationLabelKey] = useState<string>('landing.cityExplorer.useCurrentLocation');
  const [statusNoticeKey, setStatusNoticeKey] = useState<string | null>(null);
  const [cityPhotoUrl, setCityPhotoUrl] = useState<string | null>(null);
  const [cityPhotoLoaded, setCityPhotoLoaded] = useState(false);
  const [cityAttribution, setCityAttribution] = useState<string | null>(null);
  const [citySourceUrl, setCitySourceUrl] = useState<string | null>(null);

  const activePlaceLabel =
    selectedCity && selectedCountry
      ? `${selectedCity}, ${selectedCountry}`
      : selectedCity || locationLabelOverride || t(locationLabelKey);

  useEffect(() => {
    return () => {
      cityReqAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    fetchSystemReadiness()
      .then((data) => setReadiness(data))
      .catch((err) =>
        setReadinessError(err instanceof Error ? err.message : t('landing.healthEndpointError'))
      );
  }, [t]);

  const applyPhotoView = (view: {
    city: string | null;
    country: string | null;
    displayName: string | null;
    imageUrl: string | null;
    attribution: string | null;
    sourceUrl: string | null;
  }) => {
    setSelectedCity(view.city);
    setSelectedCountry(view.country);
    setLocationLabelOverride(
      view.city && view.country ? `${view.city}, ${view.country}` : view.displayName || view.city
    );
    if (view.imageUrl) {
      setCityPhotoLoaded(false);
      setCityPhotoUrl(view.imageUrl);
      setCityAttribution(view.attribution);
      setCitySourceUrl(view.sourceUrl);
      setStatusNoticeKey(null);
    } else {
      setCityPhotoUrl(null);
      setCityPhotoLoaded(false);
      setCityAttribution(null);
      setCitySourceUrl(null);
      setStatusNoticeKey('landing.cityExplorer.photoFallbackNotice');
    }
    setLocationStatus('resolved');
  };

  const handleResetDefault = useCallback(() => {
    cityReqSeqRef.current++;
    cityReqAbortRef.current?.abort();
    cityReqAbortRef.current = null;
    setBackgroundMode('default');
    setLocationStatus('default');
    setSelectedCity(null);
    setSelectedCountry(null);
    setLocationLabelOverride(null);
    setLocationLabelKey('landing.cityExplorer.useCurrentLocation');
    setStatusNoticeKey(null);
    setCityPhotoUrl(null);
    setCityPhotoLoaded(false);
    setCityAttribution(null);
    setCitySourceUrl(null);
  }, []);

  const handleSelectExploredCity = useCallback(
    async (selection: { city: string; state: string | null; country: string }) => {
      cityReqAbortRef.current?.abort();
      const controller = new AbortController();
      cityReqAbortRef.current = controller;
      const seq = ++cityReqSeqRef.current;

      setBackgroundMode('explorer');
      setLocationStatus('loadingPhoto');
      setSelectedCity(selection.city);
      setSelectedCountry(selection.country);
      setLocationLabelOverride(`${selection.city}, ${selection.country}`);
      setStatusNoticeKey(null);
      setCityPhotoLoaded(false);

      try {
        const view = await fetchCityPhotoByName({
          city: selection.city,
          state: selection.state,
          country: selection.country,
          signal: controller.signal,
        });
        if (seq !== cityReqSeqRef.current || controller.signal.aborted) return;
        applyPhotoView({
          city: view.city ?? selection.city,
          country: view.country ?? selection.country,
          displayName: view.displayName ?? `${selection.city}, ${selection.country}`,
          imageUrl: view.imageUrl,
          attribution: view.attribution,
          sourceUrl: view.sourceUrl,
        });
      } catch (err) {
        if (seq !== cityReqSeqRef.current || controller.signal.aborted) return;
        if (
          typeof err === 'object' &&
          err !== null &&
          (err as { name?: unknown }).name === 'AbortError'
        ) {
          return;
        }
        setCityPhotoUrl(null);
        setCityPhotoLoaded(false);
        setCityAttribution(null);
        setCitySourceUrl(null);
        setLocationStatus('unavailable');
        setStatusNoticeKey('landing.cityExplorer.photoFallbackNotice');
      }
    },
    []
  );

  const loadCityFromCoords = useCallback(async (lat: number, lng: number) => {
    cityReqAbortRef.current?.abort();
    const controller = new AbortController();
    cityReqAbortRef.current = controller;
    const seq = ++cityReqSeqRef.current;

    try {
      const view = await fetchCityBackground(lat, lng, { signal: controller.signal });
      if (seq !== cityReqSeqRef.current || controller.signal.aborted) return;
      if (!view.city) {
        setSelectedCity(null);
        setSelectedCountry(null);
        setLocationLabelOverride(null);
        setLocationLabelKey('landing.locationDetectedNoCity');
        setCityPhotoUrl(null);
        setCityPhotoLoaded(false);
        setCityAttribution(null);
        setCitySourceUrl(null);
        setStatusNoticeKey('landing.cityExplorer.photoFallbackNotice');
        setLocationStatus('resolved');
        return;
      }
      applyPhotoView(view);
    } catch (err) {
      if (seq !== cityReqSeqRef.current || controller.signal.aborted) return;
      if (
        typeof err === 'object' &&
        err !== null &&
        (err as { name?: unknown }).name === 'AbortError'
      ) {
        return;
      }
      setCityPhotoUrl(null);
      setCityPhotoLoaded(false);
      setCityAttribution(null);
      setCitySourceUrl(null);
      setSelectedCity(null);
      setSelectedCountry(null);
      setLocationLabelOverride(null);
      setLocationLabelKey('landing.geocodingUnavailable');
      setStatusNoticeKey('landing.geocodingUnavailable');
      setLocationStatus('unavailable');
    }
  }, []);

  // Privacy guarantee: GPS is requested ONLY when the user explicitly clicks "Use My Current Location".
  // Precise GPS coordinates are never stored in localStorage or PostgreSQL for this background feature.
  const handleRequestLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setBackgroundMode('default');
      setLocationStatus('unavailable');
      setSelectedCity(null);
      setSelectedCountry(null);
      setLocationLabelOverride(null);
      setLocationLabelKey('landing.geolocationUnavailable');
      setStatusNoticeKey('landing.geolocationUnavailable');
      return;
    }
    cityReqAbortRef.current?.abort();
    setBackgroundMode('gps');
    setLocationStatus('locating');
    setSelectedCity(null);
    setSelectedCountry(null);
    setLocationLabelOverride(null);
    setLocationLabelKey('landing.requestingLocation');
    setStatusNoticeKey(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void loadCityFromCoords(pos.coords.latitude, pos.coords.longitude);
      },
      (err) => {
        setBackgroundMode('default');
        setCityPhotoUrl(null);
        setCityPhotoLoaded(false);
        setCityAttribution(null);
        setCitySourceUrl(null);
        setSelectedCity(null);
        setSelectedCountry(null);
        setLocationLabelOverride(null);
        if (err.code === err.PERMISSION_DENIED) {
          setLocationStatus('denied');
          setLocationLabelKey('landing.locationDenied');
          setStatusNoticeKey('landing.locationDenied');
        } else {
          setLocationStatus('unavailable');
          setLocationLabelKey('landing.locationUnavailable');
          setStatusNoticeKey('landing.locationUnavailable');
        }
      },
      { timeout: 10000, maximumAge: 300000 }
    );
  }, [loadCityFromCoords]);

  const handleDbTest = async () => {
    setDbTestResult({ status: 'testing' });
    try {
      const res = await testDatabaseConnectivity();
      setDbTestResult({ status: 'ok', message: `${res.message} (${res.mode})` });
    } catch (err) {
      setDbTestResult({
        status: 'error',
        message: err instanceof Error ? err.message : t('landing.dbCheckFailed'),
      });
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8F9] dark:bg-[#0B1117] text-slate-900 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 h-16 bg-white/95 dark:bg-[#0B1117]/95 backdrop-blur-sm border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4 sm:gap-8">
          <Link
            to="/"
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            {t('common.appName')}
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a href="#capabilities" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {t('landing.navPlatform')}
            </a>
            <a href="#portals" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {t('landing.navPortals')}
            </a>
            <a href="#waste-framework" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {t('landing.navWasteModel')}
            </a>
            <a href="#readiness" className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {t('landing.navReadiness')}
            </a>
          </nav>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <LanguageSelector variant="compact" className="sm:hidden" />
            <LanguageSelector variant="default" className="hidden sm:block" />
            <Link
              to="/auth"
              className="px-4 py-2 text-sm font-medium rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors whitespace-nowrap shrink-0"
            >
              {t('common.signIn')}
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section with Dynamic Geolocation City Photograph + Reliable Bundled Fallback */}
      <section className="relative min-h-[590px] flex items-end overflow-hidden bg-slate-950">
        <img
          src={defaultSmartCityHero}
          alt={t('landing.heroImgAlt')}
          className="absolute inset-0 w-full h-full object-cover"
        />

        {cityPhotoUrl && (
          <img
            key={cityPhotoUrl}
            src={cityPhotoUrl}
            alt={t('landing.cityImgAlt', { city: activePlaceLabel })}
            referrerPolicy="no-referrer"
            onLoad={() => setCityPhotoLoaded(true)}
            onError={() => {
              setCityPhotoUrl(null);
              setCityPhotoLoaded(false);
              setCityAttribution(null);
              setCitySourceUrl(null);
              setStatusNoticeKey('landing.cityExplorer.photoFallbackNotice');
            }}
            className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-700 ${
              cityPhotoLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}

        <div
          className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/55 to-slate-950/25"
          aria-hidden="true"
        />
        <div
          className="absolute inset-0 bg-gradient-to-r from-slate-950/65 via-slate-950/25 to-transparent"
          aria-hidden="true"
        />

        <div className="relative z-10 max-w-7xl mx-auto w-full px-6 py-16 sm:py-24">
          <div className="max-w-2xl">
            <p className="text-sm font-medium text-emerald-200 tracking-wide">
              {t('landing.heroKicker')}
            </p>
            <h1 className="mt-3 font-display text-[clamp(2rem,4vw,3.5rem)] font-bold leading-[1.12] tracking-tight text-white">
              {t('landing.heroTitle')}
            </h1>
            <p className="mt-5 text-base sm:text-lg text-slate-200 leading-relaxed max-w-xl">
              {t('landing.heroSubtitle')}
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3 sm:gap-4">
              <Link
                to="/citizen"
                className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors whitespace-nowrap shrink-0"
              >
                {t('landing.reportAnIssue')}
                <ArrowRight className="w-4 h-4" />
              </Link>
              <a
                href="#portals"
                className="text-sm font-medium text-white underline underline-offset-4 hover:text-emerald-200 transition-colors whitespace-nowrap shrink-0"
              >
                {t('landing.explorePlatform')}
              </a>
            </div>

            {/* Dual Background Location Controls */}
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleRequestLocation}
                disabled={locationStatus === 'locating'}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-slate-950/55 hover:bg-slate-950/80 border border-white/20 text-slate-100 backdrop-blur-sm transition-colors max-w-full"
              >
                {locationStatus === 'locating' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <MapPin className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                )}
                <span className="truncate">
                  {locationStatus === 'locating'
                    ? t('landing.requestingLocation')
                    : backgroundMode === 'explorer'
                    ? t('landing.cityExplorer.returnToCurrent')
                    : t('landing.cityExplorer.useCurrentLocation')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setExplorerOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-slate-950/55 hover:bg-slate-950/80 border border-white/20 text-slate-100 backdrop-blur-sm transition-colors max-w-full"
              >
                <Globe2 className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                <span className="truncate">{t('landing.cityExplorer.exploreButton')}</span>
              </button>

              {backgroundMode !== 'default' && (
                <button
                  type="button"
                  onClick={handleResetDefault}
                  className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-lg bg-slate-950/40 hover:bg-slate-950/75 border border-white/15 text-slate-200 backdrop-blur-sm transition-colors"
                  title={t('landing.cityExplorer.resetDefault')}
                >
                  <RotateCcw className="w-3 h-3 shrink-0" />
                  <span>{t('landing.cityExplorer.resetShort')}</span>
                </button>
              )}
            </div>

            {/* Selected City / Loading / Fallback Status Line */}
            {(selectedCity || locationStatus === 'loadingPhoto' || statusNoticeKey) && (
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-200/95">
                {(selectedCity || locationStatus === 'loadingPhoto') && (
                  <span className="inline-flex items-center gap-1.5">
                    {locationStatus === 'loadingPhoto' ? (
                      <RefreshCw className="w-3 h-3 animate-spin text-emerald-300 shrink-0" />
                    ) : (
                      <MapPin className="w-3 h-3 text-emerald-300 shrink-0" />
                    )}
                    <strong className="font-semibold text-white">{activePlaceLabel}</strong>
                    {locationStatus === 'loadingPhoto' && (
                      <span className="text-slate-300">
                        · {t('landing.cityExplorer.loadingPhoto')}
                      </span>
                    )}
                  </span>
                )}
                {statusNoticeKey && (
                  <span className="text-amber-200/95">{t(statusNoticeKey)}</span>
                )}
              </div>
            )}
          </div>

          {cityPhotoLoaded && cityAttribution && (
            <div className="mt-8 sm:mt-0 sm:absolute sm:bottom-5 sm:right-6 text-[11px] text-slate-300/85">
              {citySourceUrl ? (
                <a
                  href={citySourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white underline underline-offset-2"
                >
                  {cityAttribution}
                </a>
              ) : (
                <span>{cityAttribution}</span>
              )}
            </div>
          )}
        </div>

        <CityBackgroundExplorer
          open={explorerOpen}
          onClose={() => setExplorerOpen(false)}
          activeCity={selectedCity}
          activeCountry={selectedCountry}
          activeMode={backgroundMode}
          isLocatingGps={locationStatus === 'locating'}
          isLoadingPhoto={locationStatus === 'loadingPhoto'}
          onSelectCity={(sel) => {
            void handleSelectExploredCity(sel);
          }}
          onUseCurrentLocation={handleRequestLocation}
          onResetDefault={handleResetDefault}
        />
      </section>

      {/* Quiet Architecture Metrics Band */}
      <section className="bg-white dark:bg-[#111A22] border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-6 py-8 grid grid-cols-2 md:grid-cols-4 gap-8">
          <div>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {readiness?.schemaTableCount ?? '—'}
            </p>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('landing.metricEntities')}
            </p>
          </div>
          <div>
            <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              3
            </p>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('landing.metricPortals')}
            </p>
          </div>
          <div>
            <p className="font-mono text-xl sm:text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {t('landing.metricWasteVal')}
            </p>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('landing.metricWasteLabel')}
            </p>
          </div>
          <div>
            <p className="font-mono text-xl sm:text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {t('landing.metricSlaVal')}
            </p>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('landing.metricSlaLabel')}
            </p>
          </div>
        </div>
      </section>

      {/* Core Capabilities */}
      <section id="capabilities" className="max-w-7xl mx-auto px-6 py-20">
        <div className="max-w-2xl">
          <p className="text-sm font-medium text-[#0F6A52] dark:text-emerald-400">
            {t('landing.capKicker')}
          </p>
          <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {t('landing.capTitle')}
          </h2>
          <p className="mt-3 text-slate-600 dark:text-slate-400 leading-relaxed">
            {t('landing.capSubtitle')}
          </p>
        </div>

        <div className="mt-12 grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="md:col-span-2 bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-8">
            <p className="font-mono text-xs text-slate-500 dark:text-slate-400">{t('landing.cap1Tag')}</p>
            <h3 className="mt-2 font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
              {t('landing.cap1Title')}
            </h3>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
              {t('landing.cap1Body')}
            </p>
          </div>

          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-8">
            <p className="font-mono text-xs text-slate-500 dark:text-slate-400">{t('landing.cap2Tag')}</p>
            <h3 className="mt-2 font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
              {t('landing.cap2Title')}
            </h3>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('landing.cap2Body')}
            </p>
          </div>

          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-8">
            <p className="font-mono text-xs text-slate-500 dark:text-slate-400">{t('landing.cap3Tag')}</p>
            <h3 className="mt-2 font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
              {t('landing.cap3Title')}
            </h3>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('landing.cap3Body')}
            </p>
          </div>

          <div className="md:col-span-2 bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-8">
            <p className="font-mono text-xs text-slate-500 dark:text-slate-400">{t('landing.cap4Tag')}</p>
            <h3 className="mt-2 font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
              {t('landing.cap4Title')}
            </h3>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
              {t('landing.cap4Body')}
            </p>
          </div>
        </div>
      </section>

      {/* Role Portal Entry Cards */}
      <section id="portals" className="bg-white dark:bg-[#111A22] border-y border-slate-200 dark:border-slate-800 py-20">
        <div className="max-w-7xl mx-auto px-6">
          <div className="max-w-2xl">
            <p className="text-sm font-medium text-[#0F6A52] dark:text-emerald-400">
              {t('landing.portalsKicker')}
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {t('landing.portalsTitle')}
            </h2>
            <p className="mt-3 text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('landing.portalsSubtitle')}
            </p>
          </div>

          <div className="mt-12 grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              {
                title: t('nav.citizenPortal'),
                subtitle: t('landing.portalCitizenSub'),
                description: t('landing.portalCitizenDesc'),
                image: CITIZEN_IMAGE,
                alt: t('nav.citizenPortal'),
                to: '/citizen',
                action: t('landing.portalCitizenAction'),
              },
              {
                title: t('nav.workerPortal'),
                subtitle: t('landing.portalWorkerSub'),
                description: t('landing.portalWorkerDesc'),
                image: WORKER_IMAGE,
                alt: t('nav.workerPortal'),
                to: '/worker',
                action: t('landing.portalWorkerAction'),
              },
              {
                title: t('nav.adminPortal'),
                subtitle: t('landing.portalAdminSub'),
                description: t('landing.portalAdminDesc'),
                image: ADMIN_IMAGE,
                alt: t('nav.adminPortal'),
                to: '/admin',
                action: t('landing.portalAdminAction'),
              },
            ].map((portal) => (
              <article
                key={portal.to}
                className="flex flex-col bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
              >
                <div className="relative h-52 bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <img
                    src={portal.image}
                    alt={portal.alt}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="flex-1 p-6 flex flex-col">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {portal.subtitle}
                  </p>
                  <h3 className="mt-1 font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
                    {portal.title}
                  </h3>
                  <p className="mt-2.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed flex-1">
                    {portal.description}
                  </p>
                  <Link
                    to={portal.to}
                    className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline underline-offset-4"
                  >
                    {portal.action}
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Waste 8-Class Specification Compatibility */}
      <section id="waste-framework" className="max-w-7xl mx-auto px-6 py-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          <div className="lg:col-span-5">
            <p className="text-sm font-medium text-[#0F6A52] dark:text-emerald-400">
              {t('landing.wasteKicker')}
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {t('landing.wasteTitle')}
            </h2>
            <p className="mt-4 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t('landing.wasteBody')}
            </p>
          </div>
          <div className="lg:col-span-7 bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-4">
              {t('landing.wasteEnumLabel')}
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {WASTE_CLASSES.map((cls, idx) => (
                <div
                  key={cls}
                  className="px-3.5 py-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800"
                >
                  <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                    0{idx + 1}
                  </p>
                  <p className="mt-0.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {tWasteClass(t, cls)}
                  </p>
                </div>
              ))}
            </div>
            <p className="mt-5 text-xs text-slate-500 dark:text-slate-400 border-t border-slate-200 dark:border-slate-800 pt-4">
              {t('landing.wasteConstraint')}
            </p>
          </div>
        </div>
      </section>

      {/* Honest Environment Readiness Panel */}
      <section id="readiness" className="max-w-7xl mx-auto px-6 pb-24">
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
                {t('landing.readinessTitle')}
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                {t('landing.readinessSubtitle')}
              </p>
            </div>
            <button
              type="button"
              onClick={handleDbTest}
              disabled={dbTestResult.status === 'testing'}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Database className="w-4 h-4" />
              {dbTestResult.status === 'testing' ? t('common.testing') : t('landing.testPostgres')}
            </button>
          </div>

          {readinessError && (
            <p className="mt-4 text-sm text-red-700 dark:text-red-400">{readinessError}</p>
          )}

          {dbTestResult.status !== 'idle' && dbTestResult.message && (
            <div
              className={`mt-4 px-4 py-3 rounded-lg border text-sm flex items-start gap-2.5 ${
                dbTestResult.status === 'ok'
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                  : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
              }`}
            >
              {dbTestResult.status === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{dbTestResult.message}</span>
            </div>
          )}

          <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Database className="w-4 h-4 text-slate-500" />
                {t('landing.postgresConnection')}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {readiness
                  ? readiness.database.configured
                    ? t('landing.configuredMode', { mode: readiness.database.mode })
                    : t('landing.notConfiguredMode', { mode: readiness.database.mode })
                  : t('common.checking')}
              </p>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <ShieldCheck className="w-4 h-4 text-slate-500" />
                {t('landing.authIdentity')}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {readiness
                  ? t('landing.authSummary', {
                      project: readiness.auth.firebaseProjectId,
                      google: readiness.auth.googleAuthClientConfigured
                        ? t('landing.keyConfigured')
                        : t('landing.keyPending'),
                      jwt: readiness.auth.jwtSecretConfigured
                        ? t('landing.keyConfigured')
                        : t('landing.keyEphemeral'),
                    })
                  : t('common.checking')}
              </p>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Cpu className="w-4 h-4 text-slate-500" />
                {t('landing.cvModels')}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {readiness
                  ? t('landing.modelsSummary', {
                      ready: readiness.models.filter((m) => m.status === 'AVAILABLE').length,
                      total: readiness.models.length,
                    })
                  : t('common.checking')}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A22]">
        <div className="max-w-7xl mx-auto px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-slate-500 dark:text-slate-400">
          <p>{t('landing.footerText')}</p>
          <div className="flex flex-wrap items-center justify-center gap-5">
            <Link to="/citizen" className="hover:text-slate-900 dark:hover:text-white">
              {t('common.citizen')}
            </Link>
            <Link to="/worker" className="hover:text-slate-900 dark:hover:text-white">
              {t('common.worker')}
            </Link>
            <Link to="/admin" className="hover:text-slate-900 dark:hover:text-white">
              {t('common.admin')}
            </Link>
            <Link to="/auth" className="hover:text-slate-900 dark:hover:text-white">
              {t('common.signIn')}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
