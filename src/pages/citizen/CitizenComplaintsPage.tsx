import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Star, CheckCircle2, AlertCircle } from 'lucide-react';
import { AuthenticatedImage } from '../../components/AuthenticatedImage.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import { SlaText } from '../../components/SlaBadge.tsx';
import { formatLocalizedDate, tCategory, tDepartment, tPriority, tStatus } from '../../i18n/helpers.ts';
import {
  fetchComplaintDetail,
  fetchComplaints,
  submitComplaintFeedback,
  type ComplaintListItem,
} from '../../services/api.ts';

const LIFECYCLE_STEPS = [
  { key: 'REPORTED', labelKey: 'ui.complaints.stepReported' },
  { key: 'VERIFIED', labelKey: 'ui.complaints.stepVerified' },
  { key: 'ASSIGNED', labelKey: 'ui.complaints.stepAssigned' },
  { key: 'IN_PROGRESS', labelKey: 'ui.complaints.stepInProgress' },
  { key: 'RESOLVED', labelKey: 'ui.complaints.stepResolved' },
  { key: 'CLOSED', labelKey: 'ui.complaints.stepClosed' },
] as const;

function resolveStepIndex(status: string): number {
  switch (status) {
    case 'SUBMITTED':
    case 'AI_ANALYSIS_PENDING':
    case 'AWAITING_ASSIGNMENT':
      return 0;
    case 'VERIFIED':
      return 1;
    case 'ASSIGNED':
      return 2;
    case 'IN_PROGRESS':
    case 'AWAITING_VERIFICATION':
    case 'ESCALATED':
      return 3;
    case 'RESOLVED':
      return 4;
    case 'CLOSED':
      return 5;
    default:
      return -1;
  }
}

