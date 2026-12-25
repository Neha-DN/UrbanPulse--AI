import { AlertCircle, AlertTriangle, CheckCircle2, Loader2, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocalizedAiTexts } from '../hooks/useLocalizedAiText.ts';
import { normalizeLanguage } from '../i18n/config.ts';
import { formatLocalizedDate } from '../i18n/helpers.ts';
import type { EvidenceGeminiAnalysisResponse } from '../services/api.ts';

export interface EvidenceAiDisplayData {
  status: string;
  modelName?: string | null;
  analysisRecordId?: number | null;
  comparedWithBefore?: boolean;
  visible_content?: string | null;
  relevance_status?: string | null;
  work_evidence_status?: string | null;
  before_after_comparison?: string | null;
  image_issues?: string[];
  evidence_quality?: string | null;
  confidence?: number | null;
  explanation?: string | null;
  recommended_admin_action?: string | null;
  sourceLanguage?: string | null;
  totalMs?: number | null;
  cacheHit?: boolean;
  createdAt?: string | null;
}

export function fromEvidenceApiResponse(
  res: EvidenceGeminiAnalysisResponse
): EvidenceAiDisplayData {
  return {
    status: res.status,
    modelName: res.modelName ?? null,
    analysisRecordId: res.analysisRecordId ?? null,
    comparedWithBefore: res.comparedWithBefore,
    visible_content: res.visible_content,
    relevance_status: res.relevance_status,
    work_evidence_status: res.work_evidence_status,
    before_after_comparison: res.before_after_comparison,
    image_issues: res.image_issues ?? [],
    evidence_quality: res.evidence_quality,
    confidence: res.confidence,
    explanation: res.explanation,
    recommended_admin_action: res.recommended_admin_action,
    sourceLanguage: res.sourceLanguage ?? res.language ?? 'en',
    totalMs: res.timingsMs?.totalMs ?? null,
    cacheHit: Boolean(res.timingsMs?.cacheHit),
  };
}

export function fromPersistedEvidenceRecord(
  record: Record<string, unknown>
): EvidenceAiDisplayData {
  const raw =
    record['rawOutputJson'] && typeof record['rawOutputJson'] === 'object'
      ? (record['rawOutputJson'] as Record<string, unknown>)
      : {};
  const confRaw = record['confidenceScore'];
  const parsedConf =
    typeof confRaw === 'number'
      ? confRaw
      : typeof confRaw === 'string' && confRaw.trim() !== ''
      ? Number(confRaw)
      : null;

  return {
    status: String(record['status'] ?? 'UNCERTAIN'),
    modelName: typeof record['modelName'] === 'string' ? record['modelName'] : null,
    analysisRecordId: typeof record['id'] === 'number' ? record['id'] : null,
    comparedWithBefore: Boolean(raw['comparedWithBefore']),
    visible_content: typeof raw['visible_content'] === 'string' ? raw['visible_content'] : null,
    relevance_status: typeof raw['relevance_status'] === 'string' ? raw['relevance_status'] : null,
    work_evidence_status:
      typeof raw['work_evidence_status'] === 'string' ? raw['work_evidence_status'] : null,
    before_after_comparison:
      typeof raw['before_after_comparison'] === 'string' ? raw['before_after_comparison'] : null,
    image_issues: Array.isArray(raw['image_issues'])
      ? raw['image_issues'].map((v) => String(v))
      : [],
    evidence_quality:
      typeof raw['evidence_quality'] === 'string' ? raw['evidence_quality'] : null,
    confidence: parsedConf !== null && Number.isFinite(parsedConf) ? parsedConf : null,
    explanation:
      typeof record['explanationText'] === 'string' ? record['explanationText'] : null,
    recommended_admin_action:
      typeof raw['recommended_admin_action'] === 'string'
        ? raw['recommended_admin_action']
        : typeof record['predictedLabel'] === 'string'
        ? record['predictedLabel']
        : null,
    sourceLanguage:
      typeof raw['sourceLanguage'] === 'string' ? raw['sourceLanguage'] : 'en',
    createdAt: typeof record['createdAt'] === 'string' ? record['createdAt'] : null,
  };
}

function getActionBadgeClass(action: string | null | undefined): string {
  switch (action) {
    case 'APPROVE_CANDIDATE':
      return 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700';
    case 'REJECT_AND_REWORK':
      return 'bg-red-100 text-red-900 dark:bg-red-950/60 dark:text-red-200 border-red-300 dark:border-red-700';
    case 'REQUEST_MORE_EVIDENCE':
      return 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200 border-amber-300 dark:border-amber-700';
    default:
      return 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700';
  }
}

