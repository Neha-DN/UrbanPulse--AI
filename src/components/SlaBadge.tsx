import { useTranslation } from 'react-i18next';

interface SlaTextProps {
  deadlineIso: string | null;
  status: string;
}

export function SlaText({ deadlineIso, status }: SlaTextProps) {
  const { t } = useTranslation();
  if (!deadlineIso) return <span className="font-mono text-xs text-slate-400">{t('enums.sla.noSla')}</span>;
  if (status === 'RESOLVED') {
    return <span className="font-mono text-xs text-emerald-700 dark:text-emerald-400">{t('enums.status.RESOLVED')}</span>;
  }
  if (status === 'REJECTED') {
    return <span className="font-mono text-xs text-slate-500">{t('enums.status.CLOSED')}</span>;
  }

  const diffMs = new Date(deadlineIso).getTime() - Date.now();
  const absHours = Math.floor(Math.abs(diffMs) / 3600000);
  const absMins = Math.floor((Math.abs(diffMs) % 3600000) / 60000);
  const duration = `${absHours}${t('common.hours')} ${absMins}m`;

  if (diffMs < 0) {
    return (
      <span className="font-mono text-xs font-semibold text-red-700 dark:text-red-400 tabular-nums">
        {t('enums.sla.overdue', { hours: duration })}
      </span>
    );
  }
  if (absHours < 4) {
    return (
      <span className="font-mono text-xs font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
        {t('enums.sla.remaining', { hours: duration })}
      </span>
    );
  }
  return (
    <span className="font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums">
      {t('enums.sla.remaining', { hours: duration })}
    </span>
  );
}
