import type { UserRole } from '../../src/types/domain.ts';
import type { VerifiedFirebaseIdentity } from '../lib/firebaseAdmin.ts';

export const ROLE_LOGIN_LABELS: Record<UserRole, { noun: string; tab: string }> = {
  CITIZEN: { noun: 'a Citizen', tab: 'Citizen Login' },
  WORKER: { noun: 'a Worker', tab: 'Worker Login' },
  ADMINISTRATOR: { noun: 'an Administrator', tab: 'Administrator Login' },
};

export function formatRoleMismatchMessage(actualRole: UserRole, expectedRole: UserRole): string {
  const actual = ROLE_LOGIN_LABELS[actualRole];
  if (expectedRole === 'WORKER') {
    return `This account is registered as ${actual.noun} and is not an authorized Worker. Please select ${actual.tab}.`;
  }
  if (expectedRole === 'ADMINISTRATOR') {
    return `This account is registered as ${actual.noun} and does not have Administrator access. Please select ${actual.tab}.`;
  }
  return `This account is registered as ${actual.noun}. Please select ${actual.tab}.`;
}

export interface AuthAccountRecord {
  id: number;
  firebaseUid: string | null;
  email: string;
  passwordHash: string;
  tokenVersion: number;
  role: UserRole;
  isActive: boolean;
  emailVerified: boolean;
}

export interface IssuedSession {
  token: string;
  jti: string;
  expiresAt: Date;
}

export interface GooglePasswordStore {
  findByFirebaseUid(uid: string): Promise<AuthAccountRecord | null>;
  findByEmail(email: string): Promise<AuthAccountRecord | null>;
  findById(id: number): Promise<AuthAccountRecord | null>;
  /**
   * Atomically sets the password hash (and links firebaseUid if null) ONLY when
   * password_hash is still empty and no conflicting firebase_uid is attached.
   * Returns true if the row was updated, false on race/conflict.
   */
  setInitialPasswordAtomic(input: {
    userId: number;
    firebaseUid: string;
    passwordHash: string;
    nextTokenVersion: number;
    emailVerified: boolean;
  }): Promise<boolean>;
  revokeAllUserSessions(userId: number): Promise<void>;
  invalidateUnusedResetTokens(userId: number): Promise<void>;
  createSession(input: {
    jti: string;
    userId: number;
    expiresAt: Date;
    userAgent: string | null;
    ipAddress: string | null;
  }): Promise<void>;
  writeAuditLog(input: {
    actorUserId: number;
    actorRole: UserRole;
    action: string;
    entityType: string;
    entityId: string;
    ipAddress: string | null;
  }): Promise<void>;
}

export interface GooglePasswordDeps {
  verifyFirebaseIdToken: (idToken: string) => Promise<VerifiedFirebaseIdentity>;
  hashPassword: (plain: string) => Promise<string>;
  signAccessToken: (input: {
    userId: number;
    role: UserRole;
    tokenVersion: number;
  }) => IssuedSession;
  runInTransaction: <T>(fn: (store: GooglePasswordStore) => Promise<T>) => Promise<T>;
  getFirebaseProjectId: () => string;
}

export type ServiceError = {
  status: number;
  error: string;
  message: string;
  actualRole?: UserRole;
  expectedRole?: UserRole;
};

export type SetGooglePasswordResult =
  | {
      ok: true;
      userId: number;
      email: string;
      role: UserRole;
      token: string;
      expiresAt: Date;
      linkedGoogleAccount: boolean;
    }
  | ({ ok: false } & ServiceError);

function mapFirebaseVerifyError(err: unknown, projectId: string): ServiceError {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';

  if (code === 'auth/id-token-expired') {
    return {
      status: 401,
      error: 'FIREBASE_TOKEN_EXPIRED',
      message: 'Your Google verification token expired. Please verify with Google again.',
    };
  }
  if (code === 'auth/project-mismatch') {
    return {
      status: 401,
      error: 'FIREBASE_PROJECT_MISMATCH',
      message:
        err instanceof Error
          ? err.message
          : `Google verification token does not belong to Firebase project ${projectId}.`,
    };
  }
  if (code === 'auth/missing-email') {
    return {
      status: 400,
      error: 'FIREBASE_MISSING_EMAIL',
      message: 'Your Google account did not provide an email address claim.',
    };
  }
  return {
    status: 401,
    error: 'INVALID_FIREBASE_TOKEN',
    message: `Unable to verify your Google Sign-In token with Firebase project "${projectId}". Please try again.`,
  };
}

/**
 * Allows an existing Google Sign-In account (with no password yet) to set a local password
 * strictly AFTER cryptographic Firebase ID token verification.
 *
 * Security guarantees:
 * - Never allows password setup using only an email address.
 * - Rejects unverified Google email claims.
 * - Never creates new accounts (prevents duplicate accounts and public worker/admin signup).
 * - Never overwrites an existing password (use change-password or reset-password instead).
 * - Preserves existing user id, role, permissions, complaints, and relationships.
 * - Blocks account takeover if the email is linked to a different Firebase UID.
 * - Uses atomic conditional update, increments tokenVersion, and revokes prior sessions.
 */
