import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { Request, Response } from 'express';
import type { UserRole } from '../../src/types/domain.ts';

const BCRYPT_COST = 12;
const JWT_ISSUER = 'urbanpulse-ai';
const JWT_AUDIENCE = 'urbanpulse-ai-api';
export const SESSION_COOKIE_NAME = 'up_session';

// Use env JWT_SECRET when set; otherwise generate a cryptographically random
// in-memory key for dev/preview so no literal secret is ever hardcoded.
const envJwtSecret = process.env['JWT_SECRET']?.trim();
const ephemeralFallbackSecret = crypto.randomBytes(32).toString('hex');
if (!envJwtSecret) {
  console.warn(
    '[auth] JWT_SECRET is not set; using an ephemeral in-memory signing key. Sessions will reset on server restart. Set JWT_SECRET in production.'
  );
}
const JWT_SECRET = envJwtSecret && envJwtSecret.length >= 16 ? envJwtSecret : ephemeralFallbackSecret;

export function isJwtSecretConfigured(): boolean {
  return Boolean(envJwtSecret && envJwtSecret.length >= 16);
}

export function getJwtExpiresIn(): string {
  return process.env['JWT_EXPIRES_IN']?.trim() || '24h';
}

export function parseExpiryMs(expiresIn: string): number {
  const match = /^(\d+)\s*([smhd])$/i.exec(expiresIn.trim());
  if (!match) return 24 * 60 * 60 * 1000;
  const amount = Number(match[1]);
  switch (match[2].toLowerCase()) {
    case 's':
      return amount * 1000;
    case 'm':
      return amount * 60 * 1000;
    case 'h':
      return amount * 60 * 60 * 1000;
    case 'd':
      return amount * 24 * 60 * 60 * 1000;
    default:
      return 24 * 60 * 60 * 1000;
  }
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  if (!password || !passwordHash) return false;
  return bcrypt.compare(password, passwordHash);
}

export interface AccessTokenPayload {
  sub: string; // numeric user id as string
  role: UserRole;
  jti: string;
  tv: number; // tokenVersion
  iss?: string;
  aud?: string;
  iat?: number;
  exp?: number;
}

export function signAccessToken(input: {
  userId: number;
  role: UserRole;
  tokenVersion: number;
}): { token: string; jti: string; expiresAt: Date } {
  const jti = crypto.randomUUID();
  const expiresIn = getJwtExpiresIn();
  const expiresAt = new Date(Date.now() + parseExpiryMs(expiresIn));

  const payload: Omit<AccessTokenPayload, 'iss' | 'aud' | 'iat' | 'exp'> = {
    sub: String(input.userId),
    role: input.role,
    jti,
    tv: input.tokenVersion,
  };

  const options: SignOptions = {
    algorithm: 'HS256',
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: expiresIn as SignOptions['expiresIn'],
  };

  const token = jwt.sign(payload, JWT_SECRET, options);
  return { token, jti, expiresAt };
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, JWT_SECRET, {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
  if (typeof decoded === 'string' || !decoded.sub || !decoded['jti']) {
    throw new Error('INVALID_TOKEN_PAYLOAD');
  }
  return decoded as unknown as AccessTokenPayload;
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashOpaqueToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function setSessionCookie(req: Request, res: Response, token: string, expiresAt: Date): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https' ||
    process.env['NODE_ENV'] === 'production';

  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Expires=${expiresAt.toUTCString()}`,
    `Max-Age=${Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000))}`,
  ];

  // Iframe-compatible cookie flags on HTTPS; standard Lax fallback only for plain local HTTP
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https' ||
    process.env['NODE_ENV'] === 'production';

  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function hasEmailServiceConfigured(): boolean {
  return Boolean(
    process.env['SMTP_HOST']?.trim() &&
      process.env['EMAIL_FROM']?.trim()
  );
}

const ephemeralBootstrapToken = crypto.randomBytes(24).toString('base64url');
let ephemeralBootstrapTokenUsed = false;
let ephemeralBootstrapLogged = false;

export function getBootstrapAdminSecret(): string | null {
  const val = process.env['BOOTSTRAP_ADMIN_SECRET']?.trim();
  return val || null;
}

export function getBootstrapAdminTokenInfo(): {
  token: string | null;
  source: 'ENV' | 'ONE_TIME_CONSOLE_TOKEN' | 'EXHAUSTED';
} {
  const envVal = getBootstrapAdminSecret();
  if (envVal) {
    return { token: envVal, source: 'ENV' };
  }
  if (ephemeralBootstrapTokenUsed) {
    return { token: null, source: 'EXHAUSTED' };
  }
  if (!ephemeralBootstrapLogged) {
    ephemeralBootstrapLogged = true;
    console.info(
      `[auth] BOOTSTRAP_ADMIN_SECRET is not set. One-time server setup token for initial ADMINISTRATOR creation: ${ephemeralBootstrapToken}`
    );
  }
  return { token: ephemeralBootstrapToken, source: 'ONE_TIME_CONSOLE_TOKEN' };
}

export function consumeEphemeralBootstrapToken(): void {
  if (!getBootstrapAdminSecret()) {
    ephemeralBootstrapTokenUsed = true;
  }
}
