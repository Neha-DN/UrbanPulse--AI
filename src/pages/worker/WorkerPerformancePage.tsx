import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Award, AlertCircle, CheckCircle2, MessageSquareWarning, Star } from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import { formatLocalizedDate, tDepartment, tDisputeStatus, tKarmaBadge, tKarmaEvent } from '../../i18n/helpers.ts';
import {
  fetchMyWorkerKarma,
  submitWorkerKarmaDispute,
  type CitizenFeedbackItem,
  type WorkerAchievementItem,
  type WorkerKarmaEventItem,
  type WorkerKarmaSummary,
} from '../../services/api.ts';

export function WorkerPerformancePage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t, i18n } = useTranslation();
  const [summary, setSummary] = useState<WorkerKarmaSummary | null>(null);
  const [achievements, setAchievements] = useState<WorkerAchievementItem[]>([]);
  const [events, setEvents] = useState<WorkerKarmaEventItem[]>([]);
  const [feedback, setFeedback] = useState<CitizenFeedbackItem[]>([]);
  const [loading, setLoading] = useState(!isShellPreview);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [disputingId, setDisputingId] = useState<number | null>(null);
  const [disputeNote, setDisputeNote] = useState('');

  const load = () => {
    if (isShellPreview) return;
    setLoading(true);
    fetchMyWorkerKarma()
      .then((res) => {
        setSummary(res.summary);
        setAchievements(res.achievements ?? []);
        setEvents(res.events);
        setFeedback(res.feedback);
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadKarmaFailed')))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  const handleDispute = async (eventId: number) => {
    if (disputeNote.trim().length < 5) {
      setError(t('ui.messages.disputeReasonMin'));
      return;
    }
    setError(null);
    setNotice(null);
    try {
      await submitWorkerKarmaDispute(eventId, disputeNote.trim());
      setNotice(t('ui.messages.disputeSubmittedMsg'));
      setDisputingId(null);
      setDisputeNote('');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.disputeSubmitFailed'));
    }
  };

  const badgeClass =
    summary?.karmaScore === null || summary?.karmaScore === undefined
      ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
      : summary.karmaScore >= 90
      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
      : summary.karmaScore >= 75
      ? 'bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300'
      : summary.karmaScore >= 60
      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
      : 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
          {t('worker.performanceTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('worker.performanceSubtitle')}
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 text-sm text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {isShellPreview ? (
        <EmptyState
          title={t('common.shellPreviewTitle')}
          description={t('common.shellPreviewDesc')}
        />
      ) : loading ? (
        <div className="text-sm text-slate-500">{t('common.loading')}</div>
      ) : (
        <>
          {/* Hero Score Card */}
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded-2xl bg-[#0F6A52] text-white flex items-center justify-center shrink-0">
                <Award className="w-8 h-8" />
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t('ui.workerUi.currentScoreLabel')}
                </p>
                <div className="flex items-baseline gap-3 mt-0.5">
                  <span className="font-mono text-4xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {summary?.karmaScore !== null && summary?.karmaScore !== undefined
                      ? summary.karmaScore
                      : '—'}
                  </span>
                  <span className="text-sm text-slate-400">/ 100</span>
                </div>
                <span className={`inline-block mt-2 px-2.5 py-0.5 rounded-full text-xs font-semibold ${badgeClass}`}>
                  {summary?.karmaBadge ? tKarmaBadge(t, summary.karmaBadge) : t('ui.workerUi.unrated')}
                </span>
              </div>
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 max-w-md space-y-1">
              <p className="font-semibold text-slate-800 dark:text-slate-200">
                {summary?.employeeId} · {summary?.departmentName ? tDepartment(t, summary.departmentName) : ''}
              </p>
              <p>{summary?.assignedArea}</p>
              <p className="text-[11px] leading-relaxed pt-1">
                {summary?.formulaDescription}
              </p>
            </div>
          </div>

          {/* 8 Real Accountability Metrics */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: t('ui.workerUi.tasksCompletedLabel'), value: summary ? `${summary.tasksCompleted} / ${summary.tasksAssigned}` : '—' },
              {
                label: t('ui.workerUi.onTimeLabel'),
                value: summary?.onTimePercent !== null && summary?.onTimePercent !== undefined ? `${summary.onTimePercent}%` : '—',
              },
              {
                label: t('ui.workerUi.slaComplianceLabel'),
                value: summary?.slaCompliancePercent !== null && summary?.slaCompliancePercent !== undefined ? `${summary.slaCompliancePercent}%` : '—',
              },
              {
                label: t('ui.workerUi.verificationSuccessLabel'),
                value: summary?.verificationSuccessPercent !== null && summary?.verificationSuccessPercent !== undefined ? `${summary.verificationSuccessPercent}%` : '—',
              },
              {
                label: t('ui.workerUi.citizenRatingLabel'),
                value: summary?.avgCitizenRating !== null && summary?.avgCitizenRating !== undefined ? `${summary.avgCitizenRating} / 5 (${summary.feedbackCount})` : t('ui.workerUi.noRatingsYet'),
              },
              { label: t('ui.workerUi.overdueTasksLabel'), value: summary ? summary.tasksOverdue : '—' },
              { label: t('ui.workerUi.rejectedEvidenceLabel'), value: summary ? summary.verificationRejected : '—' },
              {
                label: t('ui.workerUi.adminAdjustmentsLabel'),
                value: summary ? `${summary.adminAdjustmentTotal >= 0 ? '+' : ''}${summary.adminAdjustmentTotal}` : '—',
              },
            ].map((k) => (
              <div
                key={k.label}
                className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-4"
              >
                <p className="text-xs text-slate-500 dark:text-slate-400">{k.label}</p>
                <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {k.value}
                </p>
              </div>
            ))}
          </div>

          {/* Earned Badges & Achievements */}
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
            <div>
              <h2 className="font-display text-base font-semibold">{t('ui.workerUi.badgesTitle')}</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {t('ui.workerUi.badgesDesc')}
              </p>
            </div>
            {achievements.length === 0 ? (
              <p className="text-xs text-slate-500">
                {t('ui.workerUi.noBadgesYet')}
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {achievements.map((a) => (
                  <div
                    key={a.id}
                    className="p-3.5 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-900/60"
                  >
                    <p className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">{a.label}</p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{a.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Score History & Disputes */}
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="font-display text-base font-semibold">{t('ui.workerUi.scoreHistoryTitle')}</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {t('ui.workerUi.scoreHistoryDesc')}
              </p>
            </div>
            {events.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">
                {t('ui.workerUi.noScoreEvents')}
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {events.map((evt) => {
                  const deltaNum = Number(evt.pointsDelta);
                  return (
                    <div key={evt.id} className="px-6 py-4 space-y-2">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                              {tKarmaEvent(t, evt.eventType)}
                            </span>
                            {evt.trackingCode && (
                              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                {evt.trackingCode}
                              </span>
                            )}
                            {evt.disputeStatus && (
                              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300">
                                {t('ui.messages.disputeBadgeLabel', { status: tDisputeStatus(t, evt.disputeStatus) })}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400">{evt.reason}</p>
                          <p className="font-mono text-[11px] text-slate-400">
                            {formatLocalizedDate(evt.createdAt, i18n.language)}
                            {evt.scoreAfter !== null ? ` · ${t('ui.workerUi.scoreAfter', { score: evt.scoreAfter })}` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span
                            className={`font-mono text-sm font-bold ${
                              deltaNum > 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : deltaNum < 0
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-slate-500'
                            }`}
                          >
                            {deltaNum > 0 ? '+' : ''}
                            {deltaNum}
                          </span>
                          {!evt.disputeStatus && (
                            <button
                              type="button"
                              onClick={() => {
                                setDisputingId(disputingId === evt.id ? null : evt.id);
                                setDisputeNote('');
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-[#0F6A52]"
                            >
                              <MessageSquareWarning className="w-3.5 h-3.5" />
                              {t('worker.disputeEvent')}
                            </button>
                          )}
                        </div>
                      </div>

                      {disputingId === evt.id && (
                        <div className="pt-2 flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            value={disputeNote}
                            onChange={(e) => setDisputeNote(e.target.value)}
                            placeholder={t('ui.workerUi.disputePlaceholder')}
                            className="flex-1 px-3 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                          />
                          <button
                            type="button"
                            onClick={() => handleDispute(evt.id)}
                            className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240]"
                          >
                            {t('worker.submitDispute')}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Citizen Feedback Received */}
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h2 className="font-display text-base font-semibold">{t('ui.workerUi.citizenFeedbackTitle')}</h2>
            </div>
            {feedback.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">
                {t('ui.workerUi.noCitizenFeedback')}
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {feedback.map((fb) => (
                  <div key={fb.id} className="px-6 py-4 flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold">{fb.trackingCode}</span>
                        <span className="inline-flex items-center gap-0.5 text-amber-500">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <Star key={i} className={`w-3.5 h-3.5 ${i < fb.rating ? 'fill-current' : 'opacity-25'}`} />
                          ))}
                        </span>
                      </div>
                      {fb.comment && <p className="text-xs text-slate-600 dark:text-slate-300">{fb.comment}</p>}
                    </div>
                    <span className="font-mono text-[11px] text-slate-400 shrink-0">
                      {formatLocalizedDate(fb.createdAt, i18n.language)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
