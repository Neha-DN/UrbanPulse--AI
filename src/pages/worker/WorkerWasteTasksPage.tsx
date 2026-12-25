import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import { WasteStageTimeline } from '../../components/WasteStageTimeline.tsx';
import { tWasteClass, tWastePathway, tWasteStage } from '../../i18n/helpers.ts';
import {
  fetchWorkerWasteTasks,
  markWasteCollected,
  recordWasteTransport,
  submitWasteDelivery,
} from '../../services/api.ts';

export function WorkerWasteTasksPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t: translate } = useTranslation();
  const [tasks, setTasks] = useState<Array<Record<string, unknown>>>([]);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [weightByWaste, setWeightByWaste] = useState<Record<number, string>>({});
  const [vehicleByWaste, setVehicleByWaste] = useState<Record<number, string>>({});
  const [notesByWaste, setNotesByWaste] = useState<Record<number, string>>({});

  const load = () => {
    if (isShellPreview) return;
    fetchWorkerWasteTasks()
      .then((r) => setTasks(r.tasks))
      .catch((err) =>
        setFeedback({ type: 'err', text: err instanceof Error ? err.message : translate('ui.messages.loadWasteTasksFailed') })
      );
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  const runAction = async (wasteId: number, fn: () => Promise<unknown>, okText: string) => {
    setFeedback(null);
    setBusyId(wasteId);
    try {
      await fn();
      setFeedback({ type: 'ok', text: okText });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : translate('ui.messages.stageUpdateFailed') });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">{translate('worker.wasteTasksTitle')}</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {translate('worker.wasteTasksSubtitle')}
        </p>
      </div>

      {feedback && (
        <div
          className={`p-4 rounded-lg border text-sm flex items-start gap-2 ${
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

      {isShellPreview || tasks.length === 0 ? (
        <EmptyState
          title={translate('worker.noWasteTasks')}
          description={translate('worker.wasteTasksSubtitle')}
        />
      ) : (
        <div className="space-y-4">
          {tasks.map((t) => {
            const id = Number(t['wasteRecordId']);
            const facilityId = Number(t['matchedFacilityId'] ?? 0);
            const weightRaw = weightByWaste[id]?.trim();
            const parsedWeight = weightRaw ? Number(weightRaw) : undefined;
            const vehicleRef = vehicleByWaste[id]?.trim() || 'MUNICIPAL-TRUCK';
            const notes = notesByWaste[id]?.trim() || undefined;
            const isBusy = busyId === id;

            return (
              <div
                key={String(t['taskId'])}
                className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-mono text-xs text-slate-500">
                    {String(t['wasteCode'])} · {t['isManualOther'] ? tWasteClass(translate, 'OTHER') : tWasteClass(translate, String(t['materialClass']))} · {tWastePathway(translate, String(t['recoveryPathway']))}
                  </p>
                  <span className="font-mono text-xs font-semibold text-[#0F6A52] dark:text-emerald-400">
                    {translate('ui.workerUi.stageLabel', { stage: tWasteStage(translate, String(t['currentStage'])) })}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="number"
                    min="0.1"
                    step="0.1"
                    value={weightByWaste[id] ?? ''}
                    onChange={(e) => setWeightByWaste((s) => ({ ...s, [id]: e.target.value }))}
                    placeholder={translate('worker.weightKg')}
                    className="px-3 py-2 text-xs font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                  />
                  <input
                    type="text"
                    value={vehicleByWaste[id] ?? ''}
                    onChange={(e) => setVehicleByWaste((s) => ({ ...s, [id]: e.target.value }))}
                    placeholder={translate('ui.workerUi.vehicleRefPlaceholder')}
                    className="px-3 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                  />
                  <input
                    type="text"
                    value={notesByWaste[id] ?? ''}
                    onChange={(e) => setNotesByWaste((s) => ({ ...s, [id]: e.target.value }))}
                    placeholder={translate('ui.workerUi.deliveryNotesPlaceholder')}
                    className="px-3 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      runAction(
                        id,
                        () => markWasteCollected(id, parsedWeight, notes ?? translate('ui.messages.collectedByFieldNote')),
                        translate('ui.messages.markedCollectedMsg', { code: String(t['wasteCode']) })
                      )
                    }
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    {translate('ui.workerUi.markCollected')}
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      runAction(
                        id,
                        () => recordWasteTransport(id, vehicleRef, notes ?? translate('ui.messages.enRouteNote')),
                        translate('ui.messages.transportRecordedMsg', { vehicle: vehicleRef, code: String(t['wasteCode']) })
                      )
                    }
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    {translate('ui.workerUi.startTransport')}
                  </button>
                  {facilityId > 0 && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        runAction(
                          id,
                          () =>
                            submitWasteDelivery(
                              id,
                              facilityId,
                              parsedWeight,
                              notes ?? translate('ui.messages.deliveredNote')
                            ),
                          translate('ui.messages.deliverySubmittedMsg', { code: String(t['wasteCode']) })
                        )
                      }
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
                    >
                      {translate('worker.submitDelivery')}
                    </button>
                  )}
                </div>

                <WasteStageTimeline currentStage={String(t['currentStage'])} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
