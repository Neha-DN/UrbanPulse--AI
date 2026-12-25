import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  LocateFixed,
  MapPin,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { CityMap, formatLocationSource, type LocationSourceType } from '../../components/CityMap.tsx';
import { ImageEvidenceInput } from '../../components/ImageEvidenceInput.tsx';
import { useLocalizedAiTexts } from '../../hooks/useLocalizedAiText.ts';
import { normalizeLanguage } from '../../i18n/config.ts';
import {
  tCategory,
  tDepartment,
  tPriority,
  tPriorityFactor,
  tSeverity,
} from '../../i18n/helpers.ts';
import {
  requestCivicAiDetection,
  reverseGeocodeCoords,
  searchAddresses,
  submitComplaint,
  type AddressSearchResult,
  type CivicImageAnalysisResponse,
  type UploadedImageMeta,
} from '../../services/api.ts';
import type { ComplaintCategory, PriorityLevel } from '../../types/domain.ts';

const CATEGORY_OPTIONS: ComplaintCategory[] = [
  'GARBAGE',
  'POTHOLE_ROAD_DAMAGE',
  'BLOCKED_DRAINAGE',
  'WATERLOGGING',
  'OTHER',
];

const SEVERITY_BADGE_CLASSES: Record<PriorityLevel, string> = {
  LOW: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  MEDIUM: 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300',
  HIGH: 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
  CRITICAL: 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300',
};

