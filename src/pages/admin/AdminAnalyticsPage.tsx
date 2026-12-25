import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { EmptyState } from '../../components/EmptyState.tsx';
import {
  tCategory,
  tFacilityStatus,
  tPriority,
  tStatus,
  tWasteClass,
  tWastePathway,
} from '../../i18n/helpers.ts';
import { fetchAdminAnalytics } from '../../services/api.ts';

const CHART_COLORS = ['#0F6A52', '#2563EB', '#EA580C', '#7C3AED', '#0D9488', '#64748B', '#D97706', '#B91C1C'];

function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function AdminAnalyticsPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t } = useTranslation();
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchAdminAnalytics>> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isShellPreview) return;
    fetchAdminAnalytics()
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadAnalyticsFailed')));
  }, [isShellPreview]);

  const hasRecords =
    data && (data.totals.complaints > 0 || data.totals.wasteRecords > 0 || data.facilityUtilization.length > 0);

  const exportCsv = () => {
    if (!data) return;
    const rows: Array<Array<string | number | null>> = [
      [t('ui.analyticsCsv.colSection'), t('ui.analyticsCsv.colMetric'), t('ui.analyticsCsv.colValue'), t('ui.analyticsCsv.colExtra')],
      [t('ui.analyticsCsv.secTotals'), t('ui.analyticsCsv.totalComplaints'), data.totals.complaints, ''],
      [t('ui.analyticsCsv.secTotals'), t('ui.analyticsCsv.resolvedComplaints'), data.totals.resolved, ''],
      [t('ui.analyticsCsv.secTotals'), t('ui.analyticsCsv.wasteRecords'), data.totals.wasteRecords, ''],
      [t('ui.analyticsCsv.secTotals'), t('ui.analyticsCsv.estimatedMassKg'), Math.round(data.totals.totalEstimatedKg), ''],
      [t('ui.analyticsCsv.secTotals'), t('ui.analyticsCsv.avgResolutionHours'), data.totals.avgResolutionHours !== null ? data.totals.avgResolutionHours.toFixed(1) : '', ''],
      [t('ui.analyticsCsv.secTotals'), t('ui.analyticsCsv.slaBreached'), data.totals.slaBreached, ''],
      [t('ui.analyticsCsv.secTotals'), t('ui.analyticsCsv.slaMet'), data.totals.slaMet, ''],
      ...data.complaintsByCategory.map((x) => [t('ui.analyticsCsv.byCategory'), tCategory(t, x.name), x.value, '']),
      ...data.complaintsByStatus.map((x) => [t('ui.analyticsCsv.byStatus'), tStatus(t, x.name), x.value, '']),
      ...data.complaintsByPriority.map((x) => [t('ui.analyticsCsv.byPriority'), tPriority(t, x.name), x.value, '']),
      ...data.wasteByMaterial.map((x) => [t('ui.analyticsCsv.wasteByMaterial'), tWasteClass(t, x.name), x.value, '']),
      ...data.wasteByPathway.map((x) => [t('ui.analyticsCsv.wasteByPathway'), tWastePathway(t, x.name), x.value, '']),
      ...data.facilityUtilization.map((f) => [
        t('ui.analyticsCsv.facilityUtilization'),
        f.name,
        `${f.utilizationPercent}%`,
        `${f.usedTons}/${f.capacityTons} t (${tFacilityStatus(t, f.status)})`,
      ]),
    ];

    const csv = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `urbanpulse-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {t('admin.analyticsTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('admin.analyticsSubtitle')}
          </p>
        </div>

        <button
          type="button"
          disabled={!hasRecords}
          onClick={exportCsv}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A22] hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          {t('ui.adminUi.downloadCsv')}
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200">
          {error}
        </div>
      )}

      {data && (
        <section className="grid grid-cols-2 lg:grid-cols-6 gap-4">
          {[
            { label: t('admin.totalComplaints'), value: data.totals.complaints },
            { label: t('admin.resolvedComplaints'), value: data.totals.resolved },
            { label: t('admin.wasteRecordsCount'), value: data.totals.wasteRecords },
            { label: t('ui.adminUi.estimatedMassKg'), value: Math.round(data.totals.totalEstimatedKg) },
            {
              label: t('ui.adminUi.avgResolutionH'),
              value: data.totals.avgResolutionHours !== null ? data.totals.avgResolutionHours.toFixed(1) : '—',
            },
            { label: t('ui.adminUi.slaBreachedMet'), value: `${data.totals.slaBreached} / ${data.totals.slaMet}` },
          ].map((k) => (
            <div
              key={k.label}
              className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-4"
            >
              <p className="text-xs text-slate-500 dark:text-slate-400">{k.label}</p>
              <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums">{k.value}</p>
            </div>
          ))}
        </section>
      )}

      {isShellPreview || !hasRecords ? (
        <EmptyState
          title={t('ui.adminUi.noAnalyticsTitle')}
          description={t('ui.adminUi.noAnalyticsDesc')}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold mb-4">{t('admin.byCategory')}</h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.complaintsByCategory.map((x) => ({ ...x, name: tCategory(t, x.name) }))}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" opacity={0.25} />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="value" fill="#0F6A52" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold mb-4">{t('ui.adminUi.priorityDistribution')}</h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.complaintsByPriority.map((x) => ({ ...x, name: tPriority(t, x.name) }))}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={52}
                    outerRadius={88}
                    paddingAngle={2}
                  >
                    {data.complaintsByPriority.map((entry, idx) => (
                      <Cell key={entry.name} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-400">
              {data.complaintsByPriority.map((entry, idx) => (
                <span key={entry.name} className="font-mono">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5 align-middle"
                    style={{ backgroundColor: CHART_COLORS[idx % CHART_COLORS.length] }}
                  />
                  {tPriority(t, entry.name)}: {entry.value}
                </span>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold mb-4">{t('admin.byStatus')}</h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.complaintsByStatus.map((x) => ({ ...x, name: tStatus(t, x.name) }))} layout="vertical" margin={{ left: 24 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" opacity={0.25} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 10 }} />
                  <Tooltip />
                  <Bar dataKey="value" fill="#0D9488" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold mb-4">{t('ui.adminUi.wasteByPathway')}</h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.wasteByPathway.map((x) => ({ ...x, name: tWastePathway(t, x.name) }))}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={52}
                    outerRadius={88}
                    paddingAngle={2}
                  >
                    {data.wasteByPathway.map((entry, idx) => (
                      <Cell key={entry.name} fill={CHART_COLORS[(idx + 2) % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-400">
              {data.wasteByPathway.map((entry, idx) => (
                <span key={entry.name} className="font-mono">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5 align-middle"
                    style={{ backgroundColor: CHART_COLORS[(idx + 2) % CHART_COLORS.length] }}
                  />
                  {tWastePathway(t, entry.name)}: {entry.value}
                </span>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold mb-4">{t('ui.adminUi.wasteByMaterial')}</h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.wasteByMaterial.map((x) => ({ ...x, name: tWasteClass(t, x.name) }))}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" opacity={0.25} />
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="value" fill="#2563EB" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold mb-4">{t('ui.adminUi.facilityUtilization')}</h2>
            {data.facilityUtilization.length === 0 ? (
              <p className="text-sm text-slate-500">{t('common.noData')}</p>
            ) : (
              <div className="space-y-3">
                {data.facilityUtilization.map((f) => (
                  <div key={f.name} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-medium text-slate-900 dark:text-slate-100">{f.name}</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {f.utilizationPercent}% ({f.usedTons}/{f.capacityTons} t) · {tFacilityStatus(t, f.status)}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#0F6A52]"
                        style={{ width: `${Math.min(100, Math.max(0, f.utilizationPercent))}%` }}
                      />
                    </div>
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

