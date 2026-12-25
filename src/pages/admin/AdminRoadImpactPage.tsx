import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import { RoadImpactMap } from '../../components/RoadImpactMap.tsx';
import { tHotspotClassification, tHotspotReason, tStatus } from '../../i18n/helpers.ts';
import {
  fetchRoadImpactAdminAnalytics,
  updateRoadImpactConfig,
  type RoadImpactAdminAnalytics,
  type RoadImpactConfig,
} from '../../services/roadImpactApi.ts';

export function AdminRoadImpactPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t } = useTranslation();
  const [data, setData] = useState<RoadImpactAdminAnalytics | null>(null);
  const [form, setForm] = useState<Omit<RoadImpactConfig, 'updatedAt'> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = () => {
    if (isShellPreview) return;
    fetchRoadImpactAdminAnalytics()
      .then((res) => {
        setData(res);
        setForm({
          minorCostInr: res.config.minorCostInr,
          moderateCostInr: res.config.moderateCostInr,
          severeCostInr: res.config.severeCostInr,
          poorRoadStretchCostInr: res.config.poorRoadStretchCostInr,
          minorThresholdMs2: res.config.minorThresholdMs2,
          moderateThresholdMs2: res.config.moderateThresholdMs2,
          severeThresholdMs2: res.config.severeThresholdMs2,
          cooldownMs: res.config.cooldownMs,
          poorAccuracyMeters: res.config.poorAccuracyMeters,
          poorStretchMinImpacts: res.config.poorStretchMinImpacts,
          poorStretchRadiusMeters: res.config.poorStretchRadiusMeters,
          disclaimer: res.config.disclaimer,
        });
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadRoadImpactFailed')));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    if (!(form.minorThresholdMs2 < form.moderateThresholdMs2 && form.moderateThresholdMs2 < form.severeThresholdMs2)) {
      setMessage(null);
      setError(t('ui.messages.invalidThresholds'));
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await updateRoadImpactConfig(form);
      setMessage(t('ui.messages.roadConfigSaved'));
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.messages.roadConfigSaveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
          {t('admin.roadImpactTitle')}
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('admin.roadImpactSubtitle')}
        </p>
      </div>

      <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
        {t('citizen.sensorDisclaimer')}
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

      <section className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        {[
          { label: t('ui.adminUi.totalRides'), value: data ? data.totals.totalRides : '—' },
          { label: t('ui.adminUi.distanceKm'), value: data ? data.totals.totalDistanceKm.toFixed(2) : '—' },
          { label: t('ui.adminUi.activeImpacts'), value: data ? data.totals.totalActiveImpacts : '—' },
          { label: t('ui.adminUi.sensorDetected'), value: data ? data.totals.sensorDetectedCount : '—' },
          { label: t('ui.adminUi.citizenConfirmed'), value: data ? data.totals.citizenConfirmedCount : '—' },
          { label: t('ui.adminUi.needInspection'), value: data ? data.totals.inspectionRecommendedCount : '—' },
        ].map((k) => (
          <div
            key={k.label}
            className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-4"
          >
            <p className="text-xs text-slate-500">{k.label}</p>
            <p className="font-mono text-2xl font-semibold tabular-nums mt-1">{k.value}</p>
          </div>
        ))}
      </section>

      <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <h2 className="font-display text-lg font-semibold">{t('ui.adminUi.hotspotMapTitle')}</h2>
        <RoadImpactMap heightClass="h-80" hotspots={data?.hotspots ?? []} />
        {(data?.hotspots.length ?? 0) === 0 && (
          <EmptyState
            title={t('ui.roadImpactUi.noHotspotsTitle')}
            description={t('ui.roadImpactUi.noHotspotsDesc')}
          />
        )}
      </div>

      {data && data.hotspots.length > 0 && (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">{t('ui.adminUi.colCoordsSegment')}</th>
                <th className="px-4 py-3">{t('ui.adminUi.colClassification')}</th>
                <th className="px-4 py-3">{t('ui.adminUi.colImpacts')}</th>
                <th className="px-4 py-3">{t('ui.adminUi.colLinkedComplaints')}</th>
                <th className="px-4 py-3">{t('ui.adminUi.colRecommendation')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {data.hotspots.map((h) => (
                <tr key={h.clusterId}>
                  <td className="px-4 py-3 text-xs">
                    <div className="font-mono">
                      {h.latitude.toFixed(5)}, {h.longitude.toFixed(5)}
                    </div>
                    <div className="text-slate-500">{h.roadSegment ?? '—'}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{tHotspotClassification(t, h.classification)}</td>
                  <td className="px-4 py-3 font-mono text-xs">
                    {h.totalImpacts} ({h.minorCount}/{h.moderateCount}/{h.severeCount})
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">
                    {h.linkedComplaints.length > 0
                      ? h.linkedComplaints.map((c) => `${c.trackingCode} (${tStatus(t, c.status)})`).join(', ')
                      : '—'}
                  </td>
                  <td className="px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
                    {tHotspotReason(t, h.inspectionReason)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <form
          onSubmit={handleSave}
          className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
        >
          <div>
            <h2 className="font-display text-lg font-semibold">
              {t('ui.adminUi.configurableRulesTitle')}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {t('ui.adminUi.configurableRulesDesc')}
            </p>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.minorCost')}</span>
              <input
                type="number"
                step="1"
                min="0"
                required
                value={form.minorCostInr}
                onChange={(e) => setForm({ ...form, minorCostInr: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.moderateCost')}</span>
              <input
                type="number"
                step="1"
                min="0"
                required
                value={form.moderateCostInr}
                onChange={(e) => setForm({ ...form, moderateCostInr: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.severeCost')}</span>
              <input
                type="number"
                step="1"
                min="0"
                required
                value={form.severeCostInr}
                onChange={(e) => setForm({ ...form, severeCostInr: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.poorStretchCost')}</span>
              <input
                type="number"
                step="1"
                min="0"
                required
                value={form.poorRoadStretchCostInr}
                onChange={(e) => setForm({ ...form, poorRoadStretchCostInr: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.minorDeltaThreshold')}</span>
              <input
                type="number"
                step="0.1"
                min="1"
                required
                value={form.minorThresholdMs2}
                onChange={(e) => setForm({ ...form, minorThresholdMs2: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.moderateDeltaThreshold')}</span>
              <input
                type="number"
                step="0.1"
                min="2"
                required
                value={form.moderateThresholdMs2}
                onChange={(e) => setForm({ ...form, moderateThresholdMs2: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.severeDeltaThreshold')}</span>
              <input
                type="number"
                step="0.1"
                min="3"
                required
                value={form.severeThresholdMs2}
                onChange={(e) => setForm({ ...form, severeThresholdMs2: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.cooldownMs')}</span>
              <input
                type="number"
                step="100"
                min="300"
                required
                value={form.cooldownMs}
                onChange={(e) => setForm({ ...form, cooldownMs: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.poorGpsAccuracy')}</span>
              <input
                type="number"
                step="1"
                min="10"
                max="500"
                required
                value={form.poorAccuracyMeters}
                onChange={(e) => setForm({ ...form, poorAccuracyMeters: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.poorStretchMinImpacts')}</span>
              <input
                type="number"
                step="1"
                min="2"
                max="50"
                required
                value={form.poorStretchMinImpacts}
                onChange={(e) => setForm({ ...form, poorStretchMinImpacts: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-500">{t('ui.roadImpactConfig.poorStretchRadius')}</span>
              <input
                type="number"
                step="10"
                min="50"
                max="2000"
                required
                value={form.poorStretchRadiusMeters}
                onChange={(e) => setForm({ ...form, poorStretchRadiusMeters: Number(e.target.value) })}
                className="w-full px-3 py-2 font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
            <label className="space-y-1 col-span-2 lg:col-span-4">
              <span className="text-slate-500">{t('ui.roadImpactConfig.estimateDisclaimer')}</span>
              <input
                type="text"
                maxLength={400}
                required
                value={form.disclaimer}
                onChange={(e) => setForm({ ...form, disclaimer: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={saving || isShellPreview}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
          >
            {saving ? t('common.saving') : t('ui.adminUi.saveEstimationRules')}
          </button>
        </form>
      )}
    </div>
  );
}
