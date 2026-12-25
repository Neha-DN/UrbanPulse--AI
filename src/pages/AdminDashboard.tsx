import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LayoutDashboard,
  ClipboardList,
  Recycle,
  Factory,
  Users,
  BarChart3,
  MapPin,
  Bell,
  Database,
  Clock,
  CheckCircle2,
  AlertCircle,
  Award,
  Activity,
  Sparkles,
  MessageSquare,
  FileDown,
  Settings,
  ShieldCheck,
  Building2,
} from 'lucide-react';
import { PortalShell, type PortalNavItem } from '../components/PortalShell.tsx';
import { tAiStatus, tDepartment, tModelDomain, tModelReason } from '../i18n/helpers.ts';
import {
  adminCheckSlaBreaches,
  fetchAdminDepartments,
  fetchAdminSummary,
  fetchSystemReadiness,
  seedDemoData,
  testDatabaseConnectivity,
  type AdminDepartmentItem,
} from '../services/api.ts';
import type { SystemReadinessResponse } from '../types/domain.ts';
import { AdminComplaintsPage } from './admin/AdminComplaintsPage.tsx';
import { AdminWastePage } from './admin/AdminWastePage.tsx';
import { AdminFacilitiesPage } from './admin/AdminFacilitiesPage.tsx';
import { AdminOperationsPage } from './admin/AdminOperationsPage.tsx';
import { AdminAnalyticsPage } from './admin/AdminAnalyticsPage.tsx';
import { AdminMapPage } from './admin/AdminMapPage.tsx';
import { AdminKarmaPage } from './admin/AdminKarmaPage.tsx';
import { AdminRoadImpactPage } from './admin/AdminRoadImpactPage.tsx';
import { AdminInsightsPage } from './admin/AdminInsightsPage.tsx';
import { NotificationsPage } from './NotificationsPage.tsx';

export type AdminSection =
  | 'overview'
  | 'complaints'
  | 'waste'
  | 'facilities'
  | 'workers'
  | 'departments'
  | 'users'
  | 'sla'
  | 'audit'
  | 'analytics'
  | 'roadImpact'
  | 'karma'
  | 'aiAnalysis'
  | 'feedback'
  | 'reports'
  | 'settings'
  | 'map'
  | 'notifications';

