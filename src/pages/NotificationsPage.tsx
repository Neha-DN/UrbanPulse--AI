import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../components/EmptyState.tsx';
import { formatLocalizedDate, tNotificationCategory } from '../i18n/helpers.ts';
import {
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../services/api.ts';

export function NotificationsPage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t, i18n } = useTranslation();
  const [items, setItems] = useState<
    Array<{ id: number; title: string; message: string; category: string; isRead: boolean; createdAt: string }>
  >([]);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    if (isShellPreview) return;
    fetchNotifications()
      .then((r) => {
        setItems(r.notifications);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('common.errorGeneric')));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShellPreview]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold">{t('notifications.title')}</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('notifications.subtitle')}
          </p>
        </div>
        {items.length > 0 && (
          <button
            type="button"
            onClick={async () => {
              setError(null);
              try {
                await markAllNotificationsRead();
                load();
              } catch (err) {
                setError(err instanceof Error ? err.message : t('common.errorGeneric'));
              }
            }}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {t('notifications.markAllRead')}
          </button>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200">
          {error}
        </div>
      )}

      {isShellPreview || items.length === 0 ? (
        <EmptyState
          title={t('notifications.allCaughtUp')}
          description={t('notifications.empty')}
        />
      ) : (
        <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
          {items.map((n) => (
            <div key={n.id} className="px-6 py-4 flex items-start justify-between gap-4">
              <div>
                <p className={`text-sm ${n.isRead ? 'text-slate-600 dark:text-slate-400' : 'font-semibold text-slate-900 dark:text-slate-100'}`}>
                  {n.title}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">{n.message}</p>
                <p className="font-mono text-[11px] text-slate-400 mt-1">
                  {tNotificationCategory(t, n.category)} · {formatLocalizedDate(n.createdAt, i18n.resolvedLanguage ?? i18n.language)}
                </p>
              </div>
              {!n.isRead && (
                <button
                  type="button"
                  onClick={async () => {
                    setError(null);
                    try {
                      await markNotificationRead(n.id);
                      load();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : t('common.errorGeneric'));
                    }
                  }}
                  className="text-xs font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline shrink-0"
                >
                  {t('common.markRead')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
