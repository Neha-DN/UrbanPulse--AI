import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, LocateFixed, MapPin, X } from 'lucide-react';
import {
  CityMap,
  formatDistance,
  formatLocationSource,
} from '../../components/CityMap.tsx';
import { formatLocalizedDate, tCategory, tPriority, tStatus } from '../../i18n/helpers.ts';
import { fetchPublicMapIssues, type PublicMapIssue } from '../../services/api.ts';

const RADIUS_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: '500 m', value: 500 },
  { label: '1 km', value: 1000 },
  { label: '3 km', value: 3000 },
  { label: '5 km', value: 5000 },
  { label: 'ALL', value: null },
];

export function CitizenMapPage(_props: { isShellPreview?: boolean }) {
  const { t, i18n } = useTranslation();
  const [issues, setIssues] = useState<PublicMapIssue[]>([]);
  const [totalPublicIssues, setTotalPublicIssues] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState('');
  const [priority, setPriority] = useState('');
  const [radiusMeters, setRadiusMeters] = useState<number | null>(5000);
  const [userLocation, setUserLocation] = useState<[number, number] | null>(null);
  const [userAccuracyMeters, setUserAccuracyMeters] = useState<number | null>(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const [selected, setSelected] = useState<PublicMapIssue | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    fetchPublicMapIssues({
      category: category || undefined,
      priority: priority || undefined,
      lat: userLocation ? userLocation[0] : undefined,
      lng: userLocation ? userLocation[1] : undefined,
      radiusMeters: userLocation && radiusMeters ? radiusMeters : undefined,
    })
      .then((res) => {
        if (!active) return;
        setIssues(res.issues);
        setTotalPublicIssues(res.totalPublicIssues);
        if (selected && !res.issues.some((i) => i.id === selected.id)) {
          setSelected(null);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : t('ui.messages.loadPublicIssuesFailed'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, priority, userLocation, radiusMeters]);

  const handleUseGps = () => {
    setGpsError(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError(t('ui.evidence.geoNotSupported'));
      return;
    }

    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsLoading(false);
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < -90 ||
          lat > 90 ||
          lng < -180 ||
          lng > 180
        ) {
          setGpsError(t('ui.evidence.geoInvalid'));
          return;
        }
        const accuracy =
          typeof pos.coords.accuracy === 'number' &&
          Number.isFinite(pos.coords.accuracy) &&
          pos.coords.accuracy > 0
            ? Math.round(pos.coords.accuracy * 10) / 10
            : null;
        setUserLocation([Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6]);
        setUserAccuracyMeters(accuracy);
        if (radiusMeters === null) setRadiusMeters(5000);
      },
      (geoErr) => {
        setGpsLoading(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setGpsError(t('ui.evidence.geoDenied'));
        } else if (geoErr.code === geoErr.POSITION_UNAVAILABLE) {
          setGpsError(t('ui.evidence.geoUnavailable'));
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setGpsError(t('ui.evidence.geoTimeout'));
        } else {
          setGpsError(t('ui.evidence.geoError'));
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 20000,
        maximumAge: 0,
      }
    );
  };

  const handleClearGps = () => {
    setUserLocation(null);
    setUserAccuracyMeters(null);
    setGpsError(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {t('ui.complaints.publicMapTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('ui.complaints.publicMapSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleUseGps}
            disabled={gpsLoading}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors disabled:opacity-60"
          >
            {gpsLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <LocateFixed className="w-4 h-4" />
            )}
            {gpsLoading ? t('citizen.detectingGps') : t('citizen.useGps')}
          </button>

          {userLocation && (
            <button
              type="button"
              onClick={handleClearGps}
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-3.5 h-3.5" />
              {t('ui.complaints.clearGps')}
            </button>
          )}
        </div>
      </div>

      {/* Filters Bar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
        >
          <option value="">{t('ui.complaints.allCategories')}</option>
          <option value="POTHOLE_ROAD_DAMAGE">{tCategory(t, 'POTHOLE_ROAD_DAMAGE')}</option>
          <option value="GARBAGE">{tCategory(t, 'GARBAGE')}</option>
          <option value="BLOCKED_DRAINAGE">{tCategory(t, 'BLOCKED_DRAINAGE')}</option>
          <option value="WATERLOGGING">{tCategory(t, 'WATERLOGGING')}</option>
          <option value="OTHER">{tCategory(t, 'OTHER')}</option>
        </select>

        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
          className="px-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111A22] border border-slate-300 dark:border-slate-700"
        >
          <option value="">{t('ui.complaints.allSeverities')}</option>
          <option value="CRITICAL">{tPriority(t, 'CRITICAL')}</option>
          <option value="HIGH">{tPriority(t, 'HIGH')}</option>
          <option value="MEDIUM">{tPriority(t, 'MEDIUM')}</option>
          <option value="LOW">{tPriority(t, 'LOW')}</option>
        </select>

        {userLocation && (
          <div className="flex flex-wrap items-center gap-1.5 pl-1">
            <span className="text-xs font-medium text-slate-500">{t('ui.complaints.radiusLabel')}</span>
            {RADIUS_OPTIONS.map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={() => setRadiusMeters(opt.value)}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                  radiusMeters === opt.value
                    ? 'bg-[#0F6A52] text-white border-[#0F6A52]'
                    : 'bg-white dark:bg-[#111A22] text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-slate-400'
                }`}
              >
                {opt.value === null ? t('ui.complaints.allAreas') : opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {userLocation && (
        <div className="px-4 py-2.5 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <MapPin className="w-3.5 h-3.5" />
            {t('ui.complaints.gpsActive')} <span className="font-mono">{userLocation[0].toFixed(6)}, {userLocation[1].toFixed(6)}</span>
            {typeof userAccuracyMeters === 'number' && (
              <span className="font-mono">
                (±{userAccuracyMeters >= 100 ? Math.round(userAccuracyMeters) : userAccuracyMeters.toFixed(1)} m)
              </span>
            )}
          </span>
          <span className="font-mono">
            {issues.length} / {totalPublicIssues}
            {radiusMeters ? ` (${formatDistance(radiusMeters)})` : ''}
          </span>
        </div>
      )}

      {gpsError && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{gpsError}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-4">
          <CityMap
            complaints={issues}
            heightClass="h-[500px]"
            userLocation={userLocation}
            userAccuracyMeters={userAccuracyMeters}
            radiusMeters={userLocation ? radiusMeters : null}
            showFacilitiesLegend={false}
            onSelectComplaint={setSelected}
          />

          {selected && (
            <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-mono text-xs text-slate-500">
                    {selected.trackingCode} · {tCategory(t, selected.category)} · {tPriority(t, selected.priority)} · {tStatus(t, selected.status)}
                  </p>
                  <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                    {selected.title}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
                >
                  {t('ui.complaints.dismiss')}
                </button>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {selected.description}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs text-slate-500">
                <p>
                  <strong className="text-slate-700 dark:text-slate-300">{t('common.location')}:</strong>{' '}
                  {selected.addressText || selected.wardOrZone || `${selected.latitude.toFixed(6)}, ${selected.longitude.toFixed(6)}`}
                </p>
                <p className="font-mono">
                  {selected.latitude.toFixed(6)}, {selected.longitude.toFixed(6)} · {formatLocationSource(selected.locationSource, t)}
                </p>
                <p>
                  {t('ui.locationPicker.reportedPrefix', {
                    date: formatLocalizedDate(selected.reportedAt, i18n.language),
                  })}
                </p>
                {selected.resolvedAt ? (
                  <p className="text-emerald-700 dark:text-emerald-400">
                    {t('ui.locationPicker.resolvedPrefix', {
                      date: formatLocalizedDate(selected.resolvedAt, i18n.language),
                    })}
                  </p>
                ) : typeof selected.distanceMeters === 'number' ? (
                  <p className="text-[#0F6A52] dark:text-emerald-400 font-semibold">
                    {t('ui.complaints.fromYourGps', { distance: formatDistance(selected.distanceMeters) })}
                  </p>
                ) : null}
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-4 bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3 h-fit max-h-[560px] overflow-y-auto">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold">
              {userLocation ? t('ui.complaints.nearbyIssues') : t('ui.complaints.reportedIssues')}
            </h2>
            <span className="font-mono text-xs text-slate-500">{issues.length}</span>
          </div>

          {loading ? (
            <div className="py-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {t('ui.complaints.loadingLiveIssues')}
            </div>
          ) : issues.length === 0 ? (
            <div className="py-8 text-center space-y-2">
              <MapPin className="w-6 h-6 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                {t('ui.complaints.noIssuesInArea')}
              </p>
              {userLocation && radiusMeters !== null && (
                <button
                  type="button"
                  onClick={() => setRadiusMeters(null)}
                  className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                >
                  {t('ui.complaints.showAllAreas')}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {issues.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelected(item)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors text-xs space-y-1 ${
                    selected?.id === item.id
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-[#0F6A52]'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-400'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-slate-500">{item.trackingCode}</span>
                    {typeof item.distanceMeters === 'number' && (
                      <span className="font-mono text-[11px] font-semibold text-[#0F6A52] dark:text-emerald-400">
                        {formatDistance(item.distanceMeters)}
                      </span>
                    )}
                  </div>
                  <p className="font-semibold text-slate-900 dark:text-slate-100 line-clamp-1">
                    {item.title}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {tCategory(t, item.category)} · {tPriority(t, item.priority)} · {tStatus(t, item.status)}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
