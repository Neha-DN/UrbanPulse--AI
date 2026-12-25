import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2, Plus } from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import { WASTE_STAGES, WasteStageTimeline } from '../../components/WasteStageTimeline.tsx';
import { tPathwayRationale, tWasteClass, tWastePathway, tWasteStage } from '../../i18n/helpers.ts';
import {
  assignWasteCollection,
  confirmFacilityReceipt,
  confirmWasteRecovery,
  createWasteRecord,
  fetchAdminWorkers,
  fetchWasteRecords,
  runFacilityMatching,
  type WasteRecordItem,
} from '../../services/api.ts';
import { WASTE_MODEL_CLASSES, type WasteMaterialClass } from '../../types/domain.ts';

export function AdminWastePage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t } = useTranslation();
  const [records, setRecords] = useState<WasteRecordItem[]>([]);
  const [workers, setWorkers] = useState<Array<{ userId: number; fullName: string }>>([]);
  const [workerByWaste, setWorkerByWaste] = useState<Record<number, string>>({});
  const [receivedWeightByWaste, setReceivedWeightByWaste] = useState<Record<number, string>>({});
  const [receiptNotesByWaste, setReceiptNotesByWaste] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [stageFilter, setStageFilter] = useState('');
  const [manualFilter, setManualFilter] = useState<'ALL' | 'MODEL' | 'MANUAL_OTHER'>('ALL');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Admin manual waste logging state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [isManualOther, setIsManualOther] = useState(false);
  const [materialClass, setMaterialClass] = useState<WasteMaterialClass>('PLASTIC');
  const [manualOtherDescription, setManualOtherDescription] = useState('');
  const [isContaminated, setIsContaminated] = useState(false);
  const [isMixed, setIsMixed] = useState(false);
  const [estimatedWeightKg, setEstimatedWeightKg] = useState('25');
  const [collectionLat, setCollectionLat] = useState('');
  const [collectionLng, setCollectionLng] = useState('');
  const [creating, setCreating] = useState(false);

  const load = () => {
    if (isShellPreview) return;
    fetchWasteRecords()
      .then((r) => setRecords(r.records))
      .catch((err) =>
        setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadWasteFailed') })
      );
    fetchAdminWorkers().then((r) => setWorkers(r.workers)).catch(() => null);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  const runWasteAction = async (wasteId: number, action: () => Promise<string>) => {
    setFeedback(null);
    setBusyId(wasteId);
    try {
      const okMsg = await action();
      setFeedback({ type: 'ok', text: okMsg });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.actionFailed') });
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateRecord = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (isShellPreview) {
      setFeedback({ type: 'err', text: t('ui.messages.signInAdminWaste') });
      return;
    }
    if (isManualOther && manualOtherDescription.trim().length < 5) {
      setFeedback({ type: 'err', text: t('ui.messages.describeOtherWaste') });
      return;
    }
    setCreating(true);
    try {
      const res = await createWasteRecord({
        isManualOther,
        materialClass: isManualOther ? null : materialClass,
        manualOtherDescription: isManualOther ? manualOtherDescription.trim() : undefined,
        isContaminated,
        isMixed,
        estimatedWeightKg: estimatedWeightKg ? Number(estimatedWeightKg) : undefined,
        collectionLatitude: Number(collectionLat),
        collectionLongitude: Number(collectionLng),
      });
      setFeedback({
        type: 'ok',
        text: isManualOther
          ? t('ui.messages.wasteLogManual', { code: res.record.wasteCode })
          : t('ui.messages.wasteLogClassified', {
              code: res.record.wasteCode,
              material: tWasteClass(t, materialClass),
              pathway: tWastePathway(t, res.pathwayRecommendation.pathway),
            }),
      });
      setManualOtherDescription('');
      setIsContaminated(false);
      setIsMixed(false);
      setShowCreateForm(false);
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.createWasteFailed') });
    } finally {
      setCreating(false);
    }
  };

  const filteredRecords = records.filter((rec) => {
    if (stageFilter && rec.currentStage !== stageFilter) return false;
    if (manualFilter === 'MANUAL_OTHER' && !rec.isManualOther) return false;
    if (manualFilter === 'MODEL' && rec.isManualOther) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">{t('admin.wasteTitle')}</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('admin.wasteSubtitle')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0c5643] whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          {showCreateForm ? t('ui.waste.closeForm') : t('ui.waste.logWasteBtn')}
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-sm flex items-start gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {showCreateForm && (
        <form
          onSubmit={handleCreateRecord}
          className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold">{t('ui.waste.logMunicipalTitle')}</h2>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={isManualOther}
                onChange={(e) => setIsManualOther(e.target.checked)}
              />
              {t('citizen.manualOtherOption')}
            </label>
          </div>

          {!isManualOther ? (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-slate-500">{t('citizen.materialClass')}</p>
              <div className="flex flex-wrap gap-2">
                {WASTE_MODEL_CLASSES.map((cls) => (
                  <button
                    key={cls}
                    type="button"
                    onClick={() => setMaterialClass(cls)}
                    className={`px-3 py-1.5 font-mono text-xs rounded-lg border ${
                      materialClass === cls
                        ? 'bg-[#0F6A52] text-white border-[#0F6A52]'
                        : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {tWasteClass(t, cls)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <input
              required
              value={manualOtherDescription}
              onChange={(e) => setManualOtherDescription(e.target.value)}
              placeholder={t('ui.waste.otherPlaceholder')}
              className="w-full px-3.5 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="number"
              min="0.1"
              step="0.1"
              value={estimatedWeightKg}
              onChange={(e) => setEstimatedWeightKg(e.target.value)}
              placeholder={t('citizen.estimatedWeight')}
              className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
            <input
              required
              type="number"
              step="0.0001"
              value={collectionLat}
              onChange={(e) => setCollectionLat(e.target.value)}
              placeholder={t('common.latitude')}
              className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
            <input
              required
              type="number"
              step="0.0001"
              value={collectionLng}
              onChange={(e) => setCollectionLng(e.target.value)}
              placeholder={t('common.longitude')}
              className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs">
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" checked={isContaminated} onChange={(e) => setIsContaminated(e.target.checked)} />
              {t('ui.waste.contaminated')}
            </label>
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" checked={isMixed} onChange={(e) => setIsMixed(e.target.checked)} />
              {t('ui.waste.mixedMaterials')}
            </label>
          </div>

          <button
            type="submit"
            disabled={creating}
            className="px-5 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0c5643] disabled:opacity-60"
          >
            {creating ? t('common.submitting') : t('citizen.submitWasteRecord')}
          </button>
        </form>
      )}

      <div className="flex flex-wrap gap-2">
        <select
          value={stageFilter}
          onChange={(e) => setStageFilter(e.target.value)}
          className="px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
        >
          <option value="">{t('ui.waste.allStages')}</option>
          {WASTE_STAGES.map((stage) => (
            <option key={stage} value={stage}>{tWasteStage(t, stage)}</option>
          ))}
        </select>
        <select
          value={manualFilter}
          onChange={(e) => setManualFilter(e.target.value as 'ALL' | 'MODEL' | 'MANUAL_OTHER')}
          className="px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
        >
          <option value="ALL">{t('ui.waste.allClassifications')}</option>
          <option value="MODEL">{t('ui.waste.modelCompatible')}</option>
          <option value="MANUAL_OTHER">{t('ui.waste.manualOtherOnly')}</option>
        </select>
      </div>

      {isShellPreview || filteredRecords.length === 0 ? (
        <EmptyState
          title={records.length === 0 ? t('citizen.noWasteRecords') : t('common.noRecords')}
          description={t('admin.wasteSubtitle')}
        />
      ) : (
        <div className="space-y-4">
          {filteredRecords.map((rec) => {
            const isBusy = busyId === rec.id;
            return (
              <div
                key={rec.id}
                className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                  <div>
                    <p className="font-mono text-xs text-slate-500">
                      {rec.wasteCode} · {rec.isManualOther ? t('ui.waste.otherNoAutoMatch') : tWasteClass(t, rec.materialClass ?? '')} · {tWastePathway(t, rec.recoveryPathway ?? '')}
                      {rec.estimatedWeightKg ? ` · ~${rec.estimatedWeightKg} ${t('common.kg')}` : ''}
                    </p>
                    <p className="text-sm text-slate-700 dark:text-slate-300 mt-0.5">
                      {rec.isManualOther ? rec.manualOtherDescription : tPathwayRationale(t, rec.pathwayRationale)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {!rec.isManualOther && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          runWasteAction(rec.id, async () => {
                            const res = await runFacilityMatching(rec.id);
                            return res.recommendedFacility
                              ? t('ui.messages.matchedFacilityMsg', {
                                  code: rec.wasteCode,
                                  facility: res.recommendedFacility.name,
                                })
                              : t('ui.messages.noEligibleFacilityMsg', { code: rec.wasteCode });
                          })
                        }
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-60"
                      >
                        {t('ui.waste.runMatch')}
                      </button>
                    )}
                    <select
                      value={workerByWaste[rec.id] ?? ''}
                      onChange={(e) => setWorkerByWaste({ ...workerByWaste, [rec.id]: e.target.value })}
                      className="px-2 py-1.5 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    >
                      <option value="">{t('ui.waste.workerSelectPlaceholder')}</option>
                      {workers.map((w) => (
                        <option key={w.userId} value={w.userId}>{w.fullName}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        const wid = Number(workerByWaste[rec.id]);
                        if (!wid) {
                          setFeedback({ type: 'err', text: t('ui.messages.selectWorkerForWasteMsg', { code: rec.wasteCode }) });
                          return;
                        }
                        void runWasteAction(rec.id, async () => {
                          await assignWasteCollection(rec.id, wid);
                          return t('ui.messages.collectionAssignedMsg', { code: rec.wasteCode });
                        });
                      }}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-60"
                    >
                      {t('ui.waste.assignPickup')}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        runWasteAction(rec.id, async () => {
                          await confirmWasteRecovery(rec.id);
                          return t('ui.messages.recoveryConfirmedMsg', { code: rec.wasteCode });
                        })
                      }
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0c5643] disabled:opacity-60"
                    >
                      {t('admin.confirmRecovery')}
                    </button>
                  </div>
                </div>

                {rec.matchedFacilityId && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/70">
                    <span className="text-[11px] font-mono text-slate-500">{t('ui.waste.facilityReceipt')}</span>
                    <input
                      type="number"
                      min="0.1"
                      step="0.1"
                      value={receivedWeightByWaste[rec.id] ?? ''}
                      onChange={(e) => setReceivedWeightByWaste((prev) => ({ ...prev, [rec.id]: e.target.value }))}
                      placeholder={t('ui.waste.receivedKg')}
                      className="w-28 px-2.5 py-1 text-xs font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    />
                    <input
                      type="text"
                      value={receiptNotesByWaste[rec.id] ?? ''}
                      onChange={(e) => setReceiptNotesByWaste((prev) => ({ ...prev, [rec.id]: e.target.value }))}
                      placeholder={t('ui.waste.receiptNotesPlaceholder')}
                      className="flex-1 min-w-[180px] px-2.5 py-1 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        runWasteAction(rec.id, async () => {
                          const rawW = receivedWeightByWaste[rec.id];
                          const parsedW = rawW ? Number(rawW) : undefined;
                          const notes = receiptNotesByWaste[rec.id]?.trim() || t('ui.messages.receiptVerifiedNote');
                          await confirmFacilityReceipt(
                            rec.id,
                            rec.matchedFacilityId!,
                            parsedW && Number.isFinite(parsedW) && parsedW > 0 ? parsedW : undefined,
                            notes
                          );
                          return t('ui.messages.facilityReceiptConfirmedMsg', { code: rec.wasteCode });
                        })
                      }
                      className="px-3 py-1 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60"
                    >
                      {t('admin.confirmReceipt')}
                    </button>
                  </div>
                )}

                <WasteStageTimeline currentStage={rec.currentStage} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

