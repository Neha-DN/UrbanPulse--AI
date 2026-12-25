import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Download,
  Star,
} from 'lucide-react';
import { EmptyState } from '../../components/EmptyState.tsx';
import { useLocalizedAiText } from '../../hooks/useLocalizedAiText.ts';
import { normalizeLanguage } from '../../i18n/config.ts';
import {
  formatLocalizedDate,
  tAiLabel,
  tAiStatus,
  tDbDiagnosticsMessage,
  tModelDomain,
  tWasteClassifyMessage,
} from '../../i18n/helpers.ts';
import {
  downloadAdminCsvExport,
  fetchAdminAiAnalyses,
  fetchAdminFeedbackList,
  fetchBootstrapStatus,
  fetchSystemReadiness,
  testDatabaseConnectivity,
  type AdminAiAnalysisItem,
  type AdminFeedbackListItem,
  type BootstrapStatusResponse,
} from '../../services/api.ts';
import type { SystemReadinessResponse } from '../../types/domain.ts';

type InsightMode = 'aiAnalysis' | 'feedback' | 'reports' | 'settings';

function LocalizedAiLogExplanation({
  text,
  targetLanguage,
}: {
  text: string;
  targetLanguage: string;
}) {
  const { t } = useTranslation();
  const lang = normalizeLanguage(targetLanguage);
  const deterministic = tWasteClassifyMessage(t, text);
  const wasDeterministicallyMapped = deterministic !== text;
  const [translateRequested, setTranslateRequested] = useState(false);

  const translated = useLocalizedAiText({
    text: deterministic,
    sourceLanguage: null,
    targetLanguage: lang,
    enabled: translateRequested && !wasDeterministicallyMapped && lang !== 'en',
  });

  if (wasDeterministicallyMapped || lang === 'en') {
    return <p className="text-[11px] text-slate-500 truncate max-w-xs">{deterministic}</p>;
  }

  return (
    <div className="max-w-xs space-y-0.5">
      <p className="text-[11px] text-slate-500 truncate">
        {translateRequested && translated.isTranslated ? translated.text : deterministic}
      </p>
      {!translated.isTranslated && (
        <button
          type="button"
          onClick={() => setTranslateRequested(true)}
          disabled={translated.translating}
          className="text-[10px] font-medium text-[#0F6A52] dark:text-emerald-400 hover:underline disabled:opacity-60"
        >
          {translated.translating
            ? t('ui.dynamic.translatingAiText')
            : translated.failed
            ? t('ui.dynamic.aiTranslationFallback')
            : t('ui.dynamic.translateAiNote')}
        </button>
      )}
    </div>
  );
}

