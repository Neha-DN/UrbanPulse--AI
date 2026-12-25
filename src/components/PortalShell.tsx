import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  LogOut,
  Menu,
  Moon,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { LanguageSelector } from './LanguageSelector.tsx';
import type { UserRole } from '../types/domain.ts';

export interface PortalNavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  stageTag?: string;
}

interface PortalShellProps {
  role: UserRole;
  portalTitle: string;
  sectionLabel: string;
  navItems: PortalNavItem[];
  isShellPreview?: boolean;
  children: ReactNode;
}

const ROLE_PORTAL_KEYS: Record<UserRole, string> = {
  CITIZEN: 'nav.citizenPortal',
  WORKER: 'nav.workerPortal',
  ADMINISTRATOR: 'nav.adminPortal',
};

export function PortalShell({
  role,
  portalTitle,
  sectionLabel,
  navItems,
  isShellPreview = false,
  children,
}: PortalShellProps) {
  const { t } = useTranslation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const { profile, signOut } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const handleSignOut = async () => {
    await signOut();
    navigate('/');
  };

  return (
    <div className="min-h-screen flex bg-[#F6F8F9] dark:bg-[#0B1117] text-slate-900 dark:text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 shrink-0 bg-white dark:bg-[#111A22] border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-6 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
          <Link
            to="/"
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            {t('common.appName')}
          </Link>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
            aria-label={t('common.closeMenu')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-6 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {t(ROLE_PORTAL_KEYS[role])}
          </p>
          <p className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {isShellPreview ? t('common.shellPreviewLabel') : profile?.fullName ?? t('common.signIn')}
          </p>
          {profile?.email && (
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              {profile.email}
            </p>
          )}
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label={portalTitle}>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = location.pathname === item.to;
            return (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setSidebarOpen(false)}
                className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  active
                    ? 'bg-[#0F6A52] text-white dark:bg-[#198266]'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.stageTag && (
                  <span
                    className={`font-mono text-[11px] shrink-0 ${
                      active ? 'text-white/80' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {item.stageTag}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400 px-2 pb-1">
            <span>{t('common.switchPortal')}</span>
            <Link to="/citizen" className="hover:text-[#0F6A52] dark:hover:text-emerald-400 underline-offset-2 hover:underline">
              {t('common.citizen')}
            </Link>
            <span aria-hidden="true">·</span>
            <Link to="/worker" className="hover:text-[#0F6A52] dark:hover:text-emerald-400 underline-offset-2 hover:underline">
              {t('common.worker')}
            </Link>
            <span aria-hidden="true">·</span>
            <Link to="/admin" className="hover:text-[#0F6A52] dark:hover:text-emerald-400 underline-offset-2 hover:underline">
              {t('common.admin')}
            </Link>
          </div>
          {isShellPreview || !profile ? (
            <Link
              to="/auth"
              className="w-full inline-flex items-center justify-center px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {t('common.goToSignIn')}
            </Link>
          ) : (
            <button
              type="button"
              onClick={handleSignOut}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              {t('common.signOut')}
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 px-4 sm:px-8 bg-white dark:bg-[#111A22] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
              aria-label={t('common.openMenu')}
            >
              <Menu className="w-5 h-5" />
            </button>
            <nav className="flex items-center gap-2 text-sm min-w-0" aria-label={t('common.breadcrumb')}>
              <Link
                to="/"
                className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap shrink-0"
              >
                {t('common.home')}
              </Link>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                /
              </span>
              <span className="text-slate-500 dark:text-slate-400 truncate max-w-[140px] sm:max-w-none">
                {portalTitle}
              </span>
              <span className="text-slate-300 dark:text-slate-600 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate hidden sm:inline">
                {sectionLabel}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <LanguageSelector variant="compact" className="sm:hidden" />
            <LanguageSelector variant="default" className="hidden sm:block" />
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              aria-label={theme === 'light' ? t('common.switchToDark') : t('common.switchToLight')}
              title={theme === 'light' ? t('common.switchToDark') : t('common.switchToLight')}
            >
              {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>
            <Link
              to="/"
              className="hidden sm:inline-flex items-center px-3.5 py-1.5 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              {t('common.landingPage')}
            </Link>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">
          {isShellPreview && (
            <div className="mb-6 px-4 py-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-sm text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <p>
                <strong>{t('common.shellPreviewTitle')}</strong> {t('common.shellPreviewDesc')}
              </p>
              <Link
                to="/auth"
                className="font-semibold underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                {t('common.shellPreviewAction')}
              </Link>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
