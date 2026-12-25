import { Router } from 'express';
import { and, count, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, getDatabaseConfigStatus } from '../../src/db/index.ts';
import {
  auditLogs,
  authSessions,
  citizenProfiles,
  departments,
  passwordResetTokens,
  users,
  workerProfiles,
} from '../../src/db/schema.ts';
import type { AuthUserProfile, SupportedLanguage, UserRole } from '../../src/types/domain.ts';
import {
  clearSessionCookie,
  consumeEphemeralBootstrapToken,
  generateOpaqueToken,
  getBootstrapAdminTokenInfo,
  hasEmailServiceConfigured,
  hashOpaqueToken,
  hashPassword,
  safeTimingEqual,
  setSessionCookie,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../lib/authCrypto.ts';
import {
  type AuthenticatedRequest,
  buildDatabaseConfigErrorPayload,
  classifyDatabaseError,
  extractRequestToken,
  requireAppUser,
  requireAuthToken,
} from '../middleware/auth.ts';
import { getFirebaseProjectId, verifyFirebaseIdToken } from '../lib/firebaseAdmin.ts';
import {
  buildGoogleNoPasswordLoginPayload,
  formatRoleMismatchMessage,
  setPasswordForAuthenticatedGoogleUser,
  setPasswordForGoogleAccount,
  type GooglePasswordDeps,
  type GooglePasswordStore,
} from '../services/googlePasswordService.ts';

import { createRateLimiter } from '../middleware/rateLimit.ts';

const router = Router();

const authMutationLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  keyPrefix: 'auth_mutation',
  message: 'Too many authentication attempts. Please wait a minute and try again.',
});

const passwordResetLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'auth_recovery',
  message: 'Too many password recovery attempts. Please wait a minute and try again.',
});

const strongPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password must be 128 characters or fewer.');

const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(255),
  password: strongPasswordSchema,
  phone: z.string().trim().max(32).optional().nullable(),
  wardOrZone: z.string().trim().max(120).optional().nullable(),
  preferredCity: z.string().trim().max(120).optional().nullable(),
});

const expectedRoleSchema = z.enum(['CITIZEN', 'WORKER', 'ADMINISTRATOR']).optional();

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
  password: z.string().min(1, 'Password is required.').max(128),
  expectedRole: expectedRoleSchema,
});

const setPasswordGoogleSchema = z.object({
  idToken: z.string().min(40).max(8192).optional(),
  newPassword: strongPasswordSchema,
  expectedRole: expectedRoleSchema,
  expectedEmail: z.string().trim().email('Enter a valid email address.').max(255).optional(),
});

const setPasswordAuthenticatedSchema = z.object({
  idToken: z.string().min(40).max(8192).optional(),
  newPassword: strongPasswordSchema,
});

function createGooglePasswordDeps(): GooglePasswordDeps {
  return {
    verifyFirebaseIdToken,
    hashPassword,
    signAccessToken,
    getFirebaseProjectId,
    runInTransaction: async (fn) => {
      const db = getDb();
      return db.transaction(async (tx) => {
        const store: GooglePasswordStore = {
          findByFirebaseUid: async (uid) => {
            const [row] = await tx
              .select({
                id: users.id,
                firebaseUid: users.firebaseUid,
                email: users.email,
                passwordHash: users.passwordHash,
                tokenVersion: users.tokenVersion,
                role: users.role,
                isActive: users.isActive,
                emailVerified: users.emailVerified,
              })
              .from(users)
              .where(eq(users.firebaseUid, uid))
              .limit(1);
            return row ?? null;
          },
          findByEmail: async (email) => {
            const [row] = await tx
              .select({
                id: users.id,
                firebaseUid: users.firebaseUid,
                email: users.email,
                passwordHash: users.passwordHash,
                tokenVersion: users.tokenVersion,
                role: users.role,
                isActive: users.isActive,
                emailVerified: users.emailVerified,
              })
              .from(users)
              .where(eq(sql`lower(${users.email})`, email))
              .limit(1);
            return row ?? null;
          },
          findById: async (id) => {
            const [row] = await tx
              .select({
                id: users.id,
                firebaseUid: users.firebaseUid,
                email: users.email,
                passwordHash: users.passwordHash,
                tokenVersion: users.tokenVersion,
                role: users.role,
                isActive: users.isActive,
                emailVerified: users.emailVerified,
              })
              .from(users)
              .where(eq(users.id, id))
              .limit(1);
            return row ?? null;
          },
          setInitialPasswordAtomic: async (input) => {
            const updatedRows = await tx
              .update(users)
              .set({
                firebaseUid: input.firebaseUid,
                passwordHash: input.passwordHash,
                tokenVersion: input.nextTokenVersion,
                emailVerified: input.emailVerified,
                lastLoginAt: new Date(),
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(users.id, input.userId),
                  eq(users.passwordHash, ''),
                  or(isNull(users.firebaseUid), eq(users.firebaseUid, input.firebaseUid))
                )
              )
              .returning({ id: users.id });
            return updatedRows.length === 1;
          },
          revokeAllUserSessions: async (userId) => {
            await tx
              .update(authSessions)
              .set({ revokedAt: new Date() })
              .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt)));
          },
          invalidateUnusedResetTokens: async (userId) => {
            await tx
              .update(passwordResetTokens)
              .set({ usedAt: new Date() })
              .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
          },
          createSession: async (input) => {
            await tx.insert(authSessions).values({
              jti: input.jti,
              userId: input.userId,
              expiresAt: input.expiresAt,
              userAgent: input.userAgent,
              ipAddress: input.ipAddress,
            });
          },
          writeAuditLog: async (input) => {
            await tx.insert(auditLogs).values({
              actorUserId: input.actorUserId,
              actorRole: input.actorRole,
              action: input.action,
              entityType: input.entityType,
              entityId: input.entityId,
              ipAddress: input.ipAddress,
            });
          },
        };
        return fn(store);
      });
    },
  };
}

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(32).optional().nullable(),
  wardOrZone: z.string().trim().max(120).optional().nullable(),
  preferredCity: z.string().trim().max(120).optional().nullable(),
  preferredLanguage: z.enum(['en', 'kn', 'hi', 'te', 'ta', 'ml']).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: strongPasswordSchema,
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(20).max(256),
  newPassword: strongPasswordSchema,
});

const bootstrapAdminSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(255),
  password: strongPasswordSchema,
  bootstrapSecret: z.string().trim().optional(),
});

function requireDbReady(res: import('express').Response): boolean {
  const dbStatus = getDatabaseConfigStatus();
  if (!dbStatus.configured) {
    res.status(503).json(buildDatabaseConfigErrorPayload(dbStatus));
    return false;
  }
  return true;
}

function respondWithDbError(
  res: import('express').Response,
  err: unknown,
  fallbackMessage: string,
  extra?: Record<string, unknown>
): boolean {
  const classified = classifyDatabaseError(err);
  if (!classified) return false;
  res.status(503).json({
    error: classified.code,
    ...(extra ?? {}),
    message: extra?.['firebaseVerified']
      ? `${fallbackMessage} ${classified.message}`
      : classified.message,
  });
  return true;
}

export async function buildUserProfile(userId: number): Promise<AuthUserProfile | null> {
  const db = getDb();
  const [userRow] = await db
    .select({
      id: users.id,
      firebaseUid: users.firebaseUid,
      email: users.email,
      passwordHash: users.passwordHash,
      fullName: users.fullName,
      phone: users.phone,
      role: users.role,
      isActive: users.isActive,
      emailVerified: users.emailVerified,
      preferredLanguage: users.preferredLanguage,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!userRow) return null;

  let citizenProfile: AuthUserProfile['citizenProfile'] = null;
  let workerProfile: AuthUserProfile['workerProfile'] = null;

  if (userRow.role === 'CITIZEN') {
    const [cp] = await db
      .select()
      .from(citizenProfiles)
      .where(eq(citizenProfiles.userId, userId))
      .limit(1);
    if (cp) {
      citizenProfile = {
        wardOrZone: cp.wardOrZone,
        preferredCity: cp.preferredCity,
        karmaScore: cp.karmaScore,
        verifiedReportsCount: cp.verifiedReportsCount,
        recoveryContributionsCount: cp.recoveryContributionsCount,
        achievements: cp.achievements,
      };
    }
  }

  if (userRow.role === 'WORKER') {
    const [wp] = await db
      .select({
        employeeId: workerProfiles.employeeId,
        departmentId: workerProfiles.departmentId,
        departmentName: departments.name,
        assignedArea: workerProfiles.assignedArea,
        specialization: workerProfiles.specialization,
        isAvailable: workerProfiles.isAvailable,
        karmaScore: workerProfiles.karmaScore,
        karmaBadge: workerProfiles.karmaBadge,
      })
      .from(workerProfiles)
      .innerJoin(departments, eq(workerProfiles.departmentId, departments.id))
      .where(eq(workerProfiles.userId, userId))
      .limit(1);
    if (wp) {
      workerProfile = {
        ...wp,
        karmaScore: wp.karmaScore !== null ? Number(wp.karmaScore) : null,
      };
    }
  }

  return {
    id: userRow.id,
    email: userRow.email,
    fullName: userRow.fullName,
    phone: userRow.phone,
    role: userRow.role,
    isActive: userRow.isActive,
    emailVerified: userRow.emailVerified,
    firebaseLinked: Boolean(userRow.firebaseUid),
    hasPassword: Boolean(userRow.passwordHash),
    preferredLanguage: (['en', 'kn', 'hi', 'te', 'ta', 'ml'].includes(userRow.preferredLanguage)
      ? userRow.preferredLanguage
      : 'en') as SupportedLanguage,
    createdAt: userRow.createdAt.toISOString(),
    citizenProfile,
    workerProfile,
  };
}

/**
 * Checks whether PostgreSQL is configured and whether an initial ADMINISTRATOR exists.
 * Never leaks user emails, password hashes, or secrets.
 */
router.get('/bootstrap-status', async (_req, res) => {
  const dbStatus = getDatabaseConfigStatus();
  const tokenInfo = getBootstrapAdminTokenInfo();
  if (!dbStatus.configured) {
    const configErr = buildDatabaseConfigErrorPayload(dbStatus);
    res.json({
      databaseConfigured: false,
      hasAdmin: null,
      bootstrapAvailable: false,
      bootstrapSecretRequired: true,
      bootstrapSecretSource: tokenInfo.source,
      emailServiceConfigured: hasEmailServiceConfigured(),
      error: configErr.error,
      message: configErr.message,
    });
    return;
  }

  try {
    const db = getDb();
    const [row] = await db
      .select({ value: count() })
      .from(users)
      .where(eq(users.role, 'ADMINISTRATOR'));
    const hasAdmin = Number(row?.value ?? 0) > 0;
    res.json({
      databaseConfigured: true,
      hasAdmin,
      bootstrapAvailable: !hasAdmin && tokenInfo.source !== 'EXHAUSTED',
      bootstrapSecretRequired: true,
      bootstrapSecretSource: tokenInfo.source,
      emailServiceConfigured: hasEmailServiceConfigured(),
    });
  } catch (err) {
    const classified = classifyDatabaseError(err);
    res.status(503).json({
      databaseConfigured: true,
      databaseReachable: false,
      hasAdmin: null,
      bootstrapAvailable: false,
      bootstrapSecretRequired: true,
      bootstrapSecretSource: tokenInfo.source,
      error: classified?.code ?? 'DATABASE_ERROR',
      message:
        classified?.message ?? 'Could not reach PostgreSQL to check initial administrator status.',
    });
  }
});

/**
 * One-time first-run administrator setup.
 * Strictly protected by a server-side secret (BOOTSTRAP_ADMIN_SECRET or one-time console token)
 * and serialized with a PostgreSQL transaction-scoped advisory lock.
 * Locks permanently only after successful commit.
 */
router.post('/bootstrap-admin', authMutationLimiter, async (req, res) => {
  if (!requireDbReady(res)) return;

  const parsed = bootstrapAdminSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Invalid administrator setup details.',
    });
    return;
  }

  const tokenInfo = getBootstrapAdminTokenInfo();
  if (!tokenInfo.token) {
    res.status(409).json({
      error: 'BOOTSTRAP_LOCKED',
      message: 'The one-time setup token has already been used. Restart with BOOTSTRAP_ADMIN_SECRET if setup did not complete.',
    });
    return;
  }

  const provided = parsed.data.bootstrapSecret?.trim() ?? '';
  if (!provided || !safeTimingEqual(provided, tokenInfo.token)) {
    res.status(403).json({
      error: 'INVALID_BOOTSTRAP_SECRET',
      message:
        tokenInfo.source === 'ENV'
          ? 'The provided setup token does not match BOOTSTRAP_ADMIN_SECRET.'
          : 'A valid one-time setup token is required. Configure BOOTSTRAP_ADMIN_SECRET in Secrets or copy the one-time token printed in the server console.',
    });
    return;
  }

  const email = parsed.data.email.trim().toLowerCase();

  try {
    const db = getDb();
    const passwordHash = await hashPassword(parsed.data.password);

    const created = await db.transaction(async (tx) => {
      // Serialize concurrent bootstrap attempts across server instances
      await tx.execute(sql`SELECT pg_advisory_xact_lock(928374615)`);

      const [existingAdmin] = await tx
        .select({ value: count() })
        .from(users)
        .where(eq(users.role, 'ADMINISTRATOR'));
      if (Number(existingAdmin?.value ?? 0) > 0) {
        throw new Error('BOOTSTRAP_LOCKED');
      }

      const [existingEmail] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(sql`lower(${users.email})`, email))
        .limit(1);
      if (existingEmail) {
        throw new Error('EMAIL_ALREADY_EXISTS');
      }

      const [admin] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          fullName: parsed.data.fullName,
          role: 'ADMINISTRATOR',
          isActive: true,
          emailVerified: true,
          lastLoginAt: new Date(),
        })
        .returning();

      const { token, jti, expiresAt } = signAccessToken({
        userId: admin.id,
        role: admin.role,
        tokenVersion: admin.tokenVersion,
      });

      await tx.insert(authSessions).values({
        jti,
        userId: admin.id,
        expiresAt,
        userAgent: req.headers['user-agent']?.slice(0, 250) ?? null,
        ipAddress: req.ip ?? null,
      });

      await tx.insert(auditLogs).values({
        actorUserId: admin.id,
        actorRole: 'ADMINISTRATOR',
        action: 'FIRST_RUN_ADMIN_CLAIMED',
        entityType: 'USER',
        entityId: String(admin.id),
        ipAddress: req.ip ?? null,
      });

      return { admin, token, expiresAt };
    });

    // Lock the one-time console token strictly AFTER PostgreSQL transaction commits
    consumeEphemeralBootstrapToken();
    setSessionCookie(req, res, created.token, created.expiresAt);
    const profile = await buildUserProfile(created.admin.id);
    res.status(201).json({
      user: profile,
      token: created.token,
      expiresAt: created.expiresAt.toISOString(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'BOOTSTRAP_LOCKED') {
      res.status(409).json({
        error: 'BOOTSTRAP_LOCKED',
        message: 'An administrator account already exists. Ask an existing admin to create new accounts.',
      });
      return;
    }
    if (msg === 'EMAIL_ALREADY_EXISTS') {
      res.status(409).json({
        error: 'EMAIL_ALREADY_EXISTS',
        message: 'An account with this email already exists.',
      });
      return;
    }
    if (respondWithDbError(res, err, 'Could not connect to PostgreSQL to create the initial administrator account.')) {
      return;
    }
    console.error('[auth] Bootstrap admin failed:', msg.slice(0, 180));
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Failed to create initial administrator.' });
  }
});

