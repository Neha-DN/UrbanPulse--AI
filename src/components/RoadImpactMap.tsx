import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import L from 'leaflet';
import { tHotspotReason, tSeverity, tStatus } from '../i18n/helpers.ts';
import type { HotspotCluster, RoadImpactSeverity, RoutePointInput } from '../lib/roadImpact.ts';

export interface RoadImpactMapEvent {
  id: number;
  eventCode: string;
  recordedAt: string;
  latitude: number | null;
  longitude: number | null;
  gpsAccuracyMeters: number | null;
  locationApproximate: boolean;
  roadSegment: string | null;
  deltaMs2: number;
  rawPeakMs2: number;
  severity: RoadImpactSeverity;
  confirmationStatus: string;
  linkedComplaintCode?: string | null;
}

const SEVERITY_COLORS: Record<RoadImpactSeverity, string> = {
  MINOR: '#EAB308', // Yellow
  MODERATE: '#EA580C', // Orange
  SEVERE: '#DC2626', // Red
};

const NEUTRAL_WORLD_CENTER: [number, number] = [20, 0];

interface RoadImpactMapProps {
  route?: RoutePointInput[];
  impacts?: RoadImpactMapEvent[];
  hotspots?: HotspotCluster[];
  currentPosition?: { lat: number; lng: number; acc: number | null } | null;
  heightClass?: string;
  onConvertToComplaint?: (impactId: number) => void;
}