export function AdminInsightsPage({
  mode,
  isShellPreview,
}: {
  mode: InsightMode;
  isShellPreview: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [analyses, setAnalyses] = useState<AdminAiAnalysisItem[]>([]);
  const [feedback, setFeedback] = useState<AdminFeedbackListItem[]>([]);
  const [avgRating, setAvgRating] = useState<number | null>(null);
  const [readiness, setReadiness] = useState<SystemReadinessResponse | null>(null);
  const [bootstrap, setBootstrap] = useState<BootstrapStatusResponse | null>(null);
  const [dbStatus, setDbStatus] = useState<{ state: 'idle' | 'busy' | 'ok' | 'err'; msg?: string }>({
    state: 'idle',
  });
  const [loading, setLoading] = useState(false);
  const [exportBusy, setExportBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setNotice(null);
    if (isShellPreview) return;

    if (mode === 'aiAnalysis') {
      setLoading(true);
      fetchAdminAiAnalyses()
        .then((r) => setAnalyses(r.analyses))
        .catch((err) => setNotice({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadAiAnalysesFailed') }))
        .finally(() => setLoading(false));
    } else if (mode === 'feedback') {
      setLoading(true);
      fetchAdminFeedbackList()
        .then((r) => {
          setFeedback(r.feedback);
          setAvgRating(r.averageRating);
        })
        .catch((err) => setNotice({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadFeedbackFailed') }))
        .finally(() => setLoading(false));
    } else if (mode === 'settings') {
      setLoading(true);
      Promise.all([
        fetchSystemReadiness().then(setReadiness),
        fetchBootstrapStatus().then(setBootstrap),
      ])
        .catch((err) =>
          setNotice({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.loadReadinessFailed') })
        )
        .finally(() => setLoading(false));
    }
  }, [mode, isShellPreview]);

  const handleExport = async (entity: 'complaints' | 'workers' | 'feedback' | 'audit' | 'waste') => {
    setExportBusy(entity);
    setNotice(null);
    try {
      await downloadAdminCsvExport(entity);
      setNotice({ type: 'ok', text: t('ui.messages.csvDownloaded', { filename: entity }) });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.exportFailed') });
    } finally {
      setExportBusy(null);
    }
  };

  if (mode === 'aiAnalysis') {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {t('ui.adminUi.aiLogTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('ui.adminUi.aiLogSubtitle')}
          </p>
        </div>

        {notice && (
          <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{notice.text}</span>
          </div>
        )}

        {loading ? (
          <div className="text-sm text-slate-500">{t('common.loading')}</div>
        ) : analyses.length === 0 ? (
          <EmptyState
            title={t('common.noRecords')}
            description={t('ui.adminUi.aiLogSubtitle')}
          />
        ) : (
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-[#F6F8F9] dark:bg-[#0B1117] text-xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3 font-medium">{t('ui.complaints.colIssue')}</th>
                  <th className="px-5 py-3 font-medium">{t('common.model')}</th>
                  <th className="px-5 py-3 font-medium">{t('common.status')}</th>
                  <th className="px-5 py-3 font-medium">{t('common.category')}</th>
                  <th className="px-5 py-3 font-medium">{t('common.confidence')}</th>
                  <th className="px-5 py-3 font-medium">{t('common.date')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {analyses.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3.5">
                      <p className="font-mono text-xs font-semibold">{a.trackingCode ?? t('ui.adminUi.standalone')}</p>
                      <p className="text-xs text-slate-500 truncate max-w-xs">{a.complaintTitle ?? '—'}</p>
                    </td>
                    <td className="px-5 py-3.5 text-xs">
                      <p className="font-medium">{a.modelName}</p>
                      <p className="font-mono text-[11px] text-slate-500">{tModelDomain(t, a.modelDomain)}</p>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs">
                      {tAiStatus(t, a.status)}
                    </td>
                    <td className="px-5 py-3.5 text-xs">
                      <p>
                        {tAiLabel(t, a.predictedLabel)}
                        {a.humanOverrideLabel ? ` (${tAiLabel(t, a.humanOverrideLabel)})` : ''}
                      </p>
                      {a.explanationText && (
                        <LocalizedAiLogExplanation
                          text={a.explanationText}
                          targetLanguage={i18n.language}
                        />
                      )}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs">
                      {a.confidenceScore ? `${Math.round(Number(a.confidenceScore) * 100)}%` : '—'}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-slate-500">
                      {formatLocalizedDate(a.createdAt, i18n.language)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  if (mode === 'feedback') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
              {t('ui.adminUi.feedbackTitle')}
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('ui.adminUi.feedbackSubtitle')}
            </p>
          </div>
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-3 text-right">
            <p className="text-[11px] text-slate-500">{t('ui.adminUi.averageRating', { count: feedback.length })}</p>
            <p className="font-mono text-xl font-bold text-slate-900 dark:text-slate-100">
              {avgRating !== null ? `${avgRating} / 5` : '—'}
            </p>
          </div>
        </div>

        {notice && (
          <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200">
            {notice.text}
          </div>
        )}

        {loading ? (
          <div className="text-sm text-slate-500">{t('common.loading')}</div>
        ) : feedback.length === 0 ? (
          <EmptyState
            title={t('common.noRecords')}
            description={t('ui.adminUi.feedbackSubtitle')}
          />
        ) : (
          <div className="space-y-3">
            {feedback.map((f) => (
              <div
                key={f.id}
                className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold">{f.trackingCode}</span>
                    <span className="inline-flex items-center gap-0.5 text-amber-500">
                      {Array.from({ length: 5 }).map((_, i) => (
                        <Star key={i} className={`w-3.5 h-3.5 ${i < f.rating ? 'fill-current' : 'opacity-25'}`} />
                      ))}
                    </span>
                    <span className="text-xs text-slate-500">
                      {f.citizenName}
                      {f.workerName ? ` · ${t('common.worker')}: ${f.workerName}` : ''}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{f.complaintTitle}</p>
                  {f.comment && <p className="text-sm text-slate-600 dark:text-slate-300">{f.comment}</p>}
                </div>
                <span className="font-mono text-xs text-slate-400 shrink-0">
                  {formatLocalizedDate(f.createdAt, i18n.language)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (mode === 'reports') {
    const datasets: Array<{
      key: 'complaints' | 'workers' | 'feedback' | 'audit' | 'waste';
      title: string;
      desc: string;
    }> = [
      { key: 'complaints', title: t('ui.adminOps.csvComplaintsTitle'), desc: t('ui.adminOps.csvComplaintsDesc') },
      { key: 'workers', title: t('ui.adminOps.csvWorkersTitle'), desc: t('ui.adminOps.csvWorkersDesc') },
      { key: 'waste', title: t('ui.adminOps.csvWasteTitle'), desc: t('ui.adminOps.csvWasteDesc') },
      { key: 'feedback', title: t('ui.adminOps.csvFeedbackTitle'), desc: t('ui.adminOps.csvFeedbackDesc') },
      { key: 'audit', title: t('ui.adminOps.csvAuditTitle'), desc: t('ui.adminOps.csvAuditDesc') },
    ];

    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {t('ui.adminUi.reportsTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('ui.adminUi.reportsSubtitle')}
          </p>
        </div>

        {notice && (
          <div
            className={`p-4 rounded-lg border text-sm flex items-start gap-2 ${
              notice.type === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
            }`}
          >
            {notice.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {datasets.map((ds) => (
            <div
              key={ds.key}
              className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  {ds.title}
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {ds.desc}
                </p>
              </div>
              <button
                type="button"
                disabled={exportBusy === ds.key || isShellPreview}
                onClick={() => handleExport(ds.key)}
                className="self-start inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                {exportBusy === ds.key ? t('ui.adminUi.preparingCsv') : t('ui.adminUi.downloadCsv')}
              </button>
            </div>
          ))}
        </div>

        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold">{t('admin.roadImpactTitle')}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t('admin.roadImpactSubtitle')}
            </p>
          </div>
          <Link
            to="/admin/road-impact"
            className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline whitespace-nowrap"
          >
            {t('common.open')} →
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {t('ui.adminUi.settingsTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('ui.adminUi.settingsSubtitle')}
          </p>
        </div>
        <button
          type="button"
          disabled={dbStatus.state === 'busy'}
          onClick={async () => {
            setDbStatus({ state: 'busy' });
            try {
              const r = await testDatabaseConnectivity();
              setDbStatus({ state: 'ok', msg: tDbDiagnosticsMessage(t, r) });
            } catch (err) {
              setDbStatus({
                state: 'err',
                msg: err instanceof Error ? err.message : t('ui.messages.dbCheckFailed'),
              });
            }
          }}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] disabled:opacity-50"
        >
          <Database className="w-3.5 h-3.5" />
          {dbStatus.state === 'busy' ? t('common.checking') : t('ui.adminUi.verifyPostgres')}
        </button>
      </div>

      {dbStatus.state !== 'idle' && dbStatus.msg && (
        <div
          className={`p-4 rounded-lg border text-sm ${
            dbStatus.state === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
          }`}
        >
          {dbStatus.msg}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500">{t('common.loading')}</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2 text-xs">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">{t('ui.adminUi.databaseSecurity')}</h2>
            <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">{t('ui.adminOps.sysPostgres')}</span>
              <span className="font-mono font-semibold">{readiness?.database.configured ? t('common.yes') : t('common.no')}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">{t('ui.adminOps.sysSslMode')}</span>
              <span className="font-mono">{readiness?.database.sslMode ?? '—'}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">{t('ui.adminOps.sysJwtSecret')}</span>
              <span className="font-mono font-semibold">{readiness?.auth.jwtSecretConfigured ? t('common.yes') : t('common.no')}</span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">{t('ui.adminOps.sysAdminBootstrap')}</span>
              <span className="font-mono">{bootstrap?.bootstrapAvailable ? t('ui.adminOps.unlocked') : t('ui.adminOps.locked')}</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-slate-500">{t('ui.adminOps.sysGeminiVision')}</span>
              <span className="font-mono font-semibold">{readiness?.geminiConfigured ? t('common.yes') : t('common.no')}</span>
            </div>
          </div>

          <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">{t('ui.adminUi.governanceShortcuts')}</h2>
            <p className="text-slate-500 leading-relaxed">
              {t('admin.operationsSubtitle')}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link to="/admin/sla" className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                {t('ui.adminUi.tabSla')}
              </Link>
              <Link to="/admin/departments" className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                {t('ui.adminUi.tabDepartments')}
              </Link>
              <Link to="/admin/users" className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                {t('ui.adminUi.tabUsers')}
              </Link>
              <Link to="/admin/audit" className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                {t('ui.adminUi.tabAudit')}
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