/**
 * Citizen self-registration endpoint.
 * SECURITY: Always assigns CITIZEN role. Any role field submitted by the client is ignored.
 */
router.post('/register', authMutationLimiter, async (req, res) => {
  if (!requireDbReady(res)) return;

  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Invalid registration details.',
      issues: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const email = parsed.data.email.trim().toLowerCase();

  try {
    const db = getDb();
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(sql`lower(${users.email})`, email))
      .limit(1);

    if (existing) {
      res.status(409).json({
        error: 'EMAIL_ALREADY_EXISTS',
        message: 'An account with this email address already exists. Please sign in or reset your password.',
      });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);

    const created = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          fullName: parsed.data.fullName,
          phone: parsed.data.phone ?? null,
          role: 'CITIZEN', // Never trust client-submitted role
          isActive: true,
          emailVerified: false,
          lastLoginAt: new Date(),
        })
        .returning();

      await tx.insert(citizenProfiles).values({
        userId: inserted.id,
        wardOrZone: parsed.data.wardOrZone ?? null,
        preferredCity: parsed.data.preferredCity ?? null,
      });

      const { token, jti, expiresAt } = signAccessToken({
        userId: inserted.id,
        role: 'CITIZEN',
        tokenVersion: inserted.tokenVersion,
      });

      await tx.insert(authSessions).values({
        jti,
        userId: inserted.id,
        expiresAt,
        userAgent: req.headers['user-agent']?.slice(0, 250) ?? null,
        ipAddress: req.ip ?? null,
      });

      await tx.insert(auditLogs).values({
        actorUserId: inserted.id,
        actorRole: 'CITIZEN',
        action: 'CITIZEN_REGISTERED',
        entityType: 'USER',
        entityId: String(inserted.id),
        ipAddress: req.ip ?? null,
      });

      return { inserted, token, expiresAt };
    });

    setSessionCookie(req, res, created.token, created.expiresAt);
    const profile = await buildUserProfile(created.inserted.id);

    console.info('[auth] Citizen account registered.', { userId: created.inserted.id });
    res.status(201).json({
      user: profile,
      token: created.token,
      expiresAt: created.expiresAt.toISOString(),
    });
  } catch (err) {
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (pgCode === '23505') {
      res.status(409).json({
        error: 'EMAIL_ALREADY_EXISTS',
        message: 'An account with this email address already exists.',
      });
      return;
    }
    if (respondWithDbError(res, err, 'Could not connect to PostgreSQL to register your account.')) {
      return;
    }
    console.error('[auth] Registration failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Could not complete registration.' });
  }
});

