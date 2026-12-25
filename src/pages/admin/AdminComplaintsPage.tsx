import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import { AuthenticatedImage } from '../../components/AuthenticatedImage.tsx';
import { EmptyState } from '../../components/EmptyState.tsx';
import {
  EvidenceAiResultCard,
  fromPersistedEvidenceRecord,
} from '../../components/EvidenceAiResultCard.tsx';
import { SlaText } from '../../components/SlaBadge.tsx';
import { useLocalizedAiTexts } from '../../hooks/useLocalizedAiText.ts';
import { normalizeLanguage } from '../../i18n/config.ts';
import {
  formatLocalizedDate,
  tCategory,
  tDepartment,
  tEvidenceFlag,
  tPriority,
  tPriorityFactor,
  tStatus,
  tVerificationOutcome,
} from '../../i18n/helpers.ts';
import {
  adminAssignComplaint,
  adminCheckSlaBreaches,
  adminCloseComplaint,
  adminEscalateComplaint,
  adminExtendComplaintSla,
  adminOverridePriority,
  adminRejectComplaint,
  adminReopenComplaint,
  adminTriageVerifyComplaint,
  adminUpdateComplaintCategory,
  adminVerifyComplaint,
  fetchAdminDepartments,
  fetchAdminWorkers,
  fetchComplaintDetail,
  fetchComplaints,
  type ComplaintListItem,
} from '../../services/api.ts';
import type { ComplaintCategory, PriorityLevel } from '../../types/domain.ts';

