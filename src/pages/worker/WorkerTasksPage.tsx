import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { AuthenticatedImage } from '../../components/AuthenticatedImage.tsx';
import { CityMap, formatLocationSource } from '../../components/CityMap.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import {
  EvidenceAiResultCard,
  fromEvidenceApiResponse,
  fromPersistedEvidenceRecord,
} from '../../components/EvidenceAiResultCard.tsx';
import { ImageEvidenceInput } from '../../components/ImageEvidenceInput.tsx';
import { SlaText } from '../../components/SlaBadge.tsx';
import { normalizeLanguage } from '../../i18n/config.ts';
import {
  formatLocalizedDate,
  tCategory,
  tEvidenceFlag,
  tPriority,
  tStatus,
  tVerificationOutcome,
} from '../../i18n/helpers.ts';
import {
  fetchComplaintDetail,
  fetchWorkerTasks,
  requestEvidenceGeminiAnalysis,
  workerAcknowledgeTask,
  workerAddNote,
  workerStartTask,
  workerSubmitResolution,
  type ComplaintListItem,
  type EvidenceGeminiAnalysisResponse,
  type UploadedImageMeta,
} from '../../services/api.ts';

export function WorkerTasksPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t, i18n } = useTranslation();
  const activeLanguage = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language);
  const evidenceAiAbortRef = useRef<AbortController | null>(null);
  const evidenceAiSeqRef = useRef(0);
  const photoSeqRef = useRef(0);
  const startedPhotoSeqRef = useRef(-1);
  const lastOptimizedFileRef = useRef<File | null>(null);
  const [tasks, setTasks] = useState<ComplaintListItem[]>([]);
  const [selected, setSelected] = useState<ComplaintListItem | null>(null);
  const [detailImages, setDetailImages] = useState<Array<Record<string, unknown>>>([]);
  const [detailHistory, setDetailHistory] = useState<Array<Record<string, unknown>>>([]);
  const [detailVerifications, setDetailVerifications] = useState<Array<Record<string, unknown>>>([]);
  const [detailAiRecords, setDetailAiRecords] = useState<Array<Record<string, unknown>>>([]);
  const [viewMode, setViewMode] = useState<'all' | 'active' | 'completed'>('all');
  const [note, setNote] = useState('');
  const [resolutionNotes, setResolutionNotes] = useState('');
  const [afterImage, setAfterImage] = useState<UploadedImageMeta | null>(null);
  const [evidenceAiBusy, setEvidenceAiBusy] = useState(false);
  const [evidenceAiError, setEvidenceAiError] = useState<string | null>(null);
  const [evidenceAiResult, setEvidenceAiResult] = useState<EvidenceGeminiAnalysisResponse | null>(null);
  const [remainingDebris, setRemainingDebris] = useState(false);
  const [debrisDescription, setDebrisDescription] = useState('');
  const [debrisWeight, setDebrisWeight] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');

  const load = () => {
    if (isShellPreview) return;
    fetchWorkerTasks()
      .then((res) => setTasks(res.tasks))
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadTasksFailed')));
  };

  const resetEvidenceAnalysis = (clearImage = true) => {
    photoSeqRef.current++;
    startedPhotoSeqRef.current = -1;
    lastOptimizedFileRef.current = null;
    evidenceAiSeqRef.current++;
    evidenceAiAbortRef.current?.abort();
    evidenceAiAbortRef.current = null;
    setEvidenceAiBusy(false);
    setEvidenceAiError(null);
    setEvidenceAiResult(null);
    if (clearImage) setAfterImage(null);
  };

  useEffect(() => {
    return () => {
      evidenceAiAbortRef.current?.abort();
    };
  }, []);

  const loadDetail = async (taskId: number) => {
    try {
      const detail = await fetchComplaintDetail(taskId);
      setDetailImages((detail['images'] as Array<Record<string, unknown>>) ?? []);
      setDetailHistory((detail['history'] as Array<Record<string, unknown>>) ?? []);
      setDetailVerifications((detail['verifications'] as Array<Record<string, unknown>>) ?? []);
      setDetailAiRecords((detail['aiRecords'] as Array<Record<string, unknown>>) ?? []);
    } catch (err) {
      setDetailImages([]);
      setDetailHistory([]);
      setDetailVerifications([]);
      setDetailAiRecords([]);
      setError(err instanceof Error ? err.message : t('ui.messages.loadTaskDetailFailed'));
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  useEffect(() => {
    resetEvidenceAnalysis(true);
    if (!selected || isShellPreview) {
      setDetailImages([]);
      setDetailHistory([]);
      setDetailVerifications([]);
      setDetailAiRecords([]);
      return;
    }
    loadDetail(selected.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, isShellPreview]);

  const runEvidenceAnalysis = async (source: {
    file?: File;
    storageKey?: string;
    bypassCache?: boolean;
  }) => {
    if (!selected || isShellPreview) return;
    evidenceAiAbortRef.current?.abort();
    const controller = new AbortController();
    evidenceAiAbortRef.current = controller;
    const seq = ++evidenceAiSeqRef.current;

    setEvidenceAiBusy(true);
    setEvidenceAiError(null);
    setEvidenceAiResult(null);
    try {
      const res = await requestEvidenceGeminiAnalysis({
        complaintId: selected.id,
        file: source.file,
        storageKey: source.storageKey,
        workerNotes: resolutionNotes.trim() || undefined,
        language: activeLanguage,
        bypassCache: source.bypassCache,
        signal: controller.signal,
      });
      if (seq !== evidenceAiSeqRef.current || controller.signal.aborted) return;
      setEvidenceAiResult(res);
      void loadDetail(selected.id);
    } catch (err) {
      if (seq !== evidenceAiSeqRef.current || controller.signal.aborted) return;
      if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError') {
        return;
      }
      setEvidenceAiError(
        err instanceof Error ? err.message : t('ui.messages.aiAnalysisRetryFallback')
      );
    } finally {
      if (seq === evidenceAiSeqRef.current) {
        setEvidenceAiBusy(false);
      }
    }
  };

  const handleAfterFileSelected = () => {
    resetEvidenceAnalysis(true);
  };

  const handleAfterOptimizedFileReady = (file: File) => {
    lastOptimizedFileRef.current = file;
    if (isShellPreview || !selected) return;
    startedPhotoSeqRef.current = photoSeqRef.current;
    void runEvidenceAnalysis({ file });
  };

  const handleAfterImageUploaded = (meta: UploadedImageMeta) => {
    setAfterImage(meta);
    if (
      !isShellPreview &&
      selected &&
      meta.storageKey &&
      startedPhotoSeqRef.current !== photoSeqRef.current
    ) {
      startedPhotoSeqRef.current = photoSeqRef.current;
      void runEvidenceAnalysis({ storageKey: meta.storageKey });
    }
  };

  const handleAfterImageCleared = () => {
    resetEvidenceAnalysis(true);
  };

  const triggerManualEvidenceAnalysis = () => {
    if (evidenceAiBusy || isShellPreview || !selected) return;
    if (afterImage?.storageKey) {
      void runEvidenceAnalysis({ storageKey: afterImage.storageKey, bypassCache: true });
      return;
    }
    if (lastOptimizedFileRef.current) {
      void runEvidenceAnalysis({ file: lastOptimizedFileRef.current, bypassCache: true });
      return;
    }
    setEvidenceAiError(t('citizen.analyzeImageFirst'));
  };

  const handleAction = async (fn: () => Promise<unknown>, okMsg: string) => {
    setError(null);
    setMessage(null);
    try {
      await fn();
      setMessage(okMsg);
      load();
      if (selected) await loadDetail(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.actionFailed'));
    }
  };

  const handleSubmitProof = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setError(null);
    setMessage(null);
    try {
      const res = await workerSubmitResolution(selected.id, {
        workerNotes: resolutionNotes.trim(),
        afterImage,
        remainingDebris,
        debrisDescription: remainingDebris ? debrisDescription.trim() : undefined,
        estimatedDebrisWeightKg: remainingDebris && debrisWeight ? Number(debrisWeight) : undefined,
      });
      const flags = res.qualityAssessment.flags.length
        ? t('ui.messages.qualityFlagsSuffix', {
            flags: res.qualityAssessment.flags.map((f) => tEvidenceFlag(t, f)).join(', '),
          })
        : '';
      const fu = res.followUpTask
        ? t('ui.messages.followUpCreatedSuffix', { code: res.followUpTask.trackingCode })
        : '';
      setMessage(t('ui.messages.resolutionSubmittedMsg', { flags, followUp: fu }));
      setResolutionNotes('');
      resetEvidenceAnalysis(true);
      setRemainingDebris(false);
      setDebrisDescription('');
      setDebrisWeight('');
      load();
      await loadDetail(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.submitResolutionFailed'));
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">{t('worker.tasksTitle')}</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('worker.tasksSubtitle')}
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {message && (
        <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 text-sm text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{message}</span>
        </div>
      )}

      {isShellPreview || tasks.length === 0 ? (
        <EmptyState
          title={t('worker.noTasks')}
          description={t('worker.tasksSubtitle')}
        />
      ) : (
        <div className="space-y-4">
          {(() => {
            const overdueTasks = tasks.filter(
              (t) =>
                !['RESOLVED', 'CLOSED', 'REJECTED'].includes(t.status) &&
                t.slaDeadlineAt &&
                new Date(t.slaDeadlineAt).getTime() < Date.now()
            );
            if (overdueTasks.length === 0) return null;
            return (
              <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>
                  {t('ui.workerUi.overdueBanner', {
                    count: overdueTasks.length,
                    codes: overdueTasks.map((tk) => tk.trackingCode).join(', '),
                  })}
                </span>
              </div>
            );
          })()}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] p-0.5 text-xs">
              {([
                { key: 'all', label: t('ui.workerUi.allCount', { count: tasks.length }) },
                {
                  key: 'active',
                  label: t('ui.workerUi.activePendingCount', {
                    count: tasks.filter((tk) => !['RESOLVED', 'CLOSED', 'REJECTED'].includes(tk.status)).length,
                  }),
                },
                {
                  key: 'completed',
                  label: t('ui.workerUi.completedCount', {
                    count: tasks.filter((tk) => ['RESOLVED', 'CLOSED'].includes(tk.status)).length,
                  }),
                },
              ] as const).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setViewMode(item.key)}
                  className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                    viewMode === item.key
                      ? 'bg-[#0F6A52] text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
              >
                <option value="">{t('ui.complaints.allStatuses')}</option>
                <option value="ASSIGNED">{tStatus(t, 'ASSIGNED')}</option>
                <option value="IN_PROGRESS">{tStatus(t, 'IN_PROGRESS')}</option>
                <option value="AWAITING_VERIFICATION">{tStatus(t, 'AWAITING_VERIFICATION')}</option>
                <option value="ESCALATED">{tStatus(t, 'ESCALATED')}</option>
                <option value="RESOLVED">{tStatus(t, 'RESOLVED')}</option>
                <option value="CLOSED">{tStatus(t, 'CLOSED')}</option>
              </select>
              <select
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value)}
                className="px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
              >
                <option value="">{t('ui.complaints.allPriorities')}</option>
                <option value="CRITICAL">{tPriority(t, 'CRITICAL')}</option>
                <option value="HIGH">{tPriority(t, 'HIGH')}</option>
                <option value="MEDIUM">{tPriority(t, 'MEDIUM')}</option>
                <option value="LOW">{tPriority(t, 'LOW')}</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-3">
            {tasks
              .filter((t) => {
                if (viewMode === 'active' && ['RESOLVED', 'CLOSED', 'REJECTED'].includes(t.status)) return false;
                if (viewMode === 'completed' && !['RESOLVED', 'CLOSED'].includes(t.status)) return false;
                if (statusFilter && t.status !== statusFilter) return false;
                if (priorityFilter && t.priority !== priorityFilter) return false;
                return true;
              })
              .map((tk) => (
              <button
                key={tk.id}
                type="button"
                onClick={() => setSelected(tk)}
                className={`w-full text-left p-4 rounded-xl border transition-colors ${
                  selected?.id === tk.id
                    ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-[#0F6A52]'
                    : 'bg-white dark:bg-[#111A22] border-slate-200 dark:border-slate-800 hover:border-slate-400'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-slate-500">{tk.trackingCode}</span>
                  <SlaText deadlineIso={tk.slaDeadlineAt} status={tk.status} />
                </div>
                <p className="mt-1 font-semibold text-sm text-slate-900 dark:text-slate-100">{tk.title}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {tCategory(t, tk.category)} · {tPriority(t, tk.priority)} · {tStatus(t, tk.status)}
                </p>
              </button>
            ))}
          </div>

          <div className="lg:col-span-7">
            {selected ? (
              <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
                <div>
                  <p className="font-mono text-xs text-slate-500">
                    {selected.trackingCode} · {tPriority(t, selected.priority)} · {tStatus(t, selected.status)}
                  </p>
                  <h2 className="font-display text-lg font-bold mt-0.5">{selected.title}</h2>
                  <p className="text-sm text-slate-600 dark:text-slate-300 mt-2">{selected.description}</p>
                  {selected.addressText && (
                    <p className="text-xs text-slate-500 mt-1">{t('common.location')}: {selected.addressText}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-3 mt-1">
                    <p className="font-mono text-[11px] text-slate-500">
                      {selected.latitude.toFixed(6)}, {selected.longitude.toFixed(6)} · {formatLocationSource(selected.locationSource, t)}
                    </p>
                    <a
                      href={`https://www.openstreetmap.org/?mlat=${selected.latitude}&mlon=${selected.longitude}#map=17/${selected.latitude}/${selected.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                    >
                      {t('ui.workerUi.openInOsm')}
                    </a>
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&destination=${selected.latitude},${selected.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                    >
                      {t('ui.workerUi.gpsDirections')}
                    </a>
                  </div>
                </div>

                <CityMap
                  center={[selected.latitude, selected.longitude]}
                  zoom={15}
                  heightClass="h-52"
                  complaints={[selected]}
                />

                {detailImages.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-500">{t('ui.workerUi.submittedEvidencePhotos')}</h3>
                    <div className="flex flex-wrap gap-3 text-xs">
                      {detailImages.map((img) => {
                        const storageKey = typeof img['storageKey'] === 'string' ? img['storageKey'] : null;
                        return (
                          <div key={String(img['id'])} className="border border-slate-200 dark:border-slate-700 rounded-lg p-2 space-y-1">
                            <div className="font-mono text-[10px] text-slate-500">{String(img['imageRole'])}</div>
                            {storageKey ? (
                              <AuthenticatedImage storageKey={storageKey} alt={String(img['originalFilename'] ?? 'Evidence')} />
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!['RESOLVED', 'CLOSED', 'REJECTED'].includes(selected.status) ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleAction(() => workerAcknowledgeTask(selected.id), t('worker.taskUpdated'))}
                      className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      {t('ui.workerUi.acknowledgeTask')}
                    </button>
                    <button
                      type="button"
                      disabled={selected.status === 'AWAITING_VERIFICATION'}
                      onClick={() => handleAction(() => workerStartTask(selected.id), t('worker.taskUpdated'))}
                      className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
                    >
                      {t('ui.workerUi.startWork')}
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    {t('ui.workerUi.taskFinalized', { status: tStatus(t, selected.status) })}
                  </p>
                )}

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t('ui.workerUi.addProgressNotePlaceholder')}
                    className="flex-1 px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!note.trim()) return;
                      await handleAction(() => workerAddNote(selected.id, note.trim()), t('worker.taskUpdated'));
                      setNote('');
                    }}
                    className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
                  >
                    {t('ui.workerUi.addNote')}
                  </button>
                </div>

                {detailHistory.length > 0 && (
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                    <h3 className="text-xs font-semibold text-slate-500">{t('ui.workerUi.taskTimeline')}</h3>
                    {detailHistory.slice(0, 6).map((h) => (
                      <div key={String(h['id'])} className="text-xs flex justify-between gap-2 text-slate-600 dark:text-slate-300">
                        <span>
                          <strong className="font-mono">{tStatus(t, String(h['toStatus']))}</strong> — {String(h['reason'] ?? '')}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">
                          {formatLocalizedDate(String(h['createdAt']), i18n.language)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {detailVerifications.length > 0 && (
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <h3 className="text-xs font-semibold text-slate-500">{t('ui.workerUi.verificationStatusTitle')}</h3>
                    {detailVerifications.slice(0, 4).map((v) => {
                      const out = String(v['outcome'] ?? 'PENDING');
                      const needsRework = out === 'REJECTED' || out === 'MORE_EVIDENCE_REQUESTED';
                      const reviewReason =
                        typeof v['reviewReason'] === 'string' && v['reviewReason'].trim()
                          ? v['reviewReason'].trim()
                          : null;
                      const ts = v['reviewedAt'] ?? v['createdAt'];
                      return (
                        <div
                          key={String(v['id'])}
                          className={`p-3 rounded-lg border text-xs space-y-1 ${
                            needsRework
                              ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
                              : out === 'APPROVED'
                              ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                              : 'bg-[#F6F8F9] dark:bg-[#0B1117] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold">{tVerificationOutcome(t, out)}</span>
                            {ts ? (
                              <span className="font-mono text-[11px] opacity-75">
                                {formatLocalizedDate(String(ts), i18n.language)}
                              </span>
                            ) : null}
                          </div>
                          {reviewReason && <p>{t('ui.workerUi.adminFeedbackPrefix', { reason: reviewReason })}</p>}
                          {needsRework && (
                            <p className="font-medium">
                              {t('ui.workerUi.resubmitPrompt')}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {detailAiRecords.filter((rec) => {
                  const raw =
                    rec['rawOutputJson'] && typeof rec['rawOutputJson'] === 'object'
                      ? (rec['rawOutputJson'] as Record<string, unknown>)
                      : null;
                  return (
                    rec['modelDomain'] === 'EVIDENCE_QUALITY' &&
                    raw?.['source'] === 'WORKER_EVIDENCE_ANALYZE'
                  );
                }).length > 0 && (
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <h3 className="text-xs font-semibold text-slate-500">
                      {t('ui.evidence.adminAiRecordsTitle')}
                    </h3>
                    {detailAiRecords
                      .filter((rec) => {
                        const raw =
                          rec['rawOutputJson'] && typeof rec['rawOutputJson'] === 'object'
                            ? (rec['rawOutputJson'] as Record<string, unknown>)
                            : null;
                        return (
                          rec['modelDomain'] === 'EVIDENCE_QUALITY' &&
                          raw?.['source'] === 'WORKER_EVIDENCE_ANALYZE'
                        );
                      })
                      .slice(0, 2)
                      .map((rec) => (
                        <EvidenceAiResultCard
                          key={String(rec['id'])}
                          data={fromPersistedEvidenceRecord(rec)}
                          compact
                        />
                      ))}
                  </div>
                )}

                {!['RESOLVED', 'CLOSED', 'REJECTED'].includes(selected.status) && (
                <form
                  onSubmit={handleSubmitProof}
                  className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4"
                >
                  <h3 className="font-display text-sm font-semibold">{t('ui.workerUi.submitProofHeading')}</h3>
                  <textarea
                    rows={3}
                    required
                    minLength={5}
                    value={resolutionNotes}
                    onChange={(e) => setResolutionNotes(e.target.value)}
                    placeholder={t('worker.completionNotesPlaceholder')}
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                  />

                  <div className="space-y-3">
                    <ImageEvidenceInput
                      label={t('ui.workerUi.afterWorkPhoto')}
                      current={afterImage}
                      onFileSelected={handleAfterFileSelected}
                      onOptimizedFileReady={handleAfterOptimizedFileReady}
                      onUploaded={handleAfterImageUploaded}
                      onCleared={handleAfterImageCleared}
                    />

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={triggerManualEvidenceAnalysis}
                        disabled={
                          evidenceAiBusy ||
                          isShellPreview ||
                          (!afterImage && !lastOptimizedFileRef.current)
                        }
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors disabled:opacity-50"
                      >
                        {evidenceAiBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : evidenceAiResult || evidenceAiError ? (
                          <RefreshCw className="w-3.5 h-3.5" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        {evidenceAiBusy
                          ? t('ui.evidence.analyzingEvidence')
                          : evidenceAiError
                          ? t('ui.evidence.retryAnalysis')
                          : evidenceAiResult
                          ? t('ui.evidence.reanalyzeWithAi')
                          : t('citizen.analyzeWithAi')}
                      </button>
                      {!afterImage &&
                        !lastOptimizedFileRef.current &&
                        !evidenceAiBusy &&
                        !evidenceAiResult && (
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            {t('ui.evidence.autoAnalyzeHint')}
                          </span>
                        )}
                    </div>

                    {evidenceAiError && (
                      <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200 flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{evidenceAiError}</span>
                        </div>
                        {(afterImage || lastOptimizedFileRef.current) && !evidenceAiBusy && (
                          <button
                            type="button"
                            onClick={triggerManualEvidenceAnalysis}
                            className="shrink-0 font-semibold underline hover:no-underline"
                          >
                            {t('ui.evidence.retryAnalysis')}
                          </button>
                        )}
                      </div>
                    )}

                    {evidenceAiResult && (
                      <EvidenceAiResultCard data={fromEvidenceApiResponse(evidenceAiResult)} />
                    )}
                  </div>

                  {selected.category === 'BLOCKED_DRAINAGE' && (
                    <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-3">
                      <label className="inline-flex items-center gap-2 text-sm font-medium text-amber-900 dark:text-amber-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={remainingDebris}
                          onChange={(e) => setRemainingDebris(e.target.checked)}
                        />
                        {t('worker.leftoverDebris')}
                      </label>
                      {remainingDebris && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="text"
                            value={debrisDescription}
                            onChange={(e) => setDebrisDescription(e.target.value)}
                            placeholder={t('ui.workerUi.debrisDescPlaceholder')}
                            className="px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#0B1117] border border-amber-300 dark:border-amber-700"
                          />
                          <input
                            type="number"
                            value={debrisWeight}
                            onChange={(e) => setDebrisWeight(e.target.value)}
                            placeholder={t('ui.workerUi.debrisWeightPlaceholder')}
                            className="px-3 py-2 text-xs font-mono rounded-lg bg-white dark:bg-[#0B1117] border border-amber-300 dark:border-amber-700"
                          />
                        </div>
                      )}
                      <p className="text-[11px] text-amber-800 dark:text-amber-300">
                        {t('ui.workerUi.debrisFollowUpHint')}
                      </p>
                    </div>
                  )}

                  <button
                    type="submit"
                    className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white"
                  >
                    {t('ui.workerUi.submitForVerification')}
                  </button>
                </form>
                )}
              </div>
            ) : (
              <EmptyState title={t('ui.workerUi.selectTaskTitle')} description={t('ui.workerUi.selectTaskDesc')} />
            )}
          </div>
        </div>
        </div>
      )}
    </div>
  );
}
