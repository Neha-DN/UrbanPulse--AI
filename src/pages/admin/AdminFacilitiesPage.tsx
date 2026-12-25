import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  LocateFixed,
  Pencil,
  Power,
  Trash2,
  X,
} from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import { tFacilityStatus, tFacilityType, tWasteClass, tWastePathway } from '../../i18n/helpers.ts';
import {
  createFacility,
  deleteFacility,
  fetchFacilities,
  updateFacility,
  type RecoveryFacilityItem,
} from '../../services/api.ts';
import { WASTE_MODEL_CLASSES } from '../../types/domain.ts';

const OPERATING_STATUSES: RecoveryFacilityItem['operatingStatus'][] = [
  'ACTIVE',
  'LIMITED_CAPACITY',
  'MAINTENANCE',
  'OFFLINE',
];

const FACILITY_TYPES = [
  'Material Recovery Facility',
  'Recycling Center',
  'Composting Facility',
  'Waste Processing Plant',
  'Authorized E-Waste Center',
  'Sanitary Landfill / Residual Facility',
];

const ALL_PATHWAYS = [
  'REUSABLE',
  'RECYCLABLE',
  'COMPOSTABLE',
  'RESIDUAL',
  'HAZARDOUS_SPECIAL_HANDLING',
];

export function AdminFacilitiesPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t } = useTranslation();
  const [facilities, setFacilities] = useState<RecoveryFacilityItem[]>([]);
  const [loading, setLoading] = useState(false);

  // Form state (shared for Create and Edit)
  const [editingId, setEditingId] = useState<number | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [facilityType, setFacilityType] = useState('Material Recovery Facility');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [capacity, setCapacity] = useState('');
  const [available, setAvailable] = useState('');
  const [capability, setCapability] = useState('Sorting, recovery, and certified transfer');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [operatingStatus, setOperatingStatus] =
    useState<RecoveryFacilityItem['operatingStatus']>('ACTIVE');
  const [acceptedMaterials, setAcceptedMaterials] = useState<string[]>(['PLASTIC', 'PAPER']);
  const [acceptedPathways, setAcceptedPathways] = useState<string[]>(['RECYCLABLE']);
  const [eWasteAuthorized, setEWasteAuthorized] = useState(false);
  const [specialHandlingAuthorized, setSpecialHandlingAuthorized] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);

  // Card quick-update drafts
  const [statusDraft, setStatusDraft] = useState<Record<number, RecoveryFacilityItem['operatingStatus']>>({});
  const [availDraft, setAvailDraft] = useState<Record<number, string>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = () => {
    if (isShellPreview) return;
    setLoading(true);
    fetchFacilities()
      .then((r) => {
        setFacilities(r.facilities);
        const nextStatus: Record<number, RecoveryFacilityItem['operatingStatus']> = {};
        const nextAvail: Record<number, string> = {};
        for (const f of r.facilities) {
          nextStatus[f.id] = f.operatingStatus;
          nextAvail[f.id] = String(f.availableCapacityTons);
        }
        setStatusDraft(nextStatus);
        setAvailDraft(nextAvail);
      })
      .catch((err) =>
        setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadFacilitiesFailed') })
      )
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  const resetForm = () => {
    setEditingId(null);
    setCode('');
    setName('');
    setFacilityType('Material Recovery Facility');
    setAddress('');
    setCity('');
    setLat('');
    setLng('');
    setCapacity('');
    setAvailable('');
    setCapability('Sorting, recovery, and certified transfer');
    setContactName('');
    setContactPhone('');
    setContactEmail('');
    setOperatingStatus('ACTIVE');
    setAcceptedMaterials(['PLASTIC', 'PAPER']);
    setAcceptedPathways(['RECYCLABLE']);
    setEWasteAuthorized(false);
    setSpecialHandlingAuthorized(false);
  };

  const startEdit = (f: RecoveryFacilityItem) => {
    setFeedback(null);
    setEditingId(f.id);
    setCode(f.facilityCode);
    setName(f.name);
    setFacilityType(f.facilityType);
    setAddress(f.address);
    setCity(f.city ?? '');
    setLat(String(f.latitude));
    setLng(String(f.longitude));
    setCapacity(String(f.capacityTonsPerDay));
    setAvailable(String(f.availableCapacityTons));
    setCapability(f.processingCapability);
    setContactName(f.contactName ?? '');
    setContactPhone(f.contactPhone ?? '');
    setContactEmail(f.contactEmail ?? '');
    setOperatingStatus(f.operatingStatus);
    setAcceptedMaterials([...f.acceptedMaterials]);
    setAcceptedPathways([...f.acceptedPathways]);
    setEWasteAuthorized(f.eWasteAuthorized);
    setSpecialHandlingAuthorized(f.specialHandlingAuthorized);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const toggleItem = (list: string[], value: string, setter: (next: string[]) => void) => {
    setter(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
  };

  const handleUseGpsForFacility = () => {
    setFeedback(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setFeedback({ type: 'err', text: t('ui.messages.geoUnsupported') });
      return;
    }
    setGpsBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsBusy(false);
        setLat((Math.round(pos.coords.latitude * 1e6) / 1e6).toFixed(6));
        setLng((Math.round(pos.coords.longitude * 1e6) / 1e6).toFixed(6));
        setFeedback({ type: 'ok', text: t('ui.messages.geoCaptured') });
      },
      (geoErr) => {
        setGpsBusy(false);
        setFeedback({
          type: 'err',
          text:
            geoErr.code === geoErr.PERMISSION_DENIED
              ? t('ui.messages.geoDenied')
              : t('ui.messages.geoFailed'),
        });
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (isShellPreview) {
      setFeedback({ type: 'err', text: t('ui.messages.signInAdminFacility') });
      return;
    }

    const parsedLat = Number(lat);
    const parsedLng = Number(lng);
    const parsedCap = Number(capacity);
    const parsedAvail = Number(available);

    if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
      setFeedback({ type: 'err', text: t('ui.messages.invalidLat') });
      return;
    }
    if (!Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180) {
      setFeedback({ type: 'err', text: t('ui.messages.invalidLng') });
      return;
    }
    if (!Number.isFinite(parsedCap) || parsedCap <= 0) {
      setFeedback({ type: 'err', text: t('ui.messages.invalidCapacity') });
      return;
    }
    if (!Number.isFinite(parsedAvail) || parsedAvail < 0 || parsedAvail > parsedCap) {
      setFeedback({
        type: 'err',
        text: t('ui.messages.invalidAvailRange', { max: parsedCap }),
      });
      return;
    }
    if (acceptedMaterials.length === 0) {
      setFeedback({ type: 'err', text: t('ui.messages.selectMaterial') });
      return;
    }
    if (acceptedPathways.length === 0) {
      setFeedback({ type: 'err', text: t('ui.messages.selectPathway') });
      return;
    }

    const payload = {
      facilityCode: code.trim(),
      name: name.trim(),
      facilityType: facilityType.trim(),
      address: address.trim(),
      city: city.trim() || null,
      latitude: parsedLat,
      longitude: parsedLng,
      acceptedMaterials,
      acceptedPathways,
      capacityTonsPerDay: parsedCap,
      availableCapacityTons: parsedAvail,
      processingCapability: capability.trim(),
      eWasteAuthorized,
      specialHandlingAuthorized,
      operatingStatus,
      contactName: contactName.trim() || null,
      contactPhone: contactPhone.trim() || null,
      contactEmail: contactEmail.trim() || null,
    };

    setSubmitting(true);
    try {
      if (editingId !== null) {
        await updateFacility(editingId, payload);
        setFeedback({ type: 'ok', text: t('ui.messages.facilityUpdated', { name: payload.name }) });
      } else {
        await createFacility(payload);
        setFeedback({ type: 'ok', text: t('ui.messages.facilityRegistered', { name: payload.name }) });
      }
      resetForm();
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.saveFacilityFailed') });
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickUpdate = async (f: RecoveryFacilityItem, overrideStatus?: RecoveryFacilityItem['operatingStatus']) => {
    setFeedback(null);
    const nextStatus = overrideStatus ?? statusDraft[f.id] ?? f.operatingStatus;
    const nextAvail = Number(availDraft[f.id] ?? String(f.availableCapacityTons));
    const maxCap = Number(f.capacityTonsPerDay);

    if (!Number.isFinite(nextAvail) || nextAvail < 0) {
      setFeedback({ type: 'err', text: t('ui.messages.invalidAvailNonNeg') });
      return;
    }
    if (Number.isFinite(maxCap) && maxCap > 0 && nextAvail > maxCap) {
      setFeedback({
        type: 'err',
        text: t('ui.messages.availExceedsCap', { avail: nextAvail, max: maxCap }),
      });
      return;
    }

    setSavingId(f.id);
    try {
      await updateFacility(f.id, {
        operatingStatus: nextStatus,
        availableCapacityTons: nextAvail,
      });
      setFeedback({
        type: 'ok',
        text: t('ui.messages.facilityQuickUpdated', {
          name: f.name,
          status: tFacilityStatus(t, nextStatus),
          avail: nextAvail,
        }),
      });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.updateFacilityFailed') });
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (f: RecoveryFacilityItem) => {
    setFeedback(null);
    setDeletingId(f.id);
    try {
      await deleteFacility(f.id);
      if (editingId === f.id) resetForm();
      setConfirmDeleteId(null);
      setFeedback({ type: 'ok', text: t('ui.messages.facilityDeleted', { name: f.name }) });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.deleteFacilityFailed') });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">{t('admin.facilitiesTitle')}</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('admin.facilitiesSubtitle')}
        </p>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-sm flex items-start gap-2 ${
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

      <form
        onSubmit={handleSubmit}
        className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold">
            {editingId !== null ? t('ui.adminUi.editFacility') : t('ui.adminUi.registerFacility')}
          </h2>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleUseGpsForFacility}
              disabled={gpsBusy}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline disabled:opacity-60"
            >
              {gpsBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LocateFixed className="w-3.5 h-3.5" />}
              {gpsBusy ? t('citizen.locatingGps') : t('citizen.useMyGps')}
            </button>
            {editingId !== null && (
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
                {t('ui.adminUi.cancelEdit')}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <input required value={code} onChange={(e) => setCode(e.target.value)} placeholder={t('ui.adminUi.facilityCodePlaceholder')} className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder={t('admin.facilityName')} className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <select value={facilityType} onChange={(e) => setFacilityType(e.target.value)} className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700">
            {FACILITY_TYPES.map((ft) => (
              <option key={ft} value={ft}>{tFacilityType(t, ft)}</option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <input required value={address} onChange={(e) => setAddress(e.target.value)} placeholder={t('common.address')} className="sm:col-span-2 px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <input value={city} onChange={(e) => setCity(e.target.value)} placeholder={t('citizen.preferredCity')} className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <select value={operatingStatus} onChange={(e) => setOperatingStatus(e.target.value as RecoveryFacilityItem['operatingStatus'])} className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700">
            {OPERATING_STATUSES.map((s) => (
              <option key={s} value={s}>{tFacilityStatus(t, s)}</option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <input required type="number" step="0.000001" min="-90" max="90" value={lat} onChange={(e) => setLat(e.target.value)} placeholder={t('common.latitude')} className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <input required type="number" step="0.000001" min="-180" max="180" value={lng} onChange={(e) => setLng(e.target.value)} placeholder={t('common.longitude')} className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <input required type="number" step="0.01" min="0.01" value={capacity} onChange={(e) => setCapacity(e.target.value)} placeholder={t('ui.adminUi.dailyCapacityTons')} className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <input required type="number" step="0.01" min="0" value={available} onChange={(e) => setAvailable(e.target.value)} placeholder={t('ui.adminUi.availableCapacityTons')} className="px-3 py-2 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
        </div>

        <input required value={capability} onChange={(e) => setCapability(e.target.value)} placeholder={t('ui.adminUi.capabilityPlaceholder')} className="w-full px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <input value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder={t('ui.adminUi.contactNamePlaceholder')} className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} placeholder={t('ui.adminUi.contactPhonePlaceholder')} className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
          <input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} placeholder={t('ui.adminUi.contactEmailPlaceholder')} className="px-3 py-2 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700" />
        </div>

        <div>
          <p className="text-xs font-semibold text-slate-500 mb-1.5">{t('ui.adminUi.acceptedMaterialsLabel')}</p>
          <div className="flex flex-wrap gap-2">
            {WASTE_MODEL_CLASSES.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => toggleItem(acceptedMaterials, m, setAcceptedMaterials)}
                className={`px-2.5 py-1 font-mono text-xs rounded border ${
                  acceptedMaterials.includes(m)
                    ? 'bg-[#0F6A52] text-white border-[#0F6A52]'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {tWasteClass(t, m)}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="text-xs font-semibold text-slate-500 mb-1.5">{t('ui.adminUi.acceptedPathwaysLabel')}</p>
          <div className="flex flex-wrap gap-2">
            {ALL_PATHWAYS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => toggleItem(acceptedPathways, p, setAcceptedPathways)}
                className={`px-2.5 py-1 font-mono text-[11px] rounded border ${
                  acceptedPathways.includes(p)
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-transparent'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {tWastePathway(t, p)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-6 text-sm">
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={eWasteAuthorized} onChange={(e) => setEWasteAuthorized(e.target.checked)} />
            {t('ui.adminUi.ewasteAuthorized')}
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={specialHandlingAuthorized} onChange={(e) => setSpecialHandlingAuthorized(e.target.checked)} />
            {t('ui.adminUi.specialHandlingAuthorized')}
          </label>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0c5643] disabled:opacity-60"
        >
          {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
          {editingId !== null ? t('ui.adminUi.updateFacility') : t('ui.adminUi.registerFacilityBtn')}
        </button>
      </form>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          {t('common.loading')}
        </div>
      ) : isShellPreview || facilities.length === 0 ? (
        <EmptyState
          title={t('common.noRecords')}
          description={t('admin.facilitiesSubtitle')}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {facilities.map((f) => {
            const isActive = f.operatingStatus === 'ACTIVE' || f.operatingStatus === 'LIMITED_CAPACITY';
            return (
              <div key={f.id} className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-slate-900 dark:text-slate-100">{f.name}</h3>
                    <p className="text-xs text-slate-500">
                      {f.facilityCode} · {tFacilityType(t, f.facilityType)}
                    </p>
                  </div>
                  <span
                    className={`font-mono text-[11px] font-semibold px-2 py-0.5 rounded ${
                      f.operatingStatus === 'ACTIVE'
                        ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : f.operatingStatus === 'LIMITED_CAPACITY'
                        ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {tFacilityStatus(t, f.operatingStatus)}
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {f.address}
                  {f.city ? `, ${f.city}` : ''}
                </p>
                <p className="text-[11px] font-mono text-slate-500">
                  {f.latitude.toFixed(6)}, {f.longitude.toFixed(6)}
                </p>
                <p className="text-xs font-mono">
                  {t('admin.capacity')}: {f.availableCapacityTons}t / {f.capacityTonsPerDay}t
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {t('admin.supportedClasses')}: {f.acceptedMaterials.map((m) => tWasteClass(t, m)).join(', ')}
                </p>
                <p className="text-xs text-slate-500">
                  {t('citizen.recoveryPathway')}: {f.acceptedPathways.map((p) => tWastePathway(t, p)).join(', ')}
                </p>
                <p className="text-xs text-slate-500">
                  {t('ui.adminUi.ewasteAuthorized')}: {f.eWasteAuthorized ? t('common.yes') : t('common.no')} · {t('ui.adminUi.specialHandlingAuthorized')}: {f.specialHandlingAuthorized ? t('common.yes') : t('common.no')}
                </p>
                {(f.contactName || f.contactPhone || f.contactEmail) && (
                  <p className="text-xs text-slate-500">
                    {[f.contactName, f.contactPhone, f.contactEmail].filter(Boolean).join(' · ')}
                  </p>
                )}

                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-end gap-2">
                  <label className="text-[11px] text-slate-500 flex flex-col gap-1">
                    {t('common.status')}
                    <select
                      value={statusDraft[f.id] ?? f.operatingStatus}
                      onChange={(e) =>
                        setStatusDraft((prev) => ({
                          ...prev,
                          [f.id]: e.target.value as RecoveryFacilityItem['operatingStatus'],
                        }))
                      }
                      className="px-2.5 py-1.5 text-xs font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    >
                      {OPERATING_STATUSES.map((s) => (
                        <option key={s} value={s}>{tFacilityStatus(t, s)}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-[11px] text-slate-500 flex flex-col gap-1">
                    {t('ui.adminUi.availableTons')}
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={availDraft[f.id] ?? String(f.availableCapacityTons)}
                      onChange={(e) => setAvailDraft((prev) => ({ ...prev, [f.id]: e.target.value }))}
                      className="w-24 px-2.5 py-1.5 text-xs font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={savingId === f.id}
                    onClick={() => void handleQuickUpdate(f)}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0c5643] disabled:opacity-60"
                  >
                    {savingId === f.id ? t('common.saving') : t('common.save')}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => startEdit(f)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Pencil className="w-3 h-3" />
                    {t('ui.adminUi.editDetails')}
                  </button>
                  <button
                    type="button"
                    disabled={savingId === f.id}
                    onClick={() => void handleQuickUpdate(f, isActive ? 'OFFLINE' : 'ACTIVE')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Power className="w-3 h-3" />
                    {isActive ? t('ui.adminUi.deactivateFacility') : t('ui.adminUi.activateFacility')}
                  </button>
                  {confirmDeleteId === f.id ? (
                    <span className="inline-flex items-center gap-1.5 text-xs">
                      <button
                        type="button"
                        disabled={deletingId === f.id}
                        onClick={() => void handleDelete(f)}
                        className="px-2.5 py-1 font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
                      >
                        {deletingId === f.id ? t('common.loading') : t('ui.adminUi.confirmDelete')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-1 text-slate-500 hover:text-slate-800"
                      >
                        {t('common.cancel')}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(f.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                    >
                      <Trash2 className="w-3 h-3" />
                      {t('common.delete')}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