/**
 * Email/Password login endpoint backed by bcrypt verification and PostgreSQL sessions.
 */
router.post('/login', authMutationLimiter, async (req, res) => {
  if (!requireDbReady(res)) return;

  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Email and password are required.',
    });
    return;
  }

  const email = parsed.data.email.trim().toLowerCase();

  try {
    const db = getDb();
    const [userRow] = await db
      .select({
        id: users.id,
        firebaseUid: users.firebaseUid,
        email: users.email,
        passwordHash: users.passwordHash,
        tokenVersion: users.tokenVersion,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .where(eq(sql`lower(${users.email})`, email))
      .limit(1);

    if (!userRow) {
      res.status(401).json({
        error: 'INVALID_CREDENTIALS',
        message: 'Incorrect email or password.',
      });
      return;
    }

    if (!userRow.isActive) {
      res.status(403).json({
        error: 'ACCOUNT_DISABLED',
        message: 'This account has been deactivated by an administrator.',
      });
      return;
    }

    if (!userRow.passwordHash) {
      res.status(401).json(buildGoogleNoPasswordLoginPayload(Boolean(userRow.firebaseUid)));
      return;
    }

    const matches = await verifyPassword(parsed.data.password, userRow.passwordHash);
    if (!matches) {
      res.status(401).json({
        error: 'INVALID_CREDENTIALS',
        message: 'Incorrect email or password.',
      });
      return;
    }

    if (!userRow.isActive) {
      res.status(403).json({
        error: 'ACCOUNT_DISABLED',
        message: 'This account has been deactivated by an administrator.',
      });
      return;
    }

    if (parsed.data.expectedRole && userRow.role !== parsed.data.expectedRole) {
      res.status(403).json({
        error: 'ROLE_MISMATCH',
        actualRole: userRow.role,
        expectedRole: parsed.data.expectedRole,
        message: formatRoleMismatchMessage(userRow.role, parsed.data.expectedRole),
      });
      return;
    }

    const { token, jti, expiresAt } = signAccessToken({
      userId: userRow.id,
      role: userRow.role,
      tokenVersion: userRow.tokenVersion,
    });

    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ lastLoginAt: new Date(), updatedAt: new Date() })
        .where(eq(users.id, userRow.id));

      await tx.insert(authSessions).values({
        jti,
        userId: userRow.id,
        expiresAt,
        userAgent: req.headers['user-agent']?.slice(0, 250) ?? null,
        ipAddress: req.ip ?? null,
      });
    });

    setSessionCookie(req, res, token, expiresAt);
    const profile = await buildUserProfile(userRow.id);

    console.info('[auth] User signed in.', { userId: userRow.id, role: userRow.role });
    res.json({
      user: profile,
      token,
      expiresAt: expiresAt.toISOString(),
    });
  } catch (err) {
    if (respondWithDbError(res, err, 'Could not connect to PostgreSQL to verify your credentials.')) {
      return;
    }
    console.error('[auth] Login error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to sign in right now.' });
  }
});

/**
 * Firebase Google Sign-In exchange endpoint.
 * Step 1: Cryptographically verifies the Firebase ID token against urbanpulse-ai-e9607 (no IAM needed).
 * Step 2: Separately checks PostgreSQL availability and links/creates the user row.
 * SECURITY:
 *  - New Google users ALWAYS receive role = 'CITIZEN'. Never auto-grants WORKER or ADMINISTRATOR.
 *  - Existing accounts matched by verified email preserve their authoritative PostgreSQL role.
 *  - Issues the standard revocable UrbanPulse HttpOnly JWT + auth_sessions row.
 */
const firebaseLoginSchema = z.object({
  idToken: z.string().min(40).max(8192).optional(),
  expectedRole: expectedRoleSchema,
});

