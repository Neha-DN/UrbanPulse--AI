import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Cpu, AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { WasteStageTimeline } from '../../components/WasteStageTimeline.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { ImageEvidenceInput } from '../../components/ImageEvidenceInput.tsx';
import { useLocalizedAiText } from '../../hooks/useLocalizedAiText.ts';
import { normalizeLanguage } from '../../i18n/config.ts';
import {
  tAiStatus,
  tFacilityReason,
  tFacilityStatus,
  tFacilityType,
  tPathwayRationale,
  tWasteClass,
  tWasteClassifyMessage,
  tWastePathway,
} from '../../i18n/helpers.ts';
import {
  createWasteRecord,
  fetchWasteRecords,
  requestContextualExplanation,
  requestWasteAiClassification,
  runFacilityMatching,
  type FacilityMatchItem,
  type UploadedImageMeta,
  type WasteRecordItem,
} from '../../services/api.ts';
import { WASTE_MODEL_CLASSES, type WasteMaterialClass } from '../../types/domain.ts';

export function CitizenWastePage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t, i18n } = useTranslation();
  const activeLanguage = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language);
  const wasteAbortRef = useRef<AbortController | null>(null);
  const explainAbortRef = useRef<AbortController | null>(null);
  const [records, setRecords] = useState<WasteRecordItem[]>([]);
  const [isManualOther, setIsManualOther] = useState(false);
  const [materialClass, setMaterialClass] = useState<WasteMaterialClass>('PLASTIC');
  const [manualOtherDescription, setManualOtherDescription] = useState('');
  const [isContaminated, setIsContaminated] = useState(false);
  const [isMixed, setIsMixed] = useState(false);
  const [estimatedWeightKg, setEstimatedWeightKg] = useState('12');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');

  const [wastePhoto, setWastePhoto] = useState<UploadedImageMeta | null>(null);
  const [aiPrediction, setAiPrediction] = useState<{
    modelName: string;
    modelVersion: string | null;
    status: 'COMPLETED' | 'UNCERTAIN';
    predictedClass: WasteMaterialClass;
    confidenceScore: number;
    uncertaintyFlag: boolean;
    classProbabilities: Record<string, number> | null;
  } | null>(null);
  const [aiNoticeRaw, setAiNoticeRaw] = useState<{
    hasPrediction: boolean;
    status?: string;
    predictedClass?: WasteMaterialClass;
    confidenceScore?: number;
    hasError?: boolean;
    rawMessage?: string;
  } | null>(null);
  const [geminiRawNote, setGeminiRawNote] = useState<{
    text: string;
    sourceLanguage: string;
  } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [explainBusy, setExplainBusy] = useState(false);
  const [matchResult, setMatchResult] = useState<{
    wasteCode: string;
    totalFacilitiesCount: number;
    eligibleCount: number;
    matches: FacilityMatchItem[];
  } | null>(null);
  const [matchingId, setMatchingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successInfo, setSuccessInfo] = useState<{
    code: string;
    pathway: string;
    rationale: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const localizedGeminiNote = useLocalizedAiText({
    text: geminiRawNote?.text ?? '',
    sourceLanguage: geminiRawNote?.sourceLanguage ?? 'en',
    targetLanguage: activeLanguage,
    enabled: Boolean(geminiRawNote?.text),
  });

  // Reactively compute waste classifier status message in the active UI language
  const aiMessage = aiNoticeRaw
    ? aiNoticeRaw.hasPrediction && aiNoticeRaw.predictedClass && typeof aiNoticeRaw.confidenceScore === 'number'
      ? `${tAiStatus(t, aiNoticeRaw.status)}: ${tWasteClass(t, aiNoticeRaw.predictedClass)} (${Math.round(aiNoticeRaw.confidenceScore * 100)}%)`
      : aiNoticeRaw.hasError
      ? tWasteClassifyMessage(t, aiNoticeRaw.rawMessage)
      : `${tAiStatus(t, aiNoticeRaw.status)}: ${tWasteClassifyMessage(t, aiNoticeRaw.rawMessage)}`
    : null;

  const success = successInfo
    ? t('ui.messages.wasteSavedPathwayMsg', {
        code: successInfo.code,
        pathway: tWastePathway(t, successInfo.pathway),
        rationale: tPathwayRationale(t, successInfo.rationale),
      })
    : null;

  useEffect(() => {
    return () => {
      wasteAbortRef.current?.abort();
      explainAbortRef.current?.abort();
    };
  }, []);

  const loadRecords = () => {
    if (isShellPreview) return;
    fetchWasteRecords()
      .then((res) => setRecords(res.records))
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadWasteFailed')));
  };

  useEffect(() => {
    loadRecords();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  const handleCheckAi = async () => {
    setError(null);
    setAiNoticeRaw(null);
    wasteAbortRef.current?.abort();
    const controller = new AbortController();
    wasteAbortRef.current = controller;
    setAiBusy(true);
    try {
      const res = await requestWasteAiClassification({
        isManualOther,
        storageKey: wastePhoto?.storageKey,
        language: activeLanguage,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (
        !isManualOther &&
        res.available &&
        res.predictedClass &&
        typeof res.confidenceScore === 'number' &&
        (res.status === 'COMPLETED' || res.status === 'UNCERTAIN')
      ) {
        setMaterialClass(res.predictedClass);
        setAiPrediction({
          modelName: res.modelName ?? 'MobileNetV3-Small',
          modelVersion: res.modelVersion ?? null,
          status: res.status,
          predictedClass: res.predictedClass,
          confidenceScore: res.confidenceScore,
          uncertaintyFlag: Boolean(res.uncertaintyFlag),
          classProbabilities: res.probabilities ?? null,
        });
        setAiNoticeRaw({
          hasPrediction: true,
          status: res.status,
          predictedClass: res.predictedClass,
          confidenceScore: res.confidenceScore,
        });
      } else {
        setAiPrediction(null);
        setAiNoticeRaw({
          hasPrediction: false,
          status: res.status,
          hasError: Boolean(res.error),
          rawMessage: res.error ? (res.message ?? res.explanation) : res.explanation,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : t('ui.messages.checkWasteStatusFailed'));
    } finally {
      if (!controller.signal.aborted) setAiBusy(false);
    }
  };

  const handleExplainPathway = async () => {
    setGeminiRawNote(null);
    setError(null);
    explainAbortRef.current?.abort();
    const controller = new AbortController();
    explainAbortRef.current = controller;
    setExplainBusy(true);
    try {
      const ctx = isManualOther
        ? `Manual OTHER waste: ${manualOtherDescription}`
        : `Material: ${materialClass}, contaminated: ${isContaminated}, mixed: ${isMixed}`;
      const res = await requestContextualExplanation({
        topic: 'WASTE_PATHWAY',
        context: ctx,
        language: activeLanguage,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (res.explanation) {
        setGeminiRawNote({
          text: res.explanation,
          sourceLanguage: res.sourceLanguage ?? activeLanguage,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError') return;
      setError(err instanceof Error ? err.message : t('ui.messages.generateExplanationFailed'));
    } finally {
      if (!controller.signal.aborted) setExplainBusy(false);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessInfo(null);
    if (isShellPreview) {
      setError(t('ui.messages.signInRecordWaste'));
      return;
    }

    setBusy(true);
    try {
      const res = await createWasteRecord({
        isManualOther,
        materialClass: isManualOther ? null : materialClass,
        manualOtherDescription: isManualOther ? manualOtherDescription.trim() : undefined,
        isContaminated,
        isMixed,
        estimatedWeightKg: estimatedWeightKg ? Number(estimatedWeightKg) : undefined,
        collectionLatitude: Number(lat),
        collectionLongitude: Number(lng),
        aiClassification: isManualOther ? null : aiPrediction,
      });
      setSuccessInfo({
        code: res.record.wasteCode,
        pathway: res.pathwayRecommendation.pathway,
        rationale: res.pathwayRecommendation.rationale,
      });
      setAiPrediction(null);
      setWastePhoto(null);
      loadRecords();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.saveWasteFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleMatch = async (record: WasteRecordItem) => {
    setError(null);
    setMatchResult(null);
    setMatchingId(record.id);
    try {
      const res = await runFacilityMatching(record.id);
      setMatchResult({
        wasteCode: res.wasteCode || record.wasteCode,
        totalFacilitiesCount: res.totalFacilitiesCount,
        eligibleCount: res.eligibleCount,
        matches: res.matches,
      });
      loadRecords();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.facilityMatchFailed'));
    } finally {
      setMatchingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
          {t('citizen.wasteTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('citizen.wasteSubtitle')}
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 text-sm text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{success}</span>
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold">{t('citizen.recordWaste')}</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleCheckAi}
              disabled={aiBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60"
            >
              {aiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}
              {t('ui.waste.testMobileNet')}
            </button>
            <button
              type="button"
              onClick={handleExplainPathway}
              disabled={explainBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60"
            >
              {explainBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t('ui.waste.explainPathway')}
            </button>
          </div>
        </div>

        {aiMessage && (
          <p className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3.5 py-2.5 rounded-lg">
            {aiMessage}
          </p>
        )}

        {geminiRawNote && (
          <div className="text-xs text-slate-700 dark:text-slate-300 bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 rounded-lg space-y-1">
            <p>
              {localizedGeminiNote.text} ({t('ui.dynamic.aiExplainDisclaimer')})
            </p>
            {localizedGeminiNote.translating && (
              <p className="inline-flex items-center gap-1.5 text-[11px] opacity-75">
                <Loader2 className="w-3 h-3 animate-spin" />
                {t('ui.dynamic.translatingAiText')}
              </p>
            )}
            {localizedGeminiNote.failed && (
              <p className="text-[11px] text-amber-800 dark:text-amber-300">
                {t('ui.dynamic.aiTranslationFallback')}
              </p>
            )}
          </div>
        )}

        {!isManualOther && !isShellPreview && (
          <ImageEvidenceInput
            label={t('citizen.evidencePhoto')}
            current={wastePhoto}
            onUploaded={(meta) => {
              wasteAbortRef.current?.abort();
              setWastePhoto(meta);
              setAiPrediction(null);
              setAiNoticeRaw(null);
            }}
            onCleared={() => {
              wasteAbortRef.current?.abort();
              setWastePhoto(null);
              setAiPrediction(null);
              setAiNoticeRaw(null);
            }}
          />
        )}

        <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            checked={isManualOther}
            onChange={(e) => {
              setIsManualOther(e.target.checked);
              if (e.target.checked) setAiPrediction(null);
            }}
          />
          {t('citizen.manualOtherToggle')}
        </label>

        {!isManualOther ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {WASTE_MODEL_CLASSES.map((cls) => (
              <button
                key={cls}
                type="button"
                onClick={() => setMaterialClass(cls)}
                className={`px-3 py-2.5 rounded-lg border text-xs font-semibold transition-colors ${
                  materialClass === cls
                    ? 'bg-[#0F6A52] text-white border-[#0F6A52]'
                    : 'bg-[#F6F8F9] dark:bg-[#0B1117] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-400'
                }`}
              >
                {tWasteClass(t, cls)}
              </button>
            ))}
          </div>
        ) : (
          <div>
            <label htmlFor="other-desc" className="block text-sm font-medium mb-1.5">
              {t('ui.waste.otherRequiredDesc')}
            </label>
            <input
              id="other-desc"
              type="text"
              required
              value={manualOtherDescription}
              onChange={(e) => setManualOtherDescription(e.target.value)}
              placeholder={t('ui.waste.otherPlaceholder')}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs text-slate-500 mb-1">{t('citizen.estimatedWeight')}</label>
            <input
              type="number"
              min="0.1"
              step="0.1"
              value={estimatedWeightKg}
              onChange={(e) => setEstimatedWeightKg(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">{t('citizen.latitude')}</label>
            <input
              type="number"
              required
              min="-90"
              max="90"
              step="0.000001"
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              placeholder={t('citizen.latitude')}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">{t('citizen.longitude')}</label>
            <input
              type="number"
              required
              min="-180"
              max="180"
              step="0.000001"
              value={lng}
              onChange={(e) => setLng(e.target.value)}
              placeholder={t('citizen.longitude')}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-6 text-sm">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={isContaminated}
              onChange={(e) => setIsContaminated(e.target.checked)}
            />
            {t('ui.waste.contaminated')}
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={isMixed}
              onChange={(e) => setIsMixed(e.target.checked)}
            />
            {t('ui.waste.mixedMaterials')}
          </label>
        </div>

        <button
          type="submit"
          disabled={busy}
          className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors disabled:opacity-50"
        >
          {busy ? t('common.saving') : t('citizen.recordWaste')}
        </button>
      </form>

      {matchResult && (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold">
              {t('ui.waste.matchResultsTitle')} — <span className="font-mono">{matchResult.wasteCode}</span>
            </h2>
            <span className="text-xs font-mono text-slate-500">
              {t('ui.waste.eligibleSummary', {
                eligible: matchResult.eligibleCount,
                total: matchResult.totalFacilitiesCount,
              })}
            </span>
          </div>

          {matchResult.totalFacilitiesCount === 0 ? (
            <div className="p-4 rounded-lg bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800 text-sm text-amber-950 dark:text-amber-200">
              {t('ui.waste.noFacilitiesMsg')}
            </div>
          ) : (
            <div className="space-y-3">
              {matchResult.eligibleCount === 0 && (
                <div className="p-3.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800 text-xs text-amber-950 dark:text-amber-200">
                  {t('ui.waste.noEligibleMsg')}
                </div>
              )}
              {matchResult.matches.map((m) => (
                <div
                  key={m.facilityId}
                  className={`p-4 rounded-lg border text-sm space-y-1.5 ${
                    m.isRecommended
                      ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-800'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        #{m.rank} {m.name} {m.isRecommended ? t('ui.waste.recommendedTag') : ''}
                      </span>
                      <p className="text-xs text-slate-500">
                        {m.facilityCode} · {tFacilityType(t, m.facilityType)}
                        {m.city || m.address ? ` · ${[m.address, m.city].filter(Boolean).join(', ')}` : ''}
                      </p>
                    </div>
                    <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
                      {m.distanceKm} km · {m.availableCapacityTons}t / {m.capacityTonsPerDay}t ·{' '}
                      <strong className={m.isEligible ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>
                        {m.isEligible ? t('ui.waste.eligible') : t('ui.waste.excluded')}
                      </strong>
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {t('ui.locationPicker.acceptsPrefix', { materials: m.acceptedMaterials.map((cls) => tWasteClass(t, cls)).join(', ') })} · {t('common.status')}: {tFacilityStatus(t, m.operatingStatus)}
                  </p>
                  {m.suitabilityReasons.length > 0 && (
                    <p className="text-xs text-emerald-700 dark:text-emerald-400">
                      {t('ui.waste.matchExplanation')} {m.suitabilityReasons.map((r) => tFacilityReason(t, r)).join(' ')}
                    </p>
                  )}
                  {m.rejectionReasons.length > 0 && (
                    <p className="text-xs text-red-700 dark:text-red-400">
                      {t('ui.waste.excludedReason')} {m.rejectionReasons.map((r) => tFacilityReason(t, r)).join(' ')}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="space-y-4">
        <h2 className="font-display text-lg font-semibold">{t('ui.waste.myRecordsTitle')}</h2>
        {isShellPreview || records.length === 0 ? (
          <EmptyState
            title={t('citizen.noWasteRecords')}
            description={t('ui.waste.noRecordsDesc')}
          />
        ) : (
          records.map((rec) => (
            <div
              key={rec.id}
              className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="font-mono text-xs text-slate-500">
                    {rec.wasteCode} · {rec.isManualOther ? tWasteClass(t, 'OTHER') : tWasteClass(t, rec.materialClass)} · {tWastePathway(t, rec.recoveryPathway)}
                  </p>
                  <p className="text-sm text-slate-700 dark:text-slate-300 mt-0.5">
                    {rec.isManualOther ? rec.manualOtherDescription : tPathwayRationale(t, rec.pathwayRationale)}
                  </p>
                </div>
                {!rec.isManualOther && (
                  <button
                    type="button"
                    disabled={matchingId === rec.id}
                    onClick={() => void handleMatch(rec)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 disabled:opacity-60"
                  >
                    {matchingId === rec.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {matchingId === rec.id ? t('common.loading') : t('citizen.findFacilities')}
                  </button>
                )}
              </div>
              <WasteStageTimeline currentStage={rec.currentStage} />
            </div>
          ))
        )}
      </div>
    </div>
  );
}
