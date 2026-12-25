import { useTranslation } from 'react-i18next';
import { tWasteStage } from '../i18n/helpers.ts';

export const WASTE_STAGES = [
  'IDENTIFIED',
  'CLASSIFIED',
  'PATHWAY_SELECTED',
  'FACILITY_MATCHED',
  'COLLECTION_ASSIGNED',
  'COLLECTED',
  'TRANSPORTED',
  'DELIVERY_SUBMITTED',
  'RECEIPT_CONFIRMED',
  'RECOVERY_CONFIRMED',
] as const;

export const STAGE_LABELS: Record<string, string> = {
  IDENTIFIED: 'Identified',
  CLASSIFIED: 'Classified',
  PATHWAY_SELECTED: 'Pathway',
  FACILITY_MATCHED: 'Matched',
  COLLECTION_ASSIGNED: 'Assigned',
  COLLECTED: 'Collected',
  TRANSPORTED: 'Transported',
  DELIVERY_SUBMITTED: 'Delivered',
  RECEIPT_CONFIRMED: 'Receipt OK',
  RECOVERY_CONFIRMED: 'Recovered',
};

export function WasteStageTimeline({ currentStage }: { currentStage: string }) {
  const { t } = useTranslation();
  const activeIdx = WASTE_STAGES.indexOf(currentStage as (typeof WASTE_STAGES)[number]);

  return (
    <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-1.5">
      {WASTE_STAGES.map((stage, idx) => {
        const completed = idx <= activeIdx;
        return (
          <div
            key={stage}
            title={tWasteStage(t, stage)}
            className={`px-2 py-2 rounded-md border text-[11px] font-medium ${
              completed
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-slate-50 dark:bg-[#0B1117] border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500'
            }`}
          >
            <div className="font-mono text-[10px] tabular-nums">{String(idx + 1).padStart(2, '0')}</div>
            <div className="truncate">{tWasteStage(t, stage)}</div>
          </div>
        );
      })}
    </div>
  );
}
