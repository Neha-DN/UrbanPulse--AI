import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  HardHat,
  Info,
  Lock,
  ShieldCheck,
  User,
} from 'lucide-react';
import {
  FIREBASE_PROJECT_ID,
  getCurrentHostname,
  isFirebaseClientConfigured,
} from '../lib/firebase.ts';
import { useAuth, type AuthErrorInfo } from '../context/AuthContext.tsx';
import {
  ApiError,
  fetchBootstrapStatus,
  fetchDatabaseDiagnostics,
  fetchSystemReadiness,
  requestPasswordReset,
  resetPasswordWithToken,
  type BootstrapStatusResponse,
  type DatabaseDiagnosticsResponse,
} from '../services/api.ts';
import type { SystemReadinessResponse, UserRole } from '../types/domain.ts';
import { LanguageSelector } from '../components/LanguageSelector.tsx';
import { tApiError, tRole } from '../i18n/helpers.ts';

type Mode = 'signin' | 'register' | 'forgot' | 'reset' | 'setPassword' | 'bootstrap';

function getCategoryLabel(t: TFunction, category: AuthErrorInfo['category']): string {
  return t(`auth.errorCategories.${category}`, { defaultValue: category });
}

function getErrorHeading(t: TFunction, err: AuthErrorInfo): string {
  switch (err.code) {
    case 'DATABASE_NOT_CONFIGURED':
    case 'DATABASE_INVALID_CONFIG':
    case 'DATABASE_LOCALHOST_DISALLOWED':
    case 'DATABASE_AUTH_FAILED':
    case 'DATABASE_MISSING':
    case 'DATABASE_TLS_ERROR':
    case 'DATABASE_MIGRATION_PENDING':
    case 'DATABASE_UNREACHABLE':
    case 'ACCOUNT_NOT_PROVISIONED':
    case 'ROLE_MISMATCH':
    case 'INVALID_CREDENTIALS':
      return t(`auth.errorHeadings.${err.code}`);
    case 'auth/unauthorized-domain':
      return t('auth.errorHeadings.UNAUTHORIZED_DOMAIN');
    case 'INVALID_FIREBASE_TOKEN':
    case 'FIREBASE_TOKEN_EXPIRED':
    case 'FIREBASE_PROJECT_MISMATCH':
    case 'MISSING_FIREBASE_TOKEN':
    case 'FIREBASE_MISSING_EMAIL':
      return t('auth.errorHeadings.FIREBASE_VERIFY_FAILED');
    default:
      return getCategoryLabel(t, err.category);
  }
}

function getRoleOptions(t: TFunction): Array<{
  role: UserRole;
  label: string;
  shortLabel: string;
  portalName: string;
  description: string;
  emailPlaceholder: string;
  submitLabel: string;
  icon: typeof User;
}> {
  return [
    {
      role: 'CITIZEN',
      label: t('auth.citizenLogin'),
      shortLabel: t('common.citizen'),
      portalName: t('nav.citizenDashboard'),
      description: t('auth.citizenDesc'),
      emailPlaceholder: 'citizen@example.com',
      submitLabel: t('auth.citizenSubmit'),
      icon: User,
    },
    {
      role: 'WORKER',
      label: t('auth.workerLogin'),
      shortLabel: t('common.worker'),
      portalName: t('nav.workerDashboard'),
      description: t('auth.workerDesc'),
      emailPlaceholder: 'worker@municipality.gov',
      submitLabel: t('auth.workerSubmit'),
      icon: HardHat,
    },
    {
      role: 'ADMINISTRATOR',
      label: t('auth.adminLogin'),
      shortLabel: t('common.administrator'),
      portalName: t('nav.adminDashboard'),
      description: t('auth.adminDesc'),
      emailPlaceholder: 'admin@municipality.gov',
      submitLabel: t('auth.adminSubmit'),
      icon: ShieldCheck,
    },
  ];
}

function getRoleOption(t: TFunction, role: UserRole) {
  const opts = getRoleOptions(t);
  return opts.find((item) => item.role === role) ?? opts[0];
}

function parseRoleParam(value: string): UserRole {
  if (value === 'WORKER') return 'WORKER';
  if (value === 'ADMINISTRATOR') return 'ADMINISTRATOR';
  return 'CITIZEN';
}

