import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import L from 'leaflet';
import { tCategory, tFacilityStatus, tFacilityType, tPriority, tStatus, tWasteClass } from '../i18n/helpers.ts';
import type { ComplaintCategory, ComplaintStatus, PriorityLevel } from '../types/domain.ts';
import type { MapMarkerFacility } from '../services/api.ts';

const NEUTRAL_WORLD_CENTER: [number, number] = [20, 0];
const NEUTRAL_WORLD_ZOOM = 2;

export const CATEGORY_COLORS: Record<ComplaintCategory, string> = {
  POTHOLE_ROAD_DAMAGE: '#DC2626', // RED
  GARBAGE: '#16A34A', // GREEN
  BLOCKED_DRAINAGE: '#EA580C', // ORANGE
  WATERLOGGING: '#2563EB', // BLUE
  OTHER: '#7C3AED', // PURPLE
};

export const CATEGORY_LABELS: Record<ComplaintCategory, string> = {
  POTHOLE_ROAD_DAMAGE: 'Potholes / Road Damage',
  GARBAGE: 'Garbage / Waste',
  BLOCKED_DRAINAGE: 'Drainage Problems',
  WATERLOGGING: 'Waterlogging',
  OTHER: 'Other Civic Issues',
};

export type LocationSourceType = 'GPS' | 'MANUAL_MAP' | 'SEARCH';

export function formatLocationSource(source?: LocationSourceType | null, t?: TFunction): string {
  switch (source) {
    case 'GPS':
      return t ? t('ui.locationPicker.exactGps') : 'Exact GPS';
    case 'SEARCH':
      return t ? t('ui.locationPicker.addressSearch') : 'Address Search';
    case 'MANUAL_MAP':
      return t ? t('ui.locationPicker.manualMapPin') : 'Manual Map Pin';
    default:
      return t ? t('ui.locationPicker.unspecified') : 'Unspecified';
  }
}

export function formatDistance(distanceMeters: number): string {
  if (distanceMeters < 1000) return `${Math.round(distanceMeters)} m`;
  return `${(distanceMeters / 1000).toFixed(2)} km`;
}

export interface CityMapIssueItem {
  id: number;
  trackingCode: string;
  category: ComplaintCategory;
  title: string;
  description: string;
  priority: PriorityLevel;
  status: ComplaintStatus;
  latitude: number;
  longitude: number;
  addressText: string | null;
  wardOrZone: string | null;
  locationSource?: LocationSourceType;
  slaDeadlineAt?: string | null;
  reportedAt?: string;
  resolvedAt?: string | null;
  distanceMeters?: number | null;
}