export function EvidenceAiResultCard({
  data,
  compact = false,
}: {
  data: EvidenceAiDisplayData;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const activeLanguage = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language);
  const isCompleted = data.status === 'COMPLETED';
  const isFailure = data.status === 'FAILED' || data.status === 'MODEL_NOT_AVAILABLE';

  const localized = useLocalizedAiTexts({
    texts: [
      data.visible_content ?? '',
      data.before_after_comparison ?? '',
      data.explanation ?? '',
    ],
    sourceLanguage: data.sourceLanguage ?? 'en',
    targetLanguage: activeLanguage,
    enabled: Boolean(data.visible_content || data.before_after_comparison || data.explanation),
  });

  const visibleText = localized.texts[0] || data.visible_content || '';
  const comparisonText = localized.texts[1] || data.before_after_comparison || '';
  const explanationText = localized.texts[2] || data.explanation || '';

  const tEnum = (group: string, key: string | null | undefined) => {
    if (!key) return '—';
    return t(`ui.evidence.${group}.${key}`, { defaultValue: key });
  };

  return (
    <div
      className={`rounded-xl border text-xs space-y-3 ${compact ? 'p-3.5' : 'p-4'} ${
        isFailure
          ? 'bg-red-50/70 dark:bg-red-950/25 border-red-200 dark:border-red-800 text-red-950 dark:text-red-100'
          : isCompleted
          ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800 text-slate-800 dark:text-slate-200'
          : 'bg-amber-50/80 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-100'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 font-semibold text-sm">
          {isFailure ? (
            <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
          ) : isCompleted ? (
            <CheckCircle2 className="w-4 h-4 text-[#0F6A52] dark:text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          )}
          <span>{t('ui.evidence.evidenceAnalysisTitle')}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {typeof data.confidence === 'number' && (
            <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700">
              {t('common.confidence')}: {Math.round(data.confidence * 100)}%
            </span>
          )}
          {data.recommended_admin_action && !isFailure && (
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${getActionBadgeClass(
                data.recommended_admin_action
              )}`}
            >
              {tEnum('adminActions', data.recommended_admin_action)}
            </span>
          )}
        </div>
      </div>

      {!isFailure && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div className="p-2.5 rounded-lg bg-white/75 dark:bg-[#0B1117]/60 border border-slate-200/80 dark:border-slate-700/80">
            <p className="text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {t('ui.evidence.relevanceLabel')}
            </p>
            <p className="mt-0.5 font-semibold">{tEnum('relevance', data.relevance_status)}</p>
          </div>
          <div className="p-2.5 rounded-lg bg-white/75 dark:bg-[#0B1117]/60 border border-slate-200/80 dark:border-slate-700/80">
            <p className="text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {t('ui.evidence.workEvidenceLabel')}
            </p>
            <p className="mt-0.5 font-semibold">{tEnum('workStatus', data.work_evidence_status)}</p>
          </div>
          <div className="p-2.5 rounded-lg bg-white/75 dark:bg-[#0B1117]/60 border border-slate-200/80 dark:border-slate-700/80">
            <p className="text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {t('ui.evidence.evidenceQualityLabel')}
            </p>
            <p className="mt-0.5 font-semibold">{tEnum('quality', data.evidence_quality)}</p>
          </div>
        </div>
      )}

      {visibleText && (
        <div className="space-y-0.5">
          <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            {t('ui.evidence.visibleContentLabel')}
          </p>
          <p className="leading-relaxed">{visibleText}</p>
        </div>
      )}

      {data.comparedWithBefore && comparisonText ? (
        <div className="space-y-0.5 p-2.5 rounded-lg bg-white/65 dark:bg-[#0B1117]/50 border border-slate-200/80 dark:border-slate-700/80">
          <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            {t('ui.evidence.beforeAfterLabel')}
          </p>
          <p className="leading-relaxed">{comparisonText}</p>
        </div>
      ) : !isFailure && data.comparedWithBefore === false ? (
        <p className="text-[11px] text-slate-600 dark:text-slate-400 italic">
          {t('ui.evidence.noBeforeImageNote')}
        </p>
      ) : null}

      {data.image_issues && data.image_issues.length > 0 && (
        <div className="space-y-1">
          <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
            {t('ui.evidence.imageIssuesLabel')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {data.image_issues.map((issue) => (
              <span
                key={issue}
                className="px-2 py-0.5 rounded bg-amber-100/90 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-[11px] font-medium text-amber-900 dark:text-amber-200"
              >
                {tEnum('issues', issue)}
              </span>
            ))}
          </div>
        </div>
      )}

      {explanationText && (
        <div className="space-y-1">
          <p className="leading-relaxed">{explanationText}</p>
          {localized.translating && (
            <p className="inline-flex items-center gap-1.5 text-[11px] opacity-75">
              <Loader2 className="w-3 h-3 animate-spin" />
              {t('ui.dynamic.translatingAiText')}
            </p>
          )}
          {localized.failed && (
            <p className="text-[11px] text-amber-800 dark:text-amber-300">
              {t('ui.dynamic.aiTranslationFallback')}
            </p>
          )}
        </div>
      )}

      <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-[#0F6A52] dark:text-emerald-400" />
          {t('ui.evidence.humanReviewMandatoryNotice')}
        </span>
        <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
          {[
            data.modelName ?? 'Gemini Vision',
            typeof data.totalMs === 'number' ? `${Math.max(1, Math.round(data.totalMs / 100) / 10)}s` : null,
            data.analysisRecordId ? t('ui.evidence.savedToDbNotice', { id: data.analysisRecordId }) : null,
            data.createdAt ? formatLocalizedDate(data.createdAt, i18n.language) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
    </div>
  );
}