export function AdminComplaintsPage({
  isShellPreview,
  selectedDepartmentId = '',
}: {
  isShellPreview: boolean;
  selectedDepartmentId?: string;
}) {
  const { t, i18n } = useTranslation();
  const activeLanguage = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language);
  const [complaints, setComplaints] = useState<ComplaintListItem[]>([]);
  const [workers, setWorkers] = useState<Array<{ userId: number; fullName: string; departmentId: number; departmentName: string }>>([]);
  const [departments, setDepartments] = useState<Array<{ id: number; name: string }>>([]);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState(selectedDepartmentId);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedDetail, setSelectedDetail] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    setDeptFilter(selectedDepartmentId);
  }, [selectedDepartmentId]);

  const [assignWorkerId, setAssignWorkerId] = useState('');
  const [assignDeptId, setAssignDeptId] = useState('');
  const [priorityChoice, setPriorityChoice] = useState<PriorityLevel>('HIGH');
  const [categoryChoice, setCategoryChoice] = useState<ComplaintCategory>('GARBAGE');
  const [extendHours, setExtendHours] = useState('12');
  const [actionReason, setActionReason] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = () => {
    if (isShellPreview) return;
    fetchComplaints({
      search: search.trim() || undefined,
      category: category || undefined,
      status: statusFilter || undefined,
      priority: priorityFilter || undefined,
      departmentId: deptFilter || undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
    })
      .then((r) => setComplaints(r.complaints))
      .catch((err) => setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadComplaintsFailed') }));
    fetchAdminWorkers()
      .then((r) => setWorkers(r.workers))
      .catch(() => null);
    fetchAdminDepartments()
      .then((r) => setDepartments(r.departments))
      .catch(() => null);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview, category, statusFilter, priorityFilter, deptFilter, dateFrom, dateTo]);

  const inspect = async (id: number) => {
    setFeedback(null);
    try {
      const detail = await fetchComplaintDetail(id);
      setSelectedDetail(detail);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadComplaintDetailFailed') });
    }
  };

  const runAction = async (fn: () => Promise<unknown>, okText: string, reloadId?: number) => {
    setFeedback(null);
    try {
      await fn();
      setFeedback({ type: 'ok', text: okText });
      load();
      if (reloadId) await inspect(reloadId);
      setActionReason('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.actionFailed') });
    }
  };

  const selectedComplaint = (selectedDetail?.['complaint'] as Record<string, unknown> | undefined) ?? null;
  const selectedId = selectedComplaint ? Number(selectedComplaint['id']) : 0;
  const priorityFactors = Array.isArray(selectedComplaint?.['priorityFactors'])
    ? (selectedComplaint['priorityFactors'] as unknown[]).map(String)
    : [];
  const verifications = (selectedDetail?.['verifications'] as Array<Record<string, unknown>>) ?? [];
  const aiRecords = (selectedDetail?.['aiRecords'] as Array<Record<string, unknown>>) ?? [];
  const followUps = (selectedDetail?.['followUps'] as Array<Record<string, unknown>>) ?? [];
  const images = (selectedDetail?.['images'] as Array<Record<string, unknown>>) ?? [];
  const citizenFeedback = (selectedDetail?.['feedback'] as Record<string, unknown> | null | undefined) ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">{t('admin.complaintsTitle')}</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('admin.complaintsSubtitle')}
          </p>
        </div>

        <button
          type="button"
          onClick={async () => {
            if (isShellPreview) return;
            try {
              const res = await adminCheckSlaBreaches();
              setFeedback({
                type: 'ok',
                text: t('ui.messages.slaScanComplete', {
                  breached: res.breachedFound,
                  escalated: res.escalatedCount,
                }),
              });
              load();
            } catch (err) {
              setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.slaCheckFailed') });
            }
          }}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Clock className="w-4 h-4" />
          {t('ui.adminUi.checkSlaBreaches')}
        </button>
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

      <div className="flex flex-wrap gap-2">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && load()}
          placeholder={t('citizen.searchComplaints')}
          className="px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700 min-w-[200px]"
        />
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
        >
          <option value="">{t('ui.complaints.allCategories')}</option>
          <option value="GARBAGE">{tCategory(t, 'GARBAGE')}</option>
          <option value="POTHOLE_ROAD_DAMAGE">{tCategory(t, 'POTHOLE_ROAD_DAMAGE')}</option>
          <option value="BLOCKED_DRAINAGE">{tCategory(t, 'BLOCKED_DRAINAGE')}</option>
          <option value="WATERLOGGING">{tCategory(t, 'WATERLOGGING')}</option>
          <option value="OTHER">{tCategory(t, 'OTHER')}</option>
        </select>
        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
        >
          <option value="">{t('ui.complaints.allSeverities')}</option>
          <option value="LOW">{tPriority(t, 'LOW')}</option>
          <option value="MEDIUM">{tPriority(t, 'MEDIUM')}</option>
          <option value="HIGH">{tPriority(t, 'HIGH')}</option>
          <option value="CRITICAL">{tPriority(t, 'CRITICAL')}</option>
        </select>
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
          <option value="ESCALATED">{tStatus(t, 'ESCALATED')}</option>
          <option value="RESOLVED">{tStatus(t, 'RESOLVED')}</option>
          <option value="CLOSED">{tStatus(t, 'CLOSED')}</option>
          <option value="REJECTED">{tStatus(t, 'REJECTED')}</option>
        </select>
        <select
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          className="px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
        >
          <option value="">{t('ui.complaints.allDepartments')}</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>{tDepartment(t, d.name)}</option>
          ))}
        </select>
        <input
          type="date"
          value={dateFrom}
          onChange={(e) => setDateFrom(e.target.value)}
          className="px-2.5 py-2 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
          aria-label={t('ui.adminUi.dateFrom')}
        />
        <input
          type="date"
          value={dateTo}
          onChange={(e) => setDateTo(e.target.value)}
          className="px-2.5 py-2 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
          aria-label={t('ui.adminUi.dateTo')}
        />
        <button
          type="button"
          onClick={load}
          className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white"
        >
          {t('common.search')}
        </button>
      </div>

      {isShellPreview || complaints.length === 0 ? (
        <EmptyState
          title={t('common.noRecords')}
          description={t('common.shellPreviewDesc')}
        />
      ) : (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-5 py-3">{t('ui.complaints.colCode')}</th>
                <th className="px-5 py-3">{t('ui.complaints.colIssue')}</th>
                <th className="px-5 py-3">{t('common.priority')}</th>
                <th className="px-5 py-3">{t('common.status')}</th>
                <th className="px-5 py-3">{t('ui.complaints.colSla')}</th>
                <th className="px-5 py-3 text-right">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {complaints.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-5 py-3 font-mono text-xs">{c.trackingCode}</td>
                  <td className="px-5 py-3">
                    <div className="font-medium">{c.title}</div>
                    <div className="text-xs text-slate-500">
                      {tCategory(t, c.category)}
                      {c.departmentName ? ` · ${tDepartment(t, c.departmentName)}` : ''} · {c.wardOrZone ?? '—'}
                    </div>
                  </td>
                  <td className="px-5 py-3 font-mono text-xs">{tPriority(t, c.priority)}</td>
                  <td className="px-5 py-3 font-mono text-xs">{tStatus(t, c.status)}</td>
                  <td className="px-5 py-3"><SlaText deadlineIso={c.slaDeadlineAt} status={c.status} /></td>
                  <td className="px-5 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => inspect(c.id)}
                      className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                    >
                      {t('ui.complaints.manage')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selectedDetail && (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
          <div className="flex justify-between items-start gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <p className="font-mono text-xs text-slate-500">
                {String((selectedDetail['complaint'] as Record<string, unknown>)['trackingCode'])}
              </p>
              <h2 className="font-display text-lg font-bold">
                {String((selectedDetail['complaint'] as Record<string, unknown>)['title'])}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDetail(null)}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              {t('common.close')}
            </button>
          </div>

          {priorityFactors.length > 0 && (
            <div className="p-3.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 space-y-1.5 text-xs">
              <p className="font-semibold text-slate-700 dark:text-slate-200">
                {t('ui.adminUi.priorityFactorsTitle', { priority: tPriority(t, String(selectedComplaint?.['priority'] ?? '')) })}
              </p>
              <ul className="list-disc list-inside space-y-0.5 text-slate-600 dark:text-slate-300">
                {priorityFactors.map((factor, idx) => (
                  <li key={`${idx}-${factor}`}>{tPriorityFactor(t, factor)}</li>
                ))}
              </ul>
            </div>
          )}

          {followUps.length > 0 && (
            <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
              <strong>{t('ui.adminUi.linkedFollowUps')}</strong>{' '}
              {followUps.map((f) => `${String(f['trackingCode'])} (${tStatus(t, String(f['status']))})`).join(', ')}. {t('ui.adminUi.parentCannotResolve')}
            </div>
          )}

          {images.length > 0 && (
            <div className="flex flex-wrap gap-3 text-xs">
              {images.map((img) => {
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
          )}

          {aiRecords.length > 0 && (
            <div className="space-y-2.5 text-xs border-t border-slate-200 dark:border-slate-800 pt-4">
              <h3 className="font-semibold text-sm">{t('ui.evidence.adminAiRecordsTitle')}</h3>
              {aiRecords.map((rec) => {
                const raw =
                  rec['rawOutputJson'] && typeof rec['rawOutputJson'] === 'object'
                    ? (rec['rawOutputJson'] as Record<string, unknown>)
                    : {};
                const domain = String(rec['modelDomain'] ?? '');
                if (domain === 'EVIDENCE_QUALITY' && raw['source'] === 'WORKER_EVIDENCE_ANALYZE') {
                  return (
                    <EvidenceAiResultCard
                      key={String(rec['id'])}
                      data={fromPersistedEvidenceRecord(rec)}
                      compact
                    />
                  );
                }
                return (
                  <AdminGenericAiRecordItem
                    key={String(rec['id'])}
                    record={rec}
                    activeLanguage={activeLanguage}
                  />
                );
              })}
            </div>
          )}

          {verifications.length > 0 && (
            <div className="space-y-2 text-xs border-t border-slate-200 dark:border-slate-800 pt-4">
              <h3 className="font-semibold text-sm">{t('ui.adminUi.evidenceQualityChecks')}</h3>
              {verifications.map((v) => {
                const flags = (v['qualityFlags'] as string[]) ?? [];
                return (
                  <div key={String(v['id'])} className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800">
                    <p>
                      {t('ui.adminUi.outcomeLabel')} <strong className="font-mono">{tVerificationOutcome(t, String(v['outcome']))}</strong> ·{' '}
                      {t('ui.adminUi.flaggedForReview')} <strong>{v['flaggedForHumanReview'] ? t('common.yes') : t('common.no')}</strong>
                    </p>
                    {flags.length > 0 && (
                      <p className="text-amber-700 dark:text-amber-400 mt-1">
                        {t('ui.adminUi.flagsReviewNotice', {
                          flags: flags.map((f) => tEvidenceFlag(t, f)).join(', '),
                        })}
                      </p>
                    )}
                    {v['workerNotes'] ? <p className="mt-1 text-slate-600 dark:text-slate-300">{t('ui.adminUi.workerNotePrefix', { note: String(v['workerNotes']) })}</p> : null}
                    {v['reviewReason'] ? <p className="mt-1 font-medium text-slate-800 dark:text-slate-200">{t('ui.adminUi.adminReviewPrefix', { note: String(v['reviewReason']) })}</p> : null}
                  </div>
                );
              })}
            </div>
          )}

          {citizenFeedback && (
            <div className="p-4 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs space-y-1">
              <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                {t('ui.adminUi.citizenPostFeedback', { rating: String(citizenFeedback['rating']) })}
              </p>
              {citizenFeedback['comment'] ? (
                <p className="text-slate-700 dark:text-slate-300">{String(citizenFeedback['comment'])}</p>
              ) : null}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-500">{t('ui.adminUi.assignWorkerDept')}</label>
              <div className="flex flex-wrap gap-2">
                <select
                  value={assignDeptId}
                  onChange={(e) => setAssignDeptId(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                >
                  <option value="">{t('ui.adminUi.keepDept')}</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>{tDepartment(t, d.name)}</option>
                  ))}
                </select>
                <select
                  value={assignWorkerId}
                  onChange={(e) => setAssignWorkerId(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                >
                  <option value="">{t('admin.selectWorker')}</option>
                  {workers.map((w) => (
                    <option key={w.userId} value={w.userId}>{w.fullName} ({tDepartment(t, w.departmentName)})</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    assignWorkerId
                      ? runAction(
                          () =>
                            adminAssignComplaint(selectedId, {
                              workerUserId: Number(assignWorkerId),
                              departmentId: assignDeptId ? Number(assignDeptId) : undefined,
                            }),
                          t('ui.messages.workerAssignedMsg'),
                          selectedId
                        )
                      : setFeedback({ type: 'err', text: t('ui.messages.selectWorkerFirst') })
                  }
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white"
                >
                  {t('ui.adminUi.assign')}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-500">{t('ui.adminUi.overridePriority')}</label>
              <div className="flex flex-wrap gap-2">
                <select
                  value={priorityChoice}
                  onChange={(e) => setPriorityChoice(e.target.value as PriorityLevel)}
                  className="px-3 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                >
                  <option value="LOW">{tPriority(t, 'LOW')}</option>
                  <option value="MEDIUM">{tPriority(t, 'MEDIUM')}</option>
                  <option value="HIGH">{tPriority(t, 'HIGH')}</option>
                  <option value="CRITICAL">{tPriority(t, 'CRITICAL')}</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    actionReason.trim().length >= 3
                      ? runAction(
                          () => adminOverridePriority(selectedId, { priority: priorityChoice, reason: actionReason.trim() }),
                          t('ui.messages.priorityUpdatedMsg'),
                          selectedId
                        )
                      : setFeedback({ type: 'err', text: t('ui.messages.reasonRequiredPriority') })
                  }
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
                >
                  {t('ui.adminUi.applyPriority')}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-500">{t('ui.adminUi.correctCategoryExtendSla')}</label>
              <div className="flex flex-wrap gap-2">
                <select
                  value={categoryChoice}
                  onChange={(e) => setCategoryChoice(e.target.value as ComplaintCategory)}
                  className="px-2.5 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                >
                  <option value="GARBAGE">{tCategory(t, 'GARBAGE')}</option>
                  <option value="POTHOLE_ROAD_DAMAGE">{tCategory(t, 'POTHOLE_ROAD_DAMAGE')}</option>
                  <option value="BLOCKED_DRAINAGE">{tCategory(t, 'BLOCKED_DRAINAGE')}</option>
                  <option value="WATERLOGGING">{tCategory(t, 'WATERLOGGING')}</option>
                  <option value="OTHER">{tCategory(t, 'OTHER')}</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    actionReason.trim().length >= 3
                      ? runAction(
                          () => adminUpdateComplaintCategory(selectedId, categoryChoice, actionReason.trim()),
                          t('ui.messages.categoryUpdatedMsg'),
                          selectedId
                        )
                      : setFeedback({ type: 'err', text: t('ui.messages.reasonRequiredCategory') })
                  }
                  className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
                >
                  {t('ui.adminUi.setCategory')}
                </button>
                <input
                  type="number"
                  min={1}
                  max={720}
                  value={extendHours}
                  onChange={(e) => setExtendHours(e.target.value)}
                  className="w-20 px-2.5 py-2 text-xs font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                  aria-label={t('admin.extendSla')}
                />
                <button
                  type="button"
                  onClick={() =>
                    actionReason.trim().length >= 3
                      ? runAction(
                          () => adminExtendComplaintSla(selectedId, Number(extendHours), actionReason.trim()),
                          t('ui.messages.slaExtendedMsg', { hours: extendHours }),
                          selectedId
                        )
                      : setFeedback({ type: 'err', text: t('ui.messages.reasonRequiredSla') })
                  }
                  className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
                >
                  {t('ui.adminUi.plusHoursSla')}
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <input
              type="text"
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              placeholder={t('ui.adminUi.actionReasonPlaceholder')}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  runAction(
                    () => adminTriageVerifyComplaint(selectedId, actionReason.trim() || undefined),
                    t('ui.messages.complaintVerifiedMsg'),
                    selectedId
                  )
                }
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-emerald-300 text-emerald-800 dark:text-emerald-300"
              >
                {t('ui.adminUi.verifyComplaint')}
              </button>
              <button
                type="button"
                onClick={() =>
                  runAction(
                    () =>
                      adminVerifyComplaint(selectedId, {
                        verificationId: verifications[0] ? Number(verifications[0]['id']) : undefined,
                        outcome: 'APPROVED',
                        reason: actionReason.trim() || t('ui.messages.resolutionApprovedReason'),
                      }),
                    t('ui.messages.complaintApprovedMsg'),
                    selectedId
                  )
                }
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white"
              >
                {t('admin.verifyApprove')}
              </button>
              <button
                type="button"
                onClick={() =>
                  runAction(
                    () => adminCloseComplaint(selectedId, actionReason.trim() || undefined),
                    t('ui.messages.complaintClosedMsg'),
                    selectedId
                  )
                }
                className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900"
              >
                {t('admin.closeComplaint')}
              </button>
              <button
                type="button"
                onClick={() =>
                  actionReason.trim().length >= 3
                    ? runAction(
                        () =>
                          adminVerifyComplaint(selectedId, {
                            verificationId: verifications[0] ? Number(verifications[0]['id']) : undefined,
                            outcome: 'MORE_EVIDENCE_REQUESTED',
                            reason: actionReason.trim(),
                          }),
                        t('ui.messages.moreEvidenceRequestedMsg'),
                        selectedId
                      )
                    : setFeedback({ type: 'err', text: t('ui.messages.reasonRequiredEvidence') })
                }
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-amber-300 text-amber-800 dark:text-amber-300"
              >
                {t('admin.requestMoreEvidence')}
              </button>
              <button
                type="button"
                onClick={() =>
                  actionReason.trim().length >= 3
                    ? runAction(
                        () =>
                          adminVerifyComplaint(selectedId, {
                            verificationId: verifications[0] ? Number(verifications[0]['id']) : undefined,
                            outcome: 'REJECTED',
                            reason: actionReason.trim(),
                          }),
                        t('ui.messages.evidenceRejectedMsg'),
                        selectedId
                      )
                    : setFeedback({ type: 'err', text: t('ui.messages.reasonRequiredRejectProof') })
                }
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-red-300 text-red-700 dark:text-red-400"
              >
                {t('ui.adminUi.rejectProof')}
              </button>
              <button
                type="button"
                onClick={() =>
                  actionReason.trim().length >= 3
                    ? runAction(
                        () => adminRejectComplaint(selectedId, actionReason.trim()),
                        t('ui.messages.complaintRejectedMsg'),
                        selectedId
                      )
                    : setFeedback({ type: 'err', text: t('ui.messages.reasonRequiredReject') })
                }
                className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white"
              >
                {t('admin.rejectComplaint')}
              </button>
              <button
                type="button"
                onClick={() =>
                  actionReason.trim().length >= 3
                    ? runAction(() => adminEscalateComplaint(selectedId, actionReason.trim()), t('ui.messages.complaintEscalatedMsg'), selectedId)
                    : setFeedback({ type: 'err', text: t('ui.messages.reasonRequiredEscalate') })
                }
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
              >
                {t('admin.escalateComplaint')}
              </button>
              <button
                type="button"
                onClick={() =>
                  actionReason.trim().length >= 3
                    ? runAction(() => adminReopenComplaint(selectedId, actionReason.trim()), t('ui.messages.complaintReopenedMsg'), selectedId)
                    : setFeedback({ type: 'err', text: t('ui.messages.reasonRequiredReopen') })
                }
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700"
              >
                {t('ui.adminUi.reopen')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AdminGenericAiRecordItem({
  record,
  activeLanguage,
}: {
  record: Record<string, unknown>;
  activeLanguage: ReturnType<typeof normalizeLanguage>;
}) {
  const { t, i18n } = useTranslation();
  const raw =
    record['rawOutputJson'] && typeof record['rawOutputJson'] === 'object'
      ? (record['rawOutputJson'] as Record<string, unknown>)
      : {};
  const explanation =
    typeof record['explanationText'] === 'string' ? record['explanationText'] : '';
  const localized = useLocalizedAiTexts({
    texts: explanation ? [explanation] : [],
    sourceLanguage: typeof raw['sourceLanguage'] === 'string' ? raw['sourceLanguage'] : 'en',
    targetLanguage: activeLanguage,
    enabled: Boolean(explanation),
  });
  const confRaw = record['confidenceScore'];
  const confNum =
    typeof confRaw === 'number'
      ? confRaw
      : typeof confRaw === 'string' && confRaw.trim()
      ? Number(confRaw)
      : null;

  return (
    <div className="p-3 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono font-semibold text-[11px]">
          {String(record['modelName'] ?? record['modelDomain'] ?? 'AI')} · {String(record['status'] ?? '')}
        </span>
        <span className="font-mono text-[10px] text-slate-500">
          {[
            record['predictedLabel'] ? String(record['predictedLabel']) : null,
            confNum !== null && Number.isFinite(confNum)
              ? `${Math.round(confNum * 100)}%`
              : null,
            record['createdAt']
              ? formatLocalizedDate(String(record['createdAt']), i18n.language)
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {explanation ? (
        <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
          {localized.texts[0] || explanation}
        </p>
      ) : null}
      <p className="text-[10px] text-slate-500 dark:text-slate-400">
        {t('ui.evidence.humanReviewMandatoryNotice')}
      </p>
    </div>
  );
}