router.post('/firebase', authMutationLimiter, async (req, res) => {
  const parsed = firebaseLoginSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Missing or invalid Firebase ID token payload.',
    });
    return;
  }

  const headerAuth = req.headers.authorization;
  const bearerToken =
    headerAuth && headerAuth.startsWith('Bearer ')
      ? headerAuth.slice('Bearer '.length).trim()
      : '';
  const idToken = parsed.data.idToken?.trim() || bearerToken;

  if (!idToken) {
    res.status(401).json({
      error: 'MISSING_FIREBASE_TOKEN',
      message: 'A Firebase ID token is required to complete Google Sign-In.',
    });
    return;
  }

  // Step 1: Verify Firebase ID token independently from PostgreSQL so errors are clearly separated.
  let identity;
  try {
    identity = await verifyFirebaseIdToken(idToken);
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (code === 'auth/id-token-expired') {
      res.status(401).json({
        error: 'FIREBASE_TOKEN_EXPIRED',
        message: 'Your Google sign-in token expired. Please click "Continue with Google" again.',
      });
      return;
    }
    if (code === 'auth/project-mismatch') {
      res.status(401).json({
        error: 'FIREBASE_PROJECT_MISMATCH',
        message:
          err instanceof Error
            ? err.message
            : `Firebase token does not belong to project ${getFirebaseProjectId()}.`,
      });
      return;
    }
    if (code === 'auth/missing-email') {
      res.status(400).json({
        error: 'FIREBASE_MISSING_EMAIL',
        message: 'Your Google account did not provide an email address claim.',
      });
      return;
    }
    console.warn('[auth] Firebase ID token rejected:', { code, msg: err instanceof Error ? err.message : String(err) });
    res.status(401).json({
      error: 'INVALID_FIREBASE_TOKEN',
      message: `Unable to verify your Google Sign-In token with Firebase project "${getFirebaseProjectId()}". Confirm the client API key belongs to that project.`,
    });
    return;
  }

  // Step 2: Check PostgreSQL separately — report honest DB status without faking a session.
  const dbStatus = getDatabaseConfigStatus();
  if (!dbStatus.configured) {
    const configErr = buildDatabaseConfigErrorPayload(dbStatus);
    res.status(503).json({
      ...configErr,
      firebaseVerified: true,
      firebaseEmail: identity.email,
      message: `Google Sign-In verified ${identity.email}, but PostgreSQL is not ready yet. ${configErr.message}`,
    });
    return;
  }

  try {
    const db = getDb();

    const outcome = await db.transaction(async (tx) => {
      // 2a. Look up by linked Firebase UID first
      let [existing] = await tx
        .select()
        .from(users)
        .where(eq(users.firebaseUid, identity.uid))
        .limit(1);

      let isNewUser = false;

      if (!existing) {
        // 2b. Look up by lowercase email to link an existing native/pre-authorized profile
        const [byEmail] = await tx
          .select()
          .from(users)
          .where(eq(sql`lower(${users.email})`, identity.email))
          .limit(1);

        if (byEmail) {
          if (!identity.emailVerified) {
            throw new Error('UNVERIFIED_GOOGLE_EMAIL');
          }
          if (byEmail.firebaseUid && byEmail.firebaseUid !== identity.uid) {
            throw new Error('ACCOUNT_LINK_CONFLICT');
          }
          if (!byEmail.isActive) {
            throw new Error('ACCOUNT_DISABLED');
          }
          if (parsed.data.expectedRole && byEmail.role !== parsed.data.expectedRole) {
            throw new Error(`ROLE_MISMATCH:${byEmail.role}`);
          }
          // Link Firebase UID while strictly preserving existing authoritative role
          const [linked] = await tx
            .update(users)
            .set({
              firebaseUid: identity.uid,
              emailVerified: byEmail.emailVerified || identity.emailVerified,
              lastLoginAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(users.id, byEmail.id))
            .returning();
          existing = linked;

          await tx.insert(auditLogs).values({
            actorUserId: linked.id,
            actorRole: linked.role,
            action: 'GOOGLE_ACCOUNT_LINKED',
            entityType: 'USER',
            entityId: String(linked.id),
            ipAddress: req.ip ?? null,
          });
        } else {
          // Never auto-register a new account when Worker or Administrator login was requested
          if (parsed.data.expectedRole && parsed.data.expectedRole !== 'CITIZEN') {
            throw new Error('ROLE_MISMATCH_NO_ACCOUNT');
          }
          // 2c. Auto-register brand-new Google user strictly as CITIZEN
          const fallbackName = identity.email.split('@')[0]?.replace(/[._-]+/g, ' ').trim() || 'Citizen';
          const displayName = (identity.name || fallbackName).slice(0, 120);

          const [created] = await tx
            .insert(users)
            .values({
              firebaseUid: identity.uid,
              email: identity.email,
              passwordHash: '',
              fullName: displayName,
              role: 'CITIZEN', // Never auto-grant WORKER or ADMINISTRATOR
              isActive: true,
              emailVerified: identity.emailVerified,
              lastLoginAt: new Date(),
            })
            .returning();

          await tx.insert(citizenProfiles).values({
            userId: created.id,
          });

          await tx.insert(auditLogs).values({
            actorUserId: created.id,
            actorRole: 'CITIZEN',
            action: 'CITIZEN_REGISTERED_GOOGLE',
            entityType: 'USER',
            entityId: String(created.id),
            ipAddress: req.ip ?? null,
          });

          existing = created;
          isNewUser = true;
        }
      } else {
        if (!existing.isActive) {
          throw new Error('ACCOUNT_DISABLED');
        }
        if (parsed.data.expectedRole && existing.role !== parsed.data.expectedRole) {
          throw new Error(`ROLE_MISMATCH:${existing.role}`);
        }
        await tx
          .update(users)
          .set({ lastLoginAt: new Date(), updatedAt: new Date() })
          .where(eq(users.id, existing.id));
      }

      if (!existing.isActive) {
        throw new Error('ACCOUNT_DISABLED');
      }

      const { token, jti, expiresAt } = signAccessToken({
        userId: existing.id,
        role: existing.role,
        tokenVersion: existing.tokenVersion,
      });

      await tx.insert(authSessions).values({
        jti,
        userId: existing.id,
        expiresAt,
        userAgent: req.headers['user-agent']?.slice(0, 250) ?? null,
        ipAddress: req.ip ?? null,
      });

      return { user: existing, token, expiresAt, isNewUser };
    });

    setSessionCookie(req, res, outcome.token, outcome.expiresAt);
    const profile = await buildUserProfile(outcome.user.id);
    console.info('[auth] Firebase Google Sign-In succeeded.', {
      userId: outcome.user.id,
      role: outcome.user.role,
      isNewUser: outcome.isNewUser,
    });

    res.status(outcome.isNewUser ? 201 : 200).json({
      user: profile,
      token: outcome.token,
      expiresAt: outcome.expiresAt.toISOString(),
      isNewUser: outcome.isNewUser,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'ROLE_MISMATCH_NO_ACCOUNT' && parsed.data.expectedRole) {
      res.status(403).json({
        error: 'ACCOUNT_NOT_PROVISIONED',
        expectedRole: parsed.data.expectedRole,
        message:
          parsed.data.expectedRole === 'WORKER'
            ? 'Access denied: No authorized Worker account matches this Google email. Worker accounts must be provisioned by an administrator before using Google Sign-In.'
            : 'Access denied: No authorized Administrator account matches this Google email. Google Sign-In never creates Administrator accounts automatically.',
      });
      return;
    }
    if (msg.startsWith('ROLE_MISMATCH:') && parsed.data.expectedRole) {
      const actualRole = msg.slice('ROLE_MISMATCH:'.length) as UserRole;
      res.status(403).json({
        error: 'ROLE_MISMATCH',
        actualRole,
        expectedRole: parsed.data.expectedRole,
        message: formatRoleMismatchMessage(actualRole, parsed.data.expectedRole),
      });
      return;
    }
    if (msg === 'ACCOUNT_DISABLED') {
      res.status(403).json({
        error: 'ACCOUNT_DISABLED',
        message: 'This account has been deactivated by an administrator.',
      });
      return;
    }
    if (msg === 'UNVERIFIED_GOOGLE_EMAIL') {
      res.status(403).json({
        error: 'UNVERIFIED_GOOGLE_EMAIL',
        message: 'Your Google email must be verified before linking to an existing UrbanPulse AI account.',
      });
      return;
    }
    if (msg === 'ACCOUNT_LINK_CONFLICT') {
      res.status(409).json({
        error: 'ACCOUNT_LINK_CONFLICT',
        message: 'This email address is already linked to a different Google account.',
      });
      return;
    }
    if (
      respondWithDbError(
        res,
        err,
        `Google Sign-In verified ${identity.email}, but the backend could not load or save your profile.`,
        { firebaseVerified: true, firebaseEmail: identity.email }
      )
    ) {
      return;
    }
    console.error('[auth] Firebase Google backend profile step failed:', msg.slice(0, 180));
    res.status(500).json({
      error: 'DATABASE_ERROR',
      firebaseVerified: true,
      firebaseEmail: identity.email,
      message: 'Google Sign-In succeeded, but PostgreSQL returned an error while loading or saving your profile. Confirm migration drizzle/0002_hybrid_google_auth.sql has been applied.',
    });
  }
});

