import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CityMap, formatLocationSource } from '../../components/CityMap.tsx';
import { tCategory, tPriority, tStatus } from '../../i18n/helpers.ts';
import { fetchMapData, type ComplaintListItem, type MapMarkerFacility } from '../../services/api.ts';

export function AdminMapPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t } = useTranslation();
  const [complaints, setComplaints] = useState<ComplaintListItem[]>([]);
  const [facilities, setFacilities] = useState<MapMarkerFacility[]>([]);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [selected, setSelected] = useState<ComplaintListItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isShellPreview) return;
    fetchMapData({
      category: category || undefined,
      status: status || undefined,
      priority: priority || undefined,
    })
      .then((res) => {
        setComplaints(res.complaints);
        setFacilities(res.facilities);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('ui.messages.loadMapDataFailed')));
  }, [isShellPreview, category, status, priority]);

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200">
          {error}
        </div>
      )}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {t('admin.mapTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('admin.mapSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
          >
            <option value="">{t('ui.complaints.allCategories')}</option>
            <option value="GARBAGE">{tCategory(t, 'GARBAGE')}</option>
            <option value="POTHOLE_ROAD_DAMAGE">{tCategory(t, 'POTHOLE_ROAD_DAMAGE')}</option>
            <option value="BLOCKED_DRAINAGE">{tCategory(t, 'BLOCKED_DRAINAGE')}</option>
            <option value="WATERLOGGING">{tCategory(t, 'WATERLOGGING')}</option>
            <option value="OTHER">{tCategory(t, 'OTHER')}</option>
          </select>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
            className="px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
          >
            <option value="">{t('ui.complaints.allPriorities')}</option>
            <option value="CRITICAL">{tPriority(t, 'CRITICAL')}</option>
            <option value="HIGH">{tPriority(t, 'HIGH')}</option>
            <option value="MEDIUM">{tPriority(t, 'MEDIUM')}</option>
            <option value="LOW">{tPriority(t, 'LOW')}</option>
          </select>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
          >
            <option value="">{t('ui.complaints.allStatuses')}</option>
            <option value="AWAITING_ASSIGNMENT">{tStatus(t, 'AWAITING_ASSIGNMENT')}</option>
            <option value="ASSIGNED">{tStatus(t, 'ASSIGNED')}</option>
            <option value="IN_PROGRESS">{tStatus(t, 'IN_PROGRESS')}</option>
            <option value="AWAITING_VERIFICATION">{tStatus(t, 'AWAITING_VERIFICATION')}</option>
            <option value="ESCALATED">{tStatus(t, 'ESCALATED')}</option>
            <option value="RESOLVED">{tStatus(t, 'RESOLVED')}</option>
          </select>
        </div>
      </div>

      <CityMap
        heightClass="h-[520px]"
        complaints={complaints}
        facilities={facilities}
        onSelectComplaint={setSelected}
      />

      {selected && (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="font-mono text-xs text-slate-500">
              {selected.trackingCode} · {tCategory(t, selected.category)} · {tPriority(t, selected.priority)} · {tStatus(t, selected.status)}
            </p>
            <h2 className="font-display text-base font-semibold">{selected.title}</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">{selected.description}</p>
            <p className="font-mono text-[11px] text-slate-500">
              {selected.latitude.toFixed(6)}, {selected.longitude.toFixed(6)} · {formatLocationSource(selected.locationSource, t)}
              {selected.addressText ? ` · ${selected.addressText}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
          >
            {t('ui.complaints.dismiss')}
          </button>
        </div>
      )}
    </div>
  );
}
