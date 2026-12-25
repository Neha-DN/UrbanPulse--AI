import 'dotenv/config';
import { getDatabaseConfigStatus, getPool } from './index.ts';

const REQUIRED_CORE_TABLES = [
  'departments',
  'users',
  'citizen_profiles',
  'worker_profiles',
  'sla_policies',
  'complaints',
  'complaint_images',
  'complaint_assignments',
  'complaint_status_history',
  'ai_analysis_records',
  'verification_records',
  'sla_records',
  'escalation_records',
  'recovery_facilities',
  'waste_records',
  'waste_classification_records',
  'facility_matches',
  'waste_collection_tasks',
  'waste_transport_records',
  'waste_delivery_records',
  'facility_receipts',
  'karma_transactions',
  'worker_performance_records',
  'complaint_feedback',
  'worker_karma_events',
  'road_impact_cost_rules',
  'road_impact_rides',
  'road_impact_events',
  'notifications',
  'audit_logs',
] as const;

const REQUIRED_AUTH_TABLES = ['auth_sessions', 'password_reset_tokens'] as const;
const ALL_EXPECTED_TABLES = [...REQUIRED_CORE_TABLES, ...REQUIRED_AUTH_TABLES];

/**
 * Read-only PostgreSQL connectivity and schema compatibility inspector.
 * NEVER creates, modifies, or deletes tables, and NEVER fakes a passing result.
 * Run with: npm run db:check
 */