/**
 * Sets an initial password for an existing Google Sign-In account after cryptographic
 * Firebase ID token verification. Never creates new accounts and never accepts email-only setup.
 */
router.post('/set-password-google', authMutationLimiter, async (req, res) => {
  if (!requireDbReady(res)) return;

  const parsed = setPasswordGoogleSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Enter a valid password (at least 8 characters).',
    });
    return;
  }

  const headerAuth = req.headers.authorization;
  const bearerToken =
    headerAuth && headerAuth.startsWith('Bearer ')
      ? headerAuth.slice('Bearer '.length).trim()
      : '';
  const idToken = parsed.data.idToken?.trim() || bearerToken;

  try {
    const result = await setPasswordForGoogleAccount(createGooglePasswordDeps(), {
      idToken,
      newPassword: parsed.data.newPassword,
      expectedRole: parsed.data.expectedRole,
      expectedEmail: parsed.data.expectedEmail,
      userAgent: req.headers['user-agent']?.slice(0, 250) ?? null,
      ipAddress: req.ip ?? null,
    });

    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        message: result.message,
        ...(result.actualRole ? { actualRole: result.actualRole } : {}),
        ...(result.expectedRole ? { expectedRole: result.expectedRole } : {}),
      });
      return;
    }

    setSessionCookie(req, res, result.token, result.expiresAt);
    const profile = await buildUserProfile(result.userId);
    console.info('[auth] Initial password created for Google-verified account.', {
      userId: result.userId,
      role: result.role,
      linkedGoogleAccount: result.linkedGoogleAccount,
    });

    res.json({
      ok: true,
      user: profile,
      token: result.token,
      expiresAt: result.expiresAt.toISOString(),
      message:
        'Password created successfully. You can now sign in with either Google Sign-In or your email and password.',
    });
  } catch (err) {
    if (respondWithDbError(res, err, 'Could not connect to PostgreSQL to save your password.')) {
      return;
    }
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (pgCode === '23505') {
      res.status(409).json({
        error: 'ACCOUNT_LINK_CONFLICT',
        message: 'This Google account is already linked to another UrbanPulse AI account.',
      });
      return;
    }
    console.error('[auth] Set password (Google) failed:', err instanceof Error ? err.message : err);
    res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Could not create a password for this account right now.',
    });
  }
});

/**
 * Sets an initial password for the currently signed-in Google-only user after fresh Google re-verification.
 */
