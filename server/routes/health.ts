import { Router } from 'express';
import { getDatabaseConfigStatus, getPool } from '../../src/db/index.ts';
import type { SystemReadinessResponse } from '../../src/types/domain.ts';
import {
  getJwtExpiresIn,
  hasEmailServiceConfigured,
  isJwtSecretConfigured,
} from '../lib/authCrypto.ts';
import { getFirebaseProjectId, isFirebaseClientEnvConfigured } from '../lib/firebaseAdmin.ts';
import { classifyDatabaseError, buildDatabaseConfigErrorPayload } from '../middleware/auth.ts';
import { getModelAvailability } from '../services/aiRegistry.ts';
import { isGeminiVisionConfigured } from '../services/civicImageAnalyzer.ts';

const router = Router();

export const EXPECTED_SCHEMA_TABLES = [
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
  'auth_sessions',
  'password_reset_tokens',
] as const;

/**
 * Returns non-sensitive readiness metadata.
 * Does NOT fabricate live database connectivity — connectionVerified stays null
 * unless the user explicitly runs /api/health/db.
 */
router.get('/', (_req, res) => {
  const dbStatus = getDatabaseConfigStatus();
  const payload: SystemReadinessResponse = {
    stage: 'FULL_BUILD',
    schemaTableCount: EXPECTED_SCHEMA_TABLES.length,
    database: {
      configured: dbStatus.configured,
      mode: dbStatus.mode,
      configSource: dbStatus.configSource,
      localhostDisallowed: dbStatus.localhostDisallowed,
      invalidConfigReason: dbStatus.invalidConfigReason,
      connectionVerified: null,
      isUnixSocket: dbStatus.isUnixSocket,
      sslMode: dbStatus.sslMode,
      missingVars: dbStatus.missingVars,
    },
    auth: {
      verificationMode: 'HYBRID_FIREBASE_AND_NATIVE',
      jwtSecretConfigured: isJwtSecretConfigured(),
      jwtExpiresIn: getJwtExpiresIn(),
      emailServiceConfigured: hasEmailServiceConfigured(),
      firebaseProjectId: getFirebaseProjectId(),
      firebaseServerVerifierReady: true,
      googleAuthClientConfigured: isFirebaseClientEnvConfigured(),
    },
    models: getModelAvailability(),
    geminiConfigured: isGeminiVisionConfigured(),
  };
  res.json(payload);
});

/**
 * Explicit on-demand PostgreSQL connectivity and migration check (never executed at server boot).
 */
router.get('/db', async (_req, res) => {
  const dbStatus = getDatabaseConfigStatus();
  if (!dbStatus.configured) {
    const payload = buildDatabaseConfigErrorPayload(dbStatus);
    res.status(503).json({
      connected: false,
      mode: dbStatus.mode,
      isUnixSocket: dbStatus.isUnixSocket,
      sslMode: dbStatus.sslMode,
      ...payload,
    });
    return;
  }

  try {
    const pool = getPool();
    const info = await pool.query<{ version: string; db: string }>(
      'SELECT version(), current_database() AS db'
    );
    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );
    const present = new Set(tablesRes.rows.map((r) => r.table_name));
    const expected = EXPECTED_SCHEMA_TABLES;
    const missingTables = expected.filter((t) => !present.has(t));

    const missingColumns: string[] = [];
    if (present.has('users')) {
      const colsRes = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'users'`
      );
      const colSet = new Set(colsRes.rows.map((r) => r.column_name));
      for (const col of ['password_hash', 'token_version', 'firebase_uid', 'preferred_language']) {
        if (!colSet.has(col)) missingColumns.push(`users.${col}`);
      }
    }

    const migrationsPending = missingTables.length > 0 || missingColumns.length > 0;
    const dbName = info.rows[0]?.db ?? null;
    const serverVersion = info.rows[0]?.version?.split(' ').slice(0, 2).join(' ') ?? null;

    res.json({
      connected: true,
      mode: dbStatus.mode,
      configSource: dbStatus.configSource,
      isUnixSocket: dbStatus.isUnixSocket,
      sslMode: dbStatus.sslMode,
      databaseName: dbName,
      serverVersion,
      tablesFound: expected.length - missingTables.length,
      tablesExpected: expected.length,
      missingTables,
      missingColumns,
      migrationsPending,
      ...(migrationsPending ? { error: 'DATABASE_MIGRATION_PENDING' } : {}),
      message: !migrationsPending
        ? `Connected to ${serverVersion ?? 'PostgreSQL'} (${dbName}) — all ${expected.length} tables and required auth columns are ready.`
        : `Connected to ${serverVersion ?? 'PostgreSQL'} (${dbName}), but migrations are pending (${missingTables.length} missing table(s), ${missingColumns.length} missing column(s)). Run npm run db:migrate.`,
    });
  } catch (err) {
    console.error('PostgreSQL health check failed:', err instanceof Error ? err.message : err);
    const classified = classifyDatabaseError(err);
    const errCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : undefined;
    res.status(503).json({
      connected: false,
      mode: dbStatus.mode,
      configSource: dbStatus.configSource,
      isUnixSocket: dbStatus.isUnixSocket,
      sslMode: dbStatus.sslMode,
      error: classified?.code ?? 'DATABASE_UNREACHABLE',
      ...(errCode ? { errorCode: errCode } : {}),
      customCaSet: Boolean(process.env['SQL_SSL_CA']?.trim()),
      message:
        classified?.message ??
        'Could not connect to PostgreSQL with the configured environment variables.',
    });
  }
});

export default router;
