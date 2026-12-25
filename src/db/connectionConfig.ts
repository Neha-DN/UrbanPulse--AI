export type DbSslMode = 'disabled' | 'required' | 'required-no-verify';
export type DbConfigSource = 'sql_vars' | 'database_url' | 'none';

export interface ParsedDatabaseUrl {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  sslParam: string | null;
}

export interface ResolvedDbEnvConfig {
  configured: boolean;
  configSource: DbConfigSource;
  mode: 'local' | 'cloudsql';
  isUnixSocket: boolean;
  isLocalhost: boolean;
  localhostDisallowed: boolean;
  invalidConfigReason: string | null;
  host: string;
  port: number | null;
  database: string;
  user: string;
  password: string | undefined;
  sslMode: DbSslMode;
  sslConfig: false | { rejectUnauthorized: boolean; servername?: string; ca?: string };
  hostSet: boolean;
  databaseSet: boolean;
  userSet: boolean;
  passwordSet: boolean;
  missingVars: string[];
}

const LOCALHOST_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function parseSqlPort(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) return 5432;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return 5432;
  }
  return parsed;
}

export function isLocalhostHost(host: string): boolean {
  return LOCALHOST_NAMES.has(host.trim().toLowerCase());
}

export function isUnixSocketHost(host: string): boolean {
  return host.trim().startsWith('/');
}

export function isNeonHost(host: string): boolean {
  return host.trim().toLowerCase().endsWith('.neon.tech');
}

function isIpAddress(host: string): boolean {
  const h = host.trim().replace(/^\[|\]$/g, '');
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');
}

/**
 * Parses a postgres:// or postgresql:// URI safely without logging or leaking credentials.
 */
export function parseDatabaseConnectionUrl(
  rawUrl: string
): { ok: true; value: ParsedDatabaseUrl } | { ok: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: 'DATABASE_URL is empty.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason: 'DATABASE_URL is not a valid postgres:// or postgresql:// connection URI.',
    };
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    return {
      ok: false,
      reason: 'DATABASE_URL must start with postgres:// or postgresql://.',
    };
  }

  const hostParam = parsed.searchParams.get('host')?.trim() ?? '';
  const host = parsed.hostname ? decodeURIComponent(parsed.hostname).trim() : hostParam;
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')).trim();
  const user = decodeURIComponent(parsed.username || '').trim();
  const password = decodeURIComponent(parsed.password || '');
  const port = parsed.port ? parseSqlPort(parsed.port) : 5432;
  const sslParam = parsed.searchParams.get('sslmode')?.trim().toLowerCase() ?? null;

  if (!host) {
    return { ok: false, reason: 'DATABASE_URL is missing a database host.' };
  }
  if (!database) {
    return { ok: false, reason: 'DATABASE_URL is missing a database name.' };
  }
  if (!user) {
    return { ok: false, reason: 'DATABASE_URL is missing a database username.' };
  }

  return {
    ok: true,
    value: {
      host,
      port,
      database,
      user,
      password,
      sslParam,
    },
  };
}

export function resolveSslSettings(params: {
  host?: string;
  isUnixSocket: boolean;
  isLocalhost: boolean;
  urlSslMode?: string | null;
  env?: NodeJS.ProcessEnv;
}): { sslConfig: false | { rejectUnauthorized: boolean; servername?: string; ca?: string }; sslMode: DbSslMode } {
  if (params.isUnixSocket) {
    return { sslConfig: false, sslMode: 'disabled' };
  }

  const env = params.env ?? process.env;
  const cleanHost = params.host?.trim() ?? '';
  const neon = Boolean(cleanHost && isNeonHost(cleanHost));
  const rawSsl = env['SQL_SSL']?.trim().toLowerCase() || params.urlSslMode || '';
  const rejectUnauthorized =
    env['SQL_SSL_REJECT_UNAUTHORIZED']?.trim().toLowerCase() !== 'false';
  const rawCa = env['SQL_SSL_CA']?.trim();
  const normalizedCa = rawCa ? rawCa.replace(/\\n/g, '\n') : undefined;
  const ca =
    normalizedCa && normalizedCa.includes('-----BEGIN CERTIFICATE-----')
      ? normalizedCa
      : undefined;

  // Neon (*.neon.tech) requires TLS with SNI; never downgrade to plaintext even if SQL_SSL="false" was left over.
  if (!neon && (rawSsl === 'false' || rawSsl === '0' || rawSsl === 'disable')) {
    return { sslConfig: false, sslMode: 'disabled' };
  }

  const shouldEnableSsl =
    neon ||
    rawSsl === 'true' ||
    rawSsl === '1' ||
    rawSsl === 'require' ||
    rawSsl === 'verify-ca' ||
    rawSsl === 'verify-full' ||
    rawSsl === 'prefer'
      ? true
      : !params.isLocalhost;

  if (!shouldEnableSsl) {
    return { sslConfig: false, sslMode: 'disabled' };
  }

  const servername = cleanHost && !isIpAddress(cleanHost) ? cleanHost : undefined;

  return {
    sslConfig: {
      rejectUnauthorized,
      ...(servername ? { servername } : {}),
      ...(ca ? { ca } : {}),
    },
    sslMode: rejectUnauthorized ? 'required' : 'required-no-verify',
  };
}