function GoogleIcon() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export function AuthPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const initialResetToken = searchParams.get('resetToken') ?? '';
  const requestedRole = searchParams.get('role') ?? '';
  const rawNext = searchParams.get('next') ?? '';

  const [mode, setMode] = useState<Mode>(initialResetToken ? 'reset' : 'signin');
  const [selectedRole, setSelectedRole] = useState<UserRole>(() => parseRoleParam(requestedRole));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [wardOrZone, setWardOrZone] = useState('');
  const [resetToken, setResetToken] = useState(initialResetToken);
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [localError, setLocalError] = useState<AuthErrorInfo | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<SystemReadinessResponse | null>(null);
  const [bootstrapStatus, setBootstrapStatus] = useState<BootstrapStatusResponse | null>(null);
  const [dbDiagnostic, setDbDiagnostic] = useState<DatabaseDiagnosticsResponse | null>(null);
  const [checkingDb, setCheckingDb] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);

  const navigate = useNavigate();
  const {
    profile,
    authErrorInfo,
    login,
    signInWithGoogle,
    setPasswordWithGoogle,
    register,
    bootstrapAdmin,
    signOut,
    signOutAll,
    clearAuthError,
  } = useAuth();

  useEffect(() => {
    fetchSystemReadiness().then(setReadiness).catch(() => null);
    fetchBootstrapStatus().then(setBootstrapStatus).catch(() => null);
  }, []);

  const handleCheckDatabase = async () => {
    setCheckingDb(true);
    try {
      const [nextReadiness, diag] = await Promise.all([
        fetchSystemReadiness().catch(() => null),
        fetchDatabaseDiagnostics(),
      ]);
      if (nextReadiness) setReadiness(nextReadiness);
      setDbDiagnostic(diag);
      fetchBootstrapStatus().then(setBootstrapStatus).catch(() => null);
    } finally {
      setCheckingDb(false);
    }
  };

  useEffect(() => {
    if (initialResetToken) {
      setResetToken(initialResetToken);
      setMode('reset');
    }
  }, [initialResetToken]);

  useEffect(() => {
    if (requestedRole === 'CITIZEN' || requestedRole === 'WORKER' || requestedRole === 'ADMINISTRATOR') {
      setSelectedRole(requestedRole);
    }
  }, [requestedRole]);

  const routeByRole = (role: string) => {
    const portalPrefix =
      role === 'WORKER' ? '/worker' : role === 'ADMINISTRATOR' ? '/admin' : '/citizen';
    // Only honor a safe internal ?next= path that matches the user's authoritative backend role
    if (
      rawNext &&
      rawNext.startsWith('/') &&
      !rawNext.startsWith('//') &&
      (rawNext === portalPrefix || rawNext.startsWith(`${portalPrefix}/`))
    ) {
      navigate(rawNext, { replace: true });
      return;
    }
    navigate(portalPrefix, { replace: true });
  };

  const switchMode = (next: Mode) => {
    if (next === 'register') {
      setSelectedRole('CITIZEN');
    }
    if (next === 'bootstrap') {
      setSelectedRole('ADMINISTRATOR');
    }
    setMode(next);
    setLocalError(null);
    setMessage(null);
    clearAuthError();
  };

  const switchRole = (role: UserRole) => {
    setSelectedRole(role);
    setMode('signin');
    setLocalError(null);
    setMessage(null);
    clearAuthError();
  };

  const handleGoogleAuth = async (flow: 'popup' | 'redirect' = 'popup') => {
    setLocalError(null);
    setMessage(null);
    clearAuthError();
    setGoogleBusy(true);
    try {
      const expectedRole: UserRole = mode === 'register' ? 'CITIZEN' : selectedRole;
      const result = await signInWithGoogle(flow, expectedRole);
      if (result.profile) {
        routeByRole(result.profile.role);
      } else if (result.redirecting) {
        setMessage(t('auth.redirectingGoogle'));
      } else if (result.errorInfo) {
        setLocalError(result.errorInfo);
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setMessage(null);
    clearAuthError();

    if (mode === 'reset') {
      if (resetToken.trim().length < 20) {
        setLocalError({
          category: 'VALIDATION',
          code: 'INVALID_RESET_TOKEN',
          message: t('auth.validation.invalidResetToken'),
        });
        return;
      }
      if (password.length < 8) {
        setLocalError({
          category: 'VALIDATION',
          code: 'WEAK_PASSWORD',
          message: t('auth.validation.weakPassword'),
        });
        return;
      }
      if (password !== confirmPassword) {
        setLocalError({
          category: 'VALIDATION',
          code: 'PASSWORD_MISMATCH',
          message: t('auth.validation.passwordMismatch'),
        });
        return;
      }
      setSubmitting(true);
      try {
        const res = await resetPasswordWithToken({
          token: resetToken.trim(),
          newPassword: password,
        });
        setMessage(res.message);
        setPassword('');
        setConfirmPassword('');
        setResetToken('');
        setMode('signin');
      } catch (err) {
        if (err instanceof ApiError) {
          setLocalError({ category: err.category, code: err.code, message: err.message });
        } else {
          setLocalError({
            category: 'SERVER',
            code: 'RESET_FAILED',
            message: err instanceof Error ? err.message : t('auth.resetFailed'),
          });
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === 'setPassword') {
      if (password.length < 8) {
        setLocalError({
          category: 'VALIDATION',
          code: 'WEAK_PASSWORD',
          message: t('auth.validation.weakPassword'),
        });
        return;
      }
      if (password !== confirmPassword) {
        setLocalError({
          category: 'VALIDATION',
          code: 'PASSWORD_MISMATCH',
          message: t('auth.validation.passwordMismatch'),
        });
        return;
      }
      setSubmitting(true);
      try {
        const result = await setPasswordWithGoogle({
          newPassword: password,
          expectedRole: selectedRole,
          expectedEmail: email.trim() || undefined,
        });
        if (result.profile) {
          setPassword('');
          setConfirmPassword('');
          setMessage(
            result.message ?? t('ui.messages.passwordCreatedSuccess')
          );
          routeByRole(result.profile.role);
        } else if (result.errorInfo) {
          setLocalError(result.errorInfo);
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setLocalError({
        category: 'VALIDATION',
        code: 'INVALID_EMAIL',
        message: t('auth.validation.invalidEmail'),
      });
      return;
    }

    if (mode === 'forgot') {
      setSubmitting(true);
      try {
        const res = await requestPasswordReset(trimmedEmail);
        setMessage(res.message);
      } catch (err) {
        if (err instanceof ApiError) {
          setLocalError({ category: err.category, code: err.code, message: err.message });
        } else {
          setLocalError({
            category: 'SERVER',
            code: 'FORGOT_PASSWORD_FAILED',
            message: err instanceof Error ? err.message : t('ui.messages.passwordResetFailed'),
          });
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === 'signin') {
      if (!password) {
        setLocalError({
          category: 'VALIDATION',
          code: 'PASSWORD_REQUIRED',
          message: t('auth.validation.passwordRequired'),
        });
        return;
      }
      setSubmitting(true);
      try {
        // Backend verifies credentials AND compares actual PostgreSQL role against selectedRole.
        const result = await login(trimmedEmail, password, selectedRole);
        if (result.profile) {
          routeByRole(result.profile.role);
        } else if (result.errorInfo) {
          setLocalError(result.errorInfo);
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Register (CITIZEN only) or first-run Admin bootstrap
    const trimmedName = fullName.trim();
    if (trimmedName.length < 2) {
      setLocalError({
        category: 'VALIDATION',
        code: 'INVALID_NAME',
        message: t('auth.validation.invalidName'),
      });
      return;
    }
    if (password.length < 8) {
      setLocalError({
        category: 'VALIDATION',
        code: 'WEAK_PASSWORD',
        message: t('auth.validation.weakPassword'),
      });
      return;
    }
    if (password !== confirmPassword) {
      setLocalError({
        category: 'VALIDATION',
        code: 'PASSWORD_MISMATCH',
        message: t('auth.validation.passwordMismatch'),
      });
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        const result = await bootstrapAdmin({
          fullName: trimmedName,
          email: trimmedEmail,
          password,
          bootstrapSecret: bootstrapSecret.trim() || undefined,
        });
        if (result.profile) {
          fetchBootstrapStatus().then(setBootstrapStatus).catch(() => null);
          routeByRole(result.profile.role);
        } else if (result.errorInfo) {
          setLocalError(result.errorInfo);
        }
      } else {
        const result = await register({
          fullName: trimmedName,
          email: trimmedEmail,
          password,
          phone: phone.trim() || undefined,
          wardOrZone: wardOrZone.trim() || undefined,
        });
        if (result.profile) {
          routeByRole(result.profile.role);
        } else if (result.errorInfo) {
          setLocalError(result.errorInfo);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const activeError = localError ?? (!profile ? authErrorInfo : null);
  const dbConfigured = readiness ? readiness.database.configured : null;
  const canBootstrap = Boolean(
    bootstrapStatus?.databaseConfigured && bootstrapStatus?.bootstrapAvailable
  );
  const roleOptions = getRoleOptions(t);
  const currentRoleOption = getRoleOption(t, selectedRole);
  const CurrentRoleIcon = currentRoleOption.icon;
  const showGoogleButton = mode === 'signin' || mode === 'register';
  const dbIssueCode =
    dbDiagnostic && (!dbDiagnostic.connected || dbDiagnostic.migrationsPending)
      ? dbDiagnostic.error ?? (dbDiagnostic.migrationsPending ? 'DATABASE_MIGRATION_PENDING' : 'DATABASE_UNREACHABLE')
      : dbConfigured === false
      ? readiness?.database.invalidConfigReason
        ? 'DATABASE_INVALID_CONFIG'
        : readiness?.database.localhostDisallowed
        ? 'DATABASE_LOCALHOST_DISALLOWED'
        : 'DATABASE_NOT_CONFIGURED'
      : null;

  return (
    <div className="min-h-screen bg-[#F6F8F9] dark:bg-[#0B1117] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="h-16 px-4 sm:px-6 bg-white dark:bg-[#111A22] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          <span className="hidden sm:inline">{t('common.backToHome')}</span>
          <span className="sm:hidden">{t('common.back')}</span>
        </Link>
        <div className="flex items-center gap-3 shrink-0">
          <LanguageSelector variant="compact" className="sm:hidden" />
          <LanguageSelector variant="default" className="hidden sm:block" />
          <span className="font-display text-lg font-bold tracking-tight hidden sm:inline">
            {t('common.appName')}
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-2xl w-full bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>{t('auth.securityBadge')}</span>
          </div>
          <h1 className="mt-2 font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
            {profile
              ? t('auth.connectedTitle')
              : mode === 'signin'
              ? t('auth.signInTitle')
              : mode === 'register'
              ? t('auth.registerTitle')
              : mode === 'bootstrap'
              ? t('auth.bootstrapTitle')
              : mode === 'reset'
              ? t('auth.resetTitle')
              : mode === 'setPassword'
              ? t('auth.setPasswordTitle')
              : t('auth.forgotTitle')}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {mode === 'forgot' && !profile
              ? t('auth.forgotSubtitle')
              : mode === 'reset' && !profile
              ? t('auth.resetSubtitle')
              : mode === 'setPassword' && !profile
              ? t('auth.setPasswordSubtitle')
              : mode === 'bootstrap' && !profile
              ? t('auth.bootstrapSubtitle')
              : mode === 'register' && !profile
              ? t('auth.registerSubtitle')
              : t('auth.signInSubtitle')}
          </p>

          {!profile &&
            mode === 'signin' &&
            (requestedRole === 'CITIZEN' ||
              requestedRole === 'WORKER' ||
              requestedRole === 'ADMINISTRATOR') && (
              <div className="mt-4 px-3.5 py-2.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
                {t('auth.signInRequiredBanner', { portal: getRoleOption(t, requestedRole).portalName })}
              </div>
            )}

          {dbIssueCode && (
            <div className="mt-5 p-4 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <Database className="w-4 h-4 shrink-0" />
                  {t(`auth.errorHeadings.${dbIssueCode}`, { defaultValue: t('auth.errorHeadings.DATABASE_UNREACHABLE') })}
                </div>
                <button
                  type="button"
                  disabled={checkingDb}
                  onClick={() => void handleCheckDatabase()}
                  className="px-2.5 py-1 text-[11px] font-semibold rounded border border-amber-300 dark:border-amber-700 bg-white/80 dark:bg-slate-900/60 hover:bg-white dark:hover:bg-slate-900 transition-colors disabled:opacity-50"
                >
                  {checkingDb ? t('common.checking') : t('auth.testConnection')}
                </button>
              </div>
              {dbIssueCode === 'DATABASE_NOT_CONFIGURED' ? (
                <p className="leading-relaxed">
                  {t('ui.messages.dbSetupNotice', {
                    vars: (dbDiagnostic?.missingVars?.length
                      ? dbDiagnostic.missingVars
                      : readiness?.database.missingVars?.length
                      ? readiness.database.missingVars
                      : ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD']
                    ).join(', '),
                  })}
                </p>
              ) : (
                <p className="leading-relaxed">
                  {dbDiagnostic?.message ??
                    readiness?.database.invalidConfigReason ??
                    t('ui.messages.dbConfigureFallback')}
                </p>
              )}
              {dbDiagnostic?.missingTables && dbDiagnostic.missingTables.length > 0 && (
                <p className="font-mono text-[11px] opacity-90">
                  {t('ui.messages.dbMissingTables', {
                    count: dbDiagnostic.missingTables.length,
                    tables:
                      dbDiagnostic.missingTables.slice(0, 8).join(', ') +
                      (dbDiagnostic.missingTables.length > 8 ? '…' : ''),
                  })}
                </p>
              )}
              {dbDiagnostic?.missingColumns && dbDiagnostic.missingColumns.length > 0 && (
                <p className="font-mono text-[11px] opacity-90">
                  {t('ui.messages.dbMissingCols', {
                    cols: dbDiagnostic.missingColumns.join(', '),
                  })}
                </p>
              )}
              <p className="font-mono text-[11px] opacity-75">
                {t('ui.messages.codeLabel')} {dbIssueCode}
              </p>
            </div>
          )}

          {dbConfigured === true && !dbIssueCode && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
              <span>
                {dbDiagnostic?.connected
                  ? dbDiagnostic.message
                  : t('auth.dbEnvDetected', {
                      source:
                        readiness?.database.configSource === 'database_url'
                          ? 'DATABASE_URL'
                          : 'SQL_*',
                    })}
              </span>
              <button
                type="button"
                disabled={checkingDb}
                onClick={() => void handleCheckDatabase()}
                className="px-2.5 py-1 text-[11px] font-semibold rounded border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                {checkingDb ? t('common.checking') : t('auth.checkDb')}
              </button>
            </div>
          )}

          {activeError && (
            <div className="mt-5 p-3.5 rounded-lg bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-2 flex-1">
                <p className="text-xs font-semibold uppercase tracking-wide opacity-90">
                  {getErrorHeading(t, activeError)}
                </p>
                <p className="leading-relaxed">
                  {activeError.code === 'auth/unauthorized-domain' || activeError.code === 'auth/internal-error'
                    ? tApiError(
                        t,
                        activeError.code === 'auth/unauthorized-domain'
                          ? 'FIREBASE_UNAUTHORIZED_DOMAIN'
                          : 'FIREBASE_INTERNAL_ERROR',
                        activeError.message,
                        { hostname: getCurrentHostname() || 'preview', projectId: FIREBASE_PROJECT_ID }
                      )
                    : activeError.code === 'config/missing-firebase-api-key'
                    ? tApiError(t, 'FIREBASE_MISSING_CONFIG', activeError.message, { projectId: FIREBASE_PROJECT_ID })
                    : activeError.code === 'auth/invalid-api-key' || activeError.code === 'auth/configuration-not-found'
                    ? tApiError(t, 'FIREBASE_INVALID_CONFIG', activeError.message, { projectId: FIREBASE_PROJECT_ID })
                    : activeError.code === 'auth/operation-not-allowed'
                    ? tApiError(t, 'FIREBASE_OP_NOT_ALLOWED', activeError.message, { projectId: FIREBASE_PROJECT_ID })
                    : activeError.code === 'auth/user-disabled'
                    ? tApiError(t, 'FIREBASE_USER_DISABLED', activeError.message)
                    : activeError.code === 'auth/popup-blocked'
                    ? tApiError(t, 'FIREBASE_POPUP_BLOCKED', activeError.message)
                    : activeError.code === 'auth/popup-closed-by-user' || activeError.code === 'auth/cancelled-popup-request'
                    ? tApiError(t, 'FIREBASE_CANCELLED', activeError.message)
                    : activeError.code === 'auth/network-request-failed'
                    ? tApiError(t, 'FIREBASE_NETWORK_ERROR', activeError.message)
                    : activeError.code === 'auth/account-exists-with-different-credential'
                    ? tApiError(t, 'FIREBASE_ACCOUNT_EXISTS', activeError.message)
                    : tApiError(t, activeError.code, activeError.message)}
                </p>
                {activeError.code === 'GOOGLE_ACCOUNT_NO_PASSWORD' && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setPassword('');
                        setConfirmPassword('');
                        switchMode('setPassword');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      {t('auth.createPassword')}
                    </button>
                    <button
                      type="button"
                      disabled={googleBusy}
                      onClick={() => void handleGoogleAuth('popup')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-white dark:bg-slate-900 border border-red-300 dark:border-red-700 text-red-800 dark:text-red-200 hover:bg-red-100/70 dark:hover:bg-red-900/40 transition-colors disabled:opacity-50"
                    >
                      <GoogleIcon />
                      {t('auth.continueGoogle')}
                    </button>
                  </div>
                )}
                {activeError.code === 'ROLE_MISMATCH' && activeError.actualRole && (
                  <button
                    type="button"
                    onClick={() => switchRole(activeError.actualRole!)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-white dark:bg-slate-900 border border-red-300 dark:border-red-700 text-red-800 dark:text-red-200 hover:bg-red-100/70 dark:hover:bg-red-900/40 transition-colors"
                  >
                    {t('auth.switchToRole', { role: getRoleOption(t, activeError.actualRole).label })}
                  </button>
                )}
                {activeError.code === 'auth/unauthorized-domain' && (
                  <div className="text-xs leading-relaxed bg-white/70 dark:bg-slate-900/50 rounded p-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono break-all">
                        {getCurrentHostname() || 'your-preview-domain'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const host = getCurrentHostname();
                          if (host && navigator.clipboard) {
                            void navigator.clipboard.writeText(host).then(() => {
                              setCopiedDomain(true);
                              setTimeout(() => setCopiedDomain(false), 2000);
                            });
                          }
                        }}
                        className="px-2 py-1 text-[11px] font-semibold rounded border border-red-300 dark:border-red-700 bg-white dark:bg-slate-900 hover:bg-red-100/60 shrink-0"
                      >
                        {copiedDomain ? t('auth.copied') : t('auth.copyHostname')}
                      </button>
                    </div>
                    <p className="font-mono opacity-90">
                      {t('ui.messages.firebaseDomainPath', { projectId: FIREBASE_PROJECT_ID })}
                    </p>
                  </div>
                )}
                {activeError.code === 'auth/popup-blocked' && (
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={() => void handleGoogleAuth('redirect')}
                    className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-md bg-white dark:bg-slate-900 border border-red-300 dark:border-red-700 text-red-800 dark:text-red-200 hover:bg-red-100/60"
                  >
                    <GoogleIcon />
                    {t('auth.useRedirectSignIn')}
                  </button>
                )}
                <p className="font-mono text-[11px] opacity-75">
                  {t('ui.messages.codeLabel')} {activeError.code}
                </p>
              </div>
            </div>
          )}

          {message && (
            <div className="mt-5 p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 text-sm text-emerald-800 dark:text-emerald-200 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{message}</span>
            </div>
          )}

          {profile ? (
            <div className="mt-6 space-y-4">
              <div className="p-4 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 text-sm space-y-1">
                <p className="font-semibold text-slate-900 dark:text-slate-100">{profile.fullName}</p>
                <p className="text-slate-500 dark:text-slate-400">{profile.email}</p>
                <p className="text-xs font-mono text-[#0F6A52] dark:text-emerald-400 pt-1">
                  {t('auth.verifiedRole', { role: tRole(t, profile.role) })} ·{' '}
                  {profile.firebaseLinked && profile.hasPassword
                    ? t('auth.dualAuthLinked')
                    : profile.firebaseLinked
                    ? t('auth.googleOnly')
                    : t('auth.passwordOnly')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => routeByRole(profile.role)}
                  className="flex-1 px-4 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors"
                >
                  {t('auth.enterPortal', { portal: getRoleOption(t, profile.role).portalName })}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setLocalError(null);
                    setMessage(null);
                    await signOut();
                  }}
                  className="px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  {t('common.signOut')}
                </button>
              </div>
              <button
                type="button"
                onClick={async () => {
                  setLocalError(null);
                  setMessage(null);
                  await signOutAll();
                  setMessage(t('auth.allSessionsRevoked'));
                }}
                className="w-full text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
              >
                {t('common.signOutAll')}
              </button>
            </div>
          ) : (
            <>
              {(mode === 'signin' || mode === 'register' || mode === 'bootstrap') && (
                <div className="mt-6 flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#0B1117] rounded-lg">
                  <button
                    type="button"
                    onClick={() => switchMode('signin')}
                    className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                      mode === 'signin'
                        ? 'bg-white dark:bg-[#111A22] text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {t('auth.tabSignIn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('register')}
                    className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                      mode === 'register'
                        ? 'bg-white dark:bg-[#111A22] text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {t('auth.tabRegister')}
                  </button>
                  {canBootstrap && (
                    <button
                      type="button"
                      onClick={() => switchMode('bootstrap')}
                      className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors inline-flex items-center justify-center gap-1 ${
                        mode === 'bootstrap'
                          ? 'bg-white dark:bg-[#111A22] text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      {t('auth.tabAdminSetup')}
                    </button>
                  )}
                </div>
              )}

              {mode === 'signin' && (
                <div className="mt-5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2.5">
                    {t('auth.selectAccountType')}
                  </p>
                  <div
                    role="tablist"
                    aria-label={t('auth.selectAccountType')}
                    className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
                  >
                    {roleOptions.map((option) => {
                      const Icon = option.icon;
                      const isSelected = selectedRole === option.role;
                      return (
                        <button
                          key={option.role}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          onClick={() => switchRole(option.role)}
                          className={`text-left p-3.5 rounded-xl border transition-all flex flex-col gap-1.5 ${
                            isSelected
                              ? 'border-[#0F6A52] bg-[#0F6A52]/5 dark:bg-emerald-950/30 ring-1 ring-[#0F6A52]'
                              : 'border-slate-200 dark:border-slate-800 bg-[#F6F8F9]/60 dark:bg-[#0B1117]/60 hover:border-slate-300 dark:hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                                isSelected
                                  ? 'bg-[#0F6A52] text-white'
                                  : 'bg-white dark:bg-[#111A22] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              <Icon className="w-4 h-4" />
                            </span>
                            <span
                              className={`text-sm font-semibold leading-tight ${
                                isSelected
                                  ? 'text-[#0F6A52] dark:text-emerald-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {option.label}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400 leading-snug">
                            {option.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-4 px-3.5 py-2.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300">
                    <CurrentRoleIcon className="w-4 h-4 text-[#0F6A52] dark:text-emerald-400 shrink-0 mt-0.5" />
                    <div className="leading-relaxed flex-1">
                      {selectedRole === 'CITIZEN' && <span>{t('auth.signingInCitizen')}</span>}
                      {selectedRole === 'WORKER' && <span>{t('auth.signingInWorker')}</span>}
                      {selectedRole === 'ADMINISTRATOR' && (
                        <div className="space-y-1.5">
                          <p>{t('auth.signingInAdmin')}</p>
                          {canBootstrap ? (
                            <p>
                              {t('auth.noAdminYet')}{' '}
                              <button
                                type="button"
                                onClick={() => switchMode('bootstrap')}
                                className="font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                              >
                                {t('auth.openBootstrap')}
                              </button>
                            </p>
                          ) : bootstrapStatus?.hasAdmin ? (
                            <p className="text-slate-500 dark:text-slate-400">
                              {t('auth.bootstrapLockedNote', { project: FIREBASE_PROJECT_ID })}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {showGoogleButton && (
                <div className="mt-5 space-y-3">
                  <button
                    type="button"
                    disabled={googleBusy || submitting}
                    onClick={() => void handleGoogleAuth('popup')}
                    className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-semibold rounded-lg bg-white dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors disabled:opacity-50"
                  >
                    <GoogleIcon />
                    {googleBusy
                      ? t('auth.connectingGoogle')
                      : mode === 'signin' && selectedRole === 'WORKER'
                      ? t('auth.continueGoogleWorker')
                      : mode === 'signin' && selectedRole === 'ADMINISTRATOR'
                      ? t('auth.continueGoogleAdmin')
                      : t('auth.continueGoogle')}
                  </button>
                  {!isFirebaseClientConfigured() && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
                      {t('auth.firebaseKeyMissing', { project: FIREBASE_PROJECT_ID })}
                    </p>
                  )}
                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
                    <span className="mx-3 text-[11px] font-medium uppercase tracking-wider text-slate-400">
                      {t('auth.orWithEmail')}
                    </span>
                    <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
                  </div>
                </div>
              )}

              <form
                onSubmit={handleSubmit}
                className={showGoogleButton ? 'mt-3 space-y-4' : 'mt-5 space-y-4'}
              >
                {(mode === 'register' || mode === 'bootstrap') && (
                  <div>
                    <label className="block text-sm font-medium mb-1.5" htmlFor="auth-fullname">
                      {t('common.fullName')}
                    </label>
                    <input
                      id="auth-fullname"
                      type="text"
                      required
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder={t('auth.fullNamePlaceholder')}
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0F6A52]"
                    />
                  </div>
                )}

                {mode === 'register' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-sm font-medium mb-1.5" htmlFor="auth-phone">
                        {t('auth.phoneOptional')}
                      </label>
                      <input
                        id="auth-phone"
                        type="tel"
                        autoComplete="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+91 98765 43210"
                        className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0F6A52]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium mb-1.5" htmlFor="auth-ward">
                        {t('auth.wardOptional')}
                      </label>
                      <input
                        id="auth-ward"
                        type="text"
                        value={wardOrZone}
                        onChange={(e) => setWardOrZone(e.target.value)}
                        placeholder={t('auth.wardPlaceholder')}
                        className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0F6A52]"
                      />
                    </div>
                  </div>
                )}

                {mode === 'reset' && (
                  <div>
                    <label className="block text-sm font-medium mb-1.5" htmlFor="auth-reset-token">
                      {t('auth.resetTokenLabel')}
                    </label>
                    <input
                      id="auth-reset-token"
                      type="text"
                      required
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      placeholder={t('auth.resetTokenPlaceholder')}
                      className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0F6A52]"
                    />
                  </div>
                )}

                {mode === 'setPassword' && email.trim() && (
                  <div className="px-3.5 py-2.5 rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
                    {t('auth.accountVerifyGoogle')}{' '}
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {email.trim().toLowerCase()}
                    </span>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {t('auth.accountVerifyGoogleNote')}
                    </p>
                  </div>
                )}

                {mode !== 'reset' && mode !== 'setPassword' && (
                  <div>
                    <label className="block text-sm font-medium mb-1.5" htmlFor="auth-email">
                      {t('common.email')}
                    </label>
                    <input
                      id="auth-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={
                        mode === 'signin'
                          ? currentRoleOption.emailPlaceholder
                          : mode === 'bootstrap'
                          ? 'admin@municipality.gov'
                          : 'name@example.com'
                      }
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0F6A52]"
                    />
                  </div>
                )}

                {mode !== 'forgot' && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-sm font-medium" htmlFor="auth-password">
                        {mode === 'reset' || mode === 'setPassword' ? t('auth.newPassword') : t('common.password')}
                      </label>
                      {mode === 'signin' && (
                        <button
                          type="button"
                          onClick={() => switchMode('forgot')}
                          className="text-xs font-medium text-[#0F6A52] dark:text-emerald-400 hover:underline"
                        >
                          {t('auth.forgotPassword')}
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        id="auth-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={mode === 'signin' ? 1 : 8}
                        autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={mode === 'signin' ? t('auth.enterPassword') : t('auth.min8Chars')}
                        className="w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0F6A52]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {(mode === 'register' || mode === 'bootstrap' || mode === 'reset' || mode === 'setPassword') && (
                  <div>
                    <label className="block text-sm font-medium mb-1.5" htmlFor="auth-confirm-password">
                      {t('auth.confirmPassword')}
                    </label>
                    <input
                      id="auth-confirm-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder={t('auth.reenterPassword')}
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0F6A52]"
                    />
                  </div>
                )}

                {mode === 'bootstrap' && (
                  <div>
                    <label className="block text-sm font-medium mb-1.5" htmlFor="auth-bootstrap-secret">
                      {t('auth.setupTokenLabel')}
                    </label>
                    <input
                      id="auth-bootstrap-secret"
                      type="password"
                      required
                      value={bootstrapSecret}
                      onChange={(e) => setBootstrapSecret(e.target.value)}
                      placeholder="BOOTSTRAP_ADMIN_SECRET"
                      className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0F6A52]"
                    />
                    <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {bootstrapStatus?.bootstrapSecretSource === 'ENV'
                        ? t('auth.setupTokenEnvNote')
                        : t('auth.setupTokenConsoleNote')}
                    </p>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white transition-colors disabled:opacity-50"
                >
                  {mode === 'setPassword' && <GoogleIcon />}
                  {submitting
                    ? mode === 'setPassword'
                      ? t('auth.verifyingGoogle')
                      : t('common.verifying')
                    : mode === 'signin'
                    ? currentRoleOption.submitLabel
                    : mode === 'register'
                    ? t('auth.registerCitizenBtn')
                    : mode === 'bootstrap'
                    ? t('auth.createInitialAdminBtn')
                    : mode === 'setPassword'
                    ? t('auth.verifyGoogleSetPwdBtn')
                    : mode === 'reset'
                    ? t('auth.updatePasswordBtn')
                    : t('auth.requestResetBtn')}
                </button>

                {mode === 'signin' && selectedRole === 'CITIZEN' && (
                  <p className="text-center text-xs text-slate-500 dark:text-slate-400 pt-1">
                    {t('auth.newCitizen')}{' '}
                    <button
                      type="button"
                      onClick={() => switchMode('register')}
                      className="font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                    >
                      {t('auth.tabRegister')}
                    </button>
                  </p>
                )}

                {mode === 'register' && (
                  <p className="text-center text-xs text-slate-500 dark:text-slate-400 pt-1 inline-flex items-center justify-center gap-1.5 w-full">
                    <Info className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {t('auth.alreadyHaveAccount')}{' '}
                      <button
                        type="button"
                        onClick={() => switchMode('signin')}
                        className="font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                      >
                        {t('common.backToSignIn')}
                      </button>
                    </span>
                  </p>
                )}

                {mode === 'forgot' && (
                  <div className="flex items-center justify-between pt-1 text-xs">
                    <button
                      type="button"
                      onClick={() => switchMode('signin')}
                      className="font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                    >
                      {t('common.backToSignIn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => switchMode('reset')}
                      className="font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                    >
                      {t('auth.haveResetToken')}
                    </button>
                  </div>
                )}

                {mode === 'setPassword' && (
                  <div className="flex items-center justify-between pt-1 text-xs">
                    <button
                      type="button"
                      onClick={() => switchMode('signin')}
                      className="font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                    >
                      {t('common.backToSignIn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="font-semibold text-[#0F6A52] dark:text-emerald-400 hover:underline"
                    >
                      {t('auth.resetByEmailInstead')}
                    </button>
                  </div>
                )}

                {mode === 'reset' && (
                  <button
                    type="button"
                    onClick={() => switchMode('signin')}
                    className="w-full px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                  >
                    {t('common.backToSignIn')}
                  </button>
                )}
              </form>

              {mode === 'forgot' && (
                <p className="mt-4 text-xs text-slate-500 dark:text-slate-400 leading-relaxed border-t border-slate-200 dark:border-slate-800 pt-3">
                  {t('auth.forgotNote')}
                </p>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