export function ReportIssuePage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t, i18n } = useTranslation();
  const activeLanguage = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language);
  const pendingIdempotencyKeyRef = useRef<string | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);
  const aiSeqRef = useRef(0);
  const photoSeqRef = useRef(0);
  const startedPhotoSeqRef = useRef(-1);
  const lastOptimizedFileRef = useRef<File | null>(null);
  const titleManuallyEditedRef = useRef(false);
  const descManuallyEditedRef = useRef(false);
  const [category, setCategory] = useState<ComplaintCategory>('GARBAGE');
  const [customCategoryLabel, setCustomCategoryLabel] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [addressText, setAddressText] = useState('');
  const [wardOrZone, setWardOrZone] = useState('');
  const [safetyHazard, setSafetyHazard] = useState(false);
  const [roadObstruction, setRoadObstruction] = useState(false);
  const [coords, setCoords] = useState<[number, number] | null>(null);
  const [latInput, setLatInput] = useState('');
  const [lngInput, setLngInput] = useState('');
  const [locationSource, setLocationSource] = useState<LocationSourceType | null>(null);
  const [accuracyMeters, setAccuracyMeters] = useState<number | null>(null);
  const [focusZoom, setFocusZoom] = useState<number | null>(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [reverseLoading, setReverseLoading] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [addressAutoFilled, setAddressAutoFilled] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<AddressSearchResult[]>([]);
  const [searchEmpty, setSearchEmpty] = useState(false);
  const [uploadedImage, setUploadedImage] = useState<UploadedImageMeta | null>(null);

  const [aiResult, setAiResult] = useState<CivicImageAnalysisResponse | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [manualOverrideActive, setManualOverrideActive] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{
    trackingCode: string;
    priority: string;
    targetHours: number;
    factors: string[];
  } | null>(null);

  // Reactively localize displayed AI result text when the user switches languages
  // without re-running Gemini Vision and without touching user-entered form fields.
  const localizedAi = useLocalizedAiTexts({
    texts: aiResult
      ? [
          aiResult.explanation ?? '',
          aiResult.suggested_title ?? '',
          aiResult.description ?? aiResult.explanation ?? '',
        ]
      : [],
    sourceLanguage: aiResult?.sourceLanguage ?? aiResult?.language ?? 'en',
    targetLanguage: activeLanguage,
    enabled: Boolean(aiResult),
  });
  const displayedAiExplanation = localizedAi.texts[0] || aiResult?.explanation || '';
  const displayedAiTitle = localizedAi.texts[1] || aiResult?.suggested_title || '';
  const displayedAiDescription =
    localizedAi.texts[2] || aiResult?.description || aiResult?.explanation || '';

  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort();
    };
  }, []);

  const syncCoordInputs = (lat: number, lng: number) => {
    setLatInput(lat.toFixed(6));
    setLngInput(lng.toFixed(6));
  };

  const lookupAddressForCoords = async (lat: number, lng: number, replaceAutoFilled: boolean) => {
    setReverseLoading(true);
    try {
      const geo = await reverseGeocodeCoords(lat, lng);
      if (geo.displayName && (replaceAutoFilled || !addressText.trim() || addressAutoFilled)) {
        setAddressText(geo.displayName.slice(0, 300));
        setAddressAutoFilled(true);
      }
      if (geo.wardOrSuburb && !wardOrZone.trim()) {
        setWardOrZone(geo.wardOrSuburb.slice(0, 120));
      }
    } catch {
      // Non-fatal: exact coordinates remain untouched even if reverse geocoding is unavailable.
    } finally {
      setReverseLoading(false);
    }
  };

  const handleUseGps = () => {
    setLocationError(null);
    setError(null);

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationError(t('ui.evidence.geoNotSupported'));
      return;
    }

    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsLoading(false);
        const rawLat = pos.coords.latitude;
        const rawLng = pos.coords.longitude;
        if (
          !Number.isFinite(rawLat) ||
          !Number.isFinite(rawLng) ||
          rawLat < -90 ||
          rawLat > 90 ||
          rawLng < -180 ||
          rawLng > 180
        ) {
          setLocationError(t('ui.evidence.geoInvalid'));
          return;
        }
        const lat = Math.round(rawLat * 1e6) / 1e6;
        const lng = Math.round(rawLng * 1e6) / 1e6;
        const accuracy =
          typeof pos.coords.accuracy === 'number' &&
          Number.isFinite(pos.coords.accuracy) &&
          pos.coords.accuracy > 0
            ? Math.round(pos.coords.accuracy * 10) / 10
            : null;

        setCoords([lat, lng]);
        syncCoordInputs(lat, lng);
        setAccuracyMeters(accuracy);
        setLocationSource('GPS');
        setFocusZoom(17);
        setSearchResults([]);
        setSearchEmpty(false);
        void lookupAddressForCoords(lat, lng, true);
      },
      (geoErr) => {
        setGpsLoading(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setLocationError(t('ui.evidence.geoDenied'));
        } else if (geoErr.code === geoErr.POSITION_UNAVAILABLE) {
          setLocationError(t('ui.evidence.geoUnavailable'));
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setLocationError(t('ui.evidence.geoTimeout'));
        } else {
          setLocationError(t('ui.evidence.geoError'));
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 20000,
        maximumAge: 0,
      }
    );
  };

  const handleAddressSearch = async () => {
    const q = searchQuery.trim();
    setLocationError(null);
    setSearchEmpty(false);
    if (q.length < 3) {
      setLocationError(t('ui.evidence.searchMinChars'));
      return;
    }
    setSearchBusy(true);
    try {
      const res = await searchAddresses(q);
      setSearchResults(res.results);
      setSearchEmpty(res.results.length === 0);
    } catch (err) {
      setSearchResults([]);
      setLocationError(
        err instanceof Error
          ? err.message
          : t('ui.evidence.geoError')
      );
    } finally {
      setSearchBusy(false);
    }
  };

  const handleSelectSearchResult = (item: AddressSearchResult) => {
    setLocationError(null);
    setCoords([item.lat, item.lng]);
    syncCoordInputs(item.lat, item.lng);
    setAccuracyMeters(null);
    setLocationSource('SEARCH');
    setFocusZoom(16);
    setAddressText(item.displayName.slice(0, 300));
    setAddressAutoFilled(true);
    if (item.wardOrSuburb && !wardOrZone.trim()) {
      setWardOrZone(item.wardOrSuburb.slice(0, 120));
    }
    setSearchResults([]);
    setSearchEmpty(false);
  };

  const handleManualMapPick = (lat: number, lng: number) => {
    setLocationError(null);
    setCoords([lat, lng]);
    syncCoordInputs(lat, lng);
    setAccuracyMeters(null);
    setLocationSource('MANUAL_MAP');
    setFocusZoom(null);
    void lookupAddressForCoords(lat, lng, false);
  };

  const handleManualCoordEdit = (nextLatStr: string, nextLngStr: string) => {
    setLatInput(nextLatStr);
    setLngInput(nextLngStr);
    setAccuracyMeters(null);
    if (!nextLatStr.trim() || !nextLngStr.trim()) {
      setCoords(null);
      setLocationSource(null);
      return;
    }
    const parsedLat = Number(nextLatStr);
    const parsedLng = Number(nextLngStr);
    if (
      Number.isFinite(parsedLat) &&
      Number.isFinite(parsedLng) &&
      parsedLat >= -90 &&
      parsedLat <= 90 &&
      parsedLng >= -180 &&
      parsedLng <= 180
    ) {
      setCoords([Math.round(parsedLat * 1e6) / 1e6, Math.round(parsedLng * 1e6) / 1e6]);
      setLocationSource('MANUAL_MAP');
      setFocusZoom(null);
      setLocationError(null);
    }
  };

  const handleClearLocation = () => {
    setCoords(null);
    setLatInput('');
    setLngInput('');
    setAccuracyMeters(null);
    setLocationSource(null);
    setFocusZoom(null);
    setLocationError(null);
    setSearchResults([]);
    setSearchEmpty(false);
    if (addressAutoFilled) {
      setAddressText('');
      setAddressAutoFilled(false);
    }
  };

  const applyAiSuggestion = (
    res: CivicImageAnalysisResponse,
    forceText = false,
    localizedText?: { title?: string; description?: string }
  ) => {
    if (res.predicted_category) {
      setCategory(res.predicted_category);
      setManualOverrideActive(false);
    }
    const nextTitle = localizedText?.title || res.suggested_title || '';
    const nextDesc = localizedText?.description || res.description || '';
    if (nextTitle && (forceText || (!title.trim() && !titleManuallyEditedRef.current))) {
      setTitle(nextTitle);
      if (forceText) titleManuallyEditedRef.current = false;
    }
    if (nextDesc && (forceText || (!description.trim() && !descManuallyEditedRef.current))) {
      setDescription(nextDesc);
      if (forceText) descManuallyEditedRef.current = false;
    }
  };

  const runAiAnalysis = async (source: { storageKey?: string; file?: File; bypassCache?: boolean }) => {
    // Abort any previous in-flight analysis so stale results can never overwrite newer photos
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    const seq = ++aiSeqRef.current;

    setAiBusy(true);
    setAiError(null);
    setAiResult(null);
    try {
      const res = await requestCivicAiDetection({
        storageKey: source.storageKey,
        file: source.file,
        language: activeLanguage,
        bypassCache: source.bypassCache,
        signal: controller.signal,
      });
      if (seq !== aiSeqRef.current || controller.signal.aborted) return;
      setAiResult(res);
      if (res.status === 'COMPLETED' && res.predicted_category) {
        applyAiSuggestion(res, false);
      }
    } catch (err) {
      if (seq !== aiSeqRef.current || controller.signal.aborted) return;
      if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError') {
        return;
      }
      setAiError(
        err instanceof Error
          ? err.message
          : t('ui.messages.aiAnalysisRetryFallback')
      );
    } finally {
      if (seq === aiSeqRef.current) {
        setAiBusy(false);
      }
    }
  };

  const handleFileSelected = () => {
    photoSeqRef.current++;
    startedPhotoSeqRef.current = -1;
    lastOptimizedFileRef.current = null;
    aiSeqRef.current++;
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setAiBusy(false);
    setUploadedImage(null);
    setAiResult(null);
    setAiError(null);
    setManualOverrideActive(false);
  };

  const handleOptimizedFileReady = (file: File) => {
    lastOptimizedFileRef.current = file;
    if (isShellPreview) return;
    startedPhotoSeqRef.current = photoSeqRef.current;
    setManualOverrideActive(false);
    void runAiAnalysis({ file });
  };

  const handleImageUploaded = (meta: UploadedImageMeta) => {
    setUploadedImage(meta);
    if (
      !isShellPreview &&
      meta.storageKey &&
      startedPhotoSeqRef.current !== photoSeqRef.current
    ) {
      startedPhotoSeqRef.current = photoSeqRef.current;
      setManualOverrideActive(false);
      void runAiAnalysis({ storageKey: meta.storageKey });
    }
  };

  const handleImageCleared = () => {
    photoSeqRef.current++;
    startedPhotoSeqRef.current = -1;
    lastOptimizedFileRef.current = null;
    aiSeqRef.current++;
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setAiBusy(false);
    setUploadedImage(null);
    setAiResult(null);
    setAiError(null);
    setManualOverrideActive(false);
  };

  const triggerManualAiAnalysis = () => {
    if (aiBusy || isShellPreview) return;
    if (uploadedImage?.storageKey) {
      void runAiAnalysis({ storageKey: uploadedImage.storageKey, bypassCache: true });
      return;
    }
    if (lastOptimizedFileRef.current) {
      void runAiAnalysis({ file: lastOptimizedFileRef.current, bypassCache: true });
      return;
    }
    setAiError(t('citizen.analyzeImageFirst'));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (isShellPreview) {
      setError(t('ui.evidence.signInToSubmit'));
      return;
    }

    if (
      !coords ||
      !locationSource ||
      !Number.isFinite(coords[0]) ||
      !Number.isFinite(coords[1]) ||
      coords[0] < -90 ||
      coords[0] > 90 ||
      coords[1] < -180 ||
      coords[1] > 180
    ) {
      setLocationError(t('ui.evidence.selectLocationFirst'));
      setError(t('ui.evidence.selectLocationFirst'));
      return;
    }

    setSubmitting(true);
    try {
      if (!pendingIdempotencyKeyRef.current) {
        pendingIdempotencyKeyRef.current =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? `cmp-${crypto.randomUUID()}`
            : `cmp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      const idempotencyKey = pendingIdempotencyKeyRef.current;
      const res = await submitComplaint({
        category,
        customCategoryLabel: category === 'OTHER' ? customCategoryLabel.trim() : undefined,
        title: title.trim(),
        description: description.trim(),
        latitude: coords[0],
        longitude: coords[1],
        addressText: addressText.trim() || undefined,
        wardOrZone: wardOrZone.trim() || undefined,
        locationSource,
        locationAccuracyMeters: locationSource === 'GPS' ? accuracyMeters : null,
        safetyHazard,
        roadObstruction,
        idempotencyKey,
        images: uploadedImage ? [uploadedImage] : [],
        aiAnalysis:
          aiResult && (aiResult.status === 'COMPLETED' || aiResult.status === 'UNCERTAIN')
            ? {
                status: aiResult.status,
                modelName: aiResult.modelName ?? 'Gemini Vision (gemini-helium)',
                predictedCategory: aiResult.predicted_category,
                severity: aiResult.severity ?? null,
                confidence: aiResult.confidence,
                description: aiResult.description ?? aiResult.explanation,
                suggestedPriority: aiResult.suggested_priority ?? null,
                recommendedDepartment: aiResult.recommended_department ?? null,
                uncertain: Boolean(aiResult.uncertain),
              }
            : null,
      });

      setSuccess({
        trackingCode: res.complaint.trackingCode,
        priority: res.priorityEvaluation.priority,
        targetHours: res.targetHours,
        factors: res.priorityEvaluation.factors,
      });
      pendingIdempotencyKeyRef.current = null;
      titleManuallyEditedRef.current = false;
      descManuallyEditedRef.current = false;
      setTitle('');
      setDescription('');
      setAddressText('');
      setAddressAutoFilled(false);
      setCustomCategoryLabel('');
      setSearchQuery('');
      handleClearLocation();
      handleImageCleared();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.submitComplaintFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
          {t('citizen.reportTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('citizen.reportSubtitle')}
        </p>
      </div>

      {success && (
        <div className="p-5 rounded-xl bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 space-y-2">
          <div className="flex items-center gap-2 font-semibold text-emerald-900 dark:text-emerald-200">
            <CheckCircle2 className="w-5 h-5" />
            {t('citizen.submitSuccess')}: <span className="font-mono">{success.trackingCode}</span>
          </div>
          <p className="text-sm text-emerald-800 dark:text-emerald-300">
            {t('ui.evidence.computedPriorityLine', {
              priority: tPriority(t, success.priority),
              hours: success.targetHours,
            })}
          </p>
          <ul className="text-xs text-emerald-800/90 dark:text-emerald-300/90 list-disc pl-5 space-y-0.5">
            {success.factors.map((f) => (
              <li key={f}>{tPriorityFactor(t, f)}</li>
            ))}
          </ul>
          <Link
            to="/citizen/complaints"
            className="inline-block pt-1 text-xs font-semibold text-[#0F6A52] dark:text-emerald-300 underline underline-offset-2"
          >
            {t('ui.evidence.trackInMyComplaints')}
          </Link>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          {/* Primary photo upload + automatic AI analysis */}
          <div className="space-y-4 pb-5 border-b border-slate-200 dark:border-slate-800">
            <ImageEvidenceInput
              label={t('ui.evidence.uploadAndAnalyzeLabel')}
              current={uploadedImage}
              onFileSelected={handleFileSelected}
              onOptimizedFileReady={handleOptimizedFileReady}
              onUploaded={handleImageUploaded}
              onCleared={handleImageCleared}
            />

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={triggerManualAiAnalysis}
                disabled={
                  aiBusy ||
                  isShellPreview ||
                  (!uploadedImage && !lastOptimizedFileRef.current)
                }
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors disabled:opacity-50"
              >
                {aiBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : aiResult || aiError ? (
                  <RefreshCw className="w-3.5 h-3.5" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {aiBusy
                  ? t('citizen.analyzing')
                  : aiError
                  ? t('ui.evidence.retryAnalysis')
                  : aiResult
                  ? t('ui.evidence.reanalyzeWithAi')
                  : t('citizen.analyzeWithAi')}
              </button>
              {!uploadedImage && !lastOptimizedFileRef.current && !aiBusy && !aiResult && (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {t('ui.evidence.autoAnalyzeHint')}
                </span>
              )}
            </div>

            {aiError && (
              <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{aiError} {t('ui.evidence.manualCategoryNotice')}</span>
                </div>
                {(uploadedImage || lastOptimizedFileRef.current) && !aiBusy && (
                  <button
                    type="button"
                    onClick={triggerManualAiAnalysis}
                    className="shrink-0 font-semibold underline hover:no-underline"
                  >
                    {t('ui.evidence.retryAnalysis')}
                  </button>
                )}
              </div>
            )}

            {aiResult && (
              <div
                className={`p-4 rounded-xl border space-y-3 text-xs ${
                  aiResult.status === 'COMPLETED'
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800 text-slate-800 dark:text-slate-200'
                    : 'bg-amber-50/80 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-100'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 font-semibold text-sm">
                    {aiResult.status === 'COMPLETED' ? (
                      <CheckCircle2 className="w-4 h-4 text-[#0F6A52] dark:text-emerald-400" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    )}
                    {aiResult.status === 'COMPLETED'
                      ? t('ui.evidence.aiDetectedPrefix', {
                          label: tCategory(t, aiResult.predicted_category),
                        })
                      : t('ui.evidence.uncertainTitle')}
                  </div>
                  {typeof aiResult.confidence === 'number' && (
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700">
                      {t('common.confidence')}: {Math.round(aiResult.confidence * 100)}%
                    </span>
                  )}
                </div>

                <div className="space-y-1.5">
                  <p className="leading-relaxed">{displayedAiExplanation}</p>
                  {localizedAi.translating && (
                    <p className="inline-flex items-center gap-1.5 text-[11px] opacity-75">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {t('ui.dynamic.translatingAiText')}
                    </p>
                  )}
                  {localizedAi.failed && (
                    <p className="text-[11px] text-amber-800 dark:text-amber-300">
                      {t('ui.dynamic.aiTranslationFallback')}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                  <div className="p-2.5 rounded-lg bg-white/80 dark:bg-[#0B1117]/70 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('common.severity')}</p>
                    <p className="mt-0.5 font-semibold">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded text-[11px] ${
                          aiResult.severity ? SEVERITY_BADGE_CLASSES[aiResult.severity] : ''
                        }`}
                      >
                        {aiResult.severity ? tSeverity(t, aiResult.severity) : '—'}
                      </span>
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white/80 dark:bg-[#0B1117]/70 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('citizen.suggestedPriority')}</p>
                    <p className="mt-0.5 font-semibold">
                      {aiResult.suggested_priority ? tPriority(t, aiResult.suggested_priority) : '—'}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white/80 dark:bg-[#0B1117]/70 border border-slate-200/80 dark:border-slate-700/70">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('citizen.suggestedDepartment')}</p>
                    <p className="mt-0.5 font-semibold">
                      {aiResult.recommended_department ? tDepartment(t, aiResult.recommended_department) : '—'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="font-mono text-[10px] opacity-75">
                    {t('common.model')}: {aiResult.modelName ?? 'Gemini Vision'}
                    {typeof aiResult.timingsMs?.totalMs === 'number'
                      ? ` · ${t('ui.dynamic.analysisTimeLabel', {
                          seconds: (aiResult.timingsMs.totalMs / 1000).toFixed(2),
                        })}${aiResult.timingsMs.cacheHit ? ` · ${t('ui.dynamic.analysisCachedTag')}` : ''}`
                      : ''}
                    {manualOverrideActive ? t('ui.evidence.manualOverrideTag') : ''}
                  </span>
                  {aiResult.status === 'COMPLETED' && (
                    <button
                      type="button"
                      onClick={() =>
                        applyAiSuggestion(aiResult, true, {
                          title: displayedAiTitle,
                          description: displayedAiDescription,
                        })
                      }
                      className="text-[11px] font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                    >
                      {t('ui.evidence.applyAiText')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="issue-cat" className="block text-sm font-medium mb-1.5">
                {t('citizen.categoryLabel')}{' '}
                <span className="text-xs font-normal text-slate-500">
                  ({aiResult?.status === 'COMPLETED' && !manualOverrideActive ? t('ui.evidence.aiSelected') : t('ui.evidence.manualFallbackOverride')})
                </span>
              </label>
              <select
                id="issue-cat"
                value={category}
                onChange={(e) => {
                  const next = e.target.value as ComplaintCategory;
                  setCategory(next);
                  if (aiResult?.predicted_category && next !== aiResult.predicted_category) {
                    setManualOverrideActive(true);
                  } else {
                    setManualOverrideActive(false);
                  }
                }}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              >
                {CATEGORY_OPTIONS.map((value) => (
                  <option key={value} value={value}>
                    {tCategory(t, value)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="issue-ward" className="block text-sm font-medium mb-1.5">
                {t('citizen.wardLabel')} ({t('common.optional')})
              </label>
              <input
                id="issue-ward"
                type="text"
                value={wardOrZone}
                onChange={(e) => setWardOrZone(e.target.value)}
                placeholder={t('citizen.wardLabel')}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </div>
          </div>

          {category === 'OTHER' && (
            <div>
              <label htmlFor="custom-cat" className="block text-sm font-medium mb-1.5">
                {t('citizen.customCategoryLabel')}
              </label>
              <input
                id="custom-cat"
                type="text"
                required
                value={customCategoryLabel}
                onChange={(e) => setCustomCategoryLabel(e.target.value)}
                placeholder={t('citizen.customCategoryPlaceholder')}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </div>
          )}

          <div>
            <label htmlFor="issue-title" className="block text-sm font-medium mb-1.5">
              {t('citizen.issueTitleLabel')}
            </label>
            <input
              id="issue-title"
              type="text"
              required
              minLength={4}
              value={title}
              onChange={(e) => {
                titleManuallyEditedRef.current = true;
                setTitle(e.target.value);
              }}
              placeholder={t('ui.evidence.titlePlaceholder')}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>

          <div>
            <label htmlFor="issue-desc" className="block text-sm font-medium mb-1.5">
              {t('citizen.issueDescLabel')}
            </label>
            <textarea
              id="issue-desc"
              rows={4}
              required
              minLength={10}
              value={description}
              onChange={(e) => {
                descManuallyEditedRef.current = true;
                setDescription(e.target.value);
              }}
              placeholder={t('ui.evidence.descPlaceholder')}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>

          <div className="flex flex-wrap gap-6 text-sm">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={safetyHazard}
                onChange={(e) => setSafetyHazard(e.target.checked)}
                className="rounded border-slate-300"
              />
              {t('ui.evidence.safetyHazard')}
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={roadObstruction}
                onChange={(e) => setRoadObstruction(e.target.checked)}
                className="rounded border-slate-300"
              />
              {t('ui.evidence.roadObstruction')}
            </label>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full sm:w-auto px-6 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors disabled:opacity-50"
          >
            {submitting ? t('citizen.submittingReport') : t('citizen.submitReport')}
          </button>
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold">{t('ui.evidence.locationPickerTitle')}</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t('ui.evidence.locationPickerDesc')}
              </p>
            </div>
            {coords && (
              <button
                type="button"
                onClick={handleClearLocation}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
                {t('common.clear')}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleUseGps}
            disabled={gpsLoading}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors disabled:opacity-60"
          >
            {gpsLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <LocateFixed className="w-4 h-4" />
            )}
            {gpsLoading ? t('citizen.detectingGps') : t('citizen.useGps')}
          </button>

          {locationError && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{locationError}</span>
            </div>
          )}

          {/* Address search fallback */}
          <div className="space-y-1.5">
            <label htmlFor="location-search" className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              {t('ui.evidence.searchOrLandmarkLabel')}
            </label>
            <div className="flex gap-2">
              <input
                id="location-search"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleAddressSearch();
                  }
                }}
                placeholder={t('ui.evidence.searchPlaceholder')}
                className="flex-1 px-3 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <button
                type="button"
                onClick={() => void handleAddressSearch()}
                disabled={searchBusy}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1117] hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
              >
                {searchBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                {t('common.search')}
              </button>
            </div>
            {searchResults.length > 0 && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-200 dark:divide-slate-800 max-h-48 overflow-y-auto bg-white dark:bg-[#0B1117]">
                {searchResults.map((item, idx) => (
                  <button
                    key={`${item.lat},${item.lng},${idx}`}
                    type="button"
                    onClick={() => handleSelectSearchResult(item)}
                    className="w-full text-left px-3 py-2 text-xs hover:bg-emerald-50/70 dark:hover:bg-emerald-950/30 transition-colors"
                  >
                    <p className="font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                      {item.displayName}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                      {item.lat.toFixed(6)}, {item.lng.toFixed(6)}
                    </p>
                  </button>
                ))}
              </div>
            )}
            {searchEmpty && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                {t('ui.evidence.noAddressMatch')}
              </p>
            )}
          </div>

          <CityMap
            heightClass="h-72"
            pickerMode
            pickedPosition={coords}
            focusZoom={focusZoom}
            accuracyMeters={accuracyMeters}
            locationSource={locationSource}
            onPickPosition={handleManualMapPick}
          />

          {/* Selected location summary */}
          {coords && locationSource ? (
            <div
              className={`p-3 rounded-lg border text-xs space-y-1 ${
                locationSource === 'GPS'
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                  : locationSource === 'SEARCH'
                  ? 'bg-blue-50/70 dark:bg-blue-950/25 border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200'
                  : 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5" />
                  {formatLocationSource(locationSource, t)}
                </span>
                {locationSource === 'GPS' && typeof accuracyMeters === 'number' && (
                  <span className="font-mono text-[11px]">
                    {t('ui.locationPicker.accuracyPrefix', {
                      value: accuracyMeters >= 100 ? Math.round(accuracyMeters) : accuracyMeters.toFixed(1),
                    })}
                  </span>
                )}
              </div>
              <p className="font-mono text-[11px]">
                {coords[0].toFixed(6)}, {coords[1].toFixed(6)}
                {reverseLoading ? ` · ${t('ui.evidence.lookingUpAddress')}` : ''}
              </p>
              {locationSource === 'GPS' && typeof accuracyMeters === 'number' && accuracyMeters > 100 && (
                <p className="text-[11px] opacity-90">
                  {t('ui.evidence.broadGpsHint', { acc: Math.round(accuracyMeters) })}
                </p>
              )}
              {locationSource !== 'GPS' && (
                <p className="text-[11px] opacity-90">
                  {t('ui.evidence.manualLocationHint', { source: formatLocationSource(locationSource, t) })}
                </p>
              )}
            </div>
          ) : (
            <div className="p-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
              {t('ui.evidence.noCoordsHint')}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label htmlFor="issue-lat" className="block text-slate-500 mb-1">
                {t('citizen.latitude')}
              </label>
              <input
                id="issue-lat"
                type="number"
                step="0.000001"
                min="-90"
                max="90"
                value={latInput}
                onChange={(e) => handleManualCoordEdit(e.target.value, lngInput)}
                placeholder={t('ui.evidence.notSet')}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </div>
            <div>
              <label htmlFor="issue-lng" className="block text-slate-500 mb-1">
                {t('citizen.longitude')}
              </label>
              <input
                id="issue-lng"
                type="number"
                step="0.000001"
                min="-180"
                max="180"
                value={lngInput}
                onChange={(e) => handleManualCoordEdit(latInput, e.target.value)}
                placeholder={t('ui.evidence.notSet')}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </div>
          </div>

          <div>
            <label htmlFor="addr-text" className="block text-xs text-slate-500 mb-1">
              {t('citizen.addressLabel')} ({t('common.optional')})
            </label>
            <input
              id="addr-text"
              type="text"
              value={addressText}
              onChange={(e) => {
                setAddressText(e.target.value);
                setAddressAutoFilled(false);
              }}
              placeholder={t('ui.evidence.addressPlaceholder')}
              className="w-full px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
          <p className="font-mono text-[11px] text-slate-500">
            {t('ui.evidence.locationSourcePrefix', { source: locationSource ? formatLocationSource(locationSource, t) : t('ui.evidence.notSet') })}
          </p>
        </div>
      </form>
    </div>
  );
}
