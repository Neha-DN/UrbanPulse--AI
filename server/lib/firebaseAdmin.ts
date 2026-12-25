import { initializeApp, getApps, getApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';

const DEFAULT_FIREBASE_PROJECT_ID = 'urbanpulse-ai-e9607';

export function getFirebaseProjectId(): string {
  const fromEnv =
    process.env['FIREBASE_PROJECT_ID']?.trim() ||
    process.env['VITE_FIREBASE_PROJECT_ID']?.trim() ||
    '';
  return fromEnv || DEFAULT_FIREBASE_PROJECT_ID;
}

export function isFirebaseClientEnvConfigured(): boolean {
  return Boolean(
    (process.env['VITE_FIREBASE_API_KEY']?.trim() || process.env['FIREBASE_WEB_API_KEY']?.trim()) &&
      getFirebaseProjectId()
  );
}

let cachedApp: App | null = null;

/**
 * Initializes Firebase Admin SDK using projectId only.
 * Verifying ID tokens with `verifyIdToken(token)` checks Google's public JWT certificates
 * cryptographically and requires NO service account key or IAM role.
 */
function getFirebaseAdminApp(): App {
  if (cachedApp) return cachedApp;
  const projectId = getFirebaseProjectId();
  cachedApp = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  return cachedApp;
}

export interface VerifiedFirebaseIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  signInProvider: string | null;
}

/**
 * Cryptographically verifies a Firebase ID token against `getFirebaseProjectId()`.
 * Intentionally does NOT pass `checkRevoked: true` because revocation checks require IAM.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseIdentity> {
  const trimmed = idToken.trim();
  if (!trimmed || trimmed.length < 40) {
    const err = new Error('Missing or malformed Firebase ID token.');
    (err as Error & { code?: string }).code = 'auth/invalid-id-token';
    throw err;
  }

  const app = getFirebaseAdminApp();
  const decoded: DecodedIdToken = await getAuth(app).verifyIdToken(trimmed);

  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  if (!decoded.uid || !email) {
    const err = new Error('Firebase token is missing required uid or email claim.');
    (err as Error & { code?: string }).code = 'auth/missing-email';
    throw err;
  }

  const expectedProject = getFirebaseProjectId();
  if (decoded.aud && decoded.aud !== expectedProject) {
    const err = new Error(`Token audience does not match configured Firebase project (${expectedProject}).`);
    (err as Error & { code?: string }).code = 'auth/project-mismatch';
    throw err;
  }

  return {
    uid: decoded.uid,
    email,
    emailVerified: Boolean(decoded.email_verified),
    name: typeof decoded.name === 'string' && decoded.name.trim() ? decoded.name.trim() : null,
    picture: typeof decoded.picture === 'string' ? decoded.picture : null,
    signInProvider:
      typeof decoded.firebase?.sign_in_provider === 'string'
        ? decoded.firebase.sign_in_provider
        : null,
  };
}