async function main() {
  const status = getDatabaseConfigStatus();
  console.log('=== UrbanPulse AI — PostgreSQL Compatibility Check ===');
  console.log(`Mode: ${status.mode}${status.isUnixSocket ? ' (Unix socket)' : ' (TCP)'}`);
  console.log(`Port: ${status.port ?? 'n/a (socket)'} | SSL mode: ${status.sslMode}`);
  console.log(
    `Env check: SQL_HOST=${status.hostSet ? 'set' : 'MISSING'}, SQL_DB_NAME=${status.databaseSet ? 'set' : 'MISSING'}, SQL_USER=${status.userSet ? 'set' : 'MISSING'}, SQL_PASSWORD=${status.passwordSet ? 'set' : 'MISSING/EMPTY'}`
  );

  if (!status.configured) {
    console.error(`\nNOT CONNECTED: Missing required PostgreSQL environment variable(s): ${status.missingVars.join(', ')}`);
    console.error('For deployed apps, configure remote PostgreSQL credentials as runtime Secrets/env vars (never localhost).');
    console.error('For local Windows development, copy .env.example to .env and fill in SQL_HOST, SQL_PORT, SQL_DB_NAME, SQL_USER, and SQL_PASSWORD.');
    process.exit(1);
  }

  const pool = getPool();
  try {
    const info = await pool.query<{
      version: string;
      db: string;
      user_name: string;
      addr: string | null;
      port: number | null;
    }>(
      `SELECT version(), current_database() AS db, current_user AS user_name,
              inet_server_addr()::text AS addr, inet_server_port() AS port`
    );

    const row = info.rows[0];
    console.log('\nCONNECTED SUCCESSFULLY:');
    console.log(`  Server:   ${row?.version ?? 'unknown'}`);
    console.log(`  Database: ${row?.db ?? 'unknown'}`);
    console.log(`  User:     ${row?.user_name ?? 'unknown'}`);
    console.log(`  Address:  ${row?.addr ?? 'local/socket'}:${row?.port ?? 'n/a'}`);

    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`
    );
    const existingSet = new Set(tablesRes.rows.map((r) => r.table_name));
    const missingCore = REQUIRED_CORE_TABLES.filter((t) => !existingSet.has(t));
    const missingAuth = REQUIRED_AUTH_TABLES.filter((t) => !existingSet.has(t));
    const extraTables = [...existingSet].filter((t) => !ALL_EXPECTED_TABLES.includes(t as never));

    console.log(`\nCore tables present: ${REQUIRED_CORE_TABLES.length - missingCore.length}/${REQUIRED_CORE_TABLES.length}`);
    console.log(`Native auth tables present: ${REQUIRED_AUTH_TABLES.length - missingAuth.length}/${REQUIRED_AUTH_TABLES.length}`);

    if (missingCore.length > 0) {
      console.log(`  Missing core tables: ${missingCore.join(', ')}`);
      console.log('  Next step (fresh DB): npm run db:migrate  (applies 0000 -> 0001 -> 0002)');
      console.log('  Or via psql: psql "$REMOTE_PSQL_FLAGS" -f drizzle/0000_init_urbanpulse.sql && psql ... -f drizzle/0002_hybrid_google_auth.sql');
    }
    if (missingAuth.length > 0) {
      console.log(`  Missing auth tables: ${missingAuth.join(', ')}`);
      console.log('  Next step: npm run db:migrate  (or apply drizzle/0002_hybrid_google_auth.sql)');
    }
    if (extraTables.length > 0) {
      console.log(`  Other existing tables preserved (untouched): ${extraTables.join(', ')}`);
    }

    if (existingSet.has('users')) {
      const colsRes = await pool.query<{ column_name: string; is_nullable: string }>(
        `SELECT column_name, is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'users'`
      );
      const colMap = new Map(colsRes.rows.map((c) => [c.column_name, c.is_nullable]));
      console.log('\nusers table compatibility:');
      console.log(`  password_hash: ${colMap.has('password_hash') ? `present (nullable=${colMap.get('password_hash')})` : 'MISSING — apply drizzle/0002_hybrid_google_auth.sql'}`);
      console.log(`  token_version: ${colMap.has('token_version') ? 'present' : 'MISSING — apply drizzle/0002_hybrid_google_auth.sql'}`);
      console.log(`  firebase_uid:  ${colMap.has('firebase_uid') ? `present (nullable=${colMap.get('firebase_uid')})` : 'MISSING — apply drizzle/0002_hybrid_google_auth.sql for Google Sign-In'}`);

      const hasRoleCol = colMap.has('role');
      if (hasRoleCol) {
        try {
          const adminRes = await pool.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM "users" WHERE "role"::text = 'ADMINISTRATOR'`
          );
          const count = Number(adminRes.rows[0]?.cnt ?? 0);
          console.log(`  ADMINISTRATOR accounts: ${count}${count === 0 ? ' (first-run /auth Admin Setup is unlocked)' : ' (Admin Setup locked)'}`);
        } catch {
          console.log('  Could not query ADMINISTRATOR count (check role enum/column type).');
        }
      }
    }

    for (const tbl of ['departments', 'sla_policies', 'recovery_facilities'] as const) {
      if (existingSet.has(tbl)) {
        const res = await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM "${tbl}"`);
        console.log(`  Row count ${tbl}: ${res.rows[0]?.cnt ?? '0'}`);
      }
    }

    if (missingCore.length === 0 && missingAuth.length === 0) {
      console.log('\nRESULT: Schema is compatible and ready for UrbanPulse AI hybrid auth (Google + native email/password).');
    } else {
      console.log('\nRESULT: Connected, but migrations are pending before full auth/app testing.');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('\nCONNECTION FAILED:', msg);
    console.error('\nRemote & local PostgreSQL troubleshooting:');
    console.error('  1. Deployed apps cannot connect to localhost/127.0.0.1 — use a remote PostgreSQL host or Cloud SQL Unix socket path.');
    console.error('  2. Confirm SQL_HOST, SQL_PORT (default 5432), SQL_DB_NAME, SQL_USER, and SQL_PASSWORD are correct.');
    console.error('  3. For managed remote TCP PostgreSQL, TLS is enabled automatically (set SQL_SSL="false" only if your server disables TLS, or set SQL_SSL_CA for a custom CA cert).');
    console.error('  4. Confirm firewall / authorized network rules allow the server IP and the user has CONNECT + USAGE/CREATE privileges on schema public.');
    process.exit(1);
  } finally {
    await pool.end().catch(() => undefined);
  }
}

main();
