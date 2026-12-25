import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import { resolveDatabaseEnv } from './connectionConfig.ts';

dotenv.config();

const resolved = resolveDatabaseEnv(process.env, { useAdminCredentials: true });

if (resolved.invalidConfigReason) {
  throw new Error(resolved.invalidConfigReason);
}
if (resolved.localhostDisallowed) {
  throw new Error(
    'Localhost PostgreSQL is disallowed when NODE_ENV=production. Set remote SQL_HOST (or DATABASE_URL) or a Cloud SQL Unix socket path.'
  );
}
if (!resolved.configured) {
  throw new Error(
    `PostgreSQL migration credentials are incomplete (missing: ${resolved.missingVars.join(', ')}). Provide SQL_HOST/SQL_DB_NAME/SQL_USER/SQL_PASSWORD (or SQL_ADMIN_USER/SQL_ADMIN_PASSWORD) or DATABASE_URL.`
  );
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: resolved.isUnixSocket
    ? {
        host: resolved.host,
        user: resolved.user,
        password: resolved.password ?? '',
        database: resolved.database,
        ssl: false,
      }
    : {
        host: resolved.host,
        port: resolved.port ?? 5432,
        user: resolved.user,
        password: resolved.password ?? '',
        database: resolved.database,
        ssl: resolved.sslConfig,
      },
  verbose: true,
});