export async function setPasswordForGoogleAccount(
  deps: GooglePasswordDeps,
  input: {
    idToken: string;
    newPassword: string;
    expectedRole?: UserRole;
    expectedEmail?: string;
    userAgent: string | null;
    ipAddress: string | null;
  }
): Promise<SetGooglePasswordResult> {
  const trimmedToken = input.idToken.trim();
  if (!trimmedToken) {
    return {
      ok: false,
      status: 401,
      error: 'MISSING_FIREBASE_TOKEN',
      message: 'Google identity verification is required before creating a password.',
    };
  }

  let identity: VerifiedFirebaseIdentity;
  try {
    identity = await deps.verifyFirebaseIdToken(trimmedToken);
  } catch (err) {
    return { ok: false, ...mapFirebaseVerifyError(err, deps.getFirebaseProjectId()) };
  }

  const normalizedIdentityEmail = identity.email.trim().toLowerCase();
  if (!identity.emailVerified) {
    return {
      ok: false,
      status: 403,
      error: 'UNVERIFIED_GOOGLE_EMAIL',
      message: 'Your Google email address must be verified before setting a password.',
    };
  }

  if (input.expectedEmail) {
    const normalizedExpected = input.expectedEmail.trim().toLowerCase();
    if (normalizedExpected && normalizedIdentityEmail !== normalizedExpected) {
      return {
        ok: false,
        status: 409,
        error: 'GOOGLE_EMAIL_MISMATCH',
        message:
          'The Google account you verified does not match the email address you entered. Please verify using the matching Google account.',
      };
    }
  }

  const passwordHash = await deps.hashPassword(input.newPassword);

  return deps.runInTransaction<SetGooglePasswordResult>(async (store) => {
    let target = await store.findByFirebaseUid(identity.uid);
    let linkedGoogleAccount = false;

    if (!target) {
      const byEmail = await store.findByEmail(normalizedIdentityEmail);
      if (!byEmail) {
        return {
          ok: false,
          status: 404,
          error: 'ACCOUNT_NOT_FOUND',
          message:
            'No existing UrbanPulse AI account matches this Google account. Use "Continue with Google" on Citizen Login or register a new Citizen account.',
        };
      }
      if (byEmail.firebaseUid && byEmail.firebaseUid !== identity.uid) {
        return {
          ok: false,
          status: 409,
          error: 'ACCOUNT_LINK_CONFLICT',
          message: 'This email address is already linked to a different Google account.',
        };
      }
      target = byEmail;
      linkedGoogleAccount = !byEmail.firebaseUid;
    }

    if (!target.isActive) {
      return {
        ok: false,
        status: 403,
        error: 'ACCOUNT_DISABLED',
        message: 'This account has been deactivated by an administrator.',
      };
    }

    if (input.expectedRole && target.role !== input.expectedRole) {
      return {
        ok: false,
        status: 403,
        error: 'ROLE_MISMATCH',
        actualRole: target.role,
        expectedRole: input.expectedRole,
        message: formatRoleMismatchMessage(target.role, input.expectedRole),
      };
    }

    if (target.passwordHash) {
      return {
        ok: false,
        status: 409,
        error: 'PASSWORD_ALREADY_SET',
        message:
          'This account already has a password. Please sign in with your email and password, use "Forgot password?", or update it in your Profile settings.',
      };
    }

    const nextTokenVersion = target.tokenVersion + 1;
    const updated = await store.setInitialPasswordAtomic({
      userId: target.id,
      firebaseUid: identity.uid,
      passwordHash,
      nextTokenVersion,
      emailVerified: target.emailVerified || identity.emailVerified,
    });

    if (!updated) {
      return {
        ok: false,
        status: 409,
        error: 'PASSWORD_ALREADY_SET',
        message:
          'Password setup could not be applied because this account was updated concurrently. Please try signing in.',
      };
    }

    await store.revokeAllUserSessions(target.id);
    await store.invalidateUnusedResetTokens(target.id);

    const session = deps.signAccessToken({
      userId: target.id,
      role: target.role,
      tokenVersion: nextTokenVersion,
    });

    await store.createSession({
      jti: session.jti,
      userId: target.id,
      expiresAt: session.expiresAt,
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
    });

    await store.writeAuditLog({
      actorUserId: target.id,
      actorRole: target.role,
      action: linkedGoogleAccount ? 'GOOGLE_LINKED_AND_PASSWORD_CREATED' : 'GOOGLE_PASSWORD_CREATED',
      entityType: 'USER',
      entityId: String(target.id),
      ipAddress: input.ipAddress,
    });

    return {
      ok: true,
      userId: target.id,
      email: target.email,
      role: target.role,
      token: session.token,
      expiresAt: session.expiresAt,
      linkedGoogleAccount,
    };
  });
}

