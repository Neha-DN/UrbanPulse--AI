import type { NextFunction, Request, Response } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string;
}

interface BucketEntry {
  timestamps: number[];
}

/**
 * Resolves a stable client identifier for rate limiting behind reverse proxies.
 * Uses req.ip (configured via Express `trust proxy`) without blindly trusting arbitrary headers.
 */
function resolveClientKey(req: Request, keyPrefix: string): string {
  const userId = (req as Request & { appUser?: { id?: number } }).appUser?.id;
  if (typeof userId === 'number' && Number.isFinite(userId)) {
    return `${keyPrefix}:user:${userId}`;
  }
  const ip = (req.ip || req.socket?.remoteAddress || 'unknown').trim();
  return `${keyPrefix}:ip:${ip}`;
}

/**
 * Dependency-free sliding-window in-memory rate limiter.
 * Sets X-RateLimit-Limit, X-RateLimit-Remaining, and Retry-After on HTTP 429 responses.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const { windowMs, maxRequests, keyPrefix } = options;
  const message =
    options.message ?? 'Too many requests. Please wait a moment and try again.';
  const buckets = new Map<string, BucketEntry>();
  let lastCleanupAt = Date.now();
  const cleanupIntervalMs = Math.max(windowMs, 60_000);

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();
    const cutoff = now - windowMs;

    if (now - lastCleanupAt >= cleanupIntervalMs) {
      lastCleanupAt = now;
      for (const [key, entry] of buckets.entries()) {
        const active = entry.timestamps.filter((ts) => ts > cutoff);
        if (active.length === 0) {
          buckets.delete(key);
        } else {
          entry.timestamps = active;
        }
      }
    }

    const key = resolveClientKey(req, keyPrefix);
    const existing = buckets.get(key);
    const active = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

    res.setHeader('X-RateLimit-Limit', String(maxRequests));

    if (active.length >= maxRequests) {
      const oldestTs = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message,
        retryAfterSeconds,
      });
      return;
    }

    active.push(now);
    buckets.set(key, { timestamps: active });
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - active.length)));
    next();
  };
}
