import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Award, AlertCircle, CheckCircle2, Star } from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import { formatLocalizedDate, tDepartment, tDisputeStatus, tKarmaBadge, tKarmaEvent } from '../../i18n/helpers.ts';
import {
  adjustAdminWorkerKarma,
  fetchAdminWorkerKarmaDetail,
  fetchAdminWorkerKarmas,
  resolveWorkerKarmaDispute,
  type CitizenFeedbackItem,
  type WorkerAchievementItem,
  type WorkerKarmaEventItem,
  type WorkerKarmaSummary,
} from '../../services/api.ts';

export function AdminKarmaPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t, i18n } = useTranslation();
  const [workers, setWorkers] = useState<WorkerKarmaSummary[]>([]);
  const [loading, setLoading] = useState(!isShellPreview);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<{
    summary: WorkerKarmaSummary;
    achievements: WorkerAchievementItem[];
    events: WorkerKarmaEventItem[];
    feedback: CitizenFeedbackItem[];
  } | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('5');
  const [adjustReason, setAdjustReason] = useState('');
  const [resolveEventId, setResolveEventId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadList = () => {
    if (isShellPreview) return;
    setLoading(true);
    fetchAdminWorkerKarmas()
      .then((res) => setWorkers(res.workers))
      .catch((err) => setFeedbackMsg({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadKarmaFailed') }))
      .finally(() => setLoading(false));
  };

  const inspectWorker = async (workerUserId: number) => {
    setSelectedId(workerUserId);
    setResolveEventId(null);
    setFeedbackMsg(null);
    try {
      const res = await fetchAdminWorkerKarmaDetail(workerUserId);
      setDetail(res);
    } catch (err) {
      setFeedbackMsg({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadWorkerDetailFailed') });
    }
  };

  useEffect(() => {
    loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  const handleAdjust = async () => {
    if (!selectedId) return;
    const delta = Number(adjustDelta);
    if (!Number.isFinite(delta) || delta < -30 || delta > 30 || delta === 0) {
      setFeedbackMsg({ type: 'err', text: t('ui.messages.karmaDeltaInvalid') });
      return;
    }
    if (adjustReason.trim().length < 5) {
      setFeedbackMsg({ type: 'err', text: t('ui.messages.karmaReasonMin') });
      return;
    }

    setBusy(true);
    setFeedbackMsg(null);
    try {
      await adjustAdminWorkerKarma(selectedId, {
        pointsDelta: delta,
        reason: adjustReason.trim(),
        resolveEventId,
      });
      setFeedbackMsg({
        type: 'ok',
        text: t('ui.messages.karmaAdjustedMsg', { delta: `${delta > 0 ? '+' : ''}${delta}` }),
      });
      setAdjustReason('');
      setResolveEventId(null);
      loadList();
      await inspectWorker(selectedId);
    } catch (err) {
      setFeedbackMsg({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.karmaAdjustFailed') });
    } finally {
      setBusy(false);
    }
  };

  const handleResolveDispute = async (eventId: number, status: 'REVIEWED' | 'RESOLVED') => {
    if (!selectedId) return;
    setBusy(true);
    try {
      await resolveWorkerKarmaDispute(eventId, status);
      setFeedbackMsg({ type: 'ok', text: t('ui.messages.disputeMarkedMsg', { status }) });
      loadList();
      await inspectWorker(selectedId);
    } catch (err) {
      setFeedbackMsg({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.disputeUpdateFailed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
          {t('admin.karmaTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('admin.karmaSubtitle')}
        </p>
      </div>

      {feedbackMsg && (
        <div
          className={`p-4 rounded-lg border text-sm flex items-start gap-2 ${
            feedbackMsg.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
          }`}
        >
          {feedbackMsg.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{feedbackMsg.text}</span>
        </div>
      )}

      {!isShellPreview && !loading && workers.length > 0 && (() => {
        const rated = workers.filter((w) => w.karmaScore !== null);
        const avgScore = rated.length
          ? Math.round((rated.reduce((s, w) => s + (w.karmaScore ?? 0), 0) / rated.length) * 10) / 10
          : null;
        const openDisputes = workers.reduce((s, w) => s + w.openDisputesCount, 0);
        return (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500">{t('ui.adminUi.registeredWorkers')}</p>
              <p className="mt-1 font-mono text-2xl font-semibold">{workers.length}</p>
            </div>
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500">{t('ui.adminUi.ratedWorkers')}</p>
              <p className="mt-1 font-mono text-2xl font-semibold">{rated.length}</p>
            </div>
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500">{t('ui.adminUi.avgCivicTrust')}</p>
              <p className="mt-1 font-mono text-2xl font-semibold">{avgScore !== null ? avgScore : '—'}</p>
            </div>
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500">{t('ui.adminUi.openDisputes')}</p>
              <p className="mt-1 font-mono text-2xl font-semibold">{openDisputes}</p>
            </div>
          </div>
        );
      })()}

      {isShellPreview ? (
        <EmptyState
          title={t('common.shellPreviewTitle')}
          description={t('common.shellPreviewDesc')}
        />
      ) : loading ? (
        <div className="text-sm text-slate-500">{t('common.loading')}</div>
      ) : workers.length === 0 ? (
        <EmptyState
          title={t('common.noRecords')}
          description={t('admin.karmaSubtitle')}
        />
      ) : (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3 font-medium">{t('common.worker')}</th>
                <th className="px-5 py-3 font-medium">{t('common.department')}</th>
                <th className="px-5 py-3 font-medium">{t('worker.karmaScore')}</th>
                <th className="px-5 py-3 font-medium">{t('common.completed')}</th>
                <th className="px-5 py-3 font-medium">{t('ui.complaints.colSla')} %</th>
                <th className="px-5 py-3 font-medium">{t('ui.workerUi.verificationSuccessLabel')}</th>
                <th className="px-5 py-3 font-medium">{t('ui.workerUi.citizenRatingLabel')}</th>
                <th className="px-5 py-3 font-medium">{t('ui.adminUi.openDisputes')}</th>
                <th className="px-5 py-3 font-medium text-right">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {workers.map((w) => (
                <tr key={w.workerUserId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-5 py-3.5">
                    <p className="font-medium text-slate-900 dark:text-slate-100">{w.fullName}</p>
                    <p className="font-mono text-[11px] text-slate-500">{w.employeeId}</p>
                  </td>
                  <td className="px-5 py-3.5 text-xs">
                    <p>{tDepartment(t, w.departmentName)}</p>
                    <p className="text-slate-500">{w.assignedArea}</p>
                  </td>
                  <td className="px-5 py-3.5">
                    <p className="font-mono font-bold text-slate-900 dark:text-slate-100">
                      {w.karmaScore !== null ? w.karmaScore : '—'}
                    </p>
                    <p className="text-[11px] text-slate-500">{tKarmaBadge(t, w.karmaBadge)}</p>
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs">
                    {w.tasksCompleted} / {w.tasksAssigned}
                    {w.tasksOverdue > 0 && (
                      <span className="block text-red-600 dark:text-red-400">
                        {t('ui.messages.overdueCount', { count: w.tasksOverdue })}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs">
                    {w.slaCompliancePercent !== null ? `${w.slaCompliancePercent}%` : '—'}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs">
                    {w.verificationSuccessPercent !== null ? `${w.verificationSuccessPercent}%` : '—'}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs">
                    {w.avgCitizenRating !== null ? `${w.avgCitizenRating}/5 (${w.feedbackCount})` : '—'}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs">
                    {w.openDisputesCount > 0 ? (
                      <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold">
                        {w.openDisputesCount} open
                      </span>
                    ) : (
                      '0'
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <button
                      type="button"
                      onClick={() => inspectWorker(w.workerUserId)}
                      className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                    >
                      {t('ui.complaints.inspect')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {detail && (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-[#0F6A52] text-white flex items-center justify-center shrink-0">
                <Award className="w-6 h-6" />
              </div>
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
                  {detail.summary.fullName} ({detail.summary.employeeId})
                </h2>
                <p className="text-xs text-slate-500">
                  {t('common.score')}: <strong className="font-mono">{detail.summary.karmaScore ?? '—'}</strong> · {tKarmaBadge(t, detail.summary.karmaBadge)} · {t('ui.adminUi.penaltiesShort')}: −{detail.summary.penaltyTotal} · {t('ui.adminUi.adjustmentsShort')}: {detail.summary.adminAdjustmentTotal >= 0 ? '+' : ''}{detail.summary.adminAdjustmentTotal}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedId(null);
                setDetail(null);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              {t('common.close')}
            </button>
          </div>

          {/* Admin Audited Adjustment Form */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#F6F8F9] dark:bg-[#0B1117] p-4 space-y-3">
            <h3 className="text-sm font-semibold">{t('ui.adminUi.auditedAdjustment')}</h3>
            {resolveEventId && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                #{resolveEventId}
              </p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">{t('ui.adminUi.pointsDeltaLabel')}</label>
                <input
                  type="number"
                  min={-30}
                  max={30}
                  step="1"
                  value={adjustDelta}
                  onChange={(e) => setAdjustDelta(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[11px] text-slate-500 mb-1">{t('ui.adminUi.auditReasonLabel')}</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={adjustReason}
                    onChange={(e) => setAdjustReason(e.target.value)}
                    placeholder={t('ui.adminUi.auditReasonLabel')}
                    className="flex-1 px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleAdjust}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50 whitespace-nowrap"
                  >
                    {t('ui.adminUi.applyAdjustment')}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {detail.achievements?.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {detail.achievements.map((a) => (
                <span
                  key={a.id}
                  title={a.description}
                  className="px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900 text-xs font-medium text-emerald-900 dark:text-emerald-200"
                >
                  {a.label}
                </span>
              ))}
            </div>
          )}

          {/* Score Events History */}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">{t('ui.adminUi.eventHistoryDisputes')}</h3>
            {detail.events.length === 0 ? (
              <p className="text-xs text-slate-500">{t('ui.workerUi.noScoreEvents')}</p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                {detail.events.map((evt) => {
                  const delta = Number(evt.pointsDelta);
                  return (
                    <div key={evt.id} className="p-3.5 text-xs space-y-1.5">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold">{tKarmaEvent(t, evt.eventType)}</span>
                          {evt.trackingCode && <span className="ml-2 font-mono text-slate-500">[{evt.trackingCode}]</span>}
                          {evt.isAdminAdjustment && (
                            <span className="ml-2 px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-[10px]">
                              {t('enums.role.ADMINISTRATOR')}
                            </span>
                          )}
                          <p className="text-slate-600 dark:text-slate-400 mt-0.5">{evt.reason}</p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className={`font-mono font-bold ${delta > 0 ? 'text-emerald-700 dark:text-emerald-400' : delta < 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-500'}`}>
                            {delta > 0 ? '+' : ''}{delta}
                          </span>
                          <span className="font-mono text-slate-400">
                            {formatLocalizedDate(evt.createdAt, i18n.language)}
                          </span>
                        </div>
                      </div>
                      {evt.disputeStatus && (
                        <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <span>
                            <strong>{tDisputeStatus(t, evt.disputeStatus)}:</strong> {evt.disputeNote}
                          </span>
                          {evt.disputeStatus === 'OPEN' && (
                            <div className="flex gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setResolveEventId(evt.id);
                                  setAdjustReason(t('ui.messages.disputeResolvedNote', { id: evt.id }));
                                }}
                                className="px-2.5 py-1 rounded bg-[#0F6A52] text-white font-semibold"
                              >
                                {t('ui.adminUi.adjustAndResolve')}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleResolveDispute(evt.id, 'RESOLVED')}
                                className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 font-semibold"
                              >
                                {t('ui.adminUi.closeDispute')}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Citizen Feedback */}
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">{t('ui.adminUi.feedbackTitle')} ({detail.feedback.length})</h3>
            {detail.feedback.length === 0 ? (
              <p className="text-xs text-slate-500">{t('ui.workerUi.noCitizenFeedback')}</p>
            ) : (
              <div className="space-y-2">
                {detail.feedback.map((fb) => (
                  <div key={fb.id} className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold">{fb.trackingCode}</span>
                        <span className="inline-flex items-center gap-0.5 text-amber-500">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <Star key={i} className={`w-3.5 h-3.5 ${i < fb.rating ? 'fill-current' : 'opacity-25'}`} />
                          ))}
                        </span>
                      </div>
                      {fb.comment && <p className="text-slate-600 dark:text-slate-400 mt-0.5">{fb.comment}</p>}
                    </div>
                    <span className="font-mono text-slate-400">{formatLocalizedDate(fb.createdAt, i18n.language)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
