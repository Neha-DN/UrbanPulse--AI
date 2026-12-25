import type { Request, Response, NextFunction } from 'express';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { getDb, getDatabaseConfigStatus } from '../../src/db/index.ts';
import { authSessions, users } from '../../src/db/schema.ts';
import type { UserRole } from '../../src/types/domain.ts';
import {
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  verifyAccessToken,
  type AccessTokenPayload,
} from '../lib/authCrypto.ts';

export interface AuthenticatedRequest extends Request {
  authPayload?: AccessTokenPayload;
  authTransport?: 'bearer' | 'cookie';
  appUser?: {
    id: number;
    email: string;
    fullName: string;
    role: UserRole;
    isActive: boolean;
  };
}

export type DatabaseErrorClassification =
  | { code: 'DATABASE_AUTH_FAILED'; message: string }
  | { code: 'DATABASE_MISSING'; message: string }
  | { code: 'DATABASE_TLS_ERROR'; message: string }
  | { code: 'DATABASE_MIGRATION_PENDING'; message: string }
  | { code: 'DATABASE_UNREACHABLE'; message: string };

export function buildDatabaseConfigErrorPayload(dbStatus: ReturnType<typeof getDatabaseConfigStatus>): {
  error: 'DATABASE_INVALID_CONFIG' | 'DATABASE_LOCALHOST_DISALLOWED' | 'DATABASE_NOT_CONFIGURED';
  message: string;
  missingVars: string[];
  configSource: ReturnType<typeof getDatabaseConfigStatus>['configSource'];
} {
  if (dbStatus.invalidConfigReason) {
    return {
      error: 'DATABASE_INVALID_CONFIG',
      configSource: dbStatus.configSource,
      missingVars: dbStatus.missingVars,
      message: dbStatus.invalidConfigReason,
    };
  }
  if (dbStatus.localhostDisallowed) {
    return {
      error: 'DATABASE_LOCALHOST_DISALLOWED',
      configSource: dbStatus.configSource,
      missingVars: dbStatus.missingVars,
      message:
        'Localhost PostgreSQL cannot be used in production. Configure a remotely hosted PostgreSQL database (SQL_HOST/SQL_DB_NAME/SQL_USER/SQL_PASSWORD or DATABASE_URL) or a Cloud SQL Unix socket path.',
    };
  }
  return {
    error: 'DATABASE_NOT_CONFIGURED',
    configSource: dbStatus.configSource,
    missingVars: dbStatus.missingVars,
    message: `PostgreSQL is not configured on the backend yet (missing: ${dbStatus.missingVars.join(', ')}). Provide discrete SQL_* variables or a remote DATABASE_URL in your deployment settings.`,
  };
}

export function classifyDatabaseError(err: unknown): DatabaseErrorClassification | null {
  if (!err || typeof err !== 'object') return null;
  const code = String((err as { code?: unknown }).code ?? '');
  const message = String((err as { message?: unknown }).message ?? '');

  if (code === '28P01' || code === '28000' || /password authentication failed|SASL/i.test(message)) {
    return {
      code: 'DATABASE_AUTH_FAILED',
      message: 'PostgreSQL rejected the configured database username or password credentials.',
    };
  }
  if (code === '3D000' || /database ".*" does not exist/i.test(message)) {
    return {
      code: 'DATABASE_MISSING',
      message: 'Connected to PostgreSQL host, but the configured database name does not exist.',
    };
  }
  if (
    code === '42P01' ||
    code === '42703' ||
    code === '42704' ||
    /relation ".*" does not exist|column ".*" does not exist|type ".*" does not exist/i.test(
      message
    )
  ) {
    return {
      code: 'DATABASE_MIGRATION_PENDING',
      message:
        'Connected to PostgreSQL, but required tables or columns are missing. Run pending migrations with npm run db:migrate (including drizzle/0006_google_password_setup.sql).',
    };
  }
  if (
    /SSL|TLS|certificate|self[- ]signed|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT/i.test(
      message
    ) ||
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT'].includes(
      code
    )
  ) {
    return {
      code: 'DATABASE_TLS_ERROR',
      message:
        'TLS/SSL handshake with PostgreSQL failed. Verify SQL_SSL and SQL_SSL_CA match your database provider (Neon requires TLS).',
    };
  }
  if (
    ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', '57P03', 'ENOENT'].includes(
      code
    ) ||
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|connection terminated|timeout expired|connect failed/i.test(
      message
    )
  ) {
    return {
      code: 'DATABASE_UNREACHABLE',
      message:
        'Could not reach PostgreSQL at the configured host/port. Confirm the remote host is reachable from the deployed server and firewall/allowlist rules permit access.',
    };
  }
  return null;
}

