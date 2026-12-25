import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, KeyRound } from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import {
  formatLocalizedDate,
  tCategory,
  tDepartment,
  tPriority,
  tRole,
} from '../../i18n/helpers.ts';
import {
  adminCreateUser,
  adminResetWorkerPassword,
  adminUpdateWorker,
  authorizeWorker,
  createDepartment,
  fetchAdminDepartments,
  fetchAdminUsers,
  fetchAdminWorkers,
  fetchAuditLogs,
  fetchSlaPolicies,
  saveSlaPolicy,
  toggleUserActive,
  updateDepartment,
  type AdminDepartmentItem,
  type AdminWorkerItem,
} from '../../services/api.ts';
import type { ComplaintCategory, PriorityLevel } from '../../types/domain.ts';

type TabKey = 'workers' | 'departments' | 'users' | 'sla' | 'audit';

export function AdminOperationsPage({
  isShellPreview,
  defaultTab = 'workers',
  selectedDepartmentId = '',
  onDepartmentsChanged,
  onSelectDepartment,
}: {
  isShellPreview: boolean;
  defaultTab?: TabKey;
  selectedDepartmentId?: string;
  onDepartmentsChanged?: () => void;
  onSelectDepartment?: (departmentId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [tab, setTab] = useState<TabKey>(defaultTab);
  useEffect(() => {
    setTab(defaultTab);
  }, [defaultTab]);
  const [workers, setWorkers] = useState<AdminWorkerItem[]>([]);
  const [departments, setDepartments] = useState<AdminDepartmentItem[]>([]);
  const [workerDeptFilter, setWorkerDeptFilter] = useState<string>(selectedDepartmentId);

  useEffect(() => {
    setWorkerDeptFilter(selectedDepartmentId);
  }, [selectedDepartmentId]);
  const [users, setUsers] = useState<
    Array<{
      id: number;
      email: string;
      fullName: string;
      role: string;
      isActive: boolean;
      emailVerified: boolean;
      createdAt: string;
    }>
  >([]);
  const [policies, setPolicies] = useState<
    Array<{
      id: number;
      name: string;
      category: ComplaintCategory;
      priority: PriorityLevel;
      targetHours: number;
      warningThresholdPercent: number;
      autoEscalateOnBreach: boolean;
    }>
  >([]);
  const [logs, setLogs] = useState<
    Array<{
      id: number;
      action: string;
      entityType: string;
      entityId: string | null;
      actorRole: string | null;
      actorName: string | null;
      detailsJson: Record<string, unknown> | null;
      createdAt: string;
    }>
  >([]);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Forms
  const [workerForm, setWorkerForm] = useState({
    fullName: '',
    email: '',
    password: '',
    employeeId: '',
    departmentId: '',
    assignedArea: '',
    specialization: '',
  });
  const [editingWorker, setEditingWorker] = useState<{
    userId: number;
    fullName: string;
    phone: string;
    departmentId: string;
    assignedArea: string;
    specialization: string;
    isAvailable: boolean;
  } | null>(null);
  const [resetWorkerPwd, setResetWorkerPwd] = useState('');
  const [editingDept, setEditingDept] = useState<{
    id: number;
    code: string;
    name: string;
    description: string;
    defaultSlaHours: string;
    isActive: boolean;
  } | null>(null);
  const [userCreateForm, setUserCreateForm] = useState({
    fullName: '',
    email: '',
    password: '',
    role: 'ADMINISTRATOR' as 'WORKER' | 'ADMINISTRATOR',
    employeeId: '',
    departmentId: '',
    assignedArea: '',
    specialization: '',
  });
  const [deptForm, setDeptForm] = useState({
    code: '',
    name: '',
    description: '',
    defaultSlaHours: '24',
  });
  const [slaForm, setSlaForm] = useState({
    name: '',
    category: 'GARBAGE' as ComplaintCategory,
    priority: 'HIGH' as PriorityLevel,
    targetHours: '24',
    warningThresholdPercent: '75',
    autoEscalateOnBreach: true,
  });

  useEffect(() => {
    setTab(defaultTab);
  }, [defaultTab]);

  const loadAll = (deptIdOverride = workerDeptFilter) => {
    if (isShellPreview) return;
    fetchAdminWorkers(deptIdOverride || undefined).then((r) => setWorkers(r.workers)).catch(() => null);
    fetchAdminDepartments()
      .then((r) => {
        setDepartments(r.departments);
        onDepartmentsChanged?.();
      })
      .catch(() => null);
    fetchAdminUsers().then((r) => setUsers(r.users)).catch(() => null);
    fetchSlaPolicies().then((r) => setPolicies(r.policies)).catch(() => null);
    fetchAuditLogs().then((r) => setLogs(r.logs)).catch(() => null);
  };

  useEffect(() => {
    loadAll(workerDeptFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview, workerDeptFilter]);

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: 'workers', label: t('ui.adminUi.tabWorkers') },
    { key: 'departments', label: t('ui.adminUi.tabDepartments') },
    { key: 'users', label: t('ui.adminUi.tabUsers') },
    { key: 'sla', label: t('ui.adminUi.tabSla') },
    { key: 'audit', label: t('ui.adminUi.tabAudit') },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
          {t('admin.operationsTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('admin.operationsSubtitle')}
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        {tabs.map((tb) => (
          <button
            key={tb.key}
            type="button"
            onClick={() => {
              setTab(tb.key);
              setFeedback(null);
            }}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              tab === tb.key
                ? 'bg-[#0F6A52] text-white'
                : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {tb.label}
          </button>
        ))}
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

      {tab === 'workers' && (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setFeedback(null);
              try {
                const res = await authorizeWorker({
                  email: workerForm.email.trim(),
                  fullName: workerForm.fullName.trim() || undefined,
                  password: workerForm.password || undefined,
                  employeeId: workerForm.employeeId.trim(),
                  departmentId: Number(workerForm.departmentId),
                  assignedArea: workerForm.assignedArea.trim(),
                  specialization: workerForm.specialization.trim() || undefined,
                });
                setWorkerForm({
                  fullName: '',
                  email: '',
                  password: '',
                  employeeId: '',
                  departmentId: '',
                  assignedArea: '',
                  specialization: '',
                });
                setFeedback({
                  type: 'ok',
                  text: res.created
                    ? t('ui.messages.workerAuthCreated')
                    : t('ui.messages.workerAuthPromoted'),
                });
                loadAll();
              } catch (err) {
                setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.workerAuthFailed') });
              }
            }}
            className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div>
              <h2 className="font-display text-base font-semibold">{t('ui.adminUi.createPromoteWorker')}</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {t('ui.adminUi.createPromoteWorkerDesc')}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <input
                type="text"
                placeholder={t('ui.adminOps.phNewWorkerName')}
                value={workerForm.fullName}
                onChange={(e) => setWorkerForm((s) => ({ ...s, fullName: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <input
                type="email"
                required
                placeholder={t('ui.adminOps.phWorkerEmail')}
                value={workerForm.email}
                onChange={(e) => setWorkerForm((s) => ({ ...s, email: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <input
                type="password"
                minLength={8}
                placeholder={t('ui.adminOps.phTempPwdNewOnly')}
                value={workerForm.password}
                onChange={(e) => setWorkerForm((s) => ({ ...s, password: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <input
                type="text"
                required
                placeholder={t('ui.adminOps.phEmployeeIdExample')}
                value={workerForm.employeeId}
                onChange={(e) => setWorkerForm((s) => ({ ...s, employeeId: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <select
                required
                value={workerForm.departmentId}
                onChange={(e) => setWorkerForm((s) => ({ ...s, departmentId: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              >
                <option value="">{t('admin.selectDepartment')}</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {tDepartment(t, d.name)}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                placeholder={t('admin.assignedArea')}
                value={workerForm.assignedArea}
                onChange={(e) => setWorkerForm((s) => ({ ...s, assignedArea: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <input
                type="text"
                placeholder={t('admin.specialization')}
                value={workerForm.specialization}
                onChange={(e) => setWorkerForm((s) => ({ ...s, specialization: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 sm:col-span-2 lg:col-span-3"
              />
            </div>
            <button
              type="submit"
              disabled={isShellPreview}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
            >
              {t('ui.adminUi.saveWorkerAccount')}
            </button>
          </form>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <p className="text-xs text-slate-500">
              {workerDeptFilter
                ? t('ui.adminOps.showingWorkersDept', { count: workers.length })
                : t('ui.adminOps.showingWorkersAll', { count: workers.length })}
            </p>
            <select
              aria-label={t('ui.adminOps.filterWorkersByDept')}
              value={workerDeptFilter}
              onChange={(e) => setWorkerDeptFilter(e.target.value)}
              className="px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
            >
              <option value="">{t('ui.complaints.allDepartments')}</option>
              {departments.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {tDepartment(t, d.name)}
                </option>
              ))}
            </select>
          </div>

          {isShellPreview || workers.length === 0 ? (
            <EmptyState
              title={t('common.noRecords')}
              description={t('ui.adminUi.createPromoteWorkerDesc')}
            />
          ) : (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">{t('admin.employeeId')}</th>
                    <th className="px-5 py-3">{t('common.fullName')}</th>
                    <th className="px-5 py-3">{t('common.department')}</th>
                    <th className="px-5 py-3">{t('admin.assignedArea')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colTasks')}</th>
                    <th className="px-5 py-3">{t('worker.karmaScore')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colAvailability')}</th>
                    <th className="px-5 py-3 text-right">{t('common.edit')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {workers.map((w) => (
                    <tr key={w.userId}>
                      <td className="px-5 py-3 font-mono text-xs">{w.employeeId}</td>
                      <td className="px-5 py-3">
                        <div className="font-medium">{w.fullName}</div>
                        <div className="text-xs text-slate-500">{w.email}</div>
                      </td>
                      <td className="px-5 py-3">
                        <div>{tDepartment(t, w.departmentName)}</div>
                        {w.specialization && (
                          <div className="text-xs text-slate-500">{w.specialization}</div>
                        )}
                      </td>
                      <td className="px-5 py-3">{w.assignedArea}</td>
                      <td className="px-5 py-3 font-mono text-xs tabular-nums">
                        {w.activeTasks ?? 0} / {w.completedTasks ?? 0}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs">
                        {w.civicTrustScore !== null && w.civicTrustScore !== undefined
                          ? `${w.civicTrustScore}/100`
                          : '—'}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs">
                        {w.isAvailable ? t('common.active') : t('common.inactive')}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setResetWorkerPwd('');
                            setEditingWorker({
                              userId: w.userId,
                              fullName: w.fullName,
                              phone: w.phone ?? '',
                              departmentId: String(w.departmentId),
                              assignedArea: w.assignedArea,
                              specialization: w.specialization ?? '',
                              isAvailable: w.isAvailable,
                            });
                          }}
                          className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                        >
                          {t('common.edit')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {editingWorker && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFeedback(null);
                try {
                  await adminUpdateWorker(editingWorker.userId, {
                    fullName: editingWorker.fullName.trim() || undefined,
                    phone: editingWorker.phone.trim() || null,
                    departmentId: editingWorker.departmentId ? Number(editingWorker.departmentId) : undefined,
                    assignedArea: editingWorker.assignedArea.trim() || undefined,
                    specialization: editingWorker.specialization.trim() || null,
                    isAvailable: editingWorker.isAvailable,
                  });
                  setEditingWorker(null);
                  setFeedback({ type: 'ok', text: t('ui.messages.workerProfileUpdated') });
                  loadAll();
                } catch (err) {
                  setFeedback({
                    type: 'err',
                    text: err instanceof Error ? err.message : t('ui.messages.workerProfileUpdateFailed'),
                  });
                }
              }}
              className="bg-white dark:bg-[#111A22] border border-[#0F6A52]/40 rounded-xl p-6 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-semibold">{t('ui.adminUi.editWorkerProfile')}</h2>
                <button
                  type="button"
                  onClick={() => setEditingWorker(null)}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  {t('common.cancel')}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  placeholder={t('common.fullName')}
                  value={editingWorker.fullName}
                  onChange={(e) => setEditingWorker((s) => (s ? { ...s, fullName: e.target.value } : s))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <input
                  type="text"
                  placeholder={t('ui.adminOps.phPhoneOptional')}
                  value={editingWorker.phone}
                  onChange={(e) => setEditingWorker((s) => (s ? { ...s, phone: e.target.value } : s))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <select
                  required
                  value={editingWorker.departmentId}
                  onChange={(e) => setEditingWorker((s) => (s ? { ...s, departmentId: e.target.value } : s))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                >
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {tDepartment(t, d.name)}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  placeholder={t('ui.adminOps.phAssignedAreaZone')}
                  value={editingWorker.assignedArea}
                  onChange={(e) => setEditingWorker((s) => (s ? { ...s, assignedArea: e.target.value } : s))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <input
                  type="text"
                  placeholder={t('ui.adminOps.phSpecializationOptional')}
                  value={editingWorker.specialization}
                  onChange={(e) => setEditingWorker((s) => (s ? { ...s, specialization: e.target.value } : s))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <label className="inline-flex items-center gap-2 text-sm px-2">
                  <input
                    type="checkbox"
                    checked={editingWorker.isAvailable}
                    onChange={(e) => setEditingWorker((s) => (s ? { ...s, isAvailable: e.target.checked } : s))}
                  />
                  {t('ui.adminOps.availableForAssignment')}
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240]"
                >
                  {t('common.saveChanges')}
                </button>
              </div>

              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  <KeyRound className="w-3.5 h-3.5" />
                  {t('ui.adminUi.workerPwdResetTitle')}
                </div>
                <p className="text-[11px] text-slate-500">
                  {t('ui.adminUi.workerPwdResetDesc')}
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="password"
                    minLength={8}
                    value={resetWorkerPwd}
                    onChange={(e) => setResetWorkerPwd(e.target.value)}
                    placeholder={t('admin.workerPassword')}
                    className="flex-1 min-w-[220px] px-3 py-2 text-xs rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (resetWorkerPwd.length < 8) {
                        setFeedback({ type: 'err', text: t('ui.messages.tempPwdMin') });
                        return;
                      }
                      setFeedback(null);
                      try {
                        const res = await adminResetWorkerPassword(editingWorker.userId, resetWorkerPwd);
                        setResetWorkerPwd('');
                        setFeedback({ type: 'ok', text: res.message });
                        loadAll();
                      } catch (err) {
                        setFeedback({
                          type: 'err',
                          text: err instanceof Error ? err.message : t('ui.messages.resetWorkerPwdFailed'),
                        });
                      }
                    }}
                    className="px-4 py-2 text-xs font-semibold rounded-lg border border-amber-400 text-amber-900 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                  >
                    {t('ui.adminUi.resetPwdRevokeBtn')}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {tab === 'departments' && (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setFeedback(null);
              try {
                await createDepartment({
                  code: deptForm.code.trim().toUpperCase(),
                  name: deptForm.name.trim(),
                  description: deptForm.description.trim() || undefined,
                  defaultSlaHours: Number(deptForm.defaultSlaHours),
                });
                setDeptForm({ code: '', name: '', description: '', defaultSlaHours: '24' });
                setFeedback({ type: 'ok', text: t('ui.messages.deptSaved') });
                loadAll();
              } catch (err) {
                setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.deptSaveFailed') });
              }
            }}
            className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <h2 className="font-display text-base font-semibold">{t('ui.adminUi.addDepartment')}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                type="text"
                required
                placeholder={t('ui.adminOps.phDeptCodeExample')}
                value={deptForm.code}
                onChange={(e) => setDeptForm((s) => ({ ...s, code: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <input
                type="text"
                required
                placeholder={t('common.department')}
                value={deptForm.name}
                onChange={(e) => setDeptForm((s) => ({ ...s, name: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <input
                type="number"
                min={1}
                required
                placeholder={t('ui.adminUi.colTarget')}
                value={deptForm.defaultSlaHours}
                onChange={(e) => setDeptForm((s) => ({ ...s, defaultSlaHours: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <button
                type="submit"
                disabled={isShellPreview}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
              >
                {t('ui.adminUi.saveDepartment')}
              </button>
            </div>
            <input
              type="text"
              placeholder={t('ui.adminOps.phDeptScopeOptional')}
              value={deptForm.description}
              onChange={(e) => setDeptForm((s) => ({ ...s, description: e.target.value }))}
              className="w-full px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </form>

          {editingDept && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setFeedback(null);
                try {
                  await updateDepartment(editingDept.id, {
                    name: editingDept.name.trim(),
                    description: editingDept.description.trim() || null,
                    defaultSlaHours: Number(editingDept.defaultSlaHours),
                    isActive: editingDept.isActive,
                  });
                  setEditingDept(null);
                  setFeedback({ type: 'ok', text: t('ui.messages.deptUpdated', { code: editingDept.code }) });
                  loadAll();
                } catch (err) {
                  setFeedback({
                    type: 'err',
                    text: err instanceof Error ? err.message : t('ui.messages.deptUpdateFailed'),
                  });
                }
              }}
              className="bg-white dark:bg-[#111A22] border border-[#0F6A52]/40 rounded-xl p-6 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-semibold">
                  {t('ui.adminOps.editDeptWithCode', { code: editingDept.code })}
                </h2>
                <button
                  type="button"
                  onClick={() => setEditingDept(null)}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  {t('common.cancel')}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  value={editingDept.name}
                  onChange={(e) => setEditingDept((s) => (s ? { ...s, name: e.target.value } : s))}
                  placeholder={t('ui.adminOps.phDeptName')}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <input
                  type="number"
                  min={1}
                  max={720}
                  required
                  value={editingDept.defaultSlaHours}
                  onChange={(e) =>
                    setEditingDept((s) => (s ? { ...s, defaultSlaHours: e.target.value } : s))
                  }
                  placeholder={t('ui.adminOps.phDefaultSlaHours')}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <label className="inline-flex items-center gap-2 text-sm px-2">
                  <input
                    type="checkbox"
                    checked={editingDept.isActive}
                    onChange={(e) =>
                      setEditingDept((s) => (s ? { ...s, isActive: e.target.checked } : s))
                    }
                  />
                  {t('ui.adminUi.deptActive')}
                </label>
              </div>
              <input
                type="text"
                value={editingDept.description}
                onChange={(e) =>
                  setEditingDept((s) => (s ? { ...s, description: e.target.value } : s))
                }
                placeholder={t('ui.adminOps.phDeptScope')}
                className="w-full px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <button
                type="submit"
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240]"
              >
                {t('ui.adminUi.saveDepartmentChanges')}
              </button>
            </form>
          )}

          {isShellPreview || departments.length === 0 ? (
            <EmptyState
              title={t('ui.adminOps.noDepartmentsTitle')}
              description={t('ui.adminOps.noDepartmentsDesc')}
            />
          ) : (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3">{t('common.department')}</th>
                    <th className="px-4 py-3">{t('common.status')}</th>
                    <th className="px-4 py-3 text-right">{t('ui.complaints.colSla')}</th>
                    <th className="px-4 py-3 text-right">{t('ui.adminUi.tabWorkers')}</th>
                    <th className="px-4 py-3 text-right">{t('nav.complaints')}</th>
                    <th className="px-4 py-3 text-right">{t('ui.adminUi.colPendingOverdue')}</th>
                    <th className="px-4 py-3 text-right">{t('ui.adminUi.colResolution')}</th>
                    <th className="px-4 py-3 text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {departments.map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-3">
                        <div className="font-medium">{tDepartment(t, d.name)}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {d.code}{d.description ? ` · ${d.description}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">
                        {d.isActive !== false ? (
                          <span className="text-emerald-700 dark:text-emerald-400">{t('common.active')}</span>
                        ) : (
                          <span className="text-slate-500">{t('common.inactive')}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-right tabular-nums">{d.defaultSlaHours}{t('common.hours')}</td>
                      <td className="px-4 py-3 font-mono text-xs text-right tabular-nums">
                        {d.activeWorkerCount ?? 0}/{d.workerCount ?? 0}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-right tabular-nums">
                        {d.totalComplaints ?? 0}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-right tabular-nums">
                        {d.pendingComplaints ?? 0} /{' '}
                        <span className={(d.overdueComplaints ?? 0) > 0 ? 'text-red-600 dark:text-red-400 font-semibold' : ''}>
                          {d.overdueComplaints ?? 0}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-right tabular-nums">
                        {d.resolutionRatePercent !== null && d.resolutionRatePercent !== undefined
                          ? `${d.resolutionRatePercent}%`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectDepartment?.(String(d.id));
                            navigate('/admin/complaints');
                          }}
                          className="font-semibold text-slate-600 dark:text-slate-300 hover:underline"
                        >
                          {t('nav.complaints')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectDepartment?.(String(d.id));
                            setTab('workers');
                          }}
                          className="font-semibold text-slate-600 dark:text-slate-300 hover:underline"
                        >
                          {t('ui.adminUi.tabWorkers')}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingDept({
                              id: d.id,
                              code: d.code,
                              name: d.name,
                              description: d.description ?? '',
                              defaultSlaHours: String(d.defaultSlaHours),
                              isActive: d.isActive !== false,
                            })
                          }
                          className="font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                        >
                          {t('common.edit')}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            setFeedback(null);
                            try {
                              const nextActive = d.isActive === false;
                              await updateDepartment(d.id, { isActive: nextActive });
                              setFeedback({
                                type: 'ok',
                                text: t('ui.messages.deptStatusMsg', {
                                  name: tDepartment(t, d.name),
                                  status: nextActive ? t('common.active') : t('common.inactive'),
                                }),
                              });
                              loadAll();
                            } catch (err) {
                              setFeedback({
                                type: 'err',
                                text: err instanceof Error ? err.message : t('ui.messages.deptStatusFailed'),
                              });
                            }
                          }}
                          className="font-semibold text-amber-700 dark:text-amber-400 hover:underline"
                        >
                          {d.isActive !== false ? t('admin.deactivateWorker') : t('admin.activateWorker')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'users' && (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setFeedback(null);
              try {
                await adminCreateUser({
                  fullName: userCreateForm.fullName.trim(),
                  email: userCreateForm.email.trim(),
                  password: userCreateForm.password,
                  role: userCreateForm.role,
                  ...(userCreateForm.role === 'WORKER'
                    ? {
                        employeeId: userCreateForm.employeeId.trim(),
                        departmentId: Number(userCreateForm.departmentId),
                        assignedArea: userCreateForm.assignedArea.trim(),
                        specialization: userCreateForm.specialization.trim() || undefined,
                      }
                    : {}),
                });
                setUserCreateForm({
                  fullName: '',
                  email: '',
                  password: '',
                  role: 'ADMINISTRATOR',
                  employeeId: '',
                  departmentId: '',
                  assignedArea: '',
                  specialization: '',
                });
                setFeedback({ type: 'ok', text: t('ui.messages.accountCreated', { role: tRole(t, userCreateForm.role) }) });
                loadAll();
              } catch (err) {
                setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.accountCreateFailed') });
              }
            }}
            className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div>
              <h2 className="font-display text-base font-semibold">{t('ui.adminUi.createPrivilegedUser')}</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {t('ui.adminUi.createPrivilegedUserDesc')}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                type="text"
                required
                placeholder={t('common.fullName')}
                value={userCreateForm.fullName}
                onChange={(e) => setUserCreateForm((s) => ({ ...s, fullName: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <input
                type="email"
                required
                placeholder={t('ui.adminOps.phAdminEmail')}
                value={userCreateForm.email}
                onChange={(e) => setUserCreateForm((s) => ({ ...s, email: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder={t('admin.workerPassword')}
                value={userCreateForm.password}
                onChange={(e) => setUserCreateForm((s) => ({ ...s, password: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
              <select
                value={userCreateForm.role}
                onChange={(e) =>
                  setUserCreateForm((s) => ({ ...s, role: e.target.value as 'WORKER' | 'ADMINISTRATOR' }))
                }
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              >
                <option value="ADMINISTRATOR">{tRole(t, 'ADMINISTRATOR')}</option>
                <option value="WORKER">{tRole(t, 'WORKER')}</option>
              </select>
            </div>
            {userCreateForm.role === 'WORKER' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  placeholder={t('admin.employeeId')}
                  value={userCreateForm.employeeId}
                  onChange={(e) => setUserCreateForm((s) => ({ ...s, employeeId: e.target.value }))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <select
                  required
                  value={userCreateForm.departmentId}
                  onChange={(e) => setUserCreateForm((s) => ({ ...s, departmentId: e.target.value }))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                >
                  <option value="">{t('admin.selectDepartment')}</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {tDepartment(t, d.name)}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  placeholder={t('admin.assignedArea')}
                  value={userCreateForm.assignedArea}
                  onChange={(e) => setUserCreateForm((s) => ({ ...s, assignedArea: e.target.value }))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
                <input
                  type="text"
                  placeholder={t('admin.specialization')}
                  value={userCreateForm.specialization}
                  onChange={(e) => setUserCreateForm((s) => ({ ...s, specialization: e.target.value }))}
                  className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                />
              </div>
            )}
            <button
              type="submit"
              disabled={isShellPreview}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
            >
              {t('ui.adminUi.createAccount')}
            </button>
          </form>

          {isShellPreview || users.length === 0 ? (
            <EmptyState
              title={t('common.noRecords')}
              description={t('ui.adminUi.createPrivilegedUserDesc')}
            />
          ) : (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">{t('common.fullName')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colRole')}</th>
                    <th className="px-5 py-3">{t('common.status')}</th>
                    <th className="px-5 py-3">{t('common.createdAt')}</th>
                    <th className="px-5 py-3 text-right">{t('ui.adminUi.colControl')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td className="px-5 py-3">
                        <div className="font-medium">{u.fullName}</div>
                        <div className="text-xs text-slate-500">{u.email}</div>
                      </td>
                      <td className="px-5 py-3 font-mono text-xs">{tRole(t, u.role)}</td>
                      <td className="px-5 py-3 font-mono text-xs">
                        {u.isActive ? t('common.active') : t('common.disabled')}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs text-slate-500">
                        {formatLocalizedDate(u.createdAt, i18n.language)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await toggleUserActive(u.id, !u.isActive);
                              setFeedback({
                                type: 'ok',
                                text: t('ui.messages.userStatusMsg', {
                                  email: u.email,
                                  status: u.isActive ? t('common.disabled') : t('common.active'),
                                }),
                              });
                              loadAll();
                            } catch (err) {
                              setFeedback({
                                type: 'err',
                                text: err instanceof Error ? err.message : t('ui.messages.userStatusFailed'),
                              });
                            }
                          }}
                          className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                        >
                          {u.isActive ? t('ui.adminUi.disable') : t('ui.adminUi.enable')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'sla' && (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setFeedback(null);
              try {
                await saveSlaPolicy({
                  name: slaForm.name.trim(),
                  category: slaForm.category,
                  priority: slaForm.priority,
                  targetHours: Number(slaForm.targetHours),
                  warningThresholdPercent: Number(slaForm.warningThresholdPercent),
                  autoEscalateOnBreach: slaForm.autoEscalateOnBreach,
                });
                setSlaForm((s) => ({ ...s, name: '' }));
                setFeedback({ type: 'ok', text: t('ui.messages.slaPolicySaved') });
                loadAll();
              } catch (err) {
                setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.slaPolicySaveFailed') });
              }
            }}
            className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div>
              <h2 className="font-display text-base font-semibold">{t('ui.adminUi.createUpdateSla')}</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {t('ui.adminUi.createUpdateSlaDesc')}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
              <input
                type="text"
                required
                placeholder={t('ui.adminUi.colPolicy')}
                value={slaForm.name}
                onChange={(e) => setSlaForm((s) => ({ ...s, name: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 lg:col-span-2"
              />
              <select
                value={slaForm.category}
                onChange={(e) => setSlaForm((s) => ({ ...s, category: e.target.value as ComplaintCategory }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              >
                <option value="GARBAGE">{tCategory(t, 'GARBAGE')}</option>
                <option value="POTHOLE_ROAD_DAMAGE">{tCategory(t, 'POTHOLE_ROAD_DAMAGE')}</option>
                <option value="BLOCKED_DRAINAGE">{tCategory(t, 'BLOCKED_DRAINAGE')}</option>
                <option value="WATERLOGGING">{tCategory(t, 'WATERLOGGING')}</option>
                <option value="OTHER">{tCategory(t, 'OTHER')}</option>
              </select>
              <select
                value={slaForm.priority}
                onChange={(e) => setSlaForm((s) => ({ ...s, priority: e.target.value as PriorityLevel }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              >
                <option value="LOW">{tPriority(t, 'LOW')}</option>
                <option value="MEDIUM">{tPriority(t, 'MEDIUM')}</option>
                <option value="HIGH">{tPriority(t, 'HIGH')}</option>
                <option value="CRITICAL">{tPriority(t, 'CRITICAL')}</option>
              </select>
              <input
                type="number"
                min={1}
                required
                value={slaForm.targetHours}
                onChange={(e) => setSlaForm((s) => ({ ...s, targetHours: e.target.value }))}
                className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                title={t('ui.adminUi.colTarget')}
              />
              <button
                type="submit"
                disabled={isShellPreview}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
              >
                {t('ui.adminUi.savePolicy')}
              </button>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
              <input
                type="checkbox"
                checked={slaForm.autoEscalateOnBreach}
                onChange={(e) => setSlaForm((s) => ({ ...s, autoEscalateOnBreach: e.target.checked }))}
              />
              {t('ui.adminUi.autoEscalateLabel', { percent: slaForm.warningThresholdPercent })}
            </label>
          </form>

          {isShellPreview || policies.length === 0 ? (
            <EmptyState
              title={t('common.noRecords')}
              description={t('ui.adminUi.createUpdateSlaDesc')}
            />
          ) : (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">{t('ui.adminUi.colPolicy')}</th>
                    <th className="px-5 py-3">{t('common.category')}</th>
                    <th className="px-5 py-3">{t('common.priority')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colTarget')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colWarning')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colAutoEscalate')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {policies.map((p) => (
                    <tr key={p.id}>
                      <td className="px-5 py-3 font-medium">{p.name}</td>
                      <td className="px-5 py-3 font-mono text-xs">{tCategory(t, p.category)}</td>
                      <td className="px-5 py-3 font-mono text-xs">{tPriority(t, p.priority)}</td>
                      <td className="px-5 py-3 font-mono text-xs tabular-nums">{p.targetHours}{t('common.hours')}</td>
                      <td className="px-5 py-3 font-mono text-xs tabular-nums">{p.warningThresholdPercent}%</td>
                      <td className="px-5 py-3 font-mono text-xs">{p.autoEscalateOnBreach ? t('common.yes') : t('common.no')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div>
          {isShellPreview || logs.length === 0 ? (
            <EmptyState
              title={t('common.noRecords')}
              description={t('common.shellPreviewDesc')}
            />
          ) : (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">{t('ui.adminUi.colTimestamp')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colAction')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colEntity')}</th>
                    <th className="px-5 py-3">{t('ui.adminUi.colActor')}</th>
                    <th className="px-5 py-3">{t('common.details')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-5 py-3 font-mono text-xs whitespace-nowrap text-slate-500">
                        {formatLocalizedDate(l.createdAt, i18n.language)}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs font-medium">{l.action}</td>
                      <td className="px-5 py-3 font-mono text-xs">
                        {l.entityType}
                        {l.entityId ? ` #${l.entityId}` : ''}
                      </td>
                      <td className="px-5 py-3 text-xs">
                        {l.actorName ?? t('ui.adminOps.systemActor')} · {l.actorRole ? tRole(t, l.actorRole) : t('ui.adminOps.systemActor')}
                      </td>
                      <td className="px-5 py-3 font-mono text-[11px] text-slate-500 max-w-xs truncate">
                        {l.detailsJson ? JSON.stringify(l.detailsJson) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