router.post('/set-password', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const parsed = setPasswordAuthenticatedSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Enter a valid password (at least 8 characters).',
    });
    return;
  }

  const idToken = parsed.data.idToken?.trim() || '';

  try {
    const result = await setPasswordForAuthenticatedGoogleUser(createGooglePasswordDeps(), {
      authenticatedUserId: req.appUser!.id,
      idToken,
      newPassword: parsed.data.newPassword,
      userAgent: req.headers['user-agent']?.slice(0, 250) ?? null,
      ipAddress: req.ip ?? null,
    });

    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        message: result.message,
      });
      return;
    }

    setSessionCookie(req, res, result.token, result.expiresAt);
    const profile = await buildUserProfile(result.userId);
    console.info('[auth] Initial password created from authenticated profile.', {
      userId: result.userId,
      role: result.role,
    });

    res.json({
      ok: true,
      user: profile,
      token: result.token,
      expiresAt: result.expiresAt.toISOString(),
      message:
        'Password created successfully and other sessions revoked. You can now sign in with either Google Sign-In or your email and password.',
    });
  } catch (err) {
    if (respondWithDbError(res, err, 'Could not connect to PostgreSQL to save your password.')) {
      return;
    }
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (pgCode === '23505') {
      res.status(409).json({
        error: 'ACCOUNT_LINK_CONFLICT',
        message: 'This Google account is already linked to another UrbanPulse AI account.',
      });
      return;
    }
    console.error('[auth] Set password (authenticated) failed:', err instanceof Error ? err.message : err);
    res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Could not create a password for this account right now.',
    });
  }
});

/**
 * Revokes the current session in PostgreSQL and clears the HttpOnly session cookie.
 */
router.post('/logout', async (req, res) => {
  const { token } = extractRequestToken(req);
  if (token && getDatabaseConfigStatus().configured) {
    try {
      const payload = verifyAccessToken(token);
      const db = getDb();
      await db
        .update(authSessions)
        .set({ revokedAt: new Date() })
        .where(eq(authSessions.jti, payload.jti));
    } catch {
      // Expired or invalid token — still clear cookie cleanly.
    }
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

/**
 * Revokes all active sessions for the signed-in user by incrementing tokenVersion.
 */
router.post('/logout-all', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const userId = req.appUser!.id;
    await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ tokenVersion: users.tokenVersion })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      await tx
        .update(users)
        .set({ tokenVersion: (current?.tokenVersion ?? 0) + 1, updatedAt: new Date() })
        .where(eq(users.id, userId));
      await tx
        .update(authSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt)));
    });
    clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (err) {
    console.error('[auth] Logout-all error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to revoke all sessions.' });
  }
});

/**
 * Returns the authenticated user's profile and authoritative PostgreSQL role.
 */
router.get('/me', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  try {
    const profile = await buildUserProfile(req.appUser!.id);
    res.json({ user: profile });
  } catch (err) {
    if (respondWithDbError(res, err, 'Could not connect to PostgreSQL to load your profile.')) {
      return;
    }
    console.error('[auth] Profile lookup failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Failed to load profile.' });
  }
});

/**
 * Updates editable profile fields (never allows changing role, karmaScore, passwordHash, or isActive).
 */
router.patch('/profile', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Invalid profile update payload.',
      issues: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const db = getDb();
    const userId = req.appUser!.id;

    if (
      parsed.data.fullName !== undefined ||
      parsed.data.phone !== undefined ||
      parsed.data.preferredLanguage !== undefined
    ) {
      await db
        .update(users)
        .set({
          ...(parsed.data.fullName !== undefined ? { fullName: parsed.data.fullName } : {}),
          ...(parsed.data.phone !== undefined ? { phone: parsed.data.phone } : {}),
          ...(parsed.data.preferredLanguage !== undefined
            ? { preferredLanguage: parsed.data.preferredLanguage }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
    }

    if (
      req.appUser!.role === 'CITIZEN' &&
      (parsed.data.wardOrZone !== undefined || parsed.data.preferredCity !== undefined)
    ) {
      await db
        .update(citizenProfiles)
        .set({
          ...(parsed.data.wardOrZone !== undefined ? { wardOrZone: parsed.data.wardOrZone } : {}),
          ...(parsed.data.preferredCity !== undefined ? { preferredCity: parsed.data.preferredCity } : {}),
          updatedAt: new Date(),
        })
        .where(eq(citizenProfiles.userId, userId));
    }

    const updated = await buildUserProfile(userId);
    res.json({ user: updated });
  } catch (err) {
    console.error('[auth] Profile update failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Failed to update profile.' });
  }
});

/**
 * Authenticated password change with session rotation.
 */
router.post('/change-password', requireAuthToken, requireAppUser, async (req: AuthenticatedRequest, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Invalid password change payload.',
    });
    return;
  }

  try {
    const db = getDb();
    const userId = req.appUser!.id;
    const [row] = await db
      .select({
        id: users.id,
        role: users.role,
        passwordHash: users.passwordHash,
        tokenVersion: users.tokenVersion,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      res.status(401).json({
        error: 'INVALID_CURRENT_PASSWORD',
        message: 'Account not found.',
      });
      return;
    }

    if (!row.passwordHash) {
      res.status(400).json({
        error: 'GOOGLE_ACCOUNT_NO_PASSWORD',
        message:
          'This account uses Google Sign-In and does not have a password yet. Use "Create Password" in your profile security settings and verify with Google.',
      });
      return;
    }

    if (!(await verifyPassword(parsed.data.currentPassword, row.passwordHash))) {
      res.status(401).json({
        error: 'INVALID_CURRENT_PASSWORD',
        message: 'Your current password is incorrect.',
      });
      return;
    }

    const newHash = await hashPassword(parsed.data.newPassword);
    const nextVersion = row.tokenVersion + 1;
    const { token, jti, expiresAt } = signAccessToken({
      userId: row.id,
      role: row.role,
      tokenVersion: nextVersion,
    });

    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash: newHash, tokenVersion: nextVersion, updatedAt: new Date() })
        .where(eq(users.id, userId));
      await tx
        .update(authSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt)));
      await tx.insert(authSessions).values({
        jti,
        userId: row.id,
        expiresAt,
        userAgent: req.headers['user-agent']?.slice(0, 250) ?? null,
        ipAddress: req.ip ?? null,
      });
      await tx.insert(auditLogs).values({
        actorUserId: row.id,
        actorRole: row.role,
        action: 'PASSWORD_CHANGED',
        entityType: 'USER',
        entityId: String(row.id),
        ipAddress: req.ip ?? null,
      });
    });

    setSessionCookie(req, res, token, expiresAt);
    res.json({ ok: true, token, expiresAt: expiresAt.toISOString() });
  } catch (err) {
    console.error('[auth] Change password error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Could not update password.' });
  }
});

