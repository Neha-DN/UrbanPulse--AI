import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  LayoutDashboard,
  FilePlus2,
  ClipboardList,
  Recycle,
  MapPin,
  Bell,
  User,
  ArrowRight,
  Activity,
  FlaskConical,
} from 'lucide-react';
import { PortalShell, type PortalNavItem } from '../components/PortalShell.tsx';
import { SlaText } from '../components/SlaBadge.tsx';
import { tStatus } from '../i18n/helpers.ts';
import { fetchCitizenSummary, fetchComplaints, type ComplaintListItem } from '../services/api.ts';
import { ReportIssuePage } from './citizen/ReportIssuePage.tsx';
import { CitizenComplaintsPage } from './citizen/CitizenComplaintsPage.tsx';
import { CitizenWastePage } from './citizen/CitizenWastePage.tsx';
import { CitizenMapPage } from './citizen/CitizenMapPage.tsx';
import { CitizenProfilePage } from './citizen/CitizenProfilePage.tsx';
import { RoadImpactTrackerPage } from './citizen/RoadImpactTrackerPage.tsx';
import { NotificationsPage } from './NotificationsPage.tsx';

export type CitizenSection =
  | 'overview'
  | 'report'
  | 'complaints'
  | 'roadImpact'
  | 'waste'
  | 'map'
  | 'notifications'
  | 'profile';

export function CitizenDashboard({
  section = 'overview',
  isShellPreview = false,
}: {
  section?: CitizenSection;
  isShellPreview?: boolean;
}) {
  const { t } = useTranslation();
  const citizenNav: PortalNavItem[] = [
    { label: t('nav.overview'), to: '/citizen', icon: LayoutDashboard },
    { label: t('nav.reportIssue'), to: '/citizen/report', icon: FilePlus2 },
    { label: t('nav.myComplaints'), to: '/citizen/complaints', icon: ClipboardList },
    { label: t('nav.roadImpact'), to: '/citizen/road-impact', icon: Activity },
    { label: t('nav.myWaste'), to: '/citizen/waste', icon: Recycle },
    { label: t('nav.mapView'), to: '/citizen/map', icon: MapPin },
    { label: t('nav.notifications'), to: '/citizen/notifications', icon: Bell },
    { label: t('nav.profile'), to: '/citizen/profile', icon: User },
  ];
  const sectionLabels: Record<CitizenSection, string> = {
    overview: t('nav.overview'),
    report: t('nav.reportIssue'),
    complaints: t('nav.myComplaints'),
    roadImpact: t('nav.roadImpact'),
    waste: t('nav.myWaste'),
    map: t('nav.mapView'),
    notifications: t('nav.notifications'),
    profile: t('nav.profile'),
  };
  const [summary, setSummary] = useState<{
    counts: {
      total: number;
      pending: number;
      verified: number;
      inProgress: number;
      resolved: number;
      closed: number;
      rejected: number;
    };
  } | null>(null);
  const [recent, setRecent] = useState<ComplaintListItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isShellPreview || section !== 'overview') return;
    fetchCitizenSummary()
      .then(setSummary)
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadCitizenMetricsFailed')));
    fetchComplaints()
      .then((res) => setRecent(res.complaints.slice(0, 5)))
      .catch(() => null);
  }, [isShellPreview, section]);

  const renderContent = () => {
    switch (section) {
      case 'report':
        return <ReportIssuePage isShellPreview={isShellPreview} />;
      case 'complaints':
        return <CitizenComplaintsPage isShellPreview={isShellPreview} />;
      case 'roadImpact':
        return <RoadImpactTrackerPage isShellPreview={isShellPreview} />;
      case 'waste':
        return <CitizenWastePage isShellPreview={isShellPreview} />;
      case 'map':
        return <CitizenMapPage isShellPreview={isShellPreview} />;
      case 'notifications':
        return <NotificationsPage isShellPreview={isShellPreview} />;
      case 'profile':
        return <CitizenProfilePage isShellPreview={isShellPreview} />;
      default: {
        const metrics = [
          { label: t('enums.status.SUBMITTED'), value: summary ? summary.counts.total : '—' },
          { label: t('enums.status.PENDING'), value: summary ? summary.counts.pending : '—' },
          { label: t('enums.status.VERIFIED'), value: summary ? summary.counts.verified : '—' },
          { label: t('enums.status.IN_PROGRESS'), value: summary ? summary.counts.inProgress : '—' },
          { label: t('enums.status.RESOLVED'), value: summary ? summary.counts.resolved : '—' },
          { label: t('enums.status.CLOSED'), value: summary ? summary.counts.closed : '—' },
        ];

        return (
          <div className="space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  {t('citizen.dashboardTitle')}
                </h1>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  {t('citizen.dashboardSubtitle')}
                </p>
              </div>
              <Link
                to="/citizen/report"
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] transition-colors whitespace-nowrap shrink-0"
              >
                <FilePlus2 className="w-4 h-4" />
                {t('citizen.reportNewIssue')}
              </Link>
            </div>

            {error && (
              <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200">
                {error}
              </div>
            )}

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
                    {t('citizen.recentComplaints')}
                  </h2>
                  <Link
                    to="/citizen/complaints"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                  >
                    {t('common.viewAll')} <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
                {recent.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                    {t('citizen.noComplaintsYet')}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {recent.map((c) => (
                      <div key={c.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                        <div className="min-w-0">
                          <p className="font-medium truncate text-slate-900 dark:text-slate-100">{c.title}</p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {c.trackingCode} · {tStatus(t, c.status)}
                          </p>
                        </div>
                        <SlaText deadlineIso={c.slaDeadlineAt} status={c.status} />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {t('landing.wasteTitle')}
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {t('citizen.wasteSubtitle')}
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Link
                    to="/citizen/waste"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                  >
                    {t('nav.myWaste')} <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                  <Link
                    to="/citizen/road-impact"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                  >
                    {t('nav.roadImpact')} <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                  <Link
                    to="/citizen/road-impact?mode=simulation"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-500/80 text-amber-800 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/60 transition-colors whitespace-nowrap"
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    {t('ui.roadImpactTest.launchBtn')}
                  </Link>
                  <Link
                    to="/citizen/map"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                  >
                    {t('nav.mapView')} <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>
            </section>
          </div>
        );
      }
    }
  };

  return (
    <PortalShell
      role="CITIZEN"
      portalTitle={t('nav.citizenPortal')}
      sectionLabel={sectionLabels[section]}
      navItems={citizenNav}
      isShellPreview={section === 'map' ? false : isShellPreview}
    >
      {renderContent()}
    </PortalShell>
  );
}