/**
 * Resolves PostgreSQL runtime configuration from discrete SQL_* variables (primary)
 * or DATABASE_URL (secondary, e.g., Neon connection URI).
 * Never falls back to localhost implicitly, and blocks localhost when NODE_ENV === 'production'.
 */
export function resolveDatabaseEnv(
  env: NodeJS.ProcessEnv = process.env,
  options?: { useAdminCredentials?: boolean }
): ResolvedDbEnvConfig {
  const explicitMode = env['SQL_CONNECTION_MODE']?.trim().toLowerCase();
  const rawSqlHost = env['SQL_HOST']?.trim() ?? '';
  const rawSqlDb = env['SQL_DB_NAME']?.trim() ?? '';
  const rawSqlUser = options?.useAdminCredentials
    ? env['SQL_ADMIN_USER']?.trim() || env['SQL_USER']?.trim() || ''
    : env['SQL_USER']?.trim() ?? '';
  const rawSqlPassword = options?.useAdminCredentials
    ? env['SQL_ADMIN_PASSWORD'] !== undefined && env['SQL_ADMIN_PASSWORD'] !== ''
      ? env['SQL_ADMIN_PASSWORD']
      : env['SQL_PASSWORD']
    : env['SQL_PASSWORD'];
  const rawDatabaseUrl = env['DATABASE_URL']?.trim() ?? '';

  const hasAnySqlVar = Boolean(rawSqlHost || rawSqlDb || rawSqlUser || rawSqlPassword);
  const isProd = env['NODE_ENV'] === 'production';

  let configSource: DbConfigSource = 'none';
  let host = '';
  let database = '';
  let user = '';
  let password: string | undefined;
  let portRaw: string | undefined = env['SQL_PORT'];
  let urlSslMode: string | null = null;
  let invalidConfigReason: string | null = null;

  if (hasAnySqlVar) {
    configSource = 'sql_vars';
    host = rawSqlHost;
    database = rawSqlDb;
    user = rawSqlUser;
    password = rawSqlPassword;

    if (host && /^postgres(ql)?:\/\//i.test(host)) {
      invalidConfigReason =
        'SQL_HOST must contain only the database hostname (e.g., ep-example.aws.neon.tech), not a full postgres:// URI. Either split it into SQL_HOST/SQL_DB_NAME/SQL_USER/SQL_PASSWORD or move the full URI to DATABASE_URL.';
    }
  } else if (rawDatabaseUrl) {
    configSource = 'database_url';
    const parsed = parseDatabaseConnectionUrl(rawDatabaseUrl);
    if (!parsed.ok) {
      invalidConfigReason = parsed.reason;
    } else {
      host = parsed.value.host;
      database = parsed.value.database;
      user = parsed.value.user;
      password = parsed.value.password;
      portRaw = String(parsed.value.port);
      urlSslMode = parsed.value.sslParam;
    }
  }

  const hostSet = Boolean(host);
  const databaseSet = Boolean(database);
  const userSet = Boolean(user);
  const passwordSet = password !== undefined && password !== '';

  const isUnixSocket =
    explicitMode === 'cloudsql' || (hostSet && isUnixSocketHost(host));
  const mode: 'local' | 'cloudsql' = isUnixSocket ? 'cloudsql' : 'local';
  const isLocalhost = hostSet && !isUnixSocket && isLocalhostHost(host);
  const localhostDisallowed = Boolean(isProd && isLocalhost);
  const port = isUnixSocket ? null : parseSqlPort(portRaw);

  const { sslConfig, sslMode } = resolveSslSettings({
    host,
    isUnixSocket,
    isLocalhost,
    urlSslMode,
    env,
  });

  const missingVars: string[] = [];
  if (configSource === 'database_url' && invalidConfigReason) {
    // Do not list SQL_* as missing when the user explicitly provided an invalid DATABASE_URL
  } else {
    if (!hostSet) missingVars.push('SQL_HOST');
    if (!databaseSet) missingVars.push('SQL_DB_NAME');
    if (!userSet) missingVars.push('SQL_USER');
    const passwordRequired = !isUnixSocket && !isLocalhost;
    if (!passwordSet && (passwordRequired || configSource === 'none')) {
      missingVars.push('SQL_PASSWORD');
    }
  }

  const passwordRequired = !isUnixSocket && !isLocalhost;
  const configured =
    !invalidConfigReason &&
    !localhostDisallowed &&
    hostSet &&
    databaseSet &&
    userSet &&
    (!passwordRequired || passwordSet);

  return {
    configured,
    configSource,
    mode,
    isUnixSocket,
    isLocalhost,
    localhostDisallowed,
    invalidConfigReason,
    host,
    port,
    database,
    user,
    password,
    sslMode,
    sslConfig,
    hostSet,
    databaseSet,
    userSet,
    passwordSet,
    missingVars,
  };
}