export function AdminDashboard({
  section = 'overview',
  isShellPreview = false,
}: {
  section?: AdminSection;
  isShellPreview?: boolean;
}) {
  const { t } = useTranslation();
  const adminNav: PortalNavItem[] = [
    { label: t('nav.adminDashboard'), to: '/admin', icon: LayoutDashboard },
    { label: t('nav.complaints'), to: '/admin/complaints', icon: ClipboardList },
    { label: t('ui.adminUi.tabDepartments'), to: '/admin/departments', icon: Building2 },
    { label: t('nav.operations'), to: '/admin/operations', icon: Users },
    { label: t('nav.karma'), to: '/admin/civic-trust', icon: Award },
    { label: t('nav.sla'), to: '/admin/sla', icon: Clock },
    { label: t('nav.facilities'), to: '/admin/facilities', icon: Factory },
    { label: t('nav.waste'), to: '/admin/waste', icon: Recycle },
    { label: t('nav.insights'), to: '/admin/ai-analysis', icon: Sparkles },
    { label: t('ui.adminUi.feedbackTitle'), to: '/admin/feedback', icon: MessageSquare },
    { label: t('nav.roadImpactAdmin'), to: '/admin/road-impact', icon: Activity },
    { label: t('nav.analytics'), to: '/admin/analytics', icon: BarChart3 },
    { label: t('nav.reports'), to: '/admin/reports', icon: FileDown },
    { label: t('nav.liveMap'), to: '/admin/map', icon: MapPin },
    { label: t('nav.auditLogs'), to: '/admin/audit', icon: ShieldCheck },
    { label: t('nav.notifications'), to: '/admin/notifications', icon: Bell },
    { label: t('nav.settings'), to: '/admin/settings', icon: Settings },
  ];
  const sectionLabels: Record<AdminSection, string> = {
    overview: t('nav.adminDashboard'),
    complaints: t('nav.complaints'),
    waste: t('nav.waste'),
    facilities: t('nav.facilities'),
    workers: t('nav.workers'),
    departments: t('ui.adminUi.tabDepartments'),
    users: t('nav.operations'),
    sla: t('nav.sla'),
    audit: t('nav.auditLogs'),
    analytics: t('nav.analytics'),
    roadImpact: t('nav.roadImpactAdmin'),
    karma: t('nav.karma'),
    aiAnalysis: t('nav.insights'),
    feedback: t('ui.adminUi.feedbackTitle'),
    reports: t('nav.reports'),
    settings: t('nav.settings'),
    map: t('nav.liveMap'),
    notifications: t('nav.notifications'),
  };
  const [readiness, setReadiness] = useState<SystemReadinessResponse | null>(null);
  const [metrics, setMetrics] = useState<{
    totalComplaints: number;
    pendingComplaints: number;
    verifiedComplaints: number;
    assignedComplaints: number;
    inProgressComplaints: number;
    resolvedComplaints: number;
    closedComplaints: number;
    overdueComplaints: number;
    slaBreaches: number;
    activeFacilities: number;
    totalFacilities: number;
    wasteRecords: number;
    registeredWorkers: number;
    activeWorkers: number;
    auditEvents: number;
    openDisputes: number;
    resolutionRatePercent: number | null;
    slaCompliancePercent: number | null;
  } | null>(null);
  const [dbCheck, setDbCheck] = useState<{ status: 'idle' | 'testing' | 'ok' | 'error'; message?: string }>({
    status: 'idle',
  });
  const [actionMsg, setActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [departmentList, setDepartmentList] = useState<AdminDepartmentItem[]>([]);
  const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');

  const loadDepartments = () => {
    if (isShellPreview) return;
    fetchAdminDepartments()
      .then((res) => setDepartmentList(res.departments))
      .catch(() => null);
  };

  const loadSummary = (deptId = selectedDepartmentId) => {
    if (isShellPreview) return;
    setError(null);
    fetchAdminSummary(deptId || undefined)
      .then((res) => setMetrics(res.metrics))
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadAdminSummaryFailed')));
  };

  useEffect(() => {
    loadDepartments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  useEffect(() => {
    if (section !== 'overview') return;
    fetchSystemReadiness()
      .then(setReadiness)
      .catch(() => null);
    loadSummary(selectedDepartmentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview, section, selectedDepartmentId]);

  const handleDbCheck = async () => {
    setDbCheck({ status: 'testing' });
    try {
      const res = await testDatabaseConnectivity();
      setDbCheck({ status: 'ok', message: `${res.message} (${res.mode})` });
    } catch (err) {
      setDbCheck({
        status: 'error',
        message: err instanceof Error ? err.message : t('ui.messages.pgConnectionFailed'),
      });
    }
  };

  const handleSlaScan = async () => {
    setBusy(true);
    setActionMsg(null);
    try {
      const res = await adminCheckSlaBreaches();
      setActionMsg({
        type: 'ok',
        text: t('ui.messages.slaScanComplete', {
          breached: res.breachedFound,
          escalated: res.escalatedCount,
        }),
      });
      loadSummary();
    } catch (err) {
      setActionMsg({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.slaCheckFailed') });
    } finally {
      setBusy(false);
    }
  };

  const handleSeedDemo = async () => {
    setBusy(true);
    setActionMsg(null);
    try {
      const res = await seedDemoData();
      setActionMsg({ type: 'ok', text: res.message });
      loadSummary();
    } catch (err) {
      setActionMsg({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.demoSeedFailed') });
    } finally {
      setBusy(false);
    }
  };

  const renderContent = () => {
    switch (section) {
      case 'complaints':
        return (
          <AdminComplaintsPage
            isShellPreview={isShellPreview}
            selectedDepartmentId={selectedDepartmentId}
          />
        );
      case 'waste':
        return <AdminWastePage isShellPreview={isShellPreview} />;
      case 'facilities':
        return <AdminFacilitiesPage isShellPreview={isShellPreview} />;
      case 'workers':
        return (
          <AdminOperationsPage
            isShellPreview={isShellPreview}
            defaultTab="workers"
            selectedDepartmentId={selectedDepartmentId}
            onDepartmentsChanged={loadDepartments}
            onSelectDepartment={setSelectedDepartmentId}
          />
        );
      case 'departments':
        return (
          <AdminOperationsPage
            isShellPreview={isShellPreview}
            defaultTab="departments"
            selectedDepartmentId={selectedDepartmentId}
            onDepartmentsChanged={loadDepartments}
            onSelectDepartment={setSelectedDepartmentId}
          />
        );
      case 'users':
        return (
          <AdminOperationsPage
            isShellPreview={isShellPreview}
            defaultTab="users"
            selectedDepartmentId={selectedDepartmentId}
            onDepartmentsChanged={loadDepartments}
            onSelectDepartment={setSelectedDepartmentId}
          />
        );
      case 'sla':
        return (
          <AdminOperationsPage
            isShellPreview={isShellPreview}
            defaultTab="sla"
            selectedDepartmentId={selectedDepartmentId}
            onDepartmentsChanged={loadDepartments}
            onSelectDepartment={setSelectedDepartmentId}
          />
        );
      case 'audit':
        return (
          <AdminOperationsPage
            isShellPreview={isShellPreview}
            defaultTab="audit"
            selectedDepartmentId={selectedDepartmentId}
            onDepartmentsChanged={loadDepartments}
            onSelectDepartment={setSelectedDepartmentId}
          />
        );
      case 'analytics':
        return <AdminAnalyticsPage isShellPreview={isShellPreview} />;
      case 'roadImpact':
        return <AdminRoadImpactPage isShellPreview={isShellPreview} />;
      case 'karma':
        return <AdminKarmaPage isShellPreview={isShellPreview} />;
      case 'aiAnalysis':
        return <AdminInsightsPage mode="aiAnalysis" isShellPreview={isShellPreview} />;
      case 'feedback':
        return <AdminInsightsPage mode="feedback" isShellPreview={isShellPreview} />;
      case 'reports':
        return <AdminInsightsPage mode="reports" isShellPreview={isShellPreview} />;
      case 'settings':
        return <AdminInsightsPage mode="settings" isShellPreview={isShellPreview} />;
      case 'map':
        return <AdminMapPage isShellPreview={isShellPreview} />;
      case 'notifications':
        return <NotificationsPage isShellPreview={isShellPreview} />;
      default: {
        const kpis = [
          { label: t('admin.totalComplaints'), value: metrics ? metrics.totalComplaints : '—' },
          { label: t('enums.status.PENDING'), value: metrics ? metrics.pendingComplaints : '—' },
          { label: t('enums.status.VERIFIED'), value: metrics ? metrics.verifiedComplaints : '—' },
          { label: t('enums.status.ASSIGNED'), value: metrics ? metrics.assignedComplaints : '—' },
          { label: t('enums.status.IN_PROGRESS'), value: metrics ? metrics.inProgressComplaints : '—' },
          { label: t('admin.resolvedComplaints'), value: metrics ? metrics.resolvedComplaints + metrics.closedComplaints : '—' },
          { label: t('admin.slaBreached'), value: metrics ? metrics.overdueComplaints : '—' },
          { label: t('admin.activeWorkers'), value: metrics ? `${metrics.activeWorkers} / ${metrics.registeredWorkers}` : '—' },
          { label: t('admin.activeFacilities'), value: metrics ? metrics.totalFacilities : '—' },
          {
            label: t('enums.sla.resolvedOnTime'),
            value:
              metrics?.resolutionRatePercent !== null && metrics?.resolutionRatePercent !== undefined
                ? `${metrics.resolutionRatePercent}%`
                : '—',
          },
          {
            label: t('worker.slaAdherence'),
            value:
              metrics?.slaCompliancePercent !== null && metrics?.slaCompliancePercent !== undefined
                ? `${metrics.slaCompliancePercent}%`
                : '—',
          },
          { label: t('admin.resolveDispute'), value: metrics ? metrics.openDisputes : '—' },
        ];

        return (
          <div className="space-y-8">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  {t('admin.dashboardTitle')}
                </h1>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  {t('admin.dashboardSubtitle')}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleDbCheck}
                  disabled={dbCheck.status === 'testing'}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  <Database className="w-3.5 h-3.5" />
                  {dbCheck.status === 'testing' ? t('common.testing') : t('landing.testPostgres')}
                </button>
                <button
                  type="button"
                  onClick={handleSlaScan}
                  disabled={isShellPreview || busy}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  <Clock className="w-3.5 h-3.5" />
                  {t('nav.sla')}
                </button>
                <button
                  type="button"
                  onClick={handleSeedDemo}
                  disabled={isShellPreview || busy}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  {t('ui.seedDemoData')}
                </button>
              </div>
            </div>

            {error && (
              <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200">
                {error}
              </div>
            )}

            {actionMsg && (
              <div
                className={`px-4 py-3 rounded-lg border text-sm flex items-start gap-2 ${
                  actionMsg.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                    : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
                }`}
              >
                {actionMsg.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{actionMsg.text}</span>
              </div>
            )}

            {dbCheck.status !== 'idle' && dbCheck.message && (
              <div
                className={`px-4 py-3 rounded-lg border text-sm flex items-start gap-2 ${
                  dbCheck.status === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                    : 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                }`}
              >
                {dbCheck.status === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{dbCheck.message}</span>
              </div>
            )}

            <section className="grid grid-cols-2 lg:grid-cols-6 gap-4">
              {kpis.map((item) => (
                <div
                  key={item.label}
                  className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5"
                >
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {item.label}
                  </p>
                  <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {item.value}
                  </p>
                </div>
              ))}
            </section>

            {/* Honest AI Model Availability Registry */}
            <section className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('admin.insightsTitle')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {t('admin.insightsSubtitle')}
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-6 py-3 font-medium">{t('common.model')}</th>
                      <th className="px-6 py-3 font-medium">{t('common.category')}</th>
                      <th className="px-6 py-3 font-medium">{t('common.status')}</th>
                      <th className="px-6 py-3 font-medium">{t('common.notes')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {(readiness?.models ?? []).map((model) => (
                      <tr key={model.domain} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-6 py-4 font-medium text-slate-900 dark:text-slate-100">
                          {model.modelName}
                        </td>
                        <td className="px-6 py-4 text-xs text-slate-500 dark:text-slate-400">
                          {tModelDomain(t, model.domain)}
                        </td>
                        <td
                          className={`px-6 py-4 text-xs font-semibold ${
                            model.status === 'AVAILABLE'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {tAiStatus(t, model.status)}
                        </td>
                        <td className="px-6 py-4 text-xs text-slate-600 dark:text-slate-400 max-w-md">
                          {tModelReason(t, model.domain, model.status, model.reason)}
                        </td>
                      </tr>
                    ))}
                    {!readiness && (
                      <tr>
                        <td colSpan={4} className="px-6 py-6 text-slate-500 dark:text-slate-400">
                          {t('common.loading')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        );
      }
    }
  };

  const showDeptSelector =
    !isShellPreview &&
    departmentList.length > 0 &&
    ['overview', 'complaints', 'workers', 'departments'].includes(section);

  const activeDeptName = selectedDepartmentId
    ? tDepartment(t, departmentList.find((d) => String(d.id) === selectedDepartmentId)?.name)
    : t('common.all');

  return (
    <PortalShell
      role="ADMINISTRATOR"
      portalTitle={t('nav.adminPortal')}
      sectionLabel={sectionLabels[section]}
      navItems={adminNav}
      isShellPreview={isShellPreview}
    >
      {showDeptSelector && (
        <div className="mb-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A22]">
          <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
            <Building2 className="w-4 h-4 text-[#0F6A52] dark:text-emerald-400 shrink-0" />
            <span>
              {t('common.department')}: <strong className="text-slate-900 dark:text-slate-100">{activeDeptName}</strong>
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <select
              aria-label={t('admin.selectDepartment')}
              value={selectedDepartmentId}
              onChange={(e) => setSelectedDepartmentId(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            >
              <option value="">{t('common.all')}</option>
              {departmentList.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {tDepartment(t, d.name)}{d.isActive === false ? ` (${t('common.inactive')})` : ''}
                </option>
              ))}
            </select>
            {selectedDepartmentId && (
              <button
                type="button"
                onClick={() => setSelectedDepartmentId('')}
                className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline whitespace-nowrap"
              >
                {t('common.reset')}
              </button>
            )}
          </div>
        </div>
      )}
      {renderContent()}
    </PortalShell>
  );
}