/**
 * Allows an already-authenticated Google-only user (from their Profile settings page)
 * to create a password for their OWN existing account AFTER fresh Google re-verification.
 */
export async function setPasswordForAuthenticatedGoogleUser(
  deps: GooglePasswordDeps,
  input: {
    authenticatedUserId: number;
    idToken: string;
    newPassword: string;
    userAgent: string | null;
    ipAddress: string | null;
  }
): Promise<SetGooglePasswordResult> {
  const trimmedToken = input.idToken.trim();
  if (!trimmedToken) {
    return {
      ok: false,
      status: 401,
      error: 'MISSING_FIREBASE_TOKEN',
      message: 'Please re-verify with Google before creating a password.',
    };
  }

  let identity: VerifiedFirebaseIdentity;
  try {
    identity = await deps.verifyFirebaseIdToken(trimmedToken);
  } catch (err) {
    return { ok: false, ...mapFirebaseVerifyError(err, deps.getFirebaseProjectId()) };
  }

  if (!identity.emailVerified) {
    return {
      ok: false,
      status: 403,
      error: 'UNVERIFIED_GOOGLE_EMAIL',
      message: 'Your Google email address must be verified before creating a password.',
    };
  }

  const normalizedIdentityEmail = identity.email.trim().toLowerCase();
  const passwordHash = await deps.hashPassword(input.newPassword);

  return deps.runInTransaction<SetGooglePasswordResult>(async (store) => {
    const target = await store.findById(input.authenticatedUserId);
    if (!target) {
      return {
        ok: false,
        status: 404,
        error: 'ACCOUNT_NOT_FOUND',
        message: 'Account not found.',
      };
    }

    if (!target.isActive) {
      return {
        ok: false,
        status: 403,
        error: 'ACCOUNT_DISABLED',
        message: 'This account has been deactivated by an administrator.',
      };
    }

    if (target.passwordHash) {
      return {
        ok: false,
        status: 409,
        error: 'PASSWORD_ALREADY_SET',
        message:
          'This account already has a password. Use the Change Password form with your current password instead.',
      };
    }

    // Strict ownership verification: the verified Google identity MUST match this exact signed-in user.
    if (target.firebaseUid) {
      if (target.firebaseUid !== identity.uid) {
        return {
          ok: false,
          status: 403,
          error: 'GOOGLE_ACCOUNT_MISMATCH',
          message: 'Please verify using the exact Google account linked to your UrbanPulse AI profile.',
        };
      }
    } else if (target.email.trim().toLowerCase() !== normalizedIdentityEmail) {
      return {
        ok: false,
        status: 403,
        error: 'GOOGLE_EMAIL_MISMATCH',
        message: 'The verified Google email does not match your account email address.',
      };
    }

    const linkedGoogleAccount = !target.firebaseUid;
    if (linkedGoogleAccount) {
      const existingByUid = await store.findByFirebaseUid(identity.uid);
      if (existingByUid && existingByUid.id !== target.id) {
        return {
          ok: false,
          status: 409,
          error: 'ACCOUNT_LINK_CONFLICT',
          message: 'This Google account is already linked to a different UrbanPulse AI user.',
        };
      }
    }

    const nextTokenVersion = target.tokenVersion + 1;
    const updated = await store.setInitialPasswordAtomic({
      userId: target.id,
      firebaseUid: identity.uid,
      passwordHash,
      nextTokenVersion,
      emailVerified: target.emailVerified || identity.emailVerified,
    });

    if (!updated) {
      return {
        ok: false,
        status: 409,
        error: 'PASSWORD_ALREADY_SET',
        message: 'Password setup could not be applied because this account already has a password.',
      };
    }

    await store.revokeAllUserSessions(target.id);
    await store.invalidateUnusedResetTokens(target.id);

    const session = deps.signAccessToken({
      userId: target.id,
      role: target.role,
      tokenVersion: nextTokenVersion,
    });

    await store.createSession({
      jti: session.jti,
      userId: target.id,
      expiresAt: session.expiresAt,
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
    });

    await store.writeAuditLog({
      actorUserId: target.id,
      actorRole: target.role,
      action: linkedGoogleAccount ? 'GOOGLE_LINKED_AND_PASSWORD_CREATED' : 'GOOGLE_PASSWORD_CREATED',
      entityType: 'USER',
      entityId: String(target.id),
      ipAddress: input.ipAddress,
    });

    return {
      ok: true,
      userId: target.id,
      email: target.email,
      role: target.role,
      token: session.token,
      expiresAt: session.expiresAt,
      linkedGoogleAccount,
    };
  });
}

export function buildGoogleNoPasswordLoginPayload(hasFirebaseLink: boolean) {
  return {
    error: 'GOOGLE_ACCOUNT_NO_PASSWORD',
    canSetPassword: hasFirebaseLink,
    authProvider: 'GOOGLE' as const,
    message:
      'This account was created with Google Sign-In and has no password yet. Use "Create Password" below to verify with Google and set a password, or continue with Google Sign-In.',
  };
}
