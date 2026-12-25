import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Request, Response } from 'express';
import { createRateLimiter } from '../server/middleware/rateLimit.ts';
import { getLiveModelAvailability } from '../server/services/aiRegistry.ts';
import { EXPECTED_SCHEMA_TABLES } from '../server/routes/health.ts';

function invokeLimiter(
  limiter: ReturnType<typeof createRateLimiter>,
  reqOverrides: { ip?: string; userId?: number }
) {
  let nextCalled = false;
  let statusCode = 200;
  let jsonBody: unknown = null;
  const headers: Record<string, string> = {};

  const req = {
    ip: reqOverrides.ip ?? '203.0.113.10',
    socket: { remoteAddress: reqOverrides.ip ?? '203.0.113.10' },
    ...(reqOverrides.userId !== undefined ? { appUser: { id: reqOverrides.userId } } : {}),
  } as unknown as Request;

  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return this;
    },
  } as unknown as Response;

  limiter(req, res, () => {
    nextCalled = true;
  });

  return { nextCalled, statusCode, jsonBody, headers };
}

async function withMockServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>
) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Sliding-window rate limiter', () => {
  it('allows requests up to maxRequests and rejects excess with 429 and Retry-After', () => {
    const limiter = createRateLimiter({ windowMs: 10_000, maxRequests: 2, keyPrefix: 'test_basic' });

    const r1 = invokeLimiter(limiter, { ip: '198.51.100.1' });
    assert.equal(r1.nextCalled, true);
    assert.equal(r1.headers['x-ratelimit-remaining'], '1');

    const r2 = invokeLimiter(limiter, { ip: '198.51.100.1' });
    assert.equal(r2.nextCalled, true);
    assert.equal(r2.headers['x-ratelimit-remaining'], '0');

    const r3 = invokeLimiter(limiter, { ip: '198.51.100.1' });
    assert.equal(r3.nextCalled, false);
    assert.equal(r3.statusCode, 429);
    assert.equal((r3.jsonBody as { error: string }).error, 'RATE_LIMITED');
    assert.ok(Number(r3.headers['retry-after']) >= 1);
  });

  it('isolates rate limit buckets per user ID and per IP address', () => {
    const limiter = createRateLimiter({ windowMs: 10_000, maxRequests: 1, keyPrefix: 'test_iso' });

    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.2' }).nextCalled, true);
    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.2' }).statusCode, 429);
    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.3' }).nextCalled, true);

    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.2', userId: 42 }).nextCalled, true);
    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.2', userId: 42 }).statusCode, 429);
    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.2', userId: 99 }).nextCalled, true);
  });

  it('resets after sliding window elapses', async () => {
    const limiter = createRateLimiter({ windowMs: 40, maxRequests: 1, keyPrefix: 'test_reset' });
    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.9' }).nextCalled, true);
    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.9' }).statusCode, 429);

    await new Promise((resolve) => setTimeout(resolve, 55));
    assert.equal(invokeLimiter(limiter, { ip: '198.51.100.9' }).nextCalled, true);
  });
});

describe('AI registry healthState granularity', () => {
  it('distinguishes ERROR (HTTP 500), DEGRADED (invalid JSON), and CONFIGURED (unreachable)', async () => {
    await withMockServer(
      (_req, res) => {
        res.statusCode = 500;
        res.end('Internal failure');
      },
      async (errorUrl) => {
        await withMockServer(
          (_req, res) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ unexpected: true }));
          },
          async (degradedUrl) => {
            const models = await getLiveModelAvailability({
              forceRefresh: true,
              wasteBaseUrl: errorUrl,
              evidenceBaseUrl: degradedUrl,
              timeoutMs: 1500,
            });
            const waste = models.find((m) => m.domain === 'WASTE_CLASSIFICATION')!;
            const evidence = models.find((m) => m.domain === 'EVIDENCE_QUALITY')!;

            assert.equal(waste.status, 'MODEL_NOT_AVAILABLE');
            assert.equal(waste.healthState, 'ERROR');
            assert.equal(waste.configured, true);
            assert.equal(waste.reachable, true);

            assert.equal(evidence.status, 'MODEL_NOT_AVAILABLE');
            assert.equal(evidence.healthState, 'DEGRADED');
            assert.equal(evidence.configured, true);
            assert.equal(evidence.reachable, true);
          }
        );
      }
    );

    const unreachable = await getLiveModelAvailability({
      forceRefresh: true,
      wasteBaseUrl: 'http://127.0.0.1:1',
      evidenceBaseUrl: 'http://127.0.0.1:1',
      timeoutMs: 500,
    });
    const w = unreachable.find((m) => m.domain === 'WASTE_CLASSIFICATION')!;
    const e = unreachable.find((m) => m.domain === 'EVIDENCE_QUALITY')!;
    assert.equal(w.healthState, 'CONFIGURED');
    assert.equal(w.configured, true);
    assert.equal(w.reachable, false);
    assert.equal(e.healthState, 'CONFIGURED');
    assert.equal(e.configured, true);
    assert.equal(e.reachable, false);
  });

  it('reports AVAILABLE only when live /health confirms ready', async () => {
    await withMockServer(
      (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/health') {
          res.end(
            JSON.stringify({
              status: 'AVAILABLE',
              checkpoint_loaded: true,
              opencv_loaded: true,
              model_name: 'Test Service',
              model_version: 'v1.0',
            })
          );
          return;
        }
        res.statusCode = 404;
        res.end();
      },
      async (okUrl) => {
        const models = await getLiveModelAvailability({
          forceRefresh: true,
          wasteBaseUrl: okUrl,
          evidenceBaseUrl: okUrl,
          timeoutMs: 1500,
        });
        const waste = models.find((m) => m.domain === 'WASTE_CLASSIFICATION')!;
        const evidence = models.find((m) => m.domain === 'EVIDENCE_QUALITY')!;
        assert.equal(waste.healthState, 'AVAILABLE');
        assert.equal(waste.status, 'AVAILABLE');
        assert.equal(evidence.healthState, 'AVAILABLE');
        assert.equal(evidence.status, 'AVAILABLE');
        assert.equal(evidence.manualFallbackRequired, true);
      }
    );
  });
});

describe('Schema table inventory consistency', () => {
  it('EXPECTED_SCHEMA_TABLES matches unique pgTable definitions in src/db/schema.ts', () => {
    const schemaSrc = fs.readFileSync('src/db/schema.ts', 'utf8');
    const matches = [...schemaSrc.matchAll(/pgTable\(\s*'([a-z0-9_]+)'/g)].map((m) => m[1]);
    assert.equal(new Set(EXPECTED_SCHEMA_TABLES).size, EXPECTED_SCHEMA_TABLES.length);
    assert.equal(EXPECTED_SCHEMA_TABLES.length, matches.length);
    for (const table of matches) {
      assert.ok(
        (EXPECTED_SCHEMA_TABLES as readonly string[]).includes(table),
        `Missing table ${table} in EXPECTED_SCHEMA_TABLES`
      );
    }
  });
});