export function isDatabaseConnectionError(err: unknown): boolean {
  return classifyDatabaseError(err) !== null;
}

export function extractRequestToken(req: Request): {
  token: string | null;
  transport: 'bearer' | 'cookie' | null;
} {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim();
    if (token) return { token, transport: 'bearer' };
  }

  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    return { token: cookieToken, transport: 'cookie' };
  }

  return { token: null, transport: null };
}

function passesCsrfCheck(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  // Custom request header cannot be set cross-origin without CORS preflight
  const requestedWith = String(req.headers['x-requested-with'] ?? '').trim();
  if (requestedWith === 'UrbanPulse') return true;

  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const expectedHost = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      if (expectedHost && originHost === expectedHost) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Verifies the signed HS256 JWT from Authorization Bearer header or HttpOnly session cookie.
 * Never trusts role claims submitted by the client body, query, or custom headers.
 * Never logs raw JWTs, passwords, or secrets.
 */
export async function requireAuthToken(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const { token, transport } = extractRequestToken(req);
  if (!token || !transport) {
    res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'Authentication required. Please sign in to continue.',
    });
    return;
  }

  // Enforce CSRF protection on cookie-authenticated state-changing routes
  if (transport === 'cookie' && !passesCsrfCheck(req)) {
    res.status(403).json({
      error: 'CSRF_CHECK_FAILED',
      message: 'Cross-site request blocked. Please retry from the UrbanPulse AI application.',
    });
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    req.authPayload = payload;
    req.authTransport = transport;
    next();
  } catch (err) {
    const name = err instanceof Error ? err.name : 'UNKNOWN';
    if (name === 'TokenExpiredError') {
      res.status(401).json({
        error: 'TOKEN_EXPIRED',
        message: 'Your session has expired. Please sign in again.',
      });
      return;
    }
    console.warn('[auth] Invalid JWT rejected.', { path: req.originalUrl, reason: name });
    res.status(401).json({
      error: 'INVALID_TOKEN',
      message: 'Your authentication session is invalid. Please sign in again.',
    });
  }
}

/**
 * Loads the authoritative user record, role, tokenVersion, and active session row from PostgreSQL.
 */
export async function requireAppUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.authPayload) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
    return;
  }

  const dbStatus = getDatabaseConfigStatus();
  if (!dbStatus.configured) {
    res.status(503).json(buildDatabaseConfigErrorPayload(dbStatus));
    return;
  }

  const userId = Number(req.authPayload.sub);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(401).json({ error: 'INVALID_TOKEN', message: 'Invalid session subject.' });
    return;
  }

  try {
    const db = getDb();
    const [sessionRow] = await db
      .select({
        id: authSessions.id,
        userId: authSessions.userId,
      })
      .from(authSessions)
      .where(
        and(
          eq(authSessions.jti, req.authPayload.jti),
          eq(authSessions.userId, userId),
          isNull(authSessions.revokedAt),
          gt(authSessions.expiresAt, new Date())
        )
      )
      .limit(1);

    if (!sessionRow) {
      res.status(401).json({
        error: 'SESSION_REVOKED',
        message: 'Your session has been signed out or expired. Please sign in again.',
      });
      return;
    }

    const [row] = await db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
        tokenVersion: users.tokenVersion,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      res.status(401).json({
        error: 'USER_NOT_FOUND',
        message: 'This account no longer exists.',
      });
      return;
    }

    if (!row.isActive) {
      res.status(403).json({
        error: 'ACCOUNT_DISABLED',
        message: 'This account has been deactivated by an administrator.',
      });
      return;
    }

    if (row.tokenVersion !== req.authPayload.tv) {
      res.status(401).json({
        error: 'SESSION_REVOKED',
        message: 'Your credentials changed. Please sign in again.',
      });
      return;
    }

    req.appUser = {
      id: row.id,
      email: row.email,
      fullName: row.fullName,
      role: row.role,
      isActive: row.isActive,
    };
    next();
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error('[auth] Database error loading authenticated user:', {
      userId,
      error: errMsg.slice(0, 180),
    });

    const classified = classifyDatabaseError(err);
    if (classified) {
      res.status(503).json({
        error: classified.code,
        message: classified.message,
      });
      return;
    }

    res.status(500).json({
      error: 'DATABASE_ERROR',
      message: 'Unable to load account details from PostgreSQL.',
    });
  }
}

/**
 * Enforces backend Role-Based Access Control (RBAC).
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.appUser) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.appUser.role)) {
      res.status(403).json({
        error: 'FORBIDDEN',
        message: 'Your role does not have permission to access this resource.',
      });
      return;
    }
    next();
  };
}