/**
 * Forgot-password endpoint designed for secure email verification.
 * Stores ONLY the SHA-256 hash of a 32-byte single-use token (30 min expiry).
 * Never reveals whether an email exists and never fabricates email delivery.
 */
router.post('/forgot-password', passwordResetLimiter, async (req, res) => {
  if (!requireDbReady(res)) return;

  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Enter a valid email address.',
    });
    return;
  }

  const email = parsed.data.email.trim().toLowerCase();
  const emailConfigured = hasEmailServiceConfigured();

  try {
    const db = getDb();
    const [userRow] = await db
      .select({ id: users.id, isActive: users.isActive })
      .from(users)
      .where(eq(sql`lower(${users.email})`, email))
      .limit(1);

    if (userRow && userRow.isActive) {
      const rawToken = generateOpaqueToken();
      const tokenHash = hashOpaqueToken(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

      await db.insert(passwordResetTokens).values({
        userId: userRow.id,
        tokenHash,
        expiresAt,
        requestedIp: req.ip ?? null,
      });

      // Production email hook: integrate SMTP transport (e.g. nodemailer) using SMTP_* env vars.
      // Intentionally NEVER logs or returns rawToken in API responses.
      console.info('[auth] Password reset token created (hash stored).', {
        userId: userRow.id,
        emailDeliveryConfigured: emailConfigured,
      });
    }

    res.json({
      ok: true,
      emailServiceConfigured: false,
      message: emailConfigured
        ? 'If an active account matches that email address, a single-use reset token hash was recorded. However, outbound SMTP email delivery is not yet wired up on this server, so no email was actually sent. Ask your server operator to complete recovery via the database or CLI.'
        : 'If an active account matches that email address, a reset token hash was recorded, but outbound SMTP email delivery is not configured on this server (set up an email transport with SMTP_HOST and EMAIL_FROM to send reset emails).',
    });
  } catch (err) {
    if (respondWithDbError(res, err, 'Could not connect to PostgreSQL to process your password reset request.')) {
      return;
    }
    console.error('[auth] Forgot password error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to process password reset request.' });
  }
});

/**
 * Completes a password reset using a single-use opaque token verified by SHA-256 hash.
 */
router.post('/reset-password', passwordResetLimiter, async (req, res) => {
  if (!requireDbReady(res)) return;

  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Provide a valid reset token and new password.',
    });
    return;
  }

  try {
    const db = getDb();
    const tokenHash = hashOpaqueToken(parsed.data.token);
    const [tokenRow] = await db
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.tokenHash, tokenHash),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, new Date())
        )
      )
      .limit(1);

    if (!tokenRow) {
      res.status(400).json({
        error: 'INVALID_RESET_TOKEN',
        message: 'This password reset token is invalid, already used, or expired.',
      });
      return;
    }

    const newHash = await hashPassword(parsed.data.newPassword);

    await db.transaction(async (tx) => {
      // Atomically claim this single-use reset token to block concurrent replay
      const [claimed] = await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(passwordResetTokens.id, tokenRow.id),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, new Date())
          )
        )
        .returning({ id: passwordResetTokens.id, userId: passwordResetTokens.userId });
      if (!claimed) throw new Error('INVALID_RESET_TOKEN');

      const [userRow] = await tx
        .select({
          id: users.id,
          role: users.role,
          tokenVersion: users.tokenVersion,
          emailVerified: users.emailVerified,
        })
        .from(users)
        .where(eq(users.id, claimed.userId))
        .limit(1);
      if (!userRow) throw new Error('USER_NOT_FOUND');

      await tx
        .update(users)
        .set({
          passwordHash: newHash,
          tokenVersion: userRow.tokenVersion + 1,
          emailVerified: userRow.emailVerified || true,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userRow.id));

      // Invalidate any other outstanding reset tokens for this user
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, userRow.id), isNull(passwordResetTokens.usedAt)));

      await tx
        .update(authSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(authSessions.userId, userRow.id), isNull(authSessions.revokedAt)));

      await tx.insert(auditLogs).values({
        actorUserId: userRow.id,
        actorRole: userRow.role,
        action: 'PASSWORD_RESET_COMPLETED',
        entityType: 'USER',
        entityId: String(userRow.id),
        ipAddress: req.ip ?? null,
      });
    });

    clearSessionCookie(req, res);
    res.json({ ok: true, message: 'Your password has been updated. Please sign in with your new password.' });
  } catch (err) {
    if (err instanceof Error && err.message === 'INVALID_RESET_TOKEN') {
      res.status(400).json({
        error: 'INVALID_RESET_TOKEN',
        message: 'This password reset token is invalid, already used, or expired.',
      });
      return;
    }
    if (respondWithDbError(res, err, 'Could not connect to PostgreSQL to reset your password.')) {
      return;
    }
    console.error('[auth] Reset password error:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DATABASE_ERROR', message: 'Unable to reset password.' });
  }
});

export default router;