function roundCoord(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function buildPickerPinIcon(locationSource?: LocationSourceType | null): L.DivIcon {
  const fill =
    locationSource === 'GPS'
      ? '#0F6A52'
      : locationSource === 'SEARCH'
      ? '#1D4ED8'
      : '#D97706';
  return L.divIcon({
    className: 'urbanpulse-picker-pin',
    html: `<div style="position:relative;width:28px;height:36px;display:flex;align-items:flex-start;justify-content:center;">
      <svg width="28" height="36" viewBox="0 0 28 36" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 2px 4px rgba(15,23,42,0.45));">
        <path d="M14 1C6.82 1 1 6.82 1 14c0 9.75 13 21 13 21s13-11.25 13-21C27 6.82 21.18 1 14 1z" fill="${fill}" stroke="#FFFFFF" stroke-width="2"/>
        <circle cx="14" cy="14" r="5" fill="#FFFFFF"/>
      </svg>
    </div>`,
    iconSize: [28, 36],
    iconAnchor: [14, 35],
    popupAnchor: [0, -34],
  });
}

function buildUserGpsIcon(): L.DivIcon {
  return L.divIcon({
    className: 'urbanpulse-user-gps-dot',
    html: `<div style="width:18px;height:18px;border-radius:9999px;background:#0F6A52;border:3px solid #FFFFFF;box-shadow:0 0 0 4px rgba(16,185,129,0.35),0 2px 6px rgba(15,23,42,0.35);"></div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}

interface CityMapProps<T extends CityMapIssueItem = CityMapIssueItem> {
  center?: [number, number] | null;
  zoom?: number;
  focusZoom?: number | null;
  heightClass?: string;
  complaints?: T[];
  facilities?: MapMarkerFacility[];
  pickerMode?: boolean;
  pickedPosition?: [number, number] | null;
  accuracyMeters?: number | null;
  locationSource?: LocationSourceType | null;
  userLocation?: [number, number] | null;
  userAccuracyMeters?: number | null;
  radiusMeters?: number | null;
  showFacilitiesLegend?: boolean;
  onPickPosition?: (lat: number, lng: number, interaction: 'CLICK' | 'DRAG') => void;
  onSelectComplaint?: (complaint: T) => void;
}

export function CityMap<T extends CityMapIssueItem = CityMapIssueItem>({
  center = null,
  zoom,
  focusZoom = null,
  heightClass = 'h-96',
  complaints = [],
  facilities = [],
  pickerMode = false,
  pickedPosition = null,
  accuracyMeters = null,
  locationSource = null,
  userLocation = null,
  userAccuracyMeters = null,
  radiusMeters = null,
  showFacilitiesLegend = true,
  onPickPosition,
  onSelectComplaint,
}: CityMapProps<T>) {
  const { t, i18n } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const pickerMarkerRef = useRef<L.Marker | null>(null);
  const accuracyCircleRef = useRef<L.Circle | null>(null);
  const userLayerRef = useRef<L.LayerGroup | null>(null);
  const onPickRef = useRef(onPickPosition);
  const onSelectRef = useRef(onSelectComplaint);
  const lastFocusRef = useRef<string | null>(null);
  const lastUserFocusRef = useRef<string | null>(null);

  useEffect(() => {
    onPickRef.current = onPickPosition;
  }, [onPickPosition]);

  useEffect(() => {
    onSelectRef.current = onSelectComplaint;
  }, [onSelectComplaint]);

  // Mount Leaflet map with neutral world view when no real coordinates exist yet
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const initialCenter = center ?? userLocation ?? pickedPosition ?? NEUTRAL_WORLD_CENTER;
    const initialZoom = center || userLocation || pickedPosition ? zoom ?? 14 : NEUTRAL_WORLD_ZOOM;

    const map = L.map(containerRef.current).setView(initialCenter, initialZoom);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const layer = L.layerGroup().addTo(map);
    const userLayer = L.layerGroup().addTo(map);
    mapRef.current = map;
    markersLayerRef.current = layer;
    userLayerRef.current = userLayer;

    if (pickerMode) {
      map.on('click', (e: L.LeafletMouseEvent) => {
        onPickRef.current?.(roundCoord(e.latlng.lat), roundCoord(e.latlng.lng), 'CLICK');
      });
    }

    return () => {
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
      userLayerRef.current = null;
      pickerMarkerRef.current = null;
      accuracyCircleRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-center map when explicit `center`/`zoom` props change (e.g. switching assigned worker tasks)
  const centerLat = center ? center[0] : null;
  const centerLng = center ? center[1] : null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || pickerMode || centerLat === null || centerLng === null) return;
    map.setView([centerLat, centerLng], zoom ?? Math.max(map.getZoom(), 14));
  }, [centerLat, centerLng, zoom, pickerMode]);

  // Render live user GPS position + accuracy circle + nearby discovery radius ring (non-picker mode)
  const userLat = userLocation ? userLocation[0] : null;
  const userLng = userLocation ? userLocation[1] : null;
  useEffect(() => {
    const map = mapRef.current;
    const userLayer = userLayerRef.current;
    if (!map || !userLayer || pickerMode) return;
    userLayer.clearLayers();

    if (userLat === null || userLng === null) {
      lastUserFocusRef.current = null;
      return;
    }

    const pos: [number, number] = [userLat, userLng];

    if (typeof radiusMeters === 'number' && Number.isFinite(radiusMeters) && radiusMeters > 0) {
      L.circle(pos, {
        radius: radiusMeters,
        color: '#0F6A52',
        weight: 1.5,
        dashArray: '6 6',
        fillColor: '#0F6A52',
        fillOpacity: 0.06,
        interactive: false,
      }).addTo(userLayer);
    }

    if (
      typeof userAccuracyMeters === 'number' &&
      Number.isFinite(userAccuracyMeters) &&
      userAccuracyMeters > 0
    ) {
      L.circle(pos, {
        radius: userAccuracyMeters,
        color: '#059669',
        weight: 1.2,
        fillColor: '#10B981',
        fillOpacity: 0.16,
        interactive: false,
      }).addTo(userLayer);
    }

    const userMarker = L.marker(pos, {
      icon: buildUserGpsIcon(),
      title: t('ui.locationPicker.yourGpsLocation'),
      zIndexOffset: 1000,
    });
    const popup = document.createElement('div');
    popup.className = 'text-xs space-y-0.5';
    const titleNode = document.createElement('div');
    titleNode.className = 'font-semibold text-emerald-900';
    titleNode.textContent = t('ui.locationPicker.yourGpsLocation');
    const coordsEl = document.createElement('div');
    coordsEl.className = 'font-mono text-[11px] text-slate-600';
    coordsEl.textContent = `${userLat.toFixed(6)}, ${userLng.toFixed(6)}`;
    popup.appendChild(titleNode);
    popup.appendChild(coordsEl);
    if (typeof userAccuracyMeters === 'number' && userAccuracyMeters > 0) {
      const accEl = document.createElement('div');
      accEl.className = 'text-[11px] text-slate-600';
      const accVal = userAccuracyMeters >= 100 ? Math.round(userAccuracyMeters) : userAccuracyMeters.toFixed(1);
      accEl.textContent = t('ui.locationPicker.accuracyPrefix', { value: accVal });
      popup.appendChild(accEl);
    }
    userMarker.bindPopup(popup).addTo(userLayer);

    const key = `${userLat.toFixed(6)},${userLng.toFixed(6)},${radiusMeters ?? 'all'}`;
    if (lastUserFocusRef.current !== key) {
      lastUserFocusRef.current = key;
      const targetZoom =
        typeof radiusMeters === 'number'
          ? radiusMeters <= 500
            ? 16
            : radiusMeters <= 1000
            ? 15
            : radiusMeters <= 3000
            ? 13
            : 12
          : 15;
      map.setView(pos, targetZoom);
    }
  }, [pickerMode, userLat, userLng, userAccuracyMeters, radiusMeters, t, i18n.language]);

  // Manage draggable picker marker & GPS accuracy circle
  const pickedLat = pickedPosition ? pickedPosition[0] : null;
  const pickedLng = pickedPosition ? pickedPosition[1] : null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pickerMode) return;

    if (pickedLat === null || pickedLng === null) {
      if (pickerMarkerRef.current) {
        pickerMarkerRef.current.remove();
        pickerMarkerRef.current = null;
      }
      if (accuracyCircleRef.current) {
        accuracyCircleRef.current.remove();
        accuracyCircleRef.current = null;
      }
      lastFocusRef.current = null;
      return;
    }

    const pos: [number, number] = [pickedLat, pickedLng];
    const icon = buildPickerPinIcon(locationSource);

    if (pickerMarkerRef.current) {
      pickerMarkerRef.current.setLatLng(pos);
      pickerMarkerRef.current.setIcon(icon);
    } else {
      const marker = L.marker(pos, {
        draggable: true,
        icon,
        title: t('ui.locationPicker.dragPinTitle'),
      }).addTo(map);
      marker.on('dragend', () => {
        const next = marker.getLatLng();
        onPickRef.current?.(roundCoord(next.lat), roundCoord(next.lng), 'DRAG');
      });
      pickerMarkerRef.current = marker;
    }

    const showAccuracy =
      locationSource === 'GPS' &&
      typeof accuracyMeters === 'number' &&
      Number.isFinite(accuracyMeters) &&
      accuracyMeters > 0;

    if (showAccuracy) {
      if (accuracyCircleRef.current) {
        accuracyCircleRef.current.setLatLng(pos);
        accuracyCircleRef.current.setRadius(accuracyMeters);
      } else {
        accuracyCircleRef.current = L.circle(pos, {
          radius: accuracyMeters,
          color: '#0F6A52',
          weight: 1.5,
          fillColor: '#10B981',
          fillOpacity: 0.16,
          interactive: false,
        }).addTo(map);
      }
    } else if (accuracyCircleRef.current) {
      accuracyCircleRef.current.remove();
      accuracyCircleRef.current = null;
    }

    const focusKey = `${pickedLat.toFixed(6)},${pickedLng.toFixed(6)},${focusZoom ?? ''}`;
    if (lastFocusRef.current !== focusKey) {
      lastFocusRef.current = focusKey;
      const targetZoom = focusZoom ?? Math.max(map.getZoom(), 15);
      map.setView(pos, targetZoom);
    }
  }, [pickerMode, pickedLat, pickedLng, locationSource, accuracyMeters, focusZoom, t, i18n.language]);

  // Render real saved complaints and recovery facilities; auto-fit bounds when center & userLocation aren't pinned
  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();

    const now = Date.now();
    const boundsPoints: L.LatLngExpression[] = [];

    for (const c of complaints) {
      if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) continue;
      boundsPoints.push([c.latitude, c.longitude]);

      const color = CATEGORY_COLORS[c.category] ?? '#7C3AED';
      const isOverdue =
        c.status !== 'RESOLVED' &&
        c.status !== 'REJECTED' &&
        Boolean(c.slaDeadlineAt) &&
        new Date(c.slaDeadlineAt as string).getTime() < now;
      const isHigh = c.priority === 'HIGH' || c.priority === 'CRITICAL';

      const marker = L.circleMarker([c.latitude, c.longitude], {
        radius: isHigh ? 9 : 7,
        color: isOverdue ? '#7F1D1D' : '#FFFFFF',
        weight: isOverdue ? 3 : 2,
        fillColor: color,
        fillOpacity: 0.92,
      });

      const popupDiv = document.createElement('div');
      popupDiv.className = 'text-xs space-y-1 min-w-[220px]';
      const titleEl = document.createElement('div');
      titleEl.className = 'font-semibold text-slate-900';
      titleEl.textContent = c.title;
      const metaEl = document.createElement('div');
      metaEl.className = 'text-slate-600';
      metaEl.textContent = `${c.trackingCode} · ${tCategory(t, c.category)}`;
      const sevEl = document.createElement('div');
      sevEl.className = isOverdue ? 'text-red-700 font-medium' : 'text-slate-700';
      sevEl.textContent = t('ui.locationPicker.severityStatusLine', {
        priority: tPriority(t, c.priority),
        status: tStatus(t, c.status),
        overdue: isOverdue ? t('ui.locationPicker.overdueTag') : '',
      });
      popupDiv.appendChild(titleEl);
      popupDiv.appendChild(metaEl);
      popupDiv.appendChild(sevEl);

      if (c.description) {
        const descEl = document.createElement('div');
        descEl.className = 'text-[11px] text-slate-600';
        descEl.textContent =
          c.description.length > 140 ? `${c.description.slice(0, 140)}…` : c.description;
        popupDiv.appendChild(descEl);
      }

      const coordEl = document.createElement('div');
      coordEl.className = 'text-[11px] font-mono text-slate-500';
      coordEl.textContent = `${c.latitude.toFixed(6)}, ${c.longitude.toFixed(6)} · ${formatLocationSource(c.locationSource, t)}`;
      popupDiv.appendChild(coordEl);

      if (c.addressText) {
        const addrEl = document.createElement('div');
        addrEl.className = 'text-[11px] text-slate-600';
        addrEl.textContent = c.addressText;
        popupDiv.appendChild(addrEl);
      }

      if (c.reportedAt) {
        const repEl = document.createElement('div');
        repEl.className = 'text-[11px] text-slate-500';
        repEl.textContent = t('ui.locationPicker.reportedPrefix', {
          date: new Date(c.reportedAt).toLocaleDateString(i18n.language),
        });
        popupDiv.appendChild(repEl);
      }

      if (c.resolvedAt) {
        const resEl = document.createElement('div');
        resEl.className = 'text-[11px] text-emerald-700 font-medium';
        resEl.textContent = t('ui.locationPicker.resolvedPrefix', {
          date: new Date(c.resolvedAt).toLocaleDateString(i18n.language),
        });
        popupDiv.appendChild(resEl);
      }

      if (typeof c.distanceMeters === 'number') {
        const distEl = document.createElement('div');
        distEl.className = 'text-[11px] font-semibold text-[#0F6A52]';
        distEl.textContent = t('ui.locationPicker.distancePrefix', {
          distance: formatDistance(c.distanceMeters),
        });
        popupDiv.appendChild(distEl);
      }

      if (onSelectRef.current) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mt-1.5 text-[#0F6A52] font-semibold underline cursor-pointer';
        btn.textContent = t('ui.locationPicker.viewFullDetails');
        btn.addEventListener('click', () => onSelectRef.current?.(c));
        popupDiv.appendChild(btn);
      }

      marker.on('click', () => {
        onSelectRef.current?.(c);
      });

      marker.bindPopup(popupDiv);
      marker.addTo(layer);
    }

    for (const f of facilities) {
      if (!Number.isFinite(f.latitude) || !Number.isFinite(f.longitude)) continue;
      boundsPoints.push([f.latitude, f.longitude]);

      const icon = L.divIcon({
        className: 'custom-facility-marker',
        html: `<div style="width:16px;height:16px;background:#0F6A52;border:2px solid #fff;border-radius:3px;box-shadow:0 1px 4px rgba(0,0,0,0.35);"></div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      });
      const marker = L.marker([f.latitude, f.longitude], { icon });
      const popupDiv = document.createElement('div');
      popupDiv.className = 'text-xs space-y-1 min-w-[180px]';
      const titleEl = document.createElement('div');
      titleEl.className = 'font-semibold text-slate-900';
      titleEl.textContent = f.name;
      const metaEl = document.createElement('div');
      metaEl.className = 'text-slate-600';
      metaEl.textContent = `${tFacilityType(t, f.facilityType)} · ${tFacilityStatus(t, f.operatingStatus)}`;
      const matsEl = document.createElement('div');
      matsEl.className = 'text-slate-700';
      matsEl.textContent = t('ui.locationPicker.acceptsPrefix', {
        materials: f.acceptedMaterials.map((m) => tWasteClass(t, m)).join(', '),
      });
      popupDiv.appendChild(titleEl);
      popupDiv.appendChild(metaEl);
      popupDiv.appendChild(matsEl);
      marker.bindPopup(popupDiv);
      marker.addTo(layer);
    }

    if (!pickerMode && centerLat === null && centerLng === null && userLat === null && userLng === null) {
      if (boundsPoints.length === 1) {
        map.setView(boundsPoints[0], 15);
      } else if (boundsPoints.length > 1) {
        const bounds = L.latLngBounds(boundsPoints);
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
      }
    }
  }, [complaints, facilities, pickerMode, centerLat, centerLng, userLat, userLng, t, i18n.language]);

  return (
    <div className="space-y-2">
      <div className="relative">
        <div
          ref={containerRef}
          className={`w-full ${heightClass} rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden z-0`}
        />
        {pickerMode && !pickedPosition && (
          <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-[400] px-3 py-1.5 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-300 dark:border-slate-700 shadow-sm text-[11px] font-medium text-slate-700 dark:text-slate-200 max-w-[90%] text-center">
            {t('ui.locationPicker.noLocationHint')}
          </div>
        )}
      </div>
      {pickerMode ? (
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#0F6A52]" /> {t('ui.locationPicker.exactGpsPin')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#1D4ED8]" /> {t('ui.locationPicker.addressSearchPin')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#D97706]" /> {t('ui.locationPicker.manualMapPinLabel')}
          </span>
          <span>{t('ui.locationPicker.clickOrDragHint')}</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626]" /> {tCategory(t, 'POTHOLE_ROAD_DAMAGE')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#16A34A]" /> {tCategory(t, 'GARBAGE')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#EA580C]" /> {tCategory(t, 'BLOCKED_DRAINAGE')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#2563EB]" /> {tCategory(t, 'WATERLOGGING')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#7C3AED]" /> {tCategory(t, 'OTHER')}
          </span>
          {userLocation && (
            <span className="inline-flex items-center gap-1.5 font-medium text-[#0F6A52] dark:text-emerald-400">
              <span className="w-2.5 h-2.5 rounded-full bg-[#0F6A52] ring-2 ring-emerald-400/50" /> {t('ui.locationPicker.yourGpsLegend')}
            </span>
          )}
          {showFacilitiesLegend && facilities.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-[2px] bg-[#0F6A52]" /> {t('ui.locationPicker.recoveryFacilityLegend')}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