export function CitizenComplaintsPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t, i18n } = useTranslation();
  const [complaints, setComplaints] = useState<ComplaintListItem[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(!isShellPreview);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<Record<string, unknown> | null>(null);
  const [rating, setRating] = useState<number>(5);
  const [comment, setComment] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);

  const load = () => {
    if (isShellPreview) return;
    setLoading(true);
    fetchComplaints({ search: search.trim() || undefined, status: statusFilter || undefined })
      .then((res) => setComplaints(res.complaints))
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadComplaintsFailed')))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview, statusFilter]);

  const openDetail = async (id: number) => {
    setError(null);
    setNotice(null);
    setRating(5);
    setComment('');
    try {
      const detail = await fetchComplaintDetail(id);
      setSelectedDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.loadComplaintDetailFailed'));
    }
  };

  const detailComplaint = (selectedDetail?.['complaint'] as Record<string, unknown> | undefined) ?? null;
  const detailStatus = detailComplaint ? String(detailComplaint['status'] ?? '') : '';
  const detailId = detailComplaint ? Number(detailComplaint['id']) : 0;
  const existingFeedback = (selectedDetail?.['feedback'] as Record<string, unknown> | null | undefined) ?? null;
  const stepIndex = resolveStepIndex(detailStatus);

  const handleFeedbackSubmit = async () => {
    if (!detailId) return;
    setFeedbackBusy(true);
    setError(null);
    setNotice(null);
    try {
      await submitComplaintFeedback(detailId, {
        rating,
        comment: comment.trim() || undefined,
      });
      setNotice(t('ui.messages.thankYouFeedback'));
      await openDetail(detailId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.submitFeedbackFailed'));
    } finally {
      setFeedbackBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {t('citizen.complaintsTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('citizen.complaintsSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && load()}
            placeholder={t('common.search')}
            className="px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
          >
            <option value="">{t('ui.complaints.allStatuses')}</option>
            <option value="AWAITING_ASSIGNMENT">{tStatus(t, 'AWAITING_ASSIGNMENT')}</option>
            <option value="VERIFIED">{tStatus(t, 'VERIFIED')}</option>
            <option value="ASSIGNED">{tStatus(t, 'ASSIGNED')}</option>
            <option value="IN_PROGRESS">{tStatus(t, 'IN_PROGRESS')}</option>
            <option value="AWAITING_VERIFICATION">{tStatus(t, 'AWAITING_VERIFICATION')}</option>
            <option value="RESOLVED">{tStatus(t, 'RESOLVED')}</option>
            <option value="CLOSED">{tStatus(t, 'CLOSED')}</option>
            <option value="ESCALATED">{tStatus(t, 'ESCALATED')}</option>
            <option value="REJECTED">{tStatus(t, 'REJECTED')}</option>
          </select>
          <button
            type="button"
            onClick={load}
            className="px-3.5 py-2 text-sm font-medium rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240]"
          >
            {t('common.filter')}
          </button>
        </div>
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
          title={t('ui.complaints.signInToViewTitle')}
          description={t('ui.complaints.signInToViewDesc')}
        />
      ) : loading ? (
        <div className="text-sm text-slate-500">{t('common.loading')}</div>
      ) : complaints.length === 0 ? (
        <EmptyState
          title={t('citizen.noComplaints')}
          description={t('ui.complaints.noComplaintsDesc')}
        />
      ) : (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3 font-medium">{t('ui.complaints.colId')}</th>
                <th className="px-5 py-3 font-medium">{t('ui.complaints.colIssue')}</th>
                <th className="px-5 py-3 font-medium">{t('common.priority')}</th>
                <th className="px-5 py-3 font-medium">{t('common.status')}</th>
                <th className="px-5 py-3 font-medium">{t('ui.complaints.colSla')}</th>
                <th className="px-5 py-3 font-medium text-right">{t('common.viewDetails')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {complaints.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-5 py-3.5 font-mono text-xs whitespace-nowrap">{c.trackingCode}</td>
                  <td className="px-5 py-3.5">
                    <p className="font-medium text-slate-900 dark:text-slate-100">{c.title}</p>
                    <p className="text-xs text-slate-500">
                      {tCategory(t, c.category)} · {c.departmentName ? tDepartment(t, c.departmentName) : t('ui.complaints.deptPending')}
                    </p>
                  </td>
                  <td className="px-5 py-3.5 text-xs">{tPriority(t, c.priority)}</td>
                  <td className="px-5 py-3.5 text-xs">{tStatus(t, c.status)}</td>
                  <td className="px-5 py-3.5 whitespace-nowrap">
                    <SlaText deadlineIso={c.slaDeadlineAt} status={c.status} />
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <button
                      type="button"
                      onClick={() => openDetail(c.id)}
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

      {selectedDetail && detailComplaint && (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <p className="font-mono text-xs text-slate-500">
                {String(detailComplaint['trackingCode'] ?? '')} · {detailComplaint['departmentName'] ? tDepartment(t, String(detailComplaint['departmentName'])) : t('ui.complaints.deptPending')}
              </p>
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
                {String(detailComplaint['title'] ?? '')}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDetail(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              {t('common.close')}
            </button>
          </div>

          {/* 6-Step Resolution Lifecycle Tracker */}
          {detailStatus !== 'REJECTED' ? (
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {LIFECYCLE_STEPS.map((step, idx) => {
                const done = idx <= stepIndex;
                const active = idx === stepIndex;
                return (
                  <div
                    key={step.key}
                    className={`rounded-lg border px-2.5 py-2 text-center text-xs ${
                      active
                        ? 'border-[#0F6A52] bg-emerald-50 dark:bg-emerald-950/35 text-[#0F6A52] dark:text-emerald-300 font-semibold'
                        : done
                        ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-400'
                        : 'border-slate-200 dark:border-slate-800 text-slate-400'
                    }`}
                  >
                    {t(step.labelKey)}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200">
              {t('ui.complaints.rejectedPrefix', {
                reason: String(detailComplaint['rejectionReason'] ?? t('ui.complaints.noReasonRecorded')),
              })}
            </div>
          )}

          <p className="text-sm text-slate-600 dark:text-slate-300">
            {String(detailComplaint['description'] ?? '')}
          </p>

          {Array.isArray(selectedDetail['images']) && (selectedDetail['images'] as Array<Record<string, unknown>>).length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500">{t('ui.complaints.beforeAfterEvidence')}</h3>
              <div className="flex flex-wrap gap-3 text-xs">
                {(selectedDetail['images'] as Array<Record<string, unknown>>).map((img) => {
                  const storageKey = typeof img['storageKey'] === 'string' ? img['storageKey'] : null;
                  return (
                    <div key={String(img['id'])} className="border border-slate-200 dark:border-slate-700 rounded-lg p-2 space-y-1.5">
                      <div className="font-mono text-[10px] text-slate-500">{String(img['imageRole'])}</div>
                      {storageKey ? (
                        <AuthenticatedImage storageKey={storageKey} alt={String(img['originalFilename'] ?? 'Evidence')} />
                      ) : null}
                      <div className="truncate max-w-[160px]">{String(img['originalFilename'])}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Post-Resolution Feedback Section */}
          {['RESOLVED', 'CLOSED'].includes(detailStatus) && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#F6F8F9] dark:bg-[#0B1117] p-4 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {t('citizen.feedbackTitle')}
              </h3>
              {existingFeedback ? (
                <div className="space-y-1 text-sm">
                  <div className="flex items-center gap-1 text-amber-500">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Star
                        key={i}
                        className={`w-4 h-4 ${i < Number(existingFeedback['rating']) ? 'fill-current' : 'opacity-25'}`}
                      />
                    ))}
                    <span className="ml-2 font-mono text-xs text-slate-500">
                      {String(existingFeedback['rating'])}/5
                    </span>
                  </div>
                  {existingFeedback['comment'] ? (
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {String(existingFeedback['comment'])}
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-slate-500">
                    {t('ui.complaints.feedbackDesc')}
                  </p>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setRating(value)}
                        aria-label={t('ui.complaints.rateAria', { value })}
                        className="p-1 text-amber-500 hover:scale-110 transition-transform"
                      >
                        <Star className={`w-6 h-6 ${value <= rating ? 'fill-current' : 'opacity-30'}`} />
                      </button>
                    ))}
                    <span className="ml-2 font-mono text-xs text-slate-600 dark:text-slate-300">
                      {rating}/5
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder={t('citizen.feedbackPlaceholder')}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
                  />
                  <button
                    type="button"
                    disabled={feedbackBusy}
                    onClick={handleFeedbackSubmit}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
                  >
                    {feedbackBusy ? t('common.saving') : t('citizen.submitFeedback')}
                  </button>
                </div>
              )}
            </div>
          )}

          <div>
            <h3 className="text-xs font-semibold text-slate-500 mb-2">{t('ui.complaints.statusTimeline')}</h3>
            <div className="space-y-2">
              {((selectedDetail['history'] as Array<Record<string, unknown>>) ?? []).map((h) => (
                <div
                  key={String(h['id'])}
                  className="text-xs flex flex-col sm:flex-row sm:justify-between gap-1 border-b border-slate-100 dark:border-slate-800/70 pb-1.5"
                >
                  <span>
                    <strong className="font-mono">{tStatus(t, String(h['toStatus']))}</strong> — {String(h['reason'] ?? '')}
                  </span>
                  <span className="font-mono text-slate-400">
                    {formatLocalizedDate(String(h['createdAt']), i18n.language)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
