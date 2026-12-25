import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  consumeGoogleRedirectResult,
  isPopupBlockedError,
  mapFirebaseClientError,
  signInWithGooglePopup,
  signOutFirebaseClient,
  startGoogleRedirectSignIn,
} from '../lib/firebase.ts';
import {
  ApiError,
  bootstrapFirstAdmin,
  exchangeFirebaseIdToken,
  fetchCurrentUserProfile,
  loginWithPassword,
  logoutAllSessions,
  logoutSession,
  registerCitizenAccount,
  setPasswordForAuthenticatedGoogleAccount,
  setPasswordWithGoogleVerification,
  type ApiErrorCategory,
} from '../services/api.ts';
import type { AuthUserProfile, UserRole } from '../types/domain.ts';
import i18n, { normalizeLanguage } from '../i18n/config.ts';

export interface AuthErrorInfo {
  category: ApiErrorCategory;
  code: string;
  message: string;
  actualRole?: UserRole;
  expectedRole?: UserRole;
}

export interface AuthActionResult {
  profile: AuthUserProfile | null;
  errorInfo: AuthErrorInfo | null;
  redirecting?: boolean;
  message?: string;
}

interface AuthContextValue {
  profile: AuthUserProfile | null;
  loading: boolean;
  authError: string | null;
  authErrorInfo: AuthErrorInfo | null;
  login: (email: string, password: string, expectedRole?: UserRole) => Promise<AuthActionResult>;
  signInWithGoogle: (mode?: 'popup' | 'redirect', expectedRole?: UserRole) => Promise<AuthActionResult>;
  setPasswordWithGoogle: (payload: {
    newPassword: string;
    expectedRole?: UserRole;
    expectedEmail?: string;
  }) => Promise<AuthActionResult>;
  setPasswordForCurrentGoogleAccount: (newPassword: string) => Promise<AuthActionResult>;
  register: (payload: {
    fullName: string;
    email: string;
    password: string;
    phone?: string;
    wardOrZone?: string;
    preferredCity?: string;
  }) => Promise<AuthActionResult>;
  bootstrapAdmin: (payload: {
    fullName: string;
    email: string;
    password: string;
    bootstrapSecret?: string;
  }) => Promise<AuthActionResult>;
  refreshProfile: () => Promise<AuthActionResult>;
  updateProfileLocal: (patch: Partial<AuthUserProfile>) => void;
  signOut: () => Promise<void>;
  signOutAll: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function toErrorInfo(err: unknown, fallbackCode: string): AuthErrorInfo {
  if (err instanceof ApiError) {
    return {
      category: err.category,
      code: err.code,
      message: err.message,
      actualRole: err.actualRole,
      expectedRole: err.expectedRole,
    };
  }
  return {
    category: 'SERVER',
    code: fallbackCode,
    message: err instanceof Error ? err.message : i18n.t('ui.messages.unexpectedAuthError'),
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<AuthUserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [authErrorInfo, setAuthErrorInfo] = useState<AuthErrorInfo | null>(null);
  const requestSeqRef = useRef(0);
  const redirectCheckedRef = useRef(false);

  const applyAuthenticatedProfile = (user: AuthUserProfile) => {
    setProfile(user);
    setAuthErrorInfo(null);
    if (user.preferredLanguage) {
      const normalized = normalizeLanguage(user.preferredLanguage);
      const current = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language);
      if (normalized !== current) {
        void i18n.changeLanguage(normalized);
      }
    }
  };

  const loadCurrentSession = async (): Promise<AuthActionResult> => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await fetchCurrentUserProfile();
      if (seq === requestSeqRef.current) {
        applyAuthenticatedProfile(res.user);
      }
      return { profile: res.user, errorInfo: null };
    } catch (err) {
      // No active session cookie or DB not configured yet should stay quiet on initial boot.
      if (
        err instanceof ApiError &&
        (err.status === 401 ||
          err.code === 'UNAUTHORIZED' ||
          err.code === 'DATABASE_NOT_CONFIGURED' ||
          err.code === 'INVALID_TOKEN' ||
          err.code === 'TOKEN_EXPIRED' ||
          err.code === 'SESSION_REVOKED')
      ) {
        if (seq === requestSeqRef.current) {
          setProfile(null);
          setAuthErrorInfo(null);
        }
        return { profile: null, errorInfo: null };
      }

      const info = toErrorInfo(err, 'SESSION_CHECK_FAILED');
      if (seq === requestSeqRef.current) {
        setProfile(null);
        setAuthErrorInfo(info);
      }
      return { profile: null, errorInfo: info };
    }
  };

  useEffect(() => {
    if (redirectCheckedRef.current) return;
    redirectCheckedRef.current = true;

    const init = async () => {
      // First check if the browser is returning from a Google signInWithRedirect flow.
      try {
        const redirectResult = await consumeGoogleRedirectResult();
        if (redirectResult?.idToken) {
          let pendingRole: UserRole | undefined;
          try {
            const rawRole = window.sessionStorage.getItem('urbanpulse_pending_google_role');
            window.sessionStorage.removeItem('urbanpulse_pending_google_role');
            if (rawRole === 'CITIZEN' || rawRole === 'WORKER' || rawRole === 'ADMINISTRATOR') {
              pendingRole = rawRole;
            }
          } catch {
            pendingRole = undefined;
          }
          const seq = ++requestSeqRef.current;
          try {
            const exchanged = await exchangeFirebaseIdToken(redirectResult.idToken, pendingRole);
            if (seq === requestSeqRef.current) {
              applyAuthenticatedProfile(exchanged.user);
            }
            return;
          } catch (apiErr) {
            await signOutFirebaseClient();
            const info = toErrorInfo(apiErr, 'GOOGLE_BACKEND_SYNC_FAILED');
            if (seq === requestSeqRef.current) {
              setProfile(null);
              setAuthErrorInfo(info);
            }
            return;
          }
        }
      } catch (fbErr) {
        try {
          window.sessionStorage.removeItem('urbanpulse_pending_google_role');
        } catch {
          // ignore storage errors
        }
        const mapped = mapFirebaseClientError(fbErr);
        setAuthErrorInfo(mapped);
        await loadCurrentSession();
        return;
      }

      await loadCurrentSession();
    };

    init().finally(() => {
      setLoading(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = async (
    email: string,
    password: string,
    expectedRole?: UserRole
  ): Promise<AuthActionResult> => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await loginWithPassword({ email, password, expectedRole });
      if (seq === requestSeqRef.current) {
        applyAuthenticatedProfile(res.user);
      }
      return { profile: res.user, errorInfo: null };
    } catch (err) {
      const info = toErrorInfo(err, 'LOGIN_FAILED');
      if (seq === requestSeqRef.current) {
        setProfile(null);
        setAuthErrorInfo(info);
      }
      return { profile: null, errorInfo: info };
    }
  };

  const signInWithGoogle = async (
    mode: 'popup' | 'redirect' = 'popup',
    expectedRole?: UserRole
  ): Promise<AuthActionResult> => {
    const seq = ++requestSeqRef.current;

    // Step 1: Firebase Google Authentication (completely separated from backend/DB lookup)
    let idToken: string;
    const savePendingRedirectRole = () => {
      try {
        if (expectedRole) {
          window.sessionStorage.setItem('urbanpulse_pending_google_role', expectedRole);
        } else {
          window.sessionStorage.removeItem('urbanpulse_pending_google_role');
        }
      } catch {
        // ignore storage errors
      }
    };

    try {
      if (mode === 'redirect') {
        savePendingRedirectRole();
        await startGoogleRedirectSignIn();
        return { profile: null, errorInfo: null, redirecting: true };
      }
      const fbResult = await signInWithGooglePopup();
      idToken = fbResult.idToken;
    } catch (fbErr) {
      if (mode === 'popup' && isPopupBlockedError(fbErr)) {
        try {
          savePendingRedirectRole();
          await startGoogleRedirectSignIn();
          return { profile: null, errorInfo: null, redirecting: true };
        } catch (redirectErr) {
          const mappedRedirect = mapFirebaseClientError(redirectErr);
          if (seq === requestSeqRef.current) {
            setAuthErrorInfo(mappedRedirect);
          }
          return { profile: null, errorInfo: mappedRedirect };
        }
      }
      const mapped = mapFirebaseClientError(fbErr);
      if (seq === requestSeqRef.current) {
        setAuthErrorInfo(mapped);
      }
      return { profile: null, errorInfo: mapped };
    }

    // Step 2: Verify Firebase ID token on Express backend & fetch/link PostgreSQL profile/role
    try {
      const res = await exchangeFirebaseIdToken(idToken, expectedRole);
      if (seq === requestSeqRef.current) {
        applyAuthenticatedProfile(res.user);
      }
      return { profile: res.user, errorInfo: null };
    } catch (apiErr) {
      await signOutFirebaseClient();
      const info = toErrorInfo(apiErr, 'GOOGLE_BACKEND_SYNC_FAILED');
      if (seq === requestSeqRef.current) {
        setProfile(null);
        setAuthErrorInfo(info);
      }
      return { profile: null, errorInfo: info };
    }
  };

  const setPasswordWithGoogle = async (payload: {
    newPassword: string;
    expectedRole?: UserRole;
    expectedEmail?: string;
  }): Promise<AuthActionResult> => {
    const seq = ++requestSeqRef.current;

    let idToken: string;
    try {
      const fbResult = await signInWithGooglePopup();
      idToken = fbResult.idToken;
    } catch (fbErr) {
      if (isPopupBlockedError(fbErr)) {
        const info: AuthErrorInfo = {
          category: 'AUTHORIZATION',
          code: 'auth/popup-blocked',
          message: i18n.t('ui.messages.popupBlockedRetry'),
        };
        if (seq === requestSeqRef.current) setAuthErrorInfo(info);
        return { profile: null, errorInfo: info };
      }
      const mapped = mapFirebaseClientError(fbErr);
      if (seq === requestSeqRef.current) setAuthErrorInfo(mapped);
      return { profile: null, errorInfo: mapped };
    }

    try {
      const res = await setPasswordWithGoogleVerification({
        idToken,
        newPassword: payload.newPassword,
        expectedRole: payload.expectedRole,
        expectedEmail: payload.expectedEmail,
      });
      if (seq === requestSeqRef.current) {
        applyAuthenticatedProfile(res.user);
      }
      return { profile: res.user, errorInfo: null, message: res.message };
    } catch (apiErr) {
      const info = toErrorInfo(apiErr, 'SET_PASSWORD_FAILED');
      if (seq === requestSeqRef.current) {
        setAuthErrorInfo(info);
      }
      return { profile: null, errorInfo: info };
    }
  };

  const setPasswordForCurrentGoogleAccount = async (
    newPassword: string
  ): Promise<AuthActionResult> => {
    const seq = ++requestSeqRef.current;

    let idToken: string;
    try {
      const fbResult = await signInWithGooglePopup();
      idToken = fbResult.idToken;
    } catch (fbErr) {
      if (isPopupBlockedError(fbErr)) {
        return {
          profile: null,
          errorInfo: {
            category: 'AUTHORIZATION',
            code: 'auth/popup-blocked',
            message: i18n.t('ui.messages.popupBlockedShort'),
          },
        };
      }
      return { profile: null, errorInfo: mapFirebaseClientError(fbErr) };
    }

    try {
      const res = await setPasswordForAuthenticatedGoogleAccount({
        idToken,
        newPassword,
      });
      if (seq === requestSeqRef.current) {
        applyAuthenticatedProfile(res.user);
      }
      return { profile: res.user, errorInfo: null, message: res.message };
    } catch (apiErr) {
      const info = toErrorInfo(apiErr, 'SET_PASSWORD_FAILED');
      return { profile: null, errorInfo: info };
    }
  };

  const register = async (payload: {
    fullName: string;
    email: string;
    password: string;
    phone?: string;
    wardOrZone?: string;
    preferredCity?: string;
  }): Promise<AuthActionResult> => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await registerCitizenAccount(payload);
      if (seq === requestSeqRef.current) {
        applyAuthenticatedProfile(res.user);
      }
      return { profile: res.user, errorInfo: null };
    } catch (err) {
      const info = toErrorInfo(err, 'REGISTRATION_FAILED');
      if (seq === requestSeqRef.current) {
        setProfile(null);
        setAuthErrorInfo(info);
      }
      return { profile: null, errorInfo: info };
    }
  };

  const bootstrapAdmin = async (payload: {
    fullName: string;
    email: string;
    password: string;
    bootstrapSecret?: string;
  }): Promise<AuthActionResult> => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await bootstrapFirstAdmin(payload);
      if (seq === requestSeqRef.current) {
        applyAuthenticatedProfile(res.user);
      }
      return { profile: res.user, errorInfo: null };
    } catch (err) {
      const info = toErrorInfo(err, 'BOOTSTRAP_FAILED');
      if (seq === requestSeqRef.current) {
        setProfile(null);
        setAuthErrorInfo(info);
      }
      return { profile: null, errorInfo: info };
    }
  };

  const refreshProfile = async (): Promise<AuthActionResult> => {
    setLoading(true);
    try {
      return await loadCurrentSession();
    } finally {
      setLoading(false);
    }
  };

  const signOut = async () => {
    requestSeqRef.current += 1;
    await Promise.allSettled([logoutSession(), signOutFirebaseClient()]);
    setProfile(null);
    setAuthErrorInfo(null);
  };

  const signOutAll = async () => {
    requestSeqRef.current += 1;
    try {
      await Promise.allSettled([logoutAllSessions(), signOutFirebaseClient()]);
    } finally {
      setProfile(null);
      setAuthErrorInfo(null);
    }
  };

  const updateProfileLocal = (patch: Partial<AuthUserProfile>) => {
    setProfile((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const clearAuthError = () => setAuthErrorInfo(null);

  return (
    <AuthContext.Provider
      value={{
        profile,
        loading,
        authError: authErrorInfo?.message ?? null,
        authErrorInfo,
        login,
        signInWithGoogle,
        setPasswordWithGoogle,
        setPasswordForCurrentGoogleAccount,
        register,
        bootstrapAdmin,
        refreshProfile,
        updateProfileLocal,
        signOut,
        signOutAll,
        clearAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