export function RoadImpactMap({
  route = [],
  impacts = [],
  hotspots = [],
  currentPosition = null,
  heightClass = 'h-96',
  onConvertToComplaint,
}: RoadImpactMapProps) {
  const { t, i18n } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const currentPosRef = useRef<L.LayerGroup | null>(null);
  const onConvertRef = useRef(onConvertToComplaint);
  const hasFittedRef = useRef(false);

  useEffect(() => {
    onConvertRef.current = onConvertToComplaint;
  }, [onConvertToComplaint]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current).setView(NEUTRAL_WORLD_CENTER, 2);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    mapRef.current = map;
    layerRef.current = L.layerGroup().addTo(map);
    currentPosRef.current = L.layerGroup().addTo(map);
    const invalidateTimer = window.setTimeout(() => map.invalidateSize(), 60);

    return () => {
      window.clearTimeout(invalidateTimer);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
      currentPosRef.current = null;
      hasFittedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();

    const bounds: L.LatLngExpression[] = [];

    // 1. Consented real GPS route polyline
    const validRoute = route.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (validRoute.length >= 2) {
      const latlngs = validRoute.map((p) => [p.lat, p.lng] as [number, number]);
      L.polyline(latlngs, {
        color: '#0F6A52',
        weight: 4,
        opacity: 0.78,
      }).addTo(layer);
      for (const ll of latlngs) bounds.push(ll);
    }

    // 2. Aggregated Hotspot Rings
    for (const h of hotspots) {
      if (!Number.isFinite(h.latitude) || !Number.isFinite(h.longitude)) continue;
      bounds.push([h.latitude, h.longitude]);

      const color =
        h.classification === 'ADMIN_VERIFIED_POTHOLE'
          ? '#B91C1C'
          : h.classification === 'CITIZEN_CONFIRMED_ISSUE'
          ? '#EA580C'
          : '#CA8A04';

      L.circle([h.latitude, h.longitude], {
        radius: 65,
        color,
        weight: 2,
        dashArray: h.classification === 'SENSOR_DETECTED_IMPACT' ? '5 5' : undefined,
        fillColor: color,
        fillOpacity: 0.14,
      })
        .bindPopup(() => {
          const div = document.createElement('div');
          div.className = 'text-xs space-y-1 min-w-[220px]';
          const title = document.createElement('div');
          title.className = 'font-semibold text-slate-900';
          title.textContent =
            h.classification === 'ADMIN_VERIFIED_POTHOLE'
              ? t('ui.locationPicker.hotspotAdminVerified')
              : h.classification === 'CITIZEN_CONFIRMED_ISSUE'
              ? t('ui.locationPicker.hotspotCitizenConfirmed')
              : t('ui.locationPicker.hotspotSensorDetected');
          div.appendChild(title);

          const meta = document.createElement('div');
          meta.className = 'text-slate-600';
          meta.textContent = t('ui.locationPicker.hotspotMeta', {
            total: h.totalImpacts,
            minor: h.minorCount,
            moderate: h.moderateCount,
            severe: h.severeCount,
          });
          div.appendChild(meta);

          if (h.roadSegment) {
            const seg = document.createElement('div');
            seg.className = 'text-slate-700';
            seg.textContent = t('ui.locationPicker.roadSegmentPrefix', { segment: h.roadSegment });
            div.appendChild(seg);
          }

          if (h.linkedComplaints.length > 0) {
            const lc = document.createElement('div');
            lc.className = 'font-mono text-[11px] text-[#0F6A52]';
            lc.textContent = t('ui.locationPicker.linkedPrefix', {
              items: h.linkedComplaints.map((c) => `${c.trackingCode} (${tStatus(t, c.status)})`).join(', '),
            });
            div.appendChild(lc);
          }

          if (h.inspectionReason) {
            const ir = document.createElement('div');
            ir.className = 'text-[11px] text-amber-800 font-medium';
            ir.textContent = tHotspotReason(t, h.inspectionReason);
            div.appendChild(ir);
          }
          return div;
        })
        .addTo(layer);
    }

    // 3. Individual Real Recorded Impact Markers (Yellow / Orange / Red)
    for (const imp of impacts) {
      if (imp.confirmationStatus === 'FALSE_DETECTION') continue;
      if (typeof imp.latitude !== 'number' || typeof imp.longitude !== 'number') continue;
      bounds.push([imp.latitude, imp.longitude]);

      const color = SEVERITY_COLORS[imp.severity] ?? '#EAB308';
      const marker = L.circleMarker([imp.latitude, imp.longitude], {
        radius: imp.severity === 'SEVERE' ? 9 : imp.severity === 'MODERATE' ? 8 : 6.5,
        color: '#FFFFFF',
        weight: 2,
        fillColor: color,
        fillOpacity: 0.94,
      });

      marker.bindPopup(() => {
        const div = document.createElement('div');
        div.className = 'text-xs space-y-1 min-w-[230px]';

        const heading = document.createElement('div');
        heading.className = 'font-semibold text-slate-900';
        heading.textContent = t('ui.locationPicker.potentialImpactTitle', {
          severity: tSeverity(t, imp.severity),
        });
        div.appendChild(heading);

        const notice = document.createElement('div');
        notice.className = 'text-[11px] text-amber-800';
        notice.textContent = t('ui.locationPicker.potentialImpactNotice');
        div.appendChild(notice);

        const ts = document.createElement('div');
        ts.className = 'text-slate-600';
        ts.textContent = t('ui.locationPicker.timePrefix', {
          time: new Date(imp.recordedAt).toLocaleString(i18n.language),
        });
        div.appendChild(ts);

        const intensity = document.createElement('div');
        intensity.className = 'font-mono text-[11px] text-slate-700';
        intensity.textContent = t('ui.locationPicker.intensityPrefix', {
          delta: imp.deltaMs2.toFixed(2),
          peak: imp.rawPeakMs2.toFixed(2),
        });
        div.appendChild(intensity);

        const coords = document.createElement('div');
        coords.className = 'font-mono text-[11px] text-slate-500';
        coords.textContent = `${imp.latitude!.toFixed(6)}, ${imp.longitude!.toFixed(6)} (±${imp.gpsAccuracyMeters !== null ? Math.round(imp.gpsAccuracyMeters) : '?'}m${imp.locationApproximate ? ` ${t('ui.locationPicker.approxTag')}` : ''})`;
        div.appendChild(coords);

        if (imp.roadSegment) {
          const seg = document.createElement('div');
          seg.className = 'text-[11px] text-slate-700';
          seg.textContent = t('ui.locationPicker.segmentPrefix', { segment: imp.roadSegment });
          div.appendChild(seg);
        }

        const st = document.createElement('div');
        st.className = 'text-[11px] font-medium text-slate-700';
        st.textContent = t('ui.locationPicker.statusPrefix', {
          status: `${tStatus(t, imp.confirmationStatus)}${imp.linkedComplaintCode ? ` (${imp.linkedComplaintCode})` : ''}`,
        });
        div.appendChild(st);

        if (
          onConvertRef.current &&
          imp.confirmationStatus !== 'CONVERTED_TO_COMPLAINT' &&
          !imp.linkedComplaintCode
        ) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'mt-1 text-[#0F6A52] font-semibold underline cursor-pointer';
          btn.textContent = t('ui.locationPicker.convertToPothole');
          btn.addEventListener('click', () => onConvertRef.current?.(imp.id));
          div.appendChild(btn);
        }

        return div;
      });

      marker.addTo(layer);
    }

    if (bounds.length === 1 && !currentPosition) {
      map.setView(bounds[0]!, 16);
      hasFittedRef.current = true;
    } else if (bounds.length > 1) {
      map.fitBounds(L.latLngBounds(bounds), { padding: [32, 32], maxZoom: 16 });
      hasFittedRef.current = true;
    }
  }, [route, impacts, hotspots, currentPosition, t, i18n.language]);

  // Live GPS marker overlay
  useEffect(() => {
    const map = mapRef.current;
    const layer = currentPosRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    if (!currentPosition) return;

    const pos: [number, number] = [currentPosition.lat, currentPosition.lng];
    if (typeof currentPosition.acc === 'number' && currentPosition.acc > 0) {
      L.circle(pos, {
        radius: currentPosition.acc,
        color: '#059669',
        weight: 1,
        fillColor: '#10B981',
        fillOpacity: 0.14,
        interactive: false,
      }).addTo(layer);
    }
    L.circleMarker(pos, {
      radius: 7,
      color: '#FFFFFF',
      weight: 3,
      fillColor: '#0F6A52',
      fillOpacity: 1,
    }).addTo(layer);

    if (!hasFittedRef.current) {
      map.setView(pos, 16);
      hasFittedRef.current = true;
    }
  }, [currentPosition]);

  return (
    <div className="space-y-2">
      <div
        ref={containerRef}
        className={`w-full ${heightClass} rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden z-0`}
      />
      <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-600 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#EAB308]" /> {t('ui.locationPicker.minorImpact')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#EA580C]" /> {t('ui.locationPicker.moderateImpact')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626]" /> {t('ui.locationPicker.severeImpact')}
        </span>
        {route.length >= 2 && (
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-1 rounded bg-[#0F6A52]" /> {t('ui.locationPicker.consentedRoute')}
          </span>
        )}
        {hotspots.length > 0 && (
          <span className="inline-flex items-center gap-1.5 text-slate-500">
            {t('ui.locationPicker.hotspotLegend')}
          </span>
        )}
      </div>
    </div>
  );
}
