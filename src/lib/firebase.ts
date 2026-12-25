import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
} from 'firebase/auth';
import i18n from '../i18n/config.ts';

export const FIREBASE_PROJECT_ID =
  (import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined)?.trim() || 'urbanpulse-ai-e9607';

const apiKey = (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined)?.trim() || '';
const authDomain =
  (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined)?.trim() ||
  `${FIREBASE_PROJECT_ID}.firebaseapp.com`;
const storageBucket =
  (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined)?.trim() ||
  `${FIREBASE_PROJECT_ID}.firebasestorage.app`;
const messagingSenderId =
  (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined)?.trim() || '';
const appId = (import.meta.env.VITE_FIREBASE_APP_ID as string | undefined)?.trim() || '';

export function isFirebaseClientConfigured(): boolean {
  return Boolean(apiKey && FIREBASE_PROJECT_ID && authDomain);
}

export function getCurrentHostname(): string {
  if (typeof window === 'undefined') return '';
  return window.location.hostname;
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

function getFirebaseAuthInstance(): Auth {
  if (!isFirebaseClientConfigured()) {
    const err = new Error(
      i18n.t('apiErrors.FIREBASE_MISSING_CONFIG', { projectId: FIREBASE_PROJECT_ID })
    );
    (err as Error & { code?: string }).code = 'config/missing-firebase-api-key';
    throw err;
  }
  if (!cachedApp) {
    cachedApp =
      getApps().length > 0
        ? getApp()
        : initializeApp({
            apiKey,
            authDomain,
            projectId: FIREBASE_PROJECT_ID,
            storageBucket,
            ...(messagingSenderId ? { messagingSenderId } : {}),
            ...(appId ? { appId } : {}),
          });
  }
  if (!cachedAuth) {
    cachedAuth = getAuth(cachedApp);
  }
  return cachedAuth;
}

function buildGoogleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

export interface FirebaseSignInOutput {
  idToken: string;
  email: string | null;
  displayName: string | null;
  uid: string;
}

/**
 * Signs in with Google via popup (recommended inside Google AI Studio preview iframes).
 */
export async function signInWithGooglePopup(): Promise<FirebaseSignInOutput> {
  const auth = getFirebaseAuthInstance();
  const provider = buildGoogleProvider();
  const result = await signInWithPopup(auth, provider);
  const idToken = await result.user.getIdToken(true);
  return {
    idToken,
    email: result.user.email,
    displayName: result.user.displayName,
    uid: result.user.uid,
  };
}

/**
 * Redirect fallback for browsers that block popups.
 * Note: authorized domain + redirect URI must be allowed in Firebase Console.
 */
export async function startGoogleRedirectSignIn(): Promise<void> {
  const auth = getFirebaseAuthInstance();
  const provider = buildGoogleProvider();
  await signInWithRedirect(auth, provider);
}

/**
 * Consumes a pending redirect result on app boot (returns null if none or unconfigured).
 */
export async function consumeGoogleRedirectResult(): Promise<FirebaseSignInOutput | null> {
  if (!isFirebaseClientConfigured()) return null;
  const auth = getFirebaseAuthInstance();
  const result = await getRedirectResult(auth);
  if (!result?.user) return null;
  const idToken = await result.user.getIdToken(true);
  return {
    idToken,
    email: result.user.email,
    displayName: result.user.displayName,
    uid: result.user.uid,
  };
}

export async function signOutFirebaseClient(): Promise<void> {
  if (!isFirebaseClientConfigured() || !cachedAuth) return;
  try {
    await signOut(cachedAuth);
  } catch {
    // Non-fatal; backend session revocation is authoritative.
  }
}

export interface MappedFirebaseError {
  category: 'CONFIG' | 'AUTHORIZATION' | 'CREDENTIALS' | 'NETWORK' | 'AUTH_TOKEN';
  code: string;
  message: string;
}

export function isPopupBlockedError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    String((err as { code?: unknown }).code ?? '') === 'auth/popup-blocked'
  );
}

export function mapFirebaseClientError(err: unknown): MappedFirebaseError {
  const rawCode =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const hostname = getCurrentHostname();

  const safeHost = hostname || 'preview';
  switch (rawCode) {
    case 'config/missing-firebase-api-key':
      return {
        category: 'CONFIG',
        code: rawCode,
        message: i18n.t('apiErrors.FIREBASE_MISSING_CONFIG', { projectId: FIREBASE_PROJECT_ID }),
      };
    case 'auth/invalid-api-key':
    case 'auth/configuration-not-found':
      return {
        category: 'CONFIG',
        code: rawCode || 'FIREBASE_NOT_CONFIGURED',
        message: i18n.t('apiErrors.FIREBASE_INVALID_CONFIG', { projectId: FIREBASE_PROJECT_ID }),
      };
    case 'auth/unauthorized-domain':
      return {
        category: 'AUTHORIZATION',
        code: 'auth/unauthorized-domain',
        message: i18n.t('apiErrors.FIREBASE_UNAUTHORIZED_DOMAIN', {
          hostname: safeHost,
          projectId: FIREBASE_PROJECT_ID,
        }),
      };
    case 'auth/user-disabled':
      return {
        category: 'AUTHORIZATION',
        code: 'auth/user-disabled',
        message: i18n.t('apiErrors.FIREBASE_USER_DISABLED'),
      };
    case 'auth/internal-error':
      return {
        category: 'CONFIG',
        code: 'auth/internal-error',
        message: i18n.t('apiErrors.FIREBASE_INTERNAL_ERROR', {
          hostname: safeHost,
          projectId: FIREBASE_PROJECT_ID,
        }),
      };
    case 'auth/operation-not-allowed':
      return {
        category: 'CONFIG',
        code: 'auth/operation-not-allowed',
        message: i18n.t('apiErrors.FIREBASE_OP_NOT_ALLOWED', { projectId: FIREBASE_PROJECT_ID }),
      };
    case 'auth/popup-blocked':
      return {
        category: 'AUTHORIZATION',
        code: 'auth/popup-blocked',
        message: i18n.t('apiErrors.FIREBASE_POPUP_BLOCKED'),
      };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return {
        category: 'CREDENTIALS',
        code: rawCode,
        message: i18n.t('apiErrors.FIREBASE_CANCELLED'),
      };
    case 'auth/network-request-failed':
      return {
        category: 'NETWORK',
        code: rawCode,
        message: i18n.t('apiErrors.FIREBASE_NETWORK_ERROR'),
      };
    case 'auth/account-exists-with-different-credential':
      return {
        category: 'AUTHORIZATION',
        code: rawCode,
        message: i18n.t('apiErrors.FIREBASE_ACCOUNT_EXISTS'),
      };
    default:
      return {
        category: 'AUTH_TOKEN',
        code: rawCode || 'FIREBASE_AUTH_ERROR',
        message: i18n.t('apiErrors.FIREBASE_AUTH_ERROR'),
      };
  }
}
