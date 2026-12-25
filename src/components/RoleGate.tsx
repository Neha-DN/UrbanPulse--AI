import { Link, Navigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { LanguageSelector } from './LanguageSelector.tsx';
import { tRole } from '../i18n/helpers.ts';
import type { UserRole } from '../types/domain.ts';
import type { ReactNode } from 'react';

interface RoleGateProps {
  requiredRole: UserRole;
  portalName: string;
  children: (props: { isShellPreview: boolean }) => ReactNode;
}

/**
 * Enforces strict role-based UI routing.
 * - Unauthenticated users are redirected to /auth before any dashboard content renders.
 * - Authenticated users with a different role are strictly blocked with a clear notice.
 * SECURITY NOTE: Backend REST endpoints independently verify JWT signatures,
 * PostgreSQL auth_sessions revocation, and authoritative roles on every protected request.
 */
export function RoleGate({ requiredRole, portalName, children }: RoleGateProps) {
  const { t } = useTranslation();
  const { loading, profile } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F8F9] dark:bg-[#0B1117]">
        <div className="text-sm text-slate-500 dark:text-slate-400">{t('auth.verifyingSession')}</div>
      </div>
    );
  }

  // Authenticated with matching authoritative backend role
  if (profile && profile.role === requiredRole) {
    return <>{children({ isShellPreview: false })}</>;
  }

  // Authenticated with a DIFFERENT role — strictly block access
  if (profile && profile.role !== requiredRole) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#F6F8F9] dark:bg-[#0B1117] px-6">
        <div className="absolute top-4 right-4">
          <LanguageSelector variant="compact" />
        </div>
        <div className="max-w-md w-full bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center">
          <ShieldAlert className="w-8 h-8 text-red-700 dark:text-red-400 mx-auto mb-3" />
          <h1 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
            {t('auth.roleRestrictedTitle')}
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {t('auth.roleRestrictedBody', {
              role: tRole(t, profile.role),
              portal: portalName,
            })}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              to={
                profile.role === 'CITIZEN'
                  ? '/citizen'
                  : profile.role === 'WORKER'
                  ? '/worker'
                  : '/admin'
              }
              className="px-4 py-2 text-sm font-medium rounded-lg bg-[#0F6A52] text-white hover:bg-[#0B5240] transition-colors"
            >
              {t('auth.openMyPortal')}
            </Link>
            <Link
              to="/"
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {t('common.home')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Unauthenticated: redirect to common login page before rendering any dashboard UI
  const nextPath = `${location.pathname}${location.search}`;
  return (
    <Navigate
      to={`/auth?next=${encodeURIComponent(nextPath)}&role=${encodeURIComponent(requiredRole)}`}
      replace
    />
  );
}
