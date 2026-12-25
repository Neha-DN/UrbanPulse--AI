import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  LayoutDashboard,
  ClipboardCheck,
  Truck,
  TrendingUp,
  Bell,
  User,
  ArrowRight,
} from 'lucide-react';
import { PortalShell, type PortalNavItem } from '../components/PortalShell.tsx';
import { SlaText } from '../components/SlaBadge.tsx';
import { tDepartment, tKarmaBadge, tPriority, tStatus } from '../i18n/helpers.ts';
import { fetchWorkerSummary, fetchWorkerTasks, type ComplaintListItem } from '../services/api.ts';
import { WorkerTasksPage } from './worker/WorkerTasksPage.tsx';
import { WorkerWasteTasksPage } from './worker/WorkerWasteTasksPage.tsx';
import { WorkerPerformancePage } from './worker/WorkerPerformancePage.tsx';
import { WorkerProfilePage } from './worker/WorkerProfilePage.tsx';
import { NotificationsPage } from './NotificationsPage.tsx';

export type WorkerSection =
  | 'overview'
  | 'tasks'
  | 'waste'
  | 'performance'
  | 'notifications'
  | 'profile';

export function WorkerDashboard({
  section = 'overview',
  isShellPreview = false,
}: {
  section?: WorkerSection;
  isShellPreview?: boolean;
}) {
  const { t } = useTranslation();
  const workerNav: PortalNavItem[] = [
    { label: t('nav.overview'), to: '/worker', icon: LayoutDashboard },
    { label: t('nav.myTasks'), to: '/worker/tasks', icon: ClipboardCheck },
    { label: t('nav.wasteTasks'), to: '/worker/waste', icon: Truck },
    { label: t('nav.performance'), to: '/worker/performance', icon: TrendingUp },
    { label: t('nav.notifications'), to: '/worker/notifications', icon: Bell },
    { label: t('nav.profile'), to: '/worker/profile', icon: User },
  ];
  const sectionLabels: Record<WorkerSection, string> = {
    overview: t('nav.overview'),
    tasks: t('nav.myTasks'),
    waste: t('nav.wasteTasks'),
    performance: t('nav.performance'),
    notifications: t('nav.notifications'),
    profile: t('nav.profile'),
  };
  const [summary, setSummary] = useState<{
    profile: { employeeId: string; assignedArea: string; departmentName: string; isAvailable?: boolean } | null;
    counts: {
      assigned: number;
      active: number;
      awaitingVerification: number;
      completed: number;
      overdue: number;
      highPriority: number;
    };
    karma: {
      karmaScore: number | null;
      karmaBadge: string;
      slaCompliancePercent: number | null;
      verificationSuccessPercent: number | null;
      avgCitizenRating: number | null;
      feedbackCount: number;
    } | null;
  } | null>(null);
  const [urgentTasks, setUrgentTasks] = useState<ComplaintListItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isShellPreview || section !== 'overview') return;
    fetchWorkerSummary()
      .then(setSummary)
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadWorkerMetricsFailed')));
    fetchWorkerTasks()
      .then((res) => setUrgentTasks(res.tasks.slice(0, 5)))
      .catch(() => null);
  }, [isShellPreview, section]);

  const renderContent = () => {
    switch (section) {
      case 'tasks':
        return <WorkerTasksPage isShellPreview={isShellPreview} />;
      case 'waste':
        return <WorkerWasteTasksPage isShellPreview={isShellPreview} />;
      case 'performance':
        return <WorkerPerformancePage isShellPreview={isShellPreview} />;
      case 'notifications':
        return <NotificationsPage isShellPreview={isShellPreview} />;
      case 'profile':
        return <WorkerProfilePage />;
      default: {
        const metrics = [
          { label: t('worker.assignedTasks'), value: summary ? summary.counts.assigned : '—' },
          { label: t('worker.inProgressTasks'), value: summary ? summary.counts.active : '—' },
          { label: t('worker.awaitingVerification'), value: summary ? summary.counts.awaitingVerification : '—' },
          { label: t('worker.completedTasks'), value: summary ? summary.counts.completed : '—' },
          { label: t('enums.sla.breached'), value: summary ? summary.counts.overdue : '—' },
          { label: `${t('enums.priority.HIGH')} / ${t('enums.priority.CRITICAL')}`, value: summary ? summary.counts.highPriority : '—' },
        ];

        return (
          <div className="space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  {t('worker.dashboardTitle')}
                </h1>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  {summary?.profile
                    ? `${summary.profile.employeeId} · ${tDepartment(t, summary.profile.departmentName)} · ${summary.profile.assignedArea} · ${summary.profile.isAvailable === false ? t('worker.unavailable') : t('worker.available')}`
                    : t('worker.dashboardSubtitle')}
                </p>
              </div>
              <Link
                to="/worker/tasks"
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] transition-colors whitespace-nowrap shrink-0"
              >
                {t('worker.tasksTitle')} <ArrowRight className="w-4 h-4" />
              </Link>
            </div>

            {error && (
              <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200">
                {error}
              </div>
            )}

            {/* Prominent Worker CivicTrust Score Banner */}
            <section className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#0F6A52] dark:text-emerald-400">
                  {t('worker.karmaScore')}
                </p>
                <div className="flex items-baseline gap-3">
                  <span className="font-mono text-3xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {summary?.karma?.karmaScore !== null && summary?.karma?.karmaScore !== undefined
                      ? `${summary.karma.karmaScore}`
                      : '—'}
                  </span>
                  <span className="text-sm font-medium text-slate-600 dark:text-slate-300">
                    {summary?.karma?.karmaBadge ? tKarmaBadge(t, summary.karma.karmaBadge) : t('common.noData')}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {t('worker.slaAdherence')}: {summary?.karma?.slaCompliancePercent !== null && summary?.karma?.slaCompliancePercent !== undefined ? `${summary.karma.slaCompliancePercent}%` : '—'} ·{' '}
                  {t('enums.status.VERIFIED')}: {summary?.karma?.verificationSuccessPercent !== null && summary?.karma?.verificationSuccessPercent !== undefined ? `${summary.karma.verificationSuccessPercent}%` : '—'} ·{' '}
                  {summary?.karma?.avgCitizenRating !== null && summary?.karma?.avgCitizenRating !== undefined ? `${summary.karma.avgCitizenRating}/5 (${summary.karma.feedbackCount})` : t('common.noData')}
                </p>
              </div>
              <Link
                to="/worker/performance"
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] whitespace-nowrap shrink-0"
              >
                {t('nav.performance')} <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </section>

            <section className="grid grid-cols-2 lg:grid-cols-6 gap-4">
              {metrics.map((item) => (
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

            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                    {t('worker.tasksTitle')}
                  </h2>
                  <Link
                    to="/worker/tasks"
                    className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                  >
                    {t('common.viewAll')}
                  </Link>
                </div>
                {urgentTasks.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                    {t('worker.noTasks')}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {urgentTasks.map((task) => (
                      <div key={task.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                        <div className="min-w-0">
                          <p className="font-medium truncate">{task.title}</p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {task.trackingCode} · {tPriority(t, task.priority)} · {tStatus(t, task.status)}
                          </p>
                        </div>
                        <SlaText deadlineIso={task.slaDeadlineAt} status={task.status} />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {t('landing.cap3Title')}
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {t('landing.cap3Body')}
                </p>
                <Link
                  to="/worker/waste"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline pt-1"
                >
                  {t('worker.wasteTasksTitle')} <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </section>
          </div>
        );
      }
    }
  };

  return (
    <PortalShell
      role="WORKER"
      portalTitle={t('nav.workerPortal')}
      sectionLabel={sectionLabels[section]}
      navItems={workerNav}
      isShellPreview={isShellPreview}
    >
      {renderContent()}
    </PortalShell>
  );
}
