import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';
import {
  isLocalhostHost,
  isNeonHost,
  isUnixSocketHost,
  resolveDatabaseEnv,
  resolveSslSettings,
  type DbConfigSource,
  type DbSslMode,
} from './connectionConfig.ts';

declare global {
  var _urbanPulsePgPool: Pool | undefined;
}

export type { DbConfigSource, DbSslMode };
export { isLocalhostHost, isNeonHost, isUnixSocketHost };

export interface DbConfigStatus {
  configured: boolean;
  configSource: DbConfigSource;
  mode: 'local' | 'cloudsql';
  isUnixSocket: boolean;
  isLocalhost: boolean;
  localhostDisallowed: boolean;
  invalidConfigReason: string | null;
  port: number | null;
  sslMode: DbSslMode;
  hostSet: boolean;
  databaseSet: boolean;
  userSet: boolean;
  passwordSet: boolean;
  missingVars: string[];
}

export function resolveSslConfig(params: {
  host?: string;
  isUnixSocket: boolean;
  isLocalhost: boolean;
}): { ssl: PoolConfig['ssl']; sslMode: DbSslMode } {
  const { sslConfig, sslMode } = resolveSslSettings(params);
  return { ssl: sslConfig, sslMode };
}

export function getDatabaseConfigStatus(): DbConfigStatus {
  const resolved = resolveDatabaseEnv(process.env);
  return {
    configured: resolved.configured,
    configSource: resolved.configSource,
    mode: resolved.mode,
    isUnixSocket: resolved.isUnixSocket,
    isLocalhost: resolved.isLocalhost,
    localhostDisallowed: resolved.localhostDisallowed,
    invalidConfigReason: resolved.invalidConfigReason,
    port: resolved.port,
    sslMode: resolved.sslMode,
    hostSet: resolved.hostSet,
    databaseSet: resolved.databaseSet,
    userSet: resolved.userSet,
    passwordSet: resolved.passwordSet,
    missingVars: resolved.missingVars,
  };
}

function buildPoolConfig(): PoolConfig {
  const resolved = resolveDatabaseEnv(process.env);
  const base: PoolConfig = {
    host: resolved.host,
    user: resolved.user,
    password: resolved.password,
    database: resolved.database,
    max: 10,
    idleTimeoutMillis: 30000,
    // Allow extra headroom for scale-to-zero / remote managed PostgreSQL cold starts
    connectionTimeoutMillis: 10000,
  };

  if (resolved.isUnixSocket) {
    // Cloud SQL Auth Proxy Unix socket path (e.g. /cloudsql/project:region:instance or /app/cloudsql/...)
    return {
      ...base,
      ssl: false,
    };
  }

  return {
    ...base,
    port: resolved.port ?? 5432,
    ssl: resolved.sslConfig,
  };
}

/**
 * Lazily creates the pg.Pool only when a route actually needs database access.
 * Never probes or calls pool.connect() at module load or server startup.
 */
export function getPool(): Pool {
  const resolved = resolveDatabaseEnv(process.env);
  if (resolved.invalidConfigReason) {
    throw new Error(resolved.invalidConfigReason);
  }
  if (resolved.localhostDisallowed) {
    throw new Error(
      'Localhost PostgreSQL is disallowed in production. Configure a remote PostgreSQL host (SQL_HOST or DATABASE_URL) or Cloud SQL Unix socket.'
    );
  }
  if (!resolved.configured) {
    throw new Error(
      `PostgreSQL environment variables are not configured (missing: ${resolved.missingVars.join(', ')}).`
    );
  }
  if (!global._urbanPulsePgPool) {
    global._urbanPulsePgPool = new Pool(buildPoolConfig());
    global._urbanPulsePgPool.on('error', (err) => {
      console.error('Idle PostgreSQL pool client error:', err.message);
    });
  }
  return global._urbanPulsePgPool;
}

export function getDb() {
  return drizzle(getPool(), { schema });
}
