import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseDatabaseConnectionUrl,
  resolveDatabaseEnv,
} from '../src/db/connectionConfig.ts';
import {
  buildDatabaseConfigErrorPayload,
  classifyDatabaseError,
} from '../server/middleware/auth.ts';

test('parseDatabaseConnectionUrl parses Neon postgres:// URIs safely', () => {
  const res = parseDatabaseConnectionUrl(
    'postgresql://neondb_owner:s3cr%40t@ep-cool-rain-1234.us-east-2.aws.neon.tech:5432/neondb?sslmode=require'
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.host, 'ep-cool-rain-1234.us-east-2.aws.neon.tech');
    assert.equal(res.value.port, 5432);
    assert.equal(res.value.database, 'neondb');
    assert.equal(res.value.user, 'neondb_owner');
    assert.equal(res.value.password, 's3cr@t');
    assert.equal(res.value.sslParam, 'require');
  }

  assert.equal(parseDatabaseConnectionUrl('mysql://user:pass@host/db').ok, false);
  assert.equal(parseDatabaseConnectionUrl('not-a-uri').ok, false);
  assert.equal(parseDatabaseConnectionUrl('postgresql://user:pass@host/').ok, false);
});

test('resolveDatabaseEnv supports discrete SQL_* vars and enforces TLS on Neon', () => {
  const cfg = resolveDatabaseEnv({
    SQL_HOST: 'ep-example.us-east-2.aws.neon.tech',
    SQL_DB_NAME: 'neondb',
    SQL_USER: 'neondb_owner',
    SQL_PASSWORD: 'secret-value',
    SQL_SSL: 'false', // must NOT downgrade Neon TLS
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.configSource, 'sql_vars');
  assert.equal(cfg.sslMode, 'required');
  assert.ok(cfg.sslConfig && typeof cfg.sslConfig === 'object');
  assert.equal(cfg.sslConfig.servername, 'ep-example.us-east-2.aws.neon.tech');
  assert.equal(cfg.localhostDisallowed, false);
});

test('resolveDatabaseEnv supports DATABASE_URL fallback when SQL_* vars are absent', () => {
  const cfg = resolveDatabaseEnv({
    NODE_ENV: 'production',
    DATABASE_URL:
      'postgresql://neondb_owner:pass123@ep-demo.aws.neon.tech/urbanpulse?sslmode=require',
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.configSource, 'database_url');
  assert.equal(cfg.database, 'urbanpulse');
  assert.equal(cfg.sslMode, 'required');
  assert.equal(cfg.missingVars.length, 0);
});

test('resolveDatabaseEnv rejects missing vars, URI inside SQL_HOST, and localhost in production', () => {
  const missing = resolveDatabaseEnv({});
  assert.equal(missing.configured, false);
  assert.deepEqual(missing.missingVars, ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD']);

  const uriInHost = resolveDatabaseEnv({
    SQL_HOST: 'postgresql://user:pass@ep-demo.aws.neon.tech/db',
    SQL_DB_NAME: 'db',
    SQL_USER: 'user',
    SQL_PASSWORD: 'pass',
  });
  assert.equal(uriInHost.configured, false);
  assert.ok(uriInHost.invalidConfigReason);
  assert.equal(uriInHost.invalidConfigReason.includes('pass'), false);

  const prodLocal = resolveDatabaseEnv({
    NODE_ENV: 'production',
    SQL_HOST: 'localhost',
    SQL_DB_NAME: 'urbanpulse',
    SQL_USER: 'postgres',
    SQL_PASSWORD: 'pw',
  });
  assert.equal(prodLocal.configured, false);
  assert.equal(prodLocal.localhostDisallowed, true);
  assert.equal(
    buildDatabaseConfigErrorPayload({
      configured: prodLocal.configured,
      configSource: prodLocal.configSource,
      mode: prodLocal.mode,
      isUnixSocket: prodLocal.isUnixSocket,
      isLocalhost: prodLocal.isLocalhost,
      localhostDisallowed: prodLocal.localhostDisallowed,
      invalidConfigReason: prodLocal.invalidConfigReason,
      port: prodLocal.port,
      sslMode: prodLocal.sslMode,
      hostSet: prodLocal.hostSet,
      databaseSet: prodLocal.databaseSet,
      userSet: prodLocal.userSet,
      passwordSet: prodLocal.passwordSet,
      missingVars: prodLocal.missingVars,
    }).error,
    'DATABASE_LOCALHOST_DISALLOWED'
  );
});

test('classifyDatabaseError distinguishes auth, missing DB, TLS, pending migrations, and unreachable errors', () => {
  assert.equal(classifyDatabaseError({ code: '28P01', message: 'password authentication failed' })?.code, 'DATABASE_AUTH_FAILED');
  assert.equal(classifyDatabaseError({ code: '3D000', message: 'database "foo" does not exist' })?.code, 'DATABASE_MISSING');
  assert.equal(classifyDatabaseError({ code: '42P01', message: 'relation "users" does not exist' })?.code, 'DATABASE_MIGRATION_PENDING');
  assert.equal(classifyDatabaseError({ code: '42703', message: 'column "password_set_at" does not exist' })?.code, 'DATABASE_MIGRATION_PENDING');
  assert.equal(classifyDatabaseError({ code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'TLS error' })?.code, 'DATABASE_TLS_ERROR');
  assert.equal(classifyDatabaseError({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' })?.code, 'DATABASE_UNREACHABLE');
  assert.equal(classifyDatabaseError(new Error('unrelated error')), null);
});
