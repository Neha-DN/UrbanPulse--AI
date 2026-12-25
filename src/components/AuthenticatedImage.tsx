import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authFetch } from '../lib/authClient.ts';

interface AuthenticatedImageProps {
  storageKey: string;
  alt: string;
  className?: string;
}

/**
 * Fetches evidence images through the authenticated /api/uploads/:storageKey route
 * with the native session cookie / in-memory Bearer token and renders an ephemeral object URL.
 */
export function AuthenticatedImage({
  storageKey,
  alt,
  className = 'w-40 h-28 object-cover rounded-md border border-slate-200 dark:border-slate-700',
}: AuthenticatedImageProps) {
  const { t } = useTranslation();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setSrc(null);
    setFailed(false);

    authFetch(`/api/uploads/${encodeURIComponent(storageKey)}`)
      .then((res) => {
        if (!res.ok) throw new Error(t('ui.messages.imageUnavailable'));
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [storageKey]);

  if (failed) {
    return (
      <div className="w-40 h-28 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/60 flex items-center justify-center text-[11px] text-slate-500 px-2 text-center">
        {t('components.imageLoadError')}
      </div>
    );
  }

  if (!src) {
    return (
      <div className="w-40 h-28 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/60 flex items-center justify-center text-[11px] text-slate-500">
        {t('common.loading')}
      </div>
    );
  }

  return <img src={src} alt={alt} className={className} />;
}
